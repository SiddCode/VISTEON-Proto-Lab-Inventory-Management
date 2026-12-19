  const {
    REQUEST_STATUSES,
    TRANSACTION_TYPES,
    INVENTORY_TEAMS,
    BALANCE_OWNING_TEAMS,
    FG_STORE_KEY,
    FG_STORE_LABEL,
    INVENTORY_TEAM_LABELS,
    ROLE_TO_TEAM,
    PREDEFINED_RACKS,
    ALLOWED_RACKS_UPPER,
    WIP_ROLES,
  } = require('../config/constants');
const { newObjectId, ensureDemoInitialized } = require('./demoStore');

const istDateFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

const istTimeFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

const formatIstParts = (dateVal) => {
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) {
    return { issuedAtUtc: null, issueDateIst: '—', issueTimeIst: '—', issueDateTimeIst: '—' };
  }
  const issueDateIst = istDateFormatter.format(d);
  const issueTimeIst = `${istTimeFormatter.format(d).toUpperCase()} IST`;
  return {
    issuedAtUtc: d.toISOString(),
    issueDateIst,
    issueTimeIst,
    issueDateTimeIst: `${issueDateIst}, ${issueTimeIst}`,
  };
};

const computeAvailabilityStatus = (availableQty, minThreshold) => {
  const qty = Number(availableQty) || 0;
  const threshold = Number(minThreshold) || 0;
  if (qty <= 0) return 'Out of Stock';
  if (qty <= threshold) return 'Low Stock';
  return 'Available';
};

const normalizeRackInput = (rawRack) => {
  if (!rawRack) return '';
  const cleaned = String(rawRack).trim().toUpperCase().replace(/\s+/g, ' ');
  if (ALLOWED_RACKS_UPPER.includes(cleaned)) return cleaned;
  // Also accept A, B, C, D or RACK-A etc. -> map cleanly or return raw for validation rejection
  return cleaned;
};

const generateDemoBarcode = (store) => {
  const existing = new Set((store.inventoryRecords || []).map((r) => r.barcode));
  for (let i = 0; i < 30; i++) {
    const candidate = `VIS-BC-${Date.now().toString().slice(-6)}-${Math.floor(1000 + Math.random() * 9000)}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `VIS-BC-${Date.now().toString().slice(-6)}-${Math.floor(100000 + Math.random() * 900000)}`;
};

const generateDemoTxnId = (prefix) =>
  `${prefix}-${Date.now().toString().slice(-6)}-${Math.floor(1000 + Math.random() * 9000)}`;

const generateDemoRequestId = () => {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `REQ-VTS-${yy}${mm}${dd}-${Date.now().toString().slice(-4)}-${Math.floor(100 + Math.random() * 900)}`;
};

const generateDemoTransferId = () =>
  `TRF-VTS-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

const paginateArray = (items, page = 1, limit = 15) => {
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 15));
  const totalItems = items.length;
  const totalPages = Math.ceil(totalItems / limitNum) || 1;
  const start = (pageNum - 1) * limitNum;
  return {
    slice: items.slice(start, start + limitNum),
    pagination: {
      totalItems,
      totalPages,
      currentPage: pageNum,
      limit: limitNum,
    },
  };
};

const populateUserStub = (store, userId) => {
  if (!userId) return null;
  const u = store.users.find((usr) => String(usr._id) === String(userId));
  if (!u) return null;
  return { _id: u._id, name: u.name, email: u.email, role: u.role, team: u.team };
};

