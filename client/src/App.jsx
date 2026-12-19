import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { NotificationProvider } from './context/NotificationContext';
import AppLayout from './components/common/AppLayout';
import LoadingSpinner from './components/common/LoadingSpinner';

// Pages
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';
import AvailabilityCheckerPage from './pages/AvailabilityCheckerPage';
import RequestWindowPage from './pages/RequestWindowPage';
import MyRequestsPage from './pages/MyRequestsPage';
import MyInventoryPage from './pages/MyInventoryPage';
import InwardPage from './pages/InwardPage';
import OutwardPage from './pages/OutwardPage';
import InventoryCatalogPage from './pages/InventoryCatalogPage';
import IssueHistoryPage from './pages/IssueHistoryPage';
import NotificationsPage from './pages/NotificationsPage';
import MyTransactionsPage from './pages/MyTransactionsPage';
import ReportsPage from './pages/ReportsPage';
import RackCustomizationPage from './pages/RackCustomizationPage';
import UserManagementPage from './pages/UserManagementPage';
import SettingsPage from './pages/SettingsPage';

// Protected Route Guard
function ProtectedRoute({ children }) {
  const { isAuthenticated, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F3F4F6]">
        <LoadingSpinner text="Authenticating session..." size="lg" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return children;
}

// Role-Scoped Route Guard
function RoleRoute({ allowedRoles, children }) {
  const { user } = useAuth();
  if (!user || !allowedRoles.includes(user.role)) {
    return <Navigate to="/dashboard" replace />;
  }
  return children;
}

// Public Route Guard (Redirects to dashboard if already logged in)
function PublicRoute({ children }) {
  const { isAuthenticated, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F3F4F6]">
        <LoadingSpinner text="Loading..." size="lg" />
      </div>
    );
  }

  if (isAuthenticated) {
    return <Navigate to="/dashboard" replace />;
  }

  return children;
}

const ALL_ROLES = ['ADMIN', 'FLA', 'WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'];
const WIP_ROLES = ['WIP_PROTO', 'WIP_VIPRA', 'WIP_WARRANTY'];

function RoleInventoryRouter() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (user.role === 'ADMIN' || user.role === 'FLA') {
    return <InventoryCatalogPage />;
  }
  return <MyInventoryPage />;
}

export default function App() {
  return (
    <BrowserRouter>
      <NotificationProvider>
        <AuthProvider>
          <Routes>
            {/* Public Auth Routes */}
            <Route
              path="/login"
              element={
                <PublicRoute>
                  <LoginPage />
                </PublicRoute>
              }
            />

            {/* Protected Application Shell */}
            <Route
              path="/"
              element={
                <ProtectedRoute>
                  <AppLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<Navigate to="/dashboard" replace />} />
              <Route
                path="dashboard"
                element={
                  <RoleRoute allowedRoles={ALL_ROLES}>
                    <DashboardPage />
                  </RoleRoute>
                }
              />
              <Route
                path="availability"
                element={
                  <RoleRoute allowedRoles={ALL_ROLES}>
                    <AvailabilityCheckerPage />
                  </RoleRoute>
                }
              />
              <Route
                path="requests"
                element={
                  <RoleRoute allowedRoles={ALL_ROLES}>
                    <RequestWindowPage />
                  </RoleRoute>
                }
              />
              <Route
                path="my-requests"
                element={
                  <RoleRoute allowedRoles={['ADMIN', ...WIP_ROLES]}>
                    <MyRequestsPage />
                  </RoleRoute>
                }
              />
              <Route
                path="my-inventory"
                element={
                  <RoleRoute allowedRoles={['ADMIN', ...WIP_ROLES]}>
                    <MyInventoryPage />
                  </RoleRoute>
                }
              />
              <Route
                path="inward"
                element={
                  <RoleRoute allowedRoles={['ADMIN', 'FLA']}>
                    <InwardPage />
                  </RoleRoute>
                }
              />
              <Route
                path="outward"
                element={
                  <RoleRoute allowedRoles={ALL_ROLES}>
                    <OutwardPage />
                  </RoleRoute>
                }
              />
              <Route
                path="notifications"
                element={
                  <RoleRoute allowedRoles={ALL_ROLES}>
                    <NotificationsPage />
                  </RoleRoute>
                }
              />
              <Route
                path="inventory"
                element={
                  <RoleRoute allowedRoles={ALL_ROLES}>
                    <RoleInventoryRouter />
                  </RoleRoute>
                }
              />
              <Route
                path="issue-history"
                element={
                  <RoleRoute allowedRoles={ALL_ROLES}>
                    <IssueHistoryPage />
                  </RoleRoute>
                }
              />
              <Route
                path="my-transactions"
                element={
                  <RoleRoute allowedRoles={ALL_ROLES}>
                    <MyTransactionsPage />
                  </RoleRoute>
                }
              />
              <Route
                path="reports"
                element={
                  <RoleRoute allowedRoles={['ADMIN', 'FLA']}>
                    <ReportsPage />
                  </RoleRoute>
                }
              />
              <Route
                path="rack-customization"
                element={
                  <RoleRoute allowedRoles={['ADMIN']}>
                    <RackCustomizationPage />
                  </RoleRoute>
                }
              />
              <Route
                path="users"
                element={
                  <RoleRoute allowedRoles={['ADMIN']}>
                    <UserManagementPage />
                  </RoleRoute>
                }
              />
              <Route
                path="settings"
                element={
                  <RoleRoute allowedRoles={['ADMIN']}>
                    <SettingsPage />
                  </RoleRoute>
                }
              />
            </Route>

            {/* Fallback */}
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </AuthProvider>
      </NotificationProvider>
    </BrowserRouter>
  );
}
