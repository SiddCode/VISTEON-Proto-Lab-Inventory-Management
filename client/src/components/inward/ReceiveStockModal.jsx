import React, { useState, useEffect, useMemo, useRef } from 'react';
import Modal from '../common/Modal';
import { stockService } from '../../services/stockService';
import { teamInventoryService } from '../../services/teamInventoryService';
import { useNotification } from '../../context/NotificationContext';
import { ProgramBadge } from '../common/Badge';
import { buildFlaRackOptions, getBinsForFlaRack, CUSTOM_BIN_OPTION } from '../../utils/flaInwardConfig';
import { getTodayISTDateInput } from '../../utils/dateTime';
import { ArrowDownToLine, Package, MapPin, Lock } from 'lucide-react';

export default function ReceiveStockModal({ isOpen, onClose, part, onSuccess }) {
  const { notifySuccess, notifyError } = useNotification();

  const [quantity, setQuantity] = useState('');
  const [rack, setRack] = useState('');
  const [bin, setBin] = useState('');
  const [customBin, setCustomBin] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [supplierLocation, setSupplierLocation] = useState('');
  const [flaRacks, setFlaRacks] = useState(null);
  const [referenceNumber, setReferenceNumber] = useState('');
  const [remarks, setRemarks] = useState('');
  const [inwardDate, setInwardDate] = useState(() => getTodayISTDateInput());
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const submitLockRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    teamInventoryService
      .getTeamLocations({ team: 'FLA', includeInactive: 'false' })
      .then((res) => {
        if (active && res?.success && Array.isArray(res.racks)) {
          setFlaRacks(res.racks);
        }
      })
      .catch(() => {
        if (active) setFlaRacks(null);
      });
    return () => {
      active = false;
    };
  }, [isOpen]);

  const rackOptions = useMemo(
    () => buildFlaRackOptions(flaRacks, part?.rack),
    [flaRacks, part?.rack]
  );

  const filteredBins = useMemo(
    () => getBinsForFlaRack(rack, flaRacks, part?.bin),
    [rack, flaRacks, part?.bin]
  );

  React.useEffect(() => {
    if (part && isOpen) {
      const displayRack =
        rackOptions.find((r) => r.value.toUpperCase() === String(part.rack || '').trim().toUpperCase())
          ?.value ||
        part.rack ||
        rackOptions[0]?.value ||
        'Rack A';
      setRack(displayRack);
      setBin((part.bin || 'BIN-01').toUpperCase());
      setCustomBin('');
      setSupplierName(part.supplierName || '');
      setSupplierLocation(part.supplierLocation || part.supplierDetails || '');
      setQuantity('');
      setReferenceNumber('');
      setRemarks('');
      setInwardDate(getTodayISTDateInput());
      setError('');
      setIdempotencyKey(
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `rcv-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      );
      submitLockRef.current = false;
    }
  }, [part, isOpen, rackOptions]);

  if (!part) return null;

  const effectiveBin = bin === CUSTOM_BIN_OPTION ? customBin.trim().toUpperCase() : bin.trim().toUpperCase();

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitLockRef.current || submitting) return;
    const parsedQty = Number(quantity);
    if (!quantity || isNaN(parsedQty) || parsedQty <= 0) {
      setError('Please enter a valid received quantity greater than 0');
      return;
    }
    if (!rack.trim()) {
      setError('Please select an active FLA Rack');
      return;
    }
    if (!effectiveBin) {
      setError('Please select or enter a valid Bin ID');
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    setError('');

    try {
      const cleanRackUpper = rack.trim().toUpperCase();
      const payload = {
        inventoryRecordId: part._id,
        quantity: parsedQty,
        rack: cleanRackUpper,
        bin: effectiveBin,
        storageBox: `${cleanRackUpper} / ${effectiveBin}`,
        supplierName: supplierName.trim(),
        supplierLocation: supplierLocation.trim(),
        supplierDetails: supplierLocation.trim(),
        referenceNumber: referenceNumber.trim(),
        remarks: remarks.trim(),
        inwardDate,
        idempotencyKey,
      };

      const res = await stockService.receiveStock(payload);
      if (res.success) {
        notifySuccess(
          `Stock updated: Added ${parsedQty} units. New available stock: ${res.item?.availableQuantity}`
        );
        onSuccess?.(res.item);
        onClose();
      }
    } catch (err) {
      const msg = err.response?.data?.message || 'Failed to record inward movement.';
      setError(msg);
      notifyError(msg);
    } finally {
      setSubmitting(false);
      submitLockRef.current = false;
    }
  };

  const currentStock = part.availableQuantity || 0;
  const newProjectedStock = currentStock + (Number(quantity) > 0 ? Number(quantity) : 0);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Receive Additional Stock (Inward)" maxWidth="max-w-xl">
      {/* Component Context Card */}
      <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 mb-5">
        <div className="flex items-start justify-between mb-2">
          <div>
            <h4 className="text-base font-bold text-[#20252B]">{part.partNumber}</h4>
            <div className="flex items-center gap-2 text-xs text-gray-500 font-mono mt-0.5">
              <span>MPN: {part.mpn}</span>
              <span>•</span>
              <span>TRK: {part.trackingId}</span>
            </div>
          </div>
          <ProgramBadge program={part.program} />
        </div>

        <div className="grid grid-cols-2 gap-3 mt-3 pt-3 border-t border-gray-200/60 text-xs">
          <div className="flex items-center gap-2">
            <Package className="w-4 h-4 text-[#F58220]" />
            <span className="text-gray-500">Current Stock:</span>
            <span className="font-bold text-gray-800 text-sm">{currentStock} units</span>
          </div>
          <div className="flex items-center gap-2">
            <MapPin className="w-4 h-4 text-[#F58220]" />
            <span className="text-gray-500">Rack / Bin:</span>
            <span className="font-bold text-gray-800">{part.rack || 'RACK-01'} / {part.bin || 'BIN-01'}</span>
          </div>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Quantity Received */}
        <div>
          <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
            Quantity Received <span className="text-red-500">*</span>
          </label>
          <div className="relative">
            <input
              type="number"
              min="1"
              step="1"
              placeholder="e.g. 25"
              autoFocus
              value={quantity}
              onChange={(e) => {
                setQuantity(e.target.value);
                setError('');
              }}
              className="w-full px-3 py-2 text-base font-semibold rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            />
          </div>
          {error && <p className="text-xs text-red-600 mt-1 font-medium">{error}</p>}
          {Number(quantity) > 0 && (
            <p className="text-xs text-emerald-600 mt-1 font-semibold flex items-center gap-1">
              ✓ Stock will update from {currentStock} → {newProjectedStock} units
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Rack & Bin */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              FLA Rack
            </label>
            <select
              value={rack}
              onChange={(e) => {
                const nextRack = e.target.value;
                const nextBins = getBinsForFlaRack(nextRack, flaRacks);
                setRack(nextRack);
                if (!nextBins.includes(bin)) {
                  setBin(nextBins[0] || 'BIN-01');
                  setCustomBin('');
                }
              }}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 bg-white focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            >
              {rackOptions.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Bin ID
            </label>
            <select
              value={bin}
              onChange={(e) => {
                setBin(e.target.value);
                if (e.target.value !== CUSTOM_BIN_OPTION) setCustomBin('');
              }}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 bg-white focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            >
              {filteredBins.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
              <option value={CUSTOM_BIN_OPTION}>{CUSTOM_BIN_OPTION}</option>
            </select>
            {bin === CUSTOM_BIN_OPTION && (
              <input
                type="text"
                placeholder="Enter Custom Bin ID (e.g. BIN-12)"
                value={customBin}
                onChange={(e) => setCustomBin(e.target.value)}
                className="w-full mt-2 px-3 py-2 text-sm uppercase rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220]"
              />
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Supplier Name & Supplier Location */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Supplier Name <span className="text-gray-400 font-normal">(Optional)</span>
            </label>
            <input
              type="text"
              placeholder="e.g. Bosch Automotive"
              value={supplierName}
              onChange={(e) => setSupplierName(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Supplier Location <span className="text-gray-400 font-normal">(Optional)</span>
            </label>
            <input
              type="text"
              placeholder="e.g. Pune Plant / Bengaluru"
              value={supplierLocation}
              onChange={(e) => setSupplierLocation(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Reference Number */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              PO / Challan No
            </label>
            <input
              type="text"
              placeholder="e.g. PO-VISTEON-89212"
              value={referenceNumber}
              onChange={(e) => setReferenceNumber(e.target.value)}
              className="w-full px-3 py-2 text-sm uppercase rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            />
          </div>

          {/* Inward Date */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1 flex items-center gap-1">
              Receipt Date (IST)
              <Lock className="w-3 h-3 text-gray-400" />
            </label>
            <input
              type="date"
              value={inwardDate}
              readOnly
              disabled
              title="System-controlled IST receipt date (read-only)"
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 bg-gray-100 text-gray-600 cursor-not-allowed"
            />
          </div>
        </div>

        {/* Remarks */}
        <div>
          <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
            Remarks
          </label>
          <input
            type="text"
            placeholder="e.g. Supplier batch re-stock, incoming QC passed"
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
            className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
          />
        </div>

        {/* Actions */}
        <div className="flex items-center justify-end gap-3 pt-4 border-t border-gray-100">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 focus:outline-none transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className={`inline-flex items-center gap-2 px-5 py-2 text-sm font-medium text-white rounded-lg shadow-sm bg-[#F58220] hover:bg-[#DF7215] focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#F58220] transition-all ${
              submitting ? 'opacity-70 cursor-not-allowed' : ''
            }`}
          >
            <ArrowDownToLine className="w-4 h-4" />
            {submitting ? 'Recording Inward...' : 'Confirm Stock Inward'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
