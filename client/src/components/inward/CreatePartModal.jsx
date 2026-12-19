import React, { useState, useEffect, useMemo, useRef } from 'react';
import Modal from '../common/Modal';
import { inventoryService } from '../../services/inventoryService';
import { stockService } from '../../services/stockService';
import { teamInventoryService } from '../../services/teamInventoryService';
import { useNotification } from '../../context/NotificationContext';
import { getTodayISTDateInput } from '../../utils/dateTime';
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
import { PlusCircle, Info, Lock, AlertTriangle, ArrowDownToLine, Barcode } from 'lucide-react';

const createIdempotencyKey = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `inw-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export default function CreatePartModal({ isOpen, onClose, onSuccess }) {
  const { notifySuccess, notifyError } = useNotification();

  const buildInitialForm = () => ({
    partNumber: '',
    mpn: '',
    supplierName: '',
    supplierLocation: '',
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
  const [flaRacks, setFlaRacks] = useState(null);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const submitLockRef = useRef(false);

  // Live Part Number duplicate detection & Request Additional Quantity workflow state
  const [liveMatchedPart, setLiveMatchedPart] = useState(null);
  const [checkingDuplicate, setCheckingDuplicate] = useState(false);
  const [duplicatePart, setDuplicatePart] = useState(null);
  const [mode, setMode] = useState('CREATE'); // 'CREATE' | 'ADD_QUANTITY'
  const [targetExistingPart, setTargetExistingPart] = useState(null);
  const [idempotencyKey, setIdempotencyKey] = useState('');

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
      setFlaRacks(null);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setMode('CREATE');
      setTargetExistingPart(null);
      setDuplicatePart(null);
      setLiveMatchedPart(null);
      setCheckingDuplicate(false);
      setIdempotencyKey('');
      submitLockRef.current = false;
      setFormData({
        ...buildInitialForm(),
        inwardDate: getTodayISTDateInput(),
      });
      setErrors({});
      loadPrograms();
      loadFlaLocations();
    }
  }, [isOpen]);

  // Live case-insensitive duplicate Part Number check against FLA inventory
  useEffect(() => {
    if (!isOpen || mode !== 'CREATE') {
      return undefined;
    }
    const cleanPart = formData.partNumber.trim().toUpperCase();
    if (!cleanPart) {
      setLiveMatchedPart(null);
      setCheckingDuplicate(false);
      return undefined;
    }

    let cancelled = false;
    setCheckingDuplicate(true);
    const timer = setTimeout(async () => {
      try {
        const res = await inventoryService.checkPartNumber(cleanPart);
        if (!cancelled && res?.success) {
          setLiveMatchedPart(res.exists && res.item ? res.item : null);
        }
      } catch {
        if (!cancelled) setLiveMatchedPart(null);
      } finally {
        if (!cancelled) setCheckingDuplicate(false);
      }
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, mode, formData.partNumber]);

  const isAddMode = mode === 'ADD_QUANTITY' && Boolean(targetExistingPart);
  const rackOptions = useMemo(
    () => buildFlaRackOptions(flaRacks, isAddMode ? targetExistingPart?.rack : ''),
    [flaRacks, isAddMode, targetExistingPart?.rack]
  );
  const allowedRacksUpper = useMemo(
    () => rackOptions.map((r) => r.value.toUpperCase()),
    [rackOptions]
  );

  const filteredBins = useMemo(
    () => getBinsForFlaRack(formData.rack, flaRacks, isAddMode ? targetExistingPart?.bin : ''),
    [formData.rack, flaRacks, isAddMode, targetExistingPart?.bin]
  );

  const handleClose = () => {
    setErrors({});
    setDuplicatePart(null);
    setLiveMatchedPart(null);
    setTargetExistingPart(null);
    setMode('CREATE');
    setIdempotencyKey('');
    submitLockRef.current = false;
    onClose();
  };

  const startAdditionalInward = (existingRecord) => {
    const ex = existingRecord;
    if (!ex) return;
    const matchedRackOpt = buildFlaRackOptions(flaRacks, ex.rack).find(
      (r) => r.value.toUpperCase() === String(ex.rack || '').trim().toUpperCase()
    );
    const destDisplay =
      ex.destinationTeamLabel ||
      TEAM_KEY_TO_DISPLAY[ex.destinationTeam] ||
      formData.destination ||
      '';

    setTargetExistingPart(ex);
    setMode('ADD_QUANTITY');
    setDuplicatePart(null);
    setLiveMatchedPart(null);
    setIdempotencyKey(createIdempotencyKey());
    submitLockRef.current = false;
    setErrors({});
    setFormData((prev) => ({
      partNumber: ex.partNumber || prev.partNumber,
      mpn: ex.mpn || prev.mpn,
      supplierName: ex.supplierName || prev.supplierName || '',
      supplierLocation: ex.supplierLocation || ex.supplierDetails || prev.supplierLocation || '',
      trackingId: ex.trackingId || prev.trackingId || '',
      destination: destDisplay,
      poNumber: ex.poNumber || prev.poNumber || '',
      program: ex.program || DEFAULT_PROGRAM,
      customProgram: '',
      trackingMode: ex.trackingMode || 'QUANTITY',
      quantity: prev.quantity && Number(prev.quantity) > 0 ? prev.quantity : '',
      minStockThreshold: String(ex.minStockThreshold ?? (prev.minStockThreshold || '10')),
      rack: matchedRackOpt?.value || ex.rack || prev.rack,
      bin: (ex.bin || prev.bin || 'BIN-01').toUpperCase(),
      customBin: '',
      remarks: '',
      inwardDate: getTodayISTDateInput(),
    }));
  };

  const handleEnterAdditionalQuantity = () => {
    startAdditionalInward(duplicatePart);
  };

  const resolveSelectedBin = () =>
    formData.bin === CUSTOM_BIN_OPTION ? formData.customBin.trim().toUpperCase() : formData.bin.trim().toUpperCase();

  const validateForm = () => {
    const errs = {};
    if (!formData.partNumber.trim()) errs.partNumber = 'Part Number is required';
    if (!formData.mpn.trim()) errs.mpn = 'MPN (Material Part Number) is required';
    if (!isAddMode && (!formData.destination || !DESTINATION_TEAMS.includes(formData.destination))) {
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

    if (formData.quantity === '' || isNaN(Number(formData.quantity)) || (isAddMode ? Number(formData.quantity) <= 0 : Number(formData.quantity) < 0)) {
      errs.quantity = isAddMode
        ? 'Additional quantity must be greater than 0'
        : 'Quantity must be 0 or a positive number';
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
    if (submitLockRef.current || submitting) return;
    if (!validateForm()) return;

    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const cleanRack = formData.rack.trim().toUpperCase();
      const cleanBin = resolveSelectedBin();
      const cleanTrackingId = formData.trackingId.trim().toUpperCase();

      if (isAddMode && targetExistingPart) {
        const res = await stockService.receiveStock({
          inventoryRecordId: targetExistingPart._id,
          quantity: Number(formData.quantity),
          supplierName: formData.supplierName.trim(),
          supplierLocation: formData.supplierLocation.trim(),
          supplierDetails: formData.supplierLocation.trim(),
          trackingId: cleanTrackingId,
          destination: formData.destination,
          poNumber: formData.poNumber.trim().toUpperCase(),
          minStockThreshold: Number(formData.minStockThreshold),
          rack: cleanRack,
          bin: cleanBin,
          storageBox: `${cleanRack} / ${cleanBin}`,
          remarks: formData.remarks.trim(),
          idempotencyKey,
        });
        if (res.success) {
          notifySuccess(
            res.message ||
              `Added +${formData.quantity} units to ${targetExistingPart.partNumber}.`
          );
          setFormData(buildInitialForm());
          setErrors({});
          onSuccess?.(res.item);
          handleClose();
        }
        return;
      }

      const payload = {
        partNumber: formData.partNumber.trim().toUpperCase(),
        mpn: formData.mpn.trim().toUpperCase(),
        supplierName: formData.supplierName.trim(),
        supplierLocation: formData.supplierLocation.trim(),
        supplierDetails: formData.supplierLocation.trim(),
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
        setFormData(buildInitialForm());
        setErrors({});
        onSuccess?.(res.item);
        handleClose();
      }
    } catch (err) {
      const errData = err.response?.data;
      if (err.response?.status === 409 && errData?.code === 'PART_ALREADY_EXISTS' && errData?.existingPart) {
        setDuplicatePart(errData.existingPart);
        return;
      }
      const msg = errData?.message || 'Failed to register component. Please verify details.';
      notifyError(msg);
    } finally {
      setSubmitting(false);
      submitLockRef.current = false;
    }
  };

  return (
    <>
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={isAddMode ? 'Request Additional Quantity (Existing Part)' : 'Register New Component (Inward)'}
      maxWidth="max-w-2xl"
    >
        <>
          {isAddMode && targetExistingPart ? (
            <div className="bg-amber-50/90 border border-amber-200 rounded-lg p-3.5 mb-5 flex items-start justify-between gap-3 text-xs text-amber-950">
              <div className="flex items-start gap-2.5">
                <ArrowDownToLine className="w-4 h-4 flex-shrink-0 text-[#F58220] mt-0.5" />
                <div>
                  <span className="font-bold">Adding Stock to Existing Component ({targetExistingPart.partNumber}):</span> Existing stock is{' '}
                  <strong className="font-mono">{targetExistingPart.availableQuantity ?? 0} units</strong> ({targetExistingPart.rack} / {targetExistingPart.bin}). Original creation date and prior inward history remain preserved while creating a separate new inward receipt.
                </div>
              </div>
              {Number(formData.quantity) > 0 && (
                <div className="shrink-0 px-2.5 py-1 rounded-md bg-emerald-100 text-emerald-800 font-bold text-[11px] whitespace-nowrap">
                  New Total: {(targetExistingPart.availableQuantity ?? 0) + Number(formData.quantity)}
                </div>
              )}
            </div>
          ) : (
            <div className="bg-blue-50/70 border border-blue-200/80 rounded-lg p-3.5 mb-5 flex items-start gap-2.5 text-xs text-blue-900">
              <Info className="w-4 h-4 flex-shrink-0 text-blue-600 mt-0.5" />
              <div>
                <span className="font-semibold">VISTEON Standard:</span> Code 128 barcodes are generated automatically on save and shown in Inventory Details. Assigning a Destination notifies the target WIP team while retaining stock in FLA Central until physical Issue confirmation.
              </div>
            </div>
          )}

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
                  readOnly={isAddMode}
                  disabled={isAddMode}
                  className={`w-full px-3 py-2 text-sm uppercase rounded-lg border ${
                    isAddMode ? 'bg-gray-100 text-gray-600 cursor-not-allowed border-gray-300' : errors.partNumber ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
                  } focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
                />
                {errors.partNumber && <p className="text-xs text-red-600 mt-1">{errors.partNumber}</p>}
                {!isAddMode && checkingDuplicate && (
                  <p className="text-[11px] text-gray-400 mt-1">Checking existing Part Numbers...</p>
                )}
                {!isAddMode && liveMatchedPart && (
                  <div className="mt-2 p-2.5 rounded-lg bg-amber-50 border border-amber-300 space-y-2">
                    <p className="text-xs font-semibold text-amber-950">
                      This Part Number already exists. Do you want to inward additional quantity?
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-900">
                      <span>
                        Stock: <strong>{liveMatchedPart.availableQuantity ?? 0}</strong> • {liveMatchedPart.rack} / {liveMatchedPart.bin}
                      </span>
                      <button
                        type="button"
                        onClick={() => startAdditionalInward(liveMatchedPart)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-lg shadow-2xs transition-colors"
                      >
                        <ArrowDownToLine className="w-3.5 h-3.5" />
                        Request Additional Quantity
                      </button>
                    </div>
                  </div>
                )}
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
                  readOnly={isAddMode}
                  disabled={isAddMode}
                  className={`w-full px-3 py-2 text-sm uppercase rounded-lg border ${
                    isAddMode ? 'bg-gray-100 text-gray-600 cursor-not-allowed border-gray-300' : errors.mpn ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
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

            {/* Optional PO Number & Optional Tracking ID */}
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
                  readOnly={isAddMode && Boolean(targetExistingPart?.trackingId)}
                  disabled={isAddMode && Boolean(targetExistingPart?.trackingId)}
                  className={`w-full px-3 py-2 text-sm uppercase font-mono rounded-lg border ${
                    isAddMode && Boolean(targetExistingPart?.trackingId)
                      ? 'bg-gray-100 text-gray-600 cursor-not-allowed border-gray-300'
                      : errors.trackingId
                      ? 'border-red-500 bg-red-50/30'
                      : 'border-gray-300'
                  } focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
                />
                {errors.trackingId && <p className="text-xs text-red-600 mt-1">{errors.trackingId}</p>}
              </div>
            </div>

            {/* Required Destination & Program */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
                  Destination Team {!isAddMode && <span className="text-red-500">*</span>}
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

              <div>
                <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
                  Program
                </label>
                <select
                  name="program"
                  value={formData.program}
                  onChange={handleChange}
                  disabled={isAddMode}
                  className={`w-full px-3 py-2 text-sm rounded-lg border ${
                    isAddMode ? 'bg-gray-100 text-gray-600 cursor-not-allowed' : 'bg-white'
                  } border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
                >
                  <option value={DEFAULT_PROGRAM}>{DEFAULT_PROGRAM}</option>
                  {programsList.map((prog) => (
                    <option key={prog} value={prog}>
                      {prog}
                    </option>
                  ))}
                  {!isAddMode && <option value={CUSTOM_PROGRAM_OPTION}>{CUSTOM_PROGRAM_OPTION}</option>}
                </select>
              </div>
            </div>

            {/* Quantities & Threshold */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
                  {isAddMode ? 'Additional Quantity' : 'Initial Quantity'} <span className="text-red-500">*</span>
                </label>
                <input
                  type="number"
                  name="quantity"
                  min={isAddMode ? '1' : '0'}
                  step="1"
                  placeholder={isAddMode ? 'e.g. 30' : 'e.g. 50'}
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

            {/* Tracking Mode & System Barcode Info */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
                  Tracking Mode
                </label>
                <select
                  name="trackingMode"
                  value={formData.trackingMode}
                  onChange={handleChange}
                  disabled={isAddMode}
                  className={`w-full px-3 py-2 text-sm rounded-lg border ${
                    isAddMode ? 'bg-gray-100 text-gray-600 cursor-not-allowed' : 'bg-white'
                  } border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all`}
                >
                  <option value="QUANTITY">QUANTITY (Lot / Batch Quantity)</option>
                  <option value="SERIALIZED">SERIALIZED (Individual Serialized Unit)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1 flex items-center gap-1">
                  System Barcode (Code 128)
                  <Lock className="w-3 h-3 text-gray-400" />
                </label>
                <div className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-gray-300 bg-gray-100 text-gray-700 flex items-center gap-2">
                  <Barcode className="w-4 h-4 text-[#F58220] shrink-0" />
                  <span className="truncate">
                    {isAddMode && targetExistingPart?.barcode
                      ? targetExistingPart.barcode
                      : 'Auto-generated (Code 128) on save'}
                  </span>
                </div>
              </div>
            </div>

            {/* Custom Program Name Input (shown only when Program === 'Custom') */}
            {!isAddMode && formData.program === CUSTOM_PROGRAM_OPTION && (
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
                {isAddMode ? <ArrowDownToLine className="w-4 h-4" /> : <PlusCircle className="w-4 h-4" />}
                {submitting
                  ? isAddMode
                    ? 'Adding Quantity...'
                    : 'Registering Part...'
                  : isAddMode
                  ? 'Confirm Additional Quantity'
                  : 'Create Part'}
              </button>
            </div>
          </form>
        </>
    </Modal>

    {/* Existing Part Number Detection Popup */}
    <Modal
      isOpen={Boolean(duplicatePart)}
      onClose={() => setDuplicatePart(null)}
      title="Part Number Already Exists"
      maxWidth="max-w-md"
    >
      {duplicatePart && (
        <div className="space-y-4">
          <div className="flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-xl p-4">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-xs sm:text-sm text-amber-950 font-medium leading-relaxed">
              This component already exists in inventory. Would you like to add additional quantity to the existing component?
            </p>
          </div>

          <div className="bg-gray-50 border border-gray-200 rounded-xl p-3.5 text-xs grid grid-cols-2 gap-2.5">
            <div>
              <span className="text-gray-500 block">Part Number</span>
              <span className="font-bold text-[#20252B]">{duplicatePart.partNumber}</span>
            </div>
            <div>
              <span className="text-gray-500 block">MPN</span>
              <span className="font-mono font-bold text-[#20252B]">{duplicatePart.mpn}</span>
            </div>
            <div>
              <span className="text-gray-500 block">Program</span>
              <span className="font-semibold text-gray-800">{duplicatePart.program}</span>
            </div>
            <div>
              <span className="text-gray-500 block">Current FLA Stock</span>
              <span className="font-bold text-[#F58220]">{duplicatePart.availableQuantity ?? 0} units</span>
            </div>
            <div className="col-span-2">
              <span className="text-gray-500 block">Rack / Bin Location</span>
              <span className="font-mono font-semibold text-gray-800">
                {duplicatePart.rack} / {duplicatePart.bin}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-gray-100">
            <button
              type="button"
              onClick={() => setDuplicatePart(null)}
              className="px-4 py-2 text-xs sm:text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleEnterAdditionalQuantity}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-lg shadow-xs"
            >
              <ArrowDownToLine className="w-4 h-4" />
              Request Additional Quantity
            </button>
          </div>
        </div>
      )}
    </Modal>
    </>
  );
}
