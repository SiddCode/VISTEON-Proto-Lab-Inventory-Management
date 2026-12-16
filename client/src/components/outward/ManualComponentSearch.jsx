import React, { useState, useEffect } from 'react';
import { Search, Package, MapPin, Check } from 'lucide-react';
import { stockService } from '../../services/stockService';
import { inventoryService } from '../../services/inventoryService';
import { ProgramBadge } from '../common/Badge';
import Pagination from '../common/Pagination';

const FALLBACK_PROGRAMS = [
  'Renault Nissan',
  'Mahindra',
  'Skoda',
  'Tata',
  'TVS',
  'Royal Enfield',
  'Honda',
  'Maruti Suzuki',
  'PSA',
];

export default function ManualComponentSearch({ onSelectPart, selectedPartId, sourceTeam = '', refreshTrigger = 0 }) {
  const [query, setQuery] = useState('');
  const [program, setProgram] = useState('ALL');
  const [programsList, setProgramsList] = useState(FALLBACK_PROGRAMS);
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [pagination, setPagination] = useState({ totalPages: 1, totalItems: 0, limit: 10 });

  useEffect(() => {
    inventoryService
      .getPrograms()
      .then((res) => {
        if (res?.success && Array.isArray(res.programs) && res.programs.length > 0) {
          setProgramsList(res.programs);
        }
      })
      .catch(() => {});
  }, []);

  const fetchResults = async (pageOverride = null) => {
    setLoading(true);
    try {
      const targetPage = pageOverride ?? currentPage;
      const params = {
        page: targetPage,
        limit: pageLimit,
      };
      if (sourceTeam) params.sourceTeam = sourceTeam;
      if (query.trim()) params.q = query.trim();
      if (program !== 'ALL') params.program = program;

      const res = await stockService.getOutwardItems(params);
      if (res.success) {
        setResults(res.items || []);
        setPagination(res.pagination || { totalPages: 1, totalItems: 0, currentPage: targetPage, limit: pageLimit });
      }
    } catch (err) {
      console.error('Failed to search team outward inventory:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchResults();
  }, [currentPage, pageLimit, program, sourceTeam, refreshTrigger]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setCurrentPage(1);
      fetchResults(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-5 shadow-xs space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <label className="text-xs font-bold uppercase tracking-wider text-gray-700 flex items-center gap-2">
          <Search className="w-4 h-4 text-[#F58220]" />
          Available Inventory Components ({pagination.totalItems || 0})
        </label>
        <span className="text-[11px] text-gray-500">
          Showing only stock currently owned by your team
        </span>
      </div>

      {/* Search & Program Filter Toolbar */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="sm:col-span-2 relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by Part Number, MPN, Tracking ID, Barcode, PO Number..."
            className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white transition-all"
          />
        </div>

        <div>
          <select
            value={program}
            onChange={(e) => {
              setProgram(e.target.value);
              setCurrentPage(1);
            }}
            className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] transition-all"
          >
            <option value="ALL">All Programs</option>
            <option value="Not Assigned">Not Assigned</option>
            {programsList.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Results List */}
      <div className="space-y-2">
        {loading ? (
          <div className="text-center py-6 text-xs text-gray-400">Searching team available stock...</div>
        ) : results.length === 0 ? (
          <div className="text-center py-8 text-xs text-gray-400 bg-gray-50 rounded-lg border border-dashed border-gray-200">
            No available components found in this team&apos;s inventory.
          </div>
        ) : (
          results.map((part) => {
            const isSelected = selectedPartId === part._id;
            const locDisplay =
              part.rack && part.pin
                ? `${part.rack} / ${part.pin}`
                : part.rack && part.bin
                  ? `${part.rack} / ${part.bin}`
                  : part.storageBox || 'Location Pending';

            return (
              <div
                key={`${part._id}-${part.teamBalanceId || part.owningTeam}`}
                onClick={() => onSelectPart(part)}
                className={`p-3 rounded-lg border cursor-pointer transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                  isSelected
                    ? 'border-[#F58220] bg-[#FFF3E8]/50 ring-1 ring-[#F58220]'
                    : 'border-gray-200 hover:border-gray-300 hover:bg-gray-50/80 bg-white'
                }`}
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-sm text-[#20252B]">{part.partNumber}</span>
                    <ProgramBadge program={part.program} />
                    {part.poNumber && (
                      <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                        PO: {part.poNumber}
                      </span>
                    )}
                    {isSelected && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#F58220] bg-white px-2 py-0.5 rounded-full border border-[#F58220]/40">
                        <Check className="w-3 h-3" /> Selected
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500 font-mono mt-1">
                    <span>MPN: {part.mpn}</span>
                    <span>•</span>
                    <span>TRK: {part.trackingId}</span>
                    {part.barcode && (
                      <>
                        <span>•</span>
                        <span className="text-gray-700 font-bold">BC: {part.barcode}</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-4 pt-2 sm:pt-0 border-t sm:border-t-0 border-gray-100">
                  <div className="flex items-center gap-1 text-xs text-gray-600 font-mono">
                    <MapPin className="w-3.5 h-3.5 text-[#F58220]" />
                    {locDisplay}
                  </div>
                  <div className="text-right">
                    <span className="inline-flex items-center gap-1 text-xs font-extrabold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                      <Package className="w-3.5 h-3.5" />
                      {part.availableQuantity} avail
                    </span>
                  </div>
                </div>
              </div>
            );
          })
        )}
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
    </div>
  );
}
