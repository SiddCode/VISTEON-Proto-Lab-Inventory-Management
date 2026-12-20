const { sql, newUuid, isValidUuid, executeQuery, executeTransaction } = require('../config/db');
const { REQUEST_STATUSES } = require('../config/constants');
const { SqlWhereBuilder, mapUserStub } = require('./mappers');
const { executeAtomicTeamTransfer } = require('../utils/atomicTransfer');

const recomputeParentFromItems = (reqDoc) => {
  const items = reqDoc.items || [];
  if (items.length === 0) return reqDoc;

  let reqSum = 0;
  let accSum = 0;
  let issSum = 0;
  let hasPending = false;
  let hasAccepted = false;
  let hasPartial = false;
  let hasIssued = false;
  let hasRejected = false;
  let hasCancelled = false;

  for (const item of items) {
    reqSum += item.requestedQuantity || 0;
    accSum += item.acceptedQuantity || 0;
    issSum += item.issuedQuantity || 0;

    if (item.status === REQUEST_STATUSES.PENDING) hasPending = true;
    else if (item.status === REQUEST_STATUSES.ACCEPTED) hasAccepted = true;
    else if (item.status === REQUEST_STATUSES.PARTIALLY_ISSUED) hasPartial = true;
    else if (item.status === REQUEST_STATUSES.ISSUED) hasIssued = true;
    else if (item.status === REQUEST_STATUSES.REJECTED) hasRejected = true;
    else if (item.status === REQUEST_STATUSES.CANCELLED) hasCancelled = true;
  }

  reqDoc.itemCount = items.length;
  reqDoc.requestedQuantity = reqSum;
  reqDoc.acceptedQuantity = accSum;
  reqDoc.issuedQuantity = issSum;

  if (hasAccepted || hasPartial || hasPending) {
    reqDoc.status = (hasAccepted || hasPartial) ? REQUEST_STATUSES.ACCEPTED : REQUEST_STATUSES.PENDING;
  } else if (hasIssued) {
    reqDoc.status = REQUEST_STATUSES.ISSUED;
  } else if (hasRejected && !hasCancelled) {
    reqDoc.status = REQUEST_STATUSES.REJECTED;
  } else if (hasCancelled) {
    reqDoc.status = REQUEST_STATUSES.CANCELLED;
  }

  return reqDoc;
};

