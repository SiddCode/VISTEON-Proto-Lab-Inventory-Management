import React, { useState, useEffect, useRef } from 'react';
import Modal from '../common/Modal';
import { requestService } from '../../services/requestService';
import { useNotification } from '../../context/NotificationContext';
import { ArrowUpFromLine, AlertTriangle } from 'lucide-react';

export default function IssueRequestModal({ isOpen, onClose, request, onSuccess }) {
  const { notifySuccess, notifyError } = useNotification();

  const [issueQuantity, setIssueQuantity] = useState('');
  const [remarks, setRemarks] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const [liveAvailable, setLiveAvailable] = useState(0);

  useEffect(() => {
    if (isOpen && request) {
      const remaining = Math.max(0, (request.acceptedQuantity || 0) - (request.issuedQuantity || 0));
      const available = request.inventoryRecord?.availableQuantity ?? 0;
      setLiveAvailable(available);
      setIssueQuantity(String(Math.min(remaining, available) || remaining));
      setRemarks('');
    }
  }, [isOpen, request]);

  if (!request) return null;

  const acceptedQty = request.acceptedQuantity || 0;
  const alreadyIssued = request.issuedQuantity || 0;
  const remainingAccepted = Math.max(0, acceptedQty - alreadyIssued);
  const parsedQty = Number(issueQuantity);
  const isInsufficient = parsedQty > liveAvailable;
  const exceedsRemaining = parsedQty > remainingAccepted;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isNaN(parsedQty) || parsedQty <= 0 || !Number.isInteger(parsedQty)) {
      notifyError('Please enter a valid positive whole number to issue.');
      return;
    }
    if (exceedsRemaining) {
      notifyError(`Cannot issue more than remaining accepted quantity (${remainingAccepted}).`);
      return;
    }
    if (isInsufficient) {
      notifyError(`Insufficient stock! Currently available: ${liveAvailable} units.`);
      return;
    }

    if (submitLockRef.current || submitting) {
      return;
    }

    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const res = await requestService.issueRequestComponents(request._id, {
        issueQuantity: parsedQty,
        remarks: remarks.trim(),
      });
      if (res.success) {
        notifySuccess(res.message);
        onSuccess?.(res.request);
        onClose();
      }
    } catch (err) {
      const data = err.response?.data;
      if (data?.availableQuantity !== undefined) {
        setLiveAvailable(data.availableQuantity);
      }
      notifyError(data?.message || 'Failed to issue components.');
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`Issue Components — ${request.requestId}`} maxWidth="max-w-lg">
      <div className="space-y-4 text-xs">
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 space-y-2">
          <div className="flex justify-between items-center">
            <span className="font-bold text-sm text-[#20252B]">{request.partNumber}</span>
            <span className="px-2 py-0.5 rounded bg-[#FFF3E8] text-[#C96311] font-bold">
              To: {request.requestingTeam}
            </span>
          </div>
          <div className="text-gray-500 font-mono">
            MPN: {request.mpn} • Tracking: {request.trackingId}
          </div>
          <div className="text-gray-500 font-mono">
            Location: {request.inventoryRecord?.storageBox || request.storageBox}
          </div>
        </div>

        {/* Fulfillment Progress */}
        <div className="grid grid-cols-4 gap-2 text-center">
          <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-lg">
            <span className="block text-[10px] font-bold text-blue-700 uppercase">Accepted</span>
            <span className="text-base font-black text-blue-900">{acceptedQty}</span>
          </div>
          <div className="p-2.5 bg-gray-50 border border-gray-200 rounded-lg">
            <span className="block text-[10px] font-bold text-gray-500 uppercase">Already Issued</span>
            <span className="text-base font-black text-gray-800">{alreadyIssued}</span>
          </div>
          <div className="p-2.5 bg-indigo-50 border border-indigo-200 rounded-lg">
            <span className="block text-[10px] font-bold text-indigo-700 uppercase">Remaining</span>
            <span className="text-base font-black text-indigo-900">{remainingAccepted}</span>
          </div>
          <div className={`p-2.5 rounded-lg border ${liveAvailable > 0 ? 'bg-emerald-50 border-emerald-200' : 'bg-rose-50 border-rose-200'}`}>
            <span className={`block text-[10px] font-bold uppercase ${liveAvailable > 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
              Live Stock
            </span>
            <span className={`text-base font-black ${liveAvailable > 0 ? 'text-emerald-900' : 'text-rose-800'}`}>
              {liveAvailable}
            </span>
          </div>
        </div>

        {isInsufficient && (
          <div className="bg-rose-50 border border-rose-200 rounded-lg p-3 flex items-start gap-2 text-rose-800">
            <AlertTriangle className="w-4 h-4 text-rose-600 flex-shrink-0 mt-0.5" />
            <div>
              <strong>Insufficient Stock:</strong> Only <strong>{liveAvailable}</strong> units available in inventory. Adjust the issue quantity for a partial issue or reject the request.
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block font-bold text-gray-700 uppercase tracking-wide mb-1">
              Quantity to Issue Now <span className="text-red-500">*</span>
            </label>
            <input
              type="number"
              min="1"
              max={remainingAccepted}
              step="1"
              value={issueQuantity}
              onChange={(e) => setIssueQuantity(e.target.value)}
              className="w-full px-3 py-2 text-sm font-bold rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220]"
            />
            <p className="text-[10px] text-gray-400 mt-1">
              Supports partial issue (&lt; {remainingAccepted}) or full fulfillment ({remainingAccepted}). Creates a linked OUTWARD transaction atomically.
            </p>
          </div>

          <div>
            <label className="block font-bold text-gray-700 uppercase tracking-wide mb-1">
              Handover / Dispatch Remarks (Optional)
            </label>
            <textarea
              rows={2}
              placeholder="Optional handover notes or batch remarks..."
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-gray-300 focus:outline-none focus:ring-2 focus:ring-[#F58220] resize-none"
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-gray-100">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || isInsufficient || exceedsRemaining || parsedQty <= 0}
              className="inline-flex items-center gap-2 px-5 py-2 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-lg shadow-xs disabled:opacity-50"
            >
              <ArrowUpFromLine className="w-3.5 h-3.5" />
              {submitting ? 'Issuing...' : 'Confirm Component Issue'}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
