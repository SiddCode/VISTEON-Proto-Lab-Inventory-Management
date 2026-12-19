const ComponentRequest = require('../models/ComponentRequest');
const InventoryRecord = require('../models/InventoryRecord');
const {
  WIP_ROLES,
  WIP_TEAMS,
  ROLE_TO_TEAM,
  REQUEST_STATUSES,
} = require('../config/constants');
const { executeAtomicTeamTransfer } = require('../utils/atomicTransfer');
const { createTeamNotification } = require('./notificationController');
const { buildCancellationNotificationData } = require('../utils/requestCancelHelper');
const { logInfo } = require('../config/logger');

const generateRequestId = () => {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const ts = Date.now().toString().slice(-5);
  const rand = Math.floor(100 + Math.random() * 900);
  return `REQ-${yy}${mm}${dd}-${ts}-${rand}`;
};

/**
 * Ensures any legacy single-item request created before the parent+items schema
 * has its equivalent single line item in `requestDoc.items`.
 */
const ensureItemsInitialized = async (requestDoc, saveIfChanged = false) => {
  if (!requestDoc) return requestDoc;
  if ((!requestDoc.items || requestDoc.items.length === 0) && requestDoc.inventoryRecord) {
    requestDoc.items = [
      {
        inventoryRecord: requestDoc.inventoryRecord,
        partNumber: requestDoc.partNumber || 'UNKNOWN',
        mpn: requestDoc.mpn || 'N/A',
        trackingId: requestDoc.trackingId || 'N/A',
        barcode: requestDoc.barcode || '',
        program: requestDoc.program || 'N/A',
        rack: requestDoc.rack || '',
        bin: requestDoc.bin || '',
        storageBox: requestDoc.storageBox || '',
        requestedQuantity: requestDoc.requestedQuantity || 1,
        acceptedQuantity: requestDoc.acceptedQuantity || 0,
        issuedQuantity: requestDoc.issuedQuantity || 0,
        status: requestDoc.status || REQUEST_STATUSES.PENDING,
        rejectionReason: requestDoc.rejectionReason || '',
        flaRemarks: requestDoc.flaRemarks || '',
        reviewedBy: requestDoc.reviewedBy || null,
        reviewedByName: requestDoc.reviewedByName || '',
        reviewedAt: requestDoc.reviewedAt || null,
        issuedBy: requestDoc.issuedBy || null,
        issuedByName: requestDoc.issuedByName || '',
        issuedAt: requestDoc.issuedAt || null,
        issueHistory: requestDoc.issueHistory || [],
      },
    ];
    requestDoc.itemCount = 1;
    if (saveIfChanged && typeof requestDoc.save === 'function') {
      await requestDoc.save();
    }
  }
  return requestDoc;
};

/**
 * Recomputes parent ComponentRequest aggregate quantities and overall status
 * deterministically from all child items[].
 */