const getDemoTeamTotals = (store) => {
  const totals = {
    FLA: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.FLA },
    WIP_PROTO: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.WIP_PROTO },
    WIP_VIPRA: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.WIP_VIPRA },
    WIP_WARRANTY: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.WIP_WARRANTY },
    FG_STORE: { totalUnits: 0, skuCount: 0, recordCount: 0, label: INVENTORY_TEAM_LABELS.FG_STORE || FG_STORE_LABEL },
  };

  for (const b of store.teamInventories) {
    if (!b.active) continue;
    if (!totals[b.owningTeam]) continue;
    totals[b.owningTeam].totalUnits += b.availableQuantity || 0;
    totals[b.owningTeam].recordCount += 1;
    if ((b.availableQuantity || 0) > 0) {
      totals[b.owningTeam].skuCount += 1;
    }
  }

  const consolidatedTotalUnits =
    totals.FLA.totalUnits +
    totals.WIP_PROTO.totalUnits +
    totals.WIP_VIPRA.totalUnits +
    totals.WIP_WARRANTY.totalUnits;

  return { totals, consolidatedTotalUnits };
};

const serializeDemoIssueRecord = (store, txn) => {
  const bal =
    store.teamInventories.find(
      (b) =>
        (txn.destinationBalance && String(b._id) === String(txn.destinationBalance)) ||
        (String(b.inventoryRecord) === String(txn.inventoryRecord) && b.owningTeam === txn.destinationTeam)
    ) || null;

  const rack = bal?.rack || txn.destinationRack || 'Location Pending';
  const pin = bal?.pin || bal?.bin || txn.destinationPin || 'Location Pending';
  const locationStatus =
    bal?.locationStatus ||
    txn.destinationLocationStatus ||
    (rack && rack !== 'Location Pending' ? 'ASSIGNED' : 'LOCATION_PENDING');

  const prevStock =
    txn.previousTeamStock !== null && txn.previousTeamStock !== undefined
      ? txn.previousTeamStock
      : 0;
  const qtyIssued = txn.quantity;
  const totalAfter =
    txn.totalStockAfterIssue !== null && txn.totalStockAfterIssue !== undefined
      ? txn.totalStockAfterIssue
      : prevStock + qtyIssued;

  const { issuedAtUtc, issueDateIst, issueTimeIst, issueDateTimeIst } = formatIstParts(
    txn.transactionDate || txn.createdAt
  );

  const issuer = populateUserStub(store, txn.processedBy);

  return {
    _id: txn._id,
    issueId: txn.transferId || txn.transactionId,
    transactionId: txn.transactionId,
    linkedOutwardTransactionId: txn.linkedTransactionId || '',
    requestId: txn.requestId || '',
    componentRequestId: txn.componentRequest || null,
    inventoryRecordId: txn.inventoryRecord,
    partNumber: txn.partNumber,
    mpn: txn.mpn,
    trackingId: txn.trackingId,
    barcode: txn.barcode || '',
    program: txn.program,
    poNumber: txn.poNumber || '',
    previouslyExistingStock: prevStock,
    quantityIssued: qtyIssued,
    totalStockAfterIssue: totalAfter,
    currentTeamStock: bal ? bal.availableQuantity : null,
    from: INVENTORY_TEAM_LABELS[txn.sourceTeam] || txn.sourceTeam || INVENTORY_TEAM_LABELS.FLA,
    sourceTeam: txn.sourceTeam || 'FLA',
    issuedTo: txn.destinationTeam,
    issuedToLabel:
      txn.destinationTeam === 'FLA'
        ? INVENTORY_TEAM_LABELS.FLA
        : txn.destinationTeam
          ? txn.destinationTeam.replace('_', ' ')
          : 'WIP TEAM',
    issuedBy: txn.processedBy || null,
    issuedByName: txn.processedByName || issuer?.name || 'FLA Operator',
    issuedAtUtc,
    issueDateIst,
    issueTimeIst,
    issueDateTimeIst,
    purposeRemarks: txn.purpose || txn.remarks || '',
    issueRemarks: txn.remarks || '',
    requestPurpose: txn.purpose || '',
    rack,
    pin,
    locationStatus,
    balanceId: bal?._id || txn.destinationBalance || null,
  };
};

