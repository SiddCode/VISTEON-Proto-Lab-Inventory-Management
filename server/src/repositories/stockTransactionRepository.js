const { sql, newUuid, isValidUuid, executeQuery, executeTransaction } = require('../config/db');
const { TRANSACTION_TYPES, WIP_ROLES } = require('../config/constants');
const { SqlWhereBuilder, mapStockTransaction } = require('./mappers');
const { ensureSupplier, ensurePurchaseOrder, recordAuditLog } = require('./settingsRepository');

const SELECT_TXN_POPULATED = `
  SELECT st.*,
         u.name AS proc_by_name, u.email AS proc_by_email, u.team AS proc_by_team,
         ir.part_number AS inv_part_number, ir.mpn AS inv_mpn, ir.tracking_id AS inv_tracking_id,
         ir.barcode AS inv_barcode, ir.program AS inv_program, ir.available_quantity AS inv_available_quantity,
         ir.min_stock_threshold AS inv_min_stock_threshold, ir.rack AS inv_rack, ir.bin AS inv_bin,
         ir.storage_box AS inv_storage_box,
         ti.owning_team AS dest_bal_owning_team, ti.rack AS dest_bal_rack, ti.pin AS dest_bal_pin,
         ti.bin AS dest_bal_bin, ti.location_status AS dest_bal_location_status,
         ti.available_quantity AS dest_bal_available_quantity
  FROM dbo.StockTransactions st
  LEFT JOIN dbo.Users u ON u.id = st.processed_by
  LEFT JOIN dbo.InventoryRecords ir ON ir.id = st.inventory_record_id
  LEFT JOIN dbo.TeamInventories ti ON ti.id = st.destination_balance_id
`;

const TXN_SORT_MAP = {
  transactionDate: 'st.transaction_date',
  quantity: 'st.quantity',
  partNumber: 'st.part_number',
  mpn: 'st.mpn',
  program: 'st.program',
  type: 'st.type',
  createdAt: 'st.created_at',
};

const findByIdempotencyKey = async (key, tx = null) => {
  const clean = String(key || '').trim();
  if (!clean) return null;
  const res = await executeQuery(
    `${SELECT_TXN_POPULATED} WHERE st.idempotency_key = @k`,
    { k: { type: sql.NVarChar(150), value: clean } },
    tx
  );
  return mapStockTransaction(res.recordset[0]);
};

const findById = async (id, tx = null) => {
  if (!isValidUuid(String(id || ''))) return null;
  const res = await executeQuery(
    `${SELECT_TXN_POPULATED} WHERE st.id = @id`,
    { id: { type: sql.UniqueIdentifier, value: String(id).trim() } },
    tx
  );
  return mapStockTransaction(res.recordset[0]);
};

const findByInventoryRecord = async (inventoryRecordId, { type = null, asc = false, limit = 100 } = {}) => {
  if (!isValidUuid(String(inventoryRecordId || ''))) return [];
  const typeClause = type ? 'AND st.type = @type' : '';
  const dir = asc ? 'ASC' : 'DESC';
  const res = await executeQuery(
    `SELECT TOP (@limit) st.*, u.name AS proc_by_name, u.email AS proc_by_email, u.team AS proc_by_team
     FROM dbo.StockTransactions st
     LEFT JOIN dbo.Users u ON u.id = st.processed_by
     WHERE st.inventory_record_id = @invId ${typeClause}
     ORDER BY st.transaction_date ${dir}, st.created_at ${dir}, st.id ${dir}`,
    {
      invId: { type: sql.UniqueIdentifier, value: String(inventoryRecordId).trim() },
      limit: { type: sql.Int, value: limit },
      ...(type ? { type: { type: sql.NVarChar(32), value: type } } : {}),
    }
  );
  return res.recordset.map(mapStockTransaction);
};

