import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { availabilityService } from '../services/availabilityService';
import { requestService } from '../services/requestService';
import { useAuth } from '../context/AuthContext';
import { useNotification } from '../context/NotificationContext';
import { ProgramBadge, AvailabilityBadge, TeamBadge } from '../components/common/Badge';
import Pagination from '../components/common/Pagination';
import EmptyState from '../components/common/EmptyState';
import { SkeletonRow } from '../components/common/LoadingSpinner';
import SubmitRequestModal from '../components/requests/SubmitRequestModal';
import BulkRequestUploadModal from '../components/requests/BulkRequestUploadModal';
import {
  TABLE_SCROLL_CONTAINER,
  TH_FROZEN_PART,
  TH_FROZEN_ACTIONS,
  TH_STICKY_TOP,
  TD_FROZEN_PART,
  TD_FROZEN_ACTIONS,
} from '../utils/tableSticky';
import {
  Search,
  RefreshCw,
  ClipboardList,
  PackageCheck,
  Send,
  Ban,
  ShoppingCart,
  Plus,
  Trash2,
  CheckCircle2,
  X,
  Upload,
  Download,
} from 'lucide-react';

const WIP_ROLES = ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'];

const getDefaultRequiredDate = () => {
  const d = new Date();
  d.setDate(d.getDate() + 3);
  return d.toISOString().split('T')[0];
};

