const stockTransactionRepository = require('../repositories/stockTransactionRepository');
const teamInventoryRepository = require('../repositories/teamInventoryRepository');
const {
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
    balanceId: bal?._id || txn.destinationBalance?._id || txn.destinationBalance || null,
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

    let resolvedTeam = 'ALL';
    if (!isWip && team && team !== 'ALL') {
      const targetKey = TEAM_DISPLAY_TO_KEY[String(team).trim()] || String(team).trim().toUpperCase();
      if (!INVENTORY_TEAMS.includes(targetKey)) {
        return res.status(400).json({
          success: false,
          message: `Invalid destination team '${team}'.`,
        });
      }
      resolvedTeam = targetKey;
    }

    let resolvedSource = 'ALL';
    if (!isWip && sourceTeam && sourceTeam !== 'ALL') {
      const srcKey = TEAM_DISPLAY_TO_KEY[String(sourceTeam).trim()] || String(sourceTeam).trim().toUpperCase();
      if (INVENTORY_TEAMS.includes(srcKey)) {
        resolvedSource = srcKey;
      }
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));

    const { txns, totalItems, totalQuantityIssued } = await stockTransactionRepository.getIssueHistoryData({
      role,
      team: resolvedTeam,
      sourceTeam: resolvedSource,
      q,
      partNumber,
      issueId,
      fromDate,
      toDate,
      page: pageNum,
      limit: limitNum,
    });

    // Fallback lookup for any pre-link transactions
    const unlinkedKeys = Array.from(
      new Set(txns.filter((t) => !t.destinationBalance).map((t) => t.inventoryRecord).filter(Boolean))
    );
    const fallbackBalanceMap = new Map();
    if (unlinkedKeys.length > 0) {
      const fallbackBalances = await teamInventoryRepository.findByInventoryRecordIds(unlinkedKeys);
      for (const b of fallbackBalances) {
        if (WIP_ROLES.includes(b.owningTeam)) {
          fallbackBalanceMap.set(`${String(b.inventoryRecord)}::${b.owningTeam}`, b);
        }
      }
    }

    const issues = txns.map((t) => serializeIssueRecord(t, fallbackBalanceMap));

    res.json({
      success: true,
      issues,
      summary: {
        totalIssues: totalItems,
        totalQuantityIssued,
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
    const txn = await stockTransactionRepository.findIssueHistoryById(req.params.id);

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
    if (!txn.destinationBalance && txn.inventoryRecord) {
      const balances = await teamInventoryRepository.findByInventoryRecordIds([txn.inventoryRecord], {
        owningTeam: txn.destinationTeam,
      });
      if (balances[0]) {
        fallbackMap.set(`${String(balances[0].inventoryRecord)}::${balances[0].owningTeam}`, balances[0]);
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
