import React, { useState, useEffect, useMemo } from 'react';
import Modal from '../common/Modal';
import { stockService } from '../../services/stockService';
import { useAuth } from '../../context/AuthContext';
import { useNotification } from '../../context/NotificationContext';
import { ProgramBadge, TeamBadge } from '../common/Badge';
import {
  ArrowUpFromLine,
  Package,
  MapPin,
  AlertTriangle,
  CheckCircle2,
  Barcode,
  ShieldAlert,
} from 'lucide-react';

const TEAM_DESTINATION_OPTIONS = {
  FLA: [
    { value: 'WIP_PROTO', label: 'WIP PROTO' },
    { value: 'WIP_VIPRA', label: 'WIP VIPRA' },
    { value: 'WIP_WARRANTY', label: 'WIP WARRANTY' },
  ],
  WIP_PROTO: [
    { value: 'FG_STORE', label: 'FG Store' },
    { value: 'WIP_VIPRA', label: 'WIP VIPRA' },
  ],
  WIP_VIPRA: [
    { value: 'FG_STORE', label: 'FG Store' },
    { value: 'WIP_PROTO', label: 'WIP PROTO' },
    { value: 'WIP_WARRANTY', label: 'WIP WARRANTY' },
  ],
  WIP_WARRANTY: [
    { value: 'FG_STORE', label: 'FG Store' },
    { value: 'WIP_PROTO', label: 'WIP PROTO' },
    { value: 'WIP_VIPRA', label: 'WIP VIPRA' },
  ],
};

