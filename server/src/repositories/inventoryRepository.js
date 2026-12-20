const { sql, newUuid, isValidUuid, executeQuery, executeTransaction } = require('../config/db');
const { TRANSACTION_TYPES } = require('../config/constants');
const { SqlWhereBuilder, mapInventoryRecord } = require('./mappers');
const { ensureSupplier, ensureProgram, ensurePurchaseOrder, recordAuditLog } = require('./settingsRepository');

const SORT_COLUMN_MAP = {
  lastInwardDate: 'ir.last_inward_date',
  partNumber: 'ir.part_number',
  mpn: 'ir.mpn',
  trackingId: 'ir.tracking_id',
  barcode: 'ir.barcode',
  program: 'ir.program',
  availableQuantity: 'ir.available_quantity',
  minStockThreshold: 'ir.min_stock_threshold',
  rack: 'ir.rack',
  bin: 'ir.bin',
  createdAt: 'ir.created_at',
  updatedAt: 'ir.updated_at',
};

const SELECT_WITH_USERS = `
  SELECT ir.*,
         cu.name AS created_by_name, cu.email AS created_by_email, cu.team AS created_by_team, cu.role AS created_by_role,
         uu.name AS updated_by_name, uu.email AS updated_by_email, uu.team AS updated_by_team, uu.role AS updated_by_role
  FROM dbo.InventoryRecords ir
  LEFT JOIN dbo.Users cu ON cu.id = ir.created_by
  LEFT JOIN dbo.Users uu ON uu.id = ir.updated_by
`;

const buildInventoryWhere = ({
  q,
  program,
  destinationTeam,
  rack,
  bin,
  storageBox,
  stockStatus,
}) => {
  const wb = new SqlWhereBuilder(['ir.active = 1']);

  if (q && q.trim()) {
    wb.addLikeSearch(
      [
        'ir.part_number',
        'ir.mpn',
        'ir.supplier_name',
        'ir.tracking_id',
        'ir.barcode',
        'ir.po_number',
        'ir.rack',
        'ir.bin',
        'ir.storage_box',
      ],
      q
    );
  }
  if (program && program !== 'ALL') {
    wb.addClause('ir.program = @program', { program: { type: sql.NVarChar(120), value: program } });
  }
  if (destinationTeam && destinationTeam !== 'ALL') {
    wb.addClause('ir.destination_team = @destTeam', {
      destTeam: { type: sql.NVarChar(32), value: destinationTeam },
    });
  }
  if (rack && rack !== 'ALL') {
    wb.addClause('ir.rack = @rack', { rack: { type: sql.NVarChar(120), value: rack.toUpperCase().trim() } });
  }
  if (bin && bin !== 'ALL') {
    wb.addClause('ir.bin = @bin', { bin: { type: sql.NVarChar(120), value: bin.toUpperCase().trim() } });
  }
  if (storageBox && storageBox !== 'ALL') {
    wb.addClause('ir.storage_box = @storageBox', {
      storageBox: { type: sql.NVarChar(250), value: storageBox.toUpperCase().trim() },
    });
  }

  if (stockStatus === 'IN_STOCK') {
    wb.addClause('ir.available_quantity > 0');
  } else if (stockStatus === 'LOW_STOCK') {
    wb.addClause('ir.available_quantity > 0 AND ir.available_quantity <= ir.min_stock_threshold');
  } else if (stockStatus === 'OUT_OF_STOCK' || stockStatus === 'CRITICAL_STOCK') {
    wb.addClause('ir.available_quantity = 0');
  }

  return wb;
};

