import React from 'react';
import Modal from '../common/Modal';
import { ProgramBadge, TeamBadge } from '../common/Badge';
import { ClipboardCheck, Clock, User, MapPin, Barcode, ArrowRight } from 'lucide-react';

export default function IssueDetailsModal({ isOpen, onClose, issue }) {
  if (!issue) return null;

  const isPending =
    issue.locationStatus === 'LOCATION_PENDING' ||
    !issue.rack ||
    issue.rack === 'Location Pending';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Issue Record Details — ${issue.issueId}`}
      maxWidth="max-w-2xl"
    >
      <div className="space-y-4 text-xs">
        {/* Header Metadata */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-gray-50 p-4 rounded-xl border border-gray-200">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-[#FFF3E8] text-[#F58220]">
              <ClipboardCheck className="w-5 h-5" />
            </div>
            <div>
              <div className="font-mono font-black text-sm text-[#20252B]">{issue.issueId}</div>
              <div className="text-[11px] text-gray-500 font-mono">
                Receipt TXN: {issue.transactionId}
                {issue.linkedOutwardTransactionId ? ` • Outward TXN: ${issue.linkedOutwardTransactionId}` : ''}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] font-bold">
            <span className="px-2 py-1 rounded bg-white border border-gray-300 text-gray-700">
              {issue.from || 'FLA Central Inventory'}
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-[#F58220]" />
            <TeamBadge team={issue.issuedToLabel || issue.issuedTo?.replace('_', ' ')} />
          </div>
        </div>

        {/* Authoritative IST Date & Time + Issuing User */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="p-3 bg-white border border-gray-200 rounded-xl">
            <div className="text-[10px] font-bold uppercase text-gray-400 flex items-center gap-1">
              <Clock className="w-3 h-3 text-[#F58220]" /> Issue Date (IST)
            </div>
            <div className="font-bold text-sm text-[#20252B] mt-0.5">{issue.issueDateIst}</div>
          </div>
          <div className="p-3 bg-white border border-gray-200 rounded-xl">
            <div className="text-[10px] font-bold uppercase text-gray-400 flex items-center gap-1">
              <Clock className="w-3 h-3 text-[#F58220]" /> Issue Time (IST)
            </div>
            <div className="font-mono font-bold text-sm text-[#20252B] mt-0.5" title={`UTC: ${issue.issuedAtUtc}`}>
              {issue.issueTimeIst}
            </div>
          </div>
          <div className="p-3 bg-white border border-gray-200 rounded-xl">
            <div className="text-[10px] font-bold uppercase text-gray-400 flex items-center gap-1">
              <User className="w-3 h-3 text-[#F58220]" /> Issued By
            </div>
            <div className="font-bold text-sm text-[#20252B] mt-0.5">{issue.issuedByName}</div>
          </div>
        </div>

        {/* Separate Stock Snapshot */}
        <div className="grid grid-cols-3 gap-3 text-center">
          <div className="p-3 bg-gray-50 border border-gray-200 rounded-xl">
            <span className="text-[10px] font-bold uppercase text-gray-500 block">
              Previously Existing Stock
            </span>
            <span className="text-xl font-black text-[#20252B] font-mono">
              {issue.previouslyExistingStock}
            </span>
          </div>
          <div className="p-3 bg-orange-50 border border-orange-200 rounded-xl">
            <span className="text-[10px] font-bold uppercase text-[#C96311] block">
              Newly Issued Quantity
            </span>
            <span className="text-xl font-black text-[#F58220] font-mono">
              +{issue.quantityIssued}
            </span>
          </div>
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl">
            <span className="text-[10px] font-bold uppercase text-emerald-700 block">
              Total Stock After Issue
            </span>
            <span className="text-xl font-black text-emerald-800 font-mono">
              {issue.totalStockAfterIssue}
            </span>
          </div>
        </div>

        {/* Component Snapshot */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-white p-4 rounded-xl border border-gray-200">
          <div>
            <span className="text-[10px] font-bold uppercase text-gray-400 block">Part Number</span>
            <span className="font-bold text-[#20252B]">{issue.partNumber}</span>
          </div>
          <div>
            <span className="text-[10px] font-bold uppercase text-gray-400 block">MPN</span>
            <span className="font-mono text-gray-700">{issue.mpn}</span>
          </div>
          <div>
            <span className="text-[10px] font-bold uppercase text-gray-400 block">Tracking ID</span>
            <span className="font-mono font-semibold text-[#F58220]">{issue.trackingId}</span>
          </div>
          <div>
            <span className="text-[10px] font-bold uppercase text-gray-400 flex items-center gap-1">
              <Barcode className="w-3 h-3" /> Barcode
            </span>
            <span className="font-mono text-gray-700">{issue.barcode || '—'}</span>
          </div>
          <div>
            <span className="text-[10px] font-bold uppercase text-gray-400 block">Program</span>
            <div className="mt-0.5"><ProgramBadge program={issue.program} /></div>
          </div>
          <div>
            <span className="text-[10px] font-bold uppercase text-gray-400 block">Request ID</span>
            <span className="font-mono font-bold text-gray-800">{issue.requestId || '—'}</span>
          </div>
        </div>

        {/* Destination Location + Purpose */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-gray-50 p-4 rounded-xl border border-gray-200">
          <div>
            <span className="text-[10px] font-bold uppercase text-gray-500 flex items-center gap-1">
              <MapPin className="w-3 h-3 text-[#F58220]" /> Destination Team Rack / {(issue?.issuedTo === 'WIP_PROTO' || issue?.issuedToLabel === 'WIP PROTO') ? 'Bin' : 'Pin'}
            </span>
            <div className="mt-1 font-mono font-bold">
              {isPending ? (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] bg-amber-50 text-amber-800 border border-amber-300">
                  Location Pending
                </span>
              ) : (
                <span className="text-emerald-800">
                  {issue.rack} / {issue.pin}
                </span>
              )}
            </div>
          </div>
          <div>
            <span className="text-[10px] font-bold uppercase text-gray-500 block">Purpose / Remarks</span>
            <p className="text-gray-800 mt-1">{issue.purposeRemarks || '—'}</p>
          </div>
        </div>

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
