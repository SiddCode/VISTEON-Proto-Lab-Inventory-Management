import React, { useState, useEffect, useRef } from 'react';
import Modal from '../common/Modal';
import { teamInventoryService } from '../../services/teamInventoryService';
import { useNotification } from '../../context/NotificationContext';
import { TeamBadge } from '../common/Badge';
import { formatDateTimeIST } from '../../utils/dateTime';
import { MapPin, History, AlertCircle } from 'lucide-react';

export default function AssignTeamLocationModal({ isOpen, onClose, balance, onSuccess }) {
  const { notifySuccess, notifyError } = useNotification();

  const [racks, setRacks] = useState([]);
  const [loadingLocations, setLoadingLocations] = useState(false);
  const [selectedRack, setSelectedRack] = useState('');
  const [selectedPin, setSelectedPin] = useState('');
  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);
  const saveLockRef = useRef(false);

  const master = balance?.inventoryRecord || {};
  const isPending =
    !balance ||
    balance.locationStatus === 'LOCATION_PENDING' ||
    balance.rack === 'Location Pending';

  useEffect(() => {
    if (!isOpen || !balance) return;
    setRemarks('');

    const loadTeamLocations = async () => {
      setLoadingLocations(true);
      try {
        const res = await teamInventoryService.getTeamLocations({
          team: balance.owningTeam,
          includeInactive: 'false',
        });
        if (res.success) {
          const activeRacks = res.racks || [];
          setRacks(activeRacks);

          // Pre-select current location if assigned and still active, else first active rack/pin
          const currentRackMatch = activeRacks.find(
            (r) => r.name.toUpperCase() === (balance.rack || '').toUpperCase()
          );
          if (currentRackMatch) {
            setSelectedRack(currentRackMatch.name);
            const activePins = (currentRackMatch.pins || []).filter((p) => p.active !== false);
            const currentPinMatch = activePins.find(
              (p) => p.code.toUpperCase() === (balance.pin || '').toUpperCase()
            );
            setSelectedPin(currentPinMatch ? currentPinMatch.code : activePins[0]?.code || '');
          } else {
            const firstRack = activeRacks[0];
            setSelectedRack(firstRack ? firstRack.name : '');
            const firstPins = firstRack ? (firstRack.pins || []).filter((p) => p.active !== false) : [];
            setSelectedPin(firstPins[0]?.code || '');
          }
        }
      } catch (err) {
        notifyError(err.response?.data?.message || 'Failed to load team storage locations.');
      } finally {
        setLoadingLocations(false);
      }
    };

    loadTeamLocations();
  }, [isOpen, balance?._id]);

  if (!balance) return null;

  const isProto = balance.owningTeam === 'WIP_PROTO';
  const subLocLabel = isProto ? 'Bin' : 'Pin';
  const subLocPlural = isProto ? 'Bins' : 'Pins';

  const currentRackObj = racks.find((r) => r.name === selectedRack);
  const availablePinsForSelectedRack = currentRackObj
    ? (currentRackObj.pins || []).filter((p) => p.active !== false)
    : [];

  const handleRackChange = (nextRackName) => {
    setSelectedRack(nextRackName);
    const rackObj = racks.find((r) => r.name === nextRackName);
    const pins = rackObj ? (rackObj.pins || []).filter((p) => p.active !== false) : [];
    setSelectedPin(pins[0]?.code || '');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (saveLockRef.current || saving) return;

    if (!selectedRack || !selectedPin) {
      notifyError(`Please select both an active Rack and an active ${subLocLabel}.`);
      return;
    }

    saveLockRef.current = true;
    setSaving(true);
    try {
      const res = await teamInventoryService.assignLocation(balance._id, {
        rack: selectedRack,
        pin: selectedPin,
        remarks: remarks.trim(),
      });
      if (res.success) {
        notifySuccess(res.message);
        onSuccess?.(res.balance);
        onClose();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to save location.');
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  };

  const history = [...(balance.locationHistory || [])].reverse();

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isPending ? 'Assign Physical Storage Location' : 'Relocate Component Storage'}
      maxWidth="max-w-xl"
    >
      <div className="space-y-4 text-xs">
        {/* Read-Only Component Summary */}
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="text-[10px] font-bold uppercase text-gray-400 block">Part Number (Read-Only)</span>
              <span className="text-sm font-black text-[#20252B]">{master.partNumber}</span>
            </div>
            <TeamBadge team={balance.owningTeam.replace('_', ' ')} />
          </div>

          <div className="grid grid-cols-3 gap-3 pt-2 border-t border-gray-200">
            <div>
              <span className="text-[10px] font-bold uppercase text-gray-400 block">MPN</span>
              <span className="font-mono font-semibold text-gray-700">{master.mpn}</span>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-gray-400 block">Available Qty</span>
              <span className="font-mono font-black text-emerald-700 text-sm">{balance.availableQuantity} units</span>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-gray-400 block">Current Location</span>
              <span className={`font-mono font-bold ${isPending ? 'text-amber-700' : 'text-[#20252B]'}`}>
                {isPending ? 'Location Pending' : `${balance.rack} / ${balance.pin}`}
              </span>
            </div>
          </div>
        </div>

        {/* Assignment Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {loadingLocations ? (
            <div className="py-6 text-center text-gray-500">
              Loading {balance.owningTeam.replace('_', ' ')} Rack &amp; {subLocLabel} configuration...
            </div>
          ) : racks.length === 0 ? (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-2 text-amber-900">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              <div>
                No active Racks configured for {balance.owningTeam.replace('_', ' ')}. Contact your{' '}
                <strong>ADMIN</strong> to configure active Racks and {subLocPlural} under Rack Customization.
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] font-bold uppercase text-gray-700 mb-1">
                  Rack ({balance.owningTeam.replace('_', ' ')}) <span className="text-red-500">*</span>
                </label>
                <select
                  required
                  value={selectedRack}
                  onChange={(e) => handleRackChange(e.target.value)}
                  className="w-full px-3 py-2 text-xs sm:text-sm bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] font-semibold"
                >
                  <option value="">Select Rack...</option>
                  {racks.map((r) => (
                    <option key={r._id} value={r.name}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase text-gray-700 mb-1">
                  {subLocLabel} ({selectedRack || 'Select Rack'}) <span className="text-red-500">*</span>
                </label>
                <select
                  required
                  value={selectedPin}
                  onChange={(e) => setSelectedPin(e.target.value)}
                  disabled={!selectedRack || availablePinsForSelectedRack.length === 0}
                  className="w-full px-3 py-2 text-xs sm:text-sm bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] font-semibold disabled:bg-gray-100"
                >
                  <option value="">
                    {availablePinsForSelectedRack.length === 0 ? `No active ${subLocPlural} in Rack` : `Select ${subLocLabel}...`}
                  </option>
                  {availablePinsForSelectedRack.map((p) => (
                    <option key={p._id} value={p.code}>
                      {p.code}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div>
            <label className="block text-[10px] font-bold uppercase text-gray-700 mb-1">
              Location / Relocation Notes (Optional)
            </label>
            <input
              type="text"
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder={isPending ? 'e.g. Placed in anti-static tray on team rack' : 'e.g. Moved closer to test bench'}
              className="w-full px-3 py-2 text-xs bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || loadingLocations || !selectedRack || !selectedPin}
              className="inline-flex items-center gap-1.5 px-4 py-2 font-bold text-white bg-[#F58220] hover:bg-[#DF7215] disabled:bg-gray-300 rounded-lg shadow-xs"
            >
              <MapPin className="w-3.5 h-3.5" />
              {saving ? 'Saving Location...' : 'Save Location'}
            </button>
          </div>
        </form>

        {/* Preserved Location History */}
        {history.length > 0 && (
          <div className="border border-gray-200 rounded-xl overflow-hidden">
            <div className="bg-gray-50 px-3 py-2 border-b border-gray-200 font-bold text-gray-700 uppercase text-[10px] flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-[#F58220]" />
              Location Change History ({history.length})
            </div>
            <div className="max-h-40 overflow-y-auto divide-y divide-gray-100">
              {history.map((h, i) => (
                <div key={i} className="px-3 py-2 flex items-start justify-between gap-3 text-[11px]">
                  <div>
                    <span className="font-bold text-[#20252B]">{h.action}</span>
                    {h.fromRack ? (
                      <span className="text-gray-600 ml-1.5 font-mono">
                        {h.fromRack}/{h.fromPin} → <strong className="text-[#F58220]">{h.toRack}/{h.toPin}</strong>
                      </span>
                    ) : (
                      <span className="text-gray-600 ml-1.5 font-mono">
                        → <strong>{h.toRack} / {h.toPin}</strong>
                      </span>
                    )}
                    {h.remarks && <div className="text-gray-500 mt-0.5">{h.remarks}</div>}
                  </div>
                  <div className="text-right text-[10px] text-gray-400 whitespace-nowrap">
                    <div>{h.changedByName || 'System'}</div>
                    <div>{formatDateTimeIST(h.changedAt)}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
