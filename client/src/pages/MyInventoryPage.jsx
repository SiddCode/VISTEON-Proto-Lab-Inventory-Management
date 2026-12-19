import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { teamInventoryService } from '../services/teamInventoryService';
import { inventoryService } from '../services/inventoryService';
import { useAuth } from '../context/AuthContext';
import { useNotification } from '../context/NotificationContext';
import {
  ProgramBadge,
  TeamBadge,
  TransactionTypeBadge,
} from '../components/common/Badge';
import Pagination from '../components/common/Pagination';
import EmptyState from '../components/common/EmptyState';
import Modal from '../components/common/Modal';
import { SkeletonRow } from '../components/common/LoadingSpinner';
import BarcodeModal from '../components/inward/BarcodeModal';
import AssignTeamLocationModal from '../components/inventory/AssignTeamLocationModal';
import TeamStorageConfigPanel from '../components/inventory/TeamStorageConfigPanel';
import RecentlyIssuedSection from '../components/inventory/RecentlyIssuedSection';
import { formatDateTimeIST, formatDateIST } from '../utils/dateTime';
import {
  TABLE_SCROLL_CONTAINER,
  TH_FROZEN_PART,
  TH_FROZEN_PART_ONLY,
  TH_FROZEN_ACTIONS,
  TH_STICKY_TOP,
  TD_FROZEN_PART,
  TD_FROZEN_PART_ONLY,
  TD_FROZEN_ACTIONS,
} from '../utils/tableSticky';
import {
  Boxes,
  Search,
  RefreshCw,
  RotateCcw,
  Barcode,
  History,
  PackageCheck,
  AlertCircle,
  MapPin,
} from 'lucide-react';