export default function AvailabilityCheckerPage() {
  const { user } = useAuth();
  const { notifySuccess, notifyError } = useNotification();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const isWip = WIP_ROLES.includes(user?.role);

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState(searchParams.get('q') || '');
  const [requiredQuantityInput, setRequiredQuantityInput] = useState('1');
  const [programFilter, setProgramFilter] = useState('ALL');
  const [rackFilter, setRackFilter] = useState('ALL');
  const [binFilter, setBinFilter] = useState('ALL');
  const [availabilityFilter, setAvailabilityFilter] = useState('ALL');
  const [availablePrograms, setAvailablePrograms] = useState([]);
  const [availableRacks, setAvailableRacks] = useState([]);
  const [availableBins, setAvailableBins] = useState([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [pagination, setPagination] = useState({ totalPages: 1, totalItems: 0, limit: 10 });

  // Single Quick Request Modal state
  const [requestModalOpen, setRequestModalOpen] = useState(false);
  const [selectedComponent, setSelectedComponent] = useState(null);

  // Excel/CSV Bulk Request Upload Modal state
  const [uploadModalOpen, setUploadModalOpen] = useState(false);

  // Per-row quantity inputs for Bulk Cart
  const [rowQtyInputs, setRowQtyInputs] = useState({});

  // Bulk Request Cart state: [{ component, requestedQuantity }]
  const [cart, setCart] = useState([]);
  const [cartExpanded, setCartExpanded] = useState(true);
  const [requiredDate, setRequiredDate] = useState(getDefaultRequiredDate);
  const [purpose, setPurpose] = useState('');
  const [submittingBulk, setSubmittingBulk] = useState(false);
  const bulkSubmitLockRef = useRef(false);

  useEffect(() => {
    const qParam = searchParams.get('q');
    if (qParam !== null) setSearchQuery(qParam);
  }, [searchParams]);

  const fetchAvailability = async () => {
    setLoading(true);
    try {
      const params = {
        page: currentPage,
        limit: pageLimit,
      };
      if (searchQuery.trim()) params.q = searchQuery.trim();
      if (programFilter !== 'ALL') params.program = programFilter;
      if (rackFilter !== 'ALL') params.rack = rackFilter;
      if (binFilter !== 'ALL') params.bin = binFilter;
      if (availabilityFilter !== 'ALL') params.availability = availabilityFilter;

      const res = await availabilityService.checkAvailability(params);
      if (res.success) {
        setItems(res.items || []);
        setPagination(res.pagination || { totalPages: 1, totalItems: 0, limit: pageLimit });
        if (res.filters?.availablePrograms) setAvailablePrograms(res.filters.availablePrograms);
        if (res.filters?.availableRacks) setAvailableRacks(res.filters.availableRacks);
        if (res.filters?.availableBins) setAvailableBins(res.filters.availableBins);
      }
    } catch (err) {
      console.error('Failed to check availability:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAvailability();
  }, [currentPage, pageLimit, programFilter, rackFilter, binFilter, availabilityFilter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setCurrentPage(1);
      fetchAvailability();
    }, 300);
    const handleDownloadSampleTemplate = async () => {
    try {
      const blob = await requestService.downloadSampleRequestTemplate();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'VISTEON_Bulk_Request_Template.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      notifySuccess('Downloaded VISTEON Bulk Request Template (.xlsx).');
    } catch {
      notifyError('Failed to download sample request template.');
    }
  };

  return () => clearTimeout(timer);
  }, [searchQuery]);

  const clearFilters = () => {
    setSearchQuery('');
    setRequiredQuantityInput('1');
    setProgramFilter('ALL');
    setRackFilter('ALL');
    setBinFilter('ALL');
    setAvailabilityFilter('ALL');
    setCurrentPage(1);
  };

  const handleRequiredQuantityChange = (e) => {
    const raw = e.target.value;
    if (raw === '') {
      setRequiredQuantityInput('');
      return;
    }
    const digitsOnly = raw.replace(/[^0-9]/g, '').replace(/^0+/, '');
    if (!digitsOnly) return;
    setRequiredQuantityInput(digitsOnly);
  };

  const handleRequiredQuantityBlur = () => {
    const parsed = parseInt(requiredQuantityInput, 10);
    if (!Number.isInteger(parsed) || parsed < 1) {
      setRequiredQuantityInput('1');
    }
  };

  const parsedRequiredQty = parseInt(requiredQuantityInput, 10);
  const effectiveRequiredQty =
    Number.isInteger(parsedRequiredQty) && parsedRequiredQty >= 1 ? parsedRequiredQty : 1;

  const handleRowQtyChange = (itemId, val) => {
    setRowQtyInputs((prev) => ({
      ...prev,
      [itemId]: val,
    }));
  };

  const handleAddToCart = (item) => {
    if (!item || item.availableQuantity <= 0) {
      notifyError(`${item?.partNumber || 'Component'} is out of stock and cannot be added.`);
      return;
    }

    const rawVal = rowQtyInputs[item._id];
    const parsedQty = rawVal === undefined || rawVal === '' ? 1 : Number(rawVal);

    if (!Number.isFinite(parsedQty) || parsedQty <= 0 || !Number.isInteger(parsedQty)) {
      notifyError('Requested quantity must be a positive whole number greater than zero.');
      return;
    }

    if (parsedQty > item.availableQuantity) {
      notifyError(`Cannot add ${parsedQty} units of ${item.partNumber}: only ${item.availableQuantity} available in FLA Central.`);
      return;
    }

    setCartExpanded(true);
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.component._id === item._id);
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = { component: item, requestedQuantity: parsedQty };
        return updated;
      }
      return [...prev, { component: item, requestedQuantity: parsedQty }];
    });

    const alreadyInCart = cart.some((c) => c.component._id === item._id);
    notifySuccess(
      alreadyInCart
        ? `Updated ${item.partNumber} quantity in Request Cart to ${parsedQty}.`
        : `Added ${item.partNumber} (${parsedQty} units) to Request Cart.`
    );
  };

  const handleUpdateCartQty = (componentId, nextQtyRaw) => {
    const num = Number(nextQtyRaw);
    setCart((prev) =>
      prev.map((entry) => {
        if (entry.component._id !== componentId) return entry;
        if (nextQtyRaw === '') {
          return { ...entry, requestedQuantity: '' };
        }
        if (!Number.isFinite(num)) return entry;
        const clamped = Math.max(0, Math.min(Math.floor(num), entry.component.availableQuantity));
        return { ...entry, requestedQuantity: clamped };
      })
    );
  };

  const handleRemoveFromCart = (componentId) => {
    setCart((prev) => prev.filter((c) => c.component._id !== componentId));
  };

  const totalRequestedUnits = cart.reduce(
    (sum, entry) => sum + (Number(entry.requestedQuantity) > 0 ? Number(entry.requestedQuantity) : 0),
    0
  );

  const handleSubmitBulkRequest = async (e) => {
    e.preventDefault();
    if (bulkSubmitLockRef.current || submittingBulk) return;

    if (cart.length === 0) {
      notifyError('Please add at least one component to the Request Cart.');
      return;
    }

    if (!requiredDate) {
      notifyError('Please select a Required Date.');
      return;
    }

    const payloadItems = [];
    for (const entry of cart) {
      const q = Number(entry.requestedQuantity);
      if (!Number.isFinite(q) || q <= 0 || !Number.isInteger(q)) {
        notifyError(`Invalid requested quantity for ${entry.component.partNumber}. Must be >= 1.`);
        return;
      }
      if (q > entry.component.availableQuantity) {
        notifyError(
          `${entry.component.partNumber}: requested ${q} exceeds FLA available stock (${entry.component.availableQuantity}).`
        );
        return;
      }
      payloadItems.push({
        inventoryRecordId: entry.component._id,
        requestedQuantity: q,
      });
    }

    bulkSubmitLockRef.current = true;
    setSubmittingBulk(true);
    try {
      const res = await requestService.createBulkRequest({
        items: payloadItems,
        requiredDate,
        purpose: purpose.trim(),
      });
      if (res.success) {
        notifySuccess(res.message);
        setCart([]);
        setPurpose('');
        setRowQtyInputs({});
        fetchAvailability();
      }
    } catch (err) {
      const msg = err.response?.data?.message || 'Failed to submit bulk request.';
      notifyError(msg);
      fetchAvailability();
    } finally {
      bulkSubmitLockRef.current = false;
      setSubmittingBulk(false);
    }
  };

  const handleDownloadSampleTemplate = async () => {
    try {
      const blob = await requestService.downloadSampleRequestTemplate();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'VISTEON_Bulk_Request_Template.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      notifySuccess('Downloaded VISTEON Bulk Request Template (.xlsx).');
    } catch {
      notifyError('Failed to download sample request template.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-gray-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <PackageCheck className="w-6 h-6 text-[#F58220]" />
            <h2 className="text-xl sm:text-2xl font-black text-[#20252B] tracking-tight">
              Availability Checker
            </h2>
            <span className="text-xs font-bold text-gray-500 bg-gray-100 px-2.5 py-0.5 rounded-full">
              {pagination.totalItems} Components
            </span>
          </div>
          <p className="text-xs text-gray-500 mt-1">
            {isWip
              ? 'Check live FLA Central stock, add multiple components to your Request Cart, and submit a single bulk request.'
              : 'Real-time component availability lookup across all OEM programs and storage racks'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleDownloadSampleTemplate}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-[#20252B] bg-gray-50 hover:bg-gray-100 border border-gray-200 rounded-xl transition-colors"
            title="Download Sample Excel Request Template"
          >
            <Download className="w-4 h-4 text-[#F58220]" />
            Download Sample Request Template
          </button>

          {isWip && (
            <>
              <button
                type="button"
                onClick={() => setUploadModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-xl shadow-xs transition-colors"
              >
                <Upload className="w-4 h-4" />
                Upload Bulk Request File
              </button>

              <button
                type="button"
                onClick={() => setCartExpanded((v) => !v)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-bold rounded-xl border transition-colors ${
                  cart.length > 0
                    ? 'bg-[#FFF3E8] text-[#C96311] border-[#F58220]/40 hover:bg-orange-100'
                    : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                }`}
              >
                <ShoppingCart className="w-4 h-4 text-[#F58220]" />
                Request Cart ({cart.length} SKUs · {totalRequestedUnits} Units)
              </button>
            </>
          )}

          <button
            onClick={fetchAvailability}
            className="p-2 text-gray-500 hover:text-gray-700 bg-gray-50 hover:bg-gray-100 rounded-xl border border-gray-200 transition-colors"
            title="Refresh Live Stock"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          <button
            onClick={() => navigate(isWip ? '/my-requests' : '/requests')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-[#20252B] hover:bg-gray-800 rounded-xl shadow-xs transition-colors"
          >
            <ClipboardList className="w-4 h-4 text-[#F58220]" />
            {isWip ? 'View My Requests' : 'Manage Request Window'}
          </button>
        </div>
      </div>

      {/* WIP Bulk Request Cart Panel */}
      {isWip && (cart.length > 0 || cartExpanded) && (
        <div className="bg-white rounded-2xl border-2 border-[#F58220]/30 shadow-xs overflow-hidden">
          <div className="bg-[#20252B] text-white px-5 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <ShoppingCart className="w-4 h-4 text-[#F58220]" />
              <span className="font-bold text-sm">Bulk Component Request Cart</span>
              <TeamBadge team={user?.team || user?.role} />
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#F58220] text-white">
                {cart.length} {cart.length === 1 ? 'Component' : 'Components'} · {totalRequestedUnits} Total Units
              </span>
            </div>
            <div className="flex items-center gap-2">
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCart([])}
                  className="text-[11px] font-semibold text-gray-300 hover:text-white px-2 py-1 rounded hover:bg-white/10"
                >
                  Clear Cart
                </button>
              )}
              <button
                type="button"
                onClick={() => setCartExpanded(false)}
                className="p-1 text-gray-400 hover:text-white rounded"
                title="Collapse Cart"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {cart.length === 0 ? (
            <div className="px-5 py-4 text-xs text-gray-500 flex items-center justify-between">
              <span>
                Enter quantities in the availability table below and click <strong>Add to Request</strong> to bundle multiple components into one parent Request ID.
              </span>
            </div>
          ) : (
            <form onSubmit={handleSubmitBulkRequest} className="p-5 space-y-4">
              <div className="overflow-auto max-h-[42vh] border border-gray-200 rounded-xl">
                <table className="w-full text-left text-xs whitespace-nowrap">
                  <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
                    <tr>
                      <th className={`${TH_FROZEN_PART} py-2.5 px-3`}>Part Number</th>
                      <th className={`${TH_FROZEN_ACTIONS} py-2.5 px-3 text-center`}>Actions</th>
                      <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-right`}>Available in FLA</th>
                      <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-center`}>Requested Qty</th>
                      <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Program</th>
                      <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Tracking ID</th>
                      <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>MPN</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {cart.map(({ component, requestedQuantity }) => (
                      <tr key={component._id} className="group hover:bg-gray-50/60">
                        <td className={`${TD_FROZEN_PART} bg-white group-hover:bg-gray-50 py-2.5 px-3 font-bold text-[#20252B]`}>
                          <span className="block truncate" title={component.partNumber}>{component.partNumber}</span>
                        </td>
                        <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-gray-50 py-2.5 px-3 text-center`}>
                          <button
                            type="button"
                            onClick={() => handleRemoveFromCart(component._id)}
                            className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg"
                            title="Remove from Request Cart"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-gray-800">
                          {component.availableQuantity}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <input
                            type="number"
                            min={1}
                            max={component.availableQuantity}
                            step={1}
                            value={requestedQuantity}
                            onChange={(e) => handleUpdateCartQty(component._id, e.target.value)}
                            className="w-24 px-2 py-1 text-center font-mono font-bold border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
                          />
                        </td>
                        <td className="py-2.5 px-3"><ProgramBadge program={component.program} /></td>
                        <td className="py-2.5 px-3 font-mono text-[#F58220] font-semibold">{component.trackingId}</td>
                        <td className="py-2.5 px-3 font-mono text-gray-600">{component.mpn}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
                <div>
                  <label className="block text-[11px] font-bold uppercase text-gray-700 mb-1">
                    Required Date <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="date"
                    required
                    value={requiredDate}
                    onChange={(e) => setRequiredDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase text-gray-700 mb-1">
                    Purpose / Build Reference
                  </label>
                  <input
                    type="text"
                    value={purpose}
                    onChange={(e) => setPurpose(e.target.value)}
                    placeholder="e.g. Proto batch harness & ECU build..."
                    className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
                  />
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={submittingBulk}
                    className="w-full md:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 text-xs sm:text-sm font-black text-white bg-[#F58220] hover:bg-[#DF7215] disabled:opacity-60 rounded-xl shadow-sm transition-colors cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {submittingBulk
                      ? 'Submitting Bulk Request...'
                      : `Submit Bulk Request (${cart.length} SKUs · ${totalRequestedUnits} Units)`}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Search & Filters Bar */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3 items-center">
          <div className="lg:col-span-2 relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Part Number, MPN, Tracking ID, or Barcode..."
              className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white transition-all"
            />
          </div>

          <div className="flex items-center gap-2 bg-orange-50/70 border border-orange-200 rounded-lg px-2.5 py-1.5">
            <label
              htmlFor="availability-required-qty"
              className="text-[11px] font-bold text-[#20252B] whitespace-nowrap uppercase tracking-wide"
            >
              Req Qty:
            </label>
            <input
              id="availability-required-qty"
              type="text"
              inputMode="numeric"
              pattern="[1-9][0-9]*"
              value={requiredQuantityInput}
              onChange={handleRequiredQuantityChange}
              onBlur={handleRequiredQuantityBlur}
              placeholder="1"
              aria-label="Required Quantity"
              className="w-full min-w-[56px] px-2 py-0.5 text-center font-mono font-black text-xs sm:text-sm text-[#20252B] bg-white border border-orange-300 rounded focus:outline-none focus:ring-2 focus:ring-[#F58220]"
            />
          </div>

          <select
            value={programFilter}
            onChange={(e) => {
              setProgramFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
          >
            <option value="ALL">All Programs</option>
            {availablePrograms.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>

          <select
            value={rackFilter}
            onChange={(e) => {
              setRackFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
          >
            <option value="ALL">All Racks</option>
            {availableRacks.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>

          <select
            value={binFilter}
            onChange={(e) => {
              setBinFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
          >
            <option value="ALL">All Bins</option>
            {availableBins.map((b) => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>

          <select
            value={availabilityFilter}
            onChange={(e) => {
              setAvailabilityFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
          >
            <option value="ALL">All Availability</option>
            <option value="AVAILABLE">Available</option>
            <option value="LOW_STOCK">Low Stock</option>
            <option value="OUT_OF_STOCK">Out of Stock</option>
          </select>
        </div>

        {(searchQuery || requiredQuantityInput !== '1' || programFilter !== 'ALL' || rackFilter !== 'ALL' || binFilter !== 'ALL' || availabilityFilter !== 'ALL') && (
          <div className="flex items-center justify-between pt-2 border-t border-gray-100 text-xs text-gray-500">
            <span>Filtered availability results</span>
            <button onClick={clearFilters} className="text-[#F58220] hover:underline font-semibold">
              Reset filters
            </button>
          </div>
        )}
      </div>

      {/* Availability Table */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
        <div className={TABLE_SCROLL_CONTAINER}>
          <table className="w-full text-left text-xs whitespace-nowrap">
            <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
              <tr>
                <th className={`${TH_FROZEN_PART} py-3 px-3`}>Part Number</th>
                <th className={`${TH_FROZEN_ACTIONS} py-3 px-2 sm:px-3 text-center`}>Actions</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3 text-right`}>Available Qty</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3 text-right`}>Required Qty</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3 text-center`}>Check Status</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3 text-center`}>Availability</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Program</th>
                {isWip && <th className={`${TH_STICKY_TOP} py-3 px-3 text-center`}>Request Qty</th>}
                {isWip && <th className={`${TH_STICKY_TOP} py-3 px-3 text-right text-emerald-700`}>My Stock</th>}
                {!isWip && (
                  <>
                    <th className={`${TH_STICKY_TOP} py-3 px-3 text-right text-blue-700`}>PROTO Stock</th>
                    <th className={`${TH_STICKY_TOP} py-3 px-3 text-right text-purple-700`}>VIPRA Stock</th>
                    <th className={`${TH_STICKY_TOP} py-3 px-3 text-right text-teal-700`}>WARRANTY Stock</th>
                  </>
                )}
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Tracking ID</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>MPN</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Tracking Mode</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Rack</th>
                <th className={`${TH_STICKY_TOP} py-3 px-3`}>Bin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                Array.from({ length: 6 }).map((_, idx) => <SkeletonRow key={idx} cols={isWip ? 14 : 15} />)
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={isWip ? 14 : 15}>
                    <EmptyState
                      title="No Matching Components Found"
                      description="Try clearing search filters or check with FLA for stock registration."
                    />
                  </td>
                </tr>
              ) : (
                items.map((item) => {
                  const outOfStock = item.availableQuantity <= 0;
                  const cartEntry = cart.find((c) => c.component._id === item._id);
                  const inputVal =
                    rowQtyInputs[item._id] !== undefined
                      ? rowQtyInputs[item._id]
                      : cartEntry
                        ? cartEntry.requestedQuantity
                        : '';

                  const handleDownloadSampleTemplate = async () => {
    try {
      const blob = await requestService.downloadSampleRequestTemplate();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'VISTEON_Bulk_Request_Template.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      notifySuccess('Downloaded VISTEON Bulk Request Template (.xlsx).');
    } catch {
      notifyError('Failed to download sample request template.');
    }
  };

  return (
                    <tr
                      key={item._id}
                      className={`group transition-colors ${cartEntry ? 'bg-orange-50/40 hover:bg-orange-50/70' : 'hover:bg-gray-50/70'}`}
                    >
                      <td
                        className={`${TD_FROZEN_PART} py-3 px-3 font-bold text-[#20252B] ${
                          cartEntry
                            ? 'bg-[#FFF7EF] group-hover:bg-[#FFF0E0]'
                            : 'bg-white group-hover:bg-gray-50'
                        }`}
                      >
                        <span className="block truncate" title={item.partNumber}>{item.partNumber}</span>
                      </td>
                      <td
                        className={`${TD_FROZEN_ACTIONS} py-3 px-2 sm:px-3 text-center ${
                          cartEntry
                            ? 'bg-[#FFF7EF] group-hover:bg-[#FFF0E0]'
                            : 'bg-white group-hover:bg-gray-50'
                        }`}
                      >
                        {isWip ? (
                          outOfStock ? (
                            <button
                              type="button"
                              disabled
                              className="inline-flex items-center gap-1 px-2 sm:px-3 py-1.5 rounded-lg text-[11px] font-bold bg-gray-100 text-gray-400 border border-gray-200 cursor-not-allowed"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Out of Stock</span>
                              <span className="sm:hidden">Empty</span>
                            </button>
                          ) : (
                            <div className="inline-flex items-center gap-1 sm:gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleAddToCart(item)}
                                className={`inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-lg text-[11px] font-bold shadow-2xs transition-colors ${
                                  cartEntry
                                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                    : 'bg-[#F58220] hover:bg-[#DF7215] text-white'
                                }`}
                                title="Add or update quantity in Bulk Request Cart"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span className="hidden sm:inline">
                                  {cartEntry ? `Update (${cartEntry.requestedQuantity})` : 'Add to Request'}
                                </span>
                                <span className="sm:hidden">
                                  {cartEntry ? `(${cartEntry.requestedQuantity})` : 'Add'}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedComponent(item);
                                  setRequestModalOpen(true);
                                }}
                                className="p-1.5 rounded-lg text-gray-600 bg-gray-100 hover:bg-gray-200 border border-gray-200 transition-colors"
                                title="Quick Single Request"
                              >
                                <Send className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )
                        ) : (
                          <button
                            type="button"
                            onClick={() => navigate('/requests')}
                            className="inline-flex items-center gap-1.5 px-2 sm:px-3 py-1.5 rounded-lg text-[11px] font-bold text-[#20252B] bg-gray-100 hover:bg-gray-200 transition-colors"
                          >
                            <ClipboardList className="w-3.5 h-3.5 text-[#F58220]" />
                            <span className="hidden sm:inline">Request Window</span>
                            <span className="sm:hidden">Requests</span>
                          </button>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono font-black text-sm text-[#20252B]">
                        {item.availableQuantity}
                      </td>
                      <td className="py-3 px-3 text-right font-mono font-bold text-sm text-[#F58220]">
                        {effectiveRequiredQty}
                      </td>
                      <td className="py-3 px-3 text-center">
                        {(item.availableQuantity ?? 0) >= effectiveRequiredQty ? (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                            Sufficient Stock
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-800 border border-rose-200">
                            Insufficient Stock (-{effectiveRequiredQty - (item.availableQuantity ?? 0)})
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-center">
                        <AvailabilityBadge
                          quantity={item.availableQuantity}
                          threshold={item.minStockThreshold}
                        />
                      </td>
                      <td className="py-3 px-3"><ProgramBadge program={item.program} /></td>
                      {isWip && (
                        <td className="py-3 px-3 text-center">
                          <input
                            type="number"
                            min={1}
                            max={item.availableQuantity}
                            step={1}
                            disabled={outOfStock}
                            placeholder={outOfStock ? '0' : 'Qty'}
                            aria-label={`Quantity for ${item.partNumber}`}
                            value={inputVal}
                            onChange={(e) => handleRowQtyChange(item._id, e.target.value)}
                            className="w-20 px-2 py-1 text-center font-mono font-bold text-xs border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] disabled:bg-gray-100 disabled:text-gray-400"
                          />
                        </td>
                      )}
                      {isWip && (
                        <td className="py-3 px-3 text-right font-mono font-bold text-emerald-700">
                          {item.myTeamStock || 0}
                        </td>
                      )}
                      {!isWip && (
                        <>
                          <td className="py-3 px-3 text-right font-mono font-bold text-blue-800">{item.wipProtoStock || 0}</td>
                          <td className="py-3 px-3 text-right font-mono font-bold text-purple-800">{item.wipVipraStock || 0}</td>
                          <td className="py-3 px-3 text-right font-mono font-bold text-teal-800">{item.wipWarrantyStock || 0}</td>
                        </>
                      )}
                      <td className="py-3 px-3 font-mono font-semibold text-gray-700">{item.trackingId}</td>
                      <td className="py-3 px-3 font-mono text-gray-600">{item.mpn}</td>
                      <td className="py-3 px-3">
                        <span className="px-2 py-0.5 rounded bg-gray-100 text-gray-700 font-mono text-[10px] font-bold">
                          {item.trackingMode || 'QUANTITY'}
                        </span>
                      </td>
                      <td className="py-3 px-3 font-mono text-gray-700">{item.rack}</td>
                      <td className="py-3 px-3 font-mono text-gray-700">{item.bin}</td>
                    </tr>
                  );
                })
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

      {/* WIP Quick Single Request Modal */}
      {isWip && (
        <>
          <SubmitRequestModal
            isOpen={requestModalOpen}
            onClose={() => {
              setRequestModalOpen(false);
              setSelectedComponent(null);
            }}
            component={selectedComponent}
            onSuccess={() => fetchAvailability()}
          />
          <BulkRequestUploadModal
            isOpen={uploadModalOpen}
            onClose={() => setUploadModalOpen(false)}
            onSuccess={() => fetchAvailability()}
          />
        </>
      )}
    </div>
  );
}