const createIdempotencyKey = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `out-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export default function OutwardModal({ isOpen, onClose, part, sourceTeamOverride = '', onSuccess }) {
  const { user } = useAuth();
  const { notifySuccess, notifyError } = useNotification();

  const effectiveSourceTeam =
    user?.role === 'ADMIN'
      ? (sourceTeamOverride || part?.owningTeam || 'FLA')
      : (user?.role || 'FLA');

  const destinationOptions = useMemo(
    () => TEAM_DESTINATION_OPTIONS[effectiveSourceTeam] || TEAM_DESTINATION_OPTIONS.FLA,
    [effectiveSourceTeam]
  );

  const [quantity, setQuantity] = useState('');
  const [destination, setDestination] = useState('');
  const [poNumber, setPoNumber] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [supplierLocation, setSupplierLocation] = useState('');
  const [remarks, setRemarks] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const isWipSource = ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'].includes(effectiveSourceTeam);

  useEffect(() => {
    if (part && isOpen) {
      setQuantity('');
      setDestination('');
      setPoNumber(part.poNumber || '');
      setSupplierName('');
      setSupplierLocation('');
      setRemarks('');
      setIdempotencyKey(createIdempotencyKey());
      setError('');
    }
  }, [part, isOpen, effectiveSourceTeam]);

  if (!part) return null;

  const availableStock = part.availableQuantity ?? 0;
  const minThreshold = part.minStockThreshold ?? 10;
  const parsedQty = Number(quantity);
  const isQtyPositiveInt =
    quantity !== '' && Number.isFinite(parsedQty) && parsedQty > 0 && Number.isInteger(parsedQty);
  const hasInsufficientStock = quantity !== '' && parsedQty > availableStock;
  const remainingAfterDispatch = availableStock - (parsedQty > 0 ? parsedQty : 0);
  const showsThresholdWarning =
    isQtyPositiveInt && !hasInsufficientStock && remainingAfterDispatch <= minThreshold;

  const selectedDestLabel =
    destinationOptions.find((d) => d.value === destination)?.label || '';

  const locationDisplay =
    part.rack && part.pin
      ? `${part.rack} / ${part.pin}`
      : part.rack || part.bin
        ? `${part.rack || '—'} / ${part.bin || '—'}`
        : part.storageBox || 'Location Pending';

  const handleConfirmDispatch = async (e) => {
    e.preventDefault();
    if (submitting) return;
    setError('');

    if (!isQtyPositiveInt) {
      setError('Outward quantity must be a positive whole number greater than 0.');
      return;
    }

    if (parsedQty > availableStock) {
      setError(`Insufficient stock! Available: ${availableStock} units, Requested: ${parsedQty} units.`);
      return;
    }

    if (!destination) {
      setError('Please select a destination team.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        inventoryRecordId: part._id,
        trackingId: part.trackingId,
        quantity: parsedQty,
        destination,
        ...(user?.role === 'ADMIN' ? { sourceTeam: effectiveSourceTeam } : {}),
        ...(poNumber.trim() ? { poNumber: poNumber.trim().toUpperCase() } : {}),
        ...(isWipSource && supplierName.trim() ? { supplierName: supplierName.trim() } : {}),
        ...(isWipSource && supplierLocation.trim() ? { supplierLocation: supplierLocation.trim() } : {}),
        remarks: remarks.trim(),
        idempotencyKey,
      };

      const res = await stockService.issueStock(payload);
      if (res.success) {
        notifySuccess(
          res.message ||
            `Issued ${parsedQty} units of ${part.partNumber} to ${selectedDestLabel}. Remaining: ${res.remainingSourceQuantity} units.`
        );
        window.dispatchEvent(new CustomEvent('visteon:notifications-updated'));
        onSuccess?.(res);
        onClose();
      }
    } catch (err) {
      const msg = err.response?.data?.message || 'Failed to complete outward transfer.';
      setError(msg);
      notifyError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Issue / Transfer Component (Outward)" maxWidth="max-w-xl">
      {/* Issuing Team & Component Snapshot */}
      <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 mb-5">
        <div className="flex items-start justify-between gap-2 mb-2">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500">From:</span>
              <TeamBadge team={effectiveSourceTeam} />
            </div>
            <h4 className="text-base font-bold text-[#20252B]">{part.partNumber}</h4>
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500 font-mono mt-0.5">
              <span>MPN: {part.mpn}</span>
              <span>•</span>
              <span>TRK: {part.trackingId}</span>
              {part.barcode && (
                <>
                  <span>•</span>
                  <span className="inline-flex items-center gap-1 font-bold text-[#F58220] bg-orange-50 px-1.5 py-0.2 rounded border border-orange-200/60">
                    <Barcode className="w-3 h-3" /> {part.barcode}
                  </span>
                </>
              )}
            </div>
          </div>
          <ProgramBadge program={part.program} />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-3 pt-3 border-t border-gray-200/60 text-xs">
          <div className="flex items-center gap-2">
            <Package className="w-4 h-4 text-[#F58220]" />
            <div>
              <span className="text-gray-500 block text-[10px] uppercase font-semibold">Available Stock</span>
              <span className="font-extrabold text-base text-[#20252B]">{availableStock} units</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <MapPin className="w-4 h-4 text-[#F58220]" />
            <div>
              <span className="text-gray-500 block text-[10px] uppercase font-semibold">Source Location</span>
              <span className="font-bold text-gray-800">{locationDisplay}</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-500" />
            <div>
              <span className="text-gray-500 block text-[10px] uppercase font-semibold">Min Threshold</span>
              <span className="font-bold text-gray-800">{minThreshold} units</span>
            </div>
          </div>
        </div>
      </div>

      <form onSubmit={handleConfirmDispatch} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Outward Quantity */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Outward Quantity <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <input
                type="number"
                min="1"
                max={availableStock}
                step="1"
                placeholder={`1 to ${availableStock}`}
                autoFocus
                value={quantity}
                onChange={(e) => {
                  setQuantity(e.target.value);
                  setError('');
                }}
                className={`w-full px-3 py-2 text-base font-semibold rounded-lg border ${
                  hasInsufficientStock || error ? 'border-red-500 bg-red-50/20' : 'border-gray-300'
                } focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-gray-400">
                UNITS
              </span>
            </div>
          </div>

          {/* Dynamic Destination Team Dropdown (excludes logged-in team) */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Destination Team <span className="text-red-500">*</span>
            </label>
            <select
              value={destination}
              onChange={(e) => {
                setDestination(e.target.value);
                setError('');
              }}
              className="w-full px-3 py-2.5 text-sm font-semibold bg-white rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
              required
            >
              <option value="">Select destination team...</option>
              {destinationOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Quantity Summary & Live Inline Threshold Warning */}
        {isQtyPositiveInt && !hasInsufficientStock && (
          <div className="bg-gray-50 border border-gray-200 rounded-lg px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
            <span>
              Available: <strong className="text-[#20252B]">{availableStock}</strong>
            </span>
            <span>
              Outward: <strong className="text-[#F58220]">{parsedQty}</strong>
            </span>
            <span>
              Remaining: <strong className="text-[#20252B]">{remainingAfterDispatch}</strong>
            </span>
          </div>
        )}

        {showsThresholdWarning && (
          <div
            role="alert"
            className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-xs text-amber-950 flex items-start gap-2.5"
          >
            <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">
                Warning: Remaining stock will reach {remainingAfterDispatch}, which is at or below the minimum stock threshold of {minThreshold}.
              </div>
              <div className="text-[11px] text-amber-800 mt-0.5">
                Available: {availableStock} | Outward: {parsedQty} | Remaining: {remainingAfterDispatch}. You may still confirm outward if sufficient stock exists.
              </div>
            </div>
          </div>
        )}

        {hasInsufficientStock && (
          <div className="bg-rose-50 border border-rose-300 rounded-xl p-3 text-xs text-rose-800 font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 flex-shrink-0" />
            Insufficient stock! Only {availableStock} units available in {effectiveSourceTeam}.
          </div>
        )}

        {error && !hasInsufficientStock && (
          <p className="text-xs text-red-600 font-semibold flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
            {error}
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Optional PO Number */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              PO Number (Optional)
            </label>
            <input
              type="text"
              placeholder="e.g. PO-2026-101"
              value={poNumber}
              onChange={(e) => setPoNumber(e.target.value)}
              className="w-full px-3 py-2 text-sm uppercase rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            />
          </div>

          {/* Outward Timestamp (Server-Recorded IST) */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Outward Date &amp; Time
            </label>
            <div className="w-full px-3 py-2 text-xs font-semibold text-gray-700 bg-gray-50 rounded-lg border border-gray-200 flex items-center justify-between">
              <span>Auto-recorded on confirm</span>
              <span className="text-[10px] font-bold text-[#F58220] uppercase">IST (Asia/Kolkata)</span>
            </div>
          </div>
        </div>

        {isWipSource && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Optional Supplier Name */}
            <div>
              <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
                Supplier Name (Optional)
              </label>
              <input
                type="text"
                maxLength={120}
                placeholder="e.g. Bosch Automotive"
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
              />
            </div>

            {/* Optional Supplier Location */}
            <div>
              <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
                Supplier Location (Optional)
              </label>
              <input
                type="text"
                maxLength={120}
                placeholder="e.g. Chennai, Tamil Nadu"
                value={supplierLocation}
                onChange={(e) => setSupplierLocation(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
              />
            </div>
          </div>
        )}

        {/* Remarks */}
        <div>
          <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
            Remarks (Optional)
          </label>
          <input
            type="text"
            placeholder="e.g. Sub-assembly bench transfer or verification sample"
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
            className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
          />
        </div>

        <p className="text-[11px] text-gray-500 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
          {destination === 'FG_STORE' ? (
            <>Stock issued to <strong>FG Store</strong> is recorded in FG Store balances and audit history.</>
          ) : (
            <>Receiving team location starts as <strong>Location Pending</strong> (issuing {effectiveSourceTeam === 'WIP_PROTO' ? 'Rack/Bin' : 'Rack/Pin'} is never copied) and the receiving team is automatically notified.</>
          )}
        </p>

        {/* Actions */}
        <div className="flex items-center justify-end gap-3 pt-3 border-t border-gray-100">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || availableStock <= 0 || hasInsufficientStock || !destination || !isQtyPositiveInt}
            className="inline-flex items-center gap-2 px-5 py-2 text-sm font-bold text-white rounded-lg shadow-sm bg-[#F58220] hover:bg-[#DF7215] focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <CheckCircle2 className="w-4 h-4" />
            {submitting ? 'Confirming Outward...' : 'Confirm Outward'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
