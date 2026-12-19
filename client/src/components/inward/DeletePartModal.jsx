import React, { useState, useEffect } from 'react';
import Modal from '../common/Modal';
import { inventoryService } from '../../services/inventoryService';
import { useNotification } from '../../context/NotificationContext';
import { ProgramBadge } from '../common/Badge';
import { Trash2, AlertTriangle, ShieldAlert, PowerOff } from 'lucide-react';

export default function DeletePartModal({ isOpen, onClose, part, onSuccess }) {
  const { notifySuccess, notifyError } = useNotification();
  const [submitting, setSubmitting] = useState(false);
  const [blockedReason, setBlockedReason] = useState(null);

  useEffect(() => {
    if (isOpen) {
      setBlockedReason(null);
      setSubmitting(false);
    }
  }, [isOpen, part?._id]);

  if (!part) return null;

  const handleConfirmDelete = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await inventoryService.deletePart(part._id);
      if (res.success) {
        notifySuccess(res.message || `Component ${part.partNumber} deleted.`);
        onSuccess?.();
        onClose();
      }
    } catch (err) {
      const data = err.response?.data;
      if (data?.canDeactivateInstead) {
        setBlockedReason(data);
      } else {
        notifyError(data?.message || 'Failed to delete component.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeactivateInstead = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await inventoryService.deactivatePart(part._id);
      if (res.success) {
        notifySuccess(res.message || `Component ${part.partNumber} deactivated cleanly.`);
        onSuccess?.();
        onClose();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to deactivate component.');
    } finally {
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
      <div className="space-y-4">
        {/* Component Identity Card */}
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 text-xs space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-[10px] uppercase font-bold text-gray-500 block">Component Selected</span>
              <h4 className="text-base font-black text-[#20252B]">{part.partNumber}</h4>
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
          <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 flex items-start gap-3 text-xs text-rose-900">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold">Are you sure you want to delete component {part.partNumber}?</p>
              <p className="leading-relaxed">
                Permanent deletion is only allowed when zero stock and zero transaction/request history exist. Components with existing stock or history will never have their audit history silently erased and should be deactivated instead.
              </p>
            </div>
          </div>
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
              type="button"
              onClick={handleConfirmDelete}
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg shadow-xs disabled:opacity-60"
            >
              <Trash2 className="w-4 h-4" />
              {submitting ? 'Checking & Deleting...' : 'Confirm Delete'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