const recomputeParentFromItems = (requestDoc) => {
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

  requestDoc.itemCount = items.length;
  requestDoc.requestedQuantity = reqSum;
  requestDoc.acceptedQuantity = accSum;
  requestDoc.issuedQuantity = issSum;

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

const populateRequestQuery = (query) =>
  query
    .populate('inventoryRecord', 'partNumber mpn trackingId barcode program availableQuantity minStockThreshold rack bin storageBox trackingMode')
    .populate('items.inventoryRecord', 'partNumber mpn trackingId barcode program availableQuantity minStockThreshold rack bin storageBox trackingMode')
    .populate('requestedBy', 'name email team')
    .populate('reviewedBy', 'name email team')
    .populate('issuedBy', 'name email team');

/**
 * Hydrates populated `inventoryRecord` and `items[].inventoryRecord` on request documents
 * with the live combined FLA Central stock across all active lots sharing each Part Number.
 */
const attachCombinedPartStock = async (requestDocs) => {
  const list = Array.isArray(requestDocs) ? requestDocs : [requestDocs];
  if (list.length === 0) return list;

  const partSet = new Set();
  for (const r of list) {
    if (!r) continue;
    if (r.inventoryRecord?.partNumber) partSet.add(String(r.inventoryRecord.partNumber).trim().toUpperCase());
    if (r.partNumber && !r.isBulk) partSet.add(String(r.partNumber).trim().toUpperCase());
    for (const it of r.items || []) {
      const pn = it.inventoryRecord?.partNumber || it.partNumber;
      if (pn) partSet.add(String(pn).trim().toUpperCase());
    }
  }

  const partSumMap = new Map();
  const partCountMap = new Map();
  if (partSet.size > 0) {
    const agg = await InventoryRecord.aggregate([
      { $match: { active: true, partNumber: { $in: Array.from(partSet) } } },
      {
        $group: {
          _id: '$partNumber',
          totalAvailable: { $sum: '$availableQuantity' },
          lotCount: { $sum: 1 },
        },
      },
    ]);
    for (const row of agg) {
      const k = String(row._id || '').trim().toUpperCase();
      partSumMap.set(k, row.totalAvailable || 0);
      partCountMap.set(k, row.lotCount || 1);
    }
  }

  const hydratedList = list.map((doc) => {
    if (!doc) return doc;
    const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
    if (obj.inventoryRecord && typeof obj.inventoryRecord === 'object') {
      const k = String(obj.inventoryRecord.partNumber || obj.partNumber || '').trim().toUpperCase();
      if (partSumMap.has(k)) {
        obj.inventoryRecord.availableQuantity = partSumMap.get(k);
        obj.inventoryRecord.recordCount = partCountMap.get(k) || 1;
        if ((partCountMap.get(k) || 1) > 1) {
          obj.inventoryRecord.storageBox = `Multiple FLA Lots (${partCountMap.get(k)})`;
        }
      }
    }
    if (Array.isArray(obj.items)) {
      obj.items = obj.items.map((it) => {
        if (it.inventoryRecord && typeof it.inventoryRecord === 'object') {
          const k = String(it.inventoryRecord.partNumber || it.partNumber || '').trim().toUpperCase();
          if (partSumMap.has(k)) {
            it.inventoryRecord.availableQuantity = partSumMap.get(k);
            it.inventoryRecord.recordCount = partCountMap.get(k) || 1;
            if ((partCountMap.get(k) || 1) > 1) {
              it.inventoryRecord.storageBox = `Multiple FLA Lots (${partCountMap.get(k)})`;
            }
          }
        }
        return it;
      });
    }
    return obj;
  });

  return Array.isArray(requestDocs) ? hydratedList : hydratedList[0];
};

/**
 * Shared validation + creation for single or multi-item (bulk) requests.
 * Requesting team is ALWAYS derived from authenticated user token, never body.
 */
const submitValidatedRequest = async ({
  req,
  rawItems,
  requiredDate,
  purpose,
  isBulkFlag,
  requestSource = 'MANUAL',
  uploadedFilename = '',
}) => {
  const authenticatedTeam = req.user.team || ROLE_TO_TEAM[req.user.role];
  if (!WIP_ROLES.includes(req.user.role) || !WIP_TEAMS.includes(authenticatedTeam)) {
    const err = new Error('Only WIP teams (WIP PROTO, WIP VIPRA, WIP WARRANTY) can submit component requests.');
    err.statusCode = 403;
    throw err;
  }

  // Never allow frontend to spoof another requesting team
  if (req.body.requestingTeam && req.body.requestingTeam.trim().toUpperCase() !== authenticatedTeam) {
    const err = new Error(`Team identity mismatch. You can only submit requests on behalf of ${authenticatedTeam}.`);
    err.statusCode = 403;
    throw err;
  }

  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    const err = new Error('At least one component item with a positive quantity is required.');
    err.statusCode = 400;
    throw err;
  }

  if (!requiredDate) {
    const err = new Error('Required Date is mandatory.');
    err.statusCode = 400;
    throw err;
  }

  const parsedDate = new Date(requiredDate);
  if (isNaN(parsedDate.getTime())) {
    const err = new Error('Please provide a valid Required Date.');
    err.statusCode = 400;
    throw err;
  }

  // Validate item structure & reject duplicate component IDs in the same request
  const seenIds = new Set();
  const normalizedInputs = [];
  for (let i = 0; i < rawItems.length; i++) {
    const entry = rawItems[i] || {};
    const recordId = entry.inventoryRecordId || entry.inventoryRecord;
    const qty = Number(entry.requestedQuantity);

    if (!recordId) {
      const err = new Error(`Item #${i + 1}: inventoryRecordId is required.`);
      err.statusCode = 400;
      throw err;
    }

    const idStr = String(recordId);
    if (seenIds.has(idStr)) {
      const err = new Error('Duplicate components in the same request are not allowed; combine quantities in your cart.');
      err.statusCode = 400;
      throw err;
    }
    seenIds.add(idStr);

    if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty)) {
      const err = new Error(`Item #${i + 1}: Requested Quantity must be a positive whole number greater than zero.`);
      err.statusCode = 400;
      throw err;
    }

    normalizedInputs.push({
      inventoryRecordId: idStr,
      requestedQuantity: qty,
      purpose: entry.purpose ? String(entry.purpose).trim() : '',
    });
  }

  // Query real-time MongoDB inventory records (never trust frontend stock numbers)
  const dbRecords = await InventoryRecord.find({
    _id: { $in: normalizedInputs.map((x) => x.inventoryRecordId) },
    active: true,
  });
  const dbMap = new Map(dbRecords.map((rec) => [String(rec._id), rec]));

  // Aggregate combined FLA Central availability across all active lots sharing each Part Number
  const inputPartNumbers = Array.from(
    new Set(dbRecords.map((r) => String(r.partNumber || '').trim().toUpperCase()).filter(Boolean))
  );
  const allLotsForParts =
    inputPartNumbers.length > 0
      ? await InventoryRecord.find({ partNumber: { $in: inputPartNumbers }, active: true }).lean()
      : [];
  const partAvailabilityMap = new Map();
  for (const lot of allLotsForParts) {
    const normPart = String(lot.partNumber || '').trim().toUpperCase();
    const prev = partAvailabilityMap.get(normPart) || { totalAvailable: 0, minThreshold: 0 };
    prev.totalAvailable += Number(lot.availableQuantity) || 0;
    const lotThresh = Number.isFinite(Number(lot.minStockThreshold)) ? Number(lot.minStockThreshold) : 10;
    if (lotThresh > prev.minThreshold) prev.minThreshold = lotThresh;
    partAvailabilityMap.set(normPart, prev);
  }

  const itemErrors = [];
  const builtItems = [];
  let totalRequested = 0;

  for (const input of normalizedInputs) {
    const inv = dbMap.get(input.inventoryRecordId);
    if (!inv) {
      itemErrors.push({
        inventoryRecordId: input.inventoryRecordId,
        message: 'Selected component was not found in active FLA inventory.',
      });
      continue;
    }

    const normPart = String(inv.partNumber || '').trim().toUpperCase();
    const partSummary = partAvailabilityMap.get(normPart) || {
      totalAvailable: inv.availableQuantity || 0,
      minThreshold: inv.minStockThreshold ?? 10,
    };
    const combinedAvailable = partSummary.totalAvailable;
    const minThresh = partSummary.minThreshold;

    if (combinedAvailable <= 0) {
      itemErrors.push({
        inventoryRecordId: input.inventoryRecordId,
        partNumber: inv.partNumber,
        availableQuantity: 0,
        message: `${inv.partNumber} is currently Out of Stock.`,
      });
      continue;
    }

    if (input.requestedQuantity > combinedAvailable) {
      itemErrors.push({
        inventoryRecordId: input.inventoryRecordId,
        partNumber: inv.partNumber,
        availableQuantity: combinedAvailable,
        requestedQuantity: input.requestedQuantity,
        message: `${inv.partNumber}: requested ${input.requestedQuantity} exceeds available FLA stock (${combinedAvailable}).`,
      });
      continue;
    }

    const remainingAfter = combinedAvailable - input.requestedQuantity;
    const hasThreshWarn = remainingAfter <= minThresh;
    const warnMsg = hasThreshWarn
      ? `Warning: This request will reduce stock below the minimum stock threshold of ${minThresh} units. Remaining stock will be ${remainingAfter} units.`
      : '';

    totalRequested += input.requestedQuantity;
    builtItems.push({
      inventoryRecord: inv._id,
      partNumber: inv.partNumber,
      mpn: inv.mpn,
      trackingId: inv.trackingId,
      barcode: inv.barcode || '',
      program: inv.program,
      rack: inv.rack || '',
      bin: inv.bin || '',
      storageBox: inv.storageBox || `${inv.rack || ''} / ${inv.bin || ''}`,
      requestedQuantity: input.requestedQuantity,
      acceptedQuantity: 0,
      issuedQuantity: 0,
      flaAvailableAtRequest: combinedAvailable,
      minThresholdAtRequest: minThresh,
      remainingAfterRequest: remainingAfter,
      thresholdWarning: hasThreshWarn,
      thresholdWarningMessage: warnMsg,
      purpose: input.purpose || '',
      status: REQUEST_STATUSES.PENDING,
    });
  }

  if (itemErrors.length > 0) {
    const err = new Error(itemErrors[0].message);
    err.statusCode = itemErrors.length === 1 && !dbMap.has(normalizedInputs[0].inventoryRecordId) ? 404 : 400;
    err.availableQuantity = itemErrors[0].availableQuantity;
    err.itemErrors = itemErrors;
    throw err;
  }

  // Guard against accidental duplicate submissions within 5 seconds
  const fiveSecondsAgo = new Date(Date.now() - 5000);
  const signature = builtItems
    .map((b) => `${String(b.inventoryRecord)}:${b.requestedQuantity}`)
    .sort()
    .join('|');

  const recentPending = await ComponentRequest.find({
    requestingTeam: authenticatedTeam,
    status: REQUEST_STATUSES.PENDING,
    requestedAt: { $gte: fiveSecondsAgo },
  }).lean();

  for (const cand of recentPending) {
    const candSig =
      cand.items && cand.items.length > 0
        ? cand.items.map((b) => `${String(b.inventoryRecord)}:${b.requestedQuantity}`).sort().join('|')
        : `${String(cand.inventoryRecord)}:${cand.requestedQuantity}`;
    if (candSig === signature) {
      const err = new Error(`Duplicate submission prevented. Request ${cand.requestId} was already submitted moments ago.`);
      err.statusCode = 409;
      err.request = cand;
      throw err;
    }
  }

  const uniquePrograms = Array.from(new Set(builtItems.map((b) => b.program)));
  const isSingle = builtItems.length === 1 && !isBulkFlag;

  const newRequest = await ComponentRequest.create({
    requestId: generateRequestId(),
    isBulk: isBulkFlag || builtItems.length > 1,
    requestSource,
    uploadedFilename: uploadedFilename ? String(uploadedFilename).trim() : '',
    itemCount: builtItems.length,
    items: builtItems,
    inventoryRecord: builtItems.length === 1 ? builtItems[0].inventoryRecord : null,
    partNumber:
      builtItems.length === 1
        ? builtItems[0].partNumber
        : `${builtItems.slice(0, 2).map((b) => b.partNumber).join(', ')}${builtItems.length > 2 ? ` +${builtItems.length - 2} more` : ''}`,
    mpn: builtItems.length === 1 ? builtItems[0].mpn : `BULK (${builtItems.length} ITEMS)`,
    trackingId: builtItems.length === 1 ? builtItems[0].trackingId : `MULTI-${builtItems.length}`,
    barcode: builtItems.length === 1 ? builtItems[0].barcode : '',
    program: uniquePrograms.join(', '),
    rack: builtItems.length === 1 ? builtItems[0].rack : '',
    bin: builtItems.length === 1 ? builtItems[0].bin : '',
    storageBox: builtItems.length === 1 ? builtItems[0].storageBox : 'MULTIPLE',
    requestingTeam: authenticatedTeam,
    requestedQuantity: totalRequested,
    acceptedQuantity: 0,
    issuedQuantity: 0,
    requiredDate: parsedDate,
    purpose: purpose ? String(purpose).trim() : '',
    status: REQUEST_STATUSES.PENDING,
    requestedBy: req.user._id,
    requestedByName: req.user.name,
    requestedAt: new Date(),
  });

  const populated = await populateRequestQuery(ComponentRequest.findById(newRequest._id));
  const hydrated = populated ? await attachCombinedPartStock(populated) : newRequest;
  return { newRequest: hydrated, isSingle };
};