const receiveAdditionalStockTransactional = async ({
  inventoryRecordId,
  parsedQty,
  setFields,
  effectiveDate,
  supplierName,
  supplierLocation,
  supplierDetails,
  poNumber,
  referenceNumber,
  remarks,
  txnId,
  cleanIdempotencyKey = '',
  user = null,
}) => {
  return executeTransaction(async (tx) => {
    const curRes = await executeQuery(
      `SELECT TOP 1 * FROM dbo.InventoryRecords WITH (UPDLOCK, HOLDLOCK) WHERE id = @id AND active = 1`,
      { id: { type: sql.UniqueIdentifier, value: inventoryRecordId } },
      tx
    );
    const curRow = curRes.recordset[0];
    if (!curRow) {
      const err = new Error('Inventory record not found or inactive');
      err.statusCode = 404;
      throw err;
    }

    const previousQuantity = Number(curRow.available_quantity || 0);
    const newQuantity = previousQuantity + parsedQty;
    const now = new Date();

    const finalRack = setFields.rack || curRow.rack || 'RACK-01';
    const finalBin = setFields.bin || curRow.bin || 'BIN-01';
    const finalBox = `${finalRack} / ${finalBin}`;
    const effSupplierName = (supplierName !== undefined && String(supplierName).trim()) || setFields.supplierName || curRow.supplier_name || '';
    const effSupplierLoc = (supplierLocation !== undefined && String(supplierLocation).trim()) || setFields.supplierLocation || curRow.supplier_location || '';
    const effSupplierDet = (supplierDetails !== undefined && String(supplierDetails).trim()) || setFields.supplierDetails || effSupplierLoc || curRow.supplier_details || '';
    const effPo = (poNumber !== undefined && String(poNumber).trim()) ? String(poNumber).trim().toUpperCase() : (setFields.poNumber || curRow.po_number || '');
    const effThresh = setFields.minStockThreshold !== undefined ? Number(setFields.minStockThreshold) : Number(curRow.min_stock_threshold ?? 10);
    const effTrk = setFields.trackingId !== undefined ? setFields.trackingId : (curRow.tracking_id || '');
    const effDestTeam = setFields.destinationTeam !== undefined ? setFields.destinationTeam : (curRow.destination_team || '');
    const effDestLabel = setFields.destinationTeamLabel !== undefined ? setFields.destinationTeamLabel : (curRow.destination_team_label || '');

    const supplierId = effSupplierName ? await ensureSupplier(effSupplierName, effSupplierLoc, tx) : curRow.supplier_id;
    if (effPo) {
      await ensurePurchaseOrder(effPo, effSupplierName, curRow.program, user?._id || null, tx);
    }

    await executeQuery(
      `UPDATE dbo.InventoryRecords
       SET available_quantity = @newQty,
           rack = @rack, bin = @bin, storage_box = @box,
           supplier_id = @supId, supplier_name = @supName, supplier_details = @supDet, supplier_location = @supLoc,
           po_number = @po, min_stock_threshold = @thresh, tracking_id = @trk,
           destination_team = @destTeam, destination_team_label = @destLabel,
           last_inward_date = @effDate, updated_by = @userId, updated_at = @now
       WHERE id = @id`,
      {
        id: { type: sql.UniqueIdentifier, value: inventoryRecordId },
        newQty: { type: sql.Int, value: newQuantity },
        rack: { type: sql.NVarChar(120), value: finalRack },
        bin: { type: sql.NVarChar(120), value: finalBin },
        box: { type: sql.NVarChar(250), value: finalBox },
        supId: { type: sql.UniqueIdentifier, value: supplierId || null },
        supName: { type: sql.NVarChar(200), value: effSupplierName },
        supDet: { type: sql.NVarChar(300), value: effSupplierDet },
        supLoc: { type: sql.NVarChar(200), value: effSupplierLoc },
        po: { type: sql.NVarChar(100), value: effPo },
        thresh: { type: sql.Int, value: effThresh },
        trk: { type: sql.NVarChar(120), value: effTrk },
        destTeam: { type: sql.NVarChar(32), value: effDestTeam },
        destLabel: { type: sql.NVarChar(64), value: effDestLabel },
        effDate: { type: sql.DateTime2(3), value: effectiveDate },
        userId: { type: sql.UniqueIdentifier, value: user?._id || null },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    const existingFla = await executeQuery(
      `SELECT TOP 1 id, received_quantity FROM dbo.TeamInventories WITH (UPDLOCK, HOLDLOCK)
       WHERE inventory_record_id = @invId AND owning_team = N'FLA'`,
      { invId: { type: sql.UniqueIdentifier, value: inventoryRecordId } },
      tx
    );
    if (existingFla.recordset[0]) {
      await executeQuery(
        `UPDATE dbo.TeamInventories
         SET available_quantity = @newQty,
             received_quantity = received_quantity + @parsedQty,
             rack = @rack, pin = @bin, bin = @bin, assigned_location = @box,
             received_date = @effDate, last_transferred_by = @userId, active = 1, updated_at = @now
         WHERE id = @balId`,
        {
          balId: { type: sql.UniqueIdentifier, value: existingFla.recordset[0].id },
          newQty: { type: sql.Int, value: newQuantity },
          parsedQty: { type: sql.Int, value: parsedQty },
          rack: { type: sql.NVarChar(120), value: finalRack },
          bin: { type: sql.NVarChar(120), value: finalBin },
          box: { type: sql.NVarChar(250), value: finalBox },
          effDate: { type: sql.DateTime2(3), value: effectiveDate },
          userId: { type: sql.UniqueIdentifier, value: user?._id || null },
          now: { type: sql.DateTime2(3), value: now },
        },
        tx
      );
    } else {
      await executeQuery(
        `INSERT INTO dbo.TeamInventories (
          id, inventory_record_id, owning_team, available_quantity, received_quantity,
          assigned_location, rack, pin, bin, location_status, location_assigned_at,
          location_assigned_by, location_assigned_by_name, received_date, last_transferred_by, active, created_at, updated_at
        ) VALUES (
          @balId, @invId, N'FLA', @newQty, @parsedQty,
          @box, @rack, @bin, @bin, N'ASSIGNED', @effDate,
          @userId, @userName, @effDate, @userId, 1, @now, @now
        )`,
        {
          balId: { type: sql.UniqueIdentifier, value: newUuid() },
          invId: { type: sql.UniqueIdentifier, value: inventoryRecordId },
          newQty: { type: sql.Int, value: newQuantity },
          parsedQty: { type: sql.Int, value: parsedQty },
          box: { type: sql.NVarChar(250), value: finalBox },
          rack: { type: sql.NVarChar(120), value: finalRack },
          bin: { type: sql.NVarChar(120), value: finalBin },
          effDate: { type: sql.DateTime2(3), value: effectiveDate },
          userId: { type: sql.UniqueIdentifier, value: user?._id || null },
          userName: { type: sql.NVarChar(150), value: user?.name || 'FLA' },
          now: { type: sql.DateTime2(3), value: now },
        },
        tx
      );
    }

    const txRowId = newUuid();
    await executeQuery(
      `INSERT INTO dbo.StockTransactions (
        id, transaction_id, type, inventory_record_id, part_number, mpn, tracking_id, barcode,
        program, rack, bin, storage_box, quantity, previous_quantity, new_quantity, transaction_date,
        destination_team, recipient, supplier_name, supplier_details, supplier_location, po_number,
        reference_number, remarks, processed_by, processed_by_name, idempotency_key, created_at, updated_at
      ) VALUES (
        @txRowId, @txnId, @type, @invId, @partNumber, @mpn, @trackingId, @barcode,
        @program, @rack, @bin, @box, @parsedQty, @prevQty, @newQty, @effDate,
        N'FLA', N'FLA Central Inventory', @supName, @supDet, @supLoc, @po,
        @refNum, @remarks, @userId, @userName, @idemp, @now, @now
      )`,
      {
        txRowId: { type: sql.UniqueIdentifier, value: txRowId },
        txnId: { type: sql.NVarChar(100), value: txnId },
        type: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.INWARD },
        invId: { type: sql.UniqueIdentifier, value: inventoryRecordId },
        partNumber: { type: sql.NVarChar(120), value: curRow.part_number },
        mpn: { type: sql.NVarChar(120), value: curRow.mpn },
        trackingId: { type: sql.NVarChar(120), value: effTrk },
        barcode: { type: sql.NVarChar(120), value: curRow.barcode },
        program: { type: sql.NVarChar(120), value: curRow.program },
        rack: { type: sql.NVarChar(120), value: finalRack },
        bin: { type: sql.NVarChar(120), value: finalBin },
        box: { type: sql.NVarChar(250), value: finalBox },
        parsedQty: { type: sql.Int, value: parsedQty },
        prevQty: { type: sql.Int, value: previousQuantity },
        newQty: { type: sql.Int, value: newQuantity },
        effDate: { type: sql.DateTime2(3), value: effectiveDate },
        supName: { type: sql.NVarChar(200), value: effSupplierName },
        supDet: { type: sql.NVarChar(300), value: effSupplierDet },
        supLoc: { type: sql.NVarChar(200), value: effSupplierLoc },
        po: { type: sql.NVarChar(100), value: effPo },
        refNum: { type: sql.NVarChar(150), value: referenceNumber ? String(referenceNumber).trim() : effPo || '' },
        remarks: { type: sql.NVarChar(sql.MAX), value: remarks ? String(remarks).trim() : 'Additional Inward Receipt' },
        userId: { type: sql.UniqueIdentifier, value: user?._id || null },
        userName: { type: sql.NVarChar(150), value: user?.name || 'System Operator' },
        idemp: { type: sql.NVarChar(150), value: cleanIdempotencyKey || null },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    await recordAuditLog(
      {
        category: 'STOCK',
        operation: 'ADDITIONAL_INWARD',
        actorId: user?._id || null,
        actorRole: user?.role || '',
        actorName: user?.name || '',
        entityType: 'InventoryRecord',
        entityId: inventoryRecordId,
        partNumber: curRow.part_number,
        quantityChange: parsedQty,
        sourceTeam: 'EXTERNAL',
        destinationTeam: 'FLA',
        details: { txnId, previousQuantity, newQuantity },
      },
      tx
    );

    const [updatedInvRes, createdTxnRes] = await Promise.all([
      executeQuery(`SELECT TOP 1 * FROM dbo.InventoryRecords WHERE id = @id`, { id: { type: sql.UniqueIdentifier, value: inventoryRecordId } }, tx),
      executeQuery(`SELECT TOP 1 * FROM dbo.StockTransactions WHERE id = @txRowId`, { txRowId: { type: sql.UniqueIdentifier, value: txRowId } }, tx),
    ]);

    const { mapInventoryRecord } = require('./mappers');
    return {
      updatedRecord: mapInventoryRecord(updatedInvRes.recordset[0]),
      transaction: mapStockTransaction(createdTxnRes.recordset[0]),
    };
  });
};

const findTransactions = async ({
  role,
  userId,
  type = 'ALL',
  program,
  sourceTeam,
  destinationTeam,
  q,
  startDate,
  endDate,
  mine,
  sortBy = 'transactionDate',
  sortOrder = 'desc',
  page = 1,
  limit = 10,
}) => {
  const isWip = WIP_ROLES.includes(role);
  const INWARD_TYPES = [TRANSACTION_TYPES.INWARD, TRANSACTION_TYPES.TRANSFER_IN];
  const OUTWARD_TYPES = [TRANSACTION_TYPES.OUTWARD, TRANSACTION_TYPES.TEAM_RETURN];
  const wb = new SqlWhereBuilder();

  if (isWip) {
    if (type === 'INWARD' || type === 'TRANSFER_IN') {
      wb.addClause(`st.type IN (N'INWARD', N'TRANSFER_IN') AND st.destination_team = @role`, {
        role: { type: sql.NVarChar(32), value: role },
      });
    } else if (type === 'OUTWARD' || type === 'TEAM_RETURN') {
      wb.addClause(`st.type IN (N'OUTWARD', N'TEAM_RETURN') AND st.source_team = @role`, {
        role: { type: sql.NVarChar(32), value: role },
      });
    } else {
      wb.addClause(
        `((st.type IN (N'INWARD', N'TRANSFER_IN') AND st.destination_team = @role) OR (st.type IN (N'OUTWARD', N'TEAM_RETURN') AND st.source_team = @role))`,
        { role: { type: sql.NVarChar(32), value: role } }
      );
    }
  } else if (role === 'FLA') {
    const flaInward = `(st.type IN (N'INWARD', N'TRANSFER_IN') AND (st.destination_team = N'FLA' OR st.destination_team = N'' OR st.destination_team IS NULL))`;
    const flaOutward = `(st.type IN (N'OUTWARD', N'TEAM_RETURN') AND (st.source_team = N'FLA' OR st.source_team = N'' OR st.source_team IS NULL))`;
    if (type === 'INWARD' || type === 'TRANSFER_IN') {
      wb.addClause(flaInward);
    } else if (type === 'OUTWARD' || type === 'TEAM_RETURN') {
      wb.addClause(flaOutward);
    } else {
      wb.addClause(`(${flaInward} OR ${flaOutward})`);
    }
    if (sourceTeam && sourceTeam !== 'ALL') {
      wb.addClause('st.source_team = @srcTeam', { srcTeam: { type: sql.NVarChar(32), value: sourceTeam } });
    }
  } else {
    if (type === 'INWARD' || type === 'TRANSFER_IN') {
      wb.addClause(`st.type IN (N'INWARD', N'TRANSFER_IN')`);
    } else if (type === 'OUTWARD' || type === 'TEAM_RETURN') {
      wb.addClause(`st.type IN (N'OUTWARD', N'TEAM_RETURN')`);
    }
    if (sourceTeam && sourceTeam !== 'ALL') {
      wb.addClause('st.source_team = @srcTeam', { srcTeam: { type: sql.NVarChar(32), value: sourceTeam } });
    }
  }

  if (destinationTeam && destinationTeam !== 'ALL') {
    wb.addClause('st.destination_team = @dstTeam', { dstTeam: { type: sql.NVarChar(32), value: destinationTeam } });
  }
  if (mine === 'true') {
    if (isWip) {
      wb.addClause('st.source_team = @mineRole', { mineRole: { type: sql.NVarChar(32), value: role } });
    } else if (userId) {
      wb.addClause('st.processed_by = @mineUser', { mineUser: { type: sql.UniqueIdentifier, value: userId } });
    }
  }
  if (program && program !== 'ALL') {
    wb.addClause('st.program = @program', { program: { type: sql.NVarChar(120), value: program } });
  }
  if (q && q.trim()) {
    wb.addLikeSearch(
      [
        'st.transaction_id', 'st.transfer_id', 'st.part_number', 'st.mpn', 'st.tracking_id',
        'st.barcode', 'st.po_number', 'st.supplier_name', 'st.supplier_location',
        'st.rack', 'st.bin', 'st.recipient', 'st.reference_number',
      ],
      q
    );
  }
  if (startDate) {
    const sd = new Date(startDate);
    if (!Number.isNaN(sd.getTime())) {
      wb.addClause('st.transaction_date >= @sd', { sd: { type: sql.DateTime2(3), value: sd } });
    }
  }
  if (endDate) {
    const ed = new Date(endDate);
    if (!Number.isNaN(ed.getTime())) {
      ed.setHours(23, 59, 59, 999);
      wb.addClause('st.transaction_date <= @ed', { ed: { type: sql.DateTime2(3), value: ed } });
    }
  }

  const sortCol = TXN_SORT_MAP[sortBy] || 'st.transaction_date';
  const dir = sortOrder === 'asc' ? 'ASC' : 'DESC';
  const offset = (page - 1) * limit;

  const [listRes, countRes] = await Promise.all([
    executeQuery(
      `${SELECT_TXN_POPULATED}
       ${wb.toSql()}
       ORDER BY ${sortCol} ${dir}, st.id ${dir}
       OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      { ...wb.params, offset: { type: sql.Int, value: offset }, limit: { type: sql.Int, value: limit } }
    ),
    executeQuery(`SELECT COUNT(1) AS cnt FROM dbo.StockTransactions st ${wb.toSql()}`, wb.params),
  ]);

  const transactions = listRes.recordset.map((row) => {
    const mapped = mapStockTransaction(row);
    const isInward = INWARD_TYPES.includes(mapped.type);
    return {
      ...mapped,
      rawType: mapped.type,
      displayType: isInward ? 'INWARD' : 'OUTWARD',
      type: isInward ? 'INWARD' : 'OUTWARD',
    };
  });

  return { transactions, totalItems: Number(countRes.recordset[0]?.cnt || 0) };
};

const findTeamTransfers = async ({ isWip, role, type = 'ALL', team = 'ALL', q = '', page = 1, limit = 10 }) => {
  return findTransactions({
    role: isWip ? role : 'ADMIN',
    type,
    ...(isWip ? {} : team !== 'ALL' ? {} : {}),
    q,
    page,
    limit,
  }).then(async (res) => {
    if (!isWip && team && team !== 'ALL') {
      // Explicit cross-team transfer filter (either source or destination)
      const wb = new SqlWhereBuilder([
        `st.type IN (N'INWARD', N'TRANSFER_IN', N'OUTWARD', N'TEAM_RETURN')`,
        `(st.source_team = @t OR st.destination_team = @t)`,
      ]);
      wb.params.t = { type: sql.NVarChar(32), value: team };
      if (type === 'INWARD' || type === TRANSACTION_TYPES.TRANSFER_IN) {
        wb.addClause(`st.type IN (N'INWARD', N'TRANSFER_IN')`);
      } else if (type === 'OUTWARD' || type === TRANSACTION_TYPES.TEAM_RETURN) {
        wb.addClause(`st.type IN (N'OUTWARD', N'TEAM_RETURN')`);
      }
      if (q && q.trim()) {
        wb.addLikeSearch(
          ['st.transfer_id', 'st.transaction_id', 'st.request_id', 'st.part_number', 'st.mpn', 'st.tracking_id', 'st.barcode', 'st.supplier_name', 'st.supplier_location'],
          q
        );
      }
      const offset = (page - 1) * limit;
      const [listRes, countRes] = await Promise.all([
        executeQuery(
          `${SELECT_TXN_POPULATED} ${wb.toSql()} ORDER BY st.transaction_date DESC, st.id DESC OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
          { ...wb.params, offset: { type: sql.Int, value: offset }, limit: { type: sql.Int, value: limit } }
        ),
        executeQuery(`SELECT COUNT(1) AS cnt FROM dbo.StockTransactions st ${wb.toSql()}`, wb.params),
      ]);
      const INWARD_TYPES = [TRANSACTION_TYPES.INWARD, TRANSACTION_TYPES.TRANSFER_IN];
      return {
        transactions: listRes.recordset.map((row) => {
          const m = mapStockTransaction(row);
          return {
            ...m,
            rawType: m.type,
            displayType: INWARD_TYPES.includes(m.type) ? 'INWARD' : 'OUTWARD',
            type: INWARD_TYPES.includes(m.type) ? 'INWARD' : 'OUTWARD',
          };
        }),
        totalItems: Number(countRes.recordset[0]?.cnt || 0),
      };
    }
    return res;
  });
};