const PREDEFINED_PROGRAMS = [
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

export default function MyInventoryPage() {
  const { user } = useAuth();
  const { notifySuccess, notifyError } = useNotification();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState('INVENTORY'); // INVENTORY | LOCATIONS | HISTORY
  const [items, setItems] = useState([]);
  const [incomingItems, setIncomingItems] = useState([]);
  const [incomingPage, setIncomingPage] = useState(1);
  const [incomingLimit, setIncomingLimit] = useState(10);
  const [incomingPagination, setIncomingPagination] = useState({ totalPages: 1, totalItems: 0, limit: 10 });
  const [programsList, setProgramsList] = useState(PREDEFINED_PROGRAMS);
  const [summary, setSummary] = useState({ totalUnits: 0, activeSkus: 0, pendingLocations: 0 });
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [programFilter, setProgramFilter] = useState('ALL');
  const [rackFilter, setRackFilter] = useState('ALL');
  const [pinFilter, setPinFilter] = useState('ALL');
  const [locationStatusFilter, setLocationStatusFilter] = useState('ALL');
  const [availableRacks, setAvailableRacks] = useState([]);
  const [availablePins, setAvailablePins] = useState([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [pagination, setPagination] = useState({ totalPages: 1, totalItems: 0, limit: 10 });

  // History state
  const [transactions, setTransactions] = useState([]);
  const [txnLoading, setTxnLoading] = useState(false);
  const [txnTypeFilter, setTxnTypeFilter] = useState('ALL');
  const [txnPage, setTxnPage] = useState(1);
  const [txnLimit, setTxnLimit] = useState(10);
  const [txnPagination, setTxnPagination] = useState({ totalPages: 1, totalItems: 0, limit: 10 });

  // Barcode modal
  const [barcodeModalOpen, setBarcodeModalOpen] = useState(false);
  const [barcodePart, setBarcodePart] = useState(null);

  // Return-to-FLA modal
  const [returnModalOpen, setReturnModalOpen] = useState(false);
  const [selectedBalance, setSelectedBalance] = useState(null);
  const [returnQuantity, setReturnQuantity] = useState('1');
  const [returnRemarks, setReturnRemarks] = useState('');
  const [returning, setReturning] = useState(false);

  // Assign / Relocate Location modal
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [locationBalance, setLocationBalance] = useState(null);
  const [issueRefreshKey, setIssueRefreshKey] = useState(0);

  const fetchIncomingItems = async () => {
    try {
      const res = await teamInventoryService.getIncomingAssignedItems({
        page: incomingPage,
        limit: incomingLimit,
      });
      if (res?.success) {
        setIncomingItems(res.items || []);
        setIncomingPagination(
          res.pagination || {
            totalPages: 1,
            totalItems: (res.items || []).length,
            currentPage: incomingPage,
            limit: incomingLimit,
          }
        );
      }
    } catch {
      // ignore transient error
    }
  };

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

  useEffect(() => {
    fetchIncomingItems();
  }, [incomingPage, incomingLimit]);

  const fetchMyInventory = async () => {
    setLoading(true);
    try {
      const params = { page: currentPage, limit: pageLimit };
      if (searchQuery.trim()) params.q = searchQuery.trim();
      if (programFilter !== 'ALL') params.program = programFilter;
      if (rackFilter !== 'ALL') params.rack = rackFilter;
      if (pinFilter !== 'ALL') params.pin = pinFilter;
      if (locationStatusFilter !== 'ALL') params.locationStatus = locationStatusFilter;

      const res = await teamInventoryService.getTeamInventory(params);
      if (res.success) {
        setItems(res.items || []);
        setSummary(res.summary || { totalUnits: 0, activeSkus: 0, pendingLocations: 0 });
        setAvailableRacks(res.filters?.availableRacks || []);
        setAvailablePins(res.filters?.availablePins || []);
        setPagination(res.pagination || { totalPages: 1, totalItems: 0, limit: pageLimit });
      }
    } catch (err) {
      console.error('Failed to load team inventory:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchMyHistory = async () => {
    setTxnLoading(true);
    try {
      const params = { page: txnPage, limit: txnLimit, type: txnTypeFilter };
      if (searchQuery.trim()) params.q = searchQuery.trim();
      const res = await teamInventoryService.getTeamTransfers(params);
      if (res.success) {
        setTransactions(res.transactions || []);
        setTxnPagination(res.pagination || { totalPages: 1, totalItems: 0, limit: txnLimit });
      }
    } catch (err) {
      console.error('Failed to load team transfer history:', err);
    } finally {
      setTxnLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'INVENTORY') {
      fetchMyInventory();
    } else if (activeTab === 'HISTORY') {
      fetchMyHistory();
    }
  }, [activeTab, currentPage, pageLimit, programFilter, rackFilter, pinFilter, locationStatusFilter, txnPage, txnLimit, txnTypeFilter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (activeTab === 'INVENTORY') {
        setCurrentPage(1);
        fetchMyInventory();
      } else if (activeTab === 'HISTORY') {
        setTxnPage(1);
        fetchMyHistory();
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const openReturnModal = (bal) => {
    setSelectedBalance(bal);
    setReturnQuantity('1');
    setReturnRemarks('');
    setReturnModalOpen(true);
  };

  const handleConfirmReturn = async (e) => {
    e.preventDefault();
    if (!selectedBalance || returning) return;
    const qty = Number(returnQuantity);
    if (!qty || qty <= 0 || !Number.isInteger(qty) || qty > selectedBalance.availableQuantity) {
      notifyError(`Return quantity must be between 1 and ${selectedBalance.availableQuantity}.`);
      return;
    }

    setReturning(true);
    try {
      const res = await teamInventoryService.returnToFla({
        inventoryRecordId: selectedBalance.inventoryRecord?._id,
        returnQuantity: qty,
        remarks: returnRemarks.trim(),
      });
      if (res.success) {
        notifySuccess(res.message);
        setReturnModalOpen(false);
        fetchMyInventory();
        fetchMyHistory();
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to return components to FLA.');
    } finally {
      setReturning(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-gray-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <Boxes className="w-6 h-6 text-[#F58220]" />
            <h2 className="text-xl sm:text-2xl font-black text-[#20252B] tracking-tight">
              My Team Inventory
            </h2>
            <TeamBadge team={user?.team || user?.role} />
          </div>
          <p className="text-xs text-gray-500 mt-1">
            Dedicated stock owned by {user?.team}. Preserves original component barcode and tracking identity.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {summary.pendingLocations > 0 && (
            <button
              type="button"
              onClick={() => {
                setActiveTab('INVENTORY');
                setLocationStatusFilter('LOCATION_PENDING');
                setCurrentPage(1);
              }}
              className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-800 text-xs font-bold hover:bg-amber-100"
            >
              {summary.pendingLocations} Location Pending
            </button>
          )}

          <div className="px-3.5 py-2 rounded-xl bg-gray-50 border border-gray-200 text-xs">
            <span className="text-gray-500 font-semibold mr-2">Team Total Stock:</span>
            <span className="font-black text-[#20252B]">{summary.totalUnits} units</span>
            <span className="text-gray-400 mx-1.5">|</span>
            <span className="font-bold text-[#F58220]">{summary.activeSkus} SKUs</span>
          </div>

          <button
            onClick={() => navigate('/availability')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-xl shadow-xs"
          >
            <PackageCheck className="w-4 h-4" />
            Request More from FLA
          </button>
        </div>
      </div>

      {/* Recently Issued Components Section (Always separate at top of Team Inventory) */}
      <RecentlyIssuedSection
        refreshTrigger={issueRefreshKey}
        isProto={user?.role === 'WIP_PROTO' || user?.team === 'WIP PROTO'}
      />

      {/* Incoming Assigned Items from FLA (Distinguishable from Physically Received Stock — never double-counted) */}
      {incomingItems.length > 0 && (
        <div className="bg-white rounded-2xl border border-orange-200 shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 bg-[#FFF3E8]/70 border-b border-orange-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-black text-[#20252B] flex items-center gap-2">
                Incoming Items Assigned by FLA (Awaiting Physical Issue)
                <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-[#F58220] text-white">
                  {incomingPagination.totalItems || incomingItems.length}
                </span>
              </h3>
              <p className="text-[11px] text-amber-900 mt-0.5">
                Registered in FLA Central Inventory for {user?.team}. Submit a Request &amp; await FLA physical Issue confirmation to move stock into your team inventory.
              </p>
            </div>
          </div>
          <div className={TABLE_SCROLL_CONTAINER}>
            <table className="w-full text-left text-xs whitespace-nowrap">
              <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase text-[10px]">
                <tr>
                  <th className={`${TH_FROZEN_PART} py-2.5 px-3`}>Part Number</th>
                  <th className={`${TH_FROZEN_ACTIONS} py-2.5 px-3 text-center`}>Action</th>
                  <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-right`}>FLA Available Qty</th>
                  <th className={`${TH_STICKY_TOP} py-2.5 px-3 text-center`}>Transfer Status</th>
                  <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Program</th>
                  <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Tracking ID</th>
                  <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>MPN</th>
                  <th className={`${TH_STICKY_TOP} py-2.5 px-3`}>Barcode</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {incomingItems.map((inc) => (
                  <tr key={inc._id} className="group hover:bg-orange-50/30">
                    <td className={`${TD_FROZEN_PART} bg-white group-hover:bg-[#FFF8F1] py-2.5 px-3 font-bold text-[#20252B]`}>
                      <span className="block truncate" title={inc.partNumber}>{inc.partNumber}</span>
                    </td>
                    <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-[#FFF8F1] py-2.5 px-3 text-center`}>
                      <button
                        type="button"
                        onClick={() => navigate(`/availability?q=${encodeURIComponent(inc.partNumber)}`)}
                        className="px-2.5 py-1 rounded-lg bg-[#F58220] hover:bg-[#DF7215] text-white font-bold text-[11px] transition-colors"
                      >
                        Request Issue
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-right font-black text-[#20252B]">
                      {inc.availableQuantity} units
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                        Pending Physical Issue
                      </span>
                    </td>
                    <td className="py-2.5 px-3">
                      <ProgramBadge program={inc.program} />
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold text-gray-800">{inc.trackingId}</td>
                    <td className="py-2.5 px-3 font-mono text-gray-600">{inc.mpn}</td>
                    <td className="py-2.5 px-3 font-mono text-gray-700">{inc.barcode}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            currentPage={incomingPagination.currentPage || incomingPage}
            totalPages={incomingPagination.totalPages || 1}
            totalItems={incomingPagination.totalItems || incomingItems.length}
            limit={incomingPagination.limit || incomingLimit}
            onPageChange={(p) => setIncomingPage(p)}
            onLimitChange={(newLimit) => {
              setIncomingLimit(newLimit);
              setIncomingPage(1);
            }}
          />
        </div>
      )}

      {/* Tabs + Search */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-3">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setActiveTab('INVENTORY')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors ${
                activeTab === 'INVENTORY'
                  ? 'bg-[#20252B] text-white'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              <Boxes className="w-3.5 h-3.5" />
              Team Stock Balances
            </button>
            {user?.role === 'ADMIN' && (
              <button
                onClick={() => setActiveTab('LOCATIONS')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors ${
                  activeTab === 'LOCATIONS'
                    ? 'bg-[#20252B] text-white'
                    : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                }`}
              >
                <MapPin className="w-3.5 h-3.5 text-[#F58220]" />
                Rack Customization
              </button>
            )}
            <button
              onClick={() => setActiveTab('HISTORY')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors ${
                activeTab === 'HISTORY'
                  ? 'bg-[#20252B] text-white'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              My Transactions (Inward &amp; Outward)
            </button>
          </div>

          <button
            onClick={() => (activeTab === 'INVENTORY' ? fetchMyInventory() : fetchMyHistory())}
            className="p-2 text-gray-500 hover:text-gray-700 bg-gray-50 hover:bg-gray-100 rounded-lg border border-gray-200"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${(loading || txnLoading) ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {activeTab !== 'LOCATIONS' && (
          <div className={`grid grid-cols-1 gap-3 ${activeTab === 'INVENTORY' ? 'sm:grid-cols-2 lg:grid-cols-6' : 'sm:grid-cols-3'}`}>
            <div className="sm:col-span-2 relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Part Number, MPN, Tracking ID, or Barcode..."
                className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
              />
            </div>

            {activeTab === 'INVENTORY' ? (
              <>
                <select
                  value={programFilter}
                  onChange={(e) => {
                    setProgramFilter(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="w-full px-3 py-2 text-xs bg-gray-50 border border-gray-200 rounded-lg"
                >
                  <option value="ALL">All Programs</option>
                  <option value="Not Assigned">Not Assigned</option>
                  {programsList.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>

                <select
                  value={rackFilter}
                  onChange={(e) => {
                    setRackFilter(e.target.value);
                    setPinFilter('ALL');
                    setCurrentPage(1);
                  }}
                  className="w-full px-3 py-2 text-xs bg-gray-50 border border-gray-200 rounded-lg"
                >
                  <option value="ALL">All Racks</option>
                  {availableRacks.map((r) => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>

                <select
                  value={pinFilter}
                  onChange={(e) => {
                    setPinFilter(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="w-full px-3 py-2 text-xs bg-gray-50 border border-gray-200 rounded-lg"
                >
                  <option value="ALL">{(user?.role === 'WIP_PROTO' || user?.team === 'WIP PROTO') ? 'All Bins' : 'All Pins'}</option>
                  {availablePins.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>

                <select
                  value={locationStatusFilter}
                  onChange={(e) => {
                    setLocationStatusFilter(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="w-full px-3 py-2 text-xs bg-gray-50 border border-gray-200 rounded-lg"
                >
                  <option value="ALL">All Locations</option>
                  <option value="LOCATION_PENDING">Location Pending</option>
                  <option value="ASSIGNED">Assigned</option>
                </select>
              </>
            ) : (
              <select
                value={txnTypeFilter}
                onChange={(e) => {
                  setTxnTypeFilter(e.target.value);
                  setTxnPage(1);
                }}
                className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg"
              >
                <option value="ALL">All Transactions (Inward &amp; Outward)</option>
                <option value="INWARD">Inward</option>
                <option value="OUTWARD">Outward</option>
              </select>
            )}
          </div>
        )}
      </div>

      {/* Content */}
      {activeTab === 'LOCATIONS' && user?.role === 'ADMIN' ? (
        <TeamStorageConfigPanel />
      ) : activeTab === 'INVENTORY' ? (
        <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
          <div className={TABLE_SCROLL_CONTAINER}>
            <table className="w-full text-left text-xs whitespace-nowrap">
              <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
                <tr>
                  <th className={`${TH_FROZEN_PART} py-3 px-3`}>Part Number</th>
                  <th className={`${TH_FROZEN_ACTIONS} py-3 px-2 sm:px-3 text-center`}>Actions</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3 text-right`}>Available Qty</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3 text-center`}>Location Status</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>Program</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>Rack</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>{(user?.role === 'WIP_PROTO' || user?.team === 'WIP PROTO') ? 'Bin' : 'Pin'}</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>Received Date</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>Tracking ID</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>MPN</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>Barcode</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading ? (
                  Array.from({ length: 5 }).map((_, i) => <SkeletonRow key={i} cols={11} />)
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={11}>
                      <EmptyState
                        title="No Team Inventory Yet"
                        description="Components issued to your team by FLA will appear in your dedicated team inventory."
                      />
                    </td>
                  </tr>
                ) : (
                  items.map((bal) => {
                    const master = bal.inventoryRecord || {};
                    const isPending =
                      bal.locationStatus === 'LOCATION_PENDING' ||
                      !bal.rack ||
                      bal.rack === 'Location Pending';
                    return (
                      <tr key={bal._id} className="group hover:bg-gray-50/70">
                        <td className={`${TD_FROZEN_PART} bg-white group-hover:bg-gray-50 py-3 px-3 font-bold text-[#20252B]`}>
                          <div className="truncate" title={master.partNumber}>{master.partNumber}</div>
                          {(bal.lastRequestId || bal.lastTransferId) && (
                            <div className="mt-0.5 flex flex-wrap gap-1">
                              {bal.lastRequestId && (
                                <span className="max-w-full truncate text-[10px] font-mono bg-orange-50 text-[#F58220] border border-orange-200 px-1.5 py-0.5 rounded">
                                  {bal.lastRequestId}
                                </span>
                              )}
                              {bal.lastTransferId && (
                                <span className="max-w-full truncate text-[10px] font-mono bg-gray-100 text-gray-600 border border-gray-200 px-1.5 py-0.5 rounded">
                                  {bal.lastTransferId}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-gray-50 py-3 px-2 sm:px-3 text-center`}>
                          <div className="inline-flex items-center gap-1 sm:gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setLocationBalance(bal);
                                setAssignModalOpen(true);
                              }}
                              className={`inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 sm:py-1 rounded-lg text-[11px] font-bold shadow-2xs ${
                                isPending
                                  ? 'bg-[#F58220] hover:bg-[#DF7215] text-white'
                                  : 'bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200'
                              }`}
                              title={isPending ? ((user?.role === 'WIP_PROTO' || user?.team === 'WIP PROTO') ? 'Assign Rack & Bin' : 'Assign Rack & Pin') : 'Relocate / View Location History'}
                              aria-label={isPending ? ((user?.role === 'WIP_PROTO' || user?.team === 'WIP PROTO') ? 'Assign Rack & Bin' : 'Assign Rack & Pin') : 'Relocate / View Location History'}
                            >
                              <MapPin className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                              <span className="hidden sm:inline">
                                {isPending ? 'Assign Location' : 'Relocate'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setBarcodePart(master);
                                setBarcodeModalOpen(true);
                              }}
                              className="p-1.5 text-gray-500 hover:text-[#F58220] hover:bg-orange-50 rounded-lg"
                              title="View Barcode"
                              aria-label="View Barcode"
                            >
                              <Barcode className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openReturnModal(bal)}
                              className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 sm:py-1 rounded-lg text-[11px] font-bold bg-purple-50 text-purple-700 hover:bg-purple-100 border border-purple-200"
                              title="Return Unused Stock to FLA"
                              aria-label="Return Unused Stock to FLA"
                            >
                              <RotateCcw className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                              <span className="hidden sm:inline">Return to FLA</span>
                            </button>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-black text-sm text-emerald-700">
                          {bal.availableQuantity}
                        </td>
                        <td className="py-3 px-3 text-center">
                          {isPending ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-300">
                              Location Pending
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              Assigned
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3"><ProgramBadge program={master.program} /></td>
                        <td className="py-3 px-3 font-mono font-semibold text-gray-700">
                          {isPending ? <span className="text-amber-700">Location Pending</span> : bal.rack}
                        </td>
                        <td className="py-3 px-3 font-mono font-semibold text-gray-700">
                          {isPending ? <span className="text-amber-700">Location Pending</span> : (bal.pin || bal.bin)}
                        </td>
                        <td className="py-3 px-3 text-gray-600">
                          {formatDateIST(bal.receivedDate || bal.createdAt)}
                        </td>
                        <td className="py-3 px-3 font-mono font-bold text-[#F58220]">{master.trackingId}</td>
                        <td className="py-3 px-3 font-mono text-gray-600">{master.mpn}</td>
                        <td className="py-3 px-3 font-mono text-gray-700">{master.barcode}</td>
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
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
          <div className={TABLE_SCROLL_CONTAINER}>
            <table className="w-full text-left text-xs whitespace-nowrap">
              <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
                <tr>
                  <th className={`${TH_FROZEN_PART_ONLY} py-3 px-4`}>Part Number</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4 text-right`}>Qty</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Type</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Date</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Transfer ID</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Request Ref</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Supplier</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Tracking ID</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Processed By</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {txnLoading ? (
                  Array.from({ length: 5 }).map((_, i) => <SkeletonRow key={i} cols={10} />)
                ) : transactions.length === 0 ? (
                  <tr>
                    <td colSpan={10}>
                      <EmptyState
                        title="No Team Transactions Yet"
                        description="Receipts from FLA and returns back to FLA will be logged here."
                      />
                    </td>
                  </tr>
                ) : (
                  transactions.map((t) => (
                    <tr key={t._id} className="group hover:bg-gray-50/70">
                      <td className={`${TD_FROZEN_PART_ONLY} bg-white group-hover:bg-gray-50 py-3 px-4 font-bold text-[#20252B]`}>
                        <span className="block truncate" title={t.partNumber}>{t.partNumber}</span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-black">
                        {(t.displayType || t.type) === 'INWARD' || t.type === 'TRANSFER_IN' ? (
                          <span className="text-emerald-700">+{t.quantity}</span>
                        ) : (
                          <span className="text-orange-700">-{t.quantity}</span>
                        )}
                      </td>
                      <td className="py-3 px-4"><TransactionTypeBadge type={t.displayType || t.type} /></td>
                      <td className="py-3 px-4 text-gray-600">{formatDateTimeIST(t.transactionDate)}</td>
                      <td className="py-3 px-4 font-mono font-bold text-[#F58220]">{t.transferId || t.transactionId}</td>
                      <td className="py-3 px-4 font-mono text-gray-700">{t.requestId || t.referenceNumber || '—'}</td>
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
                      <td className="py-3 px-4 font-mono text-gray-600">{t.trackingId}</td>
                      <td className="py-3 px-4 text-gray-700">{t.processedByName}</td>
                      <td className="py-3 px-4 text-gray-500 max-w-[220px] truncate" title={t.remarks}>{t.remarks}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <Pagination
            currentPage={txnPagination.currentPage || txnPage}
            totalPages={txnPagination.totalPages}
            totalItems={txnPagination.totalItems}
            limit={txnPagination.limit || txnLimit}
            onPageChange={(page) => setTxnPage(page)}
            onLimitChange={(newLimit) => {
              setTxnLimit(newLimit);
              setTxnPage(1);
            }}
          />
        </div>
      )}

      {/* Barcode Modal */}
      <BarcodeModal
        isOpen={barcodeModalOpen}
        onClose={() => {
          setBarcodeModalOpen(false);
          setBarcodePart(null);
        }}
        part={barcodePart}
      />

      {/* Return to FLA Modal */}
      <Modal
        isOpen={returnModalOpen}
        onClose={() => setReturnModalOpen(false)}
        title={`Return Unused Components to FLA`}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleConfirmReturn} className="space-y-4 text-xs">
          <div className="p-3 bg-gray-50 border border-gray-200 rounded-xl space-y-1">
            <div className="font-bold text-sm text-[#20252B]">{selectedBalance?.inventoryRecord?.partNumber}</div>
            <div className="text-gray-500 font-mono">
              Tracking: {selectedBalance?.inventoryRecord?.trackingId} • Barcode: {selectedBalance?.inventoryRecord?.barcode}
            </div>
            <div className="font-bold text-emerald-700">
              Your Team Stock: {selectedBalance?.availableQuantity} units
            </div>
          </div>

          <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-lg flex items-start gap-2 text-blue-900">
            <AlertCircle className="w-4 h-4 text-blue-600 flex-shrink-0 mt-0.5" />
            <span>
              Returning components atomically transfers stock from <strong>{user?.team}</strong> back into <strong>FLA Central Inventory</strong> with full audit traceability.
            </span>
          </div>

          <div>
            <label className="block font-bold text-gray-700 uppercase mb-1">
              Return Quantity <span className="text-red-500">*</span>
            </label>
            <input
              type="number"
              min="1"
              max={selectedBalance?.availableQuantity || 1}
              step="1"
              required
              value={returnQuantity}
              onChange={(e) => setReturnQuantity(e.target.value)}
              className="w-full px-3 py-2 text-sm font-bold border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220]"
            />
          </div>

          <div>
            <label className="block font-bold text-gray-700 uppercase mb-1">Return Reason / Remarks</label>
            <textarea
              rows={2}
              value={returnRemarks}
              onChange={(e) => setReturnRemarks(e.target.value)}
              placeholder="e.g. Unused proto trial surplus returned in sealed ESD tray"
              className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] resize-none"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
            <button
              type="button"
              onClick={() => setReturnModalOpen(false)}
              className="px-4 py-2 font-semibold text-gray-700 bg-gray-100 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={returning}
              className="inline-flex items-center gap-1.5 px-4 py-2 font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-lg"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {returning ? 'Returning...' : 'Confirm Return to FLA'}
            </button>
          </div>
        </form>
      </Modal>
      {/* Assign / Relocate Location Modal */}
      <AssignTeamLocationModal
        isOpen={assignModalOpen}
        onClose={() => {
          setAssignModalOpen(false);
          setLocationBalance(null);
        }}
        balance={locationBalance}
        onSuccess={() => {
          fetchMyInventory();
          setIssueRefreshKey((k) => k + 1);
        }}
      />
    </div>
  );
}
