const InventoryRecord = require('../models/InventoryRecord');
const TeamInventory = require('../models/TeamInventory');
const StockTransaction = require('../models/StockTransaction');
const {
  TRANSACTION_TYPES,
  INVENTORY_TEAMS,
  WIP_ROLES,
  ROLE_TO_TEAM,
} = require('../config/constants');
const { generateTxnId } = require('./inventoryController');
const { executeAtomicTeamTransfer } = require('../utils/atomicTransfer');
const { resolveOutwardDestination } = require('../utils/programHelper');
const { createTeamNotification } = require('./notificationController');

// @desc    Receive additional stock for an existing part (Inward Receipt)
// @route   POST /api/stock/inward
// @access  Private
const receiveStock = async (req, res, next) => {
  try {
    const {
      inventoryRecordId,
      quantity,
      rack,
      bin,
      storageBox,
      remarks,
      referenceNumber,
      inwardDate,
    } = req.body;

    if (!inventoryRecordId || !quantity) {
      return res.status(400).json({
        success: false,
        message: 'Please provide Inventory Record ID and Quantity',
      });
    }

    const parsedQty = Number(quantity);
    if (isNaN(parsedQty) || parsedQty <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Received quantity must be a positive number greater than zero',
      });
    }

    // Atomic update to prevent race conditions
    const updateFields = {
      $inc: { availableQuantity: parsedQty },
      $set: {
        lastInwardDate: inwardDate ? new Date(inwardDate) : new Date(),
        updatedBy: req.user?._id,
      },
    };

    // If rack/bin updated
    if (rack && rack.trim()) {
      updateFields.$set.rack = rack.trim().toUpperCase();
    }
    if (bin && bin.trim()) {
      updateFields.$set.bin = bin.trim().toUpperCase();
    }
    if (storageBox && storageBox.trim() && (!rack || !bin)) {
      if (storageBox.includes('/')) {
        const parts = storageBox.split('/');
        updateFields.$set.rack = parts[0].trim().toUpperCase();
        updateFields.$set.bin = parts[1].trim().toUpperCase();
      } else {
        updateFields.$set.bin = storageBox.trim().toUpperCase();
      }
    }

    const existingRecord = await InventoryRecord.findOne({ _id: inventoryRecordId, active: true });
    if (!existingRecord) {
      return res.status(404).json({
        success: false,
        message: 'Inventory record not found or inactive',
      });
    }

    const finalRack = updateFields.$set.rack || existingRecord.rack || 'RACK-01';
    const finalBin = updateFields.$set.bin || existingRecord.bin || 'BIN-01';
    updateFields.$set.storageBox = `${finalRack} / ${finalBin}`;

    const updatedRecord = await InventoryRecord.findOneAndUpdate(
      { _id: inventoryRecordId, active: true },
      updateFields,
      { new: true }
    );

    const effectiveDate = inwardDate ? new Date(inwardDate) : new Date();

    // Sync FLA Central Inventory balance in TeamInventory
    await TeamInventory.findOneAndUpdate(
      { inventoryRecord: updatedRecord._id, owningTeam: 'FLA' },
      {
        $inc: { receivedQuantity: parsedQty },
        $set: {
          availableQuantity: updatedRecord.availableQuantity,
          rack: updatedRecord.rack,
          bin: updatedRecord.bin,
          assignedLocation: updatedRecord.storageBox,
          lastTransferredBy: req.user?._id,
          active: true,
        },
        $setOnInsert: {
          inventoryRecord: updatedRecord._id,
          owningTeam: 'FLA',
          receivedDate: effectiveDate,
        },
      },
      { upsert: true, new: true }
    );

    // Create immutable stock transaction
    const transaction = await StockTransaction.create({
      transactionId: generateTxnId(TRANSACTION_TYPES.INWARD),
      type: TRANSACTION_TYPES.INWARD,
      inventoryRecord: updatedRecord._id,
      partNumber: updatedRecord.partNumber,
      mpn: updatedRecord.mpn,
      trackingId: updatedRecord.trackingId,
      barcode: updatedRecord.barcode,
      program: updatedRecord.program,
      rack: updatedRecord.rack,
      bin: updatedRecord.bin,
      storageBox: updatedRecord.storageBox,
      quantity: parsedQty,
      transactionDate: effectiveDate,
      destinationTeam: 'FLA',
      referenceNumber: referenceNumber ? referenceNumber.trim() : '',
      remarks: remarks ? remarks.trim() : 'Stock Inward Receipt',
      processedBy: req.user?._id,
      processedByName: req.user?.name || 'System Operator',
    });

    res.status(201).json({
      success: true,
      message: `Successfully received ${parsedQty} units for Part ${updatedRecord.partNumber}. New available stock: ${updatedRecord.availableQuantity}.`,
      item: updatedRecord,
      transaction,
    });
  } catch (err) {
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

    // Execute atomic team-to-team transfer
    const effectivePo = poNumber !== undefined ? poNumber : (referenceNumber || existingRecord.poNumber || '');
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
        recipient: `${destInfo.destinationTeamLabel} Inventory`,
        transferDate: outwardDate ? new Date(outwardDate) : new Date(),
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

    // Create notification for the receiving team ONLY (idempotent via transferId dedupeKey)
    if (!transferResult.alreadyProcessed) {
      const srcLabel = ROLE_TO_TEAM[sourceTeam] || sourceTeam;
      const dstLabel = destInfo.destinationTeamLabel;
      const partNo = transferResult.masterRecord?.partNumber || existingRecord.partNumber;
      await createTeamNotification({
        inventoryRecord: transferResult.masterRecord || existingRecord,
        actorUser: req.user,
        sourceTeam,
        destinationTeam: destInfo.destinationTeam,
        destinationTeamLabel: dstLabel,
        quantity: parsedQty,
        poNumber: effectivePo,
        transferId: transferResult.transferId,
        transactionId: transferResult.sourceTransaction?.transactionId || '',
        transactionDate: transferResult.sourceTransaction?.transactionDate || new Date(),
        type: 'TEAM_OUTWARD_RECEIVED',
        title: `Components Received from ${srcLabel}`,
        customMessage: `${dstLabel} received ${parsedQty} units of ${partNo} from ${srcLabel}.`,
        dedupeKey: `outward:${transferResult.transferId}:${destInfo.destinationTeam}`,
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
      type,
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

    // Strict backend team isolation on transaction history
    if (isWip) {
      query.$or = [{ sourceTeam: role }, { destinationTeam: role }];
    } else if (role === 'FLA') {
      if (sourceTeam && sourceTeam !== 'ALL') {
        query.sourceTeam = sourceTeam;
      } else {
        query.$or = [
          { sourceTeam: 'FLA' },
          { destinationTeam: 'FLA' },
          { sourceTeam: '' },
          { sourceTeam: { $exists: false } },
        ];
      }
    } else if (sourceTeam && sourceTeam !== 'ALL') {
      query.sourceTeam = sourceTeam;
    }

    if (destinationTeam && destinationTeam !== 'ALL') {
      query.destinationTeam = destinationTeam;
    }

    if (mine === 'true') {
      if (isWip) {
        query.sourceTeam = role;
        delete query.$or;
      } else if (req.user?._id) {
        query.processedBy = req.user._id;
      }
    }

    if (type && type !== 'ALL') {
      query.type = type;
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
        { rack: searchRegex },
        { bin: searchRegex },
        { recipient: searchRegex },
        { referenceNumber: searchRegex },
      ];
      if (query.$or) {
        query.$and = [{ $or: query.$or }, { $or: searchOr }];
        delete query.$or;
      } else {
        query.$or = searchOr;
      }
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

    const [transactions, totalItems] = await Promise.all([
      StockTransaction.find(query)
        .sort(sortOptions)
        .skip(skip)
        .limit(limitNum)
        .populate('processedBy', 'name email'),
      StockTransaction.countDocuments(query),
    ]);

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
