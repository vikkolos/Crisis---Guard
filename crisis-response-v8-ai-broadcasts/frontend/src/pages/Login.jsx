import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import { Shield, AlertTriangle, Eye, EyeOff, Phone, UserPlus, LogIn } from 'lucide-react';
import { authApi } from '../utils/api';
import { useAuthStore } from '../store';
import { DEMO_ACCOUNTS } from '../utils/helpers';

export default function Login() {
  const [tab, setTab] = useState('login');
  // Login state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  // Register state
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regRoom, setRegRoom] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regShowPass, setRegShowPass] = useState(false);

  const [loading, setLoading] = useState(false);
  const { login } = useAuthStore();
  const navigate = useNavigate();

  function getDashboardRoute(role) {
    if (role === 'guest') return '/guest';
    if (role === 'staff') return '/staff';
    if (role === 'dispatcher' || role === 'admin') return '/dispatcher';
    return '/';
  }

  async function handleLogin(e) {
    e.preventDefault();
    setLoading(true);
    try {
      const { user, token } = await authApi.login(email, password);
      login(user, token);
      toast.success(`Welcome back, ${user.name}!`);
      navigate(getDashboardRoute(user.role));
    } catch (err) {
      toast.error(err?.error || 'Login failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleRegister(e) {
    e.preventDefault();
    if (!regPhone) { toast.error('Phone number is required for SMS alerts'); return; }
    setLoading(true);
    try {
      const { user, token } = await authApi.register({
        name: regName, email: regEmail, password: regPassword,
        phone: regPhone, room: regRoom || undefined, role: 'guest',
      });
      login(user, token);
      toast.success(`Welcome to CrisisGuard, ${user.name}! 📱 You'll receive SMS alerts.`);
      navigate('/guest');
    } catch (err) {
      toast.error(err?.error || 'Registration failed');
    } finally {
      setLoading(false);
    }
  }

  function quickLogin(demoEmail) {
    setEmail(demoEmail);
    setPassword('password123');
    setTab('login');
  }

  return (
    <div className="min-h-screen flex items-center justify-center relative overflow-hidden"
      style={{ background: 'radial-gradient(ellipse at 50% 0%, rgba(239,68,68,0.08) 0%, #0a0d14 60%)' }}>

      <div className="absolute inset-0 opacity-5"
        style={{ backgroundImage: 'linear-gradient(rgba(239,68,68,0.3) 1px, transparent 1px), linear-gradient(90deg, rgba(239,68,68,0.3) 1px, transparent 1px)', backgroundSize: '40px 40px' }} />

      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none">
        {[1, 2, 3].map(i => (
          <motion.div key={i} className="absolute rounded-full border border-red-500/10"
            style={{ width: i * 200, height: i * 200, top: -(i * 100), left: -(i * 100) }}
            animate={{ opacity: [0.3, 0.1, 0.3], scale: [1, 1.05, 1] }}
            transition={{ duration: 3 + i, repeat: Infinity, delay: i * 0.5 }} />
        ))}
      </div>

      <motion.div initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}
        className="w-full max-w-md relative z-10 px-4">

        <div className="text-center mb-8">
          <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 200 }}
            className="w-16 h-16 mx-auto mb-4 rounded-2xl flex items-center justify-center"
            style={{ background: 'linear-gradient(135deg, #ef4444, #b91c1c)', boxShadow: '0 0 40px rgba(239,68,68,0.3)' }}>
            <Shield size={32} className="text-white" />
          </motion.div>
          <h1 className="text-3xl font-bold text-white" style={{ fontFamily: 'Space Grotesk' }}>CrisisGuard</h1>
          <p className="text-slate-400 mt-1 text-sm">Rapid Emergency Response System</p>
        </div>

        <div className="glass rounded-2xl p-8">
          {/* Tab switcher */}
          <div className="flex mb-6 rounded-xl overflow-hidden" style={{ background: '#0f172a', border: '1px solid #1e2d45' }}>
            {[['login', <LogIn size={14} />, 'Sign In'], ['register', <UserPlus size={14} />, 'Register']].map(([t, icon, label]) => (
              <button key={t} onClick={() => setTab(t)}
                className="flex-1 flex items-center justify-center gap-2 py-2.5 text-sm font-medium transition-all"
                style={{
                  background: tab === t ? 'linear-gradient(135deg, #ef4444, #b91c1c)' : 'transparent',
                  color: tab === t ? 'white' : '#64748b',
                }}>
                {icon} {label}
              </button>
            ))}
          </div>

          <AnimatePresence mode="wait">
            {tab === 'login' ? (
              <motion.form key="login" initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 10 }}
                onSubmit={handleLogin} className="space-y-5">
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Email</label>
                  <input type="email" value={email} onChange={e => setEmail(e.target.value)}
                    className="crisis-input" placeholder="your@email.com" required />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Password</label>
                  <div className="relative">
                    <input type={showPass ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)}
                      className="crisis-input pr-10" placeholder="••••••••" required />
                    <button type="button" onClick={() => setShowPass(!showPass)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white">
                      {showPass ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
                <motion.button type="submit" disabled={loading}
                  whileHover={{ scale: 1.01 }} whileTap={{ scale: 0.99 }}
                  className="w-full py-3 rounded-xl font-semibold text-white transition-all disabled:opacity-50"
                  style={{ background: loading ? '#374151' : 'linear-gradient(135deg, #ef4444, #b91c1c)', boxShadow: loading ? 'none' : '0 4px 20px rgba(239,68,68,0.3)' }}>
                  {loading ? 'Authenticating...' : 'Access System'}
                </motion.button>
              </motion.form>
            ) : (
              <motion.form key="register" initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -10 }}
                onSubmit={handleRegister} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Full Name</label>
                  <input type="text" value={regName} onChange={e => setRegName(e.target.value)}
                    className="crisis-input" placeholder="John Doe" required />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Email</label>
                  <input type="email" value={regEmail} onChange={e => setRegEmail(e.target.value)}
                    className="crisis-input" placeholder="your@email.com" required />
                </div>
                {/* PHONE — highlighted as required for SMS */}
                <div>
                  <label className="block text-xs font-medium mb-2 uppercase tracking-wider flex items-center gap-1.5" style={{ color: '#f97316' }}>
                    <Phone size={12} /> Phone Number <span className="text-red-400">*</span>
                    <span className="text-slate-500 normal-case text-xs font-normal">(for SMS alerts)</span>
                  </label>
                  <input type="tel" value={regPhone} onChange={e => setRegPhone(e.target.value)}
                    className="crisis-input" placeholder="+91 9876543210" required
                    style={{ borderColor: regPhone ? '#1e2d45' : 'rgba(249,115,22,0.4)' }} />
                  <p className="text-xs text-slate-500 mt-1">International format · You'll get SMS on emergencies</p>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Room Number <span className="text-slate-600">(optional)</span></label>
                  <input type="text" value={regRoom} onChange={e => setRegRoom(e.target.value)}
                    className="crisis-input" placeholder="e.g. 208" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Password</label>
                  <div className="relative">
                    <input type={regShowPass ? 'text' : 'password'} value={regPassword} onChange={e => setRegPassword(e.target.value)}
                      className="crisis-input pr-10" placeholder="Min 8 characters" required minLength={6} />
                    <button type="button" onClick={() => setRegShowPass(!regShowPass)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white">
                      {regShowPass ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
                <motion.button type="submit" disabled={loading}
                  whileHover={{ scale: 1.01 }} whileTap={{ scale: 0.99 }}
                  className="w-full py-3 rounded-xl font-semibold text-white transition-all disabled:opacity-50"
                  style={{ background: loading ? '#374151' : 'linear-gradient(135deg, #ef4444, #b91c1c)', boxShadow: loading ? 'none' : '0 4px 20px rgba(239,68,68,0.3)' }}>
                  {loading ? 'Creating account...' : 'Create Account & Enable SMS'}
                </motion.button>
              </motion.form>
            )}
          </AnimatePresence>

          {tab === 'login' && (
            <div className="mt-6 pt-6 border-t border-slate-700">
              <p className="text-xs text-slate-500 mb-3 flex items-center gap-1">
                <AlertTriangle size={12} /> Demo Accounts (password: password123)
              </p>
              <div className="grid grid-cols-2 gap-2">
                {DEMO_ACCOUNTS.map(account => (
                  <button key={account.email} onClick={() => quickLogin(account.email)}
                    className="text-left p-3 rounded-xl border border-slate-700 hover:border-slate-500 hover:bg-slate-800/50 transition-all group">
                    <div className="text-xs font-semibold text-white group-hover:text-red-400 transition-colors">{account.label}</div>
                    <div className="text-xs text-slate-500 mt-0.5 leading-tight">{account.desc}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <p className="text-center text-xs text-slate-600 mt-4">
          🏨 Grand Horizon Hotel Emergency System v2.0 · SMS-enabled
        </p>
      </motion.div>
    </div>
  );
}
