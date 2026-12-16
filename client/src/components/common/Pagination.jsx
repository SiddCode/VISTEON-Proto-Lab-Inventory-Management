import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

export default function Pagination({
  currentPage = 1,
  totalPages = 1,
  totalItems = 0,
  limit = 10,
  onPageChange,
  onLimitChange,
  showPageSizeSelector = true,
}) {
  if (totalItems === 0) return null;

  const safeLimit = Number(limit) || 10;
  const safeTotalPages = Math.max(1, Number(totalPages) || Math.ceil(totalItems / safeLimit) || 1);
  const safeCurrentPage = Math.min(Math.max(1, Number(currentPage) || 1), safeTotalPages);

  const startItem = totalItems === 0 ? 0 : (safeCurrentPage - 1) * safeLimit + 1;
  const endItem = Math.min(safeCurrentPage * safeLimit, totalItems);

  return (
    <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-5 py-3.5 bg-white border-t border-gray-100 rounded-b-xl">
      <div className="flex flex-wrap items-center gap-3 text-xs sm:text-sm text-gray-500">
        <span>
          Showing <span className="font-semibold text-gray-800">{startItem}</span> to{' '}
          <span className="font-semibold text-gray-800">{endItem}</span> of{' '}
          <span className="font-semibold text-gray-800">{totalItems}</span> records
        </span>

        {showPageSizeSelector && typeof onLimitChange === 'function' && (
          <div className="flex items-center gap-1.5">
            <label className="text-xs text-gray-400 font-medium">Rows:</label>
            <select
              value={safeLimit}
              onChange={(e) => onLimitChange(Number(e.target.value))}
              aria-label="Records per page"
              className="px-2 py-1 text-xs font-semibold text-gray-700 bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
            >
              {PAGE_SIZE_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <div className="inline-flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => onPageChange?.(safeCurrentPage - 1)}
          disabled={safeCurrentPage <= 1}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          title="Previous page"
        >
          <ChevronLeft className="w-4 h-4" />
          <span className="hidden xs:inline">Prev</span>
        </button>

        <span className="px-3 py-1.5 text-xs font-bold text-[#20252B] bg-gray-50 border border-gray-200 rounded-lg">
          Page {safeCurrentPage} of {safeTotalPages}
        </span>

        <button
          type="button"
          onClick={() => onPageChange?.(safeCurrentPage + 1)}
          disabled={safeCurrentPage >= safeTotalPages}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          title="Next page"
        >
          <span className="hidden xs:inline">Next</span>
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