const hydrateRequests = async (headerRows, tx = null) => {
  if (!headerRows || headerRows.length === 0) return [];
  const params = {};
  const idPlaceholders = headerRows
    .map((r, idx) => {
      const k = `cr_${idx}`;
      params[k] = { type: sql.UniqueIdentifier, value: r.id };
      return `@${k}`;
    })
    .join(',');

  const [itemsRes, histRes] = await Promise.all([
    executeQuery(
      `SELECT cri.*,
              ir.part_number AS inv_part_number, ir.mpn AS inv_mpn, ir.tracking_id AS inv_tracking_id,
              ir.barcode AS inv_barcode, ir.program AS inv_program, ir.available_quantity AS inv_available_quantity,
              ir.min_stock_threshold AS inv_min_stock_threshold, ir.rack AS inv_rack, ir.bin AS inv_bin,
              ir.storage_box AS inv_storage_box, ir.tracking_mode AS inv_tracking_mode
       FROM dbo.ComponentRequestItems cri
       LEFT JOIN dbo.InventoryRecords ir ON ir.id = cri.inventory_record_id
       WHERE cri.component_request_id IN (${idPlaceholders})
       ORDER BY cri.sort_order ASC, cri.id ASC`,
      params,
      tx
    ),
    executeQuery(
      `SELECT * FROM dbo.ComponentRequestIssueHistory
       WHERE component_request_id IN (${idPlaceholders})
       ORDER BY issued_at ASC`,
      params,
      tx
    ),
  ]);

  // Compute combined active FLA availability across all active lots sharing each Part Number
  const partSet = new Set();
  for (const h of headerRows) {
    if (h.inv_part_number) partSet.add(String(h.inv_part_number).trim().toUpperCase());
    if (h.part_number && !h.is_bulk) partSet.add(String(h.part_number).trim().toUpperCase());
  }
  for (const it of itemsRes.recordset) {
    const pn = it.inv_part_number || it.part_number;
    if (pn) partSet.add(String(pn).trim().toUpperCase());
  }

  const partSumMap = new Map();
  const partCountMap = new Map();
  if (partSet.size > 0) {
    const aggParams = {};
    const pnPlaceholders = Array.from(partSet)
      .map((p, idx) => {
        const k = `pn_${idx}`;
        aggParams[k] = { type: sql.NVarChar(120), value: p };
        return `@${k}`;
      })
      .join(',');
    const aggRes = await executeQuery(
      `SELECT part_number, SUM(available_quantity) AS total_avail, COUNT(1) AS lot_cnt
       FROM dbo.InventoryRecords
       WHERE active = 1 AND part_number IN (${pnPlaceholders})
       GROUP BY part_number`,
      aggParams,
      tx
    );
    for (const row of aggRes.recordset) {
      const k = String(row.part_number || '').trim().toUpperCase();
      partSumMap.set(k, Number(row.total_avail || 0));
      partCountMap.set(k, Number(row.lot_cnt || 1));
    }
  }

  const histByReq = new Map();
  const histByItem = new Map();
  for (const h of histRes.recordset) {
    const mapped = {
      transaction: h.stock_transaction_id,
      transactionId: h.transaction_id,
      quantity: Number(h.quantity || 0),
      remarks: h.remarks || '',
      issuedBy: h.issued_by,
      issuedByName: h.issued_by_name || 'FLA Team',
      issuedAt: h.issued_at,
    };
    if (!histByReq.has(h.component_request_id)) histByReq.set(h.component_request_id, []);
    histByReq.get(h.component_request_id).push(mapped);
    if (h.component_request_item_id) {
      if (!histByItem.has(h.component_request_item_id)) histByItem.set(h.component_request_item_id, []);
      histByItem.get(h.component_request_item_id).push(mapped);
    }
  }

  const itemsByReq = new Map();
  for (const it of itemsRes.recordset) {
    const normPart = String(it.inv_part_number || it.part_number || '').trim().toUpperCase();
    const combinedAvail = partSumMap.has(normPart) ? partSumMap.get(normPart) : Number(it.inv_available_quantity ?? 0);
    const lotCount = partCountMap.get(normPart) || 1;
    const invObj = it.inv_part_number
      ? {
          _id: it.inventory_record_id,
          id: it.inventory_record_id,
          partNumber: it.inv_part_number,
          mpn: it.inv_mpn,
          trackingId: it.inv_tracking_id || '',
          barcode: it.inv_barcode || '',
          program: it.inv_program,
          availableQuantity: combinedAvail,
          minStockThreshold: Number(it.inv_min_stock_threshold ?? 10),
          rack: it.inv_rack || '',
          bin: it.inv_bin || '',
          storageBox: lotCount > 1 ? `Multiple FLA Lots (${lotCount})` : (it.inv_storage_box || ''),
          trackingMode: it.inv_tracking_mode || 'QUANTITY',
          recordCount: lotCount,
        }
      : it.inventory_record_id;

    const mappedItem = {
      _id: it.id,
      id: it.id,
      inventoryRecord: invObj,
      partNumber: it.part_number,
      mpn: it.mpn,
      trackingId: it.tracking_id || '',
      barcode: it.barcode || '',
      program: it.program,
      rack: it.rack || '',
      bin: it.bin || '',
      storageBox: it.storage_box || '',
      requestedQuantity: Number(it.requested_quantity || 0),
      acceptedQuantity: Number(it.accepted_quantity || 0),
      issuedQuantity: Number(it.issued_quantity || 0),
      flaAvailableAtRequest: it.fla_available_at_request !== null && it.fla_available_at_request !== undefined ? Number(it.fla_available_at_request) : null,
      minThresholdAtRequest: it.min_threshold_at_request !== null && it.min_threshold_at_request !== undefined ? Number(it.min_threshold_at_request) : null,
      remainingAfterRequest: it.remaining_after_request !== null && it.remaining_after_request !== undefined ? Number(it.remaining_after_request) : null,
      thresholdWarning: Boolean(it.threshold_warning),
      thresholdWarningMessage: it.threshold_warning_message || '',
      purpose: it.purpose || '',
      status: it.status,
      rejectionReason: it.rejection_reason || '',
      flaRemarks: it.fla_remarks || '',
      reviewedBy: it.reviewed_by || null,
      reviewedByName: it.reviewed_by_name || '',
      reviewedAt: it.reviewed_at || null,
      issuedBy: it.issued_by || null,
      issuedByName: it.issued_by_name || '',
      issuedAt: it.issued_at || null,
      issueHistory: histByItem.get(it.id) || [],
    };
    if (!itemsByReq.has(it.component_request_id)) itemsByReq.set(it.component_request_id, []);
    itemsByReq.get(it.component_request_id).push(mappedItem);
  }

  return headerRows.map((h) => {
    const normPart = String(h.inv_part_number || (!h.is_bulk ? h.part_number : '') || '').trim().toUpperCase();
    const combinedAvail = partSumMap.has(normPart) ? partSumMap.get(normPart) : Number(h.inv_available_quantity ?? 0);
    const lotCount = partCountMap.get(normPart) || 1;
    const topInv = h.inventory_record_id && h.inv_part_number
      ? {
          _id: h.inventory_record_id,
          id: h.inventory_record_id,
          partNumber: h.inv_part_number,
          mpn: h.inv_mpn,
          trackingId: h.inv_tracking_id || '',
          barcode: h.inv_barcode || '',
          program: h.inv_program,
          availableQuantity: combinedAvail,
          minStockThreshold: Number(h.inv_min_stock_threshold ?? 10),
          rack: h.inv_rack || '',
          bin: h.inv_bin || '',
          storageBox: lotCount > 1 ? `Multiple FLA Lots (${lotCount})` : (h.inv_storage_box || ''),
          trackingMode: h.inv_tracking_mode || 'QUANTITY',
          recordCount: lotCount,
        }
      : h.inventory_record_id || null;

    return {
      _id: h.id,
      id: h.id,
      requestId: h.request_id,
      isBulk: Boolean(h.is_bulk),
      requestSource: h.request_source || 'MANUAL',
      uploadedFilename: h.uploaded_filename || '',
      itemCount: Number(h.item_count || 1),
      items: itemsByReq.get(h.id) || [],
      inventoryRecord: topInv,
      partNumber: h.part_number || '',
      mpn: h.mpn || '',
      trackingId: h.tracking_id || '',
      barcode: h.barcode || '',
      program: h.program || '',
      rack: h.rack || '',
      bin: h.bin || '',
      storageBox: h.storage_box || '',
      requestingTeam: h.requesting_team,
      requestedQuantity: Number(h.requested_quantity || 0),
      acceptedQuantity: Number(h.accepted_quantity || 0),
      issuedQuantity: Number(h.issued_quantity || 0),
      requiredDate: h.required_date,
      purpose: h.purpose || '',
      status: h.status,
      rejectionReason: h.rejection_reason || '',
      flaRemarks: h.fla_remarks || '',
      requestedBy: h.req_by_name
        ? mapUserStub(h.requested_by, h.req_by_name, h.req_by_email, h.req_by_team)
        : h.requested_by,
      requestedByName: h.requested_by_name || 'WIP Team',
      reviewedBy: h.rev_by_name
        ? mapUserStub(h.reviewed_by, h.rev_by_name, h.rev_by_email, h.rev_by_team)
        : h.reviewed_by || null,
      reviewedByName: h.reviewed_by_name || '',
      issuedBy: h.iss_by_name
        ? mapUserStub(h.issued_by, h.iss_by_name, h.iss_by_email, h.iss_by_team)
        : h.issued_by || null,
      issuedByName: h.issued_by_name || '',
      issueHistory: histByReq.get(h.id) || [],
      requestedAt: h.requested_at,
      reviewedAt: h.reviewed_at || null,
      issuedAt: h.issued_at || null,
      cancelledAt: h.cancelled_at || null,
      cancellationReason: h.cancellation_reason || '',
      cancelledBy: h.cancelled_by || null,
      cancelledByName: h.cancelled_by_name || '',
      cancelledByTeam: h.cancelled_by_team || '',
      createdAt: h.created_at,
      updatedAt: h.updated_at,
    };
  });
};

