import React, { useState, useEffect, useMemo } from 'react';
import Modal from '../common/Modal';
import { inventoryService } from '../../services/inventoryService';
import { teamInventoryService } from '../../services/teamInventoryService';
import { useNotification } from '../../context/NotificationContext';
import { formatISTDateInput } from '../../utils/dateTime';
import {
  DEFAULT_PROGRAM,
  CUSTOM_PROGRAM_OPTION,
  CUSTOM_BIN_OPTION,
  FALLBACK_PROGRAMS,
  DESTINATION_TEAMS,
  TEAM_KEY_TO_DISPLAY,
  buildFlaRackOptions,
  getBinsForFlaRack,
} from '../../utils/flaInwardConfig';
import { Edit3, AlertCircle, Lock } from 'lucide-react';

export default function EditPartModal({ isOpen, onClose, part, onSuccess }) {
  const { notifySuccess, notifyError } = useNotification();

  const [formData, setFormData] = useState({
    partNumber: '',
    mpn: '',
    supplierName: '',
    supplierLocation: '',
    poNumber: '',
    trackingId: '',
    destination: '',
    program: DEFAULT_PROGRAM,
    customProgram: '',
    minStockThreshold: '10',
    trackingMode: 'QUANTITY',
    rack: '',
    bin: '',
    customBin: '',
    remarks: '',
    inwardDate: '',
  });

  const [programsList, setProgramsList] = useState(FALLBACK_PROGRAMS);
  const [flaRacks, setFlaRacks] = useState(null);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);

  const loadPrograms = async () => {
    try {
      const res = await inventoryService.getPrograms();
      if (res?.success && Array.isArray(res.programs) && res.programs.length > 0) {
        setProgramsList(res.programs);
      }
    } catch {
      // Retain existing list silently
    }
  };

  const loadFlaLocations = async () => {
    try {
      const res = await teamInventoryService.getTeamLocations({
        team: 'FLA',
        includeInactive: 'false',
      });
      if (res?.success && Array.isArray(res.racks)) {
        setFlaRacks(res.racks);
      }
    } catch {
      // Fallback to fixed FLA rack options
      setFlaRacks(null);
    }
  };

  useEffect(() => {
    if (isOpen) {
      loadPrograms();
      loadFlaLocations();
    }
  }, [isOpen]);

  const rackOptions = useMemo(
    () => buildFlaRackOptions(flaRacks, part?.rack),
    [flaRacks, part?.rack]
  );

  const allowedRacksUpper = useMemo(
    () => rackOptions.map((r) => r.value.toUpperCase()),
    [rackOptions]
  );

  useEffect(() => {
    if (!part) return;
    const displayRack =
      rackOptions.find((r) => r.value.toUpperCase() === String(part.rack || '').trim().toUpperCase())
        ?.value ||
      part.rack ||
      'Rack A';

    const destDisplay =
      part.destinationTeamLabel ||
      TEAM_KEY_TO_DISPLAY[part.destinationTeam] ||
      (DESTINATION_TEAMS.includes(part.destinationTeam) ? part.destinationTeam : '');

    setFormData({
      partNumber: part.partNumber || '',
      mpn: part.mpn || '',
      supplierName: part.supplierName || '',
      supplierLocation: part.supplierLocation || part.supplierDetails || '',
      poNumber: part.poNumber || '',
      trackingId: part.trackingId || '',
      destination: destDisplay,
      program: part.program || DEFAULT_PROGRAM,
      customProgram: '',
      minStockThreshold: String(part.minStockThreshold ?? 10),
      trackingMode: part.trackingMode || 'QUANTITY',
      rack: displayRack,
      bin: (part.bin || 'BIN-01').toUpperCase(),
      customBin: '',
      remarks: part.remarks || '',
      inwardDate: formatISTDateInput(part.lastInwardDate || part.createdAt),
    });
    setErrors({});
  }, [part, rackOptions]);

  const filteredBins = useMemo(
    () => getBinsForFlaRack(formData.rack, flaRacks, part?.bin),
    [formData.rack, flaRacks, part?.bin]
  );

  if (!part) return null;

  const resolveSelectedBin = () =>
    formData.bin === CUSTOM_BIN_OPTION ? formData.customBin.trim().toUpperCase() : formData.bin.trim().toUpperCase();

  const validateForm = () => {
    const errs = {};
    if (!formData.partNumber.trim()) errs.partNumber = 'Part Number is required';
    if (!formData.mpn.trim()) errs.mpn = 'MPN (Material Part Number) is required';

    if (formData.program === CUSTOM_PROGRAM_OPTION) {
      const customTrim = formData.customProgram.trim();
      if (!customTrim) {
        errs.customProgram = 'Please enter a custom Program name';
      } else if (
        customTrim.toLowerCase() === DEFAULT_PROGRAM.toLowerCase() ||
        customTrim.toLowerCase() === CUSTOM_PROGRAM_OPTION.toLowerCase()
      ) {
        errs.customProgram = `'${customTrim}' is a reserved option name`;
      } else {
        const duplicate = programsList.find((p) => p.toLowerCase() === customTrim.toLowerCase());
        if (duplicate) {
          errs.customProgram = `Program '${duplicate}' already exists. Select it from the dropdown instead.`;
        }
      }
    }

    if (
      formData.minStockThreshold === '' ||
      isNaN(Number(formData.minStockThreshold)) ||
      Number(formData.minStockThreshold) < 0
    ) {
      errs.minStockThreshold = 'Minimum Stock Threshold must be 0 or a positive number';
    }

    if (!formData.rack || !allowedRacksUpper.includes(formData.rack.trim().toUpperCase())) {
      errs.rack = 'Please select a valid FLA Rack';
    }

    const effectiveBin = resolveSelectedBin();
    if (!effectiveBin) {
      errs.bin = 'Bin Number / ID is required';
    }

    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleChange = (e) => {
    const { name, value } = e.target;
    if (name === 'inwardDate') return; // System-controlled IST date cannot be edited

    setFormData((prev) => {
      if (name === 'rack') {
        const nextBins = getBinsForFlaRack(value, flaRacks, part?.bin);
        const keepExistingBin =
          prev.bin === CUSTOM_BIN_OPTION ||
          (prev.bin && nextBins.includes(prev.bin.toUpperCase()));
        return {
          ...prev,
          rack: value,
          bin: keepExistingBin ? prev.bin : nextBins[0] || '',
        };
      }
      if (name === 'bin') {
        return {
          ...prev,
          bin: value,
          ...(value !== CUSTOM_BIN_OPTION ? { customBin: '' } : {}),
        };
      }
      return {
        ...prev,
        [name]: value,
        ...(name === 'program' && value !== CUSTOM_PROGRAM_OPTION ? { customProgram: '' } : {}),
      };
    });

    if (errors[name]) {
      setErrors((prev) => ({ ...prev, [name]: null }));
    }
    if (name === 'rack' && errors.bin) {
      setErrors((prev) => ({ ...prev, bin: null }));
    }
    if (name === 'program' && errors.customProgram) {
      setErrors((prev) => ({ ...prev, customProgram: null }));
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validateForm()) return;

    setSubmitting(true);
    try {
      const cleanRack = formData.rack.trim().toUpperCase();
      const cleanBin = resolveSelectedBin();

      const payload = {
        partNumber: formData.partNumber.trim().toUpperCase(),
        mpn: formData.mpn.trim().toUpperCase(),
        supplierName: formData.supplierName.trim(),
        supplierLocation: formData.supplierLocation.trim(),
        supplierDetails: formData.supplierLocation.trim(),
        poNumber: formData.poNumber.trim().toUpperCase(),
        trackingId: formData.trackingId.trim().toUpperCase(),
        program: formData.program || DEFAULT_PROGRAM,
        ...(formData.program === CUSTOM_PROGRAM_OPTION
          ? { customProgram: formData.customProgram.trim() }
          : {}),
        ...(formData.destination ? { destination: formData.destination } : {}),
        trackingMode: formData.trackingMode,
        rack: cleanRack,
        bin: cleanBin,
        storageBox: `${cleanRack} / ${cleanBin}`,
        minStockThreshold: Number(formData.minStockThreshold),
        remarks: formData.remarks.trim(),
      };

      const res = await inventoryService.updatePart(part._id, payload);

      if (res.success) {
        notifySuccess('Part details updated successfully');
        onSuccess?.(res.item);
        onClose();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to update component');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Edit Component Details (Inward)" maxWidth="max-w-2xl">
      <div className="bg-amber-50/70 border border-amber-200/80 rounded-lg p-3.5 mb-5 text-xs text-amber-900 flex items-start gap-2.5">
        <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
        <div>
          System Barcode, Inward Date, and Available Stock Quantity are protected. To adjust inventory quantities, use{' '}
          <span className="font-bold">Receive Stock</span> or <span className="font-bold">Outward</span>{' '}
          workflows to preserve audit history.
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Part Number & MPN */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Part Number <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              name="partNumber"
              placeholder="e.g. VP-IC-8200-RN"
              value={formData.partNumber}
              onChange={handleChange}
              className={`w-full px-3 py-2 text-sm uppercase rounded-lg border ${
                errors.partNumber ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
              } focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
            />
            {errors.partNumber && <p className="text-xs text-red-600 mt-1">{errors.partNumber}</p>}
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              MPN (Material Part Number) <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              name="mpn"
              placeholder="e.g. 24810-7294R"
              value={formData.mpn}
              onChange={handleChange}
              className={`w-full px-3 py-2 text-sm uppercase rounded-lg border ${
                errors.mpn ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
              } focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
            />
            {errors.mpn && <p className="text-xs text-red-600 mt-1">{errors.mpn}</p>}
          </div>
        </div>

        {/* Supplier Name & Supplier Location */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Supplier Name <span className="text-gray-400 font-normal">(Optional)</span>
            </label>
            <input
              type="text"
              name="supplierName"
              placeholder="e.g. Bosch Automotive / STMicroelectronics"
              value={formData.supplierName}
              onChange={handleChange}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Supplier Location <span className="text-gray-400 font-normal">(Optional)</span>
            </label>
            <input
              type="text"
              name="supplierLocation"
              placeholder="e.g. Pune Plant / Bengaluru Hub"
              value={formData.supplierLocation}
              onChange={handleChange}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            />
          </div>
        </div>

        {/* Optional PO Number & Tracking ID (read first lines below if split) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              PO Number <span className="text-gray-400 font-normal">(Optional)</span>
            </label>
            <input
              type="text"
              name="poNumber"
              placeholder="e.g. PO-2026-101 (leave blank if unavailable)"
              value={formData.poNumber}
              onChange={handleChange}
              className="w-full px-3 py-2 text-sm uppercase rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            />
          </div>
        </div>

        {/* Optional Tracking ID & Destination Team */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Tracking ID (Lot / Serial Unit) <span className="text-gray-400 font-normal">(Optional)</span>
            </label>
            <input
              type="text"
              name="trackingId"
              placeholder="e.g. TRK-RN-9021 (optional)"
              value={formData.trackingId}
              onChange={handleChange}
              className={`w-full px-3 py-2 text-sm uppercase font-mono rounded-lg border ${
                errors.trackingId ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
              } focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
            />
            {errors.trackingId && <p className="text-xs text-red-600 mt-1">{errors.trackingId}</p>}
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Destination Team
            </label>
            <select
              name="destination"
              value={formData.destination}
              onChange={handleChange}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 bg-white focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            >
              <option value="">Not Assigned</option>
              {DESTINATION_TEAMS.map((dest) => (
                <option key={dest} value={dest}>
                  {dest}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Program, Available Quantity (Read-Only) & Min Threshold */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Program
            </label>
            <select
              name="program"
              value={formData.program}
              onChange={handleChange}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 bg-white focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            >
              <option value={DEFAULT_PROGRAM}>{DEFAULT_PROGRAM}</option>
              {programsList.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
              <option value={CUSTOM_PROGRAM_OPTION}>{CUSTOM_PROGRAM_OPTION}</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1 flex items-center gap-1">
              Available Quantity
              <Lock className="w-3 h-3 text-gray-400" />
            </label>
            <input
              type="number"
              name="availableQuantity"
              value={part.availableQuantity ?? 0}
              readOnly
              disabled
              title="Quantity changes require Receive Stock or Outward workflows"
              className="w-full px-3 py-2 text-sm font-mono font-bold rounded-lg border border-gray-300 bg-gray-100 text-gray-600 cursor-not-allowed"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Min Threshold <span className="text-red-500">*</span>
            </label>
            <input
              type="number"
              name="minStockThreshold"
              min="0"
              step="1"
              value={formData.minStockThreshold}
              onChange={handleChange}
              className={`w-full px-3 py-2 text-sm rounded-lg border ${
                errors.minStockThreshold ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
              } focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
            />
            {errors.minStockThreshold && (
              <p className="text-xs text-red-600 mt-1">{errors.minStockThreshold}</p>
            )}
          </div>
        </div>

        {/* Custom Program Name Input */}
        {formData.program === CUSTOM_PROGRAM_OPTION && (
          <div className="bg-[#FFF3E8]/50 border border-[#F58220]/30 rounded-xl p-3">
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Custom Program Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              name="customProgram"
              placeholder="Enter new OEM / customer program name..."
              value={formData.customProgram}
              onChange={handleChange}
              className={`w-full px-3 py-2 text-sm bg-white rounded-lg border ${
                errors.customProgram ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
              } focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
            />
            {errors.customProgram && <p className="text-xs text-red-600 mt-1">{errors.customProgram}</p>}
          </div>
        )}

        {/* Tracking Mode & System-Generated Barcode ID (Read-Only) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Tracking Mode
            </label>
            <select
              name="trackingMode"
              value={formData.trackingMode}
              onChange={handleChange}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 bg-white focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
            >
              <option value="QUANTITY">QUANTITY (Lot / Batch Quantity)</option>
              <option value="SERIALIZED">SERIALIZED (Individual Serialized Unit)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1 flex items-center gap-1">
              Barcode ID (Code 128 — System Generated)
              <Lock className="w-3 h-3 text-gray-400" />
            </label>
            <input
              type="text"
              value={part.barcode || ''}
              readOnly
              disabled
              title="System-generated barcode cannot be edited manually"
              className="w-full px-3 py-2 text-sm font-mono font-bold rounded-lg border border-gray-300 bg-gray-100 text-gray-600 cursor-not-allowed"
            />
          </div>
        </div>

        {/* Rack Dropdown, Filtered Bin Dropdown, Read-Only Inward Date (IST) */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Rack Number <span className="text-red-500">*</span>
            </label>
            <select
              name="rack"
              value={formData.rack}
              onChange={handleChange}
              className={`w-full px-3 py-2 text-sm rounded-lg border bg-white ${
                errors.rack ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
              } focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
            >
              <option value="" disabled>
                Select Rack...
              </option>
              {rackOptions.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            {errors.rack && <p className="text-xs text-red-600 mt-1">{errors.rack}</p>}
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
              Bin Number / ID <span className="text-red-500">*</span>
            </label>
            <select
              name="bin"
              value={formData.bin}
              onChange={handleChange}
              disabled={!formData.rack}
              className={`w-full px-3 py-2 text-sm uppercase rounded-lg border ${
                !formData.rack ? 'bg-gray-100 text-gray-400 cursor-not-allowed' : 'bg-white'
              } ${
                errors.bin ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
              } focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
            >
              <option value="" disabled>
                Select Bin...
              </option>
              {filteredBins.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
              {formData.rack && <option value={CUSTOM_BIN_OPTION}>Custom Bin...</option>}
            </select>
            {formData.bin === CUSTOM_BIN_OPTION && (
              <input
                type="text"
                name="customBin"
                placeholder="Enter custom Bin ID (e.g. BIN-12)"
                value={formData.customBin}
                onChange={handleChange}
                className="mt-2 w-full px-3 py-1.5 text-xs uppercase rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220]"
              />
            )}
            {errors.bin && <p className="text-xs text-red-600 mt-1">{errors.bin}</p>}
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1 flex items-center gap-1">
              Inward Date (IST)
              <Lock className="w-3 h-3 text-gray-400" />
            </label>
            <input
              type="date"
              name="inwardDate"
              value={formData.inwardDate}
              readOnly
              disabled
              title="Inward Date is system-controlled and non-editable"
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 bg-gray-100 text-gray-600 cursor-not-allowed"
            />
          </div>
        </div>

        {/* Remarks */}
        <div>
          <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
            Remarks / Batch Notes (Optional)
          </label>
          <textarea
            name="remarks"
            rows={2}
            placeholder="Add supplier notes, incoming inspection references, or special instructions..."
            value={formData.remarks}
            onChange={handleChange}
            className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all resize-none"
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
            className={`inline-flex items-center gap-2 px-5 py-2 text-sm font-medium text-white rounded-lg shadow-sm bg-[#F58220] hover:bg-[#DF7215] focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all ${
              submitting ? 'opacity-70 cursor-not-allowed' : ''
            }`}
          >
            <Edit3 className="w-4 h-4" />
            {submitting ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
