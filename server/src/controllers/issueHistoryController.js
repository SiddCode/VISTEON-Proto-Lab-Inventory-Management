const StockTransaction = require('../models/StockTransaction');
const TeamInventory = require('../models/TeamInventory');
const {
  TRANSACTION_TYPES,
  INVENTORY_TEAMS,
  WIP_ROLES,
  INVENTORY_TEAM_LABELS,
  TEAM_DISPLAY_TO_KEY,
} = require('../config/constants');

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

const serializeIssueRecord = (txn, fallbackBalanceMap = new Map()) => {
  const bal =
    (txn.destinationBalance && typeof txn.destinationBalance === 'object' && txn.destinationBalance.owningTeam
      ? txn.destinationBalance
      : null) || fallbackBalanceMap.get(`${String(txn.inventoryRecord)}::${txn.destinationTeam}`);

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

  return {
    _id: txn._id,
    issueId: txn.transferId || txn.transactionId,
    transactionId: txn.transactionId,
    linkedOutwardTransactionId: txn.linkedTransactionId || '',
    requestId: txn.requestId || '',
    componentRequestId: txn.componentRequest?._id || txn.componentRequest || null,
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
    issuedBy: txn.processedBy?._id || txn.processedBy || null,
    issuedByName: txn.processedByName || txn.processedBy?.name || 'FLA Operator',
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

// @desc    Get Component Issue History (strictly scoped for WIP teams; consolidated for ADMIN & FLA)
// @route   GET /api/issue-history
// @access  Private (All 5 accounts)
const getIssueHistory = async (req, res, next) => {
  try {
    const role = req.user.role;
    const isWip = WIP_ROLES.includes(role);

    const {
      team = 'ALL',
      sourceTeam = 'ALL',
      q = '',
      partNumber = '',
      issueId = '',
      fromDate = '',
      toDate = '',
      page = 1,
      limit = 10,
    } = req.query;

    // Strict RBAC enforcement for WIP teams
    if (isWip && team && team !== 'ALL') {
      const requestedKey = TEAM_DISPLAY_TO_KEY[String(team).trim()] || String(team).trim().toUpperCase();
      if (requestedKey !== role) {
        return res.status(403).json({
          success: false,
          message: `Access denied. ${role} can only view its own component issue history.`,
        });
      }
    }

    const query = {
      type: TRANSACTION_TYPES.TRANSFER_IN,
    };

    if (isWip) {
      query.destinationTeam = role;
    } else if (role === 'FLA') {
      if (team && team !== 'ALL') {
        const targetKey = TEAM_DISPLAY_TO_KEY[String(team).trim()] || String(team).trim().toUpperCase();
        if (!INVENTORY_TEAMS.includes(targetKey)) {
          return res.status(400).json({ success: false, message: `Invalid destination team '${team}'.` });
        }
        query.destinationTeam = targetKey;
        if (targetKey !== 'FLA') {
          query.sourceTeam = 'FLA';
        }
      } else {
        query.$or = [{ sourceTeam: 'FLA' }, { destinationTeam: 'FLA' }];
      }
    } else if (team && team !== 'ALL') {
      const targetKey = TEAM_DISPLAY_TO_KEY[String(team).trim()] || String(team).trim().toUpperCase();
      if (!INVENTORY_TEAMS.includes(targetKey)) {
        return res.status(400).json({
          success: false,
          message: `Invalid destination team '${team}'.`,
        });
      }
      query.destinationTeam = targetKey;
    }

    if (!isWip && sourceTeam && sourceTeam !== 'ALL') {
      const srcKey = TEAM_DISPLAY_TO_KEY[String(sourceTeam).trim()] || String(sourceTeam).trim().toUpperCase();
      if (INVENTORY_TEAMS.includes(srcKey)) {
        query.sourceTeam = srcKey;
      }
    }

    if (partNumber && partNumber.trim()) {
      query.partNumber = new RegExp(partNumber.trim(), 'i');
    }

    if (issueId && issueId.trim()) {
      const idRegex = new RegExp(issueId.trim(), 'i');
      query.$and = query.$and || [];
      query.$and.push({
        $or: [{ transferId: idRegex }, { transactionId: idRegex }, { requestId: idRegex }],
      });
    }

    if (q && q.trim()) {
      const searchRegex = new RegExp(q.trim(), 'i');
      query.$and = query.$and || [];
      query.$and.push({
        $or: [
          { transferId: searchRegex },
          { transactionId: searchRegex },
          { requestId: searchRegex },
          { partNumber: searchRegex },
          { mpn: searchRegex },
          { trackingId: searchRegex },
          { barcode: searchRegex },
          { purpose: searchRegex },
          { remarks: searchRegex },
          { processedByName: searchRegex },
        ],
      });
    }

    if (fromDate || toDate) {
      const dateCond = {};
      if (fromDate) {
        dateCond.$gte = new Date(`${fromDate}T00:00:00.000+05:30`);
      }
      if (toDate) {
        dateCond.$lte = new Date(`${toDate}T23:59:59.999+05:30`);
      }
      if (!isNaN(dateCond.$gte?.getTime() ?? 0) && !isNaN(dateCond.$lte?.getTime() ?? 0)) {
        query.transactionDate = dateCond;
      }
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    const [txns, totalItems, totalsAgg] = await Promise.all([
      StockTransaction.find(query)
        .sort({ transactionDate: -1, _id: -1 })
        .skip(skip)
        .limit(limitNum)
        .populate('processedBy', 'name email team')
        .populate('destinationBalance', 'rack pin bin locationStatus availableQuantity owningTeam')
        .lean(),
      StockTransaction.countDocuments(query),
      StockTransaction.aggregate([
        { $match: query },
        {
          $group: {
            _id: null,
            totalQuantityIssued: { $sum: '$quantity' },
          },
        },
      ]),
    ]);

    // Fallback lookup for any pre-link transactions
    const unlinkedKeys = txns
      .filter((t) => !t.destinationBalance)
      .map((t) => t.inventoryRecord);
    const fallbackBalanceMap = new Map();
    if (unlinkedKeys.length > 0) {
      const fallbackBalances = await TeamInventory.find({
        inventoryRecord: { $in: unlinkedKeys },
        owningTeam: { $in: WIP_ROLES },
      })
        .select('inventoryRecord owningTeam rack pin bin locationStatus availableQuantity')
        .lean();
      for (const b of fallbackBalances) {
        fallbackBalanceMap.set(`${String(b.inventoryRecord)}::${b.owningTeam}`, b);
      }
    }

    const issues = txns.map((t) => serializeIssueRecord(t, fallbackBalanceMap));

    res.json({
      success: true,
      issues,
      summary: {
        totalIssues: totalItems,
        totalQuantityIssued: totalsAgg.length > 0 ? totalsAgg[0].totalQuantityIssued : 0,
      },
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

// @desc    View Single Component Issue Record (Read-only; never modifies stock; enforces WIP ownership)
// @route   GET /api/issue-history/:id
// @access  Private (All 5 accounts)
const getIssueHistoryById = async (req, res, next) => {
  try {
    const txn = await StockTransaction.findOne({
      _id: req.params.id,
      type: TRANSACTION_TYPES.TRANSFER_IN,
      sourceTeam: 'FLA',
    })
      .populate('processedBy', 'name email team')
      .populate('destinationBalance', 'rack pin bin locationStatus availableQuantity owningTeam')
      .lean();

    if (!txn) {
      return res.status(404).json({
        success: false,
        message: 'Issue record not found.',
      });
    }

    const role = req.user.role;
    if (WIP_ROLES.includes(role) && txn.destinationTeam !== role) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. You cannot view another team\'s issue records.',
      });
    }

    const fallbackMap = new Map();
    if (!txn.destinationBalance) {
      const b = await TeamInventory.findOne({
        inventoryRecord: txn.inventoryRecord,
        owningTeam: txn.destinationTeam,
      })
        .select('inventoryRecord owningTeam rack pin bin locationStatus availableQuantity')
        .lean();
      if (b) {
        fallbackMap.set(`${String(b.inventoryRecord)}::${b.owningTeam}`, b);
      }
    }

    res.json({
      success: true,
      issue: serializeIssueRecord(txn, fallbackMap),
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getIssueHistory,
  getIssueHistoryById,
};
