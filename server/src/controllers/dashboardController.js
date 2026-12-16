const InventoryRecord = require('../models/InventoryRecord');
const TeamInventory = require('../models/TeamInventory');
const StockTransaction = require('../models/StockTransaction');
const ComponentRequest = require('../models/ComponentRequest');
const {
  TRANSACTION_TYPES,
  WIP_ROLES,
  ROLE_TO_TEAM,
  REQUEST_STATUSES,
} = require('../config/constants');
const { getTeamInventoryTotals } = require('./teamInventoryController');

// @desc    Get team-scoped live dashboard summary KPIs & telemetry
// @route   GET /api/dashboard/summary
// @access  Private (All 5 accounts, strictly scoped by team role)
const getDashboardSummary = async (req, res, next) => {
  try {
    const role = req.user?.role;
    const userTeam = req.user?.team || ROLE_TO_TEAM[role];

    // -------------------------------------------------------------------------
    // WIP TEAMS (WIP PROTO / WIP VIPRA / WIP WARRANTY) — Strictly Scoped
    // -------------------------------------------------------------------------
    if (WIP_ROLES.includes(role)) {
      const [
        myInvAgg,
        availableComponents,
        myPendingRequests,
        myAcceptedRequests,
        myPartiallyIssuedRequests,
        myCompletedRequests,
        myRecentReceipts,
        myRecentTransactions,
        myRecentRequests,
      ] = await Promise.all([
        TeamInventory.aggregate([
          { $match: { owningTeam: role, active: true } },
          {
            $group: {
              _id: null,
              totalUnits: { $sum: '$availableQuantity' },
              skuCount: { $sum: { $cond: [{ $gt: ['$availableQuantity', 0] }, 1, 0] } },
            },
          },
        ]),
        InventoryRecord.countDocuments({ active: true, availableQuantity: { $gt: 0 } }),
        ComponentRequest.countDocuments({ requestingTeam: userTeam, status: REQUEST_STATUSES.PENDING }),
        ComponentRequest.countDocuments({ requestingTeam: userTeam, status: REQUEST_STATUSES.ACCEPTED }),
        ComponentRequest.countDocuments({ requestingTeam: userTeam, status: REQUEST_STATUSES.PARTIALLY_ISSUED }),
        ComponentRequest.countDocuments({ requestingTeam: userTeam, status: REQUEST_STATUSES.ISSUED }),
        StockTransaction.find({
          type: TRANSACTION_TYPES.TRANSFER_IN,
          destinationTeam: role,
        })
          .sort({ transactionDate: -1 })
          .limit(5)
          .lean(),
        StockTransaction.find({
          $or: [
            { type: { $in: [TRANSACTION_TYPES.INWARD, TRANSACTION_TYPES.TRANSFER_IN] }, destinationTeam: role },
            { type: { $in: [TRANSACTION_TYPES.OUTWARD, TRANSACTION_TYPES.TEAM_RETURN] }, sourceTeam: role },
          ],
        })
          .sort({ transactionDate: -1 })
          .limit(8)
          .lean(),
        ComponentRequest.find({ requestingTeam: userTeam })
          .sort({ requestedAt: -1 })
          .limit(6)
          .select('requestId isBulk itemCount items partNumber mpn trackingId program requestedQuantity acceptedQuantity issuedQuantity status requiredDate requestedAt flaRemarks rejectionReason')
          .lean(),
      ]);

      const myInventoryTotal = myInvAgg.length > 0 ? myInvAgg[0].totalUnits : 0;
      const myInventorySkus = myInvAgg.length > 0 ? myInvAgg[0].skuCount : 0;

      return res.json({
        success: true,
        role,
        team: userTeam,
        kpis: {
          myInventoryTotal,
          myInventorySkus,
          availableComponents,
          myPendingRequests,
          myAcceptedRequests,
          myPartiallyIssuedRequests,
          myCompletedRequests,
        },
        myRecentReceipts,
        myRecentTransactions,
        myRecentRequests,
      });
    }

    // -------------------------------------------------------------------------
    // ADMIN & FLA Shared Inventory + Team Balances + Request KPIs
    // -------------------------------------------------------------------------
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [
      inventoryRecordsCount,
      uniquePartNumbers,
      uniqueBoxes,
      lowStockCount,
      zeroStockCount,
      pendingRequests,
      acceptedRequests,
      partiallyIssuedRequests,
      issuedRequests,
      todaysInwardAgg,
      todaysOutwardAgg,
      recentRequests,
      recentTransfers,
      { totals: teamTotals, consolidatedTotalUnits },
    ] = await Promise.all([
      InventoryRecord.countDocuments({ active: true }),
      InventoryRecord.distinct('partNumber', { active: true, availableQuantity: { $gt: 0 } }),
      InventoryRecord.distinct('storageBox', { active: true, availableQuantity: { $gt: 0 } }),
      InventoryRecord.countDocuments({
        active: true,
        $expr: {
          $and: [
            { $gt: ['$availableQuantity', 0] },
            { $lte: ['$availableQuantity', '$minStockThreshold'] },
          ],
        },
      }),
      InventoryRecord.countDocuments({ active: true, availableQuantity: 0 }),
      ComponentRequest.countDocuments({ status: REQUEST_STATUSES.PENDING }),
      ComponentRequest.countDocuments({ status: REQUEST_STATUSES.ACCEPTED }),
      ComponentRequest.countDocuments({ status: REQUEST_STATUSES.PARTIALLY_ISSUED }),
      ComponentRequest.countDocuments({ status: REQUEST_STATUSES.ISSUED }),
      StockTransaction.aggregate([
        { $match: { type: TRANSACTION_TYPES.INWARD, transactionDate: { $gte: startOfToday } } },
        { $group: { _id: null, totalQty: { $sum: '$quantity' }, count: { $sum: 1 } } },
      ]),
      StockTransaction.aggregate([
        { $match: { type: TRANSACTION_TYPES.OUTWARD, transactionDate: { $gte: startOfToday } } },
        { $group: { _id: null, totalQty: { $sum: '$quantity' }, count: { $sum: 1 } } },
      ]),
      ComponentRequest.find({
        status: {
          $in: [REQUEST_STATUSES.PENDING, REQUEST_STATUSES.ACCEPTED, REQUEST_STATUSES.PARTIALLY_ISSUED],
        },
      })
        .sort({ requestedAt: -1 })
        .limit(8)
        .lean(),
      StockTransaction.find({
        type: { $in: [TRANSACTION_TYPES.TRANSFER_IN, TRANSACTION_TYPES.TEAM_RETURN] },
      })
        .sort({ transactionDate: -1 })
        .limit(8)
        .lean(),
      getTeamInventoryTotals(),
    ]);

    const flaCentralStock = teamTotals.FLA.totalUnits;
    const protoStock = teamTotals.WIP_PROTO.totalUnits;
    const vipraStock = teamTotals.WIP_VIPRA.totalUnits;
    const warrantyStock = teamTotals.WIP_WARRANTY.totalUnits;

    const todaysInward = todaysInwardAgg.length > 0 ? todaysInwardAgg[0].totalQty : 0;
    const todaysInwardCount = todaysInwardAgg.length > 0 ? todaysInwardAgg[0].count : 0;
    const todaysOutward = todaysOutwardAgg.length > 0 ? todaysOutwardAgg[0].totalQty : 0;
    const todaysOutwardCount = todaysOutwardAgg.length > 0 ? todaysOutwardAgg[0].count : 0;

    // 7-day movement trend + Stock by program + Recent transactions + Low stock items
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
    sevenDaysAgo.setHours(0, 0, 0, 0);

    const [stockByProgram, transactionTrends, recentInward, recentOutward, lowStockItems] =
      await Promise.all([
        InventoryRecord.aggregate([
          { $match: { active: true } },
          {
            $group: {
              _id: '$program',
              totalQuantity: { $sum: '$availableQuantity' },
              partCount: { $sum: 1 },
            },
          },
          { $sort: { totalQuantity: -1 } },
        ]),
        StockTransaction.aggregate([
          {
            $match: {
              transactionDate: { $gte: sevenDaysAgo },
              type: { $in: [TRANSACTION_TYPES.INWARD, TRANSACTION_TYPES.OUTWARD] },
            },
          },
          {
            $group: {
              _id: {
                date: { $dateToString: { format: '%Y-%m-%d', date: '$transactionDate' } },
                type: '$type',
              },
              totalQty: { $sum: '$quantity' },
              count: { $sum: 1 },
            },
          },
        ]),
        StockTransaction.find({ type: TRANSACTION_TYPES.INWARD })
          .sort({ transactionDate: -1 })
          .limit(5)
          .populate('processedBy', 'name'),
        StockTransaction.find({ type: TRANSACTION_TYPES.OUTWARD })
          .sort({ transactionDate: -1 })
          .limit(5)
          .populate('processedBy', 'name'),
        InventoryRecord.find({
          active: true,
          $expr: { $lte: ['$availableQuantity', '$minStockThreshold'] },
        })
          .sort({ availableQuantity: 1 })
          .limit(8),
      ]);

    const chartMap = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().split('T')[0];
      const displayStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      chartMap[dateStr] = { date: dateStr, displayDate: displayStr, inward: 0, outward: 0 };
    }

    transactionTrends.forEach((item) => {
      const dateKey = item._id.date;
      if (chartMap[dateKey]) {
        if (item._id.type === TRANSACTION_TYPES.INWARD) {
          chartMap[dateKey].inward += item.totalQty;
        } else if (item._id.type === TRANSACTION_TYPES.OUTWARD) {
          chartMap[dateKey].outward += item.totalQty;
        }
      }
    });

    const movementChartData = Object.values(chartMap);

    res.json({
      success: true,
      role,
      team: userTeam,
      kpis: {
        inventoryRecords: inventoryRecordsCount,
        uniquePartNumbers: uniquePartNumbers.length,
        totalQuantity: flaCentralStock,
        totalCompanyStock: consolidatedTotalUnits,
        flaCentralStock,
        protoStock,
        vipraStock,
        warrantyStock,
        storageBoxes: uniqueBoxes.length,
        lowStockCount,
        zeroStockCount,
        pendingRequests,
        acceptedRequests,
        awaitingIssueRequests: acceptedRequests + partiallyIssuedRequests,
        issuedRequests,
        todaysInward,
        todaysInwardCount,
        todaysOutward,
        todaysOutwardCount,
      },
      teamTotals,
      stockByProgram,
      movementChartData,
      recentInward,
      recentOutward,
      recentTransfers,
      lowStockItems,
      recentRequests,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Get recent transactions feed (ADMIN / FLA only)
// @route   GET /api/dashboard/recent-transactions
// @access  Private (ADMIN, FLA)
const getRecentTransactions = async (req, res, next) => {
  try {
    const transactions = await StockTransaction.find()
      .sort({ transactionDate: -1 })
      .limit(10)
      .populate('processedBy', 'name email');

    res.json({
      success: true,
      transactions,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getDashboardSummary,
  getRecentTransactions,
};
