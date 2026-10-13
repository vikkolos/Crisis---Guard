import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import { Radio, Send, Users, Clock, CheckCircle, AlertTriangle, MessageSquare, MapPin, Flame } from 'lucide-react';
import { alertApi } from '../../utils/api';
import { useAuthStore } from '../../store';
import { timeAgo } from '../../utils/helpers';

const SEVERITY_OPTIONS = [
  { value: 'low',      label: 'Low',      color: '#64748b', emoji: 'ℹ️' },
  { value: 'medium',   label: 'Medium',   color: '#f59e0b', emoji: '⚠️' },
  { value: 'high',     label: 'High',     color: '#f97316', emoji: '🔶' },
  { value: 'critical', label: 'Critical', color: '#ef4444', emoji: '🚨' },
];

const ROLE_OPTIONS = [
  { value: 'guest',      label: 'Guests',      icon: '🛎️' },
  { value: 'staff',      label: 'Staff',        icon: '👷' },
  { value: 'dispatcher', label: 'Dispatchers', icon: '📡' },
  { value: 'admin',      label: 'Admins',       icon: '🔑' },
];

// Emergency types for broadcast context
const EMERGENCY_TYPE_OPTIONS = [
  { value: 'fire',       label: 'Fire',       emoji: '🔥' },
  { value: 'smoke',      label: 'Smoke',      emoji: '💨' },
  { value: 'flood',      label: 'Flood',      emoji: '🌊' },
  { value: 'security',   label: 'Security',   emoji: '🚨' },
  { value: 'medical',    label: 'Medical',    emoji: '🏥' },
  { value: 'earthquake', label: 'Earthquake', emoji: '🌍' },
  { value: 'gas_leak',   label: 'Gas Leak',   emoji: '⚠️' },
  { value: 'other',      label: 'Other',      emoji: '🔔' },
];

