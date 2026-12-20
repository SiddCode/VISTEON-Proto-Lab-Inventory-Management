const requestRepository = require('../repositories/requestRepository');
const inventoryRepository = require('../repositories/inventoryRepository');
const {
  WIP_ROLES,
  WIP_TEAMS,
  ROLE_TO_TEAM,
  REQUEST_STATUSES,
} = require('../config/constants');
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

  // Query live SQL Server inventory records (never trust frontend stock numbers)
  const dbRecords = await inventoryRepository.findActiveByIds(normalizedInputs.map((x) => x.inventoryRecordId));
  const dbMap = new Map(dbRecords.map((rec) => [String(rec._id), rec]));

  // Aggregate combined FLA Central availability across all active lots sharing each Part Number
  const inputPartNumbers = Array.from(
    new Set(dbRecords.map((r) => String(r.partNumber || '').trim().toUpperCase()).filter(Boolean))
  );
  const allLotsForParts =
    inputPartNumbers.length > 0
      ? await inventoryRepository.findActiveByPartNumbers(inputPartNumbers)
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

  const recentPending = await requestRepository.findRecentPendingByTeam(authenticatedTeam, fiveSecondsAgo);

  for (const cand of recentPending) {
    const candSig =
      cand.items && cand.items.length > 0
        ? cand.items
            .map((b) => `${String(b.inventoryRecord?._id || b.inventoryRecord)}:${b.requestedQuantity}`)
            .sort()
            .join('|')
        : `${String(cand.inventoryRecord?._id || cand.inventoryRecord)}:${cand.requestedQuantity}`;
    if (candSig === signature) {
      const err = new Error(`Duplicate submission prevented. Request ${cand.requestId} was already submitted moments ago.`);
      err.statusCode = 409;
      err.request = cand;
      throw err;
    }
  }

  const uniquePrograms = Array.from(new Set(builtItems.map((b) => b.program)));
  const isSingle = builtItems.length === 1 && !isBulkFlag;

  const newRequest = await requestRepository.createRequestTransactional({
    headerData: {
      requestId: generateRequestId(),
      isBulk: isBulkFlag || builtItems.length > 1,
      requestSource,
      uploadedFilename: uploadedFilename ? String(uploadedFilename).trim() : '',
      itemCount: builtItems.length,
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
      requiredDate: parsedDate,
      purpose: purpose ? String(purpose).trim() : '',
      requestedBy: req.user._id,
      requestedByName: req.user.name,
    },
    itemsData: builtItems,
  });

  return { newRequest, isSingle };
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

    const isWip = WIP_ROLES.includes(req.user.role);
    const userTeam = req.user.team || ROLE_TO_TEAM[req.user.role];

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));

    const { requests, statusCounts, totalItems } = await requestRepository.findRequests({
      isWip,
      userTeam,
      requestingTeam: team,
      status,
      q,
      page: pageNum,
      limit: limitNum,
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
    const requestDoc = await requestRepository.findById(req.params.id);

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

    res.json({
      success: true,
      request: requestDoc,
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
    const requestDoc = await requestRepository.findById(req.params.id);
    if (!requestDoc) {
      return res.status(404).json({
        success: false,
        message: 'Component request not found.',
      });
    }

    const { acceptedQuantity, flaRemarks, items: itemDecisions } = req.body || {};
    const now = new Date();
    const itemUpdates = [];

    if (Array.isArray(itemDecisions) && itemDecisions.length > 0) {
      for (const decision of itemDecisions) {
        const targetItem = (requestDoc.items || []).find((it) => String(it._id) === String(decision.itemId));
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
          itemUpdates.push({
            itemId: targetItem._id,
            status: REQUEST_STATUSES.REJECTED,
            acceptedQuantity: 0,
            rejectionReason: String(decision.rejectionReason).trim(),
            flaRemarks: decision.flaRemarks ? String(decision.flaRemarks).trim() : null,
            reviewedBy: req.user._id,
            reviewedByName: req.user.name,
            reviewedAt: now,
          });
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

          itemUpdates.push({
            itemId: targetItem._id,
            status: REQUEST_STATUSES.ACCEPTED,
            acceptedQuantity: qtyToAccept,
            rejectionReason: '',
            flaRemarks: decision.flaRemarks ? String(decision.flaRemarks).trim() : null,
            reviewedBy: req.user._id,
            reviewedByName: req.user.name,
            reviewedAt: now,
          });
        }
      }
    } else {
      const pendingItems = (requestDoc.items || []).filter((it) => it.status === REQUEST_STATUSES.PENDING);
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

        itemUpdates.push({
          itemId: single._id,
          status: REQUEST_STATUSES.ACCEPTED,
          acceptedQuantity: qtyToAccept,
          rejectionReason: '',
          flaRemarks: flaRemarks ? String(flaRemarks).trim() : null,
          reviewedBy: req.user._id,
          reviewedByName: req.user.name,
          reviewedAt: now,
        });
      } else {
        for (const item of pendingItems) {
          itemUpdates.push({
            itemId: item._id,
            status: REQUEST_STATUSES.ACCEPTED,
            acceptedQuantity: item.requestedQuantity,
            rejectionReason: '',
            flaRemarks: flaRemarks ? String(flaRemarks).trim() : null,
            reviewedBy: req.user._id,
            reviewedByName: req.user.name,
            reviewedAt: now,
          });
        }
      }
    }

    const updatedDoc = await requestRepository.updateRequestItemsAndParentTransactional({
      reqId: requestDoc._id,
      itemUpdates,
      parentUpdates: {
        ...(flaRemarks ? { flaRemarks: String(flaRemarks).trim() } : {}),
        reviewedBy: req.user._id,
        reviewedByName: req.user.name,
        reviewedAt: now,
      },
    });

    logInfo('REQUEST', 'Component request accepted', {
      operation: 'ACCEPT_REQUEST',
      requestId: updatedDoc.requestId,
      partNumber: updatedDoc.partNumber,
      quantityChange: updatedDoc.acceptedQuantity,
      sourceTeam: 'FLA',
      destinationTeam: updatedDoc.requestingTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `Request ${updatedDoc.requestId} reviewed (${updatedDoc.acceptedQuantity} total units approved). Ready for physical issue.`,
      request: updatedDoc,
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
    const requestDoc = await requestRepository.findById(req.params.id);
    if (!requestDoc) {
      return res.status(404).json({
        success: false,
        message: 'Component request not found.',
      });
    }

    const targetItem = (requestDoc.items || []).find((it) => String(it._id) === String(req.params.itemId));
    if (!targetItem) {
      return res.status(404).json({
        success: false,
        message: 'Component line item not found in this request.',
      });
    }

    const { action = 'ACCEPT', acceptedQuantity, rejectionReason, flaRemarks } = req.body || {};
    const act = String(action).toUpperCase();
    const now = new Date();
    let itemUpdate;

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
      itemUpdate = {
        itemId: targetItem._id,
        status: REQUEST_STATUSES.REJECTED,
        acceptedQuantity: 0,
        rejectionReason: String(rejectionReason).trim(),
        flaRemarks: flaRemarks ? String(flaRemarks).trim() : null,
        reviewedBy: req.user._id,
        reviewedByName: req.user.name,
        reviewedAt: now,
      };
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
      itemUpdate = {
        itemId: targetItem._id,
        status: REQUEST_STATUSES.ACCEPTED,
        acceptedQuantity: qtyToAccept,
        rejectionReason: '',
        flaRemarks: flaRemarks ? String(flaRemarks).trim() : null,
        reviewedBy: req.user._id,
        reviewedByName: req.user.name,
        reviewedAt: now,
      };
    } else {
      return res.status(400).json({
        success: false,
        message: "Invalid action. Allowed actions are 'ACCEPT' or 'REJECT'.",
      });
    }

    const updatedDoc = await requestRepository.updateRequestItemsAndParentTransactional({
      reqId: requestDoc._id,
      itemUpdates: [itemUpdate],
      parentUpdates: {
        reviewedBy: req.user._id,
        reviewedByName: req.user.name,
        reviewedAt: now,
      },
    });

    logInfo('REQUEST', 'Component request line-item decision recorded', {
      operation: act === 'ACCEPT' ? 'ACCEPT_REQUEST_ITEM' : 'REJECT_REQUEST_ITEM',
      requestId: updatedDoc.requestId,
      partNumber: targetItem.partNumber,
      quantityChange: act === 'ACCEPT' ? itemUpdate.acceptedQuantity : 0,
      sourceTeam: 'FLA',
      destinationTeam: updatedDoc.requestingTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `${targetItem.partNumber} ${act === 'ACCEPT' ? `approved (${itemUpdate.acceptedQuantity} units)` : 'rejected'} in ${updatedDoc.requestId}.`,
      request: updatedDoc,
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

    const requestDoc = await requestRepository.findById(req.params.id);
    if (!requestDoc) {
      return res.status(404).json({
        success: false,
        message: 'Component request not found.',
      });
    }

    const rejectableItems = (requestDoc.items || []).filter(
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

    const itemUpdates = rejectableItems.map((item) => ({
      itemId: item._id,
      status: REQUEST_STATUSES.REJECTED,
      acceptedQuantity: 0,
      rejectionReason: cleanReason,
      flaRemarks: flaRemarks ? String(flaRemarks).trim() : null,
      reviewedBy: req.user._id,
      reviewedByName: req.user.name,
      reviewedAt: now,
    }));

    const updatedDoc = await requestRepository.updateRequestItemsAndParentTransactional({
      reqId: requestDoc._id,
      itemUpdates,
      parentUpdates: {
        rejectionReason: cleanReason,
        ...(flaRemarks ? { flaRemarks: String(flaRemarks).trim() } : {}),
        reviewedBy: req.user._id,
        reviewedByName: req.user.name,
        reviewedAt: now,
      },
    });

    logInfo('REQUEST', 'Component request rejected', {
      operation: 'REJECT_REQUEST',
      requestId: updatedDoc.requestId,
      partNumber: updatedDoc.partNumber,
      sourceTeam: 'FLA',
      destinationTeam: updatedDoc.requestingTeam,
      actorId: req.user ? String(req.user._id) : null,
    });

    res.json({
      success: true,
      message: `Request ${updatedDoc.requestId} rejected.`,
      request: updatedDoc,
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

    let requestDoc = await requestRepository.findById(req.params.id);
    if (!requestDoc) {
      return res.status(404).json({
        success: false,
        message: 'Component request not found.',
      });
    }

    const destinationTeam = requestDoc.requestingTeam;
    if (!WIP_TEAMS.includes(destinationTeam)) {
      return res.status(400).json({
        success: false,
        message: `Invalid destination requesting team '${destinationTeam}'.`,
      });
    }

    const actionableItems = (requestDoc.items || []).filter(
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

        const targetItem = (requestDoc.items || []).find((it) => String(it._id) === idStr);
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
      try {
        const { updatedRequest, primaryResult, updatedItemStatus } =
          await requestRepository.issueSingleRequestItemTransactional({
            reqDoc: requestDoc,
            targetItem,
            parsedIssueQty,
            destinationTeam,
            itemRemarks,
            globalNote,
            user: req.user,
            now,
          });
        requestDoc = updatedRequest;

        issuedItems.push({
          itemId: String(targetItem._id),
          partNumber: targetItem.partNumber,
          mpn: targetItem.mpn,
          issuedQuantity: parsedIssueQty,
          status: updatedItemStatus,
          transferId: primaryResult.transferId,
          sourceTransaction: primaryResult.sourceTransaction,
          destinationTransaction: primaryResult.destinationTransaction,
          destinationBalance: primaryResult.destinationBalance,
          sourceBalance: primaryResult.sourceBalance,
          masterRecord: primaryResult.masterRecord,
        });
      } catch (err) {
        failedItems.push({
          itemId: String(targetItem._id),
          partNumber: targetItem.partNumber,
          statusCode: err.statusCode || 400,
          availableQuantity: err.availableQuantity,
          remainingAccepted: (targetItem.acceptedQuantity || 0) - (targetItem.issuedQuantity || 0),
          message: err.message || `Failed to issue stock for ${targetItem.partNumber}.`,
        });
      }
    }

    const hydratedFinal = await requestRepository.findById(requestDoc._id);

    if (issuedItems.length === 0) {
      const firstFail = failedItems[0] || { statusCode: 400, message: 'No items could be issued.' };
      return res.status(firstFail.statusCode || 400).json({
        success: false,
        message: firstFail.message,
        availableQuantity: firstFail.availableQuantity,
        remainingAccepted: firstFail.remainingAccepted,
        failedItems,
        request: hydratedFinal || requestDoc,
      });
    }

    const firstSuccess = issuedItems[0];
    const totalNowIssued = issuedItems.reduce((acc, x) => acc + x.issuedQuantity, 0);
    const finalReq = hydratedFinal || requestDoc;

    const summaryMsg =
      failedItems.length > 0
        ? `Issued ${issuedItems.length} component(s) (${totalNowIssued} units) to ${destinationTeam}; ${failedItems.length} item(s) could not be issued.`
        : issuedItems.length === 1 && !finalReq.isBulk
          ? finalReq.status === REQUEST_STATUSES.ISSUED
            ? `Transferred ${firstSuccess.issuedQuantity} units to ${destinationTeam} (${firstSuccess.transferId}). Request ${finalReq.requestId} is now fully ISSUED.`
            : `Partially transferred ${firstSuccess.issuedQuantity} units to ${destinationTeam} (${firstSuccess.transferId}). Remaining: ${finalReq.acceptedQuantity - finalReq.issuedQuantity} units.`
          : `Transferred ${issuedItems.length} component(s) (${totalNowIssued} total units) to ${destinationTeam} Inventory.`;

    logInfo('TRANSFER', 'Request components physically issued between teams', {
      operation: 'ISSUE_TRANSFER',
      requestId: finalReq.requestId,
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
      request: finalReq,
      issuedItems,
      failedItems,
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

    const requestDoc = await requestRepository.findById(req.params.id);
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

    const updatedDoc = await requestRepository.cancelRequestAtomicTransactional({
      reqId: requestDoc._id,
      cleanReason,
      user: req.user,
      userTeam,
      now,
    });

    if (!updatedDoc) {
      return res.status(409).json({
        success: false,
        message: `Request ${requestDoc.requestId} could not be cancelled because its status or issued quantity changed concurrently.`,
      });
    }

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
      request: updatedDoc,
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
