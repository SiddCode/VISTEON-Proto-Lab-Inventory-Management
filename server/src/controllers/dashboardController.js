const inventoryRepository = require('../repositories/inventoryRepository');
const teamInventoryRepository = require('../repositories/teamInventoryRepository');
const stockTransactionRepository = require('../repositories/stockTransactionRepository');
const requestRepository = require('../repositories/requestRepository');
const settingsRepository = require('../repositories/settingsRepository');
const {
  TRANSACTION_TYPES,
  WIP_ROLES,
  ROLE_TO_TEAM,
  DEFAULT_PROGRAM,
  PREDEFINED_PROGRAMS,
} = require('../config/constants');
const { mergeKnownPrograms } = require('../utils/programHelper');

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
        { myInventoryTotal, myInventorySkus },
        invMetrics,
        reqMetrics,
        { myRecentReceipts, myRecentTransactions },
      ] = await Promise.all([
        teamInventoryRepository.getWipDashboardInventoryStats(role),
        inventoryRepository.getDashboardInventoryMetrics(),
        requestRepository.getWipRequestCounts(userTeam),
        stockTransactionRepository.getWipRecentTransactions(role),
      ]);

      return res.json({
        success: true,
        role,
        team: userTeam,
        kpis: {
          myInventoryTotal,
          myInventorySkus,
          availableComponents: invMetrics.inStockRecordsCount,
          myPendingRequests: reqMetrics.myPendingRequests,
          myAcceptedRequests: reqMetrics.myAcceptedRequests,
          myPartiallyIssuedRequests: reqMetrics.myPartiallyIssuedRequests,
          myCompletedRequests: reqMetrics.myCompletedRequests,
        },
        myRecentReceipts,
        myRecentTransactions,
        myRecentRequests: reqMetrics.myRecentRequests,
      });
    }

    // -------------------------------------------------------------------------
    // ADMIN & FLA Shared Inventory + Team Balances + Request KPIs
    // -------------------------------------------------------------------------
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
    sevenDaysAgo.setHours(0, 0, 0, 0);

    const [
      invMetrics,
      reqMetrics,
      txnMetrics,
      { totals: teamTotals, consolidatedTotalUnits },
      flaBalances,
      settingsDoc,
    ] = await Promise.all([
      inventoryRepository.getDashboardInventoryMetrics(),
      requestRepository.getAdminRequestDashboardMetrics(),
      stockTransactionRepository.getAdminDashboardTransactionMetrics(startOfToday, sevenDaysAgo),
      teamInventoryRepository.getTeamInventoryTotals(),
      teamInventoryRepository.findBalancesByTeam('FLA'),
      settingsRepository.getSettings(),
    ]);

    const flaCentralStock = teamTotals.FLA.totalUnits;
    const protoStock = teamTotals.WIP_PROTO.totalUnits;
    const vipraStock = teamTotals.WIP_VIPRA.totalUnits;
    const warrantyStock = teamTotals.WIP_WARRANTY.totalUnits;

    // Aggregate FLA Central physical stock per program cleanly (never mixing WIP balances or transfer transactions)
    const flaBalanceMap = new Map(
      flaBalances.map((b) => [String(b.inventoryRecord), b.availableQuantity || 0])
    );
    const knownPrograms = [
      DEFAULT_PROGRAM,
      ...mergeKnownPrograms(
        PREDEFINED_PROGRAMS,
        settingsDoc?.allowedPrograms || [],
        invMetrics.activeMasterParts.map((r) => r.program || DEFAULT_PROGRAM)
      ),
    ];
    const programMap = {};
    for (const prog of knownPrograms) {
      programMap[prog] = { _id: prog, totalQuantity: 0, partCount: 0 };
    }
    for (const rec of invMetrics.activeMasterParts) {
      const prog = rec.program || DEFAULT_PROGRAM;
      if (!programMap[prog]) programMap[prog] = { _id: prog, totalQuantity: 0, partCount: 0 };
      const flaQty = flaBalanceMap.has(String(rec._id))
        ? flaBalanceMap.get(String(rec._id))
        : (rec.availableQuantity || 0);
      programMap[prog].partCount += 1;
      programMap[prog].totalQuantity += flaQty;
    }
    const stockByProgram = Object.values(programMap).sort((a, b) => {
      if (b.totalQuantity !== a.totalQuantity) return b.totalQuantity - a.totalQuantity;
      return String(a._id).localeCompare(String(b._id));
    });

    const chartMap = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().split('T')[0];
      const displayStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      chartMap[dateStr] = { date: dateStr, displayDate: displayStr, inward: 0, outward: 0 };
    }

    txnMetrics.trendsRows.forEach((item) => {
      const dateKey = item.dt;
      if (chartMap[dateKey]) {
        if (item.type === TRANSACTION_TYPES.INWARD) {
          chartMap[dateKey].inward += Number(item.total_qty || 0);
        } else if (item.type === TRANSACTION_TYPES.OUTWARD) {
          chartMap[dateKey].outward += Number(item.total_qty || 0);
        }
      }
    });

    const movementChartData = Object.values(chartMap);

    res.json({
      success: true,
      role,
      team: userTeam,
      kpis: {
        inventoryRecords: invMetrics.inventoryRecordsCount,
        uniquePartNumbers: invMetrics.uniquePartNumbersCount,
        totalQuantity: flaCentralStock,
        totalCompanyStock: consolidatedTotalUnits,
        flaCentralStock,
        protoStock,
        vipraStock,
        warrantyStock,
        storageBoxes: invMetrics.uniqueBoxesCount,
        lowStockCount: invMetrics.lowStockCount,
        zeroStockCount: invMetrics.zeroStockCount,
        pendingRequests: reqMetrics.pendingRequests,
        acceptedRequests: reqMetrics.acceptedRequests,
        awaitingIssueRequests: reqMetrics.acceptedRequests + reqMetrics.partiallyIssuedRequests,
        issuedRequests: reqMetrics.issuedRequests,
        todaysInward: txnMetrics.todaysInward,
        todaysInwardCount: txnMetrics.todaysInwardCount,
        todaysOutward: txnMetrics.todaysOutward,
        todaysOutwardCount: txnMetrics.todaysOutwardCount,
      },
      teamTotals,
      stockByProgram,
      movementChartData,
      recentInward: txnMetrics.recentInward,
      recentOutward: txnMetrics.recentOutward,
      recentTransfers: txnMetrics.recentTransfers,
      lowStockItems: invMetrics.lowStockItems,
      recentRequests: reqMetrics.recentRequests,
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
    const transactions = await stockTransactionRepository.getRecentTransactionsFeed(10);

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