const findInventory = async ({
  q,
  program,
  destinationTeam,
  rack,
  bin,
  storageBox,
  stockStatus,
  sortBy = 'lastInwardDate',
  sortOrder = 'desc',
  page = 1,
  limit = 10,
}) => {
  const wb = buildInventoryWhere({ q, program, destinationTeam, rack, bin, storageBox, stockStatus });
  const sortCol = SORT_COLUMN_MAP[sortBy] || 'ir.last_inward_date';
  const dir = sortOrder === 'asc' ? 'ASC' : 'DESC';
  const orderBy = `ORDER BY ${sortCol} ${dir}, ir.id DESC`;
  const offset = (page - 1) * limit;

  const binWhere = rack && rack !== 'ALL' ? 'WHERE active = 1 AND rack = @binRack' : 'WHERE active = 1';
  const binParams = rack && rack !== 'ALL' ? { binRack: { type: sql.NVarChar(120), value: rack.toUpperCase().trim() } } : {};

  const [itemsRes, countRes, progRes, rackRes, binRes, boxRes] = await Promise.all([
    executeQuery(
      `${SELECT_WITH_USERS}
       ${wb.toSql()}
       ${orderBy}
       OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      {
        ...wb.params,
        offset: { type: sql.Int, value: offset },
        limit: { type: sql.Int, value: limit },
      }
    ),
    executeQuery(`SELECT COUNT(1) AS cnt FROM dbo.InventoryRecords ir ${wb.toSql()}`, wb.params),
    executeQuery('SELECT DISTINCT program FROM dbo.InventoryRecords WHERE active = 1'),
    executeQuery('SELECT DISTINCT rack FROM dbo.InventoryRecords WHERE active = 1'),
    executeQuery(`SELECT DISTINCT bin FROM dbo.InventoryRecords ${binWhere}`, binParams),
    executeQuery('SELECT DISTINCT storage_box FROM dbo.InventoryRecords WHERE active = 1'),
  ]);

  return {
    items: itemsRes.recordset.map(mapInventoryRecord),
    totalItems: Number(countRes.recordset[0]?.cnt || 0),
    distinctPrograms: progRes.recordset.map((r) => r.program).filter(Boolean),
    distinctRacks: rackRes.recordset.map((r) => r.rack).filter(Boolean),
    distinctBins: binRes.recordset.map((r) => r.bin).filter(Boolean),
    distinctBoxes: boxRes.recordset.map((r) => r.storage_box).filter(Boolean),
  };
};

const findAllActiveForExport = async ({ q, program, rack, bin, storageBox, stockStatus, sortBy = 'program', sortOrder = 'asc' } = {}) => {
  const wb = buildInventoryWhere({ q, program, rack, bin, storageBox, stockStatus });
  const sortCol = SORT_COLUMN_MAP[sortBy] || 'ir.program';
  const dir = sortOrder === 'desc' ? 'DESC' : 'ASC';
  const res = await executeQuery(
    `${SELECT_WITH_USERS} ${wb.toSql()} ORDER BY ${sortCol} ${dir}, ir.part_number ASC`,
    wb.params
  );
  return res.recordset.map(mapInventoryRecord);
};

const findById = async (id, { activeOnly = false, withUsers = false } = {}, tx = null) => {
  if (!isValidUuid(String(id || ''))) return null;
  const activeClause = activeOnly ? 'AND ir.active = 1' : '';
  const query = withUsers
    ? `${SELECT_WITH_USERS} WHERE ir.id = @id ${activeClause}`
    : `SELECT TOP 1 ir.* FROM dbo.InventoryRecords ir WHERE ir.id = @id ${activeClause}`;
  const res = await executeQuery(
    query,
    { id: { type: sql.UniqueIdentifier, value: String(id).trim() } },
    tx
  );
  return mapInventoryRecord(res.recordset[0]);
};

const findByIdentifier = async ({ inventoryRecordId = null, trackingId = '', barcode = '' }, tx = null) => {
  if (inventoryRecordId) {
    return findById(inventoryRecordId, { activeOnly: true }, tx);
  }
  const cleanIdentifier = String(barcode || trackingId || '').trim().toUpperCase();
  if (!cleanIdentifier) return null;
  const res = await executeQuery(
    `SELECT TOP 1 ir.* FROM dbo.InventoryRecords ir
     WHERE ir.active = 1 AND (ir.tracking_id = @ident OR ir.barcode = @ident OR ir.part_number = @ident)`,
    { ident: { type: sql.NVarChar(120), value: cleanIdentifier } },
    tx
  );
  return mapInventoryRecord(res.recordset[0]);
};

const findByTrackingId = async (trackingId, excludeId = null, tx = null) => {
  const clean = String(trackingId || '').trim().toUpperCase();
  if (!clean) return null;
  const excludeSql = excludeId ? 'AND id <> @excludeId' : '';
  const res = await executeQuery(
    `SELECT TOP 1 * FROM dbo.InventoryRecords WHERE tracking_id = @trk ${excludeSql}`,
    {
      trk: { type: sql.NVarChar(120), value: clean },
      ...(excludeId ? { excludeId: { type: sql.UniqueIdentifier, value: excludeId } } : {}),
    },
    tx
  );
  return mapInventoryRecord(res.recordset[0]);
};

const existsByBarcode = async (barcode, tx = null) => {
  const clean = String(barcode || '').trim().toUpperCase();
  if (!clean) return false;
  const res = await executeQuery(
    `SELECT TOP 1 1 AS hit FROM dbo.InventoryRecords WHERE barcode = @bc`,
    { bc: { type: sql.NVarChar(120), value: clean } },
    tx
  );
  return Boolean(res.recordset[0]);
};

const getAllBarcodesAndTrackings = async () => {
  const res = await executeQuery('SELECT id, tracking_id, barcode, part_number, mpn, available_quantity, min_stock_threshold, rack, bin, storage_box FROM dbo.InventoryRecords');
  return res.recordset.map((r) => ({
    _id: r.id,
    trackingId: r.tracking_id || '',
    barcode: r.barcode || '',
    partNumber: r.part_number,
    mpn: r.mpn,
    availableQuantity: Number(r.available_quantity ?? 0),
    minStockThreshold: Number(r.min_stock_threshold ?? 10),
    rack: r.rack,
    bin: r.bin,
    storageBox: r.storage_box,
  }));
};

const findByPartNumber = async (partNumber, { activeOnly = true, tx = null } = {}) => {
  const cleanPart = String(partNumber || '').trim().toUpperCase();
  if (!cleanPart) return [];
  const activeSql = activeOnly ? 'AND active = 1' : '';
  const res = await executeQuery(
    `SELECT * FROM dbo.InventoryRecords WHERE part_number = @pn ${activeSql} ORDER BY last_inward_date DESC, id DESC`,
    { pn: { type: sql.NVarChar(120), value: cleanPart } },
    tx
  );
  return res.recordset.map(mapInventoryRecord);
};

const findActiveOrderedLotsForPart = async (partNumber, tx = null) => {
  const cleanPart = String(partNumber || '').trim().toUpperCase();
  if (!cleanPart) return [];
  const res = await executeQuery(
    `SELECT * FROM dbo.InventoryRecords
     WHERE active = 1 AND part_number = @pn
     ORDER BY last_inward_date ASC, created_at ASC, id ASC`,
    { pn: { type: sql.NVarChar(120), value: cleanPart } },
    tx
  );
  return res.recordset.map(mapInventoryRecord);
};

const findActiveByIds = async (ids = [], tx = null) => {
  const validIds = (ids || []).map((x) => String(x || '').trim()).filter(isValidUuid);
  if (validIds.length === 0) return [];
  const params = {};
  const placeholders = validIds.map((idVal, idx) => {
    const k = `id_${idx}`;
    params[k] = { type: sql.UniqueIdentifier, value: idVal };
    return `@${k}`;
  });
  const res = await executeQuery(
    `SELECT * FROM dbo.InventoryRecords WHERE active = 1 AND id IN (${placeholders.join(',')})`,
    params,
    tx
  );
  return res.recordset.map(mapInventoryRecord);
};

const findActiveByPartNumbers = async (partNumbers = [], tx = null) => {
  const cleanParts = Array.from(
    new Set((partNumbers || []).map((p) => String(p || '').trim().toUpperCase()).filter(Boolean))
  );
  if (cleanParts.length === 0) return [];
  const params = {};
  const placeholders = cleanParts.map((p, idx) => {
    const k = `pn_${idx}`;
    params[k] = { type: sql.NVarChar(120), value: p };
    return `@${k}`;
  });
  const res = await executeQuery(
    `SELECT * FROM dbo.InventoryRecords
     WHERE active = 1 AND part_number IN (${placeholders.join(',')})
     ORDER BY available_quantity DESC, created_at ASC`,
    params,
    tx
  );
  return res.recordset.map(mapInventoryRecord);
};

const getDistinctPrograms = async () => {
  const res = await executeQuery('SELECT DISTINCT program FROM dbo.InventoryRecords WHERE active = 1');
  return res.recordset.map((r) => r.program).filter(Boolean);
};

const countActiveRecords = async () => {
  const res = await executeQuery('SELECT COUNT(1) AS cnt FROM dbo.InventoryRecords WHERE active = 1');
  return Number(res.recordset[0]?.cnt || 0);
};

const countAllRecords = async () => {
  const res = await executeQuery('SELECT COUNT(1) AS cnt FROM dbo.InventoryRecords');
  return Number(res.recordset[0]?.cnt || 0);
};

const createInventoryPartTransactional = async ({
  partData,
  user = null,
  inwardTxnId = '',
  inwardReference = '',
  inwardRemarks = '',
  externalTx = null,
}) => {
  const run = async (tx) => {
    const recordId = newUuid();
    const now = partData.lastInwardDate instanceof Date ? partData.lastInwardDate : new Date();
    const supplierId = partData.supplierName
      ? await ensureSupplier(partData.supplierName, partData.supplierLocation || partData.supplierDetails || '', tx)
      : null;

    await ensureProgram(partData.program, tx);
    if (partData.poNumber) {
      await ensurePurchaseOrder(partData.poNumber, partData.supplierName, partData.program, user?._id || null, tx);
    }

    await executeQuery(
      `INSERT INTO dbo.InventoryRecords (
        id, part_number, mpn, supplier_id, supplier_name, supplier_details, supplier_location,
        tracking_id, barcode, program, destination_team, destination_team_label, po_number,
        tracking_mode, available_quantity, min_stock_threshold, rack, bin, storage_box,
        remarks, last_inward_date, active, created_by, updated_by, created_at, updated_at
      ) VALUES (
        @id, @partNumber, @mpn, @supplierId, @supplierName, @supplierDetails, @supplierLocation,
        @trackingId, @barcode, @program, @destTeam, @destLabel, @poNumber,
        @trackingMode, @availQty, @minThresh, @rack, @bin, @storageBox,
        @remarks, @lastInwardDate, 1, @createdBy, @updatedBy, @now, @now
      )`,
      {
        id: { type: sql.UniqueIdentifier, value: recordId },
        partNumber: { type: sql.NVarChar(120), value: partData.partNumber },
        mpn: { type: sql.NVarChar(120), value: partData.mpn },
        supplierId: { type: sql.UniqueIdentifier, value: supplierId },
        supplierName: { type: sql.NVarChar(200), value: partData.supplierName || '' },
        supplierDetails: { type: sql.NVarChar(300), value: partData.supplierDetails || '' },
        supplierLocation: { type: sql.NVarChar(200), value: partData.supplierLocation || '' },
        trackingId: { type: sql.NVarChar(120), value: partData.trackingId || '' },
        barcode: { type: sql.NVarChar(120), value: partData.barcode },
        program: { type: sql.NVarChar(120), value: partData.program },
        destTeam: { type: sql.NVarChar(32), value: partData.destinationTeam || '' },
        destLabel: { type: sql.NVarChar(64), value: partData.destinationTeamLabel || '' },
        poNumber: { type: sql.NVarChar(100), value: partData.poNumber || '' },
        trackingMode: { type: sql.NVarChar(32), value: partData.trackingMode || 'QUANTITY' },
        availQty: { type: sql.Int, value: Number(partData.availableQuantity ?? 0) },
        minThresh: { type: sql.Int, value: Number(partData.minStockThreshold ?? 10) },
        rack: { type: sql.NVarChar(120), value: partData.rack },
        bin: { type: sql.NVarChar(120), value: partData.bin },
        storageBox: { type: sql.NVarChar(250), value: partData.storageBox },
        remarks: { type: sql.NVarChar(sql.MAX), value: partData.remarks || '' },
        lastInwardDate: { type: sql.DateTime2(3), value: now },
        createdBy: { type: sql.UniqueIdentifier, value: user?._id || partData.createdBy || null },
        updatedBy: { type: sql.UniqueIdentifier, value: user?._id || partData.updatedBy || null },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    // Barcode registry row
    await executeQuery(
      `INSERT INTO dbo.BarcodeRecords (id, inventory_record_id, barcode, format, part_number, created_at)
       VALUES (@bid, @invId, @barcode, N'CODE128', @partNumber, @now)`,
      {
        bid: { type: sql.UniqueIdentifier, value: newUuid() },
        invId: { type: sql.UniqueIdentifier, value: recordId },
        barcode: { type: sql.NVarChar(120), value: partData.barcode },
        partNumber: { type: sql.NVarChar(120), value: partData.partNumber },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    // FLA Central TeamInventory balance
    const qty = Number(partData.availableQuantity ?? 0);
    await executeQuery(
      `INSERT INTO dbo.TeamInventories (
        id, inventory_record_id, owning_team, available_quantity, received_quantity,
        assigned_location, rack, pin, bin, location_status, location_assigned_at,
        location_assigned_by, location_assigned_by_name, received_date, last_transferred_by, active, created_at, updated_at
      ) VALUES (
        @tid, @invId, N'FLA', @qty, @qty,
        @loc, @rack, @bin, @bin, N'ASSIGNED', @now,
        @userId, @userName, @now, @userId, 1, @now, @now
      )`,
      {
        tid: { type: sql.UniqueIdentifier, value: newUuid() },
        invId: { type: sql.UniqueIdentifier, value: recordId },
        qty: { type: sql.Int, value: qty },
        loc: { type: sql.NVarChar(250), value: partData.storageBox },
        rack: { type: sql.NVarChar(120), value: partData.rack },
        bin: { type: sql.NVarChar(120), value: partData.bin },
        userId: { type: sql.UniqueIdentifier, value: user?._id || null },
        userName: { type: sql.NVarChar(150), value: user?.name || 'FLA' },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    if (qty > 0 && inwardTxnId) {
      await executeQuery(
        `INSERT INTO dbo.StockTransactions (
          id, transaction_id, type, inventory_record_id, part_number, mpn, tracking_id, barcode,
          program, rack, bin, storage_box, quantity, previous_quantity, new_quantity,
          transaction_date, destination_team, recipient, po_number, supplier_name, supplier_details,
          supplier_location, reference_number, remarks, processed_by, processed_by_name, created_at, updated_at
        ) VALUES (
          @txRowId, @txnId, @type, @invId, @partNumber, @mpn, @trackingId, @barcode,
          @program, @rack, @bin, @storageBox, @qty, 0, @qty,
          @txDate, N'FLA', N'FLA Central Inventory', @poNumber, @supName, @supDet,
          @supLoc, @refNum, @remarks, @procBy, @procName, @now, @now
        )`,
        {
          txRowId: { type: sql.UniqueIdentifier, value: newUuid() },
          txnId: { type: sql.NVarChar(100), value: inwardTxnId },
          type: { type: sql.NVarChar(32), value: TRANSACTION_TYPES.INWARD },
          invId: { type: sql.UniqueIdentifier, value: recordId },
          partNumber: { type: sql.NVarChar(120), value: partData.partNumber },
          mpn: { type: sql.NVarChar(120), value: partData.mpn },
          trackingId: { type: sql.NVarChar(120), value: partData.trackingId || '' },
          barcode: { type: sql.NVarChar(120), value: partData.barcode },
          program: { type: sql.NVarChar(120), value: partData.program },
          rack: { type: sql.NVarChar(120), value: partData.rack },
          bin: { type: sql.NVarChar(120), value: partData.bin },
          storageBox: { type: sql.NVarChar(250), value: partData.storageBox },
          qty: { type: sql.Int, value: qty },
          txDate: { type: sql.DateTime2(3), value: now },
          poNumber: { type: sql.NVarChar(100), value: partData.poNumber || '' },
          supName: { type: sql.NVarChar(200), value: partData.supplierName || '' },
          supDet: { type: sql.NVarChar(300), value: partData.supplierDetails || '' },
          supLoc: { type: sql.NVarChar(200), value: partData.supplierLocation || '' },
          refNum: { type: sql.NVarChar(150), value: inwardReference || partData.poNumber || '' },
          remarks: { type: sql.NVarChar(sql.MAX), value: inwardRemarks || 'Initial Part Registration' },
          procBy: { type: sql.UniqueIdentifier, value: user?._id || null },
          procName: { type: sql.NVarChar(150), value: user?.name || 'System Operator' },
          now: { type: sql.DateTime2(3), value: now },
        },
        tx
      );
    }

    await recordAuditLog(
      {
        category: 'INVENTORY',
        operation: 'CREATE',
        actorId: user?._id || null,
        actorRole: user?.role || '',
        actorName: user?.name || '',
        entityType: 'InventoryRecord',
        entityId: recordId,
        partNumber: partData.partNumber,
        quantityChange: qty,
        sourceTeam: 'EXTERNAL',
        destinationTeam: 'FLA',
        details: { barcode: partData.barcode, rack: partData.rack, bin: partData.bin },
      },
      tx
    );

    return findById(recordId, { activeOnly: false }, tx);
  };

  return externalTx ? run(externalTx) : executeTransaction(run);
};

const updateInventoryMetadataTransactional = async (id, fields, user = null) => {
  return executeTransaction(async (tx) => {
    const existing = await findById(id, { activeOnly: true }, tx);
    if (!existing) return null;

    const now = new Date();
    const nextSupplierName = fields.supplierName !== undefined ? fields.supplierName : existing.supplierName;
    const nextSupplierLoc = fields.supplierLocation !== undefined ? fields.supplierLocation : existing.supplierLocation;
    const supplierId = nextSupplierName
      ? await ensureSupplier(nextSupplierName, nextSupplierLoc || fields.supplierDetails || existing.supplierDetails, tx)
      : existing.supplierId;
    const nextProg = fields.program !== undefined ? fields.program : existing.program;
    const nextPo = fields.poNumber !== undefined ? fields.poNumber : existing.poNumber;

    await ensureProgram(nextProg, tx);
    if (nextPo) {
      await ensurePurchaseOrder(nextPo, nextSupplierName, nextProg, user?._id || null, tx);
    }

    const nextRack = fields.rack !== undefined ? fields.rack : existing.rack;
    const nextBin = fields.bin !== undefined ? fields.bin : existing.bin;
    const nextBox = `${nextRack} / ${nextBin}`;

    await executeQuery(
      `UPDATE dbo.InventoryRecords
       SET part_number = @partNumber,
           mpn = @mpn,
           supplier_id = @supplierId,
           supplier_name = @supplierName,
           supplier_details = @supplierDetails,
           supplier_location = @supplierLocation,
           tracking_id = @trackingId,
           tracking_mode = @trackingMode,
           rack = @rack,
           bin = @bin,
           storage_box = @storageBox,
           min_stock_threshold = @minThresh,
           remarks = @remarks,
           po_number = @poNumber,
           program = @program,
           destination_team = @destTeam,
           destination_team_label = @destLabel,
           updated_by = @updatedBy,
           updated_at = @now
       WHERE id = @id`,
      {
        id: { type: sql.UniqueIdentifier, value: id },
        partNumber: { type: sql.NVarChar(120), value: fields.partNumber !== undefined ? fields.partNumber : existing.partNumber },
        mpn: { type: sql.NVarChar(120), value: fields.mpn !== undefined ? fields.mpn : existing.mpn },
        supplierId: { type: sql.UniqueIdentifier, value: supplierId },
        supplierName: { type: sql.NVarChar(200), value: nextSupplierName || '' },
        supplierDetails: { type: sql.NVarChar(300), value: fields.supplierDetails !== undefined ? fields.supplierDetails : existing.supplierDetails },
        supplierLocation: { type: sql.NVarChar(200), value: nextSupplierLoc || '' },
        trackingId: { type: sql.NVarChar(120), value: fields.trackingId !== undefined ? fields.trackingId : existing.trackingId },
        trackingMode: { type: sql.NVarChar(32), value: fields.trackingMode !== undefined ? fields.trackingMode : existing.trackingMode },
        rack: { type: sql.NVarChar(120), value: nextRack },
        bin: { type: sql.NVarChar(120), value: nextBin },
        storageBox: { type: sql.NVarChar(250), value: nextBox },
        minThresh: { type: sql.Int, value: fields.minStockThreshold !== undefined ? Number(fields.minStockThreshold) : existing.minStockThreshold },
        remarks: { type: sql.NVarChar(sql.MAX), value: fields.remarks !== undefined ? fields.remarks : existing.remarks },
        poNumber: { type: sql.NVarChar(100), value: nextPo || '' },
        program: { type: sql.NVarChar(120), value: nextProg },
        destTeam: { type: sql.NVarChar(32), value: fields.destinationTeam !== undefined ? fields.destinationTeam : existing.destinationTeam },
        destLabel: { type: sql.NVarChar(64), value: fields.destinationTeamLabel !== undefined ? fields.destinationTeamLabel : existing.destinationTeamLabel },
        updatedBy: { type: sql.UniqueIdentifier, value: user?._id || null },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    await executeQuery(
      `UPDATE dbo.TeamInventories
       SET rack = @rack, pin = @bin, bin = @bin, assigned_location = @box, updated_at = @now
       WHERE inventory_record_id = @id AND owning_team = N'FLA'`,
      {
        id: { type: sql.UniqueIdentifier, value: id },
        rack: { type: sql.NVarChar(120), value: nextRack },
        bin: { type: sql.NVarChar(120), value: nextBin },
        box: { type: sql.NVarChar(250), value: nextBox },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    return findById(id, { activeOnly: true }, tx);
  });
};

const getDeleteDependencies = async (id) => {
  const [balRes, txnRes, reqRes] = await Promise.all([
    executeQuery(
      `SELECT available_quantity, owning_team FROM dbo.TeamInventories WHERE inventory_record_id = @id`,
      { id: { type: sql.UniqueIdentifier, value: id } }
    ),
    executeQuery(
      `SELECT COUNT(1) AS cnt FROM dbo.StockTransactions WHERE inventory_record_id = @id`,
      { id: { type: sql.UniqueIdentifier, value: id } }
    ),
    executeQuery(
      `SELECT COUNT(DISTINCT r.id) AS cnt
       FROM dbo.ComponentRequests r
       LEFT JOIN dbo.ComponentRequestItems i ON i.component_request_id = r.id
       WHERE r.inventory_record_id = @id OR i.inventory_record_id = @id`,
      { id: { type: sql.UniqueIdentifier, value: id } }
    ),
  ]);

  return {
    teamBalances: balRes.recordset.map((b) => ({
      availableQuantity: Number(b.available_quantity ?? 0),
      owningTeam: b.owning_team,
    })),
    txnCount: Number(txnRes.recordset[0]?.cnt || 0),
    reqCount: Number(reqRes.recordset[0]?.cnt || 0),
  };
};

const deleteCleanInventoryTransactional = async (id) => {
  return executeTransaction(async (tx) => {
    await executeQuery(
      `DELETE FROM dbo.Notifications WHERE inventory_record_id = @id`,
      { id: { type: sql.UniqueIdentifier, value: id } },
      tx
    );
    await executeQuery(
      `DELETE FROM dbo.TeamInventories WHERE inventory_record_id = @id`,
      { id: { type: sql.UniqueIdentifier, value: id } },
      tx
    );
    await executeQuery(
      `DELETE FROM dbo.BarcodeRecords WHERE inventory_record_id = @id`,
      { id: { type: sql.UniqueIdentifier, value: id } },
      tx
    );
    await executeQuery(
      `DELETE FROM dbo.InventoryRecords WHERE id = @id`,
      { id: { type: sql.UniqueIdentifier, value: id } },
      tx
    );
  });
};

const deactivateInventoryTransactional = async (id, userId = null) => {
  return executeTransaction(async (tx) => {
    const now = new Date();
    await executeQuery(
      `UPDATE dbo.InventoryRecords SET active = 0, updated_by = @userId, updated_at = @now WHERE id = @id`,
      {
        id: { type: sql.UniqueIdentifier, value: id },
        userId: { type: sql.UniqueIdentifier, value: userId || null },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );
    await executeQuery(
      `UPDATE dbo.TeamInventories SET active = 0, updated_at = @now WHERE inventory_record_id = @id`,
      {
        id: { type: sql.UniqueIdentifier, value: id },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );
    return findById(id, { activeOnly: false }, tx);
  });
};

const findAvailabilityInputs = async ({ q = '', program = 'ALL' }) => {
  const wb = new SqlWhereBuilder(['ir.active = 1']);
  if (program && program !== 'ALL') {
    wb.addClause('ir.program = @program', { program: { type: sql.NVarChar(120), value: program } });
  }
  if (q && q.trim()) {
    const qParam = wb.nextParam('aq', `%${String(q.trim()).replace(/[\\%_\[\]]/g, (c) => `\\${c}`)}%`, sql.NVarChar(sql.MAX));
    const progSubClause = program && program !== 'ALL' ? 'AND ir2.program = @program' : '';
    wb.addClause(
      `ir.part_number IN (
        SELECT DISTINCT ir2.part_number FROM dbo.InventoryRecords ir2
        WHERE ir2.active = 1 ${progSubClause}
          AND (
            ir2.part_number LIKE ${qParam} ESCAPE N'\\' OR
            ir2.mpn LIKE ${qParam} ESCAPE N'\\' OR
            ir2.tracking_id LIKE ${qParam} ESCAPE N'\\' OR
            ir2.barcode LIKE ${qParam} ESCAPE N'\\'
          )
      )`
    );
  }

  const res = await executeQuery(
    `SELECT ir.id, ir.part_number, ir.mpn, ir.tracking_id, ir.barcode, ir.program,
            ir.po_number, ir.available_quantity, ir.min_stock_threshold, ir.tracking_mode,
            ir.last_inward_date, ir.created_at
     FROM dbo.InventoryRecords ir
     ${wb.toSql()}`,
    wb.params
  );
  return res.recordset.map(mapInventoryRecord);
};

const findSamplePartsMinQty = async (minQty = 5, limit = 3) => {
  const res = await executeQuery(
    `SELECT TOP (@limit) * FROM dbo.InventoryRecords WHERE active = 1 AND available_quantity >= @minQty ORDER BY available_quantity DESC`,
    {
      limit: { type: sql.Int, value: limit },
      minQty: { type: sql.Int, value: minQty },
    }
  );
  return res.recordset.map(mapInventoryRecord);
};

const getDashboardInventoryMetrics = async () => {
  const [countsRes, progPartsRes, lowStockRes] = await Promise.all([
    executeQuery(`
      SELECT
        COUNT(1) AS total_records,
        SUM(CASE WHEN available_quantity > 0 THEN 1 ELSE 0 END) AS in_stock_records,
        SUM(CASE WHEN available_quantity > 0 AND available_quantity <= min_stock_threshold THEN 1 ELSE 0 END) AS low_stock_count,
        SUM(CASE WHEN available_quantity = 0 THEN 1 ELSE 0 END) AS zero_stock_count,
        COUNT(DISTINCT CASE WHEN available_quantity > 0 THEN part_number ELSE NULL END) AS unique_part_numbers,
        COUNT(DISTINCT CASE WHEN available_quantity > 0 THEN storage_box ELSE NULL END) AS unique_boxes
      FROM dbo.InventoryRecords
      WHERE active = 1
    `),
    executeQuery(`SELECT id, program, available_quantity FROM dbo.InventoryRecords WHERE active = 1`),
    executeQuery(`
      SELECT TOP 8 * FROM dbo.InventoryRecords
      WHERE active = 1 AND available_quantity <= min_stock_threshold
      ORDER BY available_quantity ASC
    `),
  ]);

  const row = countsRes.recordset[0] || {};
  return {
    inventoryRecordsCount: Number(row.total_records || 0),
    inStockRecordsCount: Number(row.in_stock_records || 0),
    uniquePartNumbersCount: Number(row.unique_part_numbers || 0),
    uniqueBoxesCount: Number(row.unique_boxes || 0),
    lowStockCount: Number(row.low_stock_count || 0),
    zeroStockCount: Number(row.zero_stock_count || 0),
    activeMasterParts: progPartsRes.recordset.map((r) => ({
      _id: r.id,
      program: r.program,
      availableQuantity: Number(r.available_quantity ?? 0),
    })),
    lowStockItems: lowStockRes.recordset.map(mapInventoryRecord),
  };
};

module.exports = {
  findInventory,
  findAllActiveForExport,
  findById,
  findByIdentifier,
  findByTrackingId,
  existsByBarcode,
  getAllBarcodesAndTrackings,
  findByPartNumber,
  findActiveOrderedLotsForPart,
  findActiveByIds,
  findActiveByPartNumbers,
  getDistinctPrograms,
  countActiveRecords,
  countAllRecords,
  createInventoryPartTransactional,
  updateInventoryMetadataTransactional,
  getDeleteDependencies,
  deleteCleanInventoryTransactional,
  deactivateInventoryTransactional,
  findAvailabilityInputs,
  findSamplePartsMinQty,
  getDashboardInventoryMetrics,
};
