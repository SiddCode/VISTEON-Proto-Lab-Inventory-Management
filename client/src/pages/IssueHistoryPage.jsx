import React, { useState, useEffect } from 'react';
import { issueHistoryService } from '../services/issueHistoryService';
import { useAuth } from '../context/AuthContext';
import { TeamBadge } from '../components/common/Badge';
import Pagination from '../components/common/Pagination';
import EmptyState from '../components/common/EmptyState';
import { SkeletonRow } from '../components/common/LoadingSpinner';
import IssueDetailsModal from '../components/inventory/IssueDetailsModal';
import {
  TABLE_SCROLL_CONTAINER,
  TH_FROZEN_PART,
  TH_FROZEN_ACTIONS,
  TH_STICKY_TOP,
  TD_FROZEN_PART,
  TD_FROZEN_ACTIONS,
} from '../utils/tableSticky';
import {
  History,
  Search,
  RefreshCw,
  Eye,
  Clock,
} from 'lucide-react';

const WIP_ROLES = ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'];

export default function IssueHistoryPage() {
  const { user } = useAuth();
  const isWip = WIP_ROLES.includes(user?.role);

  const [issues, setIssues] = useState([]);
  const [summary, setSummary] = useState({ totalIssues: 0, totalQuantityIssued: 0 });
  const [loading, setLoading] = useState(true);

  const [searchQuery, setSearchQuery] = useState('');
  const [teamFilter, setTeamFilter] = useState('ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [pagination, setPagination] = useState({ totalPages: 1, totalItems: 0, limit: 10 });

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [selectedIssue, setSelectedIssue] = useState(null);

  const fetchHistory = async () => {
    setLoading(true);
    try {
      const params = { page: currentPage, limit: pageLimit };
      if (searchQuery.trim()) params.q = searchQuery.trim();
      if (!isWip && teamFilter !== 'ALL') params.team = teamFilter;
      if (fromDate) params.fromDate = fromDate;
      if (toDate) params.toDate = toDate;

      const res = await issueHistoryService.getIssueHistory(params);
      if (res.success) {
        setIssues(res.issues || []);
        setSummary(res.summary || { totalIssues: 0, totalQuantityIssued: 0 });
        setPagination(res.pagination || { totalPages: 1, totalItems: 0, limit: pageLimit });
      }
    } catch (err) {
      console.error('Failed to fetch issue history:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchHistory();
  }, [currentPage, pageLimit, teamFilter, fromDate, toDate]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setCurrentPage(1);
      fetchHistory();
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const handleViewDetails = async (item) => {
    setSelectedIssue(item);
    setDetailsOpen(true);
    try {
      const res = await issueHistoryService.getIssueHistoryById(item._id);
      if (res.success && res.issue) {
        setSelectedIssue(res.issue);
      }
    } catch {
      // Fallback to existing snapshot
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-gray-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <History className="w-6 h-6 text-[#F58220]" />
            <h2 className="text-xl sm:text-2xl font-black text-[#20252B] tracking-tight">
              Component Issue History
            </h2>
            <TeamBadge team={user?.team || user?.role} />
          </div>
          <p className="text-xs text-gray-500 mt-1">
            {isWip
              ? `Immutable log of every FLA-to-${user?.team || user?.role} issue with exact IST timestamps and assigned ${(user?.role === 'WIP_PROTO' || user?.team === 'WIP PROTO') ? 'Rack / Bin' : 'Rack / Pin'}.`
              : 'Complete cross-team audit log of all components issued from FLA Central Inventory to WIP PROTO, WIP VIPRA, and WIP WARRANTY.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <div className="px-3.5 py-2 rounded-xl bg-gray-50 border border-gray-200">
            <span className="text-gray-500 font-semibold mr-1.5">Records:</span>
            <span className="font-black text-[#20252B]">{summary.totalIssues}</span>
            <span className="text-gray-300 mx-2">|</span>
            <span className="text-gray-500 font-semibold mr-1.5">Total Qty Issued:</span>
            <span className="font-black text-[#F58220]">{summary.totalQuantityIssued} units</span>
          </div>

          <button
            type="button"
            onClick={fetchHistory}
            className="p-2 text-gray-500 hover:text-gray-700 bg-gray-50 hover:bg-gray-100 rounded-xl border border-gray-200"
            title="Refresh Issue History"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs space-y-3">
        <div className={`grid grid-cols-1 gap-3 ${isWip ? 'sm:grid-cols-4' : 'sm:grid-cols-5'}`}>
          <div className="sm:col-span-2 relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Issue ID, Part Number, MPN, Tracking ID, Barcode, Issued By..."
              className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
            />
          </div>

          {!isWip && (
            <select
              value={teamFilter}
              onChange={(e) => {
                setTeamFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
            >
              <option value="ALL">All Destination Teams</option>
              <option value="WIP_PROTO">WIP PROTO</option>
              <option value="WIP_VIPRA">WIP VIPRA</option>
              <option value="WIP_WARRANTY">WIP WARRANTY</option>
            </select>
          )}

          <input
            type="date"
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
              setCurrentPage(1);
            }}
            aria-label="From Date"
            className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
          />

          <input
            type="date"
            value={toDate}
            onChange={(e) => {
              setToDate(e.target.value);
              setCurrentPage(1);
            }}
            aria-label="To Date"
            className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
          />
        </div>

        {(searchQuery || (!isWip && teamFilter !== 'ALL') || fromDate || toDate) && (
          <div className="flex items-center justify-between pt-2 border-t border-gray-100 text-xs text-gray-500">
            <span className="flex items-center gap-1">
              <Clock className="w-3.5 h-3.5 text-[#F58220]" />
              Filtered in Indian Standard Time (IST)
            </span>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setTeamFilter('ALL');
                setFromDate('');
                setToDate('');
                setCurrentPage(1);
              }}
              className="text-[#F58220] hover:underline font-semibold"
            >
              Reset Filters
            </button>
          </div>
        )}
      </div>

      {/* Issue History Table */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
        <div className={TABLE_SCROLL_CONTAINER}>
          <table className="w-full text-left text-xs whitespace-nowrap">
            <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
              <tr>
                <th className={`${TH_FROZEN_PART} py-3 px-3`}>Part Number</th>
                <th className={`${TH_FROZEN_ACTIONS} py-3 px-3 text-center`}>Actions</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3 text-right`}>Quantity Issued</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Issued To</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Issue Date (IST)</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Issue Time (IST)</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Issue ID</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>From</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>{(user?.role === 'WIP_PROTO' || user?.team === 'WIP PROTO' || teamFilter === 'WIP_PROTO') ? 'Rack / Bin' : 'Rack / Pin'}</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Issued By</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Purpose / Remarks</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Tracking ID</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>MPN</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Barcode</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                Array.from({ length: 6 }).map((_, i) => <SkeletonRow key={i} cols={14} />)
              ) : issues.length === 0 ? (
                <tr>
                  <td colSpan={14}>
                    <EmptyState
                      title="No Component Issues Found"
                      description="Issued component records will appear here once FLA confirms physical issue."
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
                    <tr key={iss._id} className="group hover:bg-gray-50/70">
                      <td className={`${TD_FROZEN_PART} bg-white group-hover:bg-gray-50 py-3 px-3 font-bold text-[#20252B]`}>
                        <span className="block truncate" title={iss.partNumber}>{iss.partNumber}</span>
                      </td>
                      <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-gray-50 py-3 px-3 text-center`}>
                        <button
                          type="button"
                          onClick={() => handleViewDetails(iss)}
                          className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-bold bg-gray-100 hover:bg-gray-200 text-[#20252B]"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Details
                        </button>
                      </td>
                      <td className="py-3 px-3 text-right font-mono font-black text-sm text-[#F58220]">
                        {iss.quantityIssued}
                      </td>
                      <td className="py-3 px-3">
                        <TeamBadge team={iss.issuedToLabel || iss.issuedTo?.replace('_', ' ')} />
                      </td>
                      <td className="py-3 px-3 font-semibold text-[#20252B]">{iss.issueDateIst}</td>
                      <td className="py-3 px-3 font-mono text-gray-700">{iss.issueTimeIst}</td>
                      <td className="py-3 px-3 font-mono font-bold text-[#F58220]">
                        <div>{iss.issueId}</div>
                        {iss.requestId && (
                          <div className="text-[10px] text-gray-400">{iss.requestId}</div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-gray-600">{iss.from}</td>
                      <td className="py-3 px-3 font-mono">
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
                      <td className="py-3 px-3 text-gray-700">{iss.issuedByName}</td>
                      <td className="py-3 px-3 max-w-[200px] truncate text-gray-600" title={iss.purposeRemarks}>
                        {iss.purposeRemarks || '—'}
                      </td>
                      <td className="py-3 px-3 font-mono text-gray-700">{iss.trackingId}</td>
                      <td className="py-3 px-3 font-mono text-gray-600">{iss.mpn}</td>
                      <td className="py-3 px-3 font-mono text-gray-700">{iss.barcode || '—'}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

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
