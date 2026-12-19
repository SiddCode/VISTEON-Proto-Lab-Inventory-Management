import React, { useState, useEffect } from 'react';
import BarcodeScannerInput from '../components/outward/BarcodeScannerInput';
import ManualComponentSearch from '../components/outward/ManualComponentSearch';
import OutwardModal from '../components/outward/OutwardModal';
import TransactionDetailsModal from '../components/reports/TransactionDetailsModal';
import Pagination from '../components/common/Pagination';
import EmptyState from '../components/common/EmptyState';
import Modal from '../components/common/Modal';
import { stockService } from '../services/stockService';
import { useAuth } from '../context/AuthContext';
import { ProgramBadge, TeamBadge } from '../components/common/Badge';
import { formatDateTimeIST } from '../utils/dateTime';
import {
  TABLE_SCROLL_CONTAINER,
  TH_FROZEN_PART,
  TH_FROZEN_ACTIONS,
  TH_STICKY_TOP,
  TD_FROZEN_PART,
  TD_FROZEN_ACTIONS,
} from '../utils/tableSticky';
import {
  ArrowUpFromLine,
  ScanBarcode,
  Search,
  CheckCircle2,
  Clock,
  Eye,
  RefreshCw,
  ArrowRight,
  Info,
} from 'lucide-react';

