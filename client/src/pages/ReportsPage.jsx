import React, { useState, useEffect } from 'react';
import { reportService } from '../services/reportService';
import { ProgramBadge, TransactionTypeBadge } from '../components/common/Badge';
import Pagination from '../components/common/Pagination';
import EmptyState from '../components/common/EmptyState';
import LoadingSpinner, { SkeletonRow } from '../components/common/LoadingSpinner';
import TransactionDetailsModal from '../components/reports/TransactionDetailsModal';
import { useNotification } from '../context/NotificationContext';
import { formatDateTimeIST, formatDateIST, formatTimeIST } from '../utils/dateTime';
import {
  TABLE_SCROLL_CONTAINER,
  TH_FROZEN_PART,
  TH_FROZEN_PART_ONLY,
  TH_FROZEN_ACTIONS,
  TH_STICKY_TOP,
  TD_FROZEN_PART,
  TD_FROZEN_PART_ONLY,
  TD_FROZEN_ACTIONS,
} from '../utils/tableSticky';
import {
  FileSpreadsheet,
  Download,
  Search,
  Filter,
  Calendar,
  Building,
  Eye,
  ArrowUpDown,
  RefreshCw,
  Hash,
  Boxes,
} from 'lucide-react';

export default function ReportsPage() {
  const { notifySuccess, notifyError } = useNotification();

  const [reportTab, setReportTab] = useState('OUTWARD'); // OUTWARD | TRANSFERS
  const [transferData, setTransferData] = useState(null);
  const [transferCategory, setTransferCategory] = useState('ALL');
  const [transferTeam, setTransferTeam] = useState('ALL');
  const [transferPage, setTransferPage] = useState(1);
  const [transferLimit, setTransferLimit] = useState(10);

  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState({ totalTransactions: 0, totalQuantityIssued: 0, distinctPartsCount: 0 });
  const [pagination, setPagination] = useState({ totalItems: 0, totalPages: 1, currentPage: 1, limit: 10 });

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [programFilter, setProgramFilter] = useState('ALL');
  const [recipientFilter, setRecipientFilter] = useState('ALL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [availablePrograms, setAvailablePrograms] = useState([]);
  const [availableRecipients, setAvailableRecipients] = useState([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [sortBy, setSortBy] = useState('transactionDate');
  const [sortOrder, setSortOrder] = useState('desc');
  const [exporting, setExporting] = useState(false);

  // Modal
  const [detailsModalOpen, setDetailsModalOpen] = useState(false);
  const [selectedTxn, setSelectedTxn] = useState(null);

  const fetchReports = async () => {
    setLoading(true);
    try {
      const params = {
        page: currentPage,
        limit: pageLimit,
        sortBy,
        sortOrder,
      };

      if (searchQuery.trim()) params.q = searchQuery.trim();
      if (programFilter !== 'ALL') params.program = programFilter;
      if (recipientFilter !== 'ALL') params.recipient = recipientFilter;
      if (startDate) params.startDate = startDate;
      if (endDate) params.endDate = endDate;

      const res = await reportService.getOutwardReport(params);
      if (res.success) {
        setTransactions(res.transactions || []);
        setSummary(res.summary || { totalTransactions: 0, totalQuantityIssued: 0, distinctPartsCount: 0 });
        setPagination(res.pagination || { totalItems: 0, totalPages: 1, currentPage: 1, limit: pageLimit });
        if (res.filters?.availablePrograms) setAvailablePrograms(res.filters.availablePrograms);
        if (res.filters?.availableRecipients) setAvailableRecipients(res.filters.availableRecipients);
      }
    } catch (err) {
      console.error('Failed to load outward reports:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchTransferReports = async () => {
    setLoading(true);
    try {
      const params = {
        page: transferPage,
        limit: transferLimit,
        category: transferCategory,
        team: transferTeam,
      };
      if (searchQuery.trim()) params.q = searchQuery.trim();
      if (startDate) params.startDate = startDate;
      if (endDate) params.endDate = endDate;

      const res = await reportService.getTransferReport(params);
      if (res.success) {
        setTransferData(res);
      }
    } catch (err) {
      console.error('Failed to load transfer reports:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (reportTab === 'OUTWARD') {
      fetchReports();
    } else {
      fetchTransferReports();
    }
  }, [reportTab, currentPage, pageLimit, programFilter, recipientFilter, startDate, endDate, sortBy, sortOrder, transferCategory, transferTeam, transferPage, transferLimit]);

  // Debounced search
  useEffect(() => {
    const timer = setTimeout(() => {
      if (reportTab === 'OUTWARD') {
        setCurrentPage(1);
        fetchReports();
      } else {
        setTransferPage(1);
        fetchTransferReports();
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const handleSort = (field) => {
    if (sortBy === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(field);
      setSortOrder('desc');
    }
  };

  const handleExportCsv = async () => {
    setExporting(true);
    try {
      const params = {};
      if (searchQuery.trim()) params.q = searchQuery.trim();
      if (programFilter !== 'ALL') params.program = programFilter;
      if (recipientFilter !== 'ALL') params.recipient = recipientFilter;
      if (startDate) params.startDate = startDate;
      if (endDate) params.endDate = endDate;

      await reportService.exportOutwardCsv(params);
      notifySuccess('Outward report CSV generated and downloaded successfully.');
    } catch (err) {
      notifyError('Failed to export CSV report.');
    } finally {
      setExporting(false);
    }
  };

  const handleClearFilters = () => {
    setSearchQuery('');
    setProgramFilter('ALL');
    setRecipientFilter('ALL');
    setStartDate('');
    setEndDate('');
    setCurrentPage(1);
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-gray-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl sm:text-2xl font-black text-[#20252B] tracking-tight">
              Outward Transactions Audit & Reports
            </h2>
            <span className="text-xs font-bold text-gray-500 bg-gray-100 px-2.5 py-0.5 rounded-full">
              Audit Ledger
            </span>
          </div>
          <p className="text-xs text-gray-500 mt-1">
            Historical component dispatch ledger, recipient tracking, and CSV audit export
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex rounded-xl bg-gray-100 p-1 border border-gray-200 text-xs font-bold">
            <button
              onClick={() => setReportTab('OUTWARD')}
              className={`px-3 py-1.5 rounded-lg transition-colors ${
                reportTab === 'OUTWARD' ? 'bg-[#20252B] text-white' : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              Outward Ledger
            </button>
            <button
              onClick={() => setReportTab('TRANSFERS')}
              className={`px-3 py-1.5 rounded-lg transition-colors ${
                reportTab === 'TRANSFERS' ? 'bg-[#20252B] text-white' : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              Team Transfers &amp; Consolidated Audit
            </button>
          </div>

          <button
            onClick={() => (reportTab === 'OUTWARD' ? fetchReports() : fetchTransferReports())}
            className="p-2 text-gray-500 hover:text-gray-700 bg-gray-50 hover:bg-gray-100 rounded-xl border border-gray-200 transition-colors"
            title="Refresh Ledger"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          {reportTab === 'OUTWARD' && (
            <button
              onClick={handleExportCsv}
              disabled={exporting || summary.totalTransactions === 0}
              className={`inline-flex items-center gap-2 px-5 py-2.5 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-xl shadow-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              <Download className="w-4 h-4" />
              {exporting ? 'Generating CSV...' : 'Export Filtered CSV'}
            </button>
          )}
        </div>
      </div>

      {reportTab === 'TRANSFERS' ? (
        <div className="space-y-6">
          {/* Category Breakdown + Consolidated Stock */}
          {transferData?.categorySummary && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
              <div className="p-3.5 bg-[#20252B] text-white rounded-xl">
                <span className="text-[10px] uppercase font-bold text-gray-400 block">Consolidated Stock</span>
                <span className="text-xl font-black">{transferData.consolidatedStock?.consolidatedTotalUnits ?? 0}</span>
                <span className="block text-[10px] text-[#F58220]">All 4 Teams (No Double Count)</span>
              </div>
              <div className="p-3.5 bg-white border border-gray-200 rounded-xl">
                <span className="text-[10px] uppercase font-bold text-emerald-700 block">FLA Inward Receipts</span>
                <span className="text-xl font-black text-[#20252B]">{transferData.categorySummary.flaInwardReceipts.units}</span>
                <span className="block text-[10px] text-gray-400">{transferData.categorySummary.flaInwardReceipts.count} txns</span>
              </div>
              <div className="p-3.5 bg-white border border-gray-200 rounded-xl">
                <span className="text-[10px] uppercase font-bold text-[#C96311] block">FLA Transfers to WIP</span>
                <span className="text-xl font-black text-[#20252B]">{transferData.categorySummary.flaTransfersToTeams.units}</span>
                <span className="block text-[10px] text-gray-400">{transferData.categorySummary.flaTransfersToTeams.count} issues</span>
              </div>
              <div className="p-3.5 bg-white border border-gray-200 rounded-xl">
                <span className="text-[10px] uppercase font-bold text-blue-700 block">Team Inward Transfers</span>
                <span className="text-xl font-black text-[#20252B]">{transferData.categorySummary.teamReceipts.units}</span>
                <span className="block text-[10px] text-gray-400">{transferData.categorySummary.teamReceipts.count} inward transfers</span>
              </div>
              <div className="p-3.5 bg-white border border-gray-200 rounded-xl">
                <span className="text-[10px] uppercase font-bold text-purple-700 block">Team Outward Returns</span>
                <span className="text-xl font-black text-[#20252B]">{transferData.categorySummary.teamReturnsToFla.units}</span>
                <span className="block text-[10px] text-gray-400">{transferData.categorySummary.teamReturnsToFla.count} outward returns</span>
              </div>
              <div className="p-3.5 bg-white border border-gray-200 rounded-xl">
                <span className="text-[10px] uppercase font-bold text-gray-500 block">Direct Outward</span>
                <span className="text-xl font-black text-[#20252B]">{transferData.categorySummary.flaDirectOutward.units}</span>
                <span className="block text-[10px] text-gray-400">{transferData.categorySummary.flaDirectOutward.count} dispatches</span>
              </div>
            </div>
          )}

          {/* Filters */}
          <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Transfer ID, Request ID, Part No..."
                className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg"
              />
            </div>
            <select
              value={transferCategory}
              onChange={(e) => {
                setTransferCategory(e.target.value);
                setTransferPage(1);
              }}
              className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg"
            >
              <option value="ALL">All Movement Categories</option>
              <option value="FLA_INWARD">FLA Inward Receipts</option>
              <option value="FLA_ISSUES">FLA Outward Issues</option>
              <option value="TEAM_RECEIPTS">Team Inward Transfers (INWARD)</option>
              <option value="TEAM_RETURNS">Team Outward Returns (OUTWARD)</option>
            </select>
            <select
              value={transferTeam}
              onChange={(e) => {
                setTransferTeam(e.target.value);
                setTransferPage(1);
              }}
              className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg"
            >
              <option value="ALL">All Teams</option>
              <option value="FLA">FLA Central</option>
              <option value="WIP_PROTO">WIP PROTO</option>
              <option value="WIP_VIPRA">WIP VIPRA</option>
              <option value="WIP_WARRANTY">WIP WARRANTY</option>
              <option value="FG_STORE">FG Store</option>
            </select>
          </div>

          <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
            <div className={TABLE_SCROLL_CONTAINER}>
              <table className="w-full text-left text-xs whitespace-nowrap">
                <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className={`${TH_FROZEN_PART_ONLY} py-3 px-4`}>Part Number</th>
                    <th className={`${TH_STICKY_TOP} py-3 px-4 text-right`}>Qty</th>
                    <th className={`${TH_STICKY_TOP} py-3 px-4`}>Category</th>
                    <th className={`${TH_STICKY_TOP} py-3 px-4`}>Source &rarr; Destination</th>
                    <th className={`${TH_STICKY_TOP} py-3 px-4`}>Request ID</th>
                    <th className={`${TH_STICKY_TOP} py-3 px-4`}>Transfer / TXN ID</th>
                    <th className={`${TH_STICKY_TOP} py-3 px-4`}>Processed By</th>
                    <th className={`${TH_STICKY_TOP} py-3 px-4`}>Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {loading ? (
                    <SkeletonRow cols={8} />
                  ) : !transferData?.transactions?.length ? (
                    <tr>
                      <td colSpan={8}><EmptyState title="No Transfer Movements Found" description="Adjust filters above." /></td>
                    </tr>
                  ) : (
                    transferData.transactions.map((tx) => (
                      <tr key={tx._id} className="group hover:bg-gray-50/70">
                        <td className={`${TD_FROZEN_PART_ONLY} bg-white group-hover:bg-gray-50 py-3 px-4 font-bold text-[#20252B]`}>
                          <span className="block truncate" title={tx.partNumber}>{tx.partNumber}</span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-black">{tx.quantity}</td>
                        <td className="py-3 px-4"><TransactionTypeBadge type={tx.type} /></td>
                        <td className="py-3 px-4 font-mono text-gray-700">
                          {tx.sourceTeam || 'EXTERNAL'} &rarr; {tx.destinationTeam || tx.recipient || 'EXTERNAL'}
                        </td>
                        <td className="py-3 px-4 font-mono text-[#F58220] font-bold">{tx.requestId || '—'}</td>
                        <td className="py-3 px-4 font-mono font-bold text-[#20252B]">
                          {tx.transferId || tx.transactionId}
                          <span className="block text-[10px] text-gray-400">{tx.transactionId}</span>
                        </td>
                        <td className="py-3 px-4 text-gray-600">{tx.processedByName}</td>
                        <td className="py-3 px-4 text-gray-600">{formatDateTimeIST(tx.transactionDate)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <Pagination
              currentPage={transferData?.pagination?.currentPage || transferPage}
              totalPages={transferData?.pagination?.totalPages || 1}
              totalItems={transferData?.pagination?.totalItems || 0}
              limit={transferData?.pagination?.limit || transferLimit}
              onPageChange={(page) => setTransferPage(page)}
              onLimitChange={(newLimit) => {
                setTransferLimit(newLimit);
                setTransferPage(1);
              }}
            />
          </div>
        </div>
      ) : (
        <>

      {/* Summary KPI Badges for Active Filter */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider block">
              Matching Outward Dispatches
            </span>
            <span className="text-2xl font-black text-[#20252B]">
              {summary.totalTransactions.toLocaleString()}
            </span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-gray-100 flex items-center justify-center text-gray-700 font-bold">
            <Hash className="w-5 h-5 text-[#F58220]" />
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider block">
              Total Quantity Issued
            </span>
            <span className="text-2xl font-black text-[#F58220]">
              {summary.totalQuantityIssued.toLocaleString()}{' '}
              <span className="text-xs font-normal text-gray-500">units</span>
            </span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-[#FFF3E8] flex items-center justify-center text-[#F58220] font-bold">
            <Boxes className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider block">
              Distinct Parts Dispatched
            </span>
            <span className="text-2xl font-black text-emerald-600">
              {summary.distinctPartsCount.toLocaleString()}
            </span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-50 flex items-center justify-center text-emerald-600 font-bold">
            <Building className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Filter and Date Range Bar */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {/* Search Input */}
          <div className="lg:col-span-2 relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Txn ID, Part No, MPN, Tracking ID, Ref..."
              className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white transition-all placeholder:text-gray-400"
            />
          </div>

          {/* Program Filter */}
          <div>
            <select
              value={programFilter}
              onChange={(e) => {
                setProgramFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            >
              <option value="ALL">All Programs</option>
              {availablePrograms.map((prog) => (
                <option key={prog} value={prog}>
                  {prog}
                </option>
              ))}
            </select>
          </div>

          {/* Date Range: From */}
          <div className="relative">
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value);
                setCurrentPage(1);
              }}
              title="Start Date"
              className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            />
          </div>

          {/* Date Range: To */}
          <div className="relative">
            <input
              type="date"
              value={endDate}
              onChange={(e) => {
                setEndDate(e.target.value);
                setCurrentPage(1);
              }}
              title="End Date"
              className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            />
          </div>
        </div>

        {/* Clear Filters Indicator */}
        {(searchQuery || programFilter !== 'ALL' || recipientFilter !== 'ALL' || startDate || endDate) && (
          <div className="flex items-center justify-between pt-2 border-t border-gray-100 text-xs text-gray-500">
            <span>Filtered report view active ({summary.totalTransactions} matching transactions)</span>
            <button
              onClick={handleClearFilters}
              className="text-[#F58220] hover:underline font-semibold"
            >
              Reset all filters
            </button>
          </div>
        )}
      </div>

      {/* Outward Transactions Audit Table */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
        <div className={TABLE_SCROLL_CONTAINER}>
          <table className="w-full text-left text-xs sm:text-sm whitespace-nowrap">
            <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[11px]">
              <tr>
                <th className={`${TH_FROZEN_PART} py-3.5 px-4`}>Part Number</th>
                <th className={`${TH_FROZEN_ACTIONS} py-3.5 px-3 sm:px-4 text-center`}>Actions</th>
                <th
                  onClick={() => handleSort('quantity')}
                  className={`${TH_STICKY_TOP} py-3.5 px-4 text-right cursor-pointer hover:bg-gray-100 transition-colors`}
                >
                  <div className="flex items-center justify-end gap-1.5">
                    Outward Qty
                    <ArrowUpDown className="w-3.5 h-3.5 text-gray-400" />
                  </div>
                </th>
                <th className={`${TH_STICKY_TOP} py-3.5 px-4`}>Program</th>
                <th className={`${TH_STICKY_TOP} py-3.5 px-4`}>Recipient / Destination</th>
                <th className={`${TH_STICKY_TOP} py-3.5 px-4`}>Supplier Details</th>
                <th
                  onClick={() => handleSort('transactionDate')}
                  className={`${TH_STICKY_TOP} py-3.5 px-4 cursor-pointer hover:bg-gray-100 transition-colors`}
                >
                  <div className="flex items-center gap-1.5">
                    Date & Time
                    <ArrowUpDown className="w-3.5 h-3.5 text-gray-400" />
                  </div>
                </th>
                <th className={`${TH_STICKY_TOP} py-3.5 px-4`}>Transaction ID</th>
                <th className={`${TH_STICKY_TOP} py-3.5 px-4`}>MPN</th>
                <th className={`${TH_STICKY_TOP} py-3.5 px-4`}>Tracking ID</th>
                <th className={`${TH_STICKY_TOP} py-3.5 px-4`}>Box at Issue</th>
                <th className={`${TH_STICKY_TOP} py-3.5 px-4`}>Reference</th>
                <th className={`${TH_STICKY_TOP} py-3.5 px-4`}>Processed By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <>
                  <SkeletonRow cols={12} />
                  <SkeletonRow cols={12} />
                  <SkeletonRow cols={12} />
                  <SkeletonRow cols={12} />
                </>
              ) : transactions.length === 0 ? (
                <tr>
                  <td colSpan={12} className="p-8">
                    <EmptyState
                      title="No outward transactions found"
                      description="No outward movements match your current search and filter selections."
                    />
                  </td>
                </tr>
              ) : (
                transactions.map((tx) => (
                  <tr key={tx._id} className="group hover:bg-gray-50/80 transition-colors">
                    {/* Col 1 Frozen: Part Number */}
                    <td className={`${TD_FROZEN_PART} bg-white group-hover:bg-gray-50 py-3.5 px-4 font-bold text-[#20252B]`}>
                      <span className="block truncate" title={tx.partNumber}>{tx.partNumber}</span>
                    </td>

                    {/* Col 2 Frozen: Audit Actions */}
                    <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-gray-50 py-3.5 px-3 sm:px-4 text-center`}>
                      <button
                        onClick={() => {
                          setSelectedTxn(tx);
                          setDetailsModalOpen(true);
                        }}
                        className="p-1.5 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition-colors"
                        title="View Full Transaction Audit"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                    </td>

                    {/* Outward Quantity */}
                    <td className="py-3.5 px-4 text-right font-extrabold text-[#F58220] text-sm">
                      -{tx.quantity}
                    </td>

                    {/* Program */}
                    <td className="py-3.5 px-4">
                      <ProgramBadge program={tx.program} />
                    </td>

                    {/* Recipient / Destination */}
                    <td className="py-3.5 px-4 text-gray-700 font-medium text-xs max-w-[160px] truncate">
                      {tx.recipient || 'General Dispatch'}
                    </td>

                    {/* Supplier Details */}
                    <td className="py-3.5 px-4 text-xs text-gray-600">
                      {tx.supplierName || tx.supplierLocation ? (
                        <div>
                          <div className="font-semibold text-gray-800">{tx.supplierName || '—'}</div>
                          {tx.supplierLocation && (
                            <div className="text-[10px] text-gray-500">{tx.supplierLocation}</div>
                          )}
                        </div>
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                    </td>

                    {/* Date and Time */}
                    <td className="py-3.5 px-4 text-gray-600 text-xs whitespace-nowrap">
                      {formatDateIST(tx.transactionDate)}{' '}
                      <span className="text-[10px] text-gray-400">
                        {formatTimeIST(tx.transactionDate, { includeSeconds: false })}
                      </span>
                    </td>

                    {/* Transaction ID */}
                    <td className="py-3.5 px-4 font-mono font-bold text-gray-900 text-xs">
                      {tx.transactionId}
                    </td>

                    {/* MPN */}
                    <td className="py-3.5 px-4 font-mono text-gray-600 text-xs">
                      {tx.mpn}
                    </td>

                    {/* Tracking ID */}
                    <td className="py-3.5 px-4 font-mono font-bold text-gray-800 text-xs">
                      {tx.trackingId}
                    </td>

                    {/* Storage Box at time of issue */}
                    <td className="py-3.5 px-4 font-mono text-xs font-semibold text-gray-700">
                      {tx.storageBox}
                    </td>

                    {/* Reference Number */}
                    <td className="py-3.5 px-4 font-mono text-gray-600 text-xs whitespace-nowrap">
                      {tx.referenceNumber || 'N/A'}
                    </td>

                    {/* Processed By */}
                    <td className="py-3.5 px-4 text-gray-600 text-xs whitespace-nowrap">
                      {tx.processedByName || tx.processedBy?.name || 'System'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <Pagination
          currentPage={pagination.currentPage || currentPage}
          totalPages={pagination.totalPages}
          totalItems={pagination.totalItems}
          limit={pagination.limit || pageLimit}
          onPageChange={(page) => setCurrentPage(page)}
          onLimitChange={(newLimit) => {
            setPageLimit(newLimit);
            setCurrentPage(1);
          }}
        />
      </div>
        </>
      )}

      {/* Transaction Details Modal */}
      <TransactionDetailsModal
        isOpen={detailsModalOpen}
        onClose={() => {
          setDetailsModalOpen(false);
          setSelectedTxn(null);
        }}
        transaction={selectedTxn}
      />
    </div>
  );
}
