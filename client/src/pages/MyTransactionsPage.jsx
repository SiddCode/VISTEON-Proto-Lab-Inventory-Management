import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { stockService } from '../services/stockService';
import { ProgramBadge, TransactionTypeBadge } from '../components/common/Badge';
import Pagination from '../components/common/Pagination';
import EmptyState from '../components/common/EmptyState';
import { SkeletonRow } from '../components/common/LoadingSpinner';
import TransactionDetailsModal from '../components/reports/TransactionDetailsModal';
import { formatDateTimeIST } from '../utils/dateTime';
import {
  TABLE_SCROLL_CONTAINER,
  TH_FROZEN_PART,
  TH_FROZEN_ACTIONS,
  TH_STICKY_TOP,
  TD_FROZEN_PART,
  TD_FROZEN_ACTIONS,
} from '../utils/tableSticky';
import { History, Search, RefreshCw, Eye } from 'lucide-react';

export default function MyTransactionsPage() {
  const { user } = useAuth();
  const teamLabel = user?.team ? user.team.replace('_', ' ') : 'Team';
  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [scopeMine, setScopeMine] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [pagination, setPagination] = useState({ totalPages: 1, totalItems: 0, limit: 10 });

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [selectedTxn, setSelectedTxn] = useState(null);

  const fetchTransactions = async () => {
    setLoading(true);
    try {
      const params = { page: currentPage, limit: pageLimit };
      if (typeFilter !== 'ALL') params.type = typeFilter;
      if (searchQuery.trim()) params.q = searchQuery.trim();
      if (scopeMine) params.mine = 'true';

      const res = await stockService.getTransactions(params);
      if (res.success) {
        setTransactions(res.transactions || []);
        setPagination(res.pagination || { totalPages: 1, totalItems: 0, limit: pageLimit });
      }
    } catch (err) {
      console.error('Failed to fetch transactions:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTransactions();
  }, [currentPage, pageLimit, typeFilter, scopeMine]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setCurrentPage(1);
      fetchTransactions();
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-gray-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <History className="w-6 h-6 text-[#F58220]" />
            <h2 className="text-xl sm:text-2xl font-black text-[#20252B] tracking-tight">
              My Transactions — {teamLabel}
            </h2>
          </div>
          <p className="text-xs text-gray-500 mt-1">
            Team audit history showing only INWARD (received) and OUTWARD (issued) component movements
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              setScopeMine(!scopeMine);
              setCurrentPage(1);
            }}
            className={`px-3 py-2 text-xs font-bold rounded-xl border transition-colors ${
              scopeMine
                ? 'bg-[#F58220] text-white border-[#F58220]'
                : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
            }`}
          >
            {scopeMine ? 'Showing: Processed By Me' : 'Showing: All Team Ledger'}
          </button>
          <button
            onClick={fetchTransactions}
            className="p-2 text-gray-500 hover:text-gray-700 bg-gray-50 hover:bg-gray-100 rounded-xl border border-gray-200"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="sm:col-span-2 relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search Transaction ID, Part No, Tracking ID, Request ID, Recipient, Supplier..."
            className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
          />
        </div>
        <select
          value={typeFilter}
          onChange={(e) => {
            setTypeFilter(e.target.value);
            setCurrentPage(1);
          }}
          className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg"
        >
          <option value="ALL">All Types (Inward &amp; Outward)</option>
          <option value="INWARD">Inward Only</option>
          <option value="OUTWARD">Outward Only</option>
        </select>
      </div>

      <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
        <div className={TABLE_SCROLL_CONTAINER}>
          <table className="w-full text-left text-xs whitespace-nowrap">
            <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
              <tr>
                <th className={`${TH_FROZEN_PART} py-3 px-4`}>Part Number</th>
                <th className={`${TH_FROZEN_ACTIONS} py-3 px-3 text-center`}>Actions</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4 text-right`}>Qty</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Type</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Program</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Date &amp; Time</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Recipient / Ref</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Supplier</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Transaction ID</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Tracking ID</th>
                <th className={`${TH_STICKY_TOP} py-3 px-4`}>Processed By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                Array.from({ length: 6 }).map((_, i) => <SkeletonRow key={i} cols={11} />)
              ) : transactions.length === 0 ? (
                <tr>
                  <td colSpan={11}>
                    <EmptyState title="No Transactions Found" description="No inward or outward movements match the filter." />
                  </td>
                </tr>
              ) : (
                transactions.map((t) => (
                  <tr key={t._id} className="group hover:bg-gray-50/70">
                    <td className={`${TD_FROZEN_PART} bg-white group-hover:bg-gray-50 py-3 px-4 font-bold text-[#20252B]`}>
                      <span className="block truncate" title={t.partNumber}>{t.partNumber}</span>
                    </td>
                    <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-gray-50 py-3 px-3 text-center`}>
                      <button
                        onClick={() => {
                          setSelectedTxn(t);
                          setDetailsOpen(true);
                        }}
                        className="p-1.5 text-gray-500 hover:text-[#20252B] hover:bg-gray-100 rounded"
                        title="View Transaction Details"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-black">{t.quantity}</td>
                    <td className="py-3 px-4"><TransactionTypeBadge type={t.displayType || t.type} /></td>
                    <td className="py-3 px-4"><ProgramBadge program={t.program} /></td>
                    <td className="py-3 px-4 text-gray-600">{formatDateTimeIST(t.transactionDate)}</td>
                    <td className="py-3 px-4">
                      <span className="font-semibold text-gray-800">{t.recipient || '—'}</span>
                      {(t.requestId || t.referenceNumber) && (
                        <span className="block text-[10px] font-mono text-[#F58220]">
                          {t.requestId || t.referenceNumber}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-gray-600">
                      {t.supplierName || t.supplierLocation ? (
                        <div>
                          <div className="font-semibold text-gray-800">{t.supplierName || '—'}</div>
                          {t.supplierLocation && (
                            <div className="text-[10px] text-gray-500">{t.supplierLocation}</div>
                          )}
                        </div>
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono font-bold text-[#20252B]">{t.transactionId}</td>
                    <td className="py-3 px-4 font-mono text-gray-600">{t.trackingId}</td>
                    <td className="py-3 px-4 text-gray-600">{t.processedByName}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <Pagination
          currentPage={pagination.currentPage || currentPage}
          totalPages={pagination.totalPages}
          totalItems={pagination.totalItems}
          limit={pagination.limit || pageLimit}
          onPageChange={(page) => setCurrentPage(page)}
          onLimitChange={(newLimit) => {
            setPageLimit(newLimit);
            setCurrentPage(1);
          }}
        />
      </div>

      <TransactionDetailsModal
        isOpen={detailsOpen}
        onClose={() => {
          setDetailsOpen(false);
          setSelectedTxn(null);
        }}
        transaction={selectedTxn}
      />
    </div>
  );
}
