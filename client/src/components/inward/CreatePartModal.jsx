import React, { useState, useEffect, useMemo } from 'react';
import Modal from '../common/Modal';
import BarcodeRenderer from '../common/BarcodeRenderer';
import { inventoryService } from '../../services/inventoryService';
import { teamInventoryService } from '../../services/teamInventoryService';
import { useNotification } from '../../context/NotificationContext';
import { getTodayISTDateInput } from '../../utils/dateTime';
import {
  DEFAULT_PROGRAM,
  CUSTOM_PROGRAM_OPTION,
  CUSTOM_BIN_OPTION,
  FALLBACK_PROGRAMS,
  DESTINATION_TEAMS,
  buildFlaRackOptions,
  getBinsForFlaRack,
} from '../../utils/flaInwardConfig';
import { PlusCircle, Info, Lock, CheckCircle2, Printer } from 'lucide-react';

export default function CreatePartModal({ isOpen, onClose, onSuccess, onPrintBarcode }) {
  const { notifySuccess, notifyError } = useNotification();

  const buildInitialForm = () => ({
    partNumber: '',
    mpn: '',
    supplierName: '',
    trackingId: '',
    destination: '',
    poNumber: '',
    program: DEFAULT_PROGRAM,
    customProgram: '',
    trackingMode: 'QUANTITY',
    quantity: '',
    minStockThreshold: '10',
    rack: '',
    bin: '',
    customBin: '',
    remarks: '',
    inwardDate: getTodayISTDateInput(),
  });

  const [formData, setFormData] = useState(buildInitialForm);
  const [programsList, setProgramsList] = useState(FALLBACK_PROGRAMS);
  const [flaRacks, setFlaRacks] = useState([]);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [createdItem, setCreatedItem] = useState(null);

  const loadPrograms = async () => {
    try {
      const res = await inventoryService.getPrograms();
      if (res?.success && Array.isArray(res.programs) && res.programs.length > 0) {
        setProgramsList(res.programs);
      }
    } catch {
      // Retain existing list silently on transient error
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
      // Fallback safely to fixed FLA rack & bin definitions
    }
  };

  useEffect(() => {
    if (isOpen) {
      setFormData((prev) => ({
        ...prev,
        inwardDate: getTodayISTDateInput(),
      }));
      loadPrograms();
      loadFlaLocations();
    }
  }, [isOpen]);

  const rackOptions = useMemo(() => buildFlaRackOptions(flaRacks), [flaRacks]);
  const allowedRacksUpper = useMemo(
    () => rackOptions.map((r) => r.value.toUpperCase()),
    [rackOptions]
  );

  const filteredBins = useMemo(
    () => getBinsForFlaRack(formData.rack, flaRacks),
    [formData.rack, flaRacks]
  );

  const handleClose = () => {
    setCreatedItem(null);
    setErrors({});
    onClose();
  };

  const resolveSelectedBin = () =>
    formData.bin === CUSTOM_BIN_OPTION ? formData.customBin.trim().toUpperCase() : formData.bin.trim().toUpperCase();

  const validateForm = () => {
    const errs = {};
    if (!formData.partNumber.trim()) errs.partNumber = 'Part Number is required';
    if (!formData.mpn.trim()) errs.mpn = 'MPN (Material Part Number) is required';
    if (!formData.destination || !DESTINATION_TEAMS.includes(formData.destination)) {
      errs.destination = 'Destination team is required (WIP PROTO, WIP VIPRA, or WIP WARRANTY)';
    }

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

    if (formData.quantity === '' || isNaN(Number(formData.quantity)) || Number(formData.quantity) < 0) {
      errs.quantity = 'Quantity must be 0 or a positive number';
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
        const nextBins = getBinsForFlaRack(value, flaRacks);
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
      const cleanTrackingId = formData.trackingId.trim().toUpperCase();

      const payload = {
        partNumber: formData.partNumber.trim().toUpperCase(),
        mpn: formData.mpn.trim().toUpperCase(),
        supplierName: formData.supplierName.trim(),
        ...(cleanTrackingId ? { trackingId: cleanTrackingId } : { trackingId: '' }),
        destination: formData.destination,
        ...(formData.poNumber.trim() ? { poNumber: formData.poNumber.trim().toUpperCase() } : {}),
        program: formData.program || DEFAULT_PROGRAM,
        ...(formData.program === CUSTOM_PROGRAM_OPTION
          ? { customProgram: formData.customProgram.trim() }
          : {}),
        trackingMode: formData.trackingMode,
        rack: cleanRack,
        bin: cleanBin,
        storageBox: `${cleanRack} / ${cleanBin}`,
        quantity: Number(formData.quantity),
        minStockThreshold: Number(formData.minStockThreshold),
        remarks: formData.remarks.trim(),
      };

      const res = await inventoryService.createPart(payload);
      if (res.success) {
        notifySuccess(res.message || 'Part registered successfully!');
        if (formData.program === CUSTOM_PROGRAM_OPTION && res.item?.program) {
          await loadPrograms();
        }
        setCreatedItem(res.item);
        setFormData(buildInitialForm());
        setErrors({});
        onSuccess?.(res.item);
      }
    } catch (err) {
      const msg = err.response?.data?.message || 'Failed to register component. Please verify details.';
      notifyError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title="Register New Component (Inward)" maxWidth="max-w-2xl">
      {createdItem ? (
        <div className="space-y-5 py-2">
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5" />
            <div className="text-xs text-emerald-900 space-y-1">
              <div className="font-bold text-sm text-emerald-950">
                Component Registered Successfully
              </div>
              <p>
                <span className="font-semibold">{createdItem.partNumber}</span>
                {createdItem.trackingId ? ` (${createdItem.trackingId})` : ''} has been saved to FLA Central Inventory at{' '}
                <span className="font-mono font-bold">{createdItem.storageBox}</span>
                {createdItem.destinationTeamLabel ? (
                  <> and assigned as incoming for <span className="font-bold">{createdItem.destinationTeamLabel}</span>.</>
                ) : '.'}
              </p>
            </div>
          </div>

          {/* Read-only System-Generated Barcode Display */}
          <div className="bg-gray-50 border border-gray-200 rounded-xl p-5 flex flex-col items-center text-center space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-gray-600">
              <Lock className="w-3.5 h-3.5 text-[#F58220]" />
              System-Generated Unique Barcode (Code 128)
            </div>
            <div className="bg-white border border-gray-200 rounded-lg px-4 py-3 shadow-2xs">
              <BarcodeRenderer value={createdItem.barcode} height={54} width={1.8} />
            </div>
            <div className="w-full max-w-sm">
              <input
                type="text"
                readOnly
                value={createdItem.barcode}
                className="w-full text-center px-3 py-1.5 text-xs font-mono font-bold bg-gray-100 text-[#20252B] border border-gray-300 rounded-lg cursor-not-allowed select-all"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-gray-100">
            <button
              type="button"
              onClick={() => setCreatedItem(null)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-[#F58220] bg-[#FFF3E8] hover:bg-[#FFE6CE] rounded-lg transition-colors"
            >
              <PlusCircle className="w-4 h-4" />
              Register Another Part
            </button>

            <div className="flex items-center gap-2.5">
              {onPrintBarcode && (
                <button
                  type="button"
                  onClick={() => {
                    const itemToPrint = createdItem;
                    handleClose();
                    onPrintBarcode(itemToPrint);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-[#20252B] bg-white border border-gray-300 hover:bg-gray-50 rounded-lg transition-colors"
                >
                  <Printer className="w-4 h-4 text-[#F58220]" />
                  Print Barcode Label
                </button>
              )}
              <button
                type="button"
                onClick={handleClose}
                className="px-5 py-2 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-lg shadow-xs transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="bg-blue-50/70 border border-blue-200/80 rounded-lg p-3.5 mb-5 flex items-start gap-2.5 text-xs text-blue-900">
            <Info className="w-4 h-4 flex-shrink-0 text-blue-600 mt-0.5" />
            <div>
              <span className="font-semibold">VISTEON Standard:</span> Code 128 barcodes are generated automatically on save and shown in Inventory Details. Assigning a Destination notifies the target WIP team while retaining stock in FLA Central until physical Issue confirmation.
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

            {/* Supplier Name & Optional PO Number */}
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

            {/* Optional Tracking ID & Required Destination */}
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
                  Destination Team <span className="text-red-500">*</span>
                </label>
                <select
                  name="destination"
                  value={formData.destination}
                  onChange={handleChange}
                  className={`w-full px-3 py-2 text-sm rounded-lg border bg-white ${
                    errors.destination ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
                  } focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
                >
                  <option value="" disabled>
                    Select Destination...
                  </option>
                  {DESTINATION_TEAMS.map((dest) => (
                    <option key={dest} value={dest}>
                      {dest}
                    </option>
                  ))}
                </select>
                {errors.destination && <p className="text-xs text-red-600 mt-1">{errors.destination}</p>}
              </div>
            </div>

            {/* Program, Quantities & Threshold */}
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
                  {programsList.map((prog) => (
                    <option key={prog} value={prog}>
                      {prog}
                    </option>
                  ))}
                  <option value={CUSTOM_PROGRAM_OPTION}>{CUSTOM_PROGRAM_OPTION}</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
                  Initial Quantity <span className="text-red-500">*</span>
                </label>
                <input
                  type="number"
                  name="quantity"
                  min="0"
                  step="1"
                  placeholder="e.g. 50"
                  value={formData.quantity}
                  onChange={handleChange}
                  className={`w-full px-3 py-2 text-sm rounded-lg border ${
                    errors.quantity ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
                  } focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
                />
                {errors.quantity && <p className="text-xs text-red-600 mt-1">{errors.quantity}</p>}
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
                  placeholder="e.g. 15"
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

            {/* Custom Program Name Input (shown only when Program === 'Custom') */}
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

            {/* Tracking Mode */}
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

            {/* Rack Dropdown, Filtered Bin Dropdown, Read-only IST Inward Date */}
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
                    {formData.rack ? 'Select Bin...' : 'Select Rack First...'}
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
                  title="System-controlled IST inward date (read-only)"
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
                onClick={handleClose}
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
                <PlusCircle className="w-4 h-4" />
                {submitting ? 'Registering Part...' : 'Create Part'}
              </button>
            </div>
          </form>
        </>
      )}
    </Modal>
  );
}
