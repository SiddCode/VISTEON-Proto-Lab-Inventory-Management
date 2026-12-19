import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { issueHistoryService } from '../../services/issueHistoryService';
import EmptyState from '../common/EmptyState';
import Pagination from '../common/Pagination';
import { SkeletonRow } from '../common/LoadingSpinner';
import IssueDetailsModal from './IssueDetailsModal';
import {
  TABLE_SCROLL_CONTAINER,
  TH_FROZEN_PART,
  TH_FROZEN_ACTIONS,
  TH_STICKY_TOP,
  TD_FROZEN_PART,
  TD_FROZEN_ACTIONS,
} from '../../utils/tableSticky';
import {
  Sparkles,
  History,
  Eye,
  Search,
  RefreshCw,
  ArrowRight,
  Clock,
} from 'lucide-react';

export default function RecentlyIssuedSection({ teamFilter = null, refreshTrigger = 0, isProto = false }) {
  const navigate = useNavigate();

  const [issues, setIssues] = useState([]);
  const [loading, setLoading] = useState(true);
  const [partFilter, setPartFilter] = useState('');
  const [issueIdFilter, setIssueIdFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [pagination, setPagination] = useState({ totalItems: 0, totalPages: 1, limit: 10 });

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [selectedIssue, setSelectedIssue] = useState(null);

  const fetchRecentlyIssued = async (pageOverride = null) => {
    setLoading(true);
    try {
      const targetPage = pageOverride ?? currentPage;
      const params = { page: targetPage, limit: pageLimit };
      if (teamFilter) params.team = teamFilter;
      if (partFilter.trim()) params.partNumber = partFilter.trim();
      if (issueIdFilter.trim()) params.issueId = issueIdFilter.trim();
      if (fromDate) params.fromDate = fromDate;
      if (toDate) params.toDate = toDate;

      const res = await issueHistoryService.getIssueHistory(params);
      if (res.success) {
        setIssues(res.issues || []);
        setPagination(res.pagination || { totalItems: 0, totalPages: 1, currentPage: targetPage, limit: pageLimit });
      }
    } catch (err) {
      console.error('Failed to load recently issued components:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRecentlyIssued();
  }, [teamFilter, currentPage, pageLimit, fromDate, toDate, refreshTrigger]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setCurrentPage(1);
      fetchRecentlyIssued(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [partFilter, issueIdFilter]);

  const handleViewDetails = async (item) => {
    setSelectedIssue(item);
    setDetailsOpen(true);
    try {
      const res = await issueHistoryService.getIssueHistoryById(item._id);
      if (res.success && res.issue) {
        setSelectedIssue(res.issue);
      }
    } catch {
      // Keep list snapshot if refresh fails
    }
  };

  const clearFilters = () => {
    setPartFilter('');
    setIssueIdFilter('');
    setFromDate('');
    setToDate('');
  };

  return (
    <div className="bg-white rounded-2xl border-2 border-[#F58220]/30 shadow-xs overflow-hidden">
      {/* Banner Header */}
      <div className="bg-[#20252B] text-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Sparkles className="w-5 h-5 text-[#F58220]" />
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm sm:text-base font-black tracking-tight">
                Recently Issued Components
              </h3>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#F58220] text-white">
                {issues.length} Latest
              </span>
            </div>
            <p className="text-[11px] text-gray-300">
              Separate incoming issue log showing previously existing stock vs. newly issued quantities (IST timestamps).
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={fetchRecentlyIssued}
            className="p-1.5 text-gray-300 hover:text-white bg-white/10 hover:bg-white/20 rounded-lg"
            title="Refresh Recently Issued"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => navigate('/issue-history')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-[#F58220] hover:bg-[#DF7215] text-white transition-colors"
          >
            <History className="w-3.5 h-3.5" />
            Full Issue History
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Filters Row */}
      <div className="p-3.5 bg-gray-50 border-b border-gray-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-center text-xs">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
          <input
            type="text"
            value={partFilter}
            onChange={(e) => setPartFilter(e.target.value)}
            placeholder="Filter Part Number..."
            className="w-full pl-8 pr-2.5 py-1.5 bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
          />
        </div>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
          <input
            type="text"
            value={issueIdFilter}
            onChange={(e) => setIssueIdFilter(e.target.value)}
            placeholder="Filter Issue ID (TRF-...)"
            className="w-full pl-8 pr-2.5 py-1.5 bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
          />
        </div>
        <input
          type="date"
          value={fromDate}
          onChange={(e) => setFromDate(e.target.value)}
          aria-label="Issue From Date"
          title="Issue From Date"
          className="w-full px-2.5 py-1.5 bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
        />
        <input
          type="date"
          value={toDate}
          onChange={(e) => setToDate(e.target.value)}
          aria-label="Issue To Date"
          title="Issue To Date"
          className="w-full px-2.5 py-1.5 bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
        />
        {(partFilter || issueIdFilter || fromDate || toDate) ? (
          <button
            type="button"
            onClick={clearFilters}
            className="px-3 py-1.5 font-bold text-[#C96311] bg-orange-50 hover:bg-orange-100 border border-orange-200 rounded-lg"
          >
            Reset Issue Filters
          </button>
        ) : (
          <div className="text-[11px] text-gray-500 flex items-center gap-1 px-1">
            <Clock className="w-3.5 h-3.5 text-[#F58220]" />
            Times shown in IST (UTC+5:30)
          </div>
        )}
      </div>

      {/* Recently Issued Table */}
      <div className={TABLE_SCROLL_CONTAINER}>
        <table className="w-full text-left text-xs whitespace-nowrap">
          <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
            <tr>
              <th className={`${TH_FROZEN_PART} py-2.5 px-3`}>Part Number</th>
              <th className={`${TH_FROZEN_ACTIONS} py-2.5 px-3 text-center`}>Actions</th>
              <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-right text-emerald-700`}>Total Stock</th>
              <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-right text-[#C96311]`}>Newly Issued</th>
              <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-right`}>Previously Existing Stock</th>
              <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Rack / {(isProto || teamFilter === 'WIP_PROTO') ? 'Bin' : 'Pin'}</th>
              <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Issue Date &amp; Time (IST)</th>
              <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Issue ID</th>
              <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Issued By</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {loading ? (
              Array.from({ length: 3 }).map((_, i) => <SkeletonRow key={i} cols={9} />)
            ) : issues.length === 0 ? (
              <tr>
                <td colSpan={9}>
                  <EmptyState
                    title="No Recently Issued Components"
                    description="Components newly issued by FLA to your team will appear here separately with exact timestamps."
                  />
                </td>
              </tr>
            ) : (
              issues.map((iss) => {
                const isPendingLoc =
                  iss.locationStatus === 'LOCATION_PENDING' ||
                  !iss.rack ||
                  iss.rack === 'Location Pending';
                return (
                  <tr key={iss._id} className="group hover:bg-orange-50/30 transition-colors">
                    <td className={`${TD_FROZEN_PART} bg-white group-hover:bg-[#FFF8F1] py-2.5 px-3`}>
                      <div className="font-bold text-[#20252B] truncate" title={iss.partNumber}>{iss.partNumber}</div>
                      <div className="font-mono text-[10px] text-gray-500 truncate">
                        {iss.mpn} · {iss.trackingId}
                      </div>
                    </td>
                    <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-[#FFF8F1] py-2.5 px-3 text-center`}>
                      <button
                        type="button"
                        onClick={() => handleViewDetails(iss)}
                        className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-bold bg-gray-100 hover:bg-gray-200 text-[#20252B]"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">View Details</span>
                        <span className="sm:hidden">View</span>
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-black text-sm text-emerald-700">
                      {iss.totalStockAfterIssue}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-black text-sm text-[#F58220]">
                      +{iss.quantityIssued}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-gray-700">
                      {iss.previouslyExistingStock}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">
                      {isPendingLoc ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-300">
                          Location Pending
                        </span>
                      ) : (
                        <span className="font-semibold text-emerald-800">
                          {iss.rack} / {iss.pin}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-[#20252B]">{iss.issueDateIst}</div>
                      <div className="font-mono text-[10px] text-gray-500">{iss.issueTimeIst}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-mono font-bold text-[#F58220]">{iss.issueId}</div>
                      {iss.requestId && (
                        <div className="font-mono text-[10px] text-gray-500">{iss.requestId}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-gray-700">{iss.issuedByName}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        currentPage={pagination.currentPage || currentPage}
        totalPages={pagination.totalPages || 1}
        totalItems={pagination.totalItems || 0}
        limit={pagination.limit || pageLimit}
        onPageChange={(p) => setCurrentPage(p)}
        onLimitChange={(newLimit) => {
          setPageLimit(newLimit);
          setCurrentPage(1);
        }}
      />

      <IssueDetailsModal
        isOpen={detailsOpen}
        onClose={() => {
          setDetailsOpen(false);
          setSelectedIssue(null);
        }}
        issue={selectedIssue}
      />
    </div>
  );
}
