import React, { useState, useEffect } from 'react';
import Modal from '../common/Modal';
import { requestService } from '../../services/requestService';
import { useAuth } from '../../context/AuthContext';
import { useNotification } from '../../context/NotificationContext';
import { Send, PackageCheck, AlertCircle, Lock } from 'lucide-react';

export default function SubmitRequestModal({ isOpen, onClose, component, onSuccess }) {
  const { user } = useAuth();
  const { notifySuccess, notifyError } = useNotification();

  const getDefaultRequiredDate = () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return d.toISOString().split('T')[0];
  };

  const [requestedQuantity, setRequestedQuantity] = useState('1');
  const [requiredDate, setRequiredDate] = useState(getDefaultRequiredDate());
  const [purpose, setPurpose] = useState('');
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen && component) {
      setRequestedQuantity('1');
      setRequiredDate(getDefaultRequiredDate());
      setPurpose('');
      setErrors({});
    }
  }, [isOpen, component]);

  if (!component) return null;

  const userTeam = user?.team || user?.role;

  const validate = () => {
    const errs = {};
    const qty = Number(requestedQuantity);
    if (!requestedQuantity || isNaN(qty) || qty <= 0 || !Number.isInteger(qty)) {
      errs.requestedQuantity = 'Requested quantity must be a positive whole number';
    } else if (qty > component.availableQuantity) {
      errs.requestedQuantity = `Cannot exceed available stock (${component.availableQuantity})`;
    }
    if (!requiredDate) {
      errs.requiredDate = 'Required date is mandatory';
    }
    if (!purpose.trim()) {
      errs.purpose = 'Purpose / Remarks is required';
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validate() || submitting) return;

    setSubmitting(true);
    try {
      const res = await requestService.createRequest({
        inventoryRecordId: component._id,
        requestedQuantity: Number(requestedQuantity),
        requiredDate,
        purpose: purpose.trim(),
      });
      if (res.success) {
        notifySuccess(res.message || `Request ${res.request?.requestId} submitted to FLA.`);
        onSuccess?.(res.request);
        onClose();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to submit component request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Request Component from FLA" maxWidth="max-w-xl">
      <div className="space-y-4">
        {/* Auto-populated component details */}
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 space-y-2.5 text-xs">
          <div className="flex items-center justify-between border-b border-gray-200 pb-2">
            <span className="font-bold text-[#20252B] flex items-center gap-1.5">
              <PackageCheck className="w-4 h-4 text-[#F58220]" />
              Selected Component Summary
            </span>
            <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold">
              Available: {component.availableQuantity}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="text-[10px] uppercase font-bold text-gray-400 block">Part Number</span>
              <span className="font-bold text-[#20252B]">{component.partNumber}</span>
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold text-gray-400 block">MPN</span>
              <span className="font-mono font-semibold text-gray-700">{component.mpn}</span>
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold text-gray-400 block">Tracking ID</span>
              <span className="font-mono font-semibold text-gray-700">{component.trackingId || '—'}</span>
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold text-gray-400 block">OEM Program</span>
              <span className="font-semibold text-gray-800">{component.program}</span>
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold text-gray-400 block">Source Inventory</span>
              <span className="font-semibold text-gray-700">
                {component.recordCount > 1
                  ? `FLA Central (${component.recordCount} Lots Combined)`
                  : 'FLA Central Inventory'}
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold text-gray-400 block">Requesting Team</span>
              <span className="inline-flex items-center gap-1 font-bold text-[#F58220]">
                <Lock className="w-3 h-3" /> {userTeam}
              </span>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block font-bold text-gray-700 uppercase tracking-wide mb-1">
                Requested Quantity <span className="text-red-500">*</span>
              </label>
              <input
                type="number"
                min="1"
                max={component.availableQuantity}
                step="1"
                value={requestedQuantity}
                onChange={(e) => {
                  setRequestedQuantity(e.target.value);
                  if (errors.requestedQuantity) setErrors((p) => ({ ...p, requestedQuantity: null }));
                }}
                className={`w-full px-3 py-2 text-sm rounded-lg border ${
                  errors.requestedQuantity ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
                } focus:outline-none focus:ring-2 focus:ring-[#F58220]`}
              />
              {errors.requestedQuantity ? (
                <p className="text-[11px] text-red-600 mt-1">{errors.requestedQuantity}</p>
              ) : (
                <p className="text-[10px] text-gray-400 mt-1">
                  Max requestable: {component.availableQuantity} units
                </p>
              )}
            </div>

            <div>
              <label className="block font-bold text-gray-700 uppercase tracking-wide mb-1">
                Required Date <span className="text-red-500">*</span>
              </label>
              <input
                type="date"
                value={requiredDate}
                onChange={(e) => {
                  setRequiredDate(e.target.value);
                  if (errors.requiredDate) setErrors((p) => ({ ...p, requiredDate: null }));
                }}
                className={`w-full px-3 py-2 text-sm rounded-lg border bg-white ${
                  errors.requiredDate ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
                } focus:outline-none focus:ring-2 focus:ring-[#F58220]`}
              />
              {errors.requiredDate && <p className="text-[11px] text-red-600 mt-1">{errors.requiredDate}</p>}
            </div>
          </div>

          <div>
            <label className="block font-bold text-gray-700 uppercase tracking-wide mb-1">
              Purpose / Project Remarks <span className="text-red-500">*</span>
            </label>
            <textarea
              rows={3}
              placeholder="Specify build stage, test bench, proto vehicle, or warranty validation purpose..."
              value={purpose}
              onChange={(e) => {
                setPurpose(e.target.value);
                if (errors.purpose) setErrors((p) => ({ ...p, purpose: null }));
              }}
              className={`w-full px-3 py-2 text-sm rounded-lg border resize-none ${
                errors.purpose ? 'border-red-500 bg-red-50/30' : 'border-gray-300'
              } focus:outline-none focus:ring-2 focus:ring-[#F58220]`}
            />
            {errors.purpose && <p className="text-[11px] text-red-600 mt-1">{errors.purpose}</p>}
          </div>

          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-start gap-2 text-[11px] text-amber-900">
            <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
            <span>
              Submitting a request notifies the <strong>FLA</strong> team. Inventory stock is reserved/deducted only when FLA explicitly issues the approved components.
            </span>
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
              disabled={submitting}
              className="inline-flex items-center gap-2 px-5 py-2 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-lg shadow-xs disabled:opacity-60"
            >
              <Send className="w-3.5 h-3.5" />
              {submitting ? 'Submitting Request...' : 'Submit Request'}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
