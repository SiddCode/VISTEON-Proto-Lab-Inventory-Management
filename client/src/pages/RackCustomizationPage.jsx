import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import TeamStorageConfigPanel from '../components/inventory/TeamStorageConfigPanel';
import { SlidersHorizontal } from 'lucide-react';

export default function RackCustomizationPage() {
  const { user } = useAuth();

  if (user?.role !== 'ADMIN') {
    return <Navigate to="/dashboard" replace />;
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#20252B] tracking-tight flex items-center gap-2">
            <SlidersHorizontal className="w-6 h-6 text-[#F58220]" />
            Rack Customization
          </h1>
          <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
            Admin-only configuration of team-specific Racks, Pins / Bins, and Active / Inactive status across FLA, WIP PROTO, WIP VIPRA, and WIP WARRANTY.
          </p>
        </div>
      </div>

      <TeamStorageConfigPanel />
    </div>
  );
}
