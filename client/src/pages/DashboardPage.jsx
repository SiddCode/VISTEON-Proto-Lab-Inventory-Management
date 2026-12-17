import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { dashboardService } from '../services/dashboardService';
import { useAuth } from '../context/AuthContext';
import StatCard from '../components/common/StatCard';
import InwardOutwardChart from '../components/dashboard/InwardOutwardChart';
import {
  ProgramBadge,
  RequestStatusBadge,
  TeamBadge,
} from '../components/common/Badge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import CreatePartModal from '../components/inward/CreatePartModal';
import ReceiveStockModal from '../components/inward/ReceiveStockModal';
import PartDetailsModal from '../components/inward/PartDetailsModal';
import { formatDateTimeIST, formatDateIST } from '../utils/dateTime';
import {
  Layers,
  Package,
  ArrowDownToLine,
  ArrowUpFromLine,
  PlusCircle,
  AlertTriangle,
  ChevronRight,
  TrendingUp,
  ClipboardList,
  CheckCircle2,
  Clock,
  PackageCheck,
  Send,
} from 'lucide-react';

const WIP_ROLES = ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'];

export default function DashboardPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [receiveModalOpen, setReceiveModalOpen] = useState(false);
  const [selectedPart, setSelectedPart] = useState(null);
  const [detailsModalOpen, setDetailsModalOpen] = useState(false);
  const [detailsPartId, setDetailsPartId] = useState(null);

  const role = user?.role;
  const isWip = WIP_ROLES.includes(role);
  const isFla = role === 'FLA';
  const isAdmin = role === 'ADMIN';

  const fetchDashboardData = async () => {
    try {
      const res = await dashboardService.getDashboardSummary();
      if (res.success) {
        setData(res);
      }
    } catch (err) {
      console.error('Failed to load dashboard summary:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDashboardData();
  }, [role]);

  if (loading) {
    return <LoadingSpinner text="Loading live team telemetry..." />;
  }

  const kpis = data?.kpis || {};

  // ---------------------------------------------------------------------------
  // WIP TEAM DASHBOARD (WIP PROTO / WIP VIPRA / WIP WARRANTY)
  // ---------------------------------------------------------------------------
  if (isWip) {
    const myRecentRequests = data?.myRecentRequests || [];
    const myRecentReceipts = data?.myRecentReceipts || [];
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-gray-200 shadow-xs">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl sm:text-2xl font-black text-[#20252B] tracking-tight">
                Team Component Dashboard
              </h2>
              <TeamBadge team={user?.team || role} />
            </div>
            <p className="text-xs text-gray-500 mt-1">
              Monitor your team&apos;s held inventory, check FLA availability, and track component requests
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              onClick={() => navigate('/my-inventory')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-[#20252B] hover:bg-gray-800 rounded-xl shadow-xs transition-colors"
            >
              <Package className="w-4 h-4 text-[#F58220]" />
              My Inventory ({kpis.myInventoryTotal ?? 0})
            </button>
            <button
              onClick={() => navigate('/availability')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-xl shadow-xs transition-colors"
            >
              <PackageCheck className="w-4 h-4" />
              Availability Checker
            </button>
            <button
              onClick={() => navigate('/my-requests')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-[#20252B] bg-gray-100 hover:bg-gray-200 rounded-xl transition-colors"
            >
              <ClipboardList className="w-4 h-4 text-[#F58220]" />
              My Requests
            </button>
          </div>
        </div>

        {/* WIP KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <StatCard
            title="My Inventory Total"
            value={kpis.myInventoryTotal ?? 0}
            subtitle={`${kpis.myInventorySkus ?? 0} component SKU(s) held`}
            icon={Package}
            badgeText="Held"
            badgeType="primary"
            accentColor="#F58220"
          />
          <StatCard
            title="Available Components"
            value={kpis.availableComponents ?? 0}
            subtitle="FLA Central SKUs"
            icon={PackageCheck}
            badgeText="Requestable"
            badgeType="success"
            accentColor="#10B981"
          />
          <StatCard
            title="My Pending Requests"
            value={kpis.myPendingRequests ?? 0}
            subtitle="Awaiting FLA review"
            icon={Clock}
            badgeText="Pending"
            badgeType="warning"
            accentColor="#F59E0B"
          />
          <StatCard
            title="My Accepted Requests"
            value={kpis.myAcceptedRequests ?? 0}
            subtitle="Approved for issue"
            icon={Send}
            badgeText="Accepted"
            badgeType="primary"
            accentColor="#3B82F6"
          />
          <StatCard
            title="My Completed Requests"
            value={kpis.myCompletedRequests ?? 0}
            subtitle="Fully issued to team"
            icon={CheckCircle2}
            badgeText="Issued"
            badgeType="success"
            accentColor="#10B981"
          />
        </div>

        {/* Recent Requests & Recent Team Receipts */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-bold text-[#20252B] flex items-center gap-2">
                <ClipboardList className="w-4 h-4 text-[#F58220]" />
                My Recent Requests — {user?.team}
              </h3>
              <button
                onClick={() => navigate('/my-requests')}
                className="text-xs font-semibold text-[#F58220] hover:underline flex items-center gap-1"
              >
                View All <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {myRecentRequests.length === 0 ? (
              <div className="text-center py-8 text-xs text-gray-400 bg-gray-50 rounded-xl border border-dashed border-gray-200">
                No component requests submitted by {user?.team} yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs whitespace-nowrap">
                  <thead className="bg-gray-50 border-b border-gray-200 text-gray-500 uppercase text-[10px] font-bold">
                    <tr>
                      <th className="py-2 px-3">Request ID</th>
                      <th className="py-2 px-3">Part Number</th>
                      <th className="py-2 px-3 text-right">Req / Iss</th>
                      <th className="py-2 px-3 text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {myRecentRequests.map((reqItem) => (
                      <tr key={reqItem._id} className="hover:bg-gray-50/70">
                        <td className="py-2 px-3 font-mono font-bold text-[#F58220]">{reqItem.requestId}</td>
                        <td className="py-2 px-3 font-bold text-[#20252B]">{reqItem.partNumber}</td>
                        <td className="py-2 px-3 text-right font-mono font-bold">
                          {reqItem.requestedQuantity} / <span className="text-emerald-700">{reqItem.issuedQuantity || 0}</span>
                        </td>
                        <td className="py-2 px-3 text-center"><RequestStatusBadge status={reqItem.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-bold text-[#20252B] flex items-center gap-2">
                <ArrowDownToLine className="w-4 h-4 text-emerald-600" />
                My Recent Receipts from FLA
              </h3>
              <button
                onClick={() => navigate('/my-inventory')}
                className="text-xs font-semibold text-[#F58220] hover:underline flex items-center gap-1"
              >
                Open My Inventory <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {myRecentReceipts.length === 0 ? (
              <div className="text-center py-8 text-xs text-gray-400 bg-gray-50 rounded-xl border border-dashed border-gray-200">
                No components transferred to {user?.team} yet.
              </div>
            ) : (
              <div className="divide-y divide-gray-100 text-xs">
                {myRecentReceipts.map((rc) => (
                  <div key={rc._id} className="py-2.5 flex items-center justify-between">
                    <div>
                      <div className="font-bold text-[#20252B]">{rc.partNumber}</div>
                      <div className="text-[11px] font-mono text-gray-500">
                        {rc.transferId} • Req: {rc.requestId || '—'}
                      </div>
                    </div>
                    <div className="text-right">
                      <span className="font-black text-emerald-700">+{rc.quantity}</span>
                      <div className="text-[10px] text-gray-400">
                        {formatDateTimeIST(rc.transactionDate, { includeSeconds: false })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // ADMIN & FLA DASHBOARD
  // ---------------------------------------------------------------------------
  const recentInward = data?.recentInward || [];
  const recentOutward = data?.recentOutward || [];
  const recentTransfers = data?.recentTransfers || [];
  const teamTotals = data?.teamTotals || null;
  const stockByProgram = data?.stockByProgram || [];
  const lowStockItems = data?.lowStockItems || [];
  const movementChartData = data?.movementChartData || [];
  const recentRequests = data?.recentRequests || [];

  return (
    <div className="space-y-6">
      {/* Top Banner & Quick Actions Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-gray-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl sm:text-2xl font-black text-[#20252B] tracking-tight">
              {isFla ? 'FLA Operations & Receiving Dashboard' : 'Enterprise Inventory & Request Dashboard'}
            </h2>
            <TeamBadge team={user?.team || role} />
          </div>
          <p className="text-xs text-gray-500 mt-1">
            {isFla
              ? 'Manage incoming WIP team requests, component receipts, and outward issue fulfillment'
              : 'Real-time plant inventory, inward/outward telemetry, and team component request governance'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => setCreateModalOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-[#F58220] hover:bg-[#DF7215] rounded-xl shadow-xs transition-colors"
          >
            <PlusCircle className="w-4 h-4" />
            Create Part
          </button>

          <button
            onClick={() => navigate('/requests')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-[#20252B] hover:bg-gray-800 rounded-xl shadow-xs transition-colors"
          >
            <ClipboardList className="w-4 h-4 text-[#F58220]" />
            Request Window ({kpis.pendingRequests ?? 0})
          </button>

          <button
            onClick={() => navigate('/outward')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-[#20252B] bg-gray-100 hover:bg-gray-200 rounded-xl transition-colors"
          >
            <ArrowUpFromLine className="w-4 h-4 text-[#F58220]" />
            Scan Outward
          </button>
        </div>
      </div>

      {/* Team-Specific Prominent KPI Cards */}
      {isAdmin ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <StatCard
            title="Total Company Stock"
            value={kpis.totalCompanyStock ?? 0}
            subtitle="Across all 4 inventories"
            icon={Layers}
            badgeText="Consolidated"
            badgeType="primary"
            accentColor="#20252B"
          />
          <StatCard
            title="FLA Central Stock"
            value={kpis.flaCentralStock ?? 0}
            subtitle={`${kpis.inventoryRecords ?? 0} active SKUs`}
            icon={Package}
            badgeText="Central"
            badgeType="primary"
            accentColor="#F58220"
          />
          <StatCard
            title="PROTO Stock"
            value={kpis.protoStock ?? 0}
            subtitle="WIP PROTO Inventory"
            icon={PackageCheck}
            badgeText="PROTO"
            badgeType="neutral"
            accentColor="#3B82F6"
          />
          <StatCard
            title="VIPRA Stock"
            value={kpis.vipraStock ?? 0}
            subtitle="WIP VIPRA Inventory"
            icon={PackageCheck}
            badgeText="VIPRA"
            badgeType="neutral"
            accentColor="#8B5CF6"
          />
          <StatCard
            title="WARRANTY Stock"
            value={kpis.warrantyStock ?? 0}
            subtitle="WIP WARRANTY Inventory"
            icon={PackageCheck}
            badgeText="WARRANTY"
            badgeType="neutral"
            accentColor="#14B8A6"
          />
          <StatCard
            title="Pending Requests"
            value={kpis.pendingRequests ?? 0}
            subtitle="Awaiting FLA review"
            icon={Clock}
            badgeText="Queue"
            badgeType="warning"
            accentColor="#F59E0B"
          />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <StatCard
              title="Central Inventory"
              value={kpis.flaCentralStock ?? 0}
              subtitle={`${kpis.inventoryRecords ?? 0} SKUs in FLA Central`}
              icon={Layers}
              badgeText="FLA Stock"
              badgeType="primary"
              accentColor="#F58220"
            />
            <StatCard
              title="Pending Requests"
              value={kpis.pendingRequests ?? 0}
              subtitle="Waiting for review"
              icon={Clock}
              badgeText="Action Needed"
              badgeType="warning"
              accentColor="#F59E0B"
            />
            <StatCard
              title="Awaiting Issue"
              value={kpis.awaitingIssueRequests ?? 0}
              subtitle="Accepted / partial requests"
              icon={ClipboardList}
              badgeText="Ready to Issue"
              badgeType="primary"
              accentColor="#3B82F6"
            />
            <StatCard
              title="Today's Inward"
              value={kpis.todaysInward ?? 0}
              subtitle={`${kpis.todaysInwardCount ?? 0} receipt(s) today`}
              icon={ArrowDownToLine}
              badgeText="Received"
              badgeType="success"
              accentColor="#10B981"
            />
            <StatCard
              title="Today's Outward"
              value={kpis.todaysOutward ?? 0}
              subtitle={`${kpis.todaysOutwardCount ?? 0} issue(s) today`}
              icon={ArrowUpFromLine}
              badgeText="Issued"
              badgeType="primary"
              accentColor="#F58220"
            />
            <StatCard
              title="Low Stock"
              value={kpis.lowStockCount ?? 0}
              subtitle="Needs replenishment"
              icon={AlertTriangle}
              badgeText="Alert"
              badgeType="warning"
              accentColor="#F59E0B"
            />
          </div>

          {/* FLA Team-Wise Stock Distribution Strip */}
          {teamTotals && (
            <div className="bg-white rounded-2xl border border-gray-200 p-4 shadow-xs grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 bg-orange-50/70 border border-orange-200 rounded-xl">
                <span className="text-[10px] font-bold uppercase text-[#C96311] block">FLA Central</span>
                <span className="text-lg font-black text-[#20252B]">{teamTotals.FLA?.totalUnits ?? 0} units</span>
              </div>
              <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-xl">
                <span className="text-[10px] font-bold uppercase text-blue-700 block">WIP PROTO</span>
                <span className="text-lg font-black text-[#20252B]">{teamTotals.WIP_PROTO?.totalUnits ?? 0} units</span>
              </div>
              <div className="p-3 bg-purple-50/70 border border-purple-200 rounded-xl">
                <span className="text-[10px] font-bold uppercase text-purple-700 block">WIP VIPRA</span>
                <span className="text-lg font-black text-[#20252B]">{teamTotals.WIP_VIPRA?.totalUnits ?? 0} units</span>
              </div>
              <div className="p-3 bg-teal-50/70 border border-teal-200 rounded-xl">
                <span className="text-[10px] font-bold uppercase text-teal-700 block">WIP WARRANTY</span>
                <span className="text-lg font-black text-[#20252B]">{teamTotals.WIP_WARRANTY?.totalUnits ?? 0} units</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Recent Transfers Ledger (ADMIN / FLA) */}
      {recentTransfers.length > 0 && (
        <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-[#20252B] flex items-center gap-2">
              <Send className="w-4 h-4 text-[#F58220]" />
              Recent Inter-Team Transfers
            </h3>
            <button
              onClick={() => navigate('/inventory')}
              className="text-xs font-semibold text-[#F58220] hover:underline flex items-center gap-1"
            >
              View Team Inventories <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs whitespace-nowrap">
              <thead className="bg-gray-50 border-b border-gray-200 text-gray-500 uppercase text-[10px] font-bold">
                <tr>
                  <th className="py-2 px-3">Transfer ID</th>
                  <th className="py-2 px-3">Request ID</th>
                  <th className="py-2 px-3">Part Number</th>
                  <th className="py-2 px-3">Source &rarr; Destination</th>
                  <th className="py-2 px-3 text-right">Qty</th>
                  <th className="py-2 px-3">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {recentTransfers.map((tr) => (
                  <tr key={tr._id} className="hover:bg-gray-50/70">
                    <td className="py-2 px-3 font-mono font-bold text-[#20252B]">{tr.transferId || tr.transactionId}</td>
                    <td className="py-2 px-3 font-mono text-[#F58220] font-bold">{tr.requestId || '—'}</td>
                    <td className="py-2 px-3 font-bold">{tr.partNumber}</td>
                    <td className="py-2 px-3 font-mono text-gray-600">{tr.sourceTeam} &rarr; {tr.destinationTeam}</td>
                    <td className="py-2 px-3 text-right font-mono font-black">{tr.quantity}</td>
                    <td className="py-2 px-3 text-gray-500">{formatDateTimeIST(tr.transactionDate, { includeSeconds: false })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Open Component Requests Queue Preview */}
      <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-bold text-[#20252B] flex items-center gap-2">
            <ClipboardList className="w-4 h-4 text-[#F58220]" />
            Open Component Requests Queue
          </h3>
          <button
            onClick={() => navigate('/requests')}
            className="text-xs font-semibold text-[#F58220] hover:underline flex items-center gap-1"
          >
            Open Request Window <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {recentRequests.length === 0 ? (
          <div className="text-center py-6 text-xs text-gray-400 bg-gray-50 rounded-xl border border-dashed border-gray-200">
            No pending or unfulfilled WIP component requests.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs whitespace-nowrap">
              <thead className="bg-gray-50 border-b border-gray-200 text-gray-500 uppercase text-[10px] font-bold">
                <tr>
                  <th className="py-2 px-3">Request ID</th>
                  <th className="py-2 px-3">Team</th>
                  <th className="py-2 px-3">Part Number</th>
                  <th className="py-2 px-3 text-right">Req / Issued</th>
                  <th className="py-2 px-3">Required Date</th>
                  <th className="py-2 px-3 text-center">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {recentRequests.map((rq) => (
                  <tr key={rq._id} className="hover:bg-gray-50/70">
                    <td className="py-2 px-3 font-mono font-bold text-[#F58220]">{rq.requestId}</td>
                    <td className="py-2 px-3"><TeamBadge team={rq.requestingTeam} /></td>
                    <td className="py-2 px-3 font-bold text-[#20252B]">{rq.partNumber}</td>
                    <td className="py-2 px-3 text-right font-mono font-bold">
                      {rq.requestedQuantity} / <span className="text-emerald-700">{rq.issuedQuantity || 0}</span>
                    </td>
                    <td className="py-2 px-3 text-gray-600">{new Date(rq.requiredDate).toLocaleDateString()}</td>
                    <td className="py-2 px-3 text-center"><RequestStatusBadge status={rq.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Movement Chart & Stock Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white rounded-2xl border border-gray-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-bold text-[#20252B] flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-[#F58220]" />
                Inward vs Outward Movement Trend (Last 7 Days)
              </h3>
              <p className="text-[11px] text-gray-400">
                Daily volume comparison of components received vs components dispatched
              </p>
            </div>
          </div>
          <InwardOutwardChart data={movementChartData} />
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-[#20252B]">Stock by Program</h3>
            <span className="text-[11px] text-gray-400 font-semibold">{stockByProgram.length} Programs</span>
          </div>
          <div className="flex-1 space-y-3 overflow-y-auto max-h-64 pr-1">
            {stockByProgram.length === 0 ? (
              <div className="text-xs text-gray-400 text-center py-8">No program stock registered yet.</div>
            ) : (
              stockByProgram.map((item) => {
                const qty = Number(item.totalQuantity ?? item.totalQty ?? 0);
                const totalStock = kpis.totalQuantity || 1;
                const percentage = qty > 0 ? Math.round((qty / totalStock) * 100) : 0;
                const barWidth = qty <= 0 ? 0 : Math.min(Math.max(percentage, 2), 100);
                return (
                  <div key={item._id} className="text-xs">
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-gray-800">{item._id}</span>
                      <span className="font-mono font-bold text-gray-900">
                        {qty.toLocaleString()} <span className="text-gray-400 font-normal">units</span>
                      </span>
                    </div>
                    <div className="w-full bg-gray-100 rounded-full h-2 overflow-hidden">
                      <div
                        className={`h-2 rounded-full transition-all duration-500 ${
                          qty > 0 ? 'bg-[#F58220]' : 'bg-gray-200'
                        }`}
                        style={{ width: `${barWidth}%` }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Low Stock Alerts */}
      {lowStockItems.length > 0 && (
        <div className="bg-amber-50/60 border border-amber-200 rounded-2xl p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600" />
              <h3 className="text-sm font-bold text-amber-900">Low Stock Attention Required</h3>
            </div>
            <button
              onClick={() => navigate('/inward?stockStatus=LOW_STOCK')}
              className="text-xs font-bold text-amber-800 hover:underline flex items-center gap-1"
            >
              Review in Inward <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {lowStockItems.map((part) => (
              <div
                key={part._id}
                className="bg-white p-3.5 rounded-xl border border-amber-200/80 shadow-2xs flex items-center justify-between"
              >
                <div>
                  <span className="font-bold text-xs text-[#20252B]">{part.partNumber}</span>
                  <div className="text-[11px] text-gray-500 font-mono mt-0.5">
                    {part.program} • {part.storageBox}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-extrabold px-2 py-0.5 rounded-md border text-amber-700 bg-amber-50 border-amber-200">
                    {part.availableQuantity} left
                  </span>
                  <button
                    onClick={() => {
                      setSelectedPart(part);
                      setReceiveModalOpen(true);
                    }}
                    className="p-1.5 text-xs text-[#F58220] hover:bg-[#FFF3E8] rounded-lg border border-[#F58220]/20"
                    title="Receive Stock"
                  >
                    <ArrowDownToLine className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Recent Inward & Outward Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-bold text-[#20252B] flex items-center gap-2">
              <ArrowDownToLine className="w-4 h-4 text-emerald-600" />
              Recent Inward Activity
            </h3>
            <button
              onClick={() => navigate('/inward')}
              className="text-xs font-semibold text-[#F58220] hover:underline flex items-center gap-1"
            >
              View Inward <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {recentInward.length === 0 ? (
            <div className="text-center py-8 text-xs text-gray-400 bg-gray-50 rounded-xl border border-dashed border-gray-200">
              No recent inward movements recorded.
            </div>
          ) : (
            <div className="divide-y divide-gray-100 text-xs">
              {recentInward.map((item) => (
                <div key={item._id} className="py-3 flex items-center justify-between hover:bg-gray-50/60 px-1 rounded-lg">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-gray-900">{item.partNumber}</span>
                      <ProgramBadge program={item.program} />
                    </div>
                    <div className="text-[11px] text-gray-500 font-mono mt-0.5">
                      TRK: {item.trackingId} • Ref: {item.referenceNumber || 'N/A'}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="font-extrabold text-sm text-emerald-600">+{item.quantity}</span>
                    <p className="text-[10px] text-gray-400">{formatDateIST(item.transactionDate)}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-bold text-[#20252B] flex items-center gap-2">
              <ArrowUpFromLine className="w-4 h-4 text-[#F58220]" />
              Recent Outward Activity
            </h3>
            <button
              onClick={() => navigate(isAdmin ? '/reports' : '/my-transactions')}
              className="text-xs font-semibold text-[#F58220] hover:underline flex items-center gap-1"
            >
              {isAdmin ? 'All Reports' : 'My Transactions'} <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {recentOutward.length === 0 ? (
            <div className="text-center py-8 text-xs text-gray-400 bg-gray-50 rounded-xl border border-dashed border-gray-200">
              No recent outward dispatches recorded.
            </div>
          ) : (
            <div className="divide-y divide-gray-100 text-xs">
              {recentOutward.map((item) => (
                <div key={item._id} className="py-3 flex items-center justify-between hover:bg-gray-50/60 px-1 rounded-lg">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-gray-900">{item.partNumber}</span>
                      <ProgramBadge program={item.program} />
                    </div>
                    <div className="text-[11px] text-gray-500 truncate max-w-[220px] mt-0.5">
                      To: {item.recipient || 'General Assembly'}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="font-extrabold text-sm text-[#F58220]">-{item.quantity}</span>
                    <p className="text-[10px] text-gray-400">{formatDateTimeIST(item.transactionDate, { includeSeconds: false })}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Modals */}
      <CreatePartModal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        onSuccess={() => fetchDashboardData()}
      />
      <ReceiveStockModal
        isOpen={receiveModalOpen}
        onClose={() => {
          setReceiveModalOpen(false);
          setSelectedPart(null);
        }}
        part={selectedPart}
        onSuccess={() => fetchDashboardData()}
      />
      <PartDetailsModal
        isOpen={detailsModalOpen}
        onClose={() => {
          setDetailsModalOpen(false);
          setDetailsPartId(null);
        }}
        partId={detailsPartId}
        onReceiveStock={(p) => {
          setSelectedPart(p);
          setReceiveModalOpen(true);
        }}
      />
    </div>
  );
}