const recomputeDemoParentFromItems = (requestDoc) => {
  const items = requestDoc.items || [];
  if (items.length === 0) return requestDoc;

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

    switch (item.status) {
      case REQUEST_STATUSES.PENDING:
        hasPending = true;
        break;
      case REQUEST_STATUSES.ACCEPTED:
        hasAccepted = true;
        break;
      case REQUEST_STATUSES.PARTIALLY_ISSUED:
        hasPartial = true;
        break;
      case REQUEST_STATUSES.ISSUED:
        hasIssued = true;
        break;
      case REQUEST_STATUSES.REJECTED:
        hasRejected = true;
        break;
      case REQUEST_STATUSES.CANCELLED:
        hasCancelled = true;
        break;
      default:
        break;
    }
  }

  requestDoc.requestedQuantity = reqSum;
  requestDoc.acceptedQuantity = accSum;
  requestDoc.issuedQuantity = issSum;
  requestDoc.itemCount = items.length;

  if (hasAccepted || hasPartial || hasPending) {
    requestDoc.status = (hasAccepted || hasPartial)
      ? REQUEST_STATUSES.ACCEPTED
      : REQUEST_STATUSES.PENDING;
  } else if (hasIssued) {
    requestDoc.status = REQUEST_STATUSES.ISSUED;
  } else if (hasRejected && !hasCancelled) {
    requestDoc.status = REQUEST_STATUSES.REJECTED;
  } else if (hasCancelled) {
    requestDoc.status = REQUEST_STATUSES.CANCELLED;
  }

  return requestDoc;
};

/**
 * Atomically (in-memory) transfers stock from FLA Central Inventory -> WIP Team Inventory
 * preserving part identity/barcode and starting destination team locations as Location Pending.
 */
