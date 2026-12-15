import React, { useState } from 'react';
import { Outlet } from 'react-router-dom';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import Sidebar from './Sidebar';
import TopHeader from './TopHeader';
import { useAuth } from '../../context/AuthContext';
import { useNotification } from '../../context/NotificationContext';

export default function AppLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [resettingDemo, setResettingDemo] = useState(false);
  const { user, demoMode, resetDemoEnvironment } = useAuth();
  const { notifySuccess, notifyError } = useNotification();

  const handleResetDemo = async () => {
    if (!window.confirm('Reset all ephemeral DEMO data back to initial starter inventory, locations, and requests?')) {
      return;
    }
    setResettingDemo(true);
    try {
      await resetDemoEnvironment();
      notifySuccess('DEMO data reset cleanly. Reloading active workspace...');
      setTimeout(() => {
        window.location.reload();
      }, 450);
    } catch (err) {
      notifyError(err.response?.data?.message || err.message || 'Failed to reset demo environment');
    } finally {
      setResettingDemo(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F3F4F6] flex">
      {/* Persistent Left Sidebar */}
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col md:pl-64 min-w-0 transition-all">
        {/* Top Header */}
        <TopHeader onToggleSidebar={() => setSidebarOpen(!sidebarOpen)} />

        {/* Persistent Ephemeral DEMO Mode Warning Banner */}
        {demoMode && (
          <div className="bg-amber-50 border-b border-amber-300 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#F58220] shrink-0" />
              <span>
                <strong className="font-bold">DEMO MODE</strong> — In-memory preview active. Changes are{' '}
                <strong className="font-semibold">not permanently saved</strong> and reset on server restart.
              </span>
            </div>
            {user?.role === 'ADMIN' && (
              <button
                type="button"
                onClick={handleResetDemo}
                disabled={resettingDemo}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#20252B] hover:bg-black text-white font-semibold text-[11px] transition-colors disabled:opacity-60"
              >
                <RotateCcw className={`w-3 h-3 ${resettingDemo ? 'animate-spin' : ''}`} />
                {resettingDemo ? 'Resetting...' : 'Reset Demo Data'}
              </button>
            )}
          </div>
        )}

        {/* Dynamic Page Content without full-app reload */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
