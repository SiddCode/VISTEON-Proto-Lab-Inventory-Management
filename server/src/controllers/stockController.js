const inventoryRepository = require('../repositories/inventoryRepository');
const teamInventoryRepository = require('../repositories/teamInventoryRepository');
const stockTransactionRepository = require('../repositories/stockTransactionRepository');
const { isUniqueConstraintError } = require('../config/db');
const {
  TRANSACTION_TYPES,
  INVENTORY_TEAMS,
  FG_STORE_KEY,
  FG_STORE_LABEL,
  WIP_ROLES,
  ROLE_TO_TEAM,
} = require('../config/constants');
const { generateTxnId } = require('./inventoryController');
const { executeAtomicTeamTransfer } = require('../utils/atomicTransfer');
const {
  resolveOutwardDestination,
  resolveWipDestination,
} = require('../utils/programHelper');
const { getAuthoritativeServerNow } = require('../utils/dateTime');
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
      const existingTxn = await stockTransactionRepository.findByIdempotencyKey(cleanIdempotencyKey);
      if (existingTxn) {
        const existingItem = await inventoryRepository.findById(existingTxn.inventoryRecord);
        return res.status(200).json({
          success: true,
          alreadyProcessed: true,
          message: `Inward receipt already recorded (${existingTxn.transactionId}).`,
          item: existingItem,
          transaction: existingTxn,
        });
      }
    }

    const existingRecord = await inventoryRepository.findById(inventoryRecordId, { activeOnly: true });
    if (!existingRecord) {
      return res.status(404).json({
        success: false,
        message: 'Inventory record not found or inactive',
      });
    }

    // Always use authoritative server timestamp (never trust client-submitted inwardDate)
    const effectiveDate = getAuthoritativeServerNow();

    // Build non-destructive updates (preserve existing rack/bin defaults unless explicitly changed)
    const setFields = {};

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
      const trkTaken = await inventoryRepository.findByTrackingId(cleanTrk, existingRecord._id);
      if (trkTaken) {
        return res.status(409).json({
          success: false,
          message: `Tracking ID '${cleanTrk}' is already registered in the system.`,
        });
      }
      setFields.trackingId = cleanTrk;
    }

    const result = await stockTransactionRepository.receiveAdditionalStockTransactional({
      inventoryRecordId: existingRecord._id,
      parsedQty,
      setFields,
      effectiveDate,
      supplierName,
      supplierLocation,
      supplierDetails,
      poNumber,
      referenceNumber,
      remarks,
      txnId: generateTxnId(TRANSACTION_TYPES.INWARD),
      cleanIdempotencyKey,
      user: req.user,
    });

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
    if (isUniqueConstraintError(err) && req.body?.idempotencyKey) {
      const existingTxn = await stockTransactionRepository.findByIdempotencyKey(String(req.body.idempotencyKey).trim());
      if (existingTxn) {
        const existingItem = await inventoryRepository.findById(existingTxn.inventoryRecord);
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

    const { items, totalItems } = await teamInventoryRepository.findOutwardEligible({
      effectiveTeam,
      q,
      program,
      page: pageNum,
      limit: limitNum,
    });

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
    const existingRecord = await inventoryRepository.findByIdentifier({
      inventoryRecordId,
      trackingId,
      barcode,
    });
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

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));

    const { transactions, totalItems } = await stockTransactionRepository.findTransactions({
      role,
      userId: req.user?._id,
      type,
      program,
      sourceTeam,
      destinationTeam,
      q,
      startDate,
      endDate,
      mine,
      sortBy,
      sortOrder,
      page: pageNum,
      limit: limitNum,
    });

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
    const transaction = await stockTransactionRepository.findById(req.params.id, { withInventory: true });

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
