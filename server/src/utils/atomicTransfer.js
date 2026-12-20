const crypto = require('crypto');
const { sql, newUuid, executeQuery, executeTransaction } = require('../config/db');
const {
  TRANSACTION_TYPES,
  INVENTORY_TEAM_LABELS,
  TEAM_DISPLAY_TO_KEY,
  FG_STORE_KEY,
} = require('../config/constants');
const { mapInventoryRecord, mapTeamInventory, mapStockTransaction } = require('../repositories/mappers');
const { ensureSupplier, ensurePurchaseOrder, recordAuditLog } = require('../repositories/settingsRepository');

const generateTransferId = () => {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const ts = Date.now().toString().slice(-5);
  const entropy = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `TRF-${yy}${mm}${dd}-${ts}-${entropy}`;
};

const generateTypedTxnId = (prefix) => {
  const timestamp = Date.now().toString().slice(-6);
  const entropy = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${timestamp}-${entropy}`;
};

const executeAtomicTeamTransfer = async ({
  inventoryRecordId,
  sourceTeam,
  destinationTeam,
  quantity,
  user,
  requestDoc = null,
  remarks = '',
  poNumber = '',
  recipient = '',
  transferDate = null,
  transferMode = 'AUTO', // 'AUTO' | 'OUTWARD' | 'RETURN'
  idempotencyKey = '',
  assignedLocation = '',
  supplierName = '',
  supplierLocation = '',
  simulateFailureHook = null,
  externalTx = null,
}) => {
  const srcKey = TEAM_DISPLAY_TO_KEY[sourceTeam] || sourceTeam;
  const dstKey = TEAM_DISPLAY_TO_KEY[destinationTeam] || destinationTeam;

  if (!srcKey || !dstKey || srcKey === dstKey) {
    const err = new Error('Source and destination teams must be valid and distinct.');
    err.statusCode = 400;
    throw err;
  }

  const cleanIdempotencyKey = idempotencyKey ? String(idempotencyKey).trim() : '';
  if (cleanIdempotencyKey) {
    const existingRes = await executeQuery(
      `SELECT TOP 1 * FROM dbo.StockTransactions WHERE idempotency_key = @k`,
      { k: { type: sql.NVarChar(150), value: cleanIdempotencyKey } },
      externalTx
    );
    const existingTxnRow = existingRes.recordset[0];
    if (existingTxnRow) {
      const [invRes, srcBalRes, dstBalRes] = await Promise.all([
        executeQuery(`SELECT TOP 1 * FROM dbo.InventoryRecords WHERE id = @id`, { id: { type: sql.UniqueIdentifier, value: existingTxnRow.inventory_record_id } }, externalTx),
        executeQuery(`SELECT TOP 1 * FROM dbo.TeamInventories WHERE inventory_record_id = @id AND owning_team = @team`, { id: { type: sql.UniqueIdentifier, value: existingTxnRow.inventory_record_id }, team: { type: sql.NVarChar(32), value: srcKey } }, externalTx),
        executeQuery(`SELECT TOP 1 * FROM dbo.TeamInventories WHERE inventory_record_id = @id AND owning_team = @team`, { id: { type: sql.UniqueIdentifier, value: existingTxnRow.inventory_record_id }, team: { type: sql.NVarChar(32), value: dstKey } }, externalTx),
      ]);
      return {
        alreadyProcessed: true,
        transferId: existingTxnRow.transfer_id,
        masterRecord: mapInventoryRecord(invRes.recordset[0]),
        sourceBalance: mapTeamInventory(srcBalRes.recordset[0]),
        destinationBalance: mapTeamInventory(dstBalRes.recordset[0]),
        sourceTransaction: mapStockTransaction(existingTxnRow),
        destinationTransaction: null,
      };
    }
  }

  const transferQty = Number(quantity);
  if (!Number.isFinite(transferQty) || transferQty <= 0 || !Number.isInteger(transferQty)) {
    const err = new Error('Transfer quantity must be a positive whole number.');
    err.statusCode = 400;
    throw err;
  }

  const transferId = generateTransferId();
  const isReturnToFla =
    transferMode === 'RETURN' || (transferMode !== 'OUTWARD' && dstKey === 'FLA');
  const isDirectOutward = transferMode === 'OUTWARD';
  const now =
    transferDate instanceof Date && !Number.isNaN(transferDate.getTime())
      ? transferDate
      : new Date();

  const runCore = async (tx) => {
    const invRes = await executeQuery(
      `SELECT TOP 1 * FROM dbo.InventoryRecords WITH (UPDLOCK, HOLDLOCK) WHERE id = @id AND active = 1`,
      { id: { type: sql.UniqueIdentifier, value: inventoryRecordId } },
      tx
    );
    const masterRow = invRes.recordset[0];
    if (!masterRow) {
      const err = new Error('Linked component master record not found or inactive.');
      err.statusCode = 404;
      throw err;
    }

    // Ensure FLA balance row exists before deducting or adding
    const flaCheck = await executeQuery(
      `SELECT TOP 1 id FROM dbo.TeamInventories WITH (UPDLOCK, HOLDLOCK)
       WHERE inventory_record_id = @invId AND owning_team = N'FLA'`,
      { invId: { type: sql.UniqueIdentifier, value: masterRow.id } },
      tx
    );
    if (!flaCheck.recordset[0]) {
      await executeQuery(
        `INSERT INTO dbo.TeamInventories (
          id, inventory_record_id, owning_team, available_quantity, received_quantity,
          assigned_location, rack, pin, bin, location_status, received_date, active, created_at, updated_at
        ) VALUES (
          @tid, @invId, N'FLA', @qty, @qty,
          @loc, @rack, @bin, @bin, N'ASSIGNED', @recvDate, 1, @now, @now
        )`,
        {
          tid: { type: sql.UniqueIdentifier, value: newUuid() },
          invId: { type: sql.UniqueIdentifier, value: masterRow.id },
          qty: { type: sql.Int, value: Number(masterRow.available_quantity || 0) },
          loc: { type: sql.NVarChar(250), value: masterRow.storage_box || `${masterRow.rack} / ${masterRow.bin}` },
          rack: { type: sql.NVarChar(120), value: masterRow.rack },
          bin: { type: sql.NVarChar(120), value: masterRow.bin },
          recvDate: { type: sql.DateTime2(3), value: masterRow.last_inward_date || masterRow.created_at || now },
          now: { type: sql.DateTime2(3), value: now },
        },
        tx
      );
    }

    // STEP 1: Atomic deduction from Source TeamInventory (locking row)
    const srcBalRes = await executeQuery(
      `SELECT TOP 1 * FROM dbo.TeamInventories WITH (UPDLOCK, HOLDLOCK)
       WHERE inventory_record_id = @invId AND owning_team = @srcKey`,
      {
        invId: { type: sql.UniqueIdentifier, value: masterRow.id },
        srcKey: { type: sql.NVarChar(32), value: srcKey },
      },
      tx
    );
    const srcBalRow = srcBalRes.recordset[0];
    const currentAvail = srcBalRow ? Number(srcBalRow.available_quantity || 0) : 0;

    if (!srcBalRow || currentAvail < transferQty) {
      const err = new Error(
        `Insufficient stock in ${INVENTORY_TEAM_LABELS[srcKey] || srcKey}! Requested: ${transferQty}, Available: ${currentAvail}.`
      );
      err.statusCode = srcBalRow && currentAvail < transferQty ? 400 : 409;
      err.availableQuantity = currentAvail;
      throw err;
    }

    await executeQuery(
      `UPDATE dbo.TeamInventories
       SET available_quantity = available_quantity - @qty,
           last_transferred_by = @userId,
           updated_at = @now
       WHERE id = @balId AND available_quantity >= @qty`,
      {
        balId: { type: sql.UniqueIdentifier, value: srcBalRow.id },
        qty: { type: sql.Int, value: transferQty },
        userId: { type: sql.UniqueIdentifier, value: user?._id || null },
        now: { type: sql.DateTime2(3), value: now },
      },
      tx
    );

    // Sync InventoryRecords.available_quantity when source is FLA
    if (srcKey === 'FLA') {
      const invUpdateRes = await executeQuery(
        `UPDATE dbo.InventoryRecords
         SET available_quantity = available_quantity - @qty,
             updated_by = @userId,
             updated_at = @now
         WHERE id = @id AND available_quantity >= @qty`,
        {
          id: { type: sql.UniqueIdentifier, value: masterRow.id },
          qty: { type: sql.Int, value: transferQty },
          userId: { type: sql.UniqueIdentifier, value: user?._id || null },
          now: { type: sql.DateTime2(3), value: now },
        },
        tx
      );
      if ((invUpdateRes.rowsAffected?.[0] || 0) === 0) {
        const err = new Error('Concurrent FLA central inventory conflict detected.');
        err.statusCode = 409;
        throw err;
      }
    }

    if (typeof simulateFailureHook === 'function') {
      await simulateFailureHook('AFTER_SOURCE_DEDUCT');
    }

    // STEP 2: Atomic addition into Destination TeamInventory
    const defaultDestLocation =
      assignedLocation ||
      (dstKey === 'FLA'
        ? masterRow.storage_box || `${masterRow.rack} / ${masterRow.bin}`
        : dstKey === FG_STORE_KEY
          ? 'FG Store'
          : 'Location Pending');

    const dstBalRes = await executeQuery(
      `SELECT TOP 1 * FROM dbo.TeamInventories WITH (UPDLOCK, HOLDLOCK)
       WHERE inventory_record_id = @invId AND owning_team = @dstKey`,
      {
        invId: { type: sql.UniqueIdentifier, value: masterRow.id },
        dstKey: { type: sql.NVarChar(32), value: dstKey },
      },
      tx
    );
    const existingDest = dstBalRes.recordset[0];
    const previousTeamStock = existingDest ? Number(existingDest.available_quantity || 0) : 0;
    const totalStockAfterIssue = previousTeamStock + transferQty;
    let destBalId;

    if (existingDest) {
      destBalId = existingDest.id;
      const destHasAssignedLoc =
        dstKey === 'FLA' || dstKey === FG_STORE_KEY || existingDest.location_status === 'ASSIGNED';

      const nextRack =
        dstKey === 'FLA'
          ? masterRow.rack
          : dstKey === FG_STORE_KEY
            ? 'FG Store'
            : destHasAssignedLoc
              ? existingDest.rack
              : 'Location Pending';
      const nextPin =
        dstKey === 'FLA'
          ? masterRow.bin
          : dstKey === FG_STORE_KEY
            ? 'FG Store'
            : destHasAssignedLoc
              ? existingDest.pin
              : 'Location Pending';
      const nextAssignedLoc =
        dstKey === 'FLA'
          ? masterRow.storage_box || `${masterRow.rack} / ${masterRow.bin}`
          : dstKey === FG_STORE_KEY
            ? 'FG Store'
            : destHasAssignedLoc
              ? existingDest.assigned_location
              : 'Location Pending';
      const nextLocStatus =
        dstKey === 'FLA' || dstKey === FG_STORE_KEY || destHasAssignedLoc ? 'ASSIGNED' : 'LOCATION_PENDING';
      const nextRecvDate = dstKey === FG_STORE_KEY ? now : existingDest.received_date || now;

      await executeQuery(
        `UPDATE dbo.TeamInventories
         SET available_quantity = available_quantity + @qty,
             received_quantity = received_quantity + @recvDelta,
             last_transferred_by = @userId,
             last_request_id = @lastReqId,
             last_transfer_id = @lastTrfId,
             rack = @rack, pin = @pin, bin = @pin,
             assigned_location = @assignedLoc,
             location_status = @locStatus,
             received_date = @recvDate,
             active = 1,
             updated_at = @now
         WHERE id = @balId`,
        {
          balId: { type: sql.UniqueIdentifier, value: destBalId },
          qty: { type: sql.Int, value: transferQty },
          recvDelta: { type: sql.Int, value: isReturnToFla ? 0 : transferQty },
          userId: { type: sql.UniqueIdentifier, value: user?._id || null },
          lastReqId: { type: sql.NVarChar(100), value: requestDoc ? requestDoc.requestId : existingDest.last_request_id || '' },
          lastTrfId: { type: sql.NVarChar(100), value: transferId },
          rack: { type: sql.NVarChar(120), value: nextRack },
          pin: { type: sql.NVarChar(120), value: nextPin },
          assignedLoc: { type: sql.NVarChar(250), value: nextAssignedLoc },
          locStatus: { type: sql.NVarChar(32), value: nextLocStatus },
          recvDate: { type: sql.DateTime2(3), value: nextRecvDate },
          now: { type: sql.DateTime2(3), value: now },
        },
        tx
      );
    } else {
      destBalId = newUuid();
      const initialRack = dstKey === 'FLA' ? masterRow.rack : dstKey === FG_STORE_KEY ? 'FG Store' : 'Location Pending';
      const initialPin = dstKey === 'FLA' ? masterRow.bin : dstKey === FG_STORE_KEY ? 'FG Store' : 'Location Pending';
      const initialLocStatus = dstKey === 'FLA' || dstKey === FG_STORE_KEY ? 'ASSIGNED' : 'LOCATION_PENDING';

      await executeQuery(
        `INSERT INTO dbo.TeamInventories (
          id, inventory_record_id, owning_team, available_quantity, received_quantity,
          last_request_id, last_transfer_id, assigned_location, rack, pin, bin, location_status,
          location_assigned_at, location_assigned_by, location_assigned_by_name, received_date,
          last_transferred_by, active, created_at, updated_at
        ) VALUES (
          @balId, @invId, @dstKey, @qty, @qty,
          @lastReqId, @lastTrfId, @assignedLoc, @rack, @pin, @pin, @locStatus,
          @locAt, @locBy, @locByName, @now,
          @userId, 1, @now, @now
        )`,
        {
          balId: { type: sql.UniqueIdentifier, value: destBalId },
          invId: { type: sql.UniqueIdentifier, value: masterRow.id },
          dstKey: { type: sql.NVarChar(32), value: dstKey },
          qty: { type: sql.Int, value: transferQty },
          lastReqId: { type: sql.NVarChar(100), value: requestDoc ? requestDoc.requestId : '' },
          lastTrfId: { type: sql.NVarChar(100), value: transferId },
          assignedLoc: { type: sql.NVarChar(250), value: defaultDestLocation },
          rack: { type: sql.NVarChar(120), value: initialRack },
          pin: { type: sql.NVarChar(120), value: initialPin },
          locStatus: { type: sql.NVarChar(32), value: initialLocStatus },
          locAt: { type: sql.DateTime2(3), value: dstKey === 'FLA' || dstKey === FG_STORE_KEY ? now : null },
          locBy: { type: sql.UniqueIdentifier, value: dstKey === 'FLA' || dstKey === FG_STORE_KEY ? (user?._id || null) : null },
          locByName: { type: sql.NVarChar(150), value: dstKey === 'FLA' ? (user?.name || 'FLA') : dstKey === FG_STORE_KEY ? (user?.name || 'FG Store') : '' },
          userId: { type: sql.UniqueIdentifier, value: user?._id || null },
          now: { type: sql.DateTime2(3), value: now },
        },
        tx
      );

      if (dstKey !== 'FLA' && dstKey !== FG_STORE_KEY) {
        await executeQuery(
          `INSERT INTO dbo.TeamInventoryLocationHistory (
            id, team_inventory_id, action, from_rack, from_pin, to_rack, to_pin, remarks, changed_by, changed_by_name, changed_at
          ) VALUES (
            @hid, @balId, N'RECEIVED_PENDING', N'', N'', N'Location Pending', N'Location Pending', @rem, @userId, @userName, @now
          )`,
          {
            hid: { type: sql.UniqueIdentifier, value: newUuid() },
            balId: { type: sql.UniqueIdentifier, value: destBalId },
            rem: {
              type: sql.NVarChar(sql.MAX),
              value: `Received ${transferQty} units from ${INVENTORY_TEAM_LABELS[srcKey] || srcKey} (${transferId}); awaiting ${dstKey === 'WIP_PROTO' ? 'Rack & Bin' : 'Rack & Pin'} assignment.`,
            },
            userId: { type: sql.UniqueIdentifier, value: user?._id || null },
            userName: { type: sql.NVarChar(150), value: user?.name || 'System Transfer' },
            now: { type: sql.DateTime2(3), value: now },
          },
          tx
        );
      }
    }

    if (dstKey === 'FLA') {
      await executeQuery(
        `UPDATE dbo.InventoryRecords
         SET available_quantity = available_quantity + @qty, updated_by = @userId, updated_at = @now
         WHERE id = @id`,
        {
          id: { type: sql.UniqueIdentifier, value: masterRow.id },
          qty: { type: sql.Int, value: transferQty },
          userId: { type: sql.UniqueIdentifier, value: user?._id || null },
          now: { type: sql.DateTime2(3), value: now },
        },
        tx
      );
    }

    if (typeof simulateFailureHook === 'function') {
      await simulateFailureHook('AFTER_DEST_ADD');
    }

    // Re-read fresh balances & master record within transaction
    const [freshInvRes, freshSrcBalRes, freshDstBalRes] = await Promise.all([
      executeQuery(`SELECT TOP 1 * FROM dbo.InventoryRecords WHERE id = @id`, { id: { type: sql.UniqueIdentifier, value: masterRow.id } }, tx),
      executeQuery(`SELECT TOP 1 * FROM dbo.TeamInventories WHERE id = @id`, { id: { type: sql.UniqueIdentifier, value: srcBalRow.id } }, tx),
      executeQuery(`SELECT TOP 1 * FROM dbo.TeamInventories WHERE id = @id`, { id: { type: sql.UniqueIdentifier, value: destBalId } }, tx),
    ]);

    const freshMaster = freshInvRes.recordset[0];
    const freshSrcBal = freshSrcBalRes.recordset[0];
    const freshDstBal = freshDstBalRes.recordset[0];

    // STEP 3: Create linked source & destination StockTransactions
    const srcTxnType = isDirectOutward
      ? TRANSACTION_TYPES.OUTWARD
      : isReturnToFla
        ? TRANSACTION_TYPES.TEAM_RETURN
        : TRANSACTION_TYPES.OUTWARD;
    const dstTxnType = isDirectOutward
      ? TRANSACTION_TYPES.TRANSFER_IN
      : isReturnToFla
        ? TRANSACTION_TYPES.INWARD
        : TRANSACTION_TYPES.TRANSFER_IN;

    const srcTxnId = generateTypedTxnId(
      srcTxnType === TRANSACTION_TYPES.TEAM_RETURN ? 'TXN-RET' : 'TXN-OUT'
    );
    const dstTxnId = generateTypedTxnId(
      dstTxnType === TRANSACTION_TYPES.INWARD ? 'TXN-INW' : 'TXN-TIN'
    );

    const requestIdVal = requestDoc ? requestDoc.requestId : '';
    const srcTeamLabel = INVENTORY_TEAM_LABELS[srcKey] || srcKey;
    const dstTeamLabel = INVENTORY_TEAM_LABELS[dstKey] || dstKey;
    const reqTeamLabel = requestDoc
      ? requestDoc.requestingTeam
      : isReturnToFla
        ? srcTeamLabel
        : dstTeamLabel;

    const cleanRemarks = remarks ? String(remarks).trim() : '';
    const cleanPo = poNumber ? String(poNumber).trim().toUpperCase() : (freshMaster.po_number || '');
    const cleanSupplierName = supplierName ? String(supplierName).trim() : '';
    const cleanSupplierLocation = supplierLocation ? String(supplierLocation).trim() : '';
    const cleanRecipient = recipient ? String(recipient).trim() : dstTeamLabel;
    const requestPurpose = requestDoc?.purpose ? String(requestDoc.purpose).trim() : '';

    if (cleanSupplierName) await ensureSupplier(cleanSupplierName, cleanSupplierLocation, tx);
    if (cleanPo) await ensurePurchaseOrder(cleanPo, cleanSupplierName, freshMaster.program, user?._id || null, tx);

    const srcRack = srcKey === 'FLA' ? freshMaster.rack : (freshSrcBal.rack || 'Location Pending');
    const srcBin = srcKey === 'FLA' ? freshMaster.bin : (freshSrcBal.pin || 'Location Pending');
    const srcBox = srcKey === 'FLA' ? freshMaster.storage_box : (freshSrcBal.assigned_location || 'Location Pending');
    const dstRack = dstKey === 'FLA' ? freshMaster.rack : (freshDstBal.rack || 'Location Pending');
    const dstPin = dstKey === 'FLA' ? freshMaster.bin : (freshDstBal.pin || 'Location Pending');
    const dstLocStatus = freshDstBal.location_status || (dstKey === 'FLA' ? 'ASSIGNED' : 'LOCATION_PENDING');
    const refVal = cleanPo || requestIdVal || transferId;
    const purposeVal = requestPurpose || cleanRemarks;

    const srcRowId = newUuid();
    const dstRowId = newUuid();

    const srcRemarksVal =
      cleanRemarks ||
      (isReturnToFla
        ? `Returned ${transferQty} units from ${srcTeamLabel} to FLA Central Inventory (${transferId})`
        : `Issued ${transferQty} units from ${srcTeamLabel} to ${dstTeamLabel} (${requestIdVal || transferId})`);

    const dstRemarksVal =
      cleanRemarks ||
      (isReturnToFla
        ? `Received returned ${transferQty} units from ${srcTeamLabel} (${transferId})`
        : `Team receipt of ${transferQty} units from ${srcTeamLabel} (${requestIdVal || transferId})`);

    const insertTxnSql = `
      INSERT INTO dbo.StockTransactions (
        id, transaction_id, type, inventory_record_id, part_number, mpn, tracking_id, barcode,
        program, rack, bin, storage_box, quantity, transaction_date, recipient, reference_number,
        remarks, processed_by, processed_by_name, request_id, component_request_id, requesting_team,
        transfer_id, source_team, destination_team, linked_transaction_id, previous_team_stock,
        total_stock_after_issue, purpose, destination_balance_id, destination_rack, destination_pin,
        destination_location_status, po_number, supplier_name, supplier_location, idempotency_key,
        created_at, updated_at
      ) VALUES (
        @rowId, @txnId, @type, @invId, @partNumber, @mpn, @trackingId, @barcode,
        @program, @rack, @bin, @box, @qty, @txDate, @recipient, @refNum,
        @remarks, @procBy, @procName, @reqId, @compReqId, @reqTeam,
        @trfId, @srcTeam, @dstTeam, @linkedId, @prevStock,
        @totalAfter, @purpose, @destBalId, @destRack, @destPin,
        @destLocStatus, @poNumber, @supName, @supLoc, @idempKey,
        @now, @now
      )
    `;

    const buildTxnParams = ({ rowId, txnId, type, linkedId, txnRemarks, idemp }) => ({
      rowId: { type: sql.UniqueIdentifier, value: rowId },
      txnId: { type: sql.NVarChar(100), value: txnId },
      type: { type: sql.NVarChar(32), value: type },
      invId: { type: sql.UniqueIdentifier, value: freshMaster.id },
      partNumber: { type: sql.NVarChar(120), value: freshMaster.part_number },
      mpn: { type: sql.NVarChar(120), value: freshMaster.mpn },
      trackingId: { type: sql.NVarChar(120), value: freshMaster.tracking_id || '' },
      barcode: { type: sql.NVarChar(120), value: freshMaster.barcode || '' },
      program: { type: sql.NVarChar(120), value: freshMaster.program },
      rack: { type: sql.NVarChar(120), value: srcRack },
      bin: { type: sql.NVarChar(120), value: srcBin },
      box: { type: sql.NVarChar(250), value: srcBox },
      qty: { type: sql.Int, value: transferQty },
      txDate: { type: sql.DateTime2(3), value: now },
      recipient: { type: sql.NVarChar(200), value: cleanRecipient },
      refNum: { type: sql.NVarChar(150), value: refVal },
      remarks: { type: sql.NVarChar(sql.MAX), value: txnRemarks },
      procBy: { type: sql.UniqueIdentifier, value: user?._id || null },
      procName: { type: sql.NVarChar(150), value: user?.name || 'System Operator' },
      reqId: { type: sql.NVarChar(100), value: requestIdVal },
      compReqId: { type: sql.UniqueIdentifier, value: requestDoc ? requestDoc._id : null },
      reqTeam: { type: sql.NVarChar(64), value: reqTeamLabel },
      trfId: { type: sql.NVarChar(100), value: transferId },
      srcTeam: { type: sql.NVarChar(32), value: srcKey },
      dstTeam: { type: sql.NVarChar(32), value: dstKey },
      linkedId: { type: sql.NVarChar(100), value: linkedId },
      prevStock: { type: sql.Int, value: previousTeamStock },
      totalAfter: { type: sql.Int, value: totalStockAfterIssue },
      purpose: { type: sql.NVarChar(sql.MAX), value: purposeVal },
      destBalId: { type: sql.UniqueIdentifier, value: destBalId },
      destRack: { type: sql.NVarChar(120), value: dstRack },
      destPin: { type: sql.NVarChar(120), value: dstPin },
      destLocStatus: { type: sql.NVarChar(32), value: dstLocStatus },
      poNumber: { type: sql.NVarChar(100), value: cleanPo },
      supName: { type: sql.NVarChar(200), value: cleanSupplierName },
      supLoc: { type: sql.NVarChar(200), value: cleanSupplierLocation },
      idempKey: { type: sql.NVarChar(150), value: idemp || null },
      now: { type: sql.DateTime2(3), value: now },
    });

    await executeQuery(
      insertTxnSql,
      buildTxnParams({
        rowId: srcRowId,
        txnId: srcTxnId,
        type: srcTxnType,
        linkedId: dstTxnId,
        txnRemarks: srcRemarksVal,
        idemp: cleanIdempotencyKey || null,
      }),
      tx
    );

    await executeQuery(
      insertTxnSql,
      buildTxnParams({
        rowId: dstRowId,
        txnId: dstTxnId,
        type: dstTxnType,
        linkedId: srcTxnId,
        txnRemarks: dstRemarksVal,
        idemp: null,
      }),
      tx
    );

    await recordAuditLog(
      {
        category: 'TRANSFER',
        operation: srcTxnType,
        actorId: user?._id || null,
        actorRole: user?.role || '',
        actorName: user?.name || '',
        entityType: 'StockTransaction',
        entityId: srcRowId,
        partNumber: freshMaster.part_number,
        quantityChange: transferQty,
        sourceTeam: srcKey,
        destinationTeam: dstKey,
        requestId: requestIdVal,
        details: { transferId, srcTxnId, dstTxnId },
      },
      tx
    );

    const [srcTxnRes, dstTxnRes] = await Promise.all([
      executeQuery(`SELECT TOP 1 * FROM dbo.StockTransactions WHERE id = @id`, { id: { type: sql.UniqueIdentifier, value: srcRowId } }, tx),
      executeQuery(`SELECT TOP 1 * FROM dbo.StockTransactions WHERE id = @id`, { id: { type: sql.UniqueIdentifier, value: dstRowId } }, tx),
    ]);

    return {
      transferId,
      masterRecord: mapInventoryRecord(freshMaster),
      sourceBalance: mapTeamInventory(freshSrcBal),
      destinationBalance: mapTeamInventory(freshDstBal),
      sourceTransaction: mapStockTransaction(srcTxnRes.recordset[0]),
      destinationTransaction: mapStockTransaction(dstTxnRes.recordset[0]),
    };
  };

  if (externalTx) {
    return runCore(externalTx);
  }
  return executeTransaction(runCore);
};

module.exports = {
  executeAtomicTeamTransfer,
  generateTransferId,
};
