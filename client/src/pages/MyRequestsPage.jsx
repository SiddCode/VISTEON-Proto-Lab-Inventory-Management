import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { requestService } from '../services/requestService';
import { useAuth } from '../context/AuthContext';
import { useNotification } from '../context/NotificationContext';
import { RequestStatusBadge, TeamBadge } from '../components/common/Badge';
import Pagination from '../components/common/Pagination';
import EmptyState from '../components/common/EmptyState';
import { SkeletonRow } from '../components/common/LoadingSpinner';
import RequestDetailsModal from '../components/requests/RequestDetailsModal';
import CancelRequestModal from '../components/requests/CancelRequestModal';
import {
  TABLE_SCROLL_CONTAINER,
  TH_FROZEN_PART,
  TH_FROZEN_ACTIONS,
  TH_STICKY_TOP,
  TD_FROZEN_PART,
  TD_FROZEN_ACTIONS,
} from '../utils/tableSticky';
import {
  FileCheck2,
  RefreshCw,
  Search,
  Eye,
  Ban,
  PackageCheck,
  Layers,
} from 'lucide-react';

export default function MyRequestsPage() {
  const { user } = useAuth();
  const { notifySuccess, notifyError } = useNotification();
  const navigate = useNavigate();

  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [pagination, setPagination] = useState({ totalPages: 1, totalItems: 0, limit: 10 });

  const [detailsModalOpen, setDetailsModalOpen] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState(null);
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelling, setCancelling] = useState(false);

  const fetchMyRequests = async () => {
    setLoading(true);
    try {
      const params = {
        page: currentPage,
        limit: pageLimit,
        status: statusFilter,
      };
      if (searchQuery.trim()) params.q = searchQuery.trim();
      const res = await requestService.getRequests(params);
      if (res.success) {
        setRequests(res.requests || []);
        setPagination(res.pagination || { totalPages: 1, totalItems: 0, limit: pageLimit });
      }
    } catch (err) {
      console.error('Failed to fetch team requests:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchMyRequests();
  }, [currentPage, pageLimit, statusFilter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setCurrentPage(1);
      fetchMyRequests();
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const isRequestCancellable = (reqItem) => {
    if (!reqItem || user?.role === 'FLA') return false;
    const isOwnerOrAdmin =
      user?.role === 'ADMIN' ||
      user?.team === reqItem.requestingTeam ||
      user?.role === reqItem.requestingTeam;
    if (!isOwnerOrAdmin) return false;
    const statusOk = reqItem.status === 'PENDING' || reqItem.status === 'ACCEPTED';
    const noIssuedQty =
      (reqItem.issuedQuantity || 0) === 0 &&
      !(reqItem.items || []).some((it) => (it.issuedQuantity || 0) > 0);
    return statusOk && noIssuedQty;
  };

  const handleOpenCancelModal = (reqItem) => {
    setCancelTarget(reqItem);
    setCancelModalOpen(true);
  };

  const handleConfirmCancel = async (cancellationReason) => {
    if (!cancelTarget || cancelling) return;
    setCancelling(true);
    try {
      const res = await requestService.cancelRequest(cancelTarget._id, {
        cancellationReason,
      });
      if (res.success) {
        notifySuccess(res.message);
        setCancelModalOpen(false);
        setCancelTarget(null);
        fetchMyRequests();
        window.dispatchEvent(new CustomEvent('visteon:notifications-updated'));
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Unable to cancel request.');
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-gray-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <FileCheck2 className="w-6 h-6 text-[#F58220]" />
            <h2 className="text-xl sm:text-2xl font-black text-[#20252B] tracking-tight">
              My Requests
            </h2>
            <TeamBadge team={user?.team || user?.role} />
          </div>
          <p className="text-xs text-gray-500 mt-1">
            Track status, issued quantities, FLA remarks, and rejection details for your team&apos;s component requests
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            onClick={fetchMyRequests}
            className="p-2 text-gray-500 hover:text-gray-700 bg-gray-50 hover:bg-gray-100 rounded-xl border border-gray-200"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            onClick={() => navigate('/availability')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-xl shadow-xs"
          >
            <PackageCheck className="w-4 h-4" />
            New Component Request
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="sm:col-span-2 relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by Request ID, Part Number, MPN..."
            className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setCurrentPage(1);
          }}
          className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
        >
          <option value="ALL">All Statuses</option>
          <option value="PENDING">Pending</option>
          <option value="ACCEPTED">Accepted</option>
          <option value="ISSUED">Issued</option>
          <option value="REJECTED">Rejected</option>
          <option value="CANCELLED">Cancelled</option>
        </select>
      </div>

      {/* My Requests Table */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
        <div className={TABLE_SCROLL_CONTAINER}>
          <table className="w-full text-left text-xs whitespace-nowrap">
            <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
              <tr>
                <th className={`${TH_FROZEN_PART} py-3 px-3`}>Part Number</th>
                <th className={`${TH_FROZEN_ACTIONS} py-3 px-2 sm:px-3 text-center`}>Actions</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Request ID</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3 text-right`}>Req Qty</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3 text-center`}>Overall Status</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3 text-right`}>Approved Qty</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3 text-right`}>Issued Qty</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Request Date</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Reason / Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => <SkeletonRow key={i} cols={9} />)
              ) : requests.length === 0 ? (
                <tr>
                  <td colSpan={9}>
                    <EmptyState
                      title="No Requests Submitted Yet"
                      description="Browse Availability Checker to add components to your request cart and submit to FLA."
                    />
                  </td>
                </tr>
              ) : (
                requests.map((r) => {
                  const lineItems = r.items && r.items.length > 0 ? r.items : [];
                  const rejectedLines = lineItems.filter((it) => it.status === 'REJECTED');
                  const rejectionSummary =
                    rejectedLines.length > 0
                      ? rejectedLines
                          .map((it) => `${it.partNumber}: ${it.rejectionReason || 'Rejected'}`)
                          .join(' | ')
                      : r.rejectionReason || '';

                  return (
                    <tr key={r._id} className="group hover:bg-gray-50/70 transition-colors">
                      <td
                        className={`${TD_FROZEN_PART} bg-white group-hover:bg-gray-50 py-3 px-3`}
                        title={lineItems.length > 1 ? lineItems.map((it) => `${it.partNumber} x${it.requestedQuantity}`).join(', ') : r.partNumber}
                      >
                        {lineItems.length > 1 ? (
                          <div className="flex flex-wrap gap-1">
                            {lineItems.slice(0, 2).map((it) => (
                              <span
                                key={it._id}
                                className="inline-flex items-center gap-0.5 max-w-full truncate px-1.5 py-0.5 rounded bg-gray-100 text-[#20252B] font-semibold text-[10px] border border-gray-200"
                              >
                                <span className="truncate">{it.partNumber}</span>
                                <span className="text-gray-500 font-mono shrink-0">×{it.requestedQuantity}</span>
                              </span>
                            ))}
                            {lineItems.length > 2 && (
                              <span className="text-[10px] font-bold text-[#C96311]">+{lineItems.length - 2} more</span>
                            )}
                          </div>
                        ) : (
                          <div>
                            <div className="font-bold text-[#20252B] truncate">{r.partNumber}</div>
                            <div className="font-mono text-[10px] text-gray-500 truncate">{r.mpn}</div>
                          </div>
                        )}
                      </td>
                      <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-gray-50 py-3 px-2 sm:px-3 text-center`}>
                        <div className="inline-flex items-center gap-1 sm:gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedRequest(r);
                              setDetailsModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 text-gray-700 hover:text-[#20252B] bg-gray-100 hover:bg-gray-200 rounded-lg text-[11px] font-semibold"
                            title="View Line Items & Request Details"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Details</span>
                          </button>
                          {isRequestCancellable(r) && (
                            <button
                              type="button"
                              onClick={() => handleOpenCancelModal(r)}
                              className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200 transition-colors"
                              title="Cancel this request"
                            >
                              <Ban className="w-3 h-3" />
                              <span className="hidden sm:inline">Cancel Request</span>
                              <span className="sm:hidden">Cancel</span>
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-mono font-bold text-[#F58220]">{r.requestId}</div>
                        {lineItems.length > 1 && (
                          <span className="inline-flex items-center gap-1 mt-0.5 px-1.5 py-0.5 rounded bg-orange-50 text-[#C96311] border border-orange-200 text-[10px] font-bold">
                            <Layers className="w-2.5 h-2.5" />
                            {lineItems.length} Components
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono font-bold text-[#20252B]">{r.requestedQuantity}</td>
                      <td className="py-3 px-3 text-center">
                        <RequestStatusBadge status={r.status} />
                      </td>
                      <td className="py-3 px-3 text-right font-mono font-bold text-blue-700">{r.acceptedQuantity || 0}</td>
                      <td className="py-3 px-3 text-right font-mono font-bold text-emerald-700">{r.issuedQuantity || 0}</td>
                      <td className="py-3 px-3 text-gray-600">{new Date(r.requestedAt).toLocaleDateString()}</td>
                      <td className="py-3 px-3 max-w-[220px] truncate text-rose-700 font-medium" title={r.status === 'CANCELLED' ? (r.cancellationReason || 'Cancelled by team') : (rejectionSummary || r.flaRemarks)}>
                        {r.status === 'CANCELLED' ? (
                          <span className="text-gray-600 font-medium">
                            {r.cancellationReason ? `Cancelled: ${r.cancellationReason}` : 'Cancelled (No reason provided)'}
                          </span>
                        ) : rejectionSummary ? (
                          rejectionSummary
                        ) : r.flaRemarks ? (
                          <span className="text-gray-600 font-normal">{r.flaRemarks}</span>
                        ) : (
                          '—'
                        )}
                      </td>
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

      <RequestDetailsModal
        isOpen={detailsModalOpen}
        onClose={() => {
          setDetailsModalOpen(false);
          setSelectedRequest(null);
        }}
        request={selectedRequest}
      />

      <CancelRequestModal
        isOpen={cancelModalOpen}
        onClose={() => {
          setCancelModalOpen(false);
          setCancelTarget(null);
        }}
        request={cancelTarget}
        onConfirm={handleConfirmCancel}
        loading={cancelling}
      />
    </div>
  );
}
