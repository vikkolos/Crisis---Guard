import React, { useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Shield, Map, Activity, LogOut, Bell, Phone, CheckCircle, X, Loader } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuthStore, useAlertStore, useSocketStore } from '../../store';
import { authApi } from '../../utils/api';

export default function Navbar() {
  const { user, logout, setUser } = useAuthStore();
  const { unreadCount, clearUnread } = useAlertStore();
  const { connected } = useSocketStore();
  const navigate = useNavigate();
  const location = useLocation();

  const [showPhoneModal, setShowPhoneModal] = useState(false);
  const [phoneInput, setPhoneInput] = useState(user?.phone || '');
  const [smsOptIn, setSmsOptIn] = useState(user?.sms_opt_in !== 0);
  const [savingPhone, setSavingPhone] = useState(false);

  const isAdmin = user?.role === 'admin' || user?.role === 'dispatcher' || user?.role === 'staff';

  const navLinks = [];
  if (user?.role === 'dispatcher' || user?.role === 'admin') {
    navLinks.push({ to: '/dispatcher', label: 'Command' });
    navLinks.push({ to: '/dispatcher/map', label: 'Live Map' });
    navLinks.push({ to: '/cameras', label: 'Cameras & Layout' });
    navLinks.push({ to: '/simulation', label: 'Simulation', adminOnly: true });
  }
  if (user?.role === 'staff') {
    navLinks.push({ to: '/staff', label: 'Dashboard' });
    navLinks.push({ to: '/staff/map', label: 'Map' });
    navLinks.push({ to: '/cameras', label: 'Cameras & Layout' });
  }

  function handleLogout() {
    logout();
    navigate('/login');
  }

  async function savePhone() {
    if (!phoneInput.trim()) { toast.error('Phone number required'); return; }
    setSavingPhone(true);
    try {
      const { user: updated } = await authApi.updatePhone(phoneInput.trim(), smsOptIn);
      setUser(updated);
      toast.success('📱 Phone saved — you will now receive SMS alerts');
      setShowPhoneModal(false);
    } catch (err) {
      toast.error(err?.error || 'Failed to save phone');
    } finally {
      setSavingPhone(false);
    }
  }

  const hasPhone = user?.phone && user.phone.trim();

  return (
    <>
      <nav className="h-16 flex items-center px-6 border-b border-slate-800 shrink-0 z-40"
        style={{ background: 'rgba(10,13,20,0.95)', backdropFilter: 'blur(12px)' }}>

        {/* Logo */}
        <Link to="/" className="flex items-center gap-2.5 mr-8">
          <div className="w-8 h-8 rounded-lg flex items-center justify-center"
            style={{ background: 'linear-gradient(135deg, #ef4444, #b91c1c)', boxShadow: '0 0 16px rgba(239,68,68,0.3)' }}>
            <Shield size={16} className="text-white" />
          </div>
          <span className="font-bold text-white text-sm" style={{ fontFamily: 'Space Grotesk' }}>CrisisGuard</span>
          <span className="text-xs text-slate-600 hidden sm:block">v2.0</span>
        </Link>

        {/* Nav links */}
        <div className="flex items-center gap-1 flex-1">
          {navLinks.filter(l => !l.adminOnly || user?.role === 'admin').map(link => (
            <Link key={link.to} to={link.to}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                location.pathname === link.to
                  ? 'bg-red-500/20 text-red-400'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}>
              {link.label}
            </Link>
          ))}
        </div>

        {/* Right side */}
        <div className="flex items-center gap-3">
          {/* Connection status */}
          <div className="flex items-center gap-1.5">
            <div className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-emerald-400' : 'bg-red-500'}`}
              style={connected ? { boxShadow: '0 0 6px #10b981' } : {}} />
            <span className="text-xs text-slate-500 hidden sm:block">{connected ? 'Live' : 'Offline'}</span>
          </div>

          {/* SMS phone indicator — clickable to set phone */}
          <button onClick={() => setShowPhoneModal(true)}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs transition-all border ${
              hasPhone
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20'
                : 'border-orange-500/40 bg-orange-500/10 text-orange-400 hover:bg-orange-500/20 animate-pulse'
            }`}
            title={hasPhone ? `SMS enabled: ${user.phone}` : 'Click to set phone for SMS alerts'}>
            <Phone size={12} />
            <span className="hidden sm:block">{hasPhone ? 'SMS on' : 'Set phone'}</span>
          </button>

          {/* Alerts bell */}
          {unreadCount > 0 && (
            <button onClick={clearUnread}
              className="relative p-2 rounded-lg hover:bg-slate-800 text-slate-400">
              <Bell size={16} />
              <span className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-red-500 text-white text-xs flex items-center justify-center font-bold">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            </button>
          )}

          {/* User menu */}
          <div className="flex items-center gap-2 pl-3 border-l border-slate-800">
            <div className="w-7 h-7 rounded-full bg-gradient-to-br from-red-500 to-orange-600 flex items-center justify-center text-xs font-bold text-white">
              {user?.name?.charAt(0) || '?'}
            </div>
            <div className="hidden sm:block">
              <div className="text-xs font-medium text-white leading-tight">{user?.name?.split(' ')[0]}</div>
              <div className="text-xs text-slate-500 capitalize">{user?.role}</div>
            </div>
            <button onClick={handleLogout}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-500 hover:text-red-400 transition-all ml-1">
              <LogOut size={14} />
            </button>
          </div>
        </div>
      </nav>

      {/* Phone Settings Modal */}
      <AnimatePresence>
        {showPhoneModal && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
            onClick={e => e.target === e.currentTarget && setShowPhoneModal(false)}>
            <motion.div initial={{ scale: 0.9, y: 20 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.9, y: 20 }}
              className="rounded-2xl p-6 w-full max-w-sm"
              style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>

              <div className="flex items-center justify-between mb-5">
                <div className="flex items-center gap-2">
                  <Phone size={18} className="text-blue-400" />
                  <h3 className="font-bold text-white">SMS Phone Number</h3>
                </div>
                <button onClick={() => setShowPhoneModal(false)} className="text-slate-500 hover:text-white">
                  <X size={18} />
                </button>
              </div>

              <p className="text-xs text-slate-400 mb-4">
                Set your real phone number to receive SMS alerts for SOS events, broadcasts, and direct messages.
                <br /><br />
                <span className="text-orange-400">⚠️ India note:</span> Twilio Indian numbers need DLT registration to
                send to other Indian numbers. Set <code className="text-xs bg-slate-800 px-1 rounded">TWILIO_TEST_OVERRIDE_PHONE</code> in
                backend <code className="text-xs bg-slate-800 px-1 rounded">.env</code> to redirect all SMS to a test number.
              </p>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">
                    Phone Number (E.164 format)
                  </label>
                  <input
                    value={phoneInput}
                    onChange={e => setPhoneInput(e.target.value)}
                    className="crisis-input"
                    placeholder="+917739611091 or +1XXXXXXXXXX"
                  />
                  <p className="text-xs text-slate-600 mt-1">Include country code: +91 for India, +1 for US/Canada</p>
                </div>

                <label className="flex items-center gap-3 cursor-pointer">
                  <div onClick={() => setSmsOptIn(!smsOptIn)}
                    className={`w-10 h-5 rounded-full relative transition-all ${smsOptIn ? 'bg-emerald-500' : 'bg-slate-700'}`}>
                    <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${smsOptIn ? 'left-5' : 'left-0.5'}`} />
                  </div>
                  <span className="text-sm text-white">Receive SMS alerts</span>
                </label>

                <div className="flex gap-3 pt-2">
                  <button onClick={() => setShowPhoneModal(false)}
                    className="flex-1 py-2.5 rounded-xl text-sm text-slate-400 border border-slate-700 hover:bg-slate-800 transition-all">
                    Cancel
                  </button>
                  <button onClick={savePhone} disabled={savingPhone}
                    className="flex-1 py-2.5 rounded-xl text-sm font-bold text-white flex items-center justify-center gap-2 disabled:opacity-50"
                    style={{ background: 'linear-gradient(135deg, #ef4444, #b91c1c)' }}>
                    {savingPhone ? <Loader size={14} className="animate-spin" /> : <CheckCircle size={14} />}
                    Save
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
