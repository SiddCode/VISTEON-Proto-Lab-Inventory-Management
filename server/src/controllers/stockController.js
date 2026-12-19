const mongoose = require('mongoose');
const InventoryRecord = require('../models/InventoryRecord');
const TeamInventory = require('../models/TeamInventory');
const StockTransaction = require('../models/StockTransaction');
const {
  TRANSACTION_TYPES,
  INVENTORY_TEAMS,
  FG_STORE_KEY,
  FG_STORE_LABEL,
  WIP_ROLES,
  ROLE_TO_TEAM,
} = require('../config/constants');
const { generateTxnId } = require('./inventoryController');
const { executeAtomicTeamTransfer, supportsMongoTransactions } = require('../utils/atomicTransfer');
const {
  resolveOutwardDestination,
  resolveWipDestination,
  resolveInwardTimestamp,
} = require('../utils/programHelper');
const { isValidFlaRack, getActiveFlaRackLabels } = require('../utils/flaRackHelper');
const { createTeamNotification } = require('./notificationController');
const { logInfo } = require('../config/logger');

// @desc    Receive additional stock for an existing part (Inward Receipt / Request Additional Quantity)
// @route   POST /api/stock/inward
// @access  Private (ADMIN, FLA)
const receiveStock = async (req, res, next) => {
  try {
    const {
      inventoryRecordId,
      quantity,
      rack,
      bin,
      storageBox,
      supplierName,
      supplierDetails,
      supplierLocation,
      trackingId,
      poNumber,
      destination,
      minStockThreshold,
      remarks,
      referenceNumber,
      inwardDate,
      idempotencyKey,
    } = req.body;

    if (!inventoryRecordId || quantity === undefined || quantity === null || quantity === '') {
      return res.status(400).json({
        success: false,
        message: 'Please provide Inventory Record ID and Quantity',
      });
    }

    const parsedQty = Number(quantity);
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Received quantity must be a positive number greater than zero',
      });
    }

    // Idempotency protection prevents double stock addition on repeat confirms
    const cleanIdempotencyKey = idempotencyKey ? String(idempotencyKey).trim() : '';
    if (cleanIdempotencyKey) {
      const existingTxn = await StockTransaction.findOne({ idempotencyKey: cleanIdempotencyKey }).lean();
      if (existingTxn) {
        const existingItem = await InventoryRecord.findById(existingTxn.inventoryRecord).lean();
        return res.status(200).json({
          success: true,
          alreadyProcessed: true,
          message: `Inward receipt already recorded (${existingTxn.transactionId}).`,
          item: existingItem,
          transaction: existingTxn,
        });
      }
    }

    const existingRecord = await InventoryRecord.findOne({ _id: inventoryRecordId, active: true });
    if (!existingRecord) {
      return res.status(404).json({
        success: false,
        message: 'Inventory record not found or inactive',
      });
    }

    const effectiveDate = resolveInwardTimestamp(inwardDate);

    // Build non-destructive updates (preserve existing rack/bin defaults unless explicitly changed)
    const setFields = {
      lastInwardDate: effectiveDate,
      updatedBy: req.user?._id,
    };

    if (rack && rack.trim()) {
      setFields.rack = rack.trim().toUpperCase();
    }
    if (bin && bin.trim()) {
      setFields.bin = bin.trim().toUpperCase();
    }
    if (storageBox && storageBox.trim() && (!rack || !bin)) {
      if (storageBox.includes('/')) {
        const parts = storageBox.split('/');
        setFields.rack = parts[0].trim().toUpperCase();
        setFields.bin = parts[1].trim().toUpperCase();
      } else {
        setFields.bin = storageBox.trim().toUpperCase();
      }
    }

    if (setFields.rack && setFields.rack !== existingRecord.rack) {
      if (!(await isValidFlaRack(setFields.rack))) {
        const allowedLabels = await getActiveFlaRackLabels();
        return res.status(400).json({
          success: false,
          message: `Invalid or inactive Rack '${setFields.rack}'. Allowed active FLA racks: ${allowedLabels.join(', ')}.`,
        });
      }
    }

    if (supplierName !== undefined && String(supplierName).trim()) {
      setFields.supplierName = String(supplierName).trim();
    }
    if (supplierLocation !== undefined && String(supplierLocation).trim()) {
      setFields.supplierLocation = String(supplierLocation).trim();
      if (supplierDetails === undefined) setFields.supplierDetails = setFields.supplierLocation;
    }
    if (supplierDetails !== undefined && String(supplierDetails).trim()) {
      setFields.supplierDetails = String(supplierDetails).trim();
      if (supplierLocation === undefined) setFields.supplierLocation = setFields.supplierDetails;
    }
    if (poNumber !== undefined && String(poNumber).trim()) {
      setFields.poNumber = String(poNumber).trim().toUpperCase();
    }
    if (minStockThreshold !== undefined && minStockThreshold !== '') {
      const parsedThresh = Number(minStockThreshold);
      if (isNaN(parsedThresh) || parsedThresh < 0) {
        return res.status(400).json({
          success: false,
          message: 'Minimum Stock Threshold must be a non-negative number',
        });
      }
      setFields.minStockThreshold = parsedThresh;
    }
    if (destination !== undefined && String(destination).trim()) {
      try {
        const destInfo = resolveWipDestination(destination, { required: false });
        if (destInfo.destinationTeam) {
          setFields.destinationTeam = destInfo.destinationTeam;
          setFields.destinationTeamLabel = destInfo.destinationTeamLabel;
        }
      } catch (destErr) {
        return res.status(destErr.statusCode || 400).json({ success: false, message: destErr.message });
      }
    }
    if (trackingId && String(trackingId).trim() && !existingRecord.trackingId) {
      const cleanTrk = String(trackingId).trim().toUpperCase();
      const trkTaken = await InventoryRecord.findOne({
        trackingId: cleanTrk,
        _id: { $ne: existingRecord._id },
      }).lean();
      if (trkTaken) {
        return res.status(409).json({
          success: false,
          message: `Tracking ID '${cleanTrk}' is already registered in the system.`,
        });
      }
      setFields.trackingId = cleanTrk;
    }

    const finalRack = setFields.rack || existingRecord.rack || 'RACK-01';
    const finalBin = setFields.bin || existingRecord.bin || 'BIN-01';
    setFields.storageBox = `${finalRack} / ${finalBin}`;

    const updateFields = {
      $inc: { availableQuantity: parsedQty },
      $set: setFields,
    };

    const runInwardWrite = async (session = null) => {
      const opts = session ? { new: false, session } : { new: false };
      const preUpdateDoc = await InventoryRecord.findOneAndUpdate(
        { _id: inventoryRecordId, active: true },
        updateFields,
        opts
      );
      if (!preUpdateDoc) {
        const notFoundErr = new Error('Inventory record not found or inactive');
        notFoundErr.statusCode = 404;
        throw notFoundErr;
      }

      const previousQuantity = Number(preUpdateDoc.availableQuantity) || 0;
      const newQuantity = previousQuantity + parsedQty;
      const updatedRecord = await InventoryRecord.findById(preUpdateDoc._id, null, session ? { session } : {});

      await TeamInventory.findOneAndUpdate(
        { inventoryRecord: updatedRecord._id, owningTeam: 'FLA' },
        {
          $inc: { receivedQuantity: parsedQty },
          $set: {
            availableQuantity: newQuantity,
            rack: updatedRecord.rack,
            pin: updatedRecord.bin,
            bin: updatedRecord.bin,
            assignedLocation: updatedRecord.storageBox,
            receivedDate: effectiveDate,
            lastTransferredBy: req.user?._id,
            active: true,
          },
          $setOnInsert: {
            inventoryRecord: updatedRecord._id,
            owningTeam: 'FLA',
          },
        },
        session ? { upsert: true, new: true, session } : { upsert: true, new: true }
      );

      const effectiveSupplierName =
        (supplierName !== undefined ? String(supplierName).trim() : '') || updatedRecord.supplierName || '';
      const effectiveSupplierLocation =
        (supplierLocation !== undefined ? String(supplierLocation).trim() : '') ||
        (supplierDetails !== undefined ? String(supplierDetails).trim() : '') ||
        updatedRecord.supplierLocation ||
        updatedRecord.supplierDetails ||
        '';
      const effectiveSupplierDetails =
        (supplierDetails !== undefined ? String(supplierDetails).trim() : '') ||
        effectiveSupplierLocation;
      const effectivePo = setFields.poNumber || updatedRecord.poNumber || '';

      const txnPayload = {
        transactionId: generateTxnId(TRANSACTION_TYPES.INWARD),
        type: TRANSACTION_TYPES.INWARD,
        inventoryRecord: updatedRecord._id,
        partNumber: updatedRecord.partNumber,
        mpn: updatedRecord.mpn,
        trackingId: updatedRecord.trackingId || '',
        barcode: updatedRecord.barcode,
        program: updatedRecord.program,
        rack: updatedRecord.rack,
        bin: updatedRecord.bin,
        storageBox: updatedRecord.storageBox,
        quantity: parsedQty,
        previousQuantity,
        newQuantity,
        transactionDate: effectiveDate,
        destinationTeam: 'FLA',
        recipient: 'FLA Central Inventory',
        supplierName: effectiveSupplierName,
        supplierDetails: effectiveSupplierDetails,
        supplierLocation: effectiveSupplierLocation,
        poNumber: effectivePo,
        referenceNumber: referenceNumber ? String(referenceNumber).trim() : effectivePo || '',
        remarks: remarks ? String(remarks).trim() : 'Additional Inward Receipt',
        processedBy: req.user?._id,
        processedByName: req.user?.name || 'System Operator',
        ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {}),
      };

      const createdDocs = session
        ? await StockTransaction.create([txnPayload], { session })
        : [await StockTransaction.create(txnPayload)];

      return { updatedRecord, transaction: createdDocs[0] };
    };

    let result;
    if (supportsMongoTransactions()) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          result = await runInwardWrite(session);
        });
      } finally {
        await session.endSession();
      }
    } else {
      result = await runInwardWrite(null);
    }

    logInfo('STOCK', 'Additional stock inward confirmed', {
      operation: 'ADDITIONAL_INWARD',
      componentId: String(result.updatedRecord._id),
      partNumber: result.updatedRecord.partNumber,
      quantityChange: parsedQty,
      newQuantity: result.updatedRecord.availableQuantity,
      sourceTeam: 'EXTERNAL',
      destinationTeam: 'FLA',
      transactionId: result.transaction?.transactionId || '',
      actorId: req.user ? String(req.user._id) : null,
    });

    res.status(201).json({
      success: true,
      message: `Successfully received ${parsedQty} units for Part ${result.updatedRecord.partNumber}. New available stock: ${result.updatedRecord.availableQuantity}.`,
      item: result.updatedRecord,
      transaction: result.transaction,
    });
  } catch (err) {
    if (err.code === 11000 && err.keyPattern?.idempotencyKey && req.body?.idempotencyKey) {
      const existingTxn = await StockTransaction.findOne({ idempotencyKey: String(req.body.idempotencyKey).trim() }).lean();
      if (existingTxn) {
        const existingItem = await InventoryRecord.findById(existingTxn.inventoryRecord).lean();
        return res.status(200).json({
          success: true,
          alreadyProcessed: true,
          message: `Inward receipt already recorded (${existingTxn.transactionId}).`,
          item: existingItem,
          transaction: existingTxn,
        });
      }
    }
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};