const executeDemoTeamTransfer = ({
  inventoryRecordId,
  sourceTeam = 'FLA',
  destinationTeam,
  quantity,
  processedByUser,
  requestId = '',
  componentRequestId = null,
  remarks = '',
  purpose = '',
  poNumber = '',
  supplierName = '',
  supplierLocation = '',
  idempotencyKey = '',
  transferDate = null,
}) => {
  const store = ensureDemoInitialized();
  const srcKey = sourceTeam || 'FLA';
  const dstKey = destinationTeam;

  if (!INVENTORY_TEAMS.includes(srcKey) || !BALANCE_OWNING_TEAMS.includes(dstKey) || srcKey === dstKey) {
    const err = new Error('Source and destination teams must be valid and distinct.');
    err.statusCode = 400;
    throw err;
  }

  const cleanIdempotency = idempotencyKey ? String(idempotencyKey).trim() : '';
  if (cleanIdempotency) {
    const existingOutward = store.transactions.find((t) => t.idempotencyKey === cleanIdempotency);
    if (existingOutward) {
      const existingInv = store.inventoryRecords.find((r) => String(r._id) === String(existingOutward.inventoryRecord));
      const existingDst = store.teamInventories.find(
        (b) => String(b.inventoryRecord) === String(existingOutward.inventoryRecord) && b.owningTeam === dstKey
      );
      return {
        alreadyProcessed: true,
        transferId: existingOutward.transferId,
        inventoryRecord: existingInv,
        destinationBalance: existingDst,
        outwardTransaction: existingOutward,
        transferInTransaction: null,
        previousTeamStock: existingOutward.previousTeamStock || 0,
        totalStockAfterIssue: existingOutward.totalStockAfterIssue || 0,
      };
    }
  }

  const parsedQty = Number(quantity);
  if (!Number.isFinite(parsedQty) || parsedQty <= 0 || !Number.isInteger(parsedQty)) {
    const err = new Error('Transfer quantity must be a positive whole number.');
    err.statusCode = 400;
    throw err;
  }

  const invRecord = store.inventoryRecords.find(
    (r) => String(r._id) === String(inventoryRecordId) && r.active
  );
  if (!invRecord) {
    const err = new Error('Inventory record not found or inactive.');
    err.statusCode = 404;
    throw err;
  }

  const srcLabel = ROLE_TO_TEAM[srcKey] || srcKey;
  const now =
    transferDate instanceof Date && !Number.isNaN(transferDate.getTime())
      ? transferDate
      : new Date();
  const transferId = generateDemoTransferId();
  const outwardTxnId = generateDemoTxnId('TXN-OUT');
  const receiptTxnId = generateDemoTxnId('TXN-TRF');

  let sourceBalance = store.teamInventories.find(
    (b) => String(b.inventoryRecord) === String(invRecord._id) && b.owningTeam === srcKey && b.active
  );

  if (srcKey === 'FLA') {
    if (invRecord.availableQuantity < parsedQty) {
      const err = new Error(
        `Insufficient stock in ${srcLabel} for ${invRecord.partNumber}. Available: ${invRecord.availableQuantity}, Requested: ${parsedQty}.`
      );
      err.statusCode = 400;
      err.availableQuantity = invRecord.availableQuantity;
      throw err;
    }
    invRecord.availableQuantity -= parsedQty;
    invRecord.updatedAt = now;
    invRecord.updatedBy = processedByUser._id;

    if (!sourceBalance) {
      sourceBalance = {
        _id: newObjectId(),
        inventoryRecord: invRecord._id,
        owningTeam: 'FLA',
        availableQuantity: invRecord.availableQuantity,
        receivedQuantity: invRecord.availableQuantity,
        lastRequestId: requestId,
        lastTransferId: transferId,
        assignedLocation: invRecord.storageBox,
        rack: invRecord.rack,
        pin: invRecord.bin,
        bin: invRecord.bin,
        locationStatus: 'ASSIGNED',
        locationAssignedAt: now,
        locationAssignedBy: processedByUser._id,
        locationAssignedByName: processedByUser.name,
        locationHistory: [],
        receivedDate: invRecord.lastInwardDate || now,
        lastTransferredBy: processedByUser._id,
        active: true,
        createdAt: now,
        updatedAt: now,
      };
      store.teamInventories.push(sourceBalance);
    } else {
      sourceBalance.availableQuantity = invRecord.availableQuantity;
      sourceBalance.lastTransferId = transferId;
      sourceBalance.lastTransferredBy = processedByUser._id;
      sourceBalance.updatedAt = now;
    }
  } else {
    const currentSrcAvail = sourceBalance ? sourceBalance.availableQuantity || 0 : 0;
    if (!sourceBalance || currentSrcAvail < parsedQty) {
      const err = new Error(
        `Insufficient stock in ${srcLabel} for ${invRecord.partNumber}. Available: ${currentSrcAvail}, Requested: ${parsedQty}.`
      );
      err.statusCode = 400;
      err.availableQuantity = currentSrcAvail;
      throw err;
    }
    sourceBalance.availableQuantity = currentSrcAvail - parsedQty;
    sourceBalance.lastTransferId = transferId;
    sourceBalance.lastTransferredBy = processedByUser._id;
    sourceBalance.updatedAt = now;
  }

  let destBalance = store.teamInventories.find(
    (b) => String(b.inventoryRecord) === String(invRecord._id) && b.owningTeam === dstKey
  );

  const prevTeamStock = dstKey === 'FLA' ? (invRecord.availableQuantity || 0) : (destBalance ? destBalance.availableQuantity || 0 : 0);
  const totalAfterIssue = prevTeamStock + parsedQty;

  if (dstKey === 'FLA') {
    invRecord.availableQuantity = totalAfterIssue;
    invRecord.updatedAt = now;
    invRecord.updatedBy = processedByUser._id;
    if (!destBalance) {
      destBalance = {
        _id: newObjectId(),
        inventoryRecord: invRecord._id,
        owningTeam: 'FLA',
        availableQuantity: totalAfterIssue,
        receivedQuantity: totalAfterIssue,
        lastRequestId: requestId,
        lastTransferId: transferId,
        assignedLocation: invRecord.storageBox || 'Location Pending',
        rack: invRecord.rack || 'Location Pending',
        pin: invRecord.bin || 'Location Pending',
        bin: invRecord.bin || 'Location Pending',
        locationStatus: invRecord.rack ? 'ASSIGNED' : 'LOCATION_PENDING',
        locationAssignedAt: invRecord.rack ? now : null,
        locationAssignedBy: invRecord.rack ? processedByUser._id : null,
        locationAssignedByName: invRecord.rack ? processedByUser.name : '',
        locationHistory: [],
        receivedDate: now,
        lastTransferredBy: processedByUser._id,
        active: true,
        createdAt: now,
        updatedAt: now,
      };
      store.teamInventories.push(destBalance);
    } else {
      destBalance.availableQuantity = totalAfterIssue;
      destBalance.receivedQuantity = (destBalance.receivedQuantity || 0) + parsedQty;
      destBalance.lastTransferId = transferId;
      destBalance.lastTransferredBy = processedByUser._id;
      destBalance.receivedDate = now;
      destBalance.active = true;
      destBalance.updatedAt = now;
    }
  } else if (dstKey === FG_STORE_KEY) {
    if (!destBalance) {
      destBalance = {
        _id: newObjectId(),
        inventoryRecord: invRecord._id,
        owningTeam: FG_STORE_KEY,
        availableQuantity: parsedQty,
        receivedQuantity: parsedQty,
        lastRequestId: requestId,
        lastTransferId: transferId,
        assignedLocation: FG_STORE_LABEL,
        rack: FG_STORE_LABEL,
        pin: FG_STORE_LABEL,
        bin: FG_STORE_LABEL,
        locationStatus: 'ASSIGNED',
        locationAssignedAt: now,
        locationAssignedBy: processedByUser._id,
        locationAssignedByName: processedByUser.name,
        locationHistory: [],
        receivedDate: now,
        lastTransferredBy: processedByUser._id,
        active: true,
        createdAt: now,
        updatedAt: now,
      };
      store.teamInventories.push(destBalance);
    } else {
      destBalance.availableQuantity = totalAfterIssue;
      destBalance.receivedQuantity = (destBalance.receivedQuantity || 0) + parsedQty;
      destBalance.lastRequestId = requestId;
      destBalance.lastTransferId = transferId;
      destBalance.lastTransferredBy = processedByUser._id;
      destBalance.receivedDate = now;
      destBalance.active = true;
      destBalance.updatedAt = now;
    }
  } else if (!destBalance) {
    destBalance = {
      _id: newObjectId(),
      inventoryRecord: invRecord._id,
      owningTeam: dstKey,
      availableQuantity: parsedQty,
      receivedQuantity: parsedQty,
      lastRequestId: requestId,
      lastTransferId: transferId,
      assignedLocation: 'Location Pending',
      rack: 'Location Pending',
      pin: 'Location Pending',
      bin: 'Location Pending',
      locationStatus: 'LOCATION_PENDING',
      locationAssignedAt: null,
      locationAssignedBy: null,
      locationAssignedByName: '',
      locationHistory: [],
      receivedDate: now,
      lastTransferredBy: processedByUser._id,
      active: true,
      createdAt: now,
      updatedAt: now,
    };
    store.teamInventories.push(destBalance);
  } else {
    destBalance.availableQuantity = totalAfterIssue;
    destBalance.receivedQuantity = (destBalance.receivedQuantity || 0) + parsedQty;
    destBalance.lastRequestId = requestId;
    destBalance.lastTransferId = transferId;
    destBalance.lastTransferredBy = processedByUser._id;
    destBalance.receivedDate = now;
    destBalance.active = true;
    destBalance.updatedAt = now;
  }

  const destTeamDisplay =
    dstKey === FG_STORE_KEY
      ? FG_STORE_LABEL
      : dstKey === 'FLA'
      ? 'FLA Central'
      : dstKey.replace('_', ' ');
  const recipientDisplay = dstKey === FG_STORE_KEY ? FG_STORE_LABEL : `${destTeamDisplay} Inventory`;
  const cleanPo = poNumber ? String(poNumber).trim().toUpperCase() : (invRecord.poNumber || '');
  const cleanSupplierName = supplierName ? String(supplierName).trim() : '';
  const cleanSupplierLocation = supplierLocation ? String(supplierLocation).trim() : '';

  const outwardTransaction = {
    _id: newObjectId(),
    transactionId: outwardTxnId,
    transferId,
    linkedTransactionId: receiptTxnId,
    requestId,
    componentRequest: componentRequestId,
    type: TRANSACTION_TYPES.OUTWARD,
    inventoryRecord: invRecord._id,
    partNumber: invRecord.partNumber,
    mpn: invRecord.mpn,
    trackingId: invRecord.trackingId,
    barcode: invRecord.barcode,
    program: invRecord.program,
    poNumber: cleanPo,
    supplierName: cleanSupplierName,
    supplierLocation: cleanSupplierLocation,
    rack: sourceBalance?.rack || invRecord.rack,
    bin: sourceBalance?.pin || sourceBalance?.bin || invRecord.bin,
    storageBox: sourceBalance?.assignedLocation || invRecord.storageBox,
    quantity: parsedQty,
    transactionDate: now,
    recipient: recipientDisplay,
    referenceNumber: cleanPo || requestId || transferId,
    purpose: purpose || remarks || '',
    remarks: remarks || `Issued to ${destTeamDisplay}`,
    processedBy: processedByUser._id,
    processedByName: processedByUser.name,
    sourceTeam: srcKey,
    destinationTeam: dstKey,
    previousTeamStock: prevTeamStock,
    totalStockAfterIssue: totalAfterIssue,
    destinationBalance: destBalance._id,
    destinationRack: destBalance.rack,
    destinationPin: destBalance.pin,
    destinationLocationStatus: destBalance.locationStatus,
    ...(cleanIdempotency ? { idempotencyKey: cleanIdempotency } : {}),
    createdAt: now,
    updatedAt: now,
  };

  const transferInTransaction = {
    _id: newObjectId(),
    transactionId: receiptTxnId,
    transferId,
    linkedTransactionId: outwardTxnId,
    requestId,
    componentRequest: componentRequestId,
    type: TRANSACTION_TYPES.TRANSFER_IN,
    inventoryRecord: invRecord._id,
    partNumber: invRecord.partNumber,
    mpn: invRecord.mpn,
    trackingId: invRecord.trackingId,
    barcode: invRecord.barcode,
    program: invRecord.program,
    poNumber: cleanPo,
    supplierName: cleanSupplierName,
    supplierLocation: cleanSupplierLocation,
    rack: destBalance.rack,
    bin: destBalance.pin,
    storageBox: destBalance.assignedLocation,
    quantity: parsedQty,
    transactionDate: now,
    recipient: recipientDisplay,
    referenceNumber: cleanPo || requestId || transferId,
    purpose: purpose || remarks || '',
    remarks: remarks || `Received from ${srcLabel}`,
    processedBy: processedByUser._id,
    processedByName: processedByUser.name,
    sourceTeam: srcKey,
    destinationTeam: dstKey,
    previousTeamStock: prevTeamStock,
    totalStockAfterIssue: totalAfterIssue,
    destinationBalance: destBalance._id,
    destinationRack: destBalance.rack,
    destinationPin: destBalance.pin,
    destinationLocationStatus: destBalance.locationStatus,
    createdAt: now,
    updatedAt: now,
  };

  store.transactions.push(outwardTransaction, transferInTransaction);

  return {
    transferId,
    inventoryRecord: invRecord,
    sourceBalance,
    destinationBalance: destBalance,
    outwardTransaction,
    transferInTransaction,
    previousTeamStock: prevTeamStock,
    totalStockAfterIssue: totalAfterIssue,
  };
};

