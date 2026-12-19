import React, { useState, useRef, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  Menu,
  Bell,
  LogOut,
  User,
  ShieldCheck,
  ChevronDown,
  CheckCheck,
  PackagePlus,
  Ban,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { notificationService } from '../../services/notificationService';
import { formatDateTimeIST } from '../../utils/dateTime';
import VisteonLogo from './VisteonLogo';

export default function TopHeader({ onToggleSidebar }) {
  const { user, logout, isAuthenticated } = useAuth();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifLoading, setNotifLoading] = useState(false);
  const dropdownRef = useRef(null);
  const notifRef = useRef(null);
  const navigate = useNavigate();
  const location = useLocation();

  const getPageTitle = () => {
    const path = location.pathname;
    if (path.includes('/dashboard')) return 'Dashboard Overview';
    if (path.includes('/availability')) return 'Component Availability Checker';
    if (path.includes('/notifications')) return 'Notifications Center';
    if (path.includes('/requests')) return 'Request Window';
    if (path.includes('/my-requests')) return 'My Team Requests';
    if (path.includes('/my-inventory')) return 'My Team Inventory';
    if (path.includes('/issue-history')) return 'Component Issue History';
    if (path.includes('/inward')) return 'Component Inward & Registration';
    if (path.includes('/outward')) return 'Stock Outward & Dispatch';
    if (path.includes('/inventory')) return 'Master Inventory Catalog';
    if (path.includes('/my-transactions')) return 'Inward & Outward Transactions';
    if (path.includes('/reports')) return 'Outward Transaction Reports';
    if (path.includes('/users')) return 'Team User Management';
    if (path.includes('/settings')) return 'System Settings';
    return 'Inventory Management';
  };

  const fetchNotifications = async () => {
    if (!isAuthenticated) return;
    try {
      const res = await notificationService.getNotifications({ limit: 10, page: 1 });
      if (res?.success) {
        setNotifications(res.notifications || []);
        setUnreadCount(res.unreadCount || 0);
      }
    } catch {
      // ignore transient polling failure
    }
  };

  useEffect(() => {
    fetchNotifications();
    const timer = setInterval(fetchNotifications, 25000);
    const onNotifUpdated = () => fetchNotifications();
    window.addEventListener('visteon:notifications-updated', onNotifUpdated);
    return () => {
      clearInterval(timer);
      window.removeEventListener('visteon:notifications-updated', onNotifUpdated);
    };
  }, [isAuthenticated, location.pathname, user?.role]);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setDropdownOpen(false);
      }
      if (notifRef.current && !notifRef.current.contains(event.target)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleToggleNotif = async () => {
    const nextState = !notifOpen;
    setNotifOpen(nextState);
    if (nextState) {
      setNotifLoading(true);
      await fetchNotifications();
      setNotifLoading(false);
    }
  };

  const handleMarkAsRead = async (notif) => {
    try {
      if (!notif.read) {
        const res = await notificationService.markAsRead(notif._id);
        if (res?.success) {
          setNotifications((prev) =>
            prev.map((n) => (n._id === notif._id ? { ...n, read: true } : n))
          );
          setUnreadCount(res.unreadCount ?? Math.max(0, unreadCount - 1));
          window.dispatchEvent(new CustomEvent('visteon:notifications-updated'));
        }
      }
      setNotifOpen(false);
      navigate(
        notif.transactionId || notif.type === 'WIP_FG_STORE_OUTWARD'
          ? `/notifications?open=${encodeURIComponent(notif._id)}`
          : '/notifications'
      );
    } catch {
      // noop
    }
  };

  const handleMarkAllRead = async () => {
    try {
      const res = await notificationService.markAllRead();
      if (res?.success) {
        setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
        setUnreadCount(0);
        window.dispatchEvent(new CustomEvent('visteon:notifications-updated'));
      }
    } catch {
      // noop
    }
  };

  return (
    <header className="sticky top-0 z-40 flex items-center justify-between h-16 px-4 sm:px-6 bg-white border-b border-gray-200 shadow-2xs">
      <div className="flex items-center gap-3 sm:gap-4">
        {/* Mobile menu toggle */}
        <button
          onClick={onToggleSidebar}
          className="p-2 -ml-1 text-gray-600 rounded-lg md:hidden hover:bg-gray-100 focus:outline-none transition-colors"
          aria-label="Toggle menu"
        >
          <Menu className="w-5 h-5" />
        </button>

        {/* Mobile Visteon mark */}
        <div className="md:hidden">
          <VisteonLogo showText={false} className="h-7" />
        </div>

        {/* Active Page Title & Breadcrumb */}
        <div className="hidden sm:block">
          <h1 className="text-base font-bold text-[#20252B] tracking-tight">{getPageTitle()}</h1>
          <p className="text-[11px] text-gray-500 font-medium flex items-center gap-1.5">
            <span className="inline-block w-3 h-2.5 flex-shrink-0">
              <svg viewBox="0 0 294 239" className="w-full h-full fill-[#F58220]">
                <path d="M0 0 L112 0 L204 147 L147 239 Z" />
                <path d="M206 0 L294 0 L206 147 Z" />
              </svg>
            </span>
            VISTEON - Inventory Management System
          </p>
        </div>
      </div>

      {/* Right User & Actions */}
      <div className="flex items-center gap-2 sm:gap-3">
        {/* Persistent Team-Scoped Notification Bell */}
        <div className="relative" ref={notifRef}>
          <button
            type="button"
            onClick={handleToggleNotif}
            className="relative p-2 text-gray-500 rounded-lg hover:bg-gray-100 hover:text-gray-700 focus:outline-none transition-colors"
            title="Notifications"
            aria-label="Notifications"
          >
            <Bell className="w-5 h-5" />
            {unreadCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-[#F58220] text-white text-[10px] font-black leading-none shadow-xs">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </button>

          {notifOpen && (
            <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white rounded-2xl shadow-xl border border-gray-200 z-50 overflow-hidden animate-in fade-in slide-in-from-top-2 duration-150">
              <div className="px-4 py-3 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#20252B]">
                    Team Notifications
                  </h3>
                  <p className="text-[11px] text-gray-500">
                    {unreadCount} unread for {user?.team || user?.role}
                  </p>
                </div>
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={handleMarkAllRead}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-[#F58220] hover:text-[#DF7215]"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    Mark all read
                  </button>
                )}
              </div>

              <div className="max-h-80 overflow-y-auto divide-y divide-gray-100">
                {notifLoading && notifications.length === 0 ? (
                  <div className="p-6 text-center text-xs text-gray-400">Loading notifications...</div>
                ) : notifications.length === 0 ? (
                  <div className="p-6 text-center text-xs text-gray-400">
                    No notifications yet for {user?.team || user?.role}.
                  </div>
                ) : (
                  notifications.map((n) => (
                    <button
                      key={n._id}
                      type="button"
                      onClick={() => handleMarkAsRead(n)}
                      className={`w-full text-left px-4 py-3 hover:bg-gray-50 transition-colors flex items-start gap-2.5 ${
                        !n.read ? 'bg-[#FFF3E8]/40' : ''
                      }`}
                    >
                      <div
                        className={`p-1.5 rounded-lg shrink-0 mt-0.5 ${
                          n.type === 'REQUEST_CANCELLED'
                            ? 'bg-rose-50 text-rose-600'
                            : !n.read
                              ? 'bg-[#FFF3E8] text-[#F58220]'
                              : 'bg-gray-100 text-gray-500'
                        }`}
                      >
                        {n.type === 'REQUEST_CANCELLED' ? (
                          <Ban className="w-4 h-4" />
                        ) : (
                          <PackagePlus className="w-4 h-4" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[#20252B] truncate">
                            {n.title || n.message}
                          </span>
                          {!n.read && (
                            <span className="w-2 h-2 rounded-full bg-[#F58220] shrink-0" title="Unread" />
                          )}
                        </div>
                        {n.title && (
                          <div className="text-[11px] text-gray-700 mt-0.5 truncate">
                            {n.message}
                          </div>
                        )}
                        <div className="text-[11px] text-gray-600 mt-0.5 truncate">
                          <span className="font-mono font-semibold">{n.partNumber}</span>
                          {n.mpn ? ` · MPN: ${n.mpn}` : ''}
                          {n.quantity !== undefined ? ` · Qty: ${n.quantity}` : ''}
                        </div>
                        <div className="text-[10px] text-gray-400 mt-1 flex items-center justify-between gap-2">
                          <span className="truncate">
                            {n.createdByTeamLabel || n.createdByName || 'FLA'} → {n.destinationTeamLabel || n.recipientTeamLabel}
                          </span>
                          <span className="shrink-0">{formatDateTimeIST(n.transactionDate || n.createdAt)}</span>
                        </div>
                      </div>
                    </button>
                  ))
                )}
              </div>

              <div className="px-4 py-2.5 bg-gray-50 border-t border-gray-200 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setNotifOpen(false);
                    navigate('/notifications');
                  }}
                  className="text-xs font-bold text-[#F58220] hover:text-[#DF7215]"
                >
                  Open Dedicated Notifications Page →
                </button>
              </div>
            </div>
          )}
        </div>

        {/* User Profile dropdown */}
        <div className="relative" ref={dropdownRef}>
          <button
            onClick={() => setDropdownOpen(!dropdownOpen)}
            className="flex items-center gap-2 p-1.5 rounded-lg hover:bg-gray-100 focus:outline-none transition-colors"
          >
            <div className="w-8 h-8 rounded-full bg-[#20252B] text-white flex items-center justify-center font-bold text-xs uppercase shadow-xs">
              {user?.name ? user.name.charAt(0) : 'V'}
            </div>
            <div className="hidden lg:block text-left">
              <div className="text-xs font-bold text-[#20252B] leading-tight">
                {user?.name || 'Visteon User'}
              </div>
              <div className="text-[10px] text-gray-500 font-semibold tracking-wide flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                {user?.team || user?.role}
              </div>
            </div>
            <ChevronDown className="w-4 h-4 text-gray-400 hidden sm:block" />
          </button>

          {dropdownOpen && (
            <div className="absolute right-0 mt-2 w-56 bg-white rounded-xl shadow-lg border border-gray-100 py-1.5 z-50 animate-in fade-in slide-in-from-top-2 duration-150">
              <div className="px-4 py-2 border-b border-gray-100">
                <p className="text-xs font-semibold text-gray-500">Signed in as</p>
                <p className="text-sm font-bold text-[#20252B] truncate">{user?.email}</p>
                <span className="inline-flex items-center gap-1 mt-1 text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                  <ShieldCheck className="w-3 h-3" />
                  {user?.team || user?.role} Team
                </span>
              </div>

              {user?.role === 'ADMIN' && (
                <button
                  onClick={() => {
                    setDropdownOpen(false);
                    navigate('/settings');
                  }}
                  className="w-full flex items-center gap-2.5 px-4 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  <User className="w-4 h-4 text-gray-500" />
                  Profile &amp; Settings
                </button>
              )}

              <div className="border-t border-gray-100 my-1"></div>

              <button
                onClick={() => {
                  setDropdownOpen(false);
                  logout();
                  navigate('/login');
                }}
                className="w-full flex items-center gap-2.5 px-4 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 transition-colors"
              >
                <LogOut className="w-4 h-4" />
                Sign Out
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