// @desc    Submit a single or multi-item component request (WIP teams only)
// @route   POST /api/requests
// @access  Private (WIP_PROTO, WIP_VIPRA, WIP_WARRANTY)
const createRequest = async (req, res, next) => {
  try {
    const { inventoryRecordId, requestedQuantity, items, requiredDate, purpose } = req.body || {};

    let rawItems = [];
    let isBulkFlag = false;

    if (Array.isArray(items)) {
      rawItems = items;
      isBulkFlag = true;
    } else if (inventoryRecordId !== undefined || requestedQuantity !== undefined) {
      if (!inventoryRecordId || requestedQuantity === undefined) {
        return res.status(400).json({
          success: false,
          message: 'Component selection, Requested Quantity, and Required Date are mandatory.',
        });
      }
      rawItems = [{ inventoryRecordId, requestedQuantity }];
    }

    const { newRequest } = await submitValidatedRequest({
      req,
      rawItems,
      requiredDate,
      purpose,
      isBulkFlag,
    });

    logInfo('REQUEST', 'Component request submitted', {
      operation: 'CREATE_REQUEST',
      requestId: newRequest.requestId,
      componentId: newRequest.inventoryRecord ? String(newRequest.inventoryRecord._id || newRequest.inventoryRecord) : null,
      partNumber: newRequest.partNumber,
      quantityChange: newRequest.requestedQuantity,
      sourceTeam: 'FLA',
      destinationTeam: newRequest.requestingTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.status(201).json({
      success: true,
      message: `Request ${newRequest.requestId} submitted to FLA successfully.`,
      request: newRequest,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
        availableQuantity: err.availableQuantity,
        itemErrors: err.itemErrors,
        request: err.request,
      });
    }
    next(err);
  }
};

// @desc    Submit a bulk component request with multiple cart items (WIP teams only)
// @route   POST /api/requests/bulk
// @access  Private (WIP_PROTO, WIP_VIPRA, WIP_WARRANTY)
const createBulkRequest = async (req, res, next) => {
  try {
    const { items, requiredDate, purpose } = req.body || {};

    const { newRequest } = await submitValidatedRequest({
      req,
      rawItems: items,
      requiredDate,
      purpose,
      isBulkFlag: true,
    });

    logInfo('REQUEST', 'Bulk component request submitted', {
      operation: 'CREATE_BULK_REQUEST',
      requestId: newRequest.requestId,
      partNumber: newRequest.partNumber,
      itemCount: newRequest.itemCount,
      quantityChange: newRequest.requestedQuantity,
      sourceTeam: 'FLA',
      destinationTeam: newRequest.requestingTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.status(201).json({
      success: true,
      message: `Bulk request ${newRequest.requestId} (${newRequest.itemCount} components, ${newRequest.requestedQuantity} total units) submitted to FLA successfully.`,
      request: newRequest,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
        availableQuantity: err.availableQuantity,
        itemErrors: err.itemErrors,
        request: err.request,
      });
    }
    next(err);
  }
};

// @desc    List component requests (FLA/ADMIN see all; WIP sees only their own team's requests)
// @route   GET /api/requests
// @access  Private (All 5 accounts)
const getRequests = async (req, res, next) => {
  try {
    const {
      status = 'ALL',
      team = 'ALL',
      q = '',
      page = 1,
      limit = 10,
    } = req.query;

    const query = {};
    const isWip = WIP_ROLES.includes(req.user.role);
    const userTeam = req.user.team || ROLE_TO_TEAM[req.user.role];

    if (isWip) {
      // Security enforcement: WIP teams can ONLY view their own team's requests
      query.requestingTeam = userTeam;
    } else if (team && team !== 'ALL') {
      query.requestingTeam = team;
    }

    if (status && status !== 'ALL') {
      query.status = status;
    }

    if (q && q.trim()) {
      const searchRegex = new RegExp(q.trim(), 'i');
      query.$or = [
        { requestId: searchRegex },
        { partNumber: searchRegex },
        { mpn: searchRegex },
        { trackingId: searchRegex },
        { program: searchRegex },
        { purpose: searchRegex },
        { uploadedFilename: searchRegex },
        { 'items.partNumber': searchRegex },
        { 'items.mpn': searchRegex },
        { 'items.trackingId': searchRegex },
        { 'items.barcode': searchRegex },
        { 'items.program': searchRegex },
      ];
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    const baseScopeQuery = isWip ? { requestingTeam: userTeam } : {};

    const [requestsRaw, totalItems, statusCountsAgg] = await Promise.all([
      populateRequestQuery(
        ComponentRequest.find(query)
          .sort({ requestedAt: -1 })
          .skip(skip)
          .limit(limitNum)
      ),
      ComponentRequest.countDocuments(query),
      ComponentRequest.aggregate([
        { $match: baseScopeQuery },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
    ]);

    const requestsRawItems = [];
    for (const r of requestsRaw) {
      await ensureItemsInitialized(r, false);
      requestsRawItems.push(r);
    }
    const requests = await attachCombinedPartStock(requestsRawItems);

    const statusCounts = {
      ALL: 0,
      PENDING: 0,
      ACCEPTED: 0,
      REJECTED: 0,
      ISSUED: 0,
      CANCELLED: 0,
    };
    statusCountsAgg.forEach((entry) => {
      if (entry._id === REQUEST_STATUSES.PARTIALLY_ISSUED) {
        statusCounts.ACCEPTED += entry.count;
      } else if (statusCounts[entry._id] !== undefined) {
        statusCounts[entry._id] = entry.count;
      }
      statusCounts.ALL += entry.count;
    });

    res.json({
      success: true,
      requests,
      statusCounts,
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

// @desc    View single request details (enforces team ownership for WIP)
// @route   GET /api/requests/:id
// @access  Private
const getRequestById = async (req, res, next) => {
  try {
    const requestDoc = await populateRequestQuery(ComponentRequest.findById(req.params.id));

    if (!requestDoc) {
      return res.status(404).json({
        success: false,
        message: 'Component request not found.',
      });
    }

    const userTeam = req.user.team || ROLE_TO_TEAM[req.user.role];
    if (WIP_ROLES.includes(req.user.role) && requestDoc.requestingTeam !== userTeam) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You are not authorized to view another team\'s requests.',
      });
    }

    await ensureItemsInitialized(requestDoc, false);
    const hydrated = await attachCombinedPartStock(requestDoc);

    res.json({
      success: true,
      request: hydrated,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Accept all pending items OR apply granular item-level decisions (FLA / ADMIN only) — NEVER deducts stock!
// @route   PATCH /api/requests/:id/accept
// @access  Private (ADMIN, FLA)
const acceptRequest = async (req, res, next) => {
  try {
    const requestDoc = await ComponentRequest.findById(req.params.id);
    if (!requestDoc) {
      return res.status(404).json({
        success: false,
        message: 'Component request not found.',
      });
    }

    await ensureItemsInitialized(requestDoc, false);

    const { acceptedQuantity, flaRemarks, items: itemDecisions } = req.body || {};
    const now = new Date();

    // Case 1: Granular per-item approval / rejection payload
    if (Array.isArray(itemDecisions) && itemDecisions.length > 0) {
      for (const decision of itemDecisions) {
        const targetItem = requestDoc.items.id(decision.itemId);
        if (!targetItem) {
          return res.status(404).json({
            success: false,
            message: `Request item ${decision.itemId} not found in request ${requestDoc.requestId}.`,
          });
        }

        const act = String(decision.action || 'ACCEPT').toUpperCase();
        if (act === 'REJECT') {
          if (targetItem.issuedQuantity > 0) {
            return res.status(400).json({
              success: false,
              message: `Cannot reject ${targetItem.partNumber}; ${targetItem.issuedQuantity} units have already been issued.`,
            });
          }
          if (!decision.rejectionReason || !String(decision.rejectionReason).trim()) {
            return res.status(400).json({
              success: false,
              message: `Mandatory rejection reason required when rejecting ${targetItem.partNumber}.`,
            });
          }
          targetItem.status = REQUEST_STATUSES.REJECTED;
          targetItem.acceptedQuantity = 0;
          targetItem.rejectionReason = String(decision.rejectionReason).trim();
        } else {
          if (targetItem.status !== REQUEST_STATUSES.PENDING) {
            return res.status(400).json({
              success: false,
              message: `${targetItem.partNumber} is in status ${targetItem.status} and cannot be newly accepted.`,
            });
          }
          const qtyToAccept =
            decision.acceptedQuantity !== undefined && decision.acceptedQuantity !== ''
              ? Number(decision.acceptedQuantity)
              : targetItem.requestedQuantity;

          if (
            !Number.isFinite(qtyToAccept) ||
            qtyToAccept <= 0 ||
            !Number.isInteger(qtyToAccept) ||
            qtyToAccept > targetItem.requestedQuantity
          ) {
            return res.status(400).json({
              success: false,
              message: `Approved quantity for ${targetItem.partNumber} must be between 1 and ${targetItem.requestedQuantity}.`,
            });
          }

          targetItem.status = REQUEST_STATUSES.ACCEPTED;
          targetItem.acceptedQuantity = qtyToAccept;
        }

        if (decision.flaRemarks) targetItem.flaRemarks = String(decision.flaRemarks).trim();
        targetItem.reviewedBy = req.user._id;
        targetItem.reviewedByName = req.user.name;
        targetItem.reviewedAt = now;
      }
    } else {
      // Case 2: Whole-request / accept all pending items
      const pendingItems = requestDoc.items.filter((it) => it.status === REQUEST_STATUSES.PENDING);
      if (pendingItems.length === 0) {
        return res.status(400).json({
          success: false,
          message: `Only requests with PENDING items can be accepted. Current status is ${requestDoc.status}.`,
        });
      }

      if (!requestDoc.isBulk && requestDoc.items.length === 1) {
        const single = pendingItems[0];
        const qtyToAccept =
          acceptedQuantity !== undefined && acceptedQuantity !== ''
            ? Number(acceptedQuantity)
            : single.requestedQuantity;

        if (
          !Number.isFinite(qtyToAccept) ||
          qtyToAccept <= 0 ||
          !Number.isInteger(qtyToAccept) ||
          qtyToAccept > single.requestedQuantity
        ) {
          return res.status(400).json({
            success: false,
            message: `Accepted quantity must be between 1 and requested quantity (${single.requestedQuantity}).`,
          });
        }

        single.status = REQUEST_STATUSES.ACCEPTED;
        single.acceptedQuantity = qtyToAccept;
        single.reviewedBy = req.user._id;
        single.reviewedByName = req.user.name;
        single.reviewedAt = now;
        if (flaRemarks) single.flaRemarks = String(flaRemarks).trim();
      } else {
        for (const item of pendingItems) {
          item.status = REQUEST_STATUSES.ACCEPTED;
          item.acceptedQuantity = item.requestedQuantity;
          item.reviewedBy = req.user._id;
          item.reviewedByName = req.user.name;
          item.reviewedAt = now;
          if (flaRemarks) item.flaRemarks = String(flaRemarks).trim();
        }
      }
    }

    if (flaRemarks) requestDoc.flaRemarks = String(flaRemarks).trim();
    requestDoc.reviewedBy = req.user._id;
    requestDoc.reviewedByName = req.user.name;
    requestDoc.reviewedAt = now;
    recomputeParentFromItems(requestDoc);
    await requestDoc.save();

    const populated = await populateRequestQuery(ComponentRequest.findById(requestDoc._id));
    const hydrated = populated ? await attachCombinedPartStock(populated) : requestDoc;

    logInfo('REQUEST', 'Component request accepted', {
      operation: 'ACCEPT_REQUEST',
      requestId: requestDoc.requestId,
      partNumber: requestDoc.partNumber,
      quantityChange: requestDoc.acceptedQuantity,
      sourceTeam: 'FLA',
      destinationTeam: requestDoc.requestingTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `Request ${requestDoc.requestId} reviewed (${requestDoc.acceptedQuantity} total units approved). Ready for physical issue.`,
      request: hydrated,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Approve or Reject an individual item inside a component request (FLA / ADMIN only) — NEVER deducts stock!
// @route   PATCH /api/requests/:id/items/:itemId/decision
// @access  Private (ADMIN, FLA)
const decideRequestItem = async (req, res, next) => {
  try {
    const requestDoc = await ComponentRequest.findById(req.params.id);
    if (!requestDoc) {
      return res.status(404).json({
        success: false,
        message: 'Component request not found.',
      });
    }

    await ensureItemsInitialized(requestDoc, false);

    const targetItem = requestDoc.items.id(req.params.itemId);
    if (!targetItem) {
      return res.status(404).json({
        success: false,
        message: 'Component line item not found in this request.',
      });
    }

    const { action = 'ACCEPT', acceptedQuantity, rejectionReason, flaRemarks } = req.body || {};
    const act = String(action).toUpperCase();
    const now = new Date();

    if (act === 'REJECT') {
      if (targetItem.issuedQuantity > 0) {
        return res.status(400).json({
          success: false,
          message: `Cannot reject ${targetItem.partNumber}; ${targetItem.issuedQuantity} units already issued.`,
        });
      }
      if (!rejectionReason || !String(rejectionReason).trim()) {
        return res.status(400).json({
          success: false,
          message: 'A mandatory rejection reason must be provided.',
        });
      }
      targetItem.status = REQUEST_STATUSES.REJECTED;
      targetItem.acceptedQuantity = 0;
      targetItem.rejectionReason = String(rejectionReason).trim();
    } else if (act === 'ACCEPT') {
      if (targetItem.status !== REQUEST_STATUSES.PENDING) {
        return res.status(400).json({
          success: false,
          message: `Only PENDING items can be accepted. Item status is ${targetItem.status}.`,
        });
      }
      const qtyToAccept =
        acceptedQuantity !== undefined && acceptedQuantity !== ''
          ? Number(acceptedQuantity)
          : targetItem.requestedQuantity;

      if (
        !Number.isFinite(qtyToAccept) ||
        qtyToAccept <= 0 ||
        !Number.isInteger(qtyToAccept) ||
        qtyToAccept > targetItem.requestedQuantity
      ) {
        return res.status(400).json({
          success: false,
          message: `Approved quantity must be between 1 and ${targetItem.requestedQuantity}.`,
        });
      }
      targetItem.status = REQUEST_STATUSES.ACCEPTED;
      targetItem.acceptedQuantity = qtyToAccept;
    } else {
      return res.status(400).json({
        success: false,
        message: "Invalid action. Allowed actions are 'ACCEPT' or 'REJECT'.",
      });
    }

    if (flaRemarks) targetItem.flaRemarks = String(flaRemarks).trim();
    targetItem.reviewedBy = req.user._id;
    targetItem.reviewedByName = req.user.name;
    targetItem.reviewedAt = now;

    requestDoc.reviewedBy = req.user._id;
    requestDoc.reviewedByName = req.user.name;
    requestDoc.reviewedAt = now;
    recomputeParentFromItems(requestDoc);
    await requestDoc.save();

    const populated = await populateRequestQuery(ComponentRequest.findById(requestDoc._id));
    const hydrated = populated ? await attachCombinedPartStock(populated) : requestDoc;

    logInfo('REQUEST', 'Component request line-item decision recorded', {
      operation: act === 'ACCEPT' ? 'ACCEPT_REQUEST_ITEM' : 'REJECT_REQUEST_ITEM',
      requestId: requestDoc.requestId,
      partNumber: targetItem.partNumber,
      quantityChange: act === 'ACCEPT' ? targetItem.acceptedQuantity : 0,
      sourceTeam: 'FLA',
      destinationTeam: requestDoc.requestingTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `${targetItem.partNumber} ${act === 'ACCEPT' ? `approved (${targetItem.acceptedQuantity} units)` : 'rejected'} in ${requestDoc.requestId}.`,
      request: hydrated,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Reject remaining unissued items in a request with mandatory reason (FLA / ADMIN only)
// @route   PATCH /api/requests/:id/reject
// @access  Private (ADMIN, FLA)
const rejectRequest = async (req, res, next) => {
  try {
    const { rejectionReason, flaRemarks } = req.body || {};

    if (!rejectionReason || !String(rejectionReason).trim()) {
      return res.status(400).json({
        success: false,
        message: 'A mandatory rejection reason must be provided.',
      });
    }

    const requestDoc = await ComponentRequest.findById(req.params.id);
    if (!requestDoc) {
      return res.status(404).json({
        success: false,
        message: 'Component request not found.',
      });
    }

    await ensureItemsInitialized(requestDoc, false);

    const rejectableItems = requestDoc.items.filter(
      (it) =>
        it.status === REQUEST_STATUSES.PENDING ||
        (it.status === REQUEST_STATUSES.ACCEPTED && (it.issuedQuantity || 0) === 0)
    );

    if (rejectableItems.length === 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot reject request in status ${requestDoc.status}.`,
      });
    }

    const now = new Date();
    const cleanReason = String(rejectionReason).trim();

    for (const item of rejectableItems) {
      item.status = REQUEST_STATUSES.REJECTED;
      item.acceptedQuantity = 0;
      item.rejectionReason = cleanReason;
      if (flaRemarks) item.flaRemarks = String(flaRemarks).trim();
      item.reviewedBy = req.user._id;
      item.reviewedByName = req.user.name;
      item.reviewedAt = now;
    }

    requestDoc.rejectionReason = cleanReason;
    if (flaRemarks) requestDoc.flaRemarks = String(flaRemarks).trim();
    requestDoc.reviewedBy = req.user._id;
    requestDoc.reviewedByName = req.user.name;
    requestDoc.reviewedAt = now;

    recomputeParentFromItems(requestDoc);
    await requestDoc.save();

    const populated = await populateRequestQuery(ComponentRequest.findById(requestDoc._id));

    logInfo('REQUEST', 'Component request rejected', {
      operation: 'REJECT_REQUEST',
      requestId: requestDoc.requestId,
      partNumber: requestDoc.partNumber,
      sourceTeam: 'FLA',
      destinationTeam: requestDoc.requestingTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `Request ${requestDoc.requestId} rejected.`,
      request: populated || requestDoc,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Issue approved components (single item, selected items, or all remaining) into destination WIP team inventory (FLA / ADMIN only)
// @route   POST /api/requests/:id/issue
// @access  Private (ADMIN, FLA)
const issueRequestComponents = async (req, res, next) => {
  try {
    const { issueQuantity, remarks, items: requestedIssueItems, issueAllRemaining } = req.body || {};

    let requestDoc = await ComponentRequest.findById(req.params.id);
    if (!requestDoc) {
      return res.status(404).json({
        success: false,
        message: 'Component request not found.',
      });
    }

    // Ensure legacy single requests have items[0] saved in MongoDB so CAS update operates uniformly
    await ensureItemsInitialized(requestDoc, true);

    // Destination MUST ALWAYS come strictly from authenticated request record (WIP PROTO / WIP VIPRA / WIP WARRANTY)
    const destinationTeam = requestDoc.requestingTeam;
    if (!WIP_TEAMS.includes(destinationTeam)) {
      return res.status(400).json({
        success: false,
        message: `Invalid destination requesting team '${destinationTeam}'.`,
      });
    }

    const actionableItems = requestDoc.items.filter(
      (it) =>
        (it.status === REQUEST_STATUSES.ACCEPTED || it.status === REQUEST_STATUSES.PARTIALLY_ISSUED) &&
        (it.acceptedQuantity || 0) - (it.issuedQuantity || 0) > 0
    );

    if (actionableItems.length === 0) {
      return res.status(400).json({
        success: false,
        message:
          requestDoc.status === REQUEST_STATUSES.ISSUED
            ? `Request ${requestDoc.requestId} has already been fully issued.`
            : `No ACCEPTED items awaiting issue in ${requestDoc.requestId} (current status: ${requestDoc.status}).`,
      });
    }

    // Build normalized list of { itemId, issueQuantity, remarks } to process
    let targetEntries = [];
    if (Array.isArray(requestedIssueItems) && requestedIssueItems.length > 0) {
      const seenItemIds = new Set();
      for (const entry of requestedIssueItems) {
        const idStr = String(entry.itemId || '');
        if (!idStr || seenItemIds.has(idStr)) {
          return res.status(400).json({
            success: false,
            message: 'Each selected item must appear once with a valid itemId.',
          });
        }
        seenItemIds.add(idStr);

        const targetItem = requestDoc.items.id(idStr);
        if (!targetItem) {
          return res.status(404).json({
            success: false,
            message: `Request item ${idStr} not found in ${requestDoc.requestId}.`,
          });
        }
        const remaining = (targetItem.acceptedQuantity || 0) - (targetItem.issuedQuantity || 0);
        if (
          (targetItem.status !== REQUEST_STATUSES.ACCEPTED &&
            targetItem.status !== REQUEST_STATUSES.PARTIALLY_ISSUED) ||
          remaining <= 0
        ) {
          return res.status(400).json({
            success: false,
            message: `${targetItem.partNumber} is not eligible for issue (status: ${targetItem.status}, remaining: ${remaining}).`,
          });
        }
        const qty =
          entry.issueQuantity !== undefined && entry.issueQuantity !== ''
            ? Number(entry.issueQuantity)
            : remaining;
        if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty)) {
          return res.status(400).json({
            success: false,
            message: `Issue quantity for ${targetItem.partNumber} must be a positive whole number.`,
          });
        }
        if (qty > remaining) {
          return res.status(400).json({
            success: false,
            message: `Issue quantity (${qty}) for ${targetItem.partNumber} exceeds remaining approved quantity (${remaining}).`,
          });
        }
        targetEntries.push({
          targetItem,
          parsedIssueQty: qty,
          itemRemarks: entry.remarks !== undefined ? String(entry.remarks).trim() : (remarks ? String(remarks).trim() : ''),
        });
      }
    } else if (issueAllRemaining) {
      targetEntries = actionableItems.map((targetItem) => ({
        targetItem,
        parsedIssueQty: (targetItem.acceptedQuantity || 0) - (targetItem.issuedQuantity || 0),
        itemRemarks: remarks ? String(remarks).trim() : '',
      }));
    } else if (!requestDoc.isBulk && actionableItems.length === 1) {
      const targetItem = actionableItems[0];
      const remainingToIssue = (targetItem.acceptedQuantity || 0) - (targetItem.issuedQuantity || 0);
      const parsedIssueQty =
        issueQuantity !== undefined && issueQuantity !== '' ? Number(issueQuantity) : remainingToIssue;

      if (!Number.isFinite(parsedIssueQty) || parsedIssueQty <= 0 || !Number.isInteger(parsedIssueQty)) {
        return res.status(400).json({
          success: false,
          message: 'Issue quantity must be a positive whole number greater than zero.',
        });
      }

      if (parsedIssueQty > remainingToIssue) {
        return res.status(400).json({
          success: false,
          message: `Issue quantity (${parsedIssueQty}) cannot exceed remaining accepted quantity (${remainingToIssue}).`,
        });
      }

      targetEntries = [
        {
          targetItem,
          parsedIssueQty,
          itemRemarks: remarks ? String(remarks).trim() : '',
        },
      ];
    } else {
      // Bulk request with no explicit item list -> issue all remaining approved items
      targetEntries = actionableItems.map((targetItem) => ({
        targetItem,
        parsedIssueQty: (targetItem.acceptedQuantity || 0) - (targetItem.issuedQuantity || 0),
        itemRemarks: remarks ? String(remarks).trim() : '',
      }));
    }

    const issuedItems = [];
    const failedItems = [];
    const now = new Date();
    const globalNote = remarks ? String(remarks).trim() : '';

    for (const entry of targetEntries) {
      const { targetItem, parsedIssueQty, itemRemarks } = entry;
      const expectedIssuedQty = targetItem.issuedQuantity || 0;

      // Pre-check live FLA Central stock across the primary record and any sibling active lots of the same Part Number
      const partLots = await InventoryRecord.find({
        partNumber: String(targetItem.partNumber || '').trim().toUpperCase(),
        active: true,
      }).sort({ lastInwardDate: 1, createdAt: 1, _id: 1 });

      const orderedLots = [];
      const primaryLot = partLots.find((l) => String(l._id) === String(targetItem.inventoryRecord));
      if (primaryLot && (primaryLot.availableQuantity || 0) > 0) {
        orderedLots.push(primaryLot);
      }
      for (const lot of partLots) {
        if (String(lot._id) === String(targetItem.inventoryRecord)) continue;
        if ((lot.availableQuantity || 0) > 0) {
          orderedLots.push(lot);
        }
      }

      if (partLots.length === 0) {
        failedItems.push({
          itemId: String(targetItem._id),
          partNumber: targetItem.partNumber,
          statusCode: 404,
          message: `Linked inventory record for ${targetItem.partNumber} no longer exists or is inactive.`,
        });
        continue;
      }

      const combinedAvailable = orderedLots.reduce((s, l) => s + (l.availableQuantity || 0), 0);
      if (combinedAvailable < parsedIssueQty) {
        failedItems.push({
          itemId: String(targetItem._id),
          partNumber: targetItem.partNumber,
          statusCode: 400,
          availableQuantity: combinedAvailable,
          remainingAccepted: (targetItem.acceptedQuantity || 0) - expectedIssuedQty,
          message: `Insufficient stock in FLA Central Inventory for ${targetItem.partNumber}! Requested issue: ${parsedIssueQty}, Currently Available: ${combinedAvailable}.`,
        });
        continue;
      }

      // DOUBLE-CLICK & CONCURRENCY GUARD: Optimistic CAS lock on the exact embedded line item!
      const claimedDoc = await ComponentRequest.findOneAndUpdate(
        {
          _id: requestDoc._id,
          items: {
            $elemMatch: {
              _id: targetItem._id,
              issuedQuantity: expectedIssuedQty,
              status: { $in: [REQUEST_STATUSES.ACCEPTED, REQUEST_STATUSES.PARTIALLY_ISSUED] },
            },
          },
        },
        {
          $inc: {
            'items.$.issuedQuantity': parsedIssueQty,
            issuedQuantity: parsedIssueQty,
          },
        },
        { new: true }
      );

      if (!claimedDoc) {
        failedItems.push({
          itemId: String(targetItem._id),
          partNumber: targetItem.partNumber,
          statusCode: 409,
          message: `Duplicate or concurrent issue prevented for ${targetItem.partNumber}: quantity already claimed or issued.`,
        });
        continue;
      }

      // ATOMIC TRANSFER across eligible lots of this Part Number until parsedIssueQty is fulfilled
      const lotResults = [];
      let remainingToAllocate = parsedIssueQty;
      let committedQty = 0;
      let transferError = null;

      for (const lot of orderedLots) {
        if (remainingToAllocate <= 0) break;
        const take = Math.min(lot.availableQuantity || 0, remainingToAllocate);
        if (take <= 0) continue;

        try {
          const singleRes = await executeAtomicTeamTransfer({
            inventoryRecordId: lot._id,
            sourceTeam: 'FLA',
            destinationTeam,
            quantity: take,
            user: req.user,
            requestDoc,
            remarks: itemRemarks,
          });
          lotResults.push({ lot, take, transferResult: singleRes });
          remainingToAllocate -= take;
          committedQty += take;
        } catch (err) {
          transferError = err;
          break;
        }
      }

      if (remainingToAllocate > 0 || lotResults.length === 0) {
        const rollbackDelta = parsedIssueQty - committedQty;
        if (rollbackDelta > 0) {
          await ComponentRequest.updateOne(
            { _id: requestDoc._id, 'items._id': targetItem._id },
            {
              $inc: {
                'items.$.issuedQuantity': -rollbackDelta,
                issuedQuantity: -rollbackDelta,
              },
            }
          );
        }

        if (committedQty === 0) {
          failedItems.push({
            itemId: String(targetItem._id),
            partNumber: targetItem.partNumber,
            statusCode: transferError?.statusCode || 400,
            availableQuantity: transferError?.availableQuantity ?? combinedAvailable,
            message: transferError?.message || `Failed to issue stock for ${targetItem.partNumber}.`,
          });
          continue;
        }
      }

      const primaryResult = lotResults[0].transferResult;
      const actualIssuedForItem = committedQty;

      // Record successful transfer immediately in ComponentRequest so no partial-batch loss can occur
      const freshDoc = await ComponentRequest.findById(requestDoc._id);
      const updatedItem = freshDoc.items.id(targetItem._id);
      const isItemFull = (updatedItem.issuedQuantity || 0) >= (updatedItem.acceptedQuantity || 0);

      updatedItem.status = isItemFull
        ? REQUEST_STATUSES.ISSUED
        : REQUEST_STATUSES.ACCEPTED;
      updatedItem.issuedBy = req.user._id;
      updatedItem.issuedByName = req.user.name;
      updatedItem.issuedAt = now;
      if (itemRemarks) {
        updatedItem.flaRemarks = itemRemarks;
      }
      for (const { take, transferResult } of lotResults) {
        const histEntry = {
          transaction: transferResult.sourceTransaction._id,
          transactionId: transferResult.sourceTransaction.transactionId,
          quantity: take,
          remarks: itemRemarks,
          issuedBy: req.user._id,
          issuedByName: req.user.name,
          issuedAt: now,
        };
        updatedItem.issueHistory.push(histEntry);
        freshDoc.issueHistory.push(histEntry);
      }

      freshDoc.issuedBy = req.user._id;
      freshDoc.issuedByName = req.user.name;
      freshDoc.issuedAt = now;
      if (globalNote) {
        freshDoc.flaRemarks = globalNote;
      }
      recomputeParentFromItems(freshDoc);
      await freshDoc.save();

      requestDoc = freshDoc;
      issuedItems.push({
        itemId: String(updatedItem._id),
        partNumber: updatedItem.partNumber,
        mpn: updatedItem.mpn,
        issuedQuantity: actualIssuedForItem,
        status: updatedItem.status,
        transferId: primaryResult.transferId,
        sourceTransaction: primaryResult.sourceTransaction,
        destinationTransaction: primaryResult.destinationTransaction,
        destinationBalance: primaryResult.destinationBalance,
        sourceBalance: primaryResult.sourceBalance,
        masterRecord: primaryResult.masterRecord,
      });
    }

    const populatedFinal = await populateRequestQuery(ComponentRequest.findById(requestDoc._id));
    const hydratedFinal = populatedFinal ? await attachCombinedPartStock(populatedFinal) : requestDoc;

    if (issuedItems.length === 0) {
      const firstFail = failedItems[0] || { statusCode: 400, message: 'No items could be issued.' };
      return res.status(firstFail.statusCode || 400).json({
        success: false,
        message: firstFail.message,
        availableQuantity: firstFail.availableQuantity,
        remainingAccepted: firstFail.remainingAccepted,
        failedItems,
        request: hydratedFinal,
      });
    }

    const firstSuccess = issuedItems[0];
    const totalNowIssued = issuedItems.reduce((acc, x) => acc + x.issuedQuantity, 0);

    const summaryMsg =
      failedItems.length > 0
        ? `Issued ${issuedItems.length} component(s) (${totalNowIssued} units) to ${destinationTeam}; ${failedItems.length} item(s) could not be issued.`
        : issuedItems.length === 1 && !requestDoc.isBulk
          ? requestDoc.status === REQUEST_STATUSES.ISSUED
            ? `Transferred ${firstSuccess.issuedQuantity} units to ${destinationTeam} (${firstSuccess.transferId}). Request ${requestDoc.requestId} is now fully ISSUED.`
            : `Partially transferred ${firstSuccess.issuedQuantity} units to ${destinationTeam} (${firstSuccess.transferId}). Remaining: ${requestDoc.acceptedQuantity - requestDoc.issuedQuantity} units.`
          : `Transferred ${issuedItems.length} component(s) (${totalNowIssued} total units) to ${destinationTeam} Inventory.`;

    logInfo('TRANSFER', 'Request components physically issued between teams', {
      operation: 'ISSUE_TRANSFER',
      requestId: requestDoc.requestId,
      transferId: firstSuccess.transferId,
      componentId: firstSuccess.masterRecord?._id ? String(firstSuccess.masterRecord._id) : null,
      partNumber: issuedItems.map((x) => x.masterRecord?.partNumber).filter(Boolean).join(', '),
      quantityChange: totalNowIssued,
      issuedItemCount: issuedItems.length,
      sourceTeam: 'FLA',
      destinationTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.status(200).json({
      success: true,
      partialFailure: failedItems.length > 0,
      message: summaryMsg,
      transferId: firstSuccess.transferId,
      request: hydratedFinal,
      issuedItems,
      failedItems,
      // Single-item convenience properties preserved for backward compatibility
      item: firstSuccess.masterRecord,
      sourceBalance: firstSuccess.sourceBalance,
      destinationBalance: firstSuccess.destinationBalance,
      transaction: firstSuccess.sourceTransaction,
      destinationTransaction: firstSuccess.destinationTransaction,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Cancel a pending or unissued accepted request (Owning WIP team or ADMIN only)
// @route   PATCH /api/requests/:id/cancel
// @access  Private (ADMIN, WIP_PROTO, WIP_VIPRA, WIP_WARRANTY)
const cancelRequest = async (req, res, next) => {
  try {
    if (req.user.role === 'FLA' || (req.user.role !== 'ADMIN' && !WIP_ROLES.includes(req.user.role))) {
      return res.status(403).json({
        success: false,
        message: 'FLA or unauthorized roles cannot cancel another team\'s request.',
      });
    }

    const requestDoc = await ComponentRequest.findById(req.params.id);
    if (!requestDoc) {
      return res.status(404).json({
        success: false,
        message: 'Component request not found.',
      });
    }

    const userTeam = req.user.team || ROLE_TO_TEAM[req.user.role];
    if (req.user.role !== 'ADMIN' && requestDoc.requestingTeam !== userTeam) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to cancel another team\'s request.',
      });
    }

    await ensureItemsInitialized(requestDoc, true);

    if (requestDoc.status === REQUEST_STATUSES.CANCELLED) {
      return res.status(400).json({
        success: false,
        message: `Request ${requestDoc.requestId} has already been cancelled.`,
      });
    }

    if (requestDoc.status === REQUEST_STATUSES.REJECTED) {
      return res.status(400).json({
        success: false,
        message: `Rejected request ${requestDoc.requestId} cannot be cancelled.`,
      });
    }

    const hasIssuedQty =
      (requestDoc.issuedQuantity || 0) > 0 ||
      (requestDoc.items || []).some((it) => (it.issuedQuantity || 0) > 0) ||
      [REQUEST_STATUSES.ISSUED, REQUEST_STATUSES.PARTIALLY_ISSUED].includes(requestDoc.status);

    if (hasIssuedQty) {
      return res.status(400).json({
        success: false,
        message: `Cannot cancel request ${requestDoc.requestId} because stock has already been issued.`,
      });
    }

    if (![REQUEST_STATUSES.PENDING, REQUEST_STATUSES.ACCEPTED].includes(requestDoc.status)) {
      return res.status(400).json({
        success: false,
        message: `Only PENDING or unissued ACCEPTED requests can be cancelled. Current status is ${requestDoc.status}.`,
      });
    }

    const rawReason = req.body?.cancellationReason ?? req.body?.reason ?? '';
    const cleanReason = String(rawReason).trim().slice(0, 500);
    const now = new Date();

    // Atomic conditional update prevents concurrent cancellation + stock issue race conditions
    // and guarantees duplicate cancellation calls cannot both succeed.
    const updatedDoc = await ComponentRequest.findOneAndUpdate(
      {
        _id: requestDoc._id,
        status: { $in: [REQUEST_STATUSES.PENDING, REQUEST_STATUSES.ACCEPTED] },
        issuedQuantity: { $not: { $gt: 0 } },
        items: { $not: { $elemMatch: { issuedQuantity: { $gt: 0 } } } },
      },
      {
        $set: {
          status: REQUEST_STATUSES.CANCELLED,
          acceptedQuantity: 0,
          cancellationReason: cleanReason,
          cancelledAt: now,
          cancelledBy: req.user._id,
          cancelledByName: req.user.name,
          cancelledByTeam: userTeam,
          'items.$[cancellable].status': REQUEST_STATUSES.CANCELLED,
          'items.$[cancellable].acceptedQuantity': 0,
        },
      },
      {
        arrayFilters: [
          {
            'cancellable.status': { $in: [REQUEST_STATUSES.PENDING, REQUEST_STATUSES.ACCEPTED] },
            'cancellable.issuedQuantity': { $not: { $gt: 0 } },
          },
        ],
        new: true,
      }
    );

    if (!updatedDoc) {
      return res.status(409).json({
        success: false,
        message: `Request ${requestDoc.requestId} could not be cancelled because its status or issued quantity changed concurrently.`,
      });
    }

    // Notify FLA whenever a WIP request is cancelled (no stock mutation or transaction created)
    const notifInfo = buildCancellationNotificationData({
      requestDoc: updatedDoc,
      actorUser: req.user,
      userTeam,
      cancellationReason: cleanReason,
      cancelledAt: now,
    });

    await createTeamNotification({
      inventoryRecord: notifInfo.inventoryRecordSummary,
      actorUser: req.user,
      sourceTeam: notifInfo.sourceTeamKey,
      destinationTeam: 'FLA',
      destinationTeamLabel: 'FLA Central Inventory',
      quantity: notifInfo.totalCancelledQty,
      requestId: updatedDoc.requestId,
      cancellationReason: notifInfo.cleanReason,
      transactionDate: now,
      type: 'REQUEST_CANCELLED',
      title: notifInfo.title,
      dedupeKey: notifInfo.dedupeKey,
      customMessage: notifInfo.message,
    });

    const populated = await populateRequestQuery(ComponentRequest.findById(updatedDoc._id));

    logInfo('REQUEST', 'Component request cancelled', {
      operation: 'CANCEL_REQUEST',
      requestId: updatedDoc.requestId,
      partNumber: updatedDoc.partNumber,
      sourceTeam: 'FLA',
      destinationTeam: updatedDoc.requestingTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `Request ${updatedDoc.requestId} cancelled successfully.`,
      request: populated || updatedDoc,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  submitValidatedRequest,
  createRequest,
  createBulkRequest,
  getRequests,
  getRequestById,
  acceptRequest,
  decideRequestItem,
  rejectRequest,
  issueRequestComponents,
  cancelRequest,
};
