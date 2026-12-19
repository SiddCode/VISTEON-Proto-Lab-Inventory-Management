import React, { useState, useEffect } from 'react';
import { teamInventoryService } from '../../services/teamInventoryService';
import { useAuth } from '../../context/AuthContext';
import { useNotification } from '../../context/NotificationContext';
import { TeamBadge } from '../common/Badge';
import Pagination from '../common/Pagination';
import {
  MapPin,
  Plus,
  Edit2,
  Trash2,
  Check,
  X,
  Power,
  Lock,
  RefreshCw,
} from 'lucide-react';

const TEAM_TABS = [
  { key: 'FLA', label: 'FLA' },
  { key: 'WIP_PROTO', label: 'PROTO' },
  { key: 'WIP_VIPRA', label: 'VIPRA' },
  { key: 'WIP_WARRANTY', label: 'WARRANTY' },
];

export default function TeamStorageConfigPanel({ forcedTeam = null }) {
  const { user } = useAuth();
  const { notifySuccess, notifyError } = useNotification();

  const isAdmin = user?.role === 'ADMIN';
  const [selectedTeam, setSelectedTeam] = useState(forcedTeam || 'FLA');

  const [racks, setRacks] = useState([]);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);

  // Add Rack state
  const [newRackName, setNewRackName] = useState('');
  const [newRackStatus, setNewRackStatus] = useState('ACTIVE');
  const [newRackPins, setNewRackPins] = useState('');
  const [creatingRack, setCreatingRack] = useState(false);

  // Inline Edit Rack state
  const [editingRackId, setEditingRackId] = useState(null);
  const [editRackName, setEditRackName] = useState('');

  // Add Pin inputs per rack
  const [pinInputs, setPinInputs] = useState({});

  // Inline Edit Pin state
  const [editingPinKey, setEditingPinKey] = useState(null); // `${rackId}:${pinId}`
  const [editPinCode, setEditPinCode] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);

  const activeTeam = forcedTeam || selectedTeam;
  const isProto = activeTeam === 'WIP_PROTO';
  const subLocLabel = isProto ? 'Bin' : 'Pin';
  const subLocPlural = isProto ? 'Bins' : 'Pins';

  const fetchLocations = async () => {
    if (!isAdmin) {
      setLoading(false);
      setCanEdit(false);
      setRacks([]);
      return;
    }
    setLoading(true);
    try {
      const res = await teamInventoryService.getTeamLocations({
        team: activeTeam,
        includeInactive: 'true',
      });
      if (res.success) {
        setRacks(res.racks || []);
        setCanEdit(Boolean(res.canEdit));
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to load storage locations.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setCurrentPage(1);
    fetchLocations();
  }, [activeTeam, isAdmin]);

  const handleCreateRack = async (e) => {
    e.preventDefault();
    if (!isAdmin || !newRackName.trim() || creatingRack) return;

    const pinsArray = newRackPins
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    setCreatingRack(true);
    try {
      const res = await teamInventoryService.createRack({
        team: activeTeam,
        name: newRackName.trim(),
        active: newRackStatus === 'ACTIVE',
        pins: pinsArray,
      });
      if (res.success) {
        notifySuccess(res.message);
        setNewRackName('');
        setNewRackPins('');
        setNewRackStatus('ACTIVE');
        fetchLocations();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to add Rack.');
    } finally {
      setCreatingRack(false);
    }
  };

  const handleSaveRackEdit = async (rackId) => {
    if (!editRackName.trim()) {
      notifyError('Rack name cannot be empty.');
      return;
    }
    try {
      const res = await teamInventoryService.updateRack(rackId, { name: editRackName.trim() });
      if (res.success) {
        notifySuccess(res.message);
        setEditingRackId(null);
        fetchLocations();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to rename Rack.');
    }
  };

  const handleToggleRackActive = async (rack) => {
    try {
      const res = await teamInventoryService.updateRack(rack._id, { active: !rack.active });
      if (res.success) {
        notifySuccess(res.message);
        fetchLocations();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Cannot update Rack status.');
    }
  };

  const handleDeleteRack = async (rack) => {
    if (!window.confirm(`Delete Rack '${rack.name}' from ${activeTeam.replace('_', ' ')}?`)) return;
    try {
      const res = await teamInventoryService.deleteRack(rack._id);
      if (res.success) {
        notifySuccess(res.message);
        fetchLocations();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Cannot delete Rack.');
    }
  };

  const handleAddPin = async (e, rackId) => {
    e.preventDefault();
    const code = (pinInputs[rackId] || '').trim();
    if (!code) return;
    try {
      const res = await teamInventoryService.addPin(rackId, { code });
      if (res.success) {
        notifySuccess(res.message);
        setPinInputs((prev) => ({ ...prev, [rackId]: '' }));
        fetchLocations();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || `Failed to add ${subLocLabel}.`);
    }
  };

  const handleSavePinEdit = async (rackId, pinId) => {
    if (!editPinCode.trim()) {
      notifyError(`${subLocLabel} code cannot be empty.`);
      return;
    }
    try {
      const res = await teamInventoryService.updatePin(rackId, pinId, { code: editPinCode.trim() });
      if (res.success) {
        notifySuccess(res.message);
        setEditingPinKey(null);
        fetchLocations();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || `Failed to rename ${subLocLabel}.`);
    }
  };

  const handleTogglePinActive = async (rackId, pin) => {
    try {
      const res = await teamInventoryService.updatePin(rackId, pin._id, { active: !pin.active });
      if (res.success) {
        notifySuccess(res.message);
        fetchLocations();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || `Cannot update ${subLocLabel} status.`);
    }
  };

  const handleDeletePin = async (rackId, pin) => {
    if (!window.confirm(`Delete ${subLocLabel} '${pin.code}'?`)) return;
    try {
      const res = await teamInventoryService.deletePin(rackId, pin._id);
      if (res.success) {
        notifySuccess(res.message);
        fetchLocations();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || `Cannot delete ${subLocLabel}.`);
    }
  };

  if (!isAdmin) {
    return (
      <div className="bg-amber-50 border border-amber-200 rounded-xl p-6 flex items-center gap-3 text-xs text-amber-900">
        <Lock className="w-5 h-5 text-amber-700 shrink-0" />
        <div>
          <p className="font-bold text-sm">Admin-Only Rack Customization</p>
          <p className="mt-0.5 text-amber-800">
            Only System Administrators (ADMIN) can create, rename, activate, deactivate, or delete Racks &amp; Bins/Pins.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header + Team Switcher (ADMIN only) */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <MapPin className="w-5 h-5 text-[#F58220]" />
            <div>
              <h3 className="text-sm font-black text-[#20252B]">
                Admin Rack Customization ({activeTeam === 'FLA' ? 'FLA' : activeTeam.replace('WIP_', '')} Racks &amp; {subLocPlural})
              </h3>
              <p className="text-[11px] text-gray-500">
                Create, rename, and activate/deactivate team-specific Racks. Racks containing stock cannot be deleted — deactivate them instead to hide them from new selections while preserving existing stock.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <TeamBadge team={activeTeam.replace('_', ' ')} />
            <button
              type="button"
              onClick={fetchLocations}
              className="p-1.5 text-gray-500 hover:text-gray-700 bg-gray-50 border border-gray-200 rounded-lg"
              title="Refresh Locations"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {!forcedTeam && (
          <div className="flex flex-wrap gap-2 pt-2 border-t border-gray-100">
            {TEAM_TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setSelectedTeam(t.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  activeTeam === t.key
                    ? 'bg-[#20252B] text-white'
                    : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                }`}
              >
                {t.label} Racks
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Add Rack Form (ADMIN) */}
      {canEdit && (
        <form
          onSubmit={handleCreateRack}
          className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
        >
          <div className="sm:col-span-2">
            <label className="block text-[10px] font-bold uppercase text-gray-600 mb-1">
              Team <span className="text-red-500">*</span>
            </label>
            <select
              required
              value={activeTeam}
              onChange={(e) => setSelectedTeam(e.target.value)}
              disabled={Boolean(forcedTeam)}
              className="w-full px-3 py-2 text-xs font-semibold bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
            >
              {TEAM_TABS.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-3">
            <label className="block text-[10px] font-bold uppercase text-gray-600 mb-1">
              Rack Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              required
              value={newRackName}
              onChange={(e) => setNewRackName(e.target.value)}
              placeholder={activeTeam === 'FLA' ? 'e.g. Rack N or FG-K Rack' : isProto ? 'e.g. Proto K Rack' : 'e.g. RACK-3'}
              className="w-full px-3 py-2 text-xs bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-[10px] font-bold uppercase text-gray-600 mb-1">
              Status <span className="text-red-500">*</span>
            </label>
            <select
              required
              value={newRackStatus}
              onChange={(e) => setNewRackStatus(e.target.value)}
              className="w-full px-3 py-2 text-xs font-semibold bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
            >
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
            </select>
          </div>
          <div className="sm:col-span-3">
            <label className="block text-[10px] font-bold uppercase text-gray-600 mb-1">
              Initial {subLocPlural} (Optional)
            </label>
            <input
              type="text"
              value={newRackPins}
              onChange={(e) => setNewRackPins(e.target.value)}
              placeholder={isProto || activeTeam === 'FLA' ? 'e.g. BIN-01, BIN-02' : 'e.g. P-01, P-02'}
              className="w-full px-3 py-2 text-xs bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={creatingRack}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-lg shadow-2xs"
            >
              <Plus className="w-4 h-4" />
              {creatingRack ? 'Saving...' : 'Create Rack'}
            </button>
          </div>
        </form>
      )}

      {/* Racks & Pins Grid */}
      {loading ? (
        <div className="bg-white p-8 rounded-xl border border-gray-200 text-center text-xs text-gray-500">
          Loading storage Racks &amp; {subLocPlural}...
        </div>
      ) : racks.length === 0 ? (
        <div className="bg-white p-8 rounded-xl border border-gray-200 text-center text-xs text-gray-500">
          No Racks configured yet for {activeTeam.replace('_', ' ')}.
        </div>
      ) : (
        <>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {racks
            .slice((currentPage - 1) * pageLimit, currentPage * pageLimit)
            .map((rack) => (
            <div
              key={rack._id}
              className={`bg-white rounded-xl border shadow-xs overflow-hidden ${
                rack.active ? 'border-gray-200' : 'border-gray-200 opacity-70 bg-gray-50'
              }`}
            >
              {/* Rack Card Header */}
              <div className="px-4 py-3 bg-gray-50 border-b border-gray-200 flex items-center justify-between gap-2">
                {editingRackId === rack._id ? (
                  <div className="flex items-center gap-1.5 flex-1">
                    <input
                      type="text"
                      value={editRackName}
                      onChange={(e) => setEditRackName(e.target.value)}
                      className="px-2 py-1 text-xs font-bold border border-gray-300 rounded bg-white flex-1"
                    />
                    <button
                      type="button"
                      onClick={() => handleSaveRackEdit(rack._id)}
                      className="p-1 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded"
                      title="Save Rack Name"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingRackId(null)}
                      className="p-1 text-gray-500 hover:bg-gray-200 rounded"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-black text-sm text-[#20252B]">{rack.name}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                        rack.active
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-gray-200 text-gray-600 border-gray-300'
                      }`}
                    >
                      {rack.active ? 'Active' : 'Inactive'}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-orange-50 text-[#C96311] border border-orange-200">
                      {rack.componentCount || 0} SKU(s) stored
                    </span>
                  </div>
                )}

                {canEdit && editingRackId !== rack._id && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingRackId(rack._id);
                        setEditRackName(rack.name);
                      }}
                      className="p-1.5 text-gray-500 hover:text-blue-700 hover:bg-blue-50 rounded"
                      title="Rename Rack"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleRackActive(rack)}
                      className={`px-2 py-1 text-[10px] font-bold rounded border transition-colors ${
                        rack.active
                          ? 'text-amber-700 bg-amber-50 border-amber-200 hover:bg-amber-100'
                          : 'text-emerald-700 bg-emerald-50 border-emerald-200 hover:bg-emerald-100'
                      }`}
                      title={rack.active ? 'Deactivate Rack' : 'Activate Rack'}
                    >
                      {rack.active ? 'Deactivate' : 'Activate'}
                    </button>
                    <button
                      type="button"
                      disabled={(rack.componentCount || 0) > 0}
                      onClick={() => handleDeleteRack(rack)}
                      className="p-1.5 text-gray-500 hover:text-rose-700 hover:bg-rose-50 rounded disabled:opacity-35 disabled:cursor-not-allowed"
                      title={(rack.componentCount || 0) > 0 ? 'Contains stock — deactivate instead' : 'Delete Empty Rack'}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {/* Pins List & Add Pin Form */}
              <div className="p-4 space-y-3">
                <div className="flex flex-wrap gap-2">
                  {(rack.pins || []).length === 0 ? (
                    <span className="text-[11px] text-gray-400">No {subLocPlural} configured under this Rack.</span>
                  ) : (
                    rack.pins.map((pin) => {
                      const pKey = `${rack._id}:${pin._id}`;
                      return editingPinKey === pKey ? (
                        <div key={pin._id} className="inline-flex items-center gap-1 bg-white border border-[#F58220] rounded-lg px-2 py-1">
                          <input
                            type="text"
                            value={editPinCode}
                            onChange={(e) => setEditPinCode(e.target.value)}
                            className="w-20 text-[11px] font-mono font-bold focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => handleSavePinEdit(rack._id, pin._id)}
                            className="text-emerald-700 hover:text-emerald-900"
                          >
                            <Check className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingPinKey(null)}
                            className="text-gray-500"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <div
                          key={pin._id}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-mono ${
                            pin.active
                              ? 'bg-gray-50 border-gray-200 text-[#20252B]'
                              : 'bg-gray-100 border-gray-300 text-gray-400 line-through'
                          }`}
                        >
                          <span className="font-bold">{pin.code}</span>
                          {pin.componentCount > 0 && (
                            <span className="px-1 rounded bg-emerald-100 text-emerald-800 text-[9px] font-bold">
                              {pin.componentCount}
                            </span>
                          )}
                          {canEdit && (
                            <div className="inline-flex items-center gap-0.5 ml-1 border-l border-gray-300 pl-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingPinKey(pKey);
                                  setEditPinCode(pin.code);
                                }}
                                className="text-gray-400 hover:text-blue-700"
                                title={`Edit ${subLocLabel} Number`}
                              >
                                <Edit2 className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleTogglePinActive(rack._id, pin)}
                                className="text-gray-400 hover:text-amber-700"
                                title={pin.active ? `Disable Unused ${subLocLabel}` : `Enable ${subLocLabel}`}
                              >
                                <Power className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeletePin(rack._id, pin)}
                                className="text-gray-400 hover:text-rose-700"
                                title={`Delete Empty ${subLocLabel}`}
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>

                {canEdit && rack.active && (
                  <form onSubmit={(e) => handleAddPin(e, rack._id)} className="flex gap-2 pt-2 border-t border-gray-100">
                    <input
                      type="text"
                      value={pinInputs[rack._id] || ''}
                      onChange={(e) =>
                        setPinInputs((prev) => ({ ...prev, [rack._id]: e.target.value }))
                      }
                      placeholder={`Add ${subLocLabel} under ${rack.name} (e.g. ${isProto ? 'BIN-04' : 'P-04'})`}
                      className="flex-1 px-2.5 py-1.5 text-xs bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#F58220] focus:bg-white"
                    />
                    <button
                      type="submit"
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold text-white bg-[#20252B] hover:bg-gray-800 rounded-lg"
                    >
                      <Plus className="w-3.5 h-3.5 text-[#F58220]" />
                      Add {subLocLabel}
                    </button>
                  </form>
                )}
              </div>
            </div>
          ))}
        </div>
        <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
          <Pagination
            currentPage={currentPage}
            totalPages={Math.ceil(racks.length / pageLimit) || 1}
            totalItems={racks.length}
            limit={pageLimit}
            onPageChange={(p) => setCurrentPage(p)}
            onLimitChange={(newLimit) => {
              setPageLimit(newLimit);
              setCurrentPage(1);
            }}
          />
        </div>
        </>
      )}
    </div>
  );
}