export default function BroadcastPanel() {
  const { user } = useAuthStore();
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [severity, setSeverity] = useState('medium');
  const [targetRoles, setTargetRoles] = useState(['guest', 'staff', 'dispatcher', 'admin']);
  // NEW: emergency context fields
  const [emergencyType, setEmergencyType] = useState('fire');
  const [emergencyLocation, setEmergencyLocation] = useState('');
  const [sending, setSending] = useState(false);
  const [history, setHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [showConfirm, setShowConfirm] = useState(false);

  useEffect(() => { loadHistory(); }, []);

  async function loadHistory() {
    try {
      const data = await alertApi.broadcastHistory();
      setHistory(data.broadcasts || []);
    } catch { }
    finally { setLoadingHistory(false); }
  }

  function toggleRole(role) {
    setTargetRoles(prev =>
      prev.includes(role) ? prev.filter(r => r !== role) : [...prev, role]
    );
  }

  async function handleBroadcast() {
    if (!title.trim()) { toast.error('Title is required'); return; }
    if (!emergencyLocation.trim()) { toast.error('Emergency location is required'); return; }
    if (targetRoles.length === 0) { toast.error('Select at least one recipient group'); return; }
    setSending(true);
    setShowConfirm(false);
    try {
      await alertApi.broadcast({
        title,
        message,
        severity,
        target_roles: targetRoles,
        // NEW fields sent in broadcast payload
        emergency_type: emergencyType,
        emergency_location: emergencyLocation,
      });
      toast.success(`📡 Broadcast sent! SMS dispatching to all recipients.`);
      setTitle('');
      setMessage('');
      setEmergencyLocation('');
      setSeverity('medium');
      setEmergencyType('fire');
      loadHistory();
    } catch (err) {
      toast.error(err?.error || 'Broadcast failed');
    } finally {
      setSending(false);
    }
  }

  const selectedSeverity = SEVERITY_OPTIONS.find(s => s.value === severity);
  const selectedEmType = EMERGENCY_TYPE_OPTIONS.find(e => e.value === emergencyType);

  return (
    <div className="h-full overflow-y-auto p-4 space-y-4">
      {/* Header */}
      <div className="flex items-center gap-3 pb-3 border-b border-slate-800">
        <div className="w-10 h-10 rounded-xl flex items-center justify-center"
          style={{ background: 'rgba(239,68,68,0.15)', border: '1px solid rgba(239,68,68,0.3)' }}>
          <Radio size={18} className="text-red-400" />
        </div>
        <div>
          <h2 className="font-bold text-white text-sm" style={{ fontFamily: 'Space Grotesk' }}>Mass Broadcast</h2>
          <p className="text-xs text-slate-500">Send SMS + in-app alert · guests get AI evacuation instructions</p>
        </div>
      </div>

      {/* Compose */}
      <div className="rounded-xl p-4 space-y-4" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>

        {/* Emergency Type — NEW */}
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider flex items-center gap-1.5">
            <Flame size={11} className="text-orange-400" /> Emergency Type <span className="text-red-400">*</span>
          </label>
          <div className="grid grid-cols-4 gap-1.5">
            {EMERGENCY_TYPE_OPTIONS.map(opt => (
              <button key={opt.value} onClick={() => setEmergencyType(opt.value)}
                className="py-2 rounded-lg text-center text-xs font-medium transition-all"
                style={{
                  background: emergencyType === opt.value ? 'rgba(239,68,68,0.2)' : '#0f172a',
                  border: `1px solid ${emergencyType === opt.value ? '#ef4444' : '#1e2d45'}`,
                  color: emergencyType === opt.value ? '#f87171' : '#64748b',
                }}>
                <div className="text-base mb-0.5">{opt.emoji}</div>
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Emergency Location — NEW */}
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider flex items-center gap-1.5">
            <MapPin size={11} className="text-red-400" /> Incident Location <span className="text-red-400">*</span>
          </label>
          <input
            value={emergencyLocation} onChange={e => setEmergencyLocation(e.target.value)}
            className="crisis-input"
            placeholder="e.g. East Wing Kitchen, Floor 2 — Room 201 corridor"
            maxLength={120}
          />
          <p className="text-xs text-slate-600 mt-1">
            💡 Be specific — AI uses this to give guests personalized escape routes away from the incident
          </p>
        </div>

        {/* Title */}
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Alert Title *</label>
          <input
            value={title} onChange={e => setTitle(e.target.value)}
            className="crisis-input" placeholder="e.g. 🔥 Fire Alert — East Wing — Evacuate Now"
            maxLength={100}
          />
          <div className="text-right text-xs text-slate-600 mt-1">{title.length}/100</div>
        </div>

        {/* Message */}
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Additional Details <span className="text-slate-600">(optional)</span></label>
          <textarea
            value={message} onChange={e => setMessage(e.target.value)}
            className="crisis-input resize-none" rows={2}
            placeholder="Extra context for guests — exits to use, areas to avoid…"
            maxLength={250}
          />
          <div className="text-right text-xs text-slate-600 mt-1">{message.length}/250</div>
        </div>

        {/* Severity */}
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Severity Level</label>
          <div className="grid grid-cols-4 gap-2">
            {SEVERITY_OPTIONS.map(opt => (
              <button key={opt.value} onClick={() => setSeverity(opt.value)}
                className="py-2 rounded-lg text-center text-xs font-medium transition-all"
                style={{
                  background: severity === opt.value ? `${opt.color}25` : '#0f172a',
                  border: `1px solid ${severity === opt.value ? opt.color : '#1e2d45'}`,
                  color: severity === opt.value ? opt.color : '#64748b',
                }}>
                <div className="text-base mb-0.5">{opt.emoji}</div>
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Target roles */}
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-2 uppercase tracking-wider">Send To</label>
          <div className="grid grid-cols-2 gap-2">
            {ROLE_OPTIONS.map(role => (
              <button key={role.value} onClick={() => toggleRole(role.value)}
                className="py-2.5 px-3 rounded-lg flex items-center gap-2 text-xs font-medium transition-all"
                style={{
                  background: targetRoles.includes(role.value) ? 'rgba(59,130,246,0.15)' : '#0f172a',
                  border: `1px solid ${targetRoles.includes(role.value) ? '#3b82f6' : '#1e2d45'}`,
                  color: targetRoles.includes(role.value) ? '#60a5fa' : '#64748b',
                }}>
                <span>{role.icon}</span>
                <span>{role.label}</span>
                {targetRoles.includes(role.value) && <CheckCircle size={12} className="ml-auto" />}
              </button>
            ))}
          </div>
        </div>

        {/* AI Notice */}
        <div className="rounded-lg px-3 py-2.5 flex items-start gap-2"
          style={{ background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.2)' }}>
          <span className="text-base">🤖</span>
          <div>
            <p className="text-xs font-medium text-emerald-400">AI Evacuation Instructions Enabled</p>
            <p className="text-xs text-slate-500 mt-0.5">
              Guests will see a button to request personalized evacuation steps based on their room number, the {selectedEmType?.label.toLowerCase()} location at <em>{emergencyLocation || '…'}</em>, and the uploaded floor plan.
            </p>
          </div>
        </div>

        {/* Preview */}
        {title && (
          <div className="rounded-xl p-3 text-xs" style={{ background: '#0f172a', border: '1px solid #1e2d45' }}>
            <div className="text-slate-500 mb-2 flex items-center gap-1"><MessageSquare size={10} /> SMS Preview</div>
            <div className="text-slate-300 font-mono text-xs whitespace-pre-wrap">
              {`${selectedSeverity?.emoji} CRISISGUARD BROADCAST\n${title}${message ? `\n${message}` : ''}\nType: ${selectedEmType?.emoji} ${emergencyType.toUpperCase()} at ${emergencyLocation || '[location]'}\nFollow all staff instructions. Open app for your evacuation route.`}
            </div>
          </div>
        )}

        {/* Send button */}
        <motion.button
          onClick={() => setShowConfirm(true)}
          disabled={sending || !title.trim() || !emergencyLocation.trim() || targetRoles.length === 0}
          whileHover={{ scale: 1.01 }} whileTap={{ scale: 0.99 }}
          className="w-full py-3 rounded-xl font-bold text-white flex items-center justify-center gap-2 disabled:opacity-40 transition-all"
          style={{
            background: sending ? '#374151' : 'linear-gradient(135deg, #ef4444, #b91c1c)',
            boxShadow: sending ? 'none' : '0 4px 20px rgba(239,68,68,0.3)',
          }}>
          {sending ? (
            <><div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Sending…</>
          ) : (
            <><Radio size={16} /> Broadcast + Send SMS</>
          )}
        </motion.button>
      </div>

      {/* Confirm dialog */}
      <AnimatePresence>
        {showConfirm && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
            <motion.div initial={{ scale: 0.9 }} animate={{ scale: 1 }} exit={{ scale: 0.9 }}
              className="rounded-2xl p-6 w-full max-w-sm"
              style={{ background: '#1a2235', border: '1px solid rgba(239,68,68,0.4)' }}>
              <div className="flex items-center gap-3 mb-4">
                <AlertTriangle size={24} className="text-red-400" />
                <h3 className="font-bold text-white">Confirm Broadcast</h3>
              </div>
              <p className="text-sm text-slate-400 mb-2">
                This will send an SMS to <strong className="text-white">all {targetRoles.join(', ')}</strong> users.
              </p>
              <div className="rounded-lg p-2.5 mb-4" style={{ background: '#0f172a', border: '1px solid #1e2d45' }}>
                <p className="text-xs text-slate-400">{selectedEmType?.emoji} <strong className="text-white">{emergencyType.toUpperCase()}</strong> at <strong className="text-orange-300">{emergencyLocation}</strong></p>
                <p className="text-xs text-slate-500 mt-0.5">Guests will be able to request AI evacuation instructions for their room</p>
              </div>
              <div className="flex gap-3">
                <button onClick={() => setShowConfirm(false)}
                  className="flex-1 py-2.5 rounded-xl text-sm text-slate-400 border border-slate-700 hover:bg-slate-800">
                  Cancel
                </button>
                <button onClick={handleBroadcast}
                  className="flex-1 py-2.5 rounded-xl text-sm font-bold text-white"
                  style={{ background: 'linear-gradient(135deg, #ef4444, #b91c1c)' }}>
                  Send Now
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* History */}
      <div>
        <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">Recent Broadcasts</h3>
        {loadingHistory ? (
          <div className="text-xs text-slate-500 text-center py-4">Loading…</div>
        ) : history.length === 0 ? (
          <div className="text-xs text-slate-500 text-center py-6 rounded-xl" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
            No broadcasts yet
          </div>
        ) : (
          <div className="space-y-2">
            {history.map(b => {
              const sev = SEVERITY_OPTIONS.find(s => s.value === b.severity);
              const roles = (() => { try { return JSON.parse(b.target_roles); } catch { return []; } })();
              return (
                <div key={b.id} className="rounded-xl p-3" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
                  <div className="flex items-start gap-2">
                    <span className="text-base">{sev?.emoji}</span>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-white truncate">{b.title}</div>
                      {b.message && <div className="text-xs text-slate-500 mt-0.5 truncate">{b.message}</div>}
                      <div className="flex items-center gap-3 mt-1.5">
                        <span className="text-xs text-slate-500 flex items-center gap-1">
                          <Clock size={10} /> {timeAgo(b.created_at)}
                        </span>
                        <span className="text-xs text-slate-500 flex items-center gap-1">
                          <Users size={10} /> {roles.join(', ')}
                        </span>
                        {b.sms_sent ? (
                          <span className="text-xs text-emerald-400 flex items-center gap-1">
                            <CheckCircle size={10} /> {b.sms_count} SMS sent
                          </span>
                        ) : (
                          <span className="text-xs text-yellow-500">SMS pending</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
