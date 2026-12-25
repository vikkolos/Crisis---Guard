import React, { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { useAuthStore } from './store';
import { authApi } from './utils/api';
import { useSocket } from './hooks/useSocket';

import Login from './pages/Login';
import Navbar from './components/common/Navbar';
import GuestDashboard from './components/guest/GuestDashboard';
import StaffDashboard from './components/staff/StaffDashboard';
import DispatcherDashboard from './components/dispatcher/DispatcherDashboard';
import LiveMap from './pages/LiveMap';
import SimulationPanel from './components/simulation/SimulationPanel';
import CameraCommandDashboard from './components/cameras/CameraCommandDashboard';

function ProtectedLayout({ children, allowedRoles }) {
  const { user, isAuthenticated, logout } = useAuthStore();

  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (allowedRoles && !allowedRoles.includes(user?.role)) return <Navigate to="/" replace />;

  return (
    <div className="min-h-screen flex flex-col" style={{ background: '#0a0d14' }}>
      <Navbar />
      <div className="flex-1 overflow-hidden">
        {children}
      </div>
    </div>
  );
}

function AppRoutes() {
  const { user, login, token } = useAuthStore();

  // Initialize socket
  useSocket();

  // Load user on startup
  useEffect(() => {
    if (token && !user) {
      authApi.me().then(({ user }) => {
        useAuthStore.getState().setUser(user);
      }).catch(() => {
        useAuthStore.getState().logout();
      });
    }
  }, [token]);

  function getDefaultRoute(role) {
    if (role === 'guest') return '/guest';
    if (role === 'staff') return '/staff';
    if (role === 'dispatcher' || role === 'admin') return '/dispatcher';
    return '/login';
  }

  return (
    <Routes>
      <Route path="/login" element={<Login />} />

      <Route path="/guest" element={
        <ProtectedLayout allowedRoles={['guest']}>
          <GuestDashboard />
        </ProtectedLayout>
      } />

      <Route path="/staff" element={
        <ProtectedLayout allowedRoles={['staff']}>
          <StaffDashboard />
        </ProtectedLayout>
      } />

      <Route path="/staff/map" element={
        <ProtectedLayout allowedRoles={['staff']}>
          <LiveMap />
        </ProtectedLayout>
      } />

      <Route path="/dispatcher" element={
        <ProtectedLayout allowedRoles={['dispatcher', 'admin']}>
          <DispatcherDashboard />
        </ProtectedLayout>
      } />

      <Route path="/dispatcher/map" element={
        <ProtectedLayout allowedRoles={['dispatcher', 'admin']}>
          <LiveMap />
        </ProtectedLayout>
      } />

      <Route path="/dispatcher/reports" element={
        <ProtectedLayout allowedRoles={['dispatcher', 'admin']}>
          <DispatcherDashboard />
        </ProtectedLayout>
      } />

      <Route path="/cameras" element={
        <ProtectedLayout allowedRoles={['admin', 'dispatcher', 'staff']}>
          <CameraCommandDashboard />
        </ProtectedLayout>
      } />

      <Route path="/simulation" element={
        <ProtectedLayout allowedRoles={['admin']}>
          <SimulationPanel />
        </ProtectedLayout>
      } />

      <Route path="/" element={
        user ? <Navigate to={getDefaultRoute(user.role)} replace /> : <Navigate to="/login" replace />
      } />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
      <Toaster
        position="top-right"
        toastOptions={{
          style: { background: '#1a2235', border: '1px solid #1e2d45', color: '#e2e8f0' },
          duration: 4000,
        }}
      />
    </BrowserRouter>
  );
}