const createDemoTeamNotification = ({
  inventoryRecord,
  actorUser,
  sourceTeam = 'FLA',
  recipientTeam,
  recipientTeamLabel,
  destinationTeam,
  destinationTeamLabel,
  quantity,
  poNumber = '',
  supplierName = '',
  supplierLocation = '',
  storageBox = '',
  remarks = '',
  transferId = '',
  requestId = '',
  cancellationReason = '',
  transactionId = '',
  transactionDate = null,
  type = 'FLA_ITEM_ASSIGNED',
  title = '',
  dedupeKey,
  customMessage,
}) => {
  const targetRecipient = recipientTeam || destinationTeam;
  if (!targetRecipient || !BALANCE_OWNING_TEAMS.includes(targetRecipient)) return null;
  const store = ensureDemoInitialized();

  if (dedupeKey) {
    const existing = store.notifications.find((n) => n.dedupeKey === dedupeKey);
    if (existing) return existing;
  }

  const targetRecipientLabel = recipientTeamLabel || ROLE_TO_TEAM[targetRecipient] || targetRecipient;
  const displayDestTeam = destinationTeam || targetRecipient;
  const displayDestLabel = destinationTeamLabel || ROLE_TO_TEAM[displayDestTeam] || displayDestTeam;
  const srcKey = sourceTeam || actorUser?.role || 'FLA';
  const srcLabel = ROLE_TO_TEAM[srcKey] || srcKey;
  const recipientUser = store.users.find((u) => u.role === targetRecipient && u.active) || null;
  const itemName = (inventoryRecord?.remarks && inventoryRecord.remarks.trim()) || inventoryRecord?.partNumber || '';
  const qtyNum = quantity !== undefined ? Number(quantity) : (inventoryRecord?.availableQuantity || 0);
  const cleanPo = String(poNumber || inventoryRecord?.poNumber || '').trim().toUpperCase();
  const now = new Date();

  const notif = {
    _id: newObjectId(),
    recipientTeam: targetRecipient,
    recipientTeamLabel: targetRecipientLabel,
    recipientUser: recipientUser?._id || null,
    type,
    title: title || `New Item for ${displayDestLabel}`,
    message: customMessage || `${srcLabel} added a new item for ${displayDestLabel}.`,
    inventoryRecord: inventoryRecord?._id || null,
    itemName,
    partNumber: inventoryRecord?.partNumber || '',
    mpn: inventoryRecord?.mpn || '',
    trackingId: inventoryRecord?.trackingId || '',
    barcode: inventoryRecord?.barcode || '',
    program: inventoryRecord?.program || '',
    poNumber: cleanPo,
    quantity: qtyNum,
    createdBy: actorUser?._id || null,
    createdByName: actorUser?.name || srcLabel,
    createdByTeam: srcKey,
    createdByTeamLabel: srcLabel,
    destinationTeam: displayDestTeam,
    destinationTeamLabel: displayDestLabel,
    supplierName: supplierName ? String(supplierName).trim() : '',
    supplierLocation: supplierLocation ? String(supplierLocation).trim() : '',
    storageBox: storageBox ? String(storageBox).trim() : '',
    remarks: remarks ? String(remarks).trim() : '',
    transferId: transferId || '',
    requestId: requestId || '',
    cancellationReason: cancellationReason || '',
    transactionId: transactionId || '',
    transactionDate: transactionDate || now,
    read: false,
    readAt: null,
    readBy: null,
    dedupeKey: dedupeKey || undefined,
    createdAt: now,
    updatedAt: now,
  };

  store.notifications.push(notif);
  return notif;
};

module.exports = {
  PREDEFINED_RACKS,
  INVENTORY_TEAMS,
  formatIstParts,
  computeAvailabilityStatus,
  normalizeRackInput,
  generateDemoBarcode,
  generateDemoTxnId,
  generateDemoRequestId,
  generateDemoTransferId,
  paginateArray,
  populateUserStub,
  getDemoTeamTotals,
  serializeDemoIssueRecord,
  recomputeDemoParentFromItems,
  executeDemoTeamTransfer,
  createDemoTeamNotification,
};