const getOutwardReportData = async ({ q, program, recipient, startDate, endDate, sortBy = 'transactionDate', sortOrder = 'desc', page = 1, limit = 15, exportAll = false }) => {
  const wb = new SqlWhereBuilder([`st.type = @outType`]);
  wb.params.outType = { type: sql.NVarChar(32), value: TRANSACTION_TYPES.OUTWARD };

  if (q && q.trim()) {
    wb.addLikeSearch(
      ['st.transaction_id', 'st.part_number', 'st.mpn', 'st.tracking_id', 'st.reference_number', 'st.recipient', 'st.supplier_name', 'st.supplier_location', 'st.storage_box'],
      q
    );
  }
  if (program && program !== 'ALL') {
    wb.addClause('st.program = @program', { program: { type: sql.NVarChar(120), value: program } });
  }
  if (recipient && recipient !== 'ALL') {
    const p = wb.nextParam('recip', `%${String(recipient.trim()).replace(/[\\%_\[\]]/g, (c) => `\\${c}`)}%`, sql.NVarChar(sql.MAX));
    wb.addClause(`st.recipient LIKE ${p} ESCAPE N'\\'`);
  }
  if (startDate) {
    const sd = new Date(startDate);
    if (!Number.isNaN(sd.getTime())) wb.addClause('st.transaction_date >= @sd', { sd: { type: sql.DateTime2(3), value: sd } });
  }
  if (endDate) {
    const ed = new Date(endDate);
    if (!Number.isNaN(ed.getTime())) {
      ed.setHours(23, 59, 59, 999);
      wb.addClause('st.transaction_date <= @ed', { ed: { type: sql.DateTime2(3), value: ed } });
    }
  }

  const sortCol = TXN_SORT_MAP[sortBy] || 'st.transaction_date';
  const dir = sortOrder === 'asc' ? 'ASC' : 'DESC';

  if (exportAll) {
    const allRes = await executeQuery(
      `${SELECT_TXN_POPULATED} ${wb.toSql()} ORDER BY ${sortCol} ${dir}`,
      wb.params
    );
    return { transactions: allRes.recordset.map(mapStockTransaction) };
  }

  const offset = (page - 1) * limit;
  const [listRes, summaryRes, recipRes] = await Promise.all([
    executeQuery(
      `${SELECT_TXN_POPULATED} ${wb.toSql()} ORDER BY ${sortCol} ${dir}, st.id ${dir} OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      { ...wb.params, offset: { type: sql.Int, value: offset }, limit: { type: sql.Int, value: limit } }
    ),
    executeQuery(
      `SELECT COUNT(1) AS total_txns,
              ISNULL(SUM(st.quantity), 0) AS total_qty,
              COUNT(DISTINCT st.part_number) AS distinct_parts
       FROM dbo.StockTransactions st ${wb.toSql()}`,
      wb.params
    ),
    executeQuery(
      `SELECT DISTINCT recipient FROM dbo.StockTransactions WHERE type = @outType`,
      { outType: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.OUTWARD } }
    ),
  ]);

  const sumRow = summaryRes.recordset[0] || {};
  return {
    transactions: listRes.recordset.map(mapStockTransaction),
    totalCount: Number(sumRow.total_txns || 0),
    totalQuantityIssued: Number(sumRow.total_qty || 0),
    distinctPartsCount: Number(sumRow.distinct_parts || 0),
    distinctRecipients: recipRes.recordset.map((r) => r.recipient).filter(Boolean).sort(),
  };
};

const getTransferReportData = async ({ category = 'ALL', team = 'ALL', q = '', startDate, endDate, page = 1, limit = 20 }) => {
  const wb = new SqlWhereBuilder();
  if (category === 'FLA_INWARD') {
    wb.addClause(`st.type = N'INWARD' AND (st.source_team = N'' OR st.source_team IS NULL)`);
  } else if (category === 'FLA_ISSUES') {
    wb.addClause(`st.type = N'OUTWARD'`);
  } else if (category === 'TEAM_RECEIPTS') {
    wb.addClause(`st.type = N'TRANSFER_IN'`);
  } else if (category === 'TEAM_RETURNS') {
    wb.addClause(`st.type = N'TEAM_RETURN'`);
  } else {
    wb.addClause(`st.type IN (N'INWARD', N'OUTWARD', N'TRANSFER_IN', N'TEAM_RETURN')`);
  }

  if (team && team !== 'ALL') {
    wb.addClause('(st.source_team = @tFilter OR st.destination_team = @tFilter)', {
      tFilter: { type: sql.NVarChar(32), value: team },
    });
  }
  if (q && q.trim()) {
    wb.addLikeSearch(
      ['st.transfer_id', 'st.transaction_id', 'st.request_id', 'st.part_number', 'st.mpn', 'st.tracking_id', 'st.recipient'],
      q
    );
  }
  if (startDate) {
    const sd = new Date(startDate);
    if (!Number.isNaN(sd.getTime())) wb.addClause('st.transaction_date >= @sd', { sd: { type: sql.DateTime2(3), value: sd } });
  }
  if (endDate) {
    const ed = new Date(endDate);
    if (!Number.isNaN(ed.getTime())) {
      ed.setHours(23, 59, 59, 999);
      wb.addClause('st.transaction_date <= @ed', { ed: { type: sql.DateTime2(3), value: ed } });
    }
  }

  const offset = (page - 1) * limit;
  const [listRes, countRes, catAggRes] = await Promise.all([
    executeQuery(
      `${SELECT_TXN_POPULATED} ${wb.toSql()} ORDER BY st.transaction_date DESC, st.id DESC OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      { ...wb.params, offset: { type: sql.Int, value: offset }, limit: { type: sql.Int, value: limit } }
    ),
    executeQuery(`SELECT COUNT(1) AS cnt FROM dbo.StockTransactions st ${wb.toSql()}`, wb.params),
    executeQuery(`
      SELECT
        type,
        CASE WHEN ISNULL(source_team, N'') <> N'' THEN 1 ELSE 0 END AS has_src,
        CASE WHEN ISNULL(destination_team, N'') <> N'' THEN 1 ELSE 0 END AS has_dst,
        SUM(quantity) AS units,
        COUNT(1) AS cnt
      FROM dbo.StockTransactions
      GROUP BY
        type,
        CASE WHEN ISNULL(source_team, N'') <> N'' THEN 1 ELSE 0 END,
        CASE WHEN ISNULL(destination_team, N'') <> N'' THEN 1 ELSE 0 END
    `),
  ]);

  return {
    transactions: listRes.recordset.map(mapStockTransaction),
    totalItems: Number(countRes.recordset[0]?.cnt || 0),
    categoryBreakdownRows: catAggRes.recordset,
  };
};

