import React, { useState, useEffect, useRef } from 'react';
import Modal from '../common/Modal';
import { inventoryService } from '../../services/inventoryService';
import { useNotification } from '../../context/NotificationContext';
import { ProgramBadge } from '../common/Badge';
import { Trash2, AlertTriangle, ShieldAlert, PowerOff, CheckCircle2 } from 'lucide-react';

export default function DeletePartModal({ isOpen, onClose, part, onSuccess }) {
  const { notifySuccess, notifyError } = useNotification();
  const [submitting, setSubmitting] = useState(false);
  const [blockedReason, setBlockedReason] = useState(null);
  const [confirmInput, setConfirmInput] = useState('');
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [serverError, setServerError] = useState('');
  const submitLockRef = useRef(false);

  useEffect(() => {
    if (isOpen) {
      setBlockedReason(null);
      setSubmitting(false);
      setConfirmInput('');
      setSubmitAttempted(false);
      setServerError('');
      submitLockRef.current = false;
    }
  }, [isOpen, part?._id]);

  if (!part) return null;

  const expectedPartNumber = String(part.partNumber ?? '');
  const isExactMatch = expectedPartNumber.length > 0 && confirmInput === expectedPartNumber;

  const getMismatchMessage = () => {
    if (isExactMatch) return '';
    if (confirmInput.length === 0) {
      return submitAttempted
        ? `Please enter the exact Part Number (${expectedPartNumber}) to confirm deletion.`
        : '';
    }
    if (confirmInput.trim() === expectedPartNumber) {
      return `Entered Part Number does not match "${expectedPartNumber}" (check leading or trailing spaces).`;
    }
    if (confirmInput.toLowerCase() === expectedPartNumber.toLowerCase()) {
      return `Entered Part Number does not match "${expectedPartNumber}" (match is exact and case-sensitive).`;
    }
    return `Entered Part Number does not match "${expectedPartNumber}".`;
  };

  const validationMessage = getMismatchMessage();

  const handleConfirmDelete = async (e) => {
    if (e) e.preventDefault();
    if (submitLockRef.current || submitting) return;

    setSubmitAttempted(true);
    setServerError('');

    if (!isExactMatch) {
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const res = await inventoryService.deletePart(part._id, {
        confirmPartNumber: confirmInput,
      });
      if (res.success) {
        notifySuccess(res.message || `Component ${part.partNumber} deleted.`);
        onSuccess?.();
        onClose();
      }
    } catch (err) {
      const data = err.response?.data;
      const errMsg = data?.message || 'Failed to delete component.';
      if (data?.canDeactivateInstead) {
        setBlockedReason(data);
        notifyError(errMsg);
      } else {
        setServerError(errMsg);
        notifyError(errMsg);
      }
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  const handleDeactivateInstead = async () => {
    if (submitLockRef.current || submitting) return;
    submitLockRef.current = true;
    setSubmitting(true);
    setServerError('');
    try {
      const res = await inventoryService.deactivatePart(part._id);
      if (res.success) {
        notifySuccess(res.message || `Component ${part.partNumber} deactivated cleanly.`);
        onSuccess?.();
        onClose();
      }
    } catch (err) {
      const errMsg = err.response?.data?.message || 'Failed to deactivate component.';
      setServerError(errMsg);
      notifyError(errMsg);
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={blockedReason ? 'Deletion Prevented — History Retained' : 'Confirm Component Deletion'}
      maxWidth="max-w-lg"
    >
      <form onSubmit={handleConfirmDelete} className="space-y-4">
        {/* Component Identity Card */}
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 text-xs space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-[10px] uppercase font-bold text-gray-500 block">Component Selected</span>
              <h4 className="text-base font-black text-[#20252B]" data-testid="delete-target-part-number">
                {part.partNumber}
              </h4>
              <p className="font-mono text-gray-600">MPN: {part.mpn}</p>
            </div>
            <ProgramBadge program={part.program} />
          </div>
          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-gray-200/80">
            <div>
              <span className="text-gray-500 block">Tracking ID</span>
              <span className="font-mono font-bold text-gray-800">{part.trackingId || '—'}</span>
            </div>
            <div>
              <span className="text-gray-500 block">System Barcode</span>
              <span className="font-mono font-bold text-gray-800">{part.barcode || '—'}</span>
            </div>
            <div>
              <span className="text-gray-500 block">FLA Available Stock</span>
              <span className="font-bold text-[#F58220]">{part.availableQuantity ?? 0} units</span>
            </div>
            <div>
              <span className="text-gray-500 block">Rack / Bin</span>
              <span className="font-mono font-semibold text-gray-800">
                {part.rack || '—'} / {part.bin || '—'}
              </span>
            </div>
          </div>
        </div>

        {blockedReason ? (
          <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex items-start gap-3 text-xs text-amber-950">
            <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <p className="font-bold text-amber-900">Cannot Delete Component With Stock or Transaction History</p>
              <p className="leading-relaxed">{blockedReason.message}</p>
              <p className="text-[11px] text-amber-800">
                You can safely <strong>deactivate</strong> this component so it stops appearing in active inventory while retaining all historical stock &amp; inward/outward audit records.
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 flex items-start gap-3 text-xs text-rose-900">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-1.5">
                <p className="font-bold text-rose-950">
                  This action will permanently delete this component. Enter the exact Part Number to confirm.
                </p>
                <p className="leading-relaxed text-rose-800">
                  Expected Part Number (exact, case-sensitive):{' '}
                  <code className="px-1.5 py-0.5 rounded bg-white border border-rose-200 font-mono font-bold text-rose-950">
                    {expectedPartNumber}
                  </code>
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="delete-confirm-part-number"
                className="block text-xs font-bold text-[#20252B]"
              >
                Enter Part Number <span className="text-rose-600">*</span>
              </label>
              <input
                id="delete-confirm-part-number"
                type="text"
                value={confirmInput}
                onChange={(e) => {
                  setConfirmInput(e.target.value);
                  if (serverError) setServerError('');
                }}
                placeholder="Enter Part Number"
                autoComplete="off"
                spellCheck={false}
                disabled={submitting}
                aria-invalid={Boolean(validationMessage)}
                className={`w-full px-3.5 py-2.5 text-sm font-mono rounded-lg border outline-none transition-colors ${
                  isExactMatch
                    ? 'border-emerald-500 bg-emerald-50/40 text-emerald-950 focus:ring-2 focus:ring-emerald-200'
                    : validationMessage
                    ? 'border-rose-400 bg-rose-50/40 text-rose-950 focus:ring-2 focus:ring-rose-200'
                    : 'border-gray-300 bg-white text-[#20252B] focus:border-[#F58220] focus:ring-2 focus:ring-orange-100'
                }`}
              />
              {validationMessage && (
                <p className="text-xs font-semibold text-rose-600" role="alert">
                  {validationMessage}
                </p>
              )}
              {isExactMatch && (
                <p className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Exact Part Number verified. Click Confirm Delete to proceed.
                </p>
              )}
              {serverError && (
                <p className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2" role="alert">
                  {serverError}
                </p>
              )}
            </div>
          </>
        )}

        <div className="flex items-center justify-end gap-3 pt-3 border-t border-gray-100">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 text-xs sm:text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
          >
            Cancel
          </button>

          {blockedReason ? (
            <button
              type="button"
              onClick={handleDeactivateInstead}
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-lg shadow-xs disabled:opacity-60"
            >
              <PowerOff className="w-4 h-4" />
              {submitting ? 'Deactivating...' : 'Deactivate Instead'}
            </button>
          ) : (
            <button
              type="submit"
              disabled={submitting || !isExactMatch}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-bold text-white rounded-lg shadow-xs transition-colors ${
                submitting || !isExactMatch
                  ? 'bg-rose-400 cursor-not-allowed opacity-60'
                  : 'bg-rose-600 hover:bg-rose-700'
              }`}
            >
              <Trash2 className="w-4 h-4" />
              {submitting ? 'Checking & Deleting...' : 'Confirm Delete'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}
