import React, { useState, useEffect } from 'react';
import Modal from '../common/Modal';
import { inventoryService } from '../../services/inventoryService';
import { ProgramBadge, StockStatusBadge, TransactionTypeBadge } from '../common/Badge';
import LoadingSpinner from '../common/LoadingSpinner';
import BarcodeRenderer from '../common/BarcodeRenderer';
import { formatDateTimeIST } from '../../utils/dateTime';
import { Package, MapPin, Hash, QrCode, Calendar, Clock, ArrowDownToLine, Barcode, Printer } from 'lucide-react';

export default function PartDetailsModal({ isOpen, onClose, partId, onReceiveStock, onOpenBarcodeModal }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isOpen && partId) {
      setLoading(true);
      inventoryService
        .getInventoryById(partId)
        .then((res) => {
          if (res.success) {
            setData(res);
          }
        })
        .catch(console.error)
        .finally(() => setLoading(false));
    } else {
      setData(null);
    }
  }, [isOpen, partId]);

  if (!isOpen) return null;

  const part = data?.item;
  const transactions = data?.transactions || [];
  const inwardHistory =
    Array.isArray(data?.inwardHistory) && data.inwardHistory.length > 0
      ? data.inwardHistory
      : transactions
          .filter((t) => t.type === 'INWARD')
          .slice()
          .sort((a, b) => new Date(a.transactionDate) - new Date(b.transactionDate));

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Component Specifications & History" maxWidth="max-w-3xl">
      {loading ? (
        <LoadingSpinner text="Loading component details..." />
      ) : part ? (
        <div className="space-y-6">
          {/* Header Specs Card */}
          <div className="bg-gray-50 border border-gray-200 rounded-xl p-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                  Automotive Component
                </span>
                <h3 className="text-xl font-extrabold text-[#20252B]">{part.partNumber}</h3>
                <p className="text-xs text-gray-600 font-mono mt-0.5">MPN: {part.mpn}</p>
                {(part.supplierName || part.supplierLocation || part.supplierDetails) && (
                  <p className="text-xs text-gray-700 mt-0.5">
                    {part.supplierName && (
                      <>
                        Supplier: <span className="font-semibold">{part.supplierName}</span>
                      </>
                    )}
                    {(part.supplierLocation || part.supplierDetails) && (
                      <span className="text-gray-500">
                        {part.supplierName ? ' • ' : 'Location: '}
                        {part.supplierLocation || part.supplierDetails}
                      </span>
                    )}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {part.poNumber && (
                  <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-blue-50 text-blue-700 border border-blue-200 font-mono">
                    PO: {part.poNumber}
                  </span>
                )}
                {part.destinationTeamLabel && (
                  <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#FFF3E8] text-[#C96311] border border-[#F58220]/30">
                    Destination: {part.destinationTeamLabel}
                  </span>
                )}
                <ProgramBadge program={part.program} />
                <StockStatusBadge quantity={part.availableQuantity} threshold={part.minStockThreshold} />
              </div>
            </div>

            {/* Barcode Highlight Banner */}
            <div className="bg-white p-3 rounded-xl border border-gray-200 mb-4 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-2xs">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-[#FFF3E8] text-[#F58220] rounded-lg">
                  <Barcode className="w-6 h-6" />
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400 block">
                    System Barcode (Code 128)
                  </span>
                  <span className="font-mono font-black text-sm text-[#20252B] tracking-wide">
                    {part.barcode || part.trackingId}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <BarcodeRenderer value={part.barcode || part.trackingId} width={1.2} height={32} displayValue={false} />
                <button
                  type="button"
                  onClick={() => onOpenBarcodeModal?.(part)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-lg shadow-2xs transition-colors ml-2"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Label
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 border-t border-gray-200/70 text-xs">
              <div>
                <span className="text-gray-500 flex items-center gap-1 mb-1">
                  <QrCode className="w-3.5 h-3.5 text-[#F58220]" />
                  Tracking ID
                </span>
                <span className="font-mono font-bold text-gray-800">{part.trackingId || '—'}</span>
              </div>
              <div>
                <span className="text-gray-500 flex items-center gap-1 mb-1">
                  <Package className="w-3.5 h-3.5 text-[#F58220]" />
                  Available Stock
                </span>
                <span className="font-bold text-base text-[#20252B]">{part.availableQuantity} units</span>
              </div>
              <div>
                <span className="text-gray-500 flex items-center gap-1 mb-1">
                  <MapPin className="w-3.5 h-3.5 text-[#F58220]" />
                  Rack / Bin Location
                </span>
                <span className="font-bold text-gray-800">{part.rack || 'RACK-01'} / {part.bin || 'BIN-01'}</span>
              </div>
              <div>
                <span className="text-gray-500 flex items-center gap-1 mb-1">
                  <Calendar className="w-3.5 h-3.5 text-[#F58220]" />
                  Min Threshold
                </span>
                <span className="font-semibold text-gray-800">
                  {part.minStockThreshold ?? 10} units
                </span>
              </div>
            </div>

            {part.remarks && (
              <div className="mt-4 pt-3 border-t border-gray-200/60 text-xs">
                <span className="font-semibold text-gray-700">Remarks: </span>
                <span className="text-gray-600">{part.remarks}</span>
              </div>
            )}
          </div>

          {/* Dedicated Inward History Section (Every Inward Receipt Separately Traceable) */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h4 className="text-sm font-bold text-[#20252B] flex items-center gap-1.5">
                  <ArrowDownToLine className="w-4 h-4 text-[#F58220]" />
                  Inward History
                </h4>
                <p className="text-[11px] text-gray-500 mt-0.5">
                  Component: <strong className="text-[#20252B]">{part.partNumber}</strong> • Current Available Stock:{' '}
                  <strong className="text-emerald-700">{part.availableQuantity} units</strong>
                </p>
              </div>
              {typeof onReceiveStock === 'function' && (
                <button
                  onClick={() => {
                    onClose();
                    onReceiveStock(part);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold text-[#F58220] bg-[#FFF3E8] hover:bg-[#F58220] hover:text-white rounded-lg transition-colors border border-[#F58220]/20"
                >
                  <ArrowDownToLine className="w-3.5 h-3.5" />
                  Receive Additional Stock
                </button>
              )}
            </div>

            {inwardHistory.length === 0 ? (
              <div className="text-center py-5 text-xs text-gray-400 bg-gray-50 rounded-lg border border-dashed border-gray-200">
                No individual inward receipt records found for this legacy component.
              </div>
            ) : (
              <div className="border border-gray-200 rounded-lg overflow-x-auto">
                <table className="w-full text-left text-xs whitespace-nowrap">
                  <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-semibold uppercase tracking-wider text-[10px]">
                    <tr>
                      <th className="py-2.5 px-3">Inward Entry</th>
                      <th className="py-2.5 px-3">Inward Date &amp; Time</th>
                      <th className="py-2.5 px-3 text-right">Inward Qty</th>
                      <th className="py-2.5 px-3">Supplier Name</th>
                      <th className="py-2.5 px-3">Supplier Location</th>
                      <th className="py-2.5 px-3">PO Number</th>
                      <th className="py-2.5 px-3">Tracking ID</th>
                      <th className="py-2.5 px-3">Rack &amp; Bin</th>
                      <th className="py-2.5 px-3">Remarks</th>
                      <th className="py-2.5 px-3">Processed By</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {inwardHistory.map((inw, index) => (
                      <tr key={inw._id || inw.transactionId || index} className="hover:bg-gray-50/80 transition-colors">
                        <td className="py-2.5 px-3">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                              index === 0
                                ? 'bg-blue-50 text-blue-700 border-blue-200'
                                : 'bg-[#FFF3E8] text-[#C96311] border-[#F58220]/30'
                            }`}
                          >
                            {index === 0 ? 'Original Inward' : `Additional Inward ${index}`}
                          </span>
                          <span className="block text-[10px] font-mono text-gray-400 mt-0.5">
                            {inw.transactionId}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-gray-700 font-medium">
                          {formatDateTimeIST(inw.transactionDate, { includeSeconds: true })}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <span className="font-extrabold text-emerald-700">+{inw.quantity}</span>
                          {inw.previousQuantity !== null &&
                            inw.previousQuantity !== undefined &&
                            inw.newQuantity !== null &&
                            inw.newQuantity !== undefined && (
                              <span className="block text-[10px] font-mono text-gray-400">
                                {inw.previousQuantity} &rarr; {inw.newQuantity}
                              </span>
                            )}
                        </td>
                        <td className="py-2.5 px-3 font-medium text-gray-800">
                          {inw.supplierName || '—'}
                        </td>
                        <td className="py-2.5 px-3 text-gray-600">
                          {inw.supplierLocation || inw.supplierDetails || '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-blue-700">
                          {inw.poNumber || inw.referenceNumber || '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-gray-700">
                          {inw.trackingId || '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-gray-700">
                          {inw.storageBox || (inw.rack || inw.bin ? `${inw.rack || '—'} / ${inw.bin || '—'}` : '—')}
                        </td>
                        <td className="py-2.5 px-3 text-gray-600 max-w-[180px] truncate" title={inw.remarks || ''}>
                          {inw.remarks || '—'}
                        </td>
                        <td className="py-2.5 px-3 text-gray-500">
                          {inw.processedByName || inw.processedBy?.name || 'System'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Movement History Table */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-bold text-[#20252B] flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-[#F58220]" />
                Recent Movement Audit History
              </h4>
            </div>

            {transactions.length === 0 ? (
              <div className="text-center py-6 text-xs text-gray-400 bg-gray-50 rounded-lg border border-dashed border-gray-200">
                No recent transactions recorded for this item.
              </div>
            ) : (
              <div className="border border-gray-200 rounded-lg overflow-x-auto">
                <table className="w-full text-left text-xs whitespace-nowrap">
                  <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-semibold uppercase tracking-wider text-[10px]">
                    <tr>
                      <th className="py-2.5 px-3">Type</th>
                      <th className="py-2.5 px-3">Transaction ID</th>
                      <th className="py-2.5 px-3">Date &amp; Time (IST)</th>
                      <th className="py-2.5 px-3 text-right">Prev Qty</th>
                      <th className="py-2.5 px-3 text-right">Change</th>
                      <th className="py-2.5 px-3 text-right">Updated Qty</th>
                      <th className="py-2.5 px-3">Supplier / Details</th>
                      <th className="py-2.5 px-3">Rack / Bin</th>
                      <th className="py-2.5 px-3">Reference / Destination</th>
                      <th className="py-2.5 px-3">Processed By</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {transactions.map((tx) => (
                      <tr key={tx._id} className="hover:bg-gray-50/80 transition-colors">
                        <td className="py-2.5 px-3">
                          <TransactionTypeBadge type={tx.type} />
                        </td>
                        <td className="py-2.5 px-3 font-mono font-semibold text-[#20252B]">
                          {tx.transactionId}
                        </td>
                        <td className="py-2.5 px-3 text-gray-600">
                          {formatDateTimeIST(tx.transactionDate, { includeSeconds: false })}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-gray-600">
                          {tx.previousQuantity !== null && tx.previousQuantity !== undefined
                            ? tx.previousQuantity
                            : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-gray-900">
                          {tx.type === 'OUTWARD' ? `-${tx.quantity}` : `+${tx.quantity}`}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700">
                          {tx.newQuantity !== null && tx.newQuantity !== undefined
                            ? tx.newQuantity
                            : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-gray-700">
                          {tx.supplierName || tx.supplierDetails || tx.supplierLocation ? (
                            <div>
                              <span className="font-semibold">{tx.supplierName || '—'}</span>
                              {(tx.supplierDetails || tx.supplierLocation) && (
                                <span className="block text-[10px] text-gray-500">
                                  {tx.supplierDetails || tx.supplierLocation}
                                </span>
                              )}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-gray-700">
                          {tx.storageBox || (tx.rack || tx.bin ? `${tx.rack || '—'} / ${tx.bin || '—'}` : '—')}
                        </td>
                        <td className="py-2.5 px-3 text-gray-600 truncate max-w-[170px]">
                          {tx.recipient || tx.referenceNumber || 'N/A'}
                        </td>
                        <td className="py-2.5 px-3 text-gray-500">
                          {tx.processedByName || tx.processedBy?.name || 'System'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