const getIssueHistoryData = async ({
  role,
  team = 'ALL',
  sourceTeam = 'ALL',
  q = '',
  partNumber = '',
  issueId = '',
  fromDate = '',
  toDate = '',
  page = 1,
  limit = 10,
}) => {
  const isWip = WIP_ROLES.includes(role);
  const wb = new SqlWhereBuilder([`st.type = @transferInType`]);
  wb.params.transferInType = { type: sql.NVarChar(32), value: TRANSACTION_TYPES.TRANSFER_IN };

  if (isWip) {
    wb.addClause('st.destination_team = @destRole', { destRole: { type: sql.NVarChar(32), value: role } });
  } else if (role === 'FLA') {
    if (team && team !== 'ALL') {
      wb.addClause('st.destination_team = @targetTeam', { targetTeam: { type: sql.NVarChar(32), value: team } });
      if (team !== 'FLA') wb.addClause(`st.source_team = N'FLA'`);
    } else {
      wb.addClause(`(st.source_team = N'FLA' OR st.destination_team = N'FLA')`);
    }
  } else if (team && team !== 'ALL') {
    wb.addClause('st.destination_team = @targetTeam', { targetTeam: { type: sql.NVarChar(32), value: team } });
  }

  if (!isWip && sourceTeam && sourceTeam !== 'ALL') {
    wb.addClause('st.source_team = @srcTeam', { srcTeam: { type: sql.NVarChar(32), value: sourceTeam } });
  }
  if (partNumber && partNumber.trim()) {
    wb.addLikeSearch(['st.part_number'], partNumber);
  }
  if (issueId && issueId.trim()) {
    wb.addLikeSearch(['st.transfer_id', 'st.transaction_id', 'st.request_id'], issueId);
  }
  if (q && q.trim()) {
    wb.addLikeSearch(
      ['st.transfer_id', 'st.transaction_id', 'st.request_id', 'st.part_number', 'st.mpn', 'st.tracking_id', 'st.barcode', 'st.purpose', 'st.remarks', 'st.processed_by_name'],
      q
    );
  }
  if (fromDate) {
    const fd = new Date(`${fromDate}T00:00:00.000+05:30`);
    if (!Number.isNaN(fd.getTime())) wb.addClause('st.transaction_date >= @fd', { fd: { type: sql.DateTime2(3), value: fd } });
  }
  if (toDate) {
    const td = new Date(`${toDate}T23:59:59.999+05:30`);
    if (!Number.isNaN(td.getTime())) wb.addClause('st.transaction_date <= @td', { td: { type: sql.DateTime2(3), value: td } });
  }

  const offset = (page - 1) * limit;
  const [listRes, aggRes] = await Promise.all([
    executeQuery(
      `${SELECT_TXN_POPULATED} ${wb.toSql()} ORDER BY st.transaction_date DESC, st.id DESC OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      { ...wb.params, offset: { type: sql.Int, value: offset }, limit: { type: sql.Int, value: limit } }
    ),
    executeQuery(
      `SELECT COUNT(1) AS cnt, ISNULL(SUM(st.quantity), 0) AS total_qty FROM dbo.StockTransactions st ${wb.toSql()}`,
      wb.params
    ),
  ]);

  const txns = listRes.recordset.map(mapStockTransaction);
  const agg = aggRes.recordset[0] || {};
  return {
    txns,
    totalItems: Number(agg.cnt || 0),
    totalQuantityIssued: Number(agg.total_qty || 0),
  };
};

const findIssueHistoryById = async (id) => {
  if (!isValidUuid(String(id || ''))) return null;
  const res = await executeQuery(
    `${SELECT_TXN_POPULATED}
     WHERE st.id = @id AND st.type = @transferInType AND st.source_team = N'FLA'`,
    {
      id: { type: sql.UniqueIdentifier, value: String(id).trim() },
      transferInType: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.TRANSFER_IN },
    }
  );
  return mapStockTransaction(res.recordset[0]);
};

const getWipRecentTransactions = async (role) => {
  const [receiptsRes, txnsRes] = await Promise.all([
    executeQuery(
      `SELECT TOP 5 st.* FROM dbo.StockTransactions st
       WHERE st.type = @transferInType AND st.destination_team = @role
       ORDER BY st.transaction_date DESC`,
      {
        transferInType: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.TRANSFER_IN },
        role: { type: sql.NVarChar(32), value: role },
      }
    ),
    executeQuery(
      `SELECT TOP 8 st.* FROM dbo.StockTransactions st
       WHERE (st.type IN (N'INWARD', N'TRANSFER_IN') AND st.destination_team = @role)
          OR (st.type IN (N'OUTWARD', N'TEAM_RETURN') AND st.source_team = @role)
       ORDER BY st.transaction_date DESC`,
      { role: { type: sql.NVarChar(32), value: role } }
    ),
  ]);
  return {
    myRecentReceipts: receiptsRes.recordset.map(mapStockTransaction),
    myRecentTransactions: txnsRes.recordset.map(mapStockTransaction),
  };
};

const getAdminDashboardTransactionMetrics = async (startOfToday, sevenDaysAgo) => {
  const [todayInRes, todayOutRes, recentTransfersRes, trendsRes, recentInRes, recentOutRes] = await Promise.all([
    executeQuery(
      `SELECT ISNULL(SUM(quantity), 0) AS total_qty, COUNT(1) AS cnt
       FROM dbo.StockTransactions WHERE type = N'INWARD' AND transaction_date >= @today`,
      { today: { type: sql.DateTime2(3), value: startOfToday } }
    ),
    executeQuery(
      `SELECT ISNULL(SUM(quantity), 0) AS total_qty, COUNT(1) AS cnt
       FROM dbo.StockTransactions WHERE type = N'OUTWARD' AND transaction_date >= @today`,
      { today: { type: sql.DateTime2(3), value: startOfToday } }
    ),
    executeQuery(
      `SELECT TOP 8 st.* FROM dbo.StockTransactions st
       WHERE st.type IN (N'TRANSFER_IN', N'TEAM_RETURN')
       ORDER BY st.transaction_date DESC`
    ),
    executeQuery(
      `SELECT CONVERT(varchar(10), transaction_date, 23) AS dt, type, SUM(quantity) AS total_qty, COUNT(1) AS cnt
       FROM dbo.StockTransactions
       WHERE transaction_date >= @sevenDaysAgo AND type IN (N'INWARD', N'OUTWARD')
       GROUP BY CONVERT(varchar(10), transaction_date, 23), type`,
      { sevenDaysAgo: { type: sql.DateTime2(3), value: sevenDaysAgo } }
    ),
    executeQuery(
      `SELECT TOP 5 st.*, u.name AS proc_by_name FROM dbo.StockTransactions st
       LEFT JOIN dbo.Users u ON u.id = st.processed_by
       WHERE st.type = N'INWARD' ORDER BY st.transaction_date DESC`
    ),
    executeQuery(
      `SELECT TOP 5 st.*, u.name AS proc_by_name FROM dbo.StockTransactions st
       LEFT JOIN dbo.Users u ON u.id = st.processed_by
       WHERE st.type = N'OUTWARD' ORDER BY st.transaction_date DESC`
    ),
  ]);

  return {
    todaysInward: Number(todayInRes.recordset[0]?.total_qty || 0),
    todaysInwardCount: Number(todayInRes.recordset[0]?.cnt || 0),
    todaysOutward: Number(todayOutRes.recordset[0]?.total_qty || 0),
    todaysOutwardCount: Number(todayOutRes.recordset[0]?.cnt || 0),
    recentTransfers: recentTransfersRes.recordset.map(mapStockTransaction),
    trendsRows: trendsRes.recordset,
    recentInward: recentInRes.recordset.map(mapStockTransaction),
    recentOutward: recentOutRes.recordset.map(mapStockTransaction),
  };
};

const getRecentTransactionsFeed = async (limit = 10) => {
  const res = await executeQuery(
    `SELECT TOP (@limit) st.*, u.name AS proc_by_name, u.email AS proc_by_email, u.team AS proc_by_team
     FROM dbo.StockTransactions st
     LEFT JOIN dbo.Users u ON u.id = st.processed_by
     ORDER BY st.transaction_date DESC`,
    { limit: { type: sql.Int, value: limit } }
  );
  return res.recordset.map(mapStockTransaction);
};

const countAllTransactions = async () => {
  const res = await executeQuery('SELECT COUNT(1) AS cnt FROM dbo.StockTransactions');
  return Number(res.recordset[0]?.cnt || 0);
};

module.exports = {
  findByIdempotencyKey,
  findById,
  findByInventoryRecord,
  receiveAdditionalStockTransactional,
  findTransactions,
  findTeamTransfers,
  getOutwardReportData,
  getTransferReportData,
  getIssueHistoryData,
  findIssueHistoryById,
  getWipRecentTransactions,
  getAdminDashboardTransactionMetrics,
  getRecentTransactionsFeed,
  countAllTransactions,
};