export default function OutwardPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const [adminSourceTeam, setAdminSourceTeam] = useState('FLA');

  const [selectedPart, setSelectedPart] = useState(null);
  const [outwardModalOpen, setOutwardModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('manual'); // 'manual' | 'scanner'
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  // Outward history with full server-side pagination
  const [recentTransactions, setRecentTransactions] = useState([]);
  const [loadingRecent, setLoadingRecent] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [destFilter, setDestFilter] = useState('ALL');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [pagination, setPagination] = useState({ totalItems: 0, totalPages: 1, limit: 10 });

  const [detailsModalOpen, setDetailsModalOpen] = useState(false);
  const [selectedTxn, setSelectedTxn] = useState(null);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);

  const effectiveSourceTeam = isAdmin ? adminSourceTeam : user?.role || 'FLA';

  const fetchOutwardHistory = async (pageOverride = null) => {
    setLoadingRecent(true);
    try {
      const targetPage = pageOverride ?? currentPage;
      const params = {
        type: 'OUTWARD',
        page: targetPage,
        limit: pageLimit,
      };
      if (!isAdmin) {
        params.sourceTeam = effectiveSourceTeam;
      }
      if (historySearch.trim()) params.q = historySearch.trim();
      if (destFilter !== 'ALL') params.destinationTeam = destFilter;

      const res = await stockService.getTransactions(params);
      if (res.success) {
        setRecentTransactions(res.transactions || []);
        setPagination(res.pagination || { totalItems: 0, totalPages: 1, currentPage: targetPage, limit: pageLimit });
      }
    } catch (err) {
      console.error('Failed to load outward history:', err);
    } finally {
      setLoadingRecent(false);
    }
  };

  useEffect(() => {
    fetchOutwardHistory();
  }, [currentPage, pageLimit, destFilter, effectiveSourceTeam]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setCurrentPage(1);
      fetchOutwardHistory(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [historySearch]);

  const handlePartSelected = (part) => {
    setSelectedPart(part);
    setOutwardModalOpen(true);
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-gray-200 shadow-xs">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl sm:text-2xl font-black text-[#20252B] tracking-tight">
              Team Stock Outward &amp; Transfer Terminal
            </h2>
            <TeamBadge team={effectiveSourceTeam} />
          </div>
          <p className="text-xs text-gray-500 mt-1">
            Issue components from your team&apos;s available inventory to any other team with live threshold alerts and audit history.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <div className="flex items-center gap-2 bg-gray-50 border border-gray-200 rounded-xl px-3 py-1.5 text-xs">
              <span className="font-semibold text-gray-500">Issuing Team:</span>
              <select
                value={adminSourceTeam}
                onChange={(e) => {
                  setAdminSourceTeam(e.target.value);
                  setSelectedPart(null);
                }}
                className="font-bold text-[#20252B] bg-transparent focus:outline-none"
              >
                <option value="FLA">FLA Central</option>
                <option value="WIP_PROTO">WIP PROTO</option>
                <option value="WIP_VIPRA">WIP VIPRA</option>
                <option value="WIP_WARRANTY">WIP WARRANTY</option>
              </select>
            </div>
          )}

          {selectedPart && (
            <button
              onClick={() => setOutwardModalOpen(true)}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-xl shadow-xs transition-colors"
            >
              <ArrowUpFromLine className="w-4 h-4" />
              Issue Selected ({selectedPart.partNumber})
            </button>
          )}
        </div>
      </div>

      {/* Mode Switcher Tabs & More Info Trigger */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setActiveTab('manual')}
            className={`flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl transition-all ${
              activeTab === 'manual'
                ? 'bg-[#20252B] text-white shadow-xs'
                : 'bg-white text-gray-600 hover:bg-gray-100 border border-gray-200'
            }`}
          >
            <Search className="w-4 h-4 text-[#F58220]" />
            Team Stock Selection
          </button>

          <button
            onClick={() => setActiveTab('scanner')}
            className={`flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl transition-all ${
              activeTab === 'scanner'
                ? 'bg-[#20252B] text-white shadow-xs'
                : 'bg-white text-gray-600 hover:bg-gray-100 border border-gray-200'
            }`}
          >
            <ScanBarcode className="w-4 h-4 text-[#F58220]" />
            Barcode Scanning (USB / Bluetooth)
          </button>
        </div>

        <button
          type="button"
          onClick={() => setRulesModalOpen(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-[#20252B] bg-white hover:bg-gray-50 border border-gray-200 hover:border-[#F58220]/60 rounded-xl shadow-2xs transition-colors"
        >
          <Info className="w-3.5 h-3.5 text-[#F58220]" />
          More Info
        </button>
      </div>

      {/* Main Action Area (Full Width — no empty container gap) */}
      <div className="space-y-4">
        {activeTab === 'scanner' ? (
          <BarcodeScannerInput
            sourceTeam={isAdmin ? effectiveSourceTeam : ''}
            onPartFound={(part) => handlePartSelected(part)}
            onError={(msg) => console.warn(msg)}
          />
        ) : (
          <ManualComponentSearch
            sourceTeam={isAdmin ? effectiveSourceTeam : ''}
            refreshTrigger={refreshTrigger}
            onSelectPart={(part) => handlePartSelected(part)}
            selectedPartId={selectedPart?._id}
          />
        )}

        {selectedPart && (
          <div className="bg-white rounded-xl border-2 border-[#F58220] p-4 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#F58220]">
                Selected From {effectiveSourceTeam}
              </span>
              <h4 className="text-base font-extrabold text-[#20252B]">{selectedPart.partNumber}</h4>
              <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500 font-mono mt-0.5">
                <span>MPN: {selectedPart.mpn}</span>
                <span>•</span>
                <span>TRK: {selectedPart.trackingId}</span>
                {selectedPart.barcode && (
                  <>
                    <span>•</span>
                    <span>BC: {selectedPart.barcode}</span>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center gap-4">
              <div className="text-right">
                <span className="text-xs text-gray-500 block">Available:</span>
                <span className="font-extrabold text-base text-emerald-600">
                  {selectedPart.availableQuantity} units
                </span>
              </div>

              <button
                onClick={() => setOutwardModalOpen(true)}
                className="px-4 py-2 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-lg shadow-xs transition-colors"
              >
                Open Outward Form
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Outward History Audit Table (Paginated) */}
      <div className="bg-white rounded-2xl border border-gray-200 shadow-xs overflow-hidden">
        <div className="p-5 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#F58220]" />
            <h3 className="text-sm font-bold text-[#20252B]">
              Outward History ({pagination.totalItems || 0})
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Search Txn ID, Part, Barcode, PO, Supplier..."
                className="pl-8 pr-3 py-1.5 text-xs bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] w-60"
              />
            </div>

            <select
              value={destFilter}
              onChange={(e) => {
                setDestFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="px-2.5 py-1.5 text-xs bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
            >
              <option value="ALL">All Destinations</option>
              <option value="FG_STORE">FG Store</option>
              <option value="FLA">FLA Central</option>
              <option value="WIP_PROTO">WIP PROTO</option>
              <option value="WIP_VIPRA">WIP VIPRA</option>
              <option value="WIP_WARRANTY">WIP WARRANTY</option>
            </select>

            <button
              onClick={() => fetchOutwardHistory()}
              className="p-1.5 text-gray-500 hover:text-gray-800 border border-gray-200 rounded-lg transition-colors"
              title="Refresh Outward History"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingRecent ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {recentTransactions.length === 0 ? (
          <EmptyState
            icon={ArrowUpFromLine}
            title="No Outward History"
            description="No outward transactions match the selected filters."
          />
        ) : (
          <>
            <div className={TABLE_SCROLL_CONTAINER}>
              <table className="w-full text-left text-xs whitespace-nowrap">
                <thead className="bg-gray-50 text-gray-500 font-bold uppercase tracking-wider text-[10px] border-b border-gray-100">
                  <tr>
                    <th className={`${TH_FROZEN_PART} py-2.5 px-3`}>Part Number</th>
                    <th className={`${TH_FROZEN_ACTIONS} py-2.5 px-3 text-center`}>Actions</th>
                    <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-right`}>Qty</th>
                    <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Program</th>
                    <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Source → Destination</th>
                    <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Supplier</th>
                    <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Date &amp; Time</th>
                    <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Outward / Transfer ID</th>
                    <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>MPN / Barcode / PO</th>
                    <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Issued By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {recentTransactions.map((tx) => (
                    <tr key={tx._id} className="group hover:bg-gray-50/80 transition-colors">
                      <td className={`${TD_FROZEN_PART} bg-white group-hover:bg-gray-50 py-2.5 px-3 font-bold text-[#20252B]`}>
                        <span className="block truncate" title={tx.partNumber}>{tx.partNumber}</span>
                      </td>
                      <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-gray-50 py-2.5 px-3 text-center`}>
                        <button
                          onClick={() => {
                            setSelectedTxn(tx);
                            setDetailsModalOpen(true);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 text-gray-600 hover:text-[#20252B] bg-gray-100 hover:bg-gray-200 rounded-md text-[11px] font-semibold"
                          title="View Full Audit Snapshot"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          View
                        </button>
                      </td>
                      <td className="py-2.5 px-3 text-right font-extrabold text-[#F58220]">
                        -{tx.quantity}
                      </td>
                      <td className="py-2.5 px-3">
                        <ProgramBadge program={tx.program} />
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="inline-flex items-center gap-1 flex-wrap">
                          <TeamBadge team={tx.sourceTeam || 'FLA'} />
                          <ArrowRight className="w-3 h-3 text-gray-400" />
                          <TeamBadge team={tx.destinationTeam || tx.recipient || 'N/A'} />
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-gray-600">
                        {tx.supplierName || tx.supplierLocation ? (
                          <div>
                            <div className="font-semibold text-gray-800">{tx.supplierName || '—'}</div>
                            {tx.supplierLocation && (
                              <div className="text-[10px] text-gray-500">{tx.supplierLocation}</div>
                            )}
                          </div>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-gray-500 whitespace-nowrap">
                        {formatDateTimeIST(tx.transactionDate)}
                      </td>
                      <td className="py-2.5 px-3 font-mono">
                        <div className="font-bold text-gray-800">{tx.transferId || tx.transactionId}</div>
                        <div className="text-[10px] text-gray-400">{tx.transactionId}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="text-[11px] font-mono text-gray-600">
                          {tx.mpn} {tx.barcode ? `· ${tx.barcode}` : ''}
                        </div>
                        {tx.poNumber && (
                          <span className="text-[10px] font-mono font-bold text-blue-700">PO: {tx.poNumber}</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-gray-500">{tx.processedByName || 'Operator'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <Pagination
              currentPage={pagination.currentPage || currentPage}
              totalPages={pagination.totalPages || 1}
              totalItems={pagination.totalItems || 0}
              limit={pagination.limit || pageLimit}
              onPageChange={(p) => setCurrentPage(p)}
              onLimitChange={(newLimit) => {
                setPageLimit(newLimit);
                setCurrentPage(1);
              }}
            />
          </>
        )}
      </div>

      {/* Modals */}
      <OutwardModal
        isOpen={outwardModalOpen}
        onClose={() => setOutwardModalOpen(false)}
        part={selectedPart}
        sourceTeamOverride={isAdmin ? effectiveSourceTeam : ''}
        onSuccess={() => {
          setSelectedPart(null);
          setRefreshTrigger((k) => k + 1);
          fetchOutwardHistory(1);
        }}
      />

      <TransactionDetailsModal
        isOpen={detailsModalOpen}
        onClose={() => {
          setDetailsModalOpen(false);
          setSelectedTxn(null);
        }}
        transaction={selectedTxn}
      />

      <Modal
        isOpen={rulesModalOpen}
        onClose={() => setRulesModalOpen(false)}
        title="OUTWARD & TRANSFER RULES"
        maxWidth="max-w-lg"
      >
        <div className="space-y-4 text-xs">
          <div className="flex items-center gap-2 text-emerald-700 font-semibold">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>Operational Guidelines for Stock Transfers</span>
          </div>

          <ol className="list-decimal list-inside space-y-2.5 text-gray-600 leading-relaxed">
            <li>
              <strong className="text-gray-800">Team-Scoped Stock:</strong> Only components currently available in your own team&apos;s balance can be issued.
            </li>
            <li>
              <strong className="text-gray-800">Dynamic Destinations:</strong> Select any of the other 3 teams (your own team is excluded automatically).
            </li>
            <li>
              <strong className="text-gray-800">Threshold Alert:</strong> Remaining stock &le; component threshold shows an inline warning prior to confirmation.
            </li>
            <li>
              <strong className="text-gray-800">Location &amp; Notification:</strong> Receiving team starts as <em>Location Pending</em> and is notified immediately.
            </li>
          </ol>
        </div>
      </Modal>
    </div>
  );
}
