import React, { useState, useEffect } from 'react';
import { userService } from '../services/userService';
import { useNotification } from '../context/NotificationContext';
import { TeamBadge } from '../components/common/Badge';
import Pagination from '../components/common/Pagination';
import Modal from '../components/common/Modal';
import LoadingSpinner from '../components/common/LoadingSpinner';
import { Users, ShieldCheck, KeyRound, Edit, Lock, CheckCircle2, XCircle } from 'lucide-react';
import {
  TABLE_SCROLL_CONTAINER,
  TH_FROZEN_PART,
  TH_FROZEN_ACTIONS,
  TH_STICKY_TOP,
  TD_FROZEN_PART,
  TD_FROZEN_ACTIONS,
} from '../utils/tableSticky';

export default function UserManagementPage() {
  const { notifySuccess, notifyError } = useNotification();

  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState(null);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [active, setActive] = useState(true);
  const [saving, setSaving] = useState(false);

  const fetchUsers = async () => {
    setLoading(true);
    try {
      const res = await userService.getUsers();
      if (res.success) {
        setUsers(res.users || []);
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to load accounts.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  const openEditModal = (u) => {
    setSelectedUser(u);
    setName(u.name || '');
    setEmail(u.email || '');
    setActive(u.active !== false);
    setNewPassword('');
    setEditModalOpen(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!selectedUser || saving) return;

    if (newPassword && newPassword.length < 6) {
      notifyError('New password must be at least 6 characters.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        email: email.trim(),
        active,
      };
      if (newPassword.trim()) {
        payload.newPassword = newPassword.trim();
      }
      const res = await userService.updateUser(selectedUser._id, payload);
      if (res.success) {
        notifySuccess(res.message);
        setEditModalOpen(false);
        fetchUsers();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to update account.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (u) => {
    if (u.role === 'ADMIN') return;
    try {
      const res = await userService.updateUser(u._id, { active: !u.active });
      if (res.success) {
        notifySuccess(`${u.team} account ${!u.active ? 'activated' : 'deactivated'}.`);
        fetchUsers();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to toggle account status.');
    }
  };

  if (loading) {
    return <LoadingSpinner text="Loading fixed team accounts..." />;
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Users className="w-6 h-6 text-[#F58220]" />
            <h2 className="text-xl sm:text-2xl font-black text-[#20252B] tracking-tight">
              Fixed Team Account Management
            </h2>
          </div>
          <p className="text-xs text-gray-500 mt-1">
            Manage credentials and active access for the 5 authorized VISTEON Proto Lab accounts
          </p>
        </div>

        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gray-100 text-gray-700 text-xs font-bold border border-gray-200">
          <Lock className="w-3.5 h-3.5 text-[#F58220]" />
          5 Fixed Team Accounts Only
        </span>
      </div>

      <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-4 text-xs text-blue-900 flex items-start gap-2.5">
        <ShieldCheck className="w-4 h-4 text-blue-600 flex-shrink-0 mt-0.5" />
        <div>
          <strong>Strict Identity Governance:</strong> Public registration and arbitrary team creation are disabled. Each of the five team identities (<strong>ADMIN, FLA, WIP PROTO, WIP VIPRA, WIP WARRANTY</strong>) has immutable permissions enforced on the backend. Passwords are stored using bcrypt hashing.
        </div>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
        <div className={TABLE_SCROLL_CONTAINER}>
          <table className="w-full text-left text-xs whitespace-nowrap">
            <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
              <tr>
                <th className={`${TH_FROZEN_PART} py-3 px-3 sm:px-4`}>Fixed Team</th>
                <th className={`${TH_FROZEN_ACTIONS} py-3 px-2 sm:px-4 text-center`}>Actions</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Account Name</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4 text-center`}>Status</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Login Email</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Role Key</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {users
                .slice((currentPage - 1) * pageLimit, currentPage * pageLimit)
                .map((u) => (
                <tr key={u._id} className="group hover:bg-gray-50/70">
                  <td className={`${TD_FROZEN_PART} bg-white group-hover:bg-gray-50 py-3 px-3 sm:px-4`}>
                    <TeamBadge team={u.team} />
                  </td>
                  <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-gray-50 py-3 px-2 sm:px-4 text-center`}>
                    <div className="inline-flex items-center gap-1.5 sm:gap-2">
                      <button
                        onClick={() => openEditModal(u)}
                        className="inline-flex items-center gap-1 px-2 sm:px-3 py-1.5 rounded-lg text-[11px] font-bold text-[#20252B] bg-gray-100 hover:bg-gray-200"
                      >
                        <Edit className="w-3.5 h-3.5 text-[#F58220]" />
                        <span className="hidden sm:inline">Edit / Reset Password</span>
                        <span className="sm:hidden">Edit</span>
                      </button>

                      {u.role !== 'ADMIN' && (
                        <button
                          onClick={() => handleToggleActive(u)}
                          className={`px-2 sm:px-2.5 py-1.5 rounded-lg text-[11px] font-bold border ${
                            u.active
                              ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                              : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                          }`}
                        >
                          {u.active ? 'Deactivate' : 'Activate'}
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="py-3 px-4 font-bold text-[#20252B]">{u.name}</td>
                  <td className="py-3 px-4 text-center">
                    {u.active ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <CheckCircle2 className="w-3 h-3" /> Active
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                        <XCircle className="w-3 h-3" /> Inactive
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 font-mono text-gray-700">{u.email}</td>
                  <td className="py-3 px-4 font-mono text-gray-600 font-semibold">{u.role}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination
          currentPage={currentPage}
          totalPages={Math.ceil(users.length / pageLimit) || 1}
          totalItems={users.length}
          limit={pageLimit}
          onPageChange={(p) => setCurrentPage(p)}
          onLimitChange={(newLimit) => {
            setPageLimit(newLimit);
            setCurrentPage(1);
          }}
        />
      </div>

      {/* Edit Fixed User Modal */}
      <Modal
        isOpen={editModalOpen}
        onClose={() => setEditModalOpen(false)}
        title={`Manage Account — ${selectedUser?.team || ''}`}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleSave} className="space-y-4 text-xs">
          <div className="p-3 bg-gray-50 border border-gray-200 rounded-lg flex items-center justify-between">
            <span className="font-bold text-gray-600 uppercase">Assigned Team (Locked)</span>
            <TeamBadge team={selectedUser?.team} />
          </div>

          <div>
            <label className="block font-bold text-gray-700 uppercase mb-1">Display Name</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
            />
          </div>

          <div>
            <label className="block font-bold text-gray-700 uppercase mb-1">Login Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
            />
          </div>

          <div>
            <label className="block font-bold text-gray-700 uppercase mb-1 flex items-center gap-1">
              <KeyRound className="w-3.5 h-3.5 text-[#F58220]" />
              Reset Password (Optional)
            </label>
            <input
              type="password"
              placeholder="Leave blank to keep existing password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
            />
            <p className="text-[10px] text-gray-400 mt-1">Minimum 6 characters. Hashed securely with bcrypt.</p>
          </div>

          {selectedUser?.role !== 'ADMIN' && (
            <label className="flex items-center gap-2 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={active}
                onChange={(e) => setActive(e.target.checked)}
                className="rounded text-[#F58220]"
              />
              <span className="font-semibold text-gray-700">Account Active (Allow Login)</span>
            </label>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-gray-100">
            <button
              type="button"
              onClick={() => setEditModalOpen(false)}
              className="px-4 py-2 font-semibold text-gray-700 bg-gray-100 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-lg"
            >
              {saving ? 'Saving...' : 'Save Account'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