const SELECT_REQ_HEADER = `
  SELECT cr.*,
         ir.part_number AS inv_part_number, ir.mpn AS inv_mpn, ir.tracking_id AS inv_tracking_id,
         ir.barcode AS inv_barcode, ir.program AS inv_program, ir.available_quantity AS inv_available_quantity,
         ir.min_stock_threshold AS inv_min_stock_threshold, ir.rack AS inv_rack, ir.bin AS inv_bin,
         ir.storage_box AS inv_storage_box, ir.tracking_mode AS inv_tracking_mode,
         rb.name AS req_by_name, rb.email AS req_by_email, rb.team AS req_by_team,
         vb.name AS rev_by_name, vb.email AS rev_by_email, vb.team AS rev_by_team,
         ib.name AS iss_by_name, ib.email AS iss_by_email, ib.team AS iss_by_team
  FROM dbo.ComponentRequests cr
  LEFT JOIN dbo.InventoryRecords ir ON ir.id = cr.inventory_record_id
  LEFT JOIN dbo.Users rb ON rb.id = cr.requested_by
  LEFT JOIN dbo.Users vb ON vb.id = cr.reviewed_by
  LEFT JOIN dbo.Users ib ON ib.id = cr.issued_by
`;

const findById = async (id, tx = null) => {
  if (!isValidUuid(String(id || ''))) return null;
  const res = await executeQuery(
    `${SELECT_REQ_HEADER} WHERE cr.id = @id`,
    { id: { type: sql.UniqueIdentifier, value: String(id).trim() } },
    tx
  );
  if (!res.recordset[0]) return null;
  const hydrated = await hydrateRequests(res.recordset, tx);
  return hydrated[0] || null;
};

const findRecentPendingByTeam = async (requestingTeam, sinceDate) => {
  const res = await executeQuery(
    `${SELECT_REQ_HEADER}
     WHERE cr.requesting_team = @team AND cr.status = @status AND cr.requested_at >= @since`,
    {
      team: { type: sql.NVarChar(64), value: requestingTeam },
      status: { type: sql.NVarChar(32), value: REQUEST_STATUSES.PENDING },
      since: { type: sql.DateTime2(3), value: sinceDate },
    }
  );
  return hydrateRequests(res.recordset);
};

