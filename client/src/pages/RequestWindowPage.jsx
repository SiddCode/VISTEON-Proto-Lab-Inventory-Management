import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { requestService } from '../services/requestService';
import { useAuth } from '../context/AuthContext';
import { useNotification } from '../context/NotificationContext';
import { ProgramBadge, RequestStatusBadge, TeamBadge } from '../components/common/Badge';
import Pagination from '../components/common/Pagination';
import EmptyState from '../components/common/EmptyState';
import Modal from '../components/common/Modal';
import { SkeletonRow } from '../components/common/LoadingSpinner';
import RequestDetailsModal from '../components/requests/RequestDetailsModal';
import IssueRequestModal from '../components/requests/IssueRequestModal';
import BulkRequestManageModal from '../components/requests/BulkRequestManageModal';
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
  ClipboardList,
  Search,
  RefreshCw,
  Eye,
  Check,
  X,
  ArrowUpFromLine,
  PackageCheck,
  Ban,
  Layers,
  FileSpreadsheet,
  AlertTriangle,
} from 'lucide-react';

const WIP_ROLES = ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'];

export default function RequestWindowPage() {
  const { user } = useAuth();
  const { notifySuccess, notifyError } = useNotification();
  const navigate = useNavigate();

  const isFlaOrAdmin = user?.role === 'ADMIN' || user?.role === 'FLA';
  const isWip = WIP_ROLES.includes(user?.role);

  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [teamFilter, setTeamFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusCounts, setStatusCounts] = useState({});
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [pagination, setPagination] = useState({ totalPages: 1, totalItems: 0, limit: 10 });

  // Modals
  const [detailsModalOpen, setDetailsModalOpen] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState(null);
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  const [bulkManageOpen, setBulkManageOpen] = useState(false);

  // Accept Modal
  const [acceptModalOpen, setAcceptModalOpen] = useState(false);
  const [acceptRemarks, setAcceptRemarks] = useState('');
  const [accepting, setAccepting] = useState(false);

  // Reject Modal (Mandatory reason)
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [rejecting, setRejecting] = useState(false);

  // Cancel Modal
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelling, setCancelling] = useState(false);

  const fetchRequests = async () => {
    setLoading(true);
    try {
      const params = {
        page: currentPage,
        limit: pageLimit,
        status: statusFilter,
      };
      if (isFlaOrAdmin && teamFilter !== 'ALL') {
        params.team = teamFilter;
      }
      if (searchQuery.trim()) {
        params.q = searchQuery.trim();
      }
      const res = await requestService.getRequests(params);
      if (res.success) {
        setRequests(res.requests || []);
        setStatusCounts(res.statusCounts || {});
        setPagination(res.pagination || { totalPages: 1, totalItems: 0, limit: pageLimit });
      }
    } catch (err) {
      console.error('Failed to load requests:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRequests();
  }, [currentPage, pageLimit, statusFilter, teamFilter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setCurrentPage(1);
      fetchRequests();
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const handleOpenDetails = async (reqItem) => {
    try {
      const res = await requestService.getRequestById(reqItem._id);
      setSelectedRequest(res.success ? res.request : reqItem);
    } catch {
      setSelectedRequest(reqItem);
    }
    setDetailsModalOpen(true);
  };

  const handleConfirmAccept = async (e) => {
    e.preventDefault();
    if (!selectedRequest || accepting) return;
    setAccepting(true);
    try {
      const res = await requestService.acceptRequest(selectedRequest._id, {
        flaRemarks: acceptRemarks.trim(),
      });
      if (res.success) {
        notifySuccess(res.message);
        setAcceptModalOpen(false);
        setAcceptRemarks('');
        fetchRequests();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to accept request.');
    } finally {
      setAccepting(false);
    }
  };

  const handleConfirmReject = async (e) => {
    e.preventDefault();
    if (!rejectionReason.trim()) {
      notifyError('Rejection reason is mandatory.');
      return;
    }
    setRejecting(true);
    try {
      const res = await requestService.rejectRequest(selectedRequest._id, {
        rejectionReason: rejectionReason.trim(),
      });
      if (res.success) {
        notifySuccess(res.message);
        setRejectModalOpen(false);
        setRejectionReason('');
        fetchRequests();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to reject request.');
    } finally {
      setRejecting(false);
    }
  };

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
        fetchRequests();
        window.dispatchEvent(new CustomEvent('visteon:notifications-updated'));
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Cannot cancel request.');
    } finally {
      setCancelling(false);
    }
  };

  const statusTabs = [
    { key: 'ALL', label: 'All Requests' },
    { key: 'PENDING', label: 'Pending' },
    { key: 'ACCEPTED', label: 'Accepted' },
    { key: 'ISSUED', label: 'Issued' },
    { key: 'REJECTED', label: 'Rejected' },
    { key: 'CANCELLED', label: 'Cancelled' },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-gray-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <ClipboardList className="w-6 h-6 text-[#F58220]" />
            <h2 className="text-xl sm:text-2xl font-black text-[#20252B] tracking-tight">
              {isFlaOrAdmin ? 'Request Window — Incoming WIP Requests' : `Request Window — ${user?.team || user?.role}`}
            </h2>
          </div>
          <p className="text-xs text-gray-500 mt-1">
            {isFlaOrAdmin
              ? 'Review WIP team requests, accept or reject with reason, and explicitly issue approved components.'
              : 'Submit new component requests via Availability Checker and track FLA fulfillment status.'}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            onClick={fetchRequests}
            className="p-2 text-gray-500 hover:text-gray-700 bg-gray-50 hover:bg-gray-100 rounded-xl border border-gray-200"
            title="Refresh Requests"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          {isWip && (
            <button
              onClick={() => navigate('/availability')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-xl shadow-xs transition-colors"
            >
              <PackageCheck className="w-4 h-4" />
              Request Component (Availability Checker)
            </button>
          )}
        </div>
      </div>

      {/* Filter Pills + Search */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs space-y-3">
        <div className="flex flex-wrap gap-2">
          {statusTabs.map((tab) => {
            const count = statusCounts[tab.key] ?? 0;
            const active = statusFilter === tab.key;
            return (
              <button
                key={tab.key}
                onClick={() => {
                  setStatusFilter(tab.key);
                  setCurrentPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all flex items-center gap-1.5 ${
                  active
                    ? 'bg-[#20252B] text-white border-[#20252B]'
                    : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] ${
                    active ? 'bg-[#F58220] text-white' : 'bg-white text-gray-500 border border-gray-200'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-gray-100">
          <div className={isFlaOrAdmin ? 'sm:col-span-2 relative' : 'sm:col-span-3 relative'}>
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Request ID, Part Number, MPN, Tracking ID..."
              className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
            />
          </div>

          {isFlaOrAdmin && (
            <select
              value={teamFilter}
              onChange={(e) => {
                setTeamFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
            >
              <option value="ALL">All Requesting Teams</option>
              <option value="WIP PROTO">WIP PROTO</option>
              <option value="WIP VIPRA">WIP VIPRA</option>
              <option value="WIP WARRANTY">WIP WARRANTY</option>
            </select>
          )}
        </div>
      </div>

      {/* Requests Table */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
        <div className={TABLE_SCROLL_CONTAINER}>
          <table className="w-full text-left text-xs whitespace-nowrap">
            <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
              <tr>
                <th className={`${TH_FROZEN_PART} py-3 px-3 sm:px-4`}>Part Number</th>
                <th className={`${TH_FROZEN_ACTIONS} py-3 px-2 sm:px-4 text-center`}>Actions</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Request ID</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4 text-right`}>Req / App / Iss Qty</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4 text-center`}>Status</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Requesting Team</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Program</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Required Date</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Request Date</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>MPN</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => <SkeletonRow key={i} cols={10} />)
              ) : requests.length === 0 ? (
                <tr>
                  <td colSpan={10}>
                    <EmptyState
                      title="No Component Requests Found"
                      description={
                        isWip
                          ? 'Use Availability Checker to search components and submit a request to FLA.'
                          : 'No WIP team requests match your current filter.'
                      }
                    />
                  </td>
                </tr>
              ) : (
                requests.map((r) => {
                  const warnCount = (r.items || []).filter((x) => x.thresholdWarning).length;
                  return (
                  <tr key={r._id} className="group hover:bg-gray-50/70 transition-colors">
                    <td
                      className={`${TD_FROZEN_PART} bg-white group-hover:bg-gray-50 py-3 px-3 sm:px-4 font-bold text-[#20252B]`}
                      title={r.items?.length > 1 ? r.items.map((x) => x.partNumber).join(', ') : r.partNumber}
                    >
                      <span className="block truncate">{r.partNumber}</span>
                    </td>
                    <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-gray-50 py-3 px-2 sm:px-4 text-center`}>
                      <div className="inline-flex items-center gap-1 sm:gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleOpenDetails(r)}
                          className="p-1.5 text-gray-500 hover:text-[#20252B] hover:bg-gray-100 rounded-lg"
                          title="View Details"
                        >
                          <Eye className="w-4 h-4" />
                        </button>

                        {isFlaOrAdmin && (r.isBulk || (r.items && r.items.length > 1)) && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedRequest(r);
                              setBulkManageOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-bold text-white bg-[#F58220] hover:bg-[#DF7215] shadow-2xs"
                            title="Review & Issue Bulk Components"
                          >
                            <Layers className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Review &amp; Issue</span>
                            <span className="sm:hidden">Review</span>
                          </button>
                        )}

                        {isFlaOrAdmin && !(r.isBulk || (r.items && r.items.length > 1)) && r.status === 'PENDING' && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedRequest(r);
                                setAcceptRemarks('');
                                setAcceptModalOpen(true);
                              }}
                              className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-bold bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200"
                              title="Accept Request (Does Not Deduct Stock)"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Accept</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setSelectedRequest(r);
                                setRejectionReason('');
                                setRejectModalOpen(true);
                              }}
                              className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200"
                              title="Reject Request"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Reject</span>
                            </button>
                          </>
                        )}

                        {isFlaOrAdmin && !(r.isBulk || (r.items && r.items.length > 1)) && (r.status === 'ACCEPTED' || r.status === 'PARTIALLY_ISSUED') && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedRequest(r);
                                setIssueModalOpen(true);
                              }}
                              className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-bold text-white bg-[#F58220] hover:bg-[#DF7215] shadow-2xs"
                            >
                              <ArrowUpFromLine className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Issue Components</span>
                              <span className="sm:hidden">Issue</span>
                            </button>
                            {r.status === 'ACCEPTED' && r.issuedQuantity === 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedRequest(r);
                                  setRejectionReason('');
                                  setRejectModalOpen(true);
                                }}
                                className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg"
                                title="Reject Accepted Request"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}

                        {isFlaOrAdmin && (r.isBulk || (r.items && r.items.length > 1)) && r.status === 'PENDING' && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedRequest(r);
                              setRejectionReason('');
                              setRejectModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200"
                            title="Reject Whole Bulk Request"
                          >
                            <X className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Reject All</span>
                          </button>
                        )}

                        {isRequestCancellable(r) && (
                          <button
                            type="button"
                            onClick={() => {
                              setCancelTarget(r);
                              setCancelModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200 transition-colors"
                            title="Cancel Request"
                          >
                            <Ban className="w-3 h-3" />
                            <span className="hidden sm:inline">Cancel Request</span>
                            <span className="sm:hidden">Cancel</span>
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-mono font-bold text-[#F58220]">{r.requestId}</div>
                      <div className="flex flex-wrap items-center gap-1 mt-0.5">
                        {(r.isBulk || (r.items && r.items.length > 1)) && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-orange-50 text-[#C96311] border border-orange-200 text-[10px] font-bold">
                            <Layers className="w-2.5 h-2.5" />
                            {r.itemCount || r.items?.length} Components
                          </span>
                        )}
                        {r.uploadedFilename && (
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 border border-gray-200 font-mono text-[10px]"
                            title={`Uploaded file: ${r.uploadedFilename}`}
                          >
                            <FileSpreadsheet className="w-2.5 h-2.5 text-[#F58220]" />
                            {r.uploadedFilename}
                          </span>
                        )}
                        {warnCount > 0 && (
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-300 text-[10px] font-bold"
                            title={`${warnCount} component(s) will fall below minimum stock threshold`}
                          >
                            <AlertTriangle className="w-2.5 h-2.5 text-amber-600" />
                            {warnCount} Warn
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-bold">
                      <span className="text-[#20252B]">{r.requestedQuantity}</span>
                      <span className="text-gray-400 mx-1">/</span>
                      <span className="text-blue-700">{r.acceptedQuantity || 0}</span>
                      <span className="text-gray-400 mx-1">/</span>
                      <span className="text-emerald-700">{r.issuedQuantity || 0}</span>
                    </td>
                    <td className="py-3 px-4 text-center">
                      <div className="flex flex-col items-center gap-0.5">
                        <RequestStatusBadge status={r.status} />
                        {r.status === 'CANCELLED' && r.cancellationReason && (
                          <span
                            className="text-[10px] text-gray-500 max-w-[140px] truncate"
                            title={r.cancellationReason}
                          >
                            {r.cancellationReason}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <TeamBadge team={r.requestingTeam} />
                    </td>
                    <td className="py-3 px-4"><ProgramBadge program={r.program?.split(',')[0]?.trim()} /></td>
                    <td className="py-3 px-4 text-gray-600">
                      {new Date(r.requiredDate).toLocaleDateString()}
                    </td>
                    <td className="py-3 px-4 text-gray-600">
                      {new Date(r.requestedAt).toLocaleDateString()}
                    </td>
                    <td className="py-3 px-4 font-mono text-gray-600">{r.mpn}</td>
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

      {/* Details Modal */}
      <RequestDetailsModal
        isOpen={detailsModalOpen}
        onClose={() => {
          setDetailsModalOpen(false);
          setSelectedRequest(null);
        }}
        request={selectedRequest}
      />

      {/* Accept Confirmation Modal */}
      <Modal
        isOpen={acceptModalOpen}
        onClose={() => setAcceptModalOpen(false)}
        title={`Accept Request — ${selectedRequest?.requestId || ''}`}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleConfirmAccept} className="space-y-4 text-xs">
          <p className="text-gray-600 leading-relaxed">
            Accepting this request approves <strong>{selectedRequest?.requestedQuantity} units</strong> of{' '}
            <strong>{selectedRequest?.partNumber}</strong> for <strong>{selectedRequest?.requestingTeam}</strong>.
            <br />
            <span className="text-amber-700 font-semibold">
              Note: Accepting a request does NOT deduct inventory. Use &ldquo;Issue Components&rdquo; once physically ready.
            </span>
          </p>
          <div>
            <label className="block font-bold text-gray-700 uppercase mb-1">FLA Remarks (Optional)</label>
            <textarea
              rows={2}
              value={acceptRemarks}
              onChange={(e) => setAcceptRemarks(e.target.value)}
              placeholder="e.g. Approved for proto build; prepare pickup at FLA bay."
              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] resize-none"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
            <button
              type="button"
              onClick={() => setAcceptModalOpen(false)}
              className="px-4 py-2 font-semibold text-gray-700 bg-gray-100 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={accepting}
              className="px-4 py-2 font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
            >
              {accepting ? 'Accepting...' : 'Confirm Accept'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Reject Modal (Mandatory Reason) */}
      <Modal
        isOpen={rejectModalOpen}
        onClose={() => setRejectModalOpen(false)}
        title={`Reject Request — ${selectedRequest?.requestId || ''}`}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleConfirmReject} className="space-y-4 text-xs">
          <div>
            <label className="block font-bold text-gray-700 uppercase mb-1">
              Rejection Reason <span className="text-red-500">*</span>
            </label>
            <textarea
              rows={3}
              required
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              placeholder="Provide mandatory reason (e.g. Reserved for urgent OEM line, insufficient stock, wrong tracking unit)..."
              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500 resize-none"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
            <button
              type="button"
              onClick={() => setRejectModalOpen(false)}
              className="px-4 py-2 font-semibold text-gray-700 bg-gray-100 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={rejecting}
              className="px-4 py-2 font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg"
            >
              {rejecting ? 'Rejecting...' : 'Confirm Reject'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Explicit Issue Modal (Single Request) */}
      <IssueRequestModal
        isOpen={issueModalOpen}
        onClose={() => {
          setIssueModalOpen(false);
          setSelectedRequest(null);
        }}
        request={selectedRequest}
        onSuccess={() => fetchRequests()}
      />

      {/* Bulk Review & Issue Modal */}
      <BulkRequestManageModal
        isOpen={bulkManageOpen}
        onClose={() => {
          setBulkManageOpen(false);
          setSelectedRequest(null);
        }}
        request={selectedRequest}
        onUpdated={() => fetchRequests()}
      />

      {/* Cancel Request Modal */}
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
