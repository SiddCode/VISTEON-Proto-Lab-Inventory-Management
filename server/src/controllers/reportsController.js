const stockTransactionRepository = require('../repositories/stockTransactionRepository');
const { getTeamInventoryTotals } = require('../repositories/teamInventoryRepository');
const { TRANSACTION_TYPES, PREDEFINED_PROGRAMS, INVENTORY_TEAMS } = require('../config/constants');
const { formatIstDateTime, getTodayISTDateString } = require('../utils/dateTime');

// @desc    Get outward transactions report with filters & metrics
// @route   GET /api/reports/outward
// @access  Private
const getOutwardReport = async (req, res, next) => {
  try {
    const {
      q,
      program,
      recipient,
      startDate,
      endDate,
      sortBy = 'transactionDate',
      sortOrder = 'desc',
      page = 1,
      limit = 15,
    } = req.query;

    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 15;

    const {
      transactions,
      totalCount,
      totalQuantityIssued,
      distinctPartsCount,
      distinctRecipients,
    } = await stockTransactionRepository.getOutwardReportData({
      q,
      program,
      recipient,
      startDate,
      endDate,
      sortBy,
      sortOrder,
      page: pageNum,
      limit: limitNum,
      exportAll: false,
    });

    res.json({
      success: true,
      transactions,
      summary: {
        totalTransactions: totalCount,
        totalQuantityIssued,
        distinctPartsCount,
      },
      pagination: {
        totalItems: totalCount,
        totalPages: Math.ceil(totalCount / limitNum) || 1,
        currentPage: pageNum,
        limit: limitNum,
      },
      filters: {
        availablePrograms: PREDEFINED_PROGRAMS,
        availableRecipients: distinctRecipients,
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Export outward report to CSV
// @route   GET /api/reports/outward/export
// @access  Private
const exportOutwardCsv = async (req, res, next) => {
  try {
    const { q, program, recipient, startDate, endDate } = req.query;
    const { transactions } = await stockTransactionRepository.getOutwardReportData({
      q,
      program,
      recipient,
      startDate,
      endDate,
      sortBy: 'transactionDate',
      sortOrder: 'desc',
      exportAll: true,
    });

    // Build CSV Headers
    const headers = [
      'Transaction ID',
      'Outward Date & Time',
      'Part Number',
      'MPN',
      'Tracking ID',
      'Program',
      'Outward Quantity',
      'Storage Box Location',
      'Recipient / Destination',
      'Supplier Name',
      'Supplier Location',
      'Reference Number',
      'Processed By',
      'Remarks',
    ];

    const escapeCsv = (val) => {
      if (val === null || val === undefined) return '""';
      const str = String(val).replace(/"/g, '""');
      return `"${str}"`;
    };

    const rows = transactions.map((t) => [
      escapeCsv(t.transactionId),
      escapeCsv(formatIstDateTime(t.transactionDate)),
      escapeCsv(t.partNumber),
      escapeCsv(t.mpn),
      escapeCsv(t.trackingId),
      escapeCsv(t.program),
      t.quantity,
      escapeCsv(t.storageBox),
      escapeCsv(t.recipient || 'N/A'),
      escapeCsv(t.supplierName || ''),
      escapeCsv(t.supplierLocation || ''),
      escapeCsv(t.referenceNumber || 'N/A'),
      escapeCsv(t.processedByName || (t.processedBy ? t.processedBy.name : 'System')),
      escapeCsv(t.remarks || ''),
    ]);

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');

    const filename = `Visteon_Outward_Report_${getTodayISTDateString()}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.status(200).send(csvContent);
  } catch (err) {
    next(err);
  }
};

// @desc    Get categorized movement & transfer report distinguishing inward receipts, FLA issues/transfers, team receipts, and returns without double counting
// @route   GET /api/reports/transfers
// @access  Private (ADMIN, FLA)
const getTransferAndCategoryReport = async (req, res, next) => {
  try {
    const {
      category = 'ALL', // ALL | FLA_INWARD | FLA_ISSUES | TEAM_RECEIPTS | TEAM_RETURNS
      team = 'ALL',
      q = '',
      startDate,
      endDate,
      page = 1,
      limit = 20,
    } = req.query;

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const safeTeam = team && team !== 'ALL' && INVENTORY_TEAMS.includes(team) ? team : 'ALL';

    const [{ transactions, totalItems, categoryBreakdownRows }, stockTotalsResult] = await Promise.all([
      stockTransactionRepository.getTransferReportData({
        category,
        team: safeTeam,
        q,
        startDate,
        endDate,
        page: pageNum,
        limit: limitNum,
      }),
      getTeamInventoryTotals(),
    ]);

    const categorySummary = {
      flaInwardReceipts: { units: 0, count: 0 },
      flaDirectOutward: { units: 0, count: 0 },
      flaTransfersToTeams: { units: 0, count: 0 },
      teamReceipts: { units: 0, count: 0 },
      teamReturnsToFla: { units: 0, count: 0 },
    };

    categoryBreakdownRows.forEach((b) => {
      const t = b.type;
      const units = Number(b.units || 0);
      const count = Number(b.cnt || 0);
      const hasSrc = Boolean(b.has_src);
      const hasDst = Boolean(b.has_dst);

      if (t === TRANSACTION_TYPES.INWARD && !hasSrc) {
        categorySummary.flaInwardReceipts.units += units;
        categorySummary.flaInwardReceipts.count += count;
      } else if (t === TRANSACTION_TYPES.OUTWARD && !hasDst) {
        categorySummary.flaDirectOutward.units += units;
        categorySummary.flaDirectOutward.count += count;
      } else if (t === TRANSACTION_TYPES.OUTWARD && hasDst) {
        categorySummary.flaTransfersToTeams.units += units;
        categorySummary.flaTransfersToTeams.count += count;
      } else if (t === TRANSACTION_TYPES.TRANSFER_IN) {
        categorySummary.teamReceipts.units += units;
        categorySummary.teamReceipts.count += count;
      } else if (t === TRANSACTION_TYPES.TEAM_RETURN) {
        categorySummary.teamReturnsToFla.units += units;
        categorySummary.teamReturnsToFla.count += count;
      }
    });

    res.json({
      success: true,
      transactions,
      categorySummary,
      consolidatedStock: stockTotalsResult,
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

module.exports = {
  getOutwardReport,
  exportOutwardCsv,
  getTransferAndCategoryReport,
};