// @desc    Get components eligible for Outward strictly from issuing team's available inventory
// @route   GET /api/stock/outward/items
// @access  Private (ADMIN, FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY)
const getOutwardEligibleItems = async (req, res, next) => {
  try {
    const role = req.user.role;
    const {
      q = '',
      program = 'ALL',
      sourceTeam: requestedSource = '',
      page = 1,
      limit = 10,
    } = req.query;

    let effectiveTeam = role;
    if (role === 'ADMIN') {
      effectiveTeam = INVENTORY_TEAMS.includes(requestedSource) ? requestedSource : 'FLA';
    } else if (!INVENTORY_TEAMS.includes(role)) {
      return res.status(403).json({ success: false, message: 'Unauthorized team access.' });
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    if (effectiveTeam === 'FLA') {
      const query = { active: true, availableQuantity: { $gt: 0 } };
      if (program && program !== 'ALL') query.program = program;
      if (q && q.trim()) {
        const rx = new RegExp(q.trim(), 'i');
        query.$or = [
          { partNumber: rx },
          { mpn: rx },
          { trackingId: rx },
          { barcode: rx },
          { poNumber: rx },
          { rack: rx },
          { bin: rx },
        ];
      }

      const [records, totalItems] = await Promise.all([
        InventoryRecord.find(query)
          .sort({ createdAt: -1, _id: -1 })
          .skip(skip)
          .limit(limitNum)
          .lean(),
        InventoryRecord.countDocuments(query),
      ]);

      const items = records.map((r) => ({
        ...r,
        inventoryRecordId: r._id,
        owningTeam: 'FLA',
        rack: r.rack,
        pin: r.bin,
        storageBox: r.storageBox || `${r.rack} / ${r.bin}`,
      }));

      return res.json({
        success: true,
        owningTeam: 'FLA',
        items,
        pagination: {
          totalItems,
          totalPages: Math.ceil(totalItems / limitNum) || 1,
          currentPage: pageNum,
          limit: limitNum,
        },
      });
    }

    // WIP team outward: read strictly from that WIP team's TeamInventory
    const masterFilter = { active: true };
    if (program && program !== 'ALL') masterFilter.program = program;
    if (q && q.trim()) {
      const rx = new RegExp(q.trim(), 'i');
      masterFilter.$or = [
        { partNumber: rx },
        { mpn: rx },
        { trackingId: rx },
        { barcode: rx },
        { poNumber: rx },
      ];
    }

    const matchingMasterIds = await InventoryRecord.find(masterFilter).distinct('_id');
    const balQuery = {
      owningTeam: effectiveTeam,
      active: true,
      availableQuantity: { $gt: 0 },
      inventoryRecord: { $in: matchingMasterIds },
    };

    const [balances, totalItems] = await Promise.all([
      TeamInventory.find(balQuery)
        .sort({ updatedAt: -1, _id: -1 })
        .skip(skip)
        .limit(limitNum)
        .populate(
          'inventoryRecord',
          'partNumber mpn trackingId barcode program poNumber minStockThreshold trackingMode remarks'
        )
        .lean(),
      TeamInventory.countDocuments(balQuery),
    ]);

    const items = balances
      .filter((b) => b.inventoryRecord)
      .map((b) => ({
        _id: b.inventoryRecord._id,
        inventoryRecordId: b.inventoryRecord._id,
        teamBalanceId: b._id,
        owningTeam: b.owningTeam,
        partNumber: b.inventoryRecord.partNumber,
        mpn: b.inventoryRecord.mpn,
        trackingId: b.inventoryRecord.trackingId,
        barcode: b.inventoryRecord.barcode,
        program: b.inventoryRecord.program,
        poNumber: b.inventoryRecord.poNumber || '',
        minStockThreshold: b.inventoryRecord.minStockThreshold ?? 10,
        trackingMode: b.inventoryRecord.trackingMode || 'QUANTITY',
        remarks: b.inventoryRecord.remarks || '',
        availableQuantity: b.availableQuantity,
        rack: b.rack || 'Location Pending',
        pin: b.pin || b.bin || 'Location Pending',
        bin: b.pin || b.bin || 'Location Pending',
        storageBox: b.assignedLocation || 'Location Pending',
        locationStatus: b.locationStatus || 'LOCATION_PENDING',
      }));

    res.json({
      success: true,
      owningTeam: effectiveTeam,
      items,
      pagination: {
        totalItems,
        totalPages: Math.ceil(totalItems / limitNum) || 1,
        currentPage: pageNum,
        limit: limitNum,
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Issue / Transfer components across teams (FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY)
// @route   POST /api/stock/outward
// @access  Private (ADMIN, FLA, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY)
const issueStock = async (req, res, next) => {
  try {
    const {
      inventoryRecordId,
      trackingId,
      barcode,
      quantity,
      destination,
      destinationTeam: rawDestinationTeam,
      recipient,
      sourceTeam: requestedSourceTeam,
      poNumber,
      referenceNumber,
      supplierName = '',
      supplierLocation = '',
      remarks,
      outwardDate,
      idempotencyKey,
    } = req.body;

    if (!inventoryRecordId && !trackingId && !barcode) {
      return res.status(400).json({
        success: false,
        message: 'Component identifier (Barcode, Tracking ID, or Inventory ID) is required',
      });
    }

    const parsedQty = Number(quantity);
    if (!Number.isFinite(parsedQty) || parsedQty <= 0 || !Number.isInteger(parsedQty)) {
      return res.status(400).json({
        success: false,
        message: 'Outward quantity must be a positive whole number greater than zero',
      });
    }

    // Authoritative issuing team check (never trust frontend-supplied team ID)
    const userRole = req.user.role;
    let sourceTeam = userRole;
    if (userRole === 'ADMIN') {
      sourceTeam = INVENTORY_TEAMS.includes(requestedSourceTeam) ? requestedSourceTeam : 'FLA';
    } else if (!INVENTORY_TEAMS.includes(userRole)) {
      return res.status(403).json({
        success: false,
        message: 'Your role is not authorized to perform outward transfers.',
      });
    } else if (requestedSourceTeam && requestedSourceTeam !== userRole) {
      return res.status(403).json({
        success: false,
        message: `Access denied. ${ROLE_TO_TEAM[userRole] || userRole} cannot issue stock from ${requestedSourceTeam}.`,
      });
    }

    // Validate & resolve destination team excluding issuing team
    let destInfo;
    try {
      destInfo = resolveOutwardDestination(
        destination !== undefined ? destination : (rawDestinationTeam !== undefined ? rawDestinationTeam : recipient),
        sourceTeam
      );
    } catch (destErr) {
      return res.status(destErr.statusCode || 400).json({
        success: false,
        message: destErr.message,
      });
    }

    // Resolve master InventoryRecord cleanly
    const filter = { active: true };
    if (inventoryRecordId) {
      filter._id = inventoryRecordId;
    } else {
      const cleanIdentifier = String(barcode || trackingId).trim().toUpperCase();
      filter.$or = [
        { trackingId: cleanIdentifier },
        { barcode: cleanIdentifier },
        { partNumber: cleanIdentifier },
      ];
    }

    const existingRecord = await InventoryRecord.findOne(filter);
    if (!existingRecord) {
      return res.status(404).json({
        success: false,
        message: 'No active inventory record found matching the scanned barcode or Tracking ID.',
      });
    }

    const cleanSupplierName = supplierName ? String(supplierName).trim() : '';
    const cleanSupplierLocation = supplierLocation ? String(supplierLocation).trim() : '';

    // Execute atomic team-to-team / destination transfer using authoritative current server UTC timestamp
    const actualTransactionTimestamp = new Date();
    const effectivePo = poNumber !== undefined ? poNumber : (referenceNumber || existingRecord.poNumber || '');
    const resolvedRecipientLabel =
      destInfo.destinationTeam === 'FG_STORE'
        ? destInfo.destinationTeamLabel
        : `${destInfo.destinationTeamLabel} Inventory`;

    let transferResult;
    try {
      transferResult = await executeAtomicTeamTransfer({
        inventoryRecordId: existingRecord._id,
        sourceTeam,
        destinationTeam: destInfo.destinationTeam,
        quantity: parsedQty,
        user: req.user,
        remarks: remarks ? String(remarks).trim() : '',
        poNumber: effectivePo,
        supplierName: cleanSupplierName,
        supplierLocation: cleanSupplierLocation,
        recipient: resolvedRecipientLabel,
        transferDate: actualTransactionTimestamp,
        transferMode: 'OUTWARD',
        idempotencyKey: idempotencyKey || '',
      });
    } catch (transferErr) {
      if (transferErr.statusCode) {
        return res.status(transferErr.statusCode).json({
          success: false,
          message: transferErr.message,
          availableQuantity: transferErr.availableQuantity,
        });
      }
      throw transferErr;
    }

    const remainingSourceQty =
      sourceTeam === 'FLA'
        ? transferResult.masterRecord?.availableQuantity ?? 0
        : transferResult.sourceBalance?.availableQuantity ?? 0;
    const minThreshold = transferResult.masterRecord?.minStockThreshold ?? 10;
    const thresholdReached = remainingSourceQty <= minThreshold;
    const thresholdWarning = thresholdReached
      ? `Warning: Remaining stock will reach ${remainingSourceQty}, which is at or below the minimum stock threshold of ${minThreshold}.`
      : null;

    // Create notification ONLY AFTER successful commit (idempotent via transferId dedupeKey)
    if (!transferResult.alreadyProcessed) {
      const srcLabel = ROLE_TO_TEAM[sourceTeam] || sourceTeam;
      const dstLabel = destInfo.destinationTeamLabel;
      const partNo = transferResult.masterRecord?.partNumber || existingRecord.partNumber;
      const isWipToFgStore = WIP_ROLES.includes(sourceTeam) && destInfo.destinationTeam === FG_STORE_KEY;

      await createTeamNotification({
        inventoryRecord: transferResult.masterRecord || existingRecord,
        actorUser: req.user,
        sourceTeam,
        recipientTeam: isWipToFgStore ? 'FLA' : destInfo.destinationTeam,
        recipientTeamLabel: isWipToFgStore ? ROLE_TO_TEAM.FLA : dstLabel,
        destinationTeam: destInfo.destinationTeam,
        destinationTeamLabel: dstLabel,
        quantity: parsedQty,
        poNumber: effectivePo,
        supplierName: cleanSupplierName,
        supplierLocation: cleanSupplierLocation,
        storageBox: transferResult.sourceBalance?.assignedLocation || existingRecord.storageBox || '',
        remarks: remarks ? String(remarks).trim() : '',
        transferId: transferResult.transferId,
        transactionId: transferResult.sourceTransaction?.transactionId || '',
        transactionDate: transferResult.sourceTransaction?.transactionDate || actualTransactionTimestamp,
        type: isWipToFgStore ? 'WIP_FG_STORE_OUTWARD' : 'TEAM_OUTWARD_RECEIVED',
        title: isWipToFgStore ? 'Stock Outward to FG Store' : `Components Received from ${srcLabel}`,
        customMessage: isWipToFgStore
          ? `${srcLabel} issued ${parsedQty} units of ${partNo} to ${FG_STORE_LABEL}.`
          : `${dstLabel} received ${parsedQty} units of ${partNo} from ${srcLabel}.`,
        dedupeKey: isWipToFgStore
          ? `outward-fg-fla:${transferResult.transferId}`
          : `outward:${transferResult.transferId}:${destInfo.destinationTeam}`,
      });
    }

    if (!transferResult.alreadyProcessed) {
      logInfo('STOCK', 'Outward stock transfer confirmed', {
        operation: 'OUTWARD_TRANSFER',
        componentId: String(existingRecord._id),
        partNumber: existingRecord.partNumber,
        quantityChange: -parsedQty,
        remainingQuantity: remainingSourceQty,
        sourceTeam,
        destinationTeam: destInfo.destinationTeam,
        transferId: transferResult.transferId,
        transactionId: transferResult.sourceTransaction?.transactionId || '',
        actorId: req.user ? String(req.user._id) : null,
      });
    }

    res.status(200).json({
      success: true,
      alreadyProcessed: Boolean(transferResult.alreadyProcessed),
      message: `Issued ${parsedQty} units of ${existingRecord.partNumber} from ${ROLE_TO_TEAM[sourceTeam] || sourceTeam} to ${destInfo.destinationTeamLabel}. Remaining stock: ${remainingSourceQty}.`,
      transferId: transferResult.transferId,
      sourceTeam,
      destinationTeam: destInfo.destinationTeam,
      destinationTeamLabel: destInfo.destinationTeamLabel,
      remainingSourceQuantity: remainingSourceQty,
      thresholdWarning,
      item: transferResult.masterRecord,
      sourceBalance: transferResult.sourceBalance,
      destinationBalance: transferResult.destinationBalance,
      transaction: transferResult.sourceTransaction,
      transferInTransaction: transferResult.destinationTransaction,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get stock transactions history
// @route   GET /api/stock/transactions
// @access  Private
const getTransactions = async (req, res, next) => {
  try {
    const role = req.user.role;
    const isWip = WIP_ROLES.includes(role);
    const {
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
    } = req.query;

    const query = {};
    const INWARD_TYPES = [TRANSACTION_TYPES.INWARD, TRANSACTION_TYPES.TRANSFER_IN];
    const OUTWARD_TYPES = [TRANSACTION_TYPES.OUTWARD, TRANSACTION_TYPES.TEAM_RETURN];

    // Strict per-team ledger deduplication:
    // A team sees ONLY 1 row per movement:
    // - INWARD when that team is the destination receiving stock (INWARD / TRANSFER_IN)
    // - OUTWARD when that team is the source issuing stock (OUTWARD / TEAM_RETURN)
    if (isWip) {
      if (type === 'INWARD' || type === 'TRANSFER_IN') {
        query.type = { $in: INWARD_TYPES };
        query.destinationTeam = role;
      } else if (type === 'OUTWARD' || type === 'TEAM_RETURN') {
        query.type = { $in: OUTWARD_TYPES };
        query.sourceTeam = role;
      } else {
        query.$or = [
          { type: { $in: INWARD_TYPES }, destinationTeam: role },
          { type: { $in: OUTWARD_TYPES }, sourceTeam: role },
        ];
      }
    } else if (role === 'FLA') {
      const flaInwardCond = {
        type: { $in: INWARD_TYPES },
        $or: [
          { destinationTeam: 'FLA' },
          { destinationTeam: '' },
          { destinationTeam: { $exists: false } },
        ],
      };
      const flaOutwardCond = {
        type: { $in: OUTWARD_TYPES },
        $or: [
          { sourceTeam: 'FLA' },
          { sourceTeam: '' },
          { sourceTeam: { $exists: false } },
        ],
      };

      if (type === 'INWARD' || type === 'TRANSFER_IN') {
        query.$and = [flaInwardCond];
      } else if (type === 'OUTWARD' || type === 'TEAM_RETURN') {
        query.$and = [flaOutwardCond];
      } else {
        query.$or = [flaInwardCond, flaOutwardCond];
      }

      if (sourceTeam && sourceTeam !== 'ALL') {
        query.$and = query.$and || [];
        query.$and.push({ sourceTeam });
      }
    } else {
      // ADMIN view
      if (type === 'INWARD' || type === 'TRANSFER_IN') {
        query.type = { $in: INWARD_TYPES };
      } else if (type === 'OUTWARD' || type === 'TEAM_RETURN') {
        query.type = { $in: OUTWARD_TYPES };
      }
      if (sourceTeam && sourceTeam !== 'ALL') {
        query.sourceTeam = sourceTeam;
      }
    }

    if (destinationTeam && destinationTeam !== 'ALL') {
      query.$and = query.$and || [];
      query.$and.push({ destinationTeam });
    }

    if (mine === 'true') {
      if (isWip) {
        query.$and = query.$and || [];
        query.$and.push({ sourceTeam: role });
      } else if (req.user?._id) {
        query.processedBy = req.user._id;
      }
    }

    if (program && program !== 'ALL') {
      query.program = program;
    }

    if (q && q.trim()) {
      const searchRegex = new RegExp(q.trim(), 'i');
      const searchOr = [
        { transactionId: searchRegex },
        { transferId: searchRegex },
        { partNumber: searchRegex },
        { mpn: searchRegex },
        { trackingId: searchRegex },
        { barcode: searchRegex },
        { poNumber: searchRegex },
        { supplierName: searchRegex },
        { supplierLocation: searchRegex },
        { rack: searchRegex },
        { bin: searchRegex },
        { recipient: searchRegex },
        { referenceNumber: searchRegex },
      ];
      query.$and = query.$and || [];
      query.$and.push({ $or: searchOr });
    }

    if (startDate || endDate) {
      query.transactionDate = {};
      if (startDate) {
        query.transactionDate.$gte = new Date(startDate);
      }
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        query.transactionDate.$lte = end;
      }
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    const sortOptions = {};
    sortOptions[sortBy] = sortOrder === 'asc' ? 1 : -1;
    sortOptions._id = sortOrder === 'asc' ? 1 : -1;

    const [rawTransactions, totalItems] = await Promise.all([
      StockTransaction.find(query)
        .sort(sortOptions)
        .skip(skip)
        .limit(limitNum)
        .populate('processedBy', 'name email')
        .lean(),
      StockTransaction.countDocuments(query),
    ]);

    const transactions = rawTransactions.map((t) => ({
      ...t,
      rawType: t.type,
      displayType: INWARD_TYPES.includes(t.type) ? 'INWARD' : 'OUTWARD',
      type: INWARD_TYPES.includes(t.type) ? 'INWARD' : 'OUTWARD',
    }));

    res.json({
      success: true,
      transactions,
      pagination: {
        totalItems,
        totalPages: Math.ceil(totalItems / limitNum) || 1,
        currentPage: pageNum,
        limit: limitNum,
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get single transaction by ID
// @route   GET /api/stock/transactions/:id
// @access  Private
const getTransactionById = async (req, res, next) => {
  try {
    const transaction = await StockTransaction.findById(req.params.id)
      .populate('processedBy', 'name email')
      .populate('inventoryRecord');

    if (!transaction) {
      return res.status(404).json({ success: false, message: 'Transaction not found' });
    }

    res.json({
      success: true,
      transaction,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  receiveStock,
  getOutwardEligibleItems,
  issueStock,
  getTransactions,
  getTransactionById,
};
