import React, { useState, useEffect } from 'react';
import Modal from '../common/Modal';
import { RequestStatusBadge, TeamBadge } from '../common/Badge';
import { AlertTriangle, Ban } from 'lucide-react';

export default function CancelRequestModal({
  isOpen,
  onClose,
  request,
  onConfirm,
  loading = false,
}) {
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (isOpen) {
      setReason('');
    }
  }, [isOpen, request?._id]);

  if (!request) return null;

  const lineItems = request.items && request.items.length > 0 ? request.items : [];
  const componentSummary =
    lineItems.length > 1
      ? `${lineItems[0].partNumber} (+${lineItems.length - 1} more)`
      : request.partNumber;

  const handleSubmit = (e) => {
    e.preventDefault();
    if (loading) return;
    onConfirm?.(reason.trim());
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={loading ? () => {} : onClose}
      title={`Cancel Component Request — ${request.requestId}`}
      maxWidth="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        <div className="flex items-start gap-3 p-3.5 bg-rose-50 border border-rose-200 rounded-xl">
          <div className="p-2 rounded-full bg-rose-100 text-rose-600 shrink-0">
            <AlertTriangle className="w-4 h-4" />
          </div>
          <div>
            <p className="font-bold text-rose-900 text-xs">
              Confirm Request Cancellation
            </p>
            <p className="text-rose-800 mt-0.5 leading-relaxed">
              This will permanently mark request <span className="font-mono font-bold">{request.requestId}</span> as{' '}
              <span className="font-bold">CANCELLED</span> and notify FLA. No inventory quantities or stock transactions will be altered.
            </p>
          </div>
        </div>

        <div className="bg-gray-50 border border-gray-200 rounded-xl p-3.5 grid grid-cols-2 gap-3">
          <div>
            <span className="text-[10px] font-bold uppercase text-gray-400 block">Request ID</span>
            <span className="font-mono font-bold text-[#F58220]">{request.requestId}</span>
          </div>
          <div>
            <span className="text-[10px] font-bold uppercase text-gray-400 block">Current Status</span>
            <div className="mt-0.5 flex items-center gap-1.5">
              <RequestStatusBadge status={request.status} />
              <TeamBadge team={request.requestingTeam} />
            </div>
          </div>
          <div>
            <span className="text-[10px] font-bold uppercase text-gray-400 block">Component(s)</span>
            <span className="font-bold text-[#20252B]">{componentSummary}</span>
          </div>
          <div>
            <span className="text-[10px] font-bold uppercase text-gray-400 block">Requested Qty</span>
            <span className="font-mono font-bold text-[#20252B]">{request.requestedQuantity} units</span>
          </div>
        </div>

        <div>
          <label
            htmlFor="cancellation-reason"
            className="block text-xs font-bold text-gray-700 mb-1.5"
          >
            Cancellation Reason <span className="text-gray-400 font-normal">(Optional)</span>
          </label>
          <textarea
            id="cancellation-reason"
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={loading}
            placeholder="Optional: explain why this component request is no longer needed..."
            className="w-full px-3 py-2 text-xs bg-white border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:border-[#F58220] resize-none"
          />
          <div className="text-[10px] text-gray-400 text-right mt-1">
            {reason.length}/500 characters
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-gray-100">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="px-4 py-2 text-xs font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors disabled:opacity-50"
          >
            Keep Request
          </button>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg shadow-xs transition-colors disabled:opacity-60"
          >
            <Ban className="w-3.5 h-3.5" />
            {loading ? 'Cancelling...' : 'Confirm Cancel Request'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
