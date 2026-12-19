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
import { SkeletonRow } from '../components/common/LoadingSpinner';
import BarcodeModal from '../components/inward/BarcodeModal';
import PartDetailsModal from '../components/inward/PartDetailsModal';
import EditPartModal from '../components/inward/EditPartModal';
import DeletePartModal from '../components/inward/DeletePartModal';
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
  Download,
  Eye,
  Edit,
  Trash2,
  Printer,
  Barcode,
  ArrowDownToLine,
  ArrowRightLeft,
  Layers,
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

const TEAM_TABS = [
  { key: 'CONSOLIDATED', label: 'All Inventories (Consolidated)' },
  { key: 'FLA', label: 'FLA Central' },
  { key: 'WIP_PROTO', label: 'WIP PROTO' },
  { key: 'WIP_VIPRA', label: 'WIP VIPRA' },
  { key: 'WIP_WARRANTY', label: 'WIP WARRANTY' },
  { key: 'FG_STORE', label: 'FG Store' },
  { key: 'LOCATIONS', label: 'Storage Locations (Rack & Pin / Bin)' },
  { key: 'TRANSFERS', label: 'Transfer History' },
];

export default function InventoryCatalogPage() {
  const { user } = useAuth();
  const { notifySuccess, notifyError } = useNotification();
  const navigate = useNavigate();

  const isAdmin = user?.role === 'ADMIN';
  const visibleTabs = isAdmin
    ? TEAM_TABS
    : TEAM_TABS.filter((t) => t.key !== 'LOCATIONS');

  const [viewMode, setViewMode] = useState('CONSOLIDATED');
  const [consolidatedItems, setConsolidatedItems] = useState([]);
  const [teamItems, setTeamItems] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [teamTotals, setTeamTotals] = useState(null);
  const [consolidatedTotalUnits, setConsolidatedTotalUnits] = useState(0);

  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [programFilter, setProgramFilter] = useState('ALL');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageLimit, setPageLimit] = useState(10);
  const [pagination, setPagination] = useState({ totalPages: 1, totalItems: 0, limit: 10 });

  const [detailsModalOpen, setDetailsModalOpen] = useState(false);
  const [detailsPartId, setDetailsPartId] = useState(null);
  const [barcodeModalOpen, setBarcodeModalOpen] = useState(false);
  const [barcodePart, setBarcodePart] = useState(null);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editPart, setEditPart] = useState(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deletePartTarget, setDeletePartTarget] = useState(null);
  const [assignModalOpen, setAssignModalOpen] = useState(false);

  const handleOpenEditById = async (item) => {
    try {
      const res = await inventoryService.getInventoryById(item._id);
      if (res?.success && res.item) {
        setEditPart(res.item);
        setEditModalOpen(true);
      }
    } catch (err) {
      notifyError(err.response?.data?.message || 'Failed to load part details for editing.');
    }
  };

  const handleOpenDeleteById = async (item) => {
    if (!isAdmin) return;
    try {
      const res = await inventoryService.getInventoryById(item._id);
      setDeletePartTarget(res?.item || item);
      setDeleteModalOpen(true);
    } catch {
      setDeletePartTarget(item);
      setDeleteModalOpen(true);
    }
  };
  const [locationBalance, setLocationBalance] = useState(null);
  const [issueRefreshKey, setIssueRefreshKey] = useState(0);

  const fetchData = async () => {
    if (viewMode === 'LOCATIONS') {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const params = { page: currentPage, limit: pageLimit };
      if (searchQuery.trim()) params.q = searchQuery.trim();
      if (programFilter !== 'ALL') params.program = programFilter;

      if (viewMode === 'CONSOLIDATED') {
        const res = await teamInventoryService.getConsolidatedInventory(params);
        if (res.success) {
          setConsolidatedItems(res.items || []);
          setTeamTotals(res.teamTotals || null);
          setConsolidatedTotalUnits(res.consolidatedTotalUnits || 0);
          setPagination(res.pagination || { totalPages: 1, totalItems: 0, limit: pageLimit });
        }
      } else if (viewMode === 'TRANSFERS') {
        const res = await teamInventoryService.getTeamTransfers(params);
        if (res.success) {
          setTransfers(res.transactions || []);
          setPagination(res.pagination || { totalPages: 1, totalItems: 0, limit: pageLimit });
        }
      } else {
        const res = await teamInventoryService.getTeamInventory({
          ...params,
          team: viewMode,
          includeZero: viewMode === 'FLA' ? 'true' : 'false',
        });
        if (res.success) {
          setTeamItems(res.items || []);
          if (res.teamTotals) setTeamTotals(res.teamTotals);
          if (res.consolidatedTotalUnits !== undefined) setConsolidatedTotalUnits(res.consolidatedTotalUnits);
          setPagination(res.pagination || { totalPages: 1, totalItems: 0, limit: pageLimit });
        }
      }
    } catch (err) {
      console.error('Failed to load team inventory data:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [viewMode, currentPage, pageLimit, programFilter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setCurrentPage(1);
      fetchData();
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const handleExport = async () => {
    try {
      await inventoryService.exportPrimaryExcel({
        q: searchQuery.trim() || undefined,
        program: programFilter !== 'ALL' ? programFilter : undefined,
      });
      notifySuccess('Exported FLA Central E-COMP MASTER Workbook (.xlsx)');
    } catch {
      notifyError('Failed to export inventory workbook.');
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
              Team Inventories &amp; Consolidated Stock
            </h2>
          </div>
          <p className="text-xs text-gray-500 mt-1">
            Monitor separate MongoDB balances across FLA Central, WIP PROTO, WIP VIPRA, WIP WARRANTY, and transfer logs
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={fetchData}
            className="p-2 text-gray-500 hover:text-gray-700 bg-gray-50 hover:bg-gray-100 rounded-xl border border-gray-200"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            onClick={() => navigate('/inward')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-xl shadow-xs"
          >
            <ArrowDownToLine className="w-4 h-4" />
            Inward (FLA)
          </button>
          <button
            onClick={handleExport}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-gray-700 bg-white hover:bg-gray-50 border border-gray-300 rounded-xl"
          >
            <Download className="w-4 h-4 text-[#F58220]" />
            Export Excel
          </button>
        </div>
      </div>

      {/* Consolidated Inventory Summary Strip */}
      {teamTotals && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          <div className="p-3.5 bg-[#20252B] text-white rounded-xl shadow-xs">
            <span className="text-[10px] uppercase font-bold text-gray-400 block">Total Company Stock</span>
            <span className="text-xl font-black text-white">{consolidatedTotalUnits}</span>
            <span className="block text-[10px] text-[#F58220] font-semibold mt-0.5">All Inventories Combined</span>
          </div>
          <div className="p-3.5 bg-white border border-gray-200 rounded-xl shadow-2xs">
            <span className="text-[10px] uppercase font-bold text-gray-500 block">FLA Central</span>
            <span className="text-xl font-black text-[#F58220]">{teamTotals.FLA?.totalUnits || 0}</span>
            <span className="block text-[10px] text-gray-400">{teamTotals.FLA?.skuCount || 0} SKUs in stock</span>
          </div>
          <div className="p-3.5 bg-white border border-gray-200 rounded-xl shadow-2xs">
            <span className="text-[10px] uppercase font-bold text-blue-700 block">WIP PROTO</span>
            <span className="text-xl font-black text-[#20252B]">{teamTotals.WIP_PROTO?.totalUnits || 0}</span>
            <span className="block text-[10px] text-gray-400">{teamTotals.WIP_PROTO?.skuCount || 0} SKUs held</span>
          </div>
          <div className="p-3.5 bg-white border border-gray-200 rounded-xl shadow-2xs">
            <span className="text-[10px] uppercase font-bold text-purple-700 block">WIP VIPRA</span>
            <span className="text-xl font-black text-[#20252B]">{teamTotals.WIP_VIPRA?.totalUnits || 0}</span>
            <span className="block text-[10px] text-gray-400">{teamTotals.WIP_VIPRA?.skuCount || 0} SKUs held</span>
          </div>
          <div className="p-3.5 bg-white border border-gray-200 rounded-xl shadow-2xs">
            <span className="text-[10px] uppercase font-bold text-teal-700 block">WIP WARRANTY</span>
            <span className="text-xl font-black text-[#20252B]">{teamTotals.WIP_WARRANTY?.totalUnits || 0}</span>
            <span className="block text-[10px] text-gray-400">{teamTotals.WIP_WARRANTY?.skuCount || 0} SKUs held</span>
          </div>
          <div className="p-3.5 bg-white border border-gray-200 rounded-xl shadow-2xs">
            <span className="text-[10px] uppercase font-bold text-emerald-700 block">FG Store</span>
            <span className="text-xl font-black text-[#20252B]">{teamTotals.FG_STORE?.totalUnits || 0}</span>
            <span className="block text-[10px] text-gray-400">{teamTotals.FG_STORE?.skuCount || 0} SKUs held</span>
          </div>
        </div>
      )}

      {/* Team Selector Tabs & Search */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-xs space-y-3">
        <div className="flex flex-wrap gap-2">
          {visibleTabs.map((t) => (
            <button
              key={t.key}
              onClick={() => {
                setViewMode(t.key);
                setCurrentPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${
                viewMode === t.key
                  ? 'bg-[#F58220] text-white border-[#F58220] shadow-2xs'
                  : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {viewMode !== 'LOCATIONS' && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-gray-100">
            <div className="sm:col-span-2 relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Part Number, MPN, Tracking ID, Barcode, Transfer ID..."
                className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F58220] focus:bg-white"
              />
            </div>

            {viewMode !== 'TRANSFERS' && (
              <select
                value={programFilter}
                onChange={(e) => {
                  setProgramFilter(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full px-3 py-2 text-xs sm:text-sm bg-gray-50 border border-gray-200 rounded-lg"
              >
                <option value="ALL">All Programs</option>
                <option value="Not Assigned">Not Assigned</option>
                {PREDEFINED_PROGRAMS.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>

      {/* Separate Recently Issued Components Section when inspecting any WIP Team */}
      {(viewMode === 'WIP_PROTO' || viewMode === 'WIP_VIPRA' || viewMode === 'WIP_WARRANTY') && (
        <RecentlyIssuedSection teamFilter={viewMode} refreshTrigger={issueRefreshKey} />
      )}

      {/* Table Views or Admin-Only Rack Customization */}
      {viewMode === 'LOCATIONS' && isAdmin ? (
        <TeamStorageConfigPanel />
      ) : (
      <div className="bg-white rounded-xl border border-gray-200 shadow-xs overflow-hidden">
        <div className={TABLE_SCROLL_CONTAINER}>
          {viewMode === 'CONSOLIDATED' && (
            <table className="w-full text-left text-xs whitespace-nowrap">
              <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
                <tr>
                  <th className={`${TH_FROZEN_PART} py-3 px-4`}>Part Number</th>
                  <th className={`${TH_FROZEN_ACTIONS} py-3 px-3 text-center`}>Actions</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4 text-right`}>Total Company</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4 text-right text-[#F58220]`}>FLA Central</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4 text-right text-blue-700`}>WIP PROTO</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4 text-right text-purple-700`}>WIP VIPRA</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4 text-right text-teal-700`}>WIP WARRANTY</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4 text-right text-emerald-700`}>FG Store</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Program</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Tracking ID</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>MPN</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Barcode</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading ? (
                  Array.from({ length: 6 }).map((_, i) => <SkeletonRow key={i} cols={12} />)
                ) : consolidatedItems.length === 0 ? (
                  <tr>
                    <td colSpan={12}>
                      <EmptyState title="No Inventory Found" description="Adjust search or program filters." />
                    </td>
                  </tr>
                ) : (
                  consolidatedItems.map((item) => (
                    <tr key={item._id} className="group hover:bg-gray-50/70">
                      <td className={`${TD_FROZEN_PART} bg-white group-hover:bg-gray-50 py-3 px-4 font-bold text-[#20252B]`}>
                        <span className="block truncate" title={item.partNumber}>{item.partNumber}</span>
                      </td>
                      <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-gray-50 py-3 px-3 text-center`}>
                        <div className="inline-flex items-center gap-1">
                          {/* 1. View Content */}
                          <button
                            type="button"
                            onClick={() => {
                              setDetailsPartId(item._id);
                              setDetailsModalOpen(true);
                            }}
                            className="p-1.5 text-gray-500 hover:text-gray-800 hover:bg-gray-100 rounded"
                            title="View Content"
                            aria-label="View Content"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>

                          {/* 2. Edit */}
                          <button
                            type="button"
                            onClick={() => handleOpenEditById(item)}
                            className="p-1.5 text-gray-500 hover:text-blue-700 hover:bg-blue-50 rounded"
                            title="Edit"
                            aria-label="Edit"
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </button>

                          {/* 3. Delete */}
                          <button
                            type="button"
                            disabled={!isAdmin}
                            onClick={() => handleOpenDeleteById(item)}
                            className={`p-1.5 rounded ${
                              isAdmin
                                ? 'text-gray-500 hover:text-rose-700 hover:bg-rose-50'
                                : 'text-gray-300 cursor-not-allowed'
                            }`}
                            title={isAdmin ? 'Delete' : 'Delete (ADMIN only)'}
                            aria-label="Delete"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>

                          {/* 4. Print */}
                          <button
                            type="button"
                            onClick={() => {
                              setBarcodePart(item);
                              setBarcodeModalOpen(true);
                            }}
                            className="p-1.5 text-[#F58220] hover:text-[#DF7215] hover:bg-orange-50 rounded"
                            title="Print"
                            aria-label="Print"
                          >
                            <Printer className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-black text-[#20252B] bg-gray-50/60">
                        {item.totalConsolidated}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-black text-[#F58220]">{item.flaCentral}</td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-blue-800">{item.wipProto}</td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-purple-800">{item.wipVipra}</td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-teal-800">{item.wipWarranty}</td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-emerald-800">{item.fgStore || 0}</td>
                      <td className="py-3 px-4"><ProgramBadge program={item.program} /></td>
                      <td className="py-3 px-4 font-mono font-bold text-[#F58220]">{item.trackingId}</td>
                      <td className="py-3 px-4 font-mono text-gray-600">{item.mpn}</td>
                      <td className="py-3 px-4 font-mono text-gray-700">{item.barcode}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {viewMode !== 'CONSOLIDATED' && viewMode !== 'TRANSFERS' && viewMode !== 'LOCATIONS' && (
            <table className="w-full text-left text-xs whitespace-nowrap">
              <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
                <tr>
                  <th className={`${TH_FROZEN_PART} py-3 px-3`}>Part Number</th>
                  <th className={`${TH_FROZEN_ACTIONS} py-3 px-2 sm:px-3 text-center`}>Actions</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3 text-right`}>Available Qty</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3 text-center`}>Location Status</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>Program</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>Owning Team</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3 text-right`}>Received Qty</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>Rack</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>{viewMode === 'WIP_PROTO' ? 'Bin' : 'Pin'}</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>Tracking ID</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>MPN</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>Barcode</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-3`}>Received / Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading ? (
                  Array.from({ length: 5 }).map((_, i) => <SkeletonRow key={i} cols={13} />)
                ) : teamItems.length === 0 ? (
                  <tr>
                    <td colSpan={13}>
                      <EmptyState
                        title={`No Stock Held in ${viewMode.replace('_', ' ')}`}
                        description="Components transferred from FLA Central Inventory to this team will appear here."
                      />
                    </td>
                  </tr>
                ) : (
                  teamItems.map((bal) => {
                    const m = bal.inventoryRecord || {};
                    const recQty = bal.receivedQuantity ?? bal.availableQuantity;
                    const isPending =
                      bal.locationStatus === 'LOCATION_PENDING' ||
                      !bal.rack ||
                      bal.rack === 'Location Pending';
                    const canAssignHere =
                      user?.role === 'ADMIN' ||
                      (user?.role === 'FLA' && bal.owningTeam === 'FLA');
                    return (
                      <tr key={bal._id} className="group hover:bg-gray-50/70">
                        <td className={`${TD_FROZEN_PART} bg-white group-hover:bg-gray-50 py-3 px-3 font-bold text-[#20252B]`}>
                          <span className="block truncate" title={m.partNumber}>{m.partNumber}</span>
                        </td>
                        <td className={`${TD_FROZEN_ACTIONS} bg-white group-hover:bg-gray-50 py-3 px-2 sm:px-3 text-center`}>
                          <div className="inline-flex items-center gap-1">
                            {canAssignHere && (
                              <button
                                onClick={() => {
                                  setLocationBalance(bal);
                                  setAssignModalOpen(true);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-bold bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200"
                                title={`Assign / Relocate Rack & ${bal.owningTeam === 'WIP_PROTO' ? 'Bin' : 'Pin'}`}
                              >
                                <MapPin className="w-3 h-3" />
                                {isPending ? 'Assign' : 'Relocate'}
                              </button>
                            )}
                            <button
                              onClick={() => {
                                setBarcodePart(m);
                                setBarcodeModalOpen(true);
                              }}
                              className="p-1.5 text-gray-500 hover:text-[#F58220] hover:bg-orange-50 rounded"
                              title="View Barcode"
                            >
                              <Barcode className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-black text-sm text-emerald-700">{bal.availableQuantity}</td>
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
                        <td className="py-3 px-3"><ProgramBadge program={m.program} /></td>
                        <td className="py-3 px-3"><TeamBadge team={bal.owningTeam.replace('_', ' ')} /></td>
                        <td className="py-3 px-3 text-right font-mono font-bold text-sm text-[#20252B]">{recQty}</td>
                        <td className="py-3 px-3 font-mono font-semibold text-gray-700">
                          {isPending ? <span className="text-amber-700">Location Pending</span> : bal.rack}
                        </td>
                        <td className="py-3 px-3 font-mono font-semibold text-gray-700">
                          {isPending ? <span className="text-amber-700">Location Pending</span> : (bal.pin || bal.bin)}
                        </td>
                        <td className="py-3 px-3 font-mono font-bold text-[#F58220]">{m.trackingId}</td>
                        <td className="py-3 px-3 font-mono text-gray-600">{m.mpn}</td>
                        <td className="py-3 px-3 font-mono text-gray-700">{m.barcode}</td>
                        <td className="py-3 px-3 text-gray-500">{formatDateIST(bal.updatedAt || bal.receivedDate)}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}

          {viewMode === 'TRANSFERS' && (
            <table className="w-full text-left text-xs whitespace-nowrap">
              <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 font-bold uppercase tracking-wider text-[10px]">
                <tr>
                  <th className={`${TH_FROZEN_PART_ONLY} py-3 px-4`}>Part Number</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4 text-right`}>Qty</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Type</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Request ID</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Source &rarr; Destination</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Transfer / TXN ID</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Processed By</th>
                  <th className={`${TH_STICKY_TOP} py-3 px-4`}>Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading ? (
                  Array.from({ length: 6 }).map((_, i) => <SkeletonRow key={i} cols={8} />)
                ) : transfers.length === 0 ? (
                  <tr>
                    <td colSpan={8}>
                      <EmptyState title="No Transfers Found" description="Team transfers will be recorded here." />
                    </td>
                  </tr>
                ) : (
                  transfers.map((t) => (
                    <tr key={t._id} className="group hover:bg-gray-50/70">
                      <td className={`${TD_FROZEN_PART_ONLY} bg-white group-hover:bg-gray-50 py-3 px-4 font-bold text-[#20252B]`}>
                        <span className="block truncate" title={t.partNumber}>{t.partNumber}</span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-black">{t.quantity}</td>
                      <td className="py-3 px-4"><TransactionTypeBadge type={t.type} /></td>
                      <td className="py-3 px-4 font-mono text-[#F58220] font-bold">{t.requestId || t.referenceNumber || '—'}</td>
                      <td className="py-3 px-4 font-mono text-gray-700">
                        {t.sourceTeam || 'EXTERNAL'} &rarr; {t.destinationTeam || t.recipient || 'EXTERNAL'}
                      </td>
                      <td className="py-3 px-4 font-mono font-bold text-[#20252B]">
                        {t.transferId || t.transactionId}
                        <span className="block text-[10px] text-gray-400">{t.transactionId}</span>
                      </td>
                      <td className="py-3 px-4 text-gray-600">{t.processedByName}</td>
                      <td className="py-3 px-4 text-gray-600">{formatDateTimeIST(t.transactionDate)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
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
      )}

      <AssignTeamLocationModal
        isOpen={assignModalOpen}
        onClose={() => {
          setAssignModalOpen(false);
          setLocationBalance(null);
        }}
        balance={locationBalance}
        onSuccess={() => {
          fetchData();
          setIssueRefreshKey((k) => k + 1);
        }}
      />

      <BarcodeModal
        isOpen={barcodeModalOpen}
        onClose={() => {
          setBarcodeModalOpen(false);
          setBarcodePart(null);
        }}
        part={barcodePart}
      />

      <PartDetailsModal
        isOpen={detailsModalOpen}
        onClose={() => {
          setDetailsModalOpen(false);
          setDetailsPartId(null);
        }}
        partId={detailsPartId}
        onOpenBarcodeModal={(p) => {
          setBarcodePart(p);
          setBarcodeModalOpen(true);
        }}
      />

      <EditPartModal
        isOpen={editModalOpen}
        onClose={() => {
          setEditModalOpen(false);
          setEditPart(null);
        }}
        part={editPart}
        onSuccess={() => fetchData()}
      />

      <DeletePartModal
        isOpen={deleteModalOpen}
        onClose={() => {
          setDeleteModalOpen(false);
          setDeletePartTarget(null);
        }}
        part={deletePartTarget}
        onSuccess={() => fetchData()}
      />
    </div>
  );
}
