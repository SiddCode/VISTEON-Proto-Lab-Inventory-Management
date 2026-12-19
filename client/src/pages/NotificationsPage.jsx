import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { notificationService } from '../services/notificationService';
import { availabilityService } from '../services/availabilityService';
import { useAuth } from '../context/AuthContext';
import { useNotification } from '../context/NotificationContext';
import { TeamBadge, ProgramBadge } from '../components/common/Badge';
import Pagination from '../components/common/Pagination';
import EmptyState from '../components/common/EmptyState';
import { SkeletonRow } from '../components/common/LoadingSpinner';
import SubmitRequestModal from '../components/requests/SubmitRequestModal';
import TransactionDetailsModal from '../components/reports/TransactionDetailsModal';
import { formatDateTimeIST } from '../utils/dateTime';
import {
  TABLE_SCROLL_CONTAINER,
  TD_FROZEN_PART,
  TD_FROZEN_ACTIONS,
} from '../utils/tableSticky';
import {
  Bell,
  Search,
  CheckCheck,
  CheckCircle2,
  RefreshCw,
  ArrowRight,
  Barcode,
  Clock,
  FileText,
  Send,
  Eye,
} from 'lucide-react';

export default function NotificationsPage() {
  const { user } = useAuth();
  const { notifySuccess, notifyError } = useNotification();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const isAdmin = user?.role === 'ADMIN';
  const isWip = ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'].includes(user?.role);

  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL'); // ALL | UNREAD | READ
  const [teamFilter, setTeamFilter] = useState('ALL');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [pagination, setPagination] = useState({ totalItems: 0, totalPages: 1, currentPage: 1, limit: 10 });
  const [requestModalOpen, setRequestModalOpen] = useState(false);
  const [requestComponent, setRequestComponent] = useState(null);
  const [loadingRequestId, setLoadingRequestId] = useState(null);
  const [detailsModalOpen, setDetailsModalOpen] = useState(false);
  const [selectedTransaction, setSelectedTransaction] = useState(null);

  const broadcastUpdate = () => {
    window.dispatchEvent(new CustomEvent('visteon:notifications-updated'));
  };

  const fetchNotifications = async () => {
    setLoading(true);
    try {
      const params = {
        page: currentPage,
        limit: pageLimit,
        status: statusFilter,
      };
      if (isAdmin && teamFilter !== 'ALL') {
        params.team = teamFilter;
      }
      if (searchQuery.trim()) {
        params.q = searchQuery.trim();
      }

      const res = await notificationService.getNotifications(params);
      if (res?.success) {
        setNotifications(res.notifications || []);
        setUnreadCount(res.unreadCount || 0);
        setPagination(res.pagination || { totalItems: 0, totalPages: 1, currentPage, limit: pageLimit });
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to load team notifications.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchNotifications();
  }, [currentPage, pageLimit, statusFilter, teamFilter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setCurrentPage(1);
      fetchNotifications();
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const handleMarkAsRead = async (notif) => {
    if (notif.read) return;
    try {
      const res = await notificationService.markAsRead(notif._id);
      if (res?.success) {
        setNotifications((prev) => prev.map((n) => (n._id === notif._id ? { ...n, read: true, readAt: new Date() } : n)));
        setUnreadCount(res.unreadCount ?? Math.max(0, unreadCount - 1));
        broadcastUpdate();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to mark notification as read.');
    }
  };

  const buildTransactionFromNotification = (n) => ({
    _id: n._id,
    transactionId: n.transactionId || n.transferId || n._id,
    type: n.type === 'WIP_FG_STORE_OUTWARD' ? 'OUTWARD' : 'INWARD',
    program: n.program || 'Not Assigned',
    transactionDate: n.transactionDate || n.createdAt,
    partNumber: n.partNumber || '—',
    mpn: n.mpn || '—',
    trackingId: n.trackingId || '—',
    storageBox: n.storageBox || 'N/A',
    quantity: n.quantity ?? 0,
    sourceTeam: n.createdByTeam || '',
    sourceTeamLabel: n.createdByTeamLabel || n.createdByTeam?.replace('_', ' ') || '',
    recipient: n.destinationTeamLabel || n.recipientTeamLabel || 'FG Store',
    poNumber: n.poNumber || '',
    supplierName: n.supplierName || '',
    supplierLocation: n.supplierLocation || '',
    referenceNumber: n.transferId || n.requestId || n.poNumber || 'N/A',
    processedByName: n.createdByName || n.createdByTeamLabel || 'System',
    remarks: n.remarks || n.message || '',
  });

  const handleOpenNotificationDetails = async (notif) => {
    if (!notif) return;
    if (!notif.read) {
      await handleMarkAsRead(notif);
    }
    setSelectedTransaction(buildTransactionFromNotification(notif));
    setDetailsModalOpen(true);
  };

  useEffect(() => {
    const openId = searchParams.get('open');
    if (!openId || loading || notifications.length === 0) return;
    const match = notifications.find((n) => String(n._id) === String(openId));
    if (match) {
      handleOpenNotificationDetails(match);
      const next = new URLSearchParams(searchParams);
      next.delete('open');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, notifications, loading]);

  const handleMarkAllRead = async () => {
    try {
      const res = await notificationService.markAllRead();
      if (res?.success) {
        notifySuccess('All team notifications marked as read.');
        setUnreadCount(0);
        broadcastUpdate();
        fetchNotifications();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to mark all as read.');
    }
  };

  const handleOpenRequestModal = async (notif) => {
    const queryTerm = notif.trackingId || notif.partNumber;
    if (!queryTerm) return;
    setLoadingRequestId(notif._id);
    try {
      const res = await availabilityService.checkAvailability({ q: queryTerm, limit: 10 });
      const candidates = res?.items || [];
      const matched =
        candidates.find((c) => notif.inventoryRecord && String(c._id) === String(notif.inventoryRecord)) ||
        candidates.find((c) => notif.trackingId && c.trackingId === notif.trackingId) ||
        candidates.find((c) => notif.partNumber && c.partNumber === notif.partNumber) ||
        candidates[0];

      if (!matched) {
        notifyError(`Component ${queryTerm} was not found in FLA Central Inventory.`);
        navigate(`/availability?q=${encodeURIComponent(queryTerm)}`);
        return;
      }

      if ((matched.availableQuantity ?? 0) <= 0) {
        notifyError(`${matched.partNumber} is currently out of stock in FLA Central Inventory.`);
        navigate(`/availability?q=${encodeURIComponent(queryTerm)}`);
        return;
      }

      setRequestComponent(matched);
      setRequestModalOpen(true);
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to check live component availability.');
    } finally {
      setLoadingRequestId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-gray-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2.5">
            <Bell className="w-6 h-6 text-[#F58220]" />
            <h2 className="text-xl sm:text-2xl font-black text-[#20252B] tracking-tight">
              Notifications Center
            </h2>
            <TeamBadge team={user?.team || user?.role} />
            {unreadCount > 0 && (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-black bg-[#F58220] text-white">
                {unreadCount} Unread
              </span>
            )}
          </div>
          <p className="text-xs text-gray-500 mt-1">
            Persistent, team-isolated alerts for FLA incoming assignments and inter-team outward transfers. Read alerts are automatically deleted after 7 days.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={fetchNotifications}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-gray-700 bg-white border border-gray-200 rounded-xl hover:bg-gray-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          {unreadCount > 0 && (
            <button
              type="button"
              onClick={handleMarkAllRead}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-[#20252B] hover:bg-gray-800 rounded-xl shadow-xs transition-colors"
            >
              <CheckCheck className="w-4 h-4 text-[#F58220]" />
              Mark All as Read
            </button>
          )}
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-xs grid grid-cols-1 md:grid-cols-4 gap-3">
        <div className="md:col-span-2 relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search component, Part Number, MPN, Barcode, PO Number, message..."
            className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setCurrentPage(1);
          }}
          className="px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
        >
          <option value="ALL">All Statuses</option>
          <option value="UNREAD">Unread Only</option>
          <option value="READ">Read Only</option>
        </select>

        {isAdmin ? (
          <select
            value={teamFilter}
            onChange={(e) => {
              setTeamFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
          >
            <option value="ALL">All Teams</option>
            <option value="FLA">FLA Central</option>
            <option value="WIP_PROTO">WIP PROTO</option>
            <option value="WIP_VIPRA">WIP VIPRA</option>
            <option value="WIP_WARRANTY">WIP WARRANTY</option>
          </select>
        ) : (
          <div className="px-3 py-2 text-xs font-semibold text-gray-500 bg-gray-50 border border-gray-200 rounded-lg flex items-center">
            Scoped strictly to: <span className="ml-1 font-bold text-[#20252B]">{user?.team || user?.role}</span>
          </div>
        )}
      </div>

      {/* Notifications Table */}
      <div className="bg-white rounded-2xl border border-gray-200 shadow-xs overflow-hidden">
        {loading ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <tbody>
                {[...Array(5)].map((_, i) => (
                  <SkeletonRow key={i} cols={6} />
                ))}
              </tbody>
            </table>
          </div>
        ) : notifications.length === 0 ? (
          <EmptyState
            icon={Bell}
            title="No Notifications Found"
            description="No team notifications match your current filters."
          />
        ) : (
          <>
            <div className={TABLE_SCROLL_CONTAINER}>
              <table className="w-full text-left text-xs">
                <thead className="bg-[#20252B] text-white uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="sticky top-0 left-0 z-30 w-[132px] min-w-[132px] max-w-[132px] sm:w-[172px] sm:min-w-[172px] sm:max-w-[172px] bg-[#20252B] border-b border-gray-700 shadow-[inset_-1px_0_0_#374151] py-3 px-3 sm:px-4">Part Number</th>
                    <th className="sticky top-0 left-[132px] sm:left-[172px] z-30 bg-[#20252B] border-b border-gray-700 shadow-[inset_-1px_0_0_#374151,4px_0_8px_-4px_rgba(0,0,0,0.3)] py-3 px-2 sm:px-4 text-center">Actions / Status</th>
                    <th className="sticky top-0 z-20 bg-[#20252B] border-b border-gray-700 py-3 px-4">Notification &amp; Message</th>
                    <th className="sticky top-0 z-20 bg-[#20252B] border-b border-gray-700 py-3 px-4 text-right">Qty</th>
                    <th className="sticky top-0 z-20 bg-[#20252B] border-b border-gray-700 py-3 px-4">Source → Destination</th>
                    <th className="sticky top-0 z-20 bg-[#20252B] border-b border-gray-700 py-3 px-4">Date &amp; Time (IST)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {notifications.map((n) => (
                    <tr
                      key={n._id}
                      className={`group transition-colors ${!n.read ? 'bg-[#FFF3E8]/35 hover:bg-[#FFF3E8]/60' : 'hover:bg-gray-50/70'}`}
                    >
                      <td
                        className={`${TD_FROZEN_PART} py-3.5 px-3 sm:px-4 ${
                          !n.read
                            ? 'bg-[#FFF8F1] group-hover:bg-[#FFF2E4]'
                            : 'bg-white group-hover:bg-gray-50'
                        }`}
                      >
                        <div className="font-mono font-bold text-[#20252B] truncate" title={n.partNumber}>{n.partNumber || '—'}</div>
                        <div className="text-[11px] text-gray-500 font-mono truncate">
                          MPN: {n.mpn || '—'}
                        </div>
                        <div className="flex flex-wrap items-center gap-1 mt-1">
                          {n.barcode && (
                            <span className="inline-flex items-center gap-1 max-w-full truncate px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-mono text-[10px] font-bold">
                              <Barcode className="w-3 h-3 text-[#F58220] shrink-0" />
                              <span className="truncate">{n.barcode}</span>
                            </span>
                          )}
                          {n.poNumber && (
                            <span className="inline-flex items-center gap-1 max-w-full truncate px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-mono text-[10px] font-bold">
                              <FileText className="w-3 h-3 shrink-0" />
                              PO: {n.poNumber}
                            </span>
                          )}
                          {n.program && <ProgramBadge program={n.program} />}
                        </div>
                      </td>

                      <td
                        className={`${TD_FROZEN_ACTIONS} py-3.5 px-2 sm:px-4 text-center ${
                          !n.read
                            ? 'bg-[#FFF8F1] group-hover:bg-[#FFF2E4]'
                            : 'bg-white group-hover:bg-gray-50'
                        }`}
                      >
                        <div className="flex flex-col items-center gap-1.5">
                          <div className="flex flex-wrap items-center justify-center gap-1.5">
                            {n.read ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                                <CheckCircle2 className="w-3 h-3" /> Read
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleMarkAsRead(n)}
                                className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg bg-[#F58220] hover:bg-[#DF7215] text-white text-[11px] font-bold shadow-2xs transition-colors"
                              >
                                Mark Read
                              </button>
                            )}
                            {(n.transactionId || n.transferId || n.type === 'WIP_FG_STORE_OUTWARD' || n.type === 'TEAM_OUTWARD_RECEIVED') && (
                              <button
                                type="button"
                                onClick={() => handleOpenNotificationDetails(n)}
                                className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg bg-[#20252B] hover:bg-gray-800 text-white text-[11px] font-bold shadow-2xs transition-colors"
                                title="Open notification & view transaction details"
                              >
                                <Eye className="w-3 h-3 text-[#F58220]" />
                                View Details
                              </button>
                            )}
                            {isWip && n.type !== 'WIP_FG_STORE_OUTWARD' && (n.partNumber || n.trackingId || n.inventoryRecord) && (
                              <button
                                type="button"
                                disabled={loadingRequestId === n._id}
                                onClick={() => handleOpenRequestModal(n)}
                                className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg bg-[#20252B] hover:bg-gray-800 text-white text-[11px] font-bold shadow-2xs transition-colors disabled:opacity-60"
                                title={`Request ${n.partNumber || n.trackingId} from FLA`}
                              >
                                <Send className="w-3 h-3 text-[#F58220]" />
                                {loadingRequestId === n._id ? 'Checking...' : 'Request'}
                              </button>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              navigate(
                                n.type === 'REQUEST_CANCELLED'
                                  ? '/requests'
                                  : isWip
                                    ? '/my-inventory'
                                    : '/inventory'
                              )
                            }
                            className="text-[10px] font-semibold text-gray-500 hover:text-[#F58220] underline"
                          >
                            {n.type === 'REQUEST_CANCELLED' ? 'Open Request Window' : 'Open Inventory'}
                          </button>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 max-w-xs min-w-[220px]">
                        <div className="flex items-start gap-2">
                          <span
                            className={`mt-1 w-2 h-2 rounded-full shrink-0 ${
                              !n.read ? 'bg-[#F58220]' : 'bg-gray-300'
                            }`}
                          />
                          <div>
                            <div className="font-bold text-[#20252B] text-xs">{n.title || 'Inventory Update'}</div>
                            <p className="text-gray-700 mt-0.5 leading-snug">{n.message}</p>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1">
                              {n.transactionId && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-gray-100 text-gray-800 border border-gray-200 font-mono text-[10px] font-bold">
                                  TXN: {n.transactionId}
                                </span>
                              )}
                              {n.trackingId && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-orange-50 text-[#C96311] border border-orange-200 font-mono text-[10px] font-bold">
                                  TRK: {n.trackingId}
                                </span>
                              )}
                            </div>
                            {(n.supplierName || n.supplierLocation) && (
                              <span className="text-[11px] text-gray-600 block mt-0.5">
                                Supplier: <strong className="text-gray-800">{n.supplierName || '—'}</strong>
                                {n.supplierLocation ? ` (${n.supplierLocation})` : ''}
                              </span>
                            )}
                            {n.requestId && (
                              <span className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 font-mono text-[10px] font-bold">
                                Request: {n.requestId}
                              </span>
                            )}
                            {n.cancellationReason && (
                              <span className="text-[11px] text-rose-700 block mt-0.5 font-medium">
                                Reason: {n.cancellationReason}
                              </span>
                            )}
                            {n.itemName && n.itemName !== n.partNumber && n.type !== 'REQUEST_CANCELLED' && (
                              <span className="text-[11px] text-gray-500 block mt-0.5">
                                Item: {n.itemName}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-right font-black text-sm text-[#20252B]">
                        {n.quantity ?? 0}
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <TeamBadge team={n.createdByTeamLabel || n.createdByTeam || 'FLA'} />
                          <ArrowRight className="w-3.5 h-3.5 text-gray-400" />
                          <TeamBadge team={n.destinationTeamLabel || n.recipientTeamLabel || n.recipientTeam} />
                        </div>
                        <div className="text-[10px] text-gray-500 mt-1">
                          By {n.createdByName || 'System'}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-gray-600 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1 text-[11px] font-medium">
                          <Clock className="w-3.5 h-3.5 text-gray-400" />
                          {formatDateTimeIST(n.transactionDate || n.createdAt)}
                        </div>
                      </td>
                    </tr>
                  ))}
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
          </>
        )}
      </div>

      {/* Request Component Modal from Notification Item */}
      <SubmitRequestModal
        isOpen={requestModalOpen}
        onClose={() => {
          setRequestModalOpen(false);
          setRequestComponent(null);
        }}
        component={requestComponent}
        onSuccess={() => {
          fetchNotifications();
        }}
      />

      <TransactionDetailsModal
        isOpen={detailsModalOpen}
        onClose={() => {
          setDetailsModalOpen(false);
          setSelectedTransaction(null);
        }}
        transaction={selectedTransaction}
      />
    </div>
  );
}
