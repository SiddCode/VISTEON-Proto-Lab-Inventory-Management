import React, { useState, useEffect, useRef } from 'react';
import Modal from '../common/Modal';
import { requestService } from '../../services/requestService';
import { useNotification } from '../../context/NotificationContext';
import { RequestStatusBadge, TeamBadge, ProgramBadge } from '../common/Badge';
import {
  MODAL_TABLE_SCROLL_CONTAINER,
  TH_FROZEN_PART,
  TH_FROZEN_ACTIONS,
  TH_STICKY_TOP,
  TD_FROZEN_PART,
  TD_FROZEN_ACTIONS,
} from '../../utils/tableSticky';
import {
  Check,
  X,
  ArrowUpFromLine,
  AlertTriangle,
  Layers,
  CheckCheck,
  FileSpreadsheet,
} from 'lucide-react';

export default function BulkRequestManageModal({ isOpen, onClose, request: initialRequest, onUpdated }) {
  const { notifySuccess, notifyError } = useNotification();

  const [reqData, setReqData] = useState(initialRequest);
  const [loadingFresh, setLoadingFresh] = useState(false);

  // Per-item editable inputs
  const [approveQtys, setApproveQtys] = useState({});
  const [issueQtys, setIssueQtys] = useState({});
  const [selectedIds, setSelectedIds] = useState({});

  // Reject item prompt state
  const [rejectingItem, setRejectingItem] = useState(null);
  const [rejectReason, setRejectReason] = useState('');

  // Remarks
  const [remarks, setRemarks] = useState('');

  // Concurrency / double-click lock
  const [busy, setBusy] = useState(false);
  const actionLockRef = useRef(false);

  const syncInputsFromRequest = (r) => {
    if (!r) return;
    const list = r.items && r.items.length > 0 ? r.items : [];
    const nextApp = {};
    const nextIss = {};
    const nextSel = {};
    list.forEach((it) => {
      nextApp[it._id] = it.requestedQuantity;
      const rem = (it.acceptedQuantity || 0) - (it.issuedQuantity || 0);
      nextIss[it._id] = rem > 0 ? rem : '';
      if ((it.status === 'ACCEPTED' || it.status === 'PARTIALLY_ISSUED') && rem > 0) {
        nextSel[it._id] = true;
      }
    });
    setApproveQtys(nextApp);
    setIssueQtys(nextIss);
    setSelectedIds(nextSel);
  };

  const refreshRequest = async (id) => {
    setLoadingFresh(true);
    try {
      const res = await requestService.getRequestById(id);
      if (res.success && res.request) {
        setReqData(res.request);
        syncInputsFromRequest(res.request);
      }
    } catch {
      // Keep current snapshot
    } finally {
      setLoadingFresh(false);
    }
  };

  useEffect(() => {
    if (isOpen && initialRequest) {
      setReqData(initialRequest);
      syncInputsFromRequest(initialRequest);
      setRejectingItem(null);
      setRejectReason('');
      setRemarks('');
      refreshRequest(initialRequest._id);
    }
  }, [isOpen, initialRequest?._id]);

  if (!reqData) return null;

  const items = reqData.items || [];
  const pendingItems = items.filter((it) => it.status === 'PENDING');
  const issuableItems = items.filter(
    (it) =>
      (it.status === 'ACCEPTED' || it.status === 'PARTIALLY_ISSUED') &&
      (it.acceptedQuantity || 0) - (it.issuedQuantity || 0) > 0
  );
  const checkedIssuableItems = issuableItems.filter((it) => selectedIds[it._id]);

  const runSafeAction = async (fn) => {
    if (actionLockRef.current || busy) return;
    actionLockRef.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      actionLockRef.current = false;
      setBusy(false);
    }
  };

  const handleApproveItem = (item) =>
    runSafeAction(async () => {
      const qty = Number(approveQtys[item._id] ?? item.requestedQuantity);
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty) || qty > item.requestedQuantity) {
        notifyError(`Approve quantity for ${item.partNumber} must be between 1 and ${item.requestedQuantity}.`);
        return;
      }
      try {
        const res = await requestService.decideRequestItem(reqData._id, item._id, {
          action: 'ACCEPT',
          acceptedQuantity: qty,
          flaRemarks: remarks.trim(),
        });
        if (res.success) {
          notifySuccess(res.message);
          setReqData(res.request);
          syncInputsFromRequest(res.request);
          onUpdated?.();
        }
      } catch (err) {
        notifyError(err.response?.data?.message || 'Failed to approve item.');
      }
    });

  const handleConfirmRejectItem = (e) => {
    e.preventDefault();
    if (!rejectingItem) return;
    runSafeAction(async () => {
      if (!rejectReason.trim()) {
        notifyError('Mandatory rejection reason is required.');
        return;
      }
      try {
        const res = await requestService.decideRequestItem(reqData._id, rejectingItem._id, {
          action: 'REJECT',
          rejectionReason: rejectReason.trim(),
          flaRemarks: remarks.trim(),
        });
        if (res.success) {
          notifySuccess(res.message);
          setRejectingItem(null);
          setRejectReason('');
          setReqData(res.request);
          syncInputsFromRequest(res.request);
          onUpdated?.();
        }
      } catch (err) {
        notifyError(err.response?.data?.message || 'Failed to reject item.');
      }
    });
  };

  const handleAcceptAllPending = () =>
    runSafeAction(async () => {
      if (pendingItems.length === 0) return;
      const decisions = [];
      for (const it of pendingItems) {
        const qty = Number(approveQtys[it._id] ?? it.requestedQuantity);
        if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty) || qty > it.requestedQuantity) {
          notifyError(`Invalid approve quantity for ${it.partNumber} (must be 1..${it.requestedQuantity}).`);
          return;
        }
        decisions.push({ itemId: it._id, action: 'ACCEPT', acceptedQuantity: qty });
      }
      try {
        const res = await requestService.acceptRequest(reqData._id, {
          items: decisions,
          flaRemarks: remarks.trim(),
        });
        if (res.success) {
          notifySuccess(res.message);
          setReqData(res.request);
          syncInputsFromRequest(res.request);
          onUpdated?.();
        }
      } catch (err) {
        notifyError(err.response?.data?.message || 'Failed to accept pending items.');
      }
    });

  const executeIssueEntries = (targetItems) =>
    runSafeAction(async () => {
      if (targetItems.length === 0) {
        notifyError('Select at least one approved item to issue.');
        return;
      }
      const payloadItems = [];
      for (const it of targetItems) {
        const rem = (it.acceptedQuantity || 0) - (it.issuedQuantity || 0);
        const qty = Number(issueQtys[it._id] ?? rem);
        if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty)) {
          notifyError(`Issue quantity for ${it.partNumber} must be a positive whole number.`);
          return;
        }
        if (qty > rem) {
          notifyError(`${it.partNumber}: cannot issue more than remaining approved qty (${rem}).`);
          return;
        }
        payloadItems.push({ itemId: it._id, issueQuantity: qty, remarks: remarks.trim() });
      }
      try {
        const res = await requestService.issueRequestComponents(reqData._id, {
          items: payloadItems,
          remarks: remarks.trim(),
        });
        if (res.success) {
          if (res.partialFailure && res.failedItems?.length > 0) {
            notifyError(
              `${res.message} Failed: ${res.failedItems.map((f) => `${f.partNumber}: ${f.message}`).join(' | ')}`
            );
          } else {
            notifySuccess(res.message);
          }
          setReqData(res.request);
          syncInputsFromRequest(res.request);
          onUpdated?.();
        }
      } catch (err) {
        notifyError(err.response?.data?.message || 'Failed to issue components.');
        await refreshRequest(reqData._id);
        onUpdated?.();
      }
    });

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Manage Bulk Request — ${reqData.requestId}`}
      maxWidth="max-w-5xl"
    >
      <div className="space-y-4 text-xs">
        {/* Top Metadata Banner */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-gray-50 p-4 rounded-xl border border-gray-200">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-[#FFF3E8] text-[#F58220]">
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-mono font-black text-sm text-[#20252B]">{reqData.requestId}</span>
                <TeamBadge team={reqData.requestingTeam} />
                <RequestStatusBadge status={reqData.status} />
              </div>
              <div className="text-[11px] text-gray-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                <span>
                  {items.length} Components · Required Date:{' '}
                  <strong className="text-gray-800">{new Date(reqData.requiredDate).toLocaleDateString()}</strong>
                </span>
                {reqData.uploadedFilename && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-gray-300 text-gray-700 font-mono text-[10px]">
                    <FileSpreadsheet className="w-3 h-3 text-[#F58220]" />
                    {reqData.uploadedFilename}
                  </span>
                )}
                {reqData.purpose && <span>· &ldquo;{reqData.purpose}&rdquo;</span>}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 text-center">
            <div className="px-3 py-1.5 bg-white border border-gray-200 rounded-lg">
              <div className="text-[10px] font-bold uppercase text-gray-400">Requested</div>
              <div className="font-mono font-black text-sm text-[#20252B]">{reqData.requestedQuantity}</div>
            </div>
            <div className="px-3 py-1.5 bg-blue-50 border border-blue-200 rounded-lg">
              <div className="text-[10px] font-bold uppercase text-blue-700">Approved</div>
              <div className="font-mono font-black text-sm text-blue-800">{reqData.acceptedQuantity || 0}</div>
            </div>
            <div className="px-3 py-1.5 bg-emerald-50 border border-emerald-200 rounded-lg">
              <div className="text-[10px] font-bold uppercase text-emerald-700">Issued</div>
              <div className="font-mono font-black text-sm text-emerald-800">{reqData.issuedQuantity || 0}</div>
            </div>
          </div>
        </div>

        {/* Inline Reject Item Sub-form */}
        {rejectingItem && (
          <form
            onSubmit={handleConfirmRejectItem}
            className="bg-rose-50 border border-rose-200 rounded-xl p-4 space-y-2.5"
          >
            <div className="font-bold text-rose-900">
              Reject Line Item: <span className="font-mono">{rejectingItem.partNumber}</span> ({rejectingItem.mpn})
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                required
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Enter mandatory rejection reason for this component..."
                className="flex-1 px-3 py-2 text-xs bg-white border border-rose-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setRejectingItem(null);
                    setRejectReason('');
                  }}
                  className="px-3 py-1.5 font-semibold text-gray-700 bg-white border border-gray-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-3 py-1.5 font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg"
                >
                  Confirm Item Reject
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Items Review & Issue Table */}
        <div className={MODAL_TABLE_SCROLL_CONTAINER}>
          <table className="w-full text-left text-xs whitespace-nowrap">
            <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
              <tr>
                <th className={`${TH_FROZEN_PART} py-2.5 px-3`}>Part Number</th>
                <th className={`${TH_FROZEN_ACTIONS} py-2.5 px-2 sm:px-3 text-center`}>Actions</th>
                <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-center`}>Sel</th>
                <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-right`}>Live FLA Stock</th>
                <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-right`}>Requested Qty</th>
                <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-right`}>Approved Qty</th>
                <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-right`}>Issued Qty</th>
                <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-center`}>Status</th>
                <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>MPN / Program</th>
                <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-right`}>Req Time Avail / Warn</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loadingFresh && items.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-6 text-center text-gray-400">
                    Loading request items...
                  </td>
                </tr>
              ) : (
                items.map((it) => {
                  const liveStock = it.inventoryRecord?.availableQuantity ?? 0;
                  const rem = Math.max(0, (it.acceptedQuantity || 0) - (it.issuedQuantity || 0));
                  const canIssue =
                    (it.status === 'ACCEPTED' || it.status === 'PARTIALLY_ISSUED') && rem > 0;
                  const desiredIss = Number(issueQtys[it._id] ?? rem);
                  const insufficientForIssue = canIssue && liveStock < (desiredIss || 1);

                  return (
                    <tr key={it._id} className="group hover:bg-gray-50/70">
                      <td className={`${TD_FROZEN_PART} bg-white group-hover:bg-gray-50 py-2.5 px-3`}>
                        <div className="font-bold text-[#20252B] truncate" title={it.partNumber}>{it.partNumber}</div>
                        <div className="font-mono text-[10px] text-gray-500 truncate">{it.trackingId}</div>
                      </td>
                      <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-gray-50 py-2.5 px-2 sm:px-3 text-center`}>
                        {it.status === 'PENDING' && (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleApproveItem(it)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 font-bold text-[11px]"
                            >
                              <Check className="w-3 h-3" />
                              <span className="hidden sm:inline">Approve</span>
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setRejectingItem(it);
                                setRejectReason('');
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200 font-bold text-[11px]"
                            >
                              <X className="w-3 h-3" />
                              <span className="hidden sm:inline">Reject</span>
                            </button>
                          </div>
                        )}

                        {canIssue && (
                          <div className="inline-flex items-center gap-1 sm:gap-1.5">
                            <input
                              type="number"
                              min={1}
                              max={rem}
                              value={issueQtys[it._id] ?? rem}
                              onChange={(e) =>
                                setIssueQtys((prev) => ({ ...prev, [it._id]: e.target.value }))
                              }
                              className="w-14 sm:w-16 px-1.5 sm:px-2 py-1 text-center font-mono font-bold border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-[#F58220]"
                              title={`Issue Qty (max ${rem})`}
                            />
                            <button
                              type="button"
                              disabled={busy || insufficientForIssue}
                              onClick={() => executeIssueEntries([it])}
                              className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded text-[11px] font-bold text-white bg-[#F58220] hover:bg-[#DF7215] disabled:bg-gray-300 disabled:cursor-not-allowed"
                            >
                              <ArrowUpFromLine className="w-3 h-3" />
                              Issue
                            </button>
                            {insufficientForIssue && (
                              <span className="text-rose-600" title={`Insufficient FLA stock (${liveStock} available)`}>
                                <AlertTriangle className="w-3.5 h-3.5" />
                              </span>
                            )}
                          </div>
                        )}

                        {it.status === 'ISSUED' && (
                          <span className="text-[11px] font-semibold text-emerald-700">Transferred</span>
                        )}
                        {(it.status === 'REJECTED' || it.status === 'CANCELLED') && (
                          <span className="text-[11px] text-gray-400">Closed</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {canIssue ? (
                          <input
                            type="checkbox"
                            checked={Boolean(selectedIds[it._id])}
                            onChange={(e) =>
                              setSelectedIds((prev) => ({ ...prev, [it._id]: e.target.checked }))
                            }
                            className="w-4 h-4 accent-[#F58220] rounded"
                          />
                        ) : (
                          <span className="text-gray-300">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold">
                        <span className={liveStock <= 0 ? 'text-rose-600' : 'text-gray-800'}>
                          {liveStock}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-[#20252B]">
                        {it.requestedQuantity}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-blue-700">
                        {it.status === 'PENDING' ? (
                          <input
                            type="number"
                            min={1}
                            max={it.requestedQuantity}
                            value={approveQtys[it._id] ?? it.requestedQuantity}
                            onChange={(e) =>
                              setApproveQtys((prev) => ({ ...prev, [it._id]: e.target.value }))
                            }
                            className="w-16 px-2 py-1 text-right font-mono font-bold border border-blue-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500"
                            title="Editable Approved Quantity"
                          />
                        ) : (
                          it.acceptedQuantity || 0
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700">
                        {it.issuedQuantity || 0}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <RequestStatusBadge status={it.status} />
                        {it.rejectionReason && (
                          <div className="text-[10px] text-rose-700 max-w-[140px] truncate mt-0.5" title={it.rejectionReason}>
                            {it.rejectionReason}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-mono text-gray-700">{it.mpn}</div>
                        <div className="mt-0.5"><ProgramBadge program={it.program} /></div>
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="font-mono text-[11px] text-gray-700">
                          {it.flaAvailableAtRequest !== null && it.flaAvailableAtRequest !== undefined
                            ? `${it.flaAvailableAtRequest} (Rem ${it.remainingAfterRequest ?? '—'})`
                            : '—'}
                        </div>
                        {it.thresholdWarning && (
                          <div
                            className="inline-flex items-center gap-1 mt-0.5 px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-300 text-[10px] font-bold"
                            title={it.thresholdWarningMessage}
                          >
                            <AlertTriangle className="w-2.5 h-2.5 text-amber-600" />
                            Low Threshold
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Remarks & Batch Actions Footer */}
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <input
              type="text"
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder={`Optional transfer / review remarks (will transfer to ${reqData.requestingTeam} Inventory)...`}
              className="flex-1 px-3 py-2 text-xs bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-gray-200">
            <div className="text-[11px] text-gray-500">
              Destination locked from request record:{' '}
              <strong className="text-[#20252B]">{reqData.requestingTeam} Inventory</strong>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {pendingItems.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleAcceptAllPending}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60"
                >
                  <CheckCheck className="w-4 h-4" />
                  Approve All Pending ({pendingItems.length})
                </button>
              )}

              {checkedIssuableItems.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => executeIssueEntries(checkedIssuableItems)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold text-white bg-[#20252B] hover:bg-gray-800 disabled:opacity-60"
                >
                  <ArrowUpFromLine className="w-4 h-4 text-[#F58220]" />
                  Issue Selected ({checkedIssuableItems.length})
                </button>
              )}

              {issuableItems.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => executeIssueEntries(issuableItems)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] disabled:opacity-60 shadow-xs"
                >
                  <ArrowUpFromLine className="w-4 h-4" />
                  Issue All Approved ({issuableItems.length})
                </button>
              )}

              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold text-gray-700 bg-white border border-gray-300 hover:bg-gray-100 rounded-lg"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
