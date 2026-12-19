const crypto = require('crypto');
const mongoose = require('mongoose');
const { logError } = require('../config/logger');
const InventoryRecord = require('../models/InventoryRecord');
const TeamInventory = require('../models/TeamInventory');
const StockTransaction = require('../models/StockTransaction');
const {
  TRANSACTION_TYPES,
  INVENTORY_TEAM_LABELS,
  TEAM_DISPLAY_TO_KEY,
  FG_STORE_KEY,
} = require('../config/constants');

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

/**
 * Checks whether the current MongoDB topology supports multi-document ACID transactions.
 * Replica sets (e.g. MongoDB Atlas) and Sharded clusters support sessions/transactions.
 * Standalone single-node local mongod falls back to atomic conditional updates + compensating rollback.
 */
const supportsMongoTransactions = () => {
  try {
    const topoType = mongoose.connection.client?.topology?.description?.type;
    return topoType === 'ReplicaSetWithPrimary' || topoType === 'Sharded';
  } catch {
    return false;
  }
};

/**
 * Transfers stock atomically between two team inventories (FLA <-> WIP_PROTO / WIP_VIPRA / WIP_WARRANTY).
 * - Preserves original InventoryRecord identity, barcode, and trackingId.
 * - Uses MongoDB ClientSession transactions where supported, or deterministic compensating rollback on standalone MongoDB.
 * - Creates linked source & destination StockTransaction records sharing transferId and requestId.
 */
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
    const existingTxn = await StockTransaction.findOne({ idempotencyKey: cleanIdempotencyKey }).lean();
    if (existingTxn) {
      const [masterRecord, existingSrcBal, existingDstBal] = await Promise.all([
        InventoryRecord.findById(existingTxn.inventoryRecord),
        TeamInventory.findOne({ inventoryRecord: existingTxn.inventoryRecord, owningTeam: srcKey }),
        TeamInventory.findOne({ inventoryRecord: existingTxn.inventoryRecord, owningTeam: dstKey }),
      ]);
      return {
        alreadyProcessed: true,
        transferId: existingTxn.transferId,
        masterRecord,
        sourceBalance: existingSrcBal,
        destinationBalance: existingDstBal,
        sourceTransaction: existingTxn,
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

  const runCoreTransfer = async (session = null) => {
    const undoActions = [];
    const sessionOpts = session ? { session } : {};

    try {
      const masterRecord = await InventoryRecord.findOne(
        { _id: inventoryRecordId, active: true },
        null,
        sessionOpts
      );
      if (!masterRecord) {
        const err = new Error('Linked component master record not found or inactive.');
        err.statusCode = 404;
        throw err;
      }

      // Ensure FLA balance document exists for legacy records before deducting/adding
      await TeamInventory.updateOne(
        { inventoryRecord: masterRecord._id, owningTeam: 'FLA' },
        {
          $setOnInsert: {
            inventoryRecord: masterRecord._id,
            owningTeam: 'FLA',
            availableQuantity: masterRecord.availableQuantity,
            assignedLocation: masterRecord.storageBox || `${masterRecord.rack} / ${masterRecord.bin}`,
            rack: masterRecord.rack,
            bin: masterRecord.bin,
            receivedDate: masterRecord.lastInwardDate || masterRecord.createdAt || now,
            active: true,
          },
        },
        { upsert: true, ...sessionOpts }
      );

      // STEP 1: Atomic deduction from Source TeamInventory (requires availableQuantity >= transferQty)
      const updatedSourceBalance = await TeamInventory.findOneAndUpdate(
        {
          inventoryRecord: masterRecord._id,
          owningTeam: srcKey,
          availableQuantity: { $gte: transferQty },
        },
        {
          $inc: { availableQuantity: -transferQty },
          $set: { lastTransferredBy: user?._id || null },
        },
        { new: true, ...sessionOpts }
      );

      if (!updatedSourceBalance) {
        const currentSrc = await TeamInventory.findOne(
          { inventoryRecord: masterRecord._id, owningTeam: srcKey },
          null,
          sessionOpts
        );
        const currentAvail = currentSrc ? currentSrc.availableQuantity : 0;
        const err = new Error(
          `Insufficient stock in ${INVENTORY_TEAM_LABELS[srcKey] || srcKey}! Requested: ${transferQty}, Available: ${currentAvail}.`
        );
        err.statusCode = currentSrc && currentAvail < transferQty ? 400 : 409;
        err.availableQuantity = currentAvail;
        throw err;
      }

      if (!session) {
        undoActions.push(async () => {
          await TeamInventory.updateOne(
            { _id: updatedSourceBalance._id },
            { $inc: { availableQuantity: transferQty } }
          );
        });
      }

      // Sync InventoryRecord.availableQuantity when source is FLA
      let syncedMasterRecord = masterRecord;
      if (srcKey === 'FLA') {
        syncedMasterRecord = await InventoryRecord.findOneAndUpdate(
          { _id: masterRecord._id, availableQuantity: { $gte: transferQty } },
          {
            $inc: { availableQuantity: -transferQty },
            $set: { updatedBy: user?._id || null },
          },
          { new: true, ...sessionOpts }
        );
        if (!syncedMasterRecord) {
          const err = new Error('Concurrent FLA central inventory conflict detected.');
          err.statusCode = 409;
          throw err;
        }
        if (!session) {
          undoActions.push(async () => {
            await InventoryRecord.updateOne(
              { _id: masterRecord._id },
              { $inc: { availableQuantity: transferQty } }
            );
          });
        }
      }

      // Optional failure hook for rollback verification testing
      if (typeof simulateFailureHook === 'function') {
        await simulateFailureHook('AFTER_SOURCE_DEDUCT');
      }

      // STEP 2: Atomic addition into Destination TeamInventory (preserve master barcode & trackingId)
      // IMPORTANT: NEVER copy FLA Rack/Pin into WIP destination teams.
      // New WIP balances always start as 'Location Pending' until the receiving team assigns its own Rack & Pin.
      const defaultDestLocation =
        assignedLocation ||
        (dstKey === 'FLA'
          ? masterRecord.storageBox || `${masterRecord.rack} / ${masterRecord.bin}`
          : dstKey === FG_STORE_KEY
            ? 'FG Store'
            : 'Location Pending');

      const existingDest = await TeamInventory.findOne(
        { inventoryRecord: masterRecord._id, owningTeam: dstKey },
        null,
        sessionOpts
      );

      const previousTeamStock = existingDest ? existingDest.availableQuantity || 0 : 0;
      const totalStockAfterIssue = previousTeamStock + transferQty;

      let updatedDestBalance;
      if (existingDest) {
        const destHasAssignedLoc =
          dstKey === 'FLA' || dstKey === FG_STORE_KEY || existingDest.locationStatus === 'ASSIGNED';

        updatedDestBalance = await TeamInventory.findOneAndUpdate(
          { _id: existingDest._id },
          {
            $inc: {
              availableQuantity: transferQty,
              ...(isReturnToFla ? {} : { receivedQuantity: transferQty }),
            },
            $set: {
              lastTransferredBy: user?._id || null,
              lastRequestId: requestDoc ? requestDoc.requestId : existingDest.lastRequestId || '',
              lastTransferId: transferId,
              active: true,
              ...(dstKey === 'FLA'
                ? {
                    rack: masterRecord.rack,
                    pin: masterRecord.bin,
                    bin: masterRecord.bin,
                    assignedLocation: masterRecord.storageBox || `${masterRecord.rack} / ${masterRecord.bin}`,
                    locationStatus: 'ASSIGNED',
                  }
                : dstKey === FG_STORE_KEY
                  ? {
                      rack: 'FG Store',
                      pin: 'FG Store',
                      bin: 'FG Store',
                      assignedLocation: 'FG Store',
                      locationStatus: 'ASSIGNED',
                      receivedDate: now,
                    }
                : destHasAssignedLoc
                  ? { receivedDate: existingDest.receivedDate || now }
                  : {
                      rack: 'Location Pending',
                      pin: 'Location Pending',
                      bin: 'Location Pending',
                      assignedLocation: 'Location Pending',
                      locationStatus: 'LOCATION_PENDING',
                      receivedDate: existingDest.receivedDate || now,
                    }),
            },
          },
          { new: true, ...sessionOpts }
        );
        if (!session) {
          undoActions.push(async () => {
            await TeamInventory.updateOne(
              { _id: existingDest._id },
              {
                $inc: {
                  availableQuantity: -transferQty,
                  ...(isReturnToFla ? {} : { receivedQuantity: -transferQty }),
                },
              }
            );
          });
        }
      } else {
        const initialRack =
          dstKey === 'FLA' ? masterRecord.rack : dstKey === FG_STORE_KEY ? 'FG Store' : 'Location Pending';
        const initialPin =
          dstKey === 'FLA' ? masterRecord.bin : dstKey === FG_STORE_KEY ? 'FG Store' : 'Location Pending';
        const initialLocStatus = dstKey === 'FLA' || dstKey === FG_STORE_KEY ? 'ASSIGNED' : 'LOCATION_PENDING';

        const createdArr = await TeamInventory.create(
          [
            {
              inventoryRecord: masterRecord._id,
              owningTeam: dstKey,
              availableQuantity: transferQty,
              receivedQuantity: transferQty,
              lastRequestId: requestDoc ? requestDoc.requestId : '',
              lastTransferId: transferId,
              assignedLocation: defaultDestLocation,
              rack: initialRack,
              pin: initialPin,
              bin: initialPin,
              locationStatus: initialLocStatus,
              locationAssignedAt: dstKey === 'FLA' || dstKey === FG_STORE_KEY ? now : null,
              locationAssignedBy: dstKey === 'FLA' || dstKey === FG_STORE_KEY ? user?._id || null : null,
              locationAssignedByName:
                dstKey === 'FLA' ? user?.name || 'FLA' : dstKey === FG_STORE_KEY ? user?.name || 'FG Store' : '',
              locationHistory:
                dstKey === 'FLA' || dstKey === FG_STORE_KEY
                  ? []
                  : [
                      {
                        action: 'RECEIVED_PENDING',
                        fromRack: '',
                        fromPin: '',
                        toRack: 'Location Pending',
                        toPin: 'Location Pending',
                        remarks: `Received ${transferQty} units from ${INVENTORY_TEAM_LABELS[srcKey] || srcKey} (${transferId}); awaiting ${dstKey === 'WIP_PROTO' ? 'Rack & Bin' : 'Rack & Pin'} assignment.`,
                        changedBy: user?._id || null,
                        changedByName: user?.name || 'System Transfer',
                        changedAt: now,
                      },
                    ],
              receivedDate: now,
              lastTransferredBy: user?._id || null,
              active: true,
            },
          ],
          sessionOpts
        );
        updatedDestBalance = createdArr[0];
        if (!session) {
          undoActions.push(async () => {
            await TeamInventory.deleteOne({ _id: updatedDestBalance._id });
          });
        }
      }

      // Sync InventoryRecord.availableQuantity when destination is FLA (return workflow)
      if (dstKey === 'FLA') {
        syncedMasterRecord = await InventoryRecord.findOneAndUpdate(
          { _id: masterRecord._id },
          {
            $inc: { availableQuantity: transferQty },
            $set: { updatedBy: user?._id || null },
          },
          { new: true, ...sessionOpts }
        );
        if (!session) {
          undoActions.push(async () => {
            await InventoryRecord.updateOne(
              { _id: masterRecord._id },
              { $inc: { availableQuantity: -transferQty } }
            );
          });
        }
      }

      if (typeof simulateFailureHook === 'function') {
        await simulateFailureHook('AFTER_DEST_ADD');
      }

      // STEP 3: Create linked source & destination StockTransaction records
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
      const cleanPo = poNumber ? String(poNumber).trim().toUpperCase() : (masterRecord.poNumber || '');
      const cleanSupplierName = supplierName ? String(supplierName).trim() : '';
      const cleanSupplierLocation = supplierLocation ? String(supplierLocation).trim() : '';
      const cleanRecipient = recipient ? String(recipient).trim() : dstTeamLabel;
      const requestPurpose = requestDoc?.purpose ? String(requestDoc.purpose).trim() : '';

      const baseSnapshot = {
        inventoryRecord: masterRecord._id,
        partNumber: masterRecord.partNumber,
        mpn: masterRecord.mpn,
        trackingId: masterRecord.trackingId,
        barcode: masterRecord.barcode || '',
        program: masterRecord.program,
        poNumber: cleanPo,
        supplierName: cleanSupplierName,
        supplierLocation: cleanSupplierLocation,
        rack: srcKey === 'FLA' ? masterRecord.rack : (updatedSourceBalance.rack || 'Location Pending'),
        bin: srcKey === 'FLA' ? masterRecord.bin : (updatedSourceBalance.pin || 'Location Pending'),
        storageBox:
          srcKey === 'FLA'
            ? masterRecord.storageBox
            : (updatedSourceBalance.assignedLocation || 'Location Pending'),
        quantity: transferQty,
        previousTeamStock,
        totalStockAfterIssue,
        purpose: requestPurpose || cleanRemarks,
        destinationBalance: updatedDestBalance._id,
        destinationRack:
          dstKey === 'FLA'
            ? masterRecord.rack
            : updatedDestBalance.rack || 'Location Pending',
        destinationPin:
          dstKey === 'FLA'
            ? masterRecord.bin
            : updatedDestBalance.pin || 'Location Pending',
        destinationLocationStatus:
          updatedDestBalance.locationStatus ||
          (dstKey === 'FLA' ? 'ASSIGNED' : 'LOCATION_PENDING'),
        transactionDate: now,
        processedBy: user?._id || null,
        processedByName: user?.name || 'System Operator',
        requestId: requestIdVal,
        componentRequest: requestDoc ? requestDoc._id : null,
        requestingTeam: reqTeamLabel,
        transferId,
        sourceTeam: srcKey,
        destinationTeam: dstKey,
      };

      const [sourceTxn] = await StockTransaction.create(
        [
          {
            ...baseSnapshot,
            transactionId: srcTxnId,
            type: srcTxnType,
            linkedTransactionId: dstTxnId,
            recipient: cleanRecipient,
            referenceNumber: cleanPo || requestIdVal || transferId,
            ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {}),
            remarks:
              cleanRemarks ||
              (isReturnToFla
                ? `Returned ${transferQty} units from ${srcTeamLabel} to FLA Central Inventory (${transferId})`
                : `Issued ${transferQty} units from ${srcTeamLabel} to ${dstTeamLabel} (${requestIdVal || transferId})`),
          },
        ],
        sessionOpts
      );
      if (!session) {
        undoActions.push(async () => {
          await StockTransaction.deleteOne({ _id: sourceTxn._id });
        });
      }

      const [destTxn] = await StockTransaction.create(
        [
          {
            ...baseSnapshot,
            transactionId: dstTxnId,
            type: dstTxnType,
            linkedTransactionId: srcTxnId,
            recipient: cleanRecipient,
            referenceNumber: cleanPo || requestIdVal || transferId,
            remarks:
              cleanRemarks ||
              (isReturnToFla
                ? `Received returned ${transferQty} units from ${srcTeamLabel} (${transferId})`
                : `Team receipt of ${transferQty} units from ${srcTeamLabel} (${requestIdVal || transferId})`),
          },
        ],
        sessionOpts
      );
      if (!session) {
        undoActions.push(async () => {
          await StockTransaction.deleteOne({ _id: destTxn._id });
        });
      }

      return {
        transferId,
        masterRecord: syncedMasterRecord,
        sourceBalance: updatedSourceBalance,
        destinationBalance: updatedDestBalance,
        sourceTransaction: sourceTxn,
        destinationTransaction: destTxn,
      };
    } catch (err) {
      // Compensating rollback in reverse order if standalone MongoDB (no session)
      if (!session && undoActions.length > 0) {
        for (let i = undoActions.length - 1; i >= 0; i--) {
          try {
            await undoActions[i]();
          } catch (undoErr) {
            logError('TRANSFER', 'AtomicTransfer rollback error encountered', {
              transferId,
              errorName: undoErr?.name || 'Error',
              errorMessage: undoErr?.message || 'Rollback error',
            });
          }
        }
      }
      throw err;
    }
  };

  // Run inside real MongoDB transaction/session when supported (Replica Set / Atlas)
  if (supportsMongoTransactions()) {
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        result = await runCoreTransfer(session);
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  // Run with atomic conditional updates + compensating rollback on standalone MongoDB
  return await runCoreTransfer(null);
};

module.exports = {
  executeAtomicTeamTransfer,
  generateTransferId,
  supportsMongoTransactions,
};
