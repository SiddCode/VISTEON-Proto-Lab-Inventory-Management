import React from 'react';
import Modal from '../common/Modal';
import { RequestStatusBadge, TeamBadge, ProgramBadge } from '../common/Badge';
import { FileText, Clock, CheckCircle2, XCircle, ArrowUpFromLine, AlertTriangle, FileSpreadsheet, Ban } from 'lucide-react';

export default function RequestDetailsModal({ isOpen, onClose, request }) {
  if (!request) return null;

  const formatDT = (dt) => {
    if (!dt) return '—';
    return new Date(dt).toLocaleString();
  };

  const items = request.items && request.items.length > 0 ? request.items : [];
  const isBulkView = request.isBulk || items.length > 1;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`Component Request: ${request.requestId}`} maxWidth={isBulkView ? 'max-w-4xl' : 'max-w-2xl'}>
      <div className="space-y-5 text-xs">
        {/* Header Status Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-gray-50 p-4 rounded-xl border border-gray-200">
          <div className="flex items-center gap-2.5">
            <FileText className="w-5 h-5 text-[#F58220]" />
            <div>
              <div className="font-mono font-black text-sm text-[#20252B]">{request.requestId}</div>
              <div className="text-[11px] text-gray-500 flex flex-wrap items-center gap-1.5">
                <span>
                  Submitted {formatDT(request.requestedAt)} · Required {new Date(request.requiredDate).toLocaleDateString()}
                </span>
                {request.uploadedFilename && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-gray-300 text-gray-700 font-mono text-[10px]">
                    <FileSpreadsheet className="w-3 h-3 text-[#F58220]" />
                    {request.uploadedFilename}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <TeamBadge team={request.requestingTeam} />
            <RequestStatusBadge status={request.status} />
          </div>
        </div>

        {/* Component Snapshot or Multi-Item Line Table */}
        {isBulkView || items.length > 0 ? (
          <div className="border border-gray-200 rounded-xl overflow-x-auto">
            <div className="bg-gray-50 px-3 py-2 border-b border-gray-200 font-bold text-gray-700 uppercase text-[10px]">
              Requested Components ({items.length})
            </div>
            <table className="w-full text-left text-xs whitespace-nowrap">
              <thead className="bg-gray-50/60 text-gray-500 text-[10px] uppercase border-b">
                <tr>
                  <th className="py-2 px-3">Part Number</th>
                  <th className="py-2 px-3">MPN</th>
                  <th className="py-2 px-3">Tracking ID</th>
                  <th className="py-2 px-3">Program</th>
                  <th className="py-2 px-3 text-right">Req Time Avail</th>
                  <th className="py-2 px-3 text-right">Requested</th>
                  <th className="py-2 px-3 text-right">Approved</th>
                  <th className="py-2 px-3 text-right">Issued</th>
                  <th className="py-2 px-3 text-center">Status</th>
                  <th className="py-2 px-3">Rejection / Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {items.map((it, idx) => (
                  <tr key={it._id || idx}>
                    <td className="py-2 px-3 font-bold text-[#20252B]">{it.partNumber}</td>
                    <td className="py-2 px-3 font-mono text-gray-600">{it.mpn}</td>
                    <td className="py-2 px-3 font-mono text-gray-600">{it.trackingId}</td>
                    <td className="py-2 px-3"><ProgramBadge program={it.program} /></td>
                    <td className="py-2 px-3 text-right font-mono text-gray-600">
                      {it.flaAvailableAtRequest !== null && it.flaAvailableAtRequest !== undefined ? (
                        <div>
                          <span>{it.flaAvailableAtRequest}</span>
                          {it.thresholdWarning && (
                            <span
                              className="ml-1 inline-flex items-center text-amber-600"
                              title={it.thresholdWarningMessage}
                            >
                              <AlertTriangle className="w-3 h-3" />
                            </span>
                          )}
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2 px-3 text-right font-mono font-bold">{it.requestedQuantity}</td>
                    <td className="py-2 px-3 text-right font-mono font-bold text-blue-700">{it.acceptedQuantity || 0}</td>
                    <td className="py-2 px-3 text-right font-mono font-bold text-emerald-700">{it.issuedQuantity || 0}</td>
                    <td className="py-2 px-3 text-center"><RequestStatusBadge status={it.status} /></td>
                    <td className="py-2 px-3 max-w-[180px] truncate text-rose-700" title={it.rejectionReason || it.flaRemarks}>
                      {it.rejectionReason || it.flaRemarks || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-white p-4 rounded-xl border border-gray-200">
            <div>
              <span className="text-[10px] font-bold uppercase text-gray-400 block">Part Number</span>
              <span className="font-bold text-[#20252B]">{request.partNumber}</span>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-gray-400 block">MPN</span>
              <span className="font-mono text-gray-700">{request.mpn}</span>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-gray-400 block">Tracking ID</span>
              <span className="font-mono text-gray-700">{request.trackingId}</span>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-gray-400 block">Program</span>
              <div className="mt-0.5"><ProgramBadge program={request.program} /></div>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-gray-400 block">Storage Location</span>
              <span className="font-mono font-semibold text-gray-700">{request.storageBox || `${request.rack} / ${request.bin}`}</span>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-gray-400 block">Required Date</span>
              <span className="font-semibold text-gray-800">{new Date(request.requiredDate).toLocaleDateString()}</span>
            </div>
          </div>
        )}

        {/* Quantities Summary */}
        <div className="grid grid-cols-3 gap-3 text-center">
          <div className="p-3 bg-gray-50 border border-gray-200 rounded-xl">
            <span className="text-[10px] font-bold uppercase text-gray-400 block">Requested Qty</span>
            <span className="text-lg font-black text-[#20252B]">{request.requestedQuantity}</span>
          </div>
          <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl">
            <span className="text-[10px] font-bold uppercase text-blue-700 block">Accepted Qty</span>
            <span className="text-lg font-black text-blue-800">{request.acceptedQuantity || 0}</span>
          </div>
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl">
            <span className="text-[10px] font-bold uppercase text-emerald-700 block">Issued Qty</span>
            <span className="text-lg font-black text-emerald-800">{request.issuedQuantity || 0}</span>
          </div>
        </div>

        {/* Purpose, Remarks & Rejection */}
        <div className="space-y-2.5 bg-gray-50 p-4 rounded-xl border border-gray-200">
          <div>
            <span className="font-bold text-gray-600 uppercase text-[10px] block">Request Purpose / Notes</span>
            <p className="text-gray-800 mt-0.5">{request.purpose || '—'}</p>
          </div>
          {request.flaRemarks && (
            <div className="pt-2 border-t border-gray-200">
              <span className="font-bold text-gray-600 uppercase text-[10px] block">FLA Remarks</span>
              <p className="text-gray-800 mt-0.5">{request.flaRemarks}</p>
            </div>
          )}
          {request.rejectionReason && (
            <div className="pt-2 border-t border-rose-200 bg-rose-50/70 p-2.5 rounded-lg">
              <span className="font-bold text-rose-700 uppercase text-[10px] flex items-center gap-1">
                <XCircle className="w-3.5 h-3.5" /> Rejection Reason
              </span>
              <p className="text-rose-900 font-medium mt-0.5">{request.rejectionReason}</p>
            </div>
          )}
          {request.status === 'CANCELLED' && (
            <div className="pt-2 border-t border-gray-200 bg-gray-100/80 p-2.5 rounded-lg">
              <span className="font-bold text-gray-700 uppercase text-[10px] flex items-center gap-1">
                <Ban className="w-3.5 h-3.5 text-rose-600" /> Cancellation Details
              </span>
              <p className="text-gray-800 font-medium mt-0.5">
                {request.cancellationReason || 'Cancelled by requesting team (no reason provided).'}
              </p>
              <div className="text-[10px] text-gray-500 mt-1">
                Cancelled by {request.cancelledByName || request.requestingTeam}
                {request.cancelledAt ? ` · ${formatDT(request.cancelledAt)}` : ''}
              </div>
            </div>
          )}
        </div>

        {/* Audit Timeline */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-gray-600">
          <div className="p-2.5 border border-gray-200 rounded-lg">
            <div className="font-bold text-gray-800 flex items-center gap-1"><Clock className="w-3 h-3 text-[#F58220]" /> Requested By</div>
            <div>{request.requestedByName || 'WIP Team'}</div>
            <div className="text-[10px] text-gray-400">{formatDT(request.requestedAt)}</div>
          </div>
          <div className="p-2.5 border border-gray-200 rounded-lg">
            <div className="font-bold text-gray-800 flex items-center gap-1"><CheckCircle2 className="w-3 h-3 text-blue-600" /> Reviewed By</div>
            <div>{request.reviewedByName || 'Pending Review'}</div>
            <div className="text-[10px] text-gray-400">{formatDT(request.reviewedAt)}</div>
          </div>
          <div className="p-2.5 border border-gray-200 rounded-lg">
            <div className="font-bold text-gray-800 flex items-center gap-1"><ArrowUpFromLine className="w-3 h-3 text-emerald-600" /> Last Issued By</div>
            <div>{request.issuedByName || 'Not Yet Issued'}</div>
            <div className="text-[10px] text-gray-400">{formatDT(request.issuedAt)}</div>
          </div>
        </div>

        {/* Linked Outward Transactions History */}
        {request.issueHistory && request.issueHistory.length > 0 && (
          <div className="border border-gray-200 rounded-xl overflow-hidden">
            <div className="bg-gray-50 px-3 py-2 border-b border-gray-200 font-bold text-gray-700 uppercase text-[10px]">
              Linked Outward Issue Transactions
            </div>
            <table className="w-full text-left text-xs">
              <thead className="bg-gray-50/50 text-gray-500 text-[10px] uppercase border-b">
                <tr>
                  <th className="py-2 px-3">Transaction ID</th>
                  <th className="py-2 px-3 text-right">Qty Issued</th>
                  <th className="py-2 px-3">Issued By</th>
                  <th className="py-2 px-3">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {request.issueHistory.map((h, i) => (
                  <tr key={i}>
                    <td className="py-2 px-3 font-mono font-bold text-[#F58220]">{h.transactionId}</td>
                    <td className="py-2 px-3 text-right font-bold">{h.quantity}</td>
                    <td className="py-2 px-3">{h.issuedByName}</td>
                    <td className="py-2 px-3 text-gray-500">{formatDT(h.issuedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex justify-end pt-2 border-t border-gray-100">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-bold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg"
          >
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}