const createRequestTransactional = async ({ headerData, itemsData }) => {
  return executeTransaction(async (tx) => {
    const reqRowId = newUuid();
    const now = headerData.requestedAt || new Date();

    await executeQuery(
      `INSERT INTO dbo.ComponentRequests (
        id, request_id, is_bulk, request_source, uploaded_filename, item_count, inventory_record_id,
        part_number, mpn, tracking_id, barcode, program, rack, bin, storage_box,
        requesting_team, requested_quantity, accepted_quantity, issued_quantity, required_date,
        purpose, status, requested_by, requested_by_name, requested_at, created_at, updated_at
      ) VALUES (
        @id, @requestId, @isBulk, @source, @filename, @itemCount, @invId,
        @part, @mpn, @trk, @bc, @prog, @rack, @bin, @box,
        @reqTeam, @reqQty, 0, 0, @reqDate,
        @purpose, @status, @reqBy, @reqByName, @reqAt, @now, @now
      )`,
      {
        id: { type: sql.UniqueIdentifier, value: reqRowId },
        requestId: { type: sql.NVarChar(100), value: headerData.requestId },
        isBulk: { type: sql.Bit, value: headerData.isBulk ? 1 : 0 },
        source: { type: sql.NVarChar(32), value: headerData.requestSource || 'MANUAL' },
        filename: { type: sql.NVarChar(255), value: headerData.uploadedFilename || '' },
        itemCount: { type: sql.Int, value: itemsData.length },
        invId: { type: sql.UniqueIdentifier, value: headerData.inventoryRecord || null },
        part: { type: sql.NVarChar(255), value: headerData.partNumber || '' },
        mpn: { type: sql.NVarChar(120), value: headerData.mpn || '' },
        trk: { type: sql.NVarChar(120), value: headerData.trackingId || '' },
        bc: { type: sql.NVarChar(120), value: headerData.barcode || '' },
        prog: { type: sql.NVarChar(255), value: headerData.program || '' },
        rack: { type: sql.NVarChar(120), value: headerData.rack || '' },
        bin: { type: sql.NVarChar(120), value: headerData.bin || '' },
        box: { type: sql.NVarChar(250), value: headerData.storageBox || '' },
        reqTeam: { type: sql.NVarChar(64), value: headerData.requestingTeam },
        reqQty: { type: sql.Int, value: Number(headerData.requestedQuantity || 0) },
        reqDate: { type: sql.Date, value: headerData.requiredDate },
        purpose: { type: sql.NVarChar(sql.MAX), value: headerData.purpose || '' },
        status: { type: sql.NVarChar(32), value: REQUEST_STATUSES.PENDING },
        reqBy: { type: sql.UniqueIdentifier, value: headerData.requestedBy },
        reqByName: { type: sql.NVarChar(150), value: headerData.requestedByName || 'WIP Team' },
        reqAt: { type: sql.DateTime2(3), value: now },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    for (let idx = 0; idx < itemsData.length; idx++) {
      const it = itemsData[idx];
      await executeQuery(
        `INSERT INTO dbo.ComponentRequestItems (
          id, component_request_id, sort_order, inventory_record_id, part_number, mpn, tracking_id,
          barcode, program, rack, bin, storage_box, requested_quantity, accepted_quantity, issued_quantity,
          fla_available_at_request, min_threshold_at_request, remaining_after_request,
          threshold_warning, threshold_warning_message, purpose, status
        ) VALUES (
          @itemId, @reqRowId, @sortOrder, @invId, @part, @mpn, @trk,
          @bc, @prog, @rack, @bin, @box, @reqQty, 0, 0,
          @flaAvail, @minThresh, @remAfter,
          @threshWarn, @threshMsg, @purpose, @status
        )`,
        {
          itemId: { type: sql.UniqueIdentifier, value: newUuid() },
          reqRowId: { type: sql.UniqueIdentifier, value: reqRowId },
          sortOrder: { type: sql.Int, value: idx },
          invId: { type: sql.UniqueIdentifier, value: it.inventoryRecord },
          part: { type: sql.NVarChar(120), value: it.partNumber },
          mpn: { type: sql.NVarChar(120), value: it.mpn },
          trk: { type: sql.NVarChar(120), value: it.trackingId || '' },
          bc: { type: sql.NVarChar(120), value: it.barcode || '' },
          prog: { type: sql.NVarChar(120), value: it.program },
          rack: { type: sql.NVarChar(120), value: it.rack || '' },
          bin: { type: sql.NVarChar(120), value: it.bin || '' },
          box: { type: sql.NVarChar(250), value: it.storageBox || '' },
          reqQty: { type: sql.Int, value: Number(it.requestedQuantity) },
          flaAvail: { type: sql.Int, value: it.flaAvailableAtRequest ?? null },
          minThresh: { type: sql.Int, value: it.minThresholdAtRequest ?? null },
          remAfter: { type: sql.Int, value: it.remainingAfterRequest ?? null },
          threshWarn: { type: sql.Bit, value: it.thresholdWarning ? 1 : 0 },
          threshMsg: { type: sql.NVarChar(sql.MAX), value: it.thresholdWarningMessage || '' },
          purpose: { type: sql.NVarChar(sql.MAX), value: it.purpose || '' },
          status: { type: sql.NVarChar(32), value: REQUEST_STATUSES.PENDING },
        },
        tx
      );
    }

    return findById(reqRowId, tx);
  });
};

const findRequests = async ({ isWip = false, userTeam = '', requestingTeam = 'ALL', status = 'ALL', q = '', page = 1, limit = 10 }) => {
  const scopeWhere = new SqlWhereBuilder();
  if (isWip) {
    scopeWhere.addClause('cr.requesting_team = @ownTeam', { ownTeam: { type: sql.NVarChar(64), value: userTeam } });
  } else if (requestingTeam && requestingTeam !== 'ALL') {
    scopeWhere.addClause('cr.requesting_team = @reqTeam', { reqTeam: { type: sql.NVarChar(64), value: requestingTeam } });
  }

  const dataWhere = new SqlWhereBuilder([...scopeWhere.clauses]);
  Object.assign(dataWhere.params, scopeWhere.params);

  if (status && status !== 'ALL') {
    if (status === REQUEST_STATUSES.ACCEPTED) {
      dataWhere.addClause(`cr.status IN (N'ACCEPTED', N'PARTIALLY_ISSUED')`);
    } else {
      dataWhere.addClause('cr.status = @statusFilter', { statusFilter: { type: sql.NVarChar(32), value: status } });
    }
  }

  if (q && q.trim()) {
    const p = dataWhere.nextParam('rq', `%${String(q.trim()).replace(/[\\%_\[\]]/g, (c) => `\\${c}`)}%`, sql.NVarChar(sql.MAX));
    dataWhere.addClause(`(
      cr.request_id LIKE ${p} ESCAPE N'\\' OR
      cr.part_number LIKE ${p} ESCAPE N'\\' OR
      cr.mpn LIKE ${p} ESCAPE N'\\' OR
      cr.tracking_id LIKE ${p} ESCAPE N'\\' OR
      cr.program LIKE ${p} ESCAPE N'\\' OR
      cr.requesting_team LIKE ${p} ESCAPE N'\\' OR
      EXISTS (
        SELECT 1 FROM dbo.ComponentRequestItems cri2
        WHERE cri2.component_request_id = cr.id
          AND (cri2.part_number LIKE ${p} ESCAPE N'\\' OR cri2.mpn LIKE ${p} ESCAPE N'\\' OR cri2.tracking_id LIKE ${p} ESCAPE N'\\')
      )
    )`);
  }

  const offset = (page - 1) * limit;
  const [listRes, countRes, statusCountsRes] = await Promise.all([
    executeQuery(
      `${SELECT_REQ_HEADER} ${dataWhere.toSql()} ORDER BY cr.requested_at DESC OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
      { ...dataWhere.params, offset: { type: sql.Int, value: offset }, limit: { type: sql.Int, value: limit } }
    ),
    executeQuery(`SELECT COUNT(1) AS cnt FROM dbo.ComponentRequests cr ${dataWhere.toSql()}`, dataWhere.params),
    executeQuery(
      `SELECT cr.status, COUNT(1) AS cnt FROM dbo.ComponentRequests cr ${scopeWhere.toSql()} GROUP BY cr.status`,
      scopeWhere.params
    ),
  ]);

  const statusCounts = { ALL: 0, PENDING: 0, ACCEPTED: 0, REJECTED: 0, ISSUED: 0, CANCELLED: 0 };
  for (const row of statusCountsRes.recordset) {
    const c = Number(row.cnt || 0);
    if (row.status === REQUEST_STATUSES.PARTIALLY_ISSUED) statusCounts.ACCEPTED += c;
    else if (statusCounts[row.status] !== undefined) statusCounts[row.status] = c;
    statusCounts.ALL += c;
  }

  const requests = await hydrateRequests(listRes.recordset);
  return {
    requests,
    statusCounts,
    totalItems: Number(countRes.recordset[0]?.cnt || 0),
  };
};

const syncParentTotalsAndMetadata = async (reqId, extraUpdates = {}, tx) => {
  const fresh = await findById(reqId, tx);
  if (!fresh) return null;
  recomputeParentFromItems(fresh);
  const now = new Date();
  await executeQuery(
    `UPDATE dbo.ComponentRequests
     SET item_count = @itemCount,
         requested_quantity = @reqQty,
         accepted_quantity = @accQty,
         issued_quantity = @issQty,
         status = @status,
         fla_remarks = COALESCE(@flaRemarks, fla_remarks),
         rejection_reason = COALESCE(@rejReason, rejection_reason),
         reviewed_by = COALESCE(@revBy, reviewed_by),
         reviewed_by_name = COALESCE(@revByName, reviewed_by_name),
         reviewed_at = COALESCE(@revAt, reviewed_at),
         issued_by = COALESCE(@issBy, issued_by),
         issued_by_name = COALESCE(@issByName, issued_by_name),
         issued_at = COALESCE(@issAt, issued_at),
         updated_at = @now
     WHERE id = @id`,
    {
      id: { type: sql.UniqueIdentifier, value: reqId },
      itemCount: { type: sql.Int, value: fresh.itemCount },
      reqQty: { type: sql.Int, value: fresh.requestedQuantity },
      accQty: { type: sql.Int, value: fresh.acceptedQuantity },
      issQty: { type: sql.Int, value: fresh.issuedQuantity },
      status: { type: sql.NVarChar(32), value: fresh.status },
      flaRemarks: { type: sql.NVarChar(sql.MAX), value: extraUpdates.flaRemarks ?? null },
      rejReason: { type: sql.NVarChar(sql.MAX), value: extraUpdates.rejectionReason ?? null },
      revBy: { type: sql.UniqueIdentifier, value: extraUpdates.reviewedBy ?? null },
      revByName: { type: sql.NVarChar(150), value: extraUpdates.reviewedByName ?? null },
      revAt: { type: sql.DateTime2(3), value: extraUpdates.reviewedAt ?? null },
      issBy: { type: sql.UniqueIdentifier, value: extraUpdates.issuedBy ?? null },
      issByName: { type: sql.NVarChar(150), value: extraUpdates.issuedByName ?? null },
      issAt: { type: sql.DateTime2(3), value: extraUpdates.issuedAt ?? null },
      now: { type: sql.DateTime2(3), value: now },
    },
    tx
  );
  return findById(reqId, tx);
};

const updateRequestItemsAndParentTransactional = async ({ reqId, itemUpdates = [], parentUpdates = {} }) => {
  return executeTransaction(async (tx) => {
    for (const u of itemUpdates) {
      await executeQuery(
        `UPDATE dbo.ComponentRequestItems
         SET status = @status,
             accepted_quantity = @accQty,
             rejection_reason = @rejReason,
             fla_remarks = COALESCE(@flaRemarks, fla_remarks),
             reviewed_by = @revBy,
             reviewed_by_name = @revByName,
             reviewed_at = @revAt
         WHERE id = @itemId AND component_request_id = @reqId`,
        {
          itemId: { type: sql.UniqueIdentifier, value: u.itemId },
          reqId: { type: sql.UniqueIdentifier, value: reqId },
          status: { type: sql.NVarChar(32), value: u.status },
          accQty: { type: sql.Int, value: Number(u.acceptedQuantity || 0) },
          rejReason: { type: sql.NVarChar(sql.MAX), value: u.rejectionReason || '' },
          flaRemarks: { type: sql.NVarChar(sql.MAX), value: u.flaRemarks ?? null },
          revBy: { type: sql.UniqueIdentifier, value: u.reviewedBy || null },
          revByName: { type: sql.NVarChar(150), value: u.reviewedByName || '' },
          revAt: { type: sql.DateTime2(3), value: u.reviewedAt || new Date() },
        },
        tx
      );
    }
    return syncParentTotalsAndMetadata(reqId, parentUpdates, tx);
  });
};

const issueSingleRequestItemTransactional = async ({
  reqDoc,
  targetItem,
  parsedIssueQty,
  destinationTeam,
  itemRemarks,
  globalNote,
  user,
  now,
}) => {
  return executeTransaction(async (tx) => {
    // 1. Lock request row and target line item inside SQL transaction
    const itemLockRes = await executeQuery(
      `SELECT TOP 1 * FROM dbo.ComponentRequestItems WITH (UPDLOCK, HOLDLOCK)
       WHERE id = @itemId AND component_request_id = @reqId
         AND issued_quantity = @expectedIssued
         AND status IN (N'ACCEPTED', N'PARTIALLY_ISSUED')`,
      {
        itemId: { type: sql.UniqueIdentifier, value: targetItem._id },
        reqId: { type: sql.UniqueIdentifier, value: reqDoc._id },
        expectedIssued: { type: sql.Int, value: targetItem.issuedQuantity || 0 },
      },
      tx
    );
    const lockedItem = itemLockRes.recordset[0];
    if (!lockedItem) {
      const err = new Error(`Duplicate or concurrent issue prevented for ${targetItem.partNumber}: quantity already claimed or issued.`);
      err.statusCode = 409;
      throw err;
    }

    // 2. Lock all active FLA lots sharing this normalized Part Number
    const cleanPart = String(targetItem.partNumber || '').trim().toUpperCase();
    const lotsRes = await executeQuery(
      `SELECT * FROM dbo.InventoryRecords WITH (UPDLOCK, HOLDLOCK)
       WHERE active = 1 AND part_number = @pn
       ORDER BY last_inward_date ASC, created_at ASC, id ASC`,
      { pn: { type: sql.NVarChar(120), value: cleanPart } },
      tx
    );
    if (lotsRes.recordset.length === 0) {
      const err = new Error(`Linked inventory record for ${targetItem.partNumber} no longer exists or is inactive.`);
      err.statusCode = 404;
      throw err;
    }

    const orderedLots = [];
    const primaryLot = lotsRes.recordset.find((l) => String(l.id) === String(targetItem.inventoryRecord?._id || targetItem.inventoryRecord));
    if (primaryLot && Number(primaryLot.available_quantity || 0) > 0) orderedLots.push(primaryLot);
    for (const lot of lotsRes.recordset) {
      if (String(lot.id) === String(targetItem.inventoryRecord?._id || targetItem.inventoryRecord)) continue;
      if (Number(lot.available_quantity || 0) > 0) orderedLots.push(lot);
    }

    const combinedAvailable = orderedLots.reduce((s, l) => s + Number(l.available_quantity || 0), 0);
    if (combinedAvailable < parsedIssueQty) {
      const err = new Error(
        `Insufficient stock in FLA Central Inventory for ${targetItem.partNumber}! Requested issue: ${parsedIssueQty}, Currently Available: ${combinedAvailable}.`
      );
      err.statusCode = 400;
      err.availableQuantity = combinedAvailable;
      throw err;
    }

    // 3. Deduct & transfer across lots atomically within the same SQL transaction
    const lotResults = [];
    let remainingToAllocate = parsedIssueQty;
    for (const lot of orderedLots) {
      if (remainingToAllocate <= 0) break;
      const take = Math.min(Number(lot.available_quantity || 0), remainingToAllocate);
      if (take <= 0) continue;

      const transferResult = await executeAtomicTeamTransfer({
        inventoryRecordId: lot.id,
        sourceTeam: 'FLA',
        destinationTeam,
        quantity: take,
        user,
        requestDoc: reqDoc,
        remarks: itemRemarks,
        transferDate: now,
        externalTx: tx,
      });
      lotResults.push({ lot, take, transferResult });
      remainingToAllocate -= take;
    }

    // 4. Update line item issued quantity, status, and insert issueHistory rows
    const nextIssuedQty = Number(lockedItem.issued_quantity || 0) + parsedIssueQty;
    const isItemFull = nextIssuedQty >= Number(lockedItem.accepted_quantity || 0);
    const nextItemStatus = isItemFull ? REQUEST_STATUSES.ISSUED : REQUEST_STATUSES.ACCEPTED;

    await executeQuery(
      `UPDATE dbo.ComponentRequestItems
       SET issued_quantity = @nextIssQty,
           status = @nextStatus,
           issued_by = @userId,
           issued_by_name = @userName,
           issued_at = @now,
           fla_remarks = COALESCE(@itemRemarks, fla_remarks)
       WHERE id = @itemId`,
      {
        itemId: { type: sql.UniqueIdentifier, value: targetItem._id },
        nextIssQty: { type: sql.Int, value: nextIssuedQty },
        nextStatus: { type: sql.NVarChar(32), value: nextItemStatus },
        userId: { type: sql.UniqueIdentifier, value: user._id },
        userName: { type: sql.NVarChar(150), value: user.name },
        now: { type: sql.DateTime2(3), value: now },
        itemRemarks: { type: sql.NVarChar(sql.MAX), value: itemRemarks || null },
      },
      tx
    );

    for (const { take, transferResult } of lotResults) {
      await executeQuery(
        `INSERT INTO dbo.ComponentRequestIssueHistory (
          id, component_request_id, component_request_item_id, stock_transaction_id, transaction_id,
          quantity, remarks, issued_by, issued_by_name, issued_at
        ) VALUES (
          @hid, @reqId, @itemId, @txnRowId, @txnId,
          @qty, @remarks, @userId, @userName, @now
        )`,
        {
          hid: { type: sql.UniqueIdentifier, value: newUuid() },
          reqId: { type: sql.UniqueIdentifier, value: reqDoc._id },
          itemId: { type: sql.UniqueIdentifier, value: targetItem._id },
          txnRowId: { type: sql.UniqueIdentifier, value: transferResult.sourceTransaction._id },
          txnId: { type: sql.NVarChar(100), value: transferResult.sourceTransaction.transactionId },
          qty: { type: sql.Int, value: take },
          remarks: { type: sql.NVarChar(sql.MAX), value: itemRemarks || '' },
          userId: { type: sql.UniqueIdentifier, value: user._id },
          userName: { type: sql.NVarChar(150), value: user.name || 'FLA Team' },
          now: { type: sql.DateTime2(3), value: now },
        },
        tx
      );
    }

    const updatedParent = await syncParentTotalsAndMetadata(
      reqDoc._id,
      {
        issuedBy: user._id,
        issuedByName: user.name,
        issuedAt: now,
        ...(globalNote ? { flaRemarks: globalNote } : {}),
      },
      tx
    );

    return {
      updatedRequest: updatedParent,
      primaryResult: lotResults[0].transferResult,
      updatedItemStatus: nextItemStatus,
    };
  });
};

const cancelRequestAtomicTransactional = async ({ reqId, cleanReason, user, userTeam, now }) => {
  return executeTransaction(async (tx) => {
    const updRes = await executeQuery(
      `UPDATE dbo.ComponentRequests WITH (UPDLOCK, HOLDLOCK)
       SET status = N'CANCELLED',
           accepted_quantity = 0,
           cancelled_at = @now,
           cancellation_reason = @reason,
           cancelled_by = @userId,
           cancelled_by_name = @userName,
           cancelled_by_team = @userTeam,
           updated_at = @now
       WHERE id = @id
         AND status IN (N'PENDING', N'ACCEPTED')
         AND issued_quantity = 0
         AND NOT EXISTS (
           SELECT 1 FROM dbo.ComponentRequestItems cri
           WHERE cri.component_request_id = dbo.ComponentRequests.id AND cri.issued_quantity > 0
         )`,
      {
        id: { type: sql.UniqueIdentifier, value: reqId },
        now: { type: sql.DateTime2(3), value: now },
        reason: { type: sql.NVarChar(sql.MAX), value: cleanReason || '' },
        userId: { type: sql.UniqueIdentifier, value: user._id },
        userName: { type: sql.NVarChar(150), value: user.name || '' },
        userTeam: { type: sql.NVarChar(64), value: userTeam },
      },
      tx
    );

    if ((updRes.rowsAffected?.[0] || 0) === 0) return null;

    await executeQuery(
      `UPDATE dbo.ComponentRequestItems
       SET status = N'CANCELLED', accepted_quantity = 0
       WHERE component_request_id = @id`,
      { id: { type: sql.UniqueIdentifier, value: reqId } },
      tx
    );

    return findById(reqId, tx);
  });
};

const getWipRequestCounts = async (userTeam) => {
  const [countsRes, recentRes] = await Promise.all([
    executeQuery(
      `SELECT
         SUM(CASE WHEN status = N'PENDING' THEN 1 ELSE 0 END) AS pending_cnt,
         SUM(CASE WHEN status = N'ACCEPTED' THEN 1 ELSE 0 END) AS accepted_cnt,
         SUM(CASE WHEN status = N'PARTIALLY_ISSUED' THEN 1 ELSE 0 END) AS partial_cnt,
         SUM(CASE WHEN status = N'ISSUED' THEN 1 ELSE 0 END) AS issued_cnt
       FROM dbo.ComponentRequests
       WHERE requesting_team = @team`,
      { team: { type: sql.NVarChar(64), value: userTeam } }
    ),
    executeQuery(
      `${SELECT_REQ_HEADER} WHERE cr.requesting_team = @team ORDER BY cr.requested_at DESC OFFSET 0 ROWS FETCH NEXT 6 ROWS ONLY`,
      { team: { type: sql.NVarChar(64), value: userTeam } }
    ),
  ]);
  const r = countsRes.recordset[0] || {};
  return {
    myPendingRequests: Number(r.pending_cnt || 0),
    myAcceptedRequests: Number(r.accepted_cnt || 0),
    myPartiallyIssuedRequests: Number(r.partial_cnt || 0),
    myCompletedRequests: Number(r.issued_cnt || 0),
    myRecentRequests: await hydrateRequests(recentRes.recordset),
  };
};

const getAdminRequestDashboardMetrics = async () => {
  const [countsRes, recentRes] = await Promise.all([
    executeQuery(`
      SELECT
        SUM(CASE WHEN status = N'PENDING' THEN 1 ELSE 0 END) AS pending_cnt,
        SUM(CASE WHEN status = N'ACCEPTED' THEN 1 ELSE 0 END) AS accepted_cnt,
        SUM(CASE WHEN status = N'PARTIALLY_ISSUED' THEN 1 ELSE 0 END) AS partial_cnt,
        SUM(CASE WHEN status = N'ISSUED' THEN 1 ELSE 0 END) AS issued_cnt
      FROM dbo.ComponentRequests
    `),
    executeQuery(
      `${SELECT_REQ_HEADER}
       WHERE cr.status IN (N'PENDING', N'ACCEPTED', N'PARTIALLY_ISSUED')
       ORDER BY cr.requested_at DESC
       OFFSET 0 ROWS FETCH NEXT 8 ROWS ONLY`
    ),
  ]);
  const r = countsRes.recordset[0] || {};
  return {
    pendingRequests: Number(r.pending_cnt || 0),
    acceptedRequests: Number(r.accepted_cnt || 0),
    partiallyIssuedRequests: Number(r.partial_cnt || 0),
    issuedRequests: Number(r.issued_cnt || 0),
    recentRequests: await hydrateRequests(recentRes.recordset),
  };
};

module.exports = {
  findById,
  findRequests,
  findRecentPendingByTeam,
  createRequestTransactional,
  updateRequestItemsAndParentTransactional,
  issueSingleRequestItemTransactional,
  cancelRequestAtomicTransactional,
  getWipRequestCounts,
  getAdminRequestDashboardMetrics,
  recomputeParentFromItems,
};
