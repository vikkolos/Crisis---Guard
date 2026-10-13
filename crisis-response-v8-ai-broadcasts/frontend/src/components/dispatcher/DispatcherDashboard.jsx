import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import { Activity, Users, AlertTriangle, CheckCircle, Clock, Radio, Zap, Navigation, Phone, Send, Map } from 'lucide-react';
import { alertApi, authApi } from '../../utils/api';
import { useAlertStore, useAuthStore, useSocketStore } from '../../store';
import AlertCard from '../common/AlertCard';
import AlertDetail from '../common/AlertDetail';
import StatCard from '../common/StatCard';
import BroadcastPanel from './BroadcastPanel';
import EvacuationServicePanel from '../evacuation/EvacuationServicePanel';
import { timeAgo, getAlertIcon, SEVERITY_CONFIG, STATUS_CONFIG, TYPE_LABELS } from '../../utils/helpers';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts';

const FILTERS = ['all', 'active', 'acknowledged', 'responding', 'resolved'];
const PIE_COLORS = ['#ef4444', '#f59e0b', '#3b82f6', '#10b981'];

export default function DispatcherDashboard() {
  const { user } = useAuthStore();
  const { alerts, setAlerts } = useAlertStore();
  const { socket } = useSocketStore();
  const [filter, setFilter] = useState('active');
  const [activeAlertId, setActiveAlertId] = useState(null);
  const [stats, setStats] = useState(null);
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [activeTab, setActiveTab] = useState('alerts');
  const [allUsers, setAllUsers] = useState([]);
  const [chatTarget, setChatTarget] = useState(null); // null = broadcast to all, user obj = DM
  const chatEndRef = useRef(null);

  useEffect(() => { load(); }, []);

  useEffect(() => {
    if (!socket) return;

    socket.on('alert:message', (msg) => {
      setChatMessages(prev => [...prev, {
        ...msg,
        senderName: msg.senderName || msg.sender || msg.role || 'Unknown',
      }]);
    });

    socket.on('guest:sos', (data) => {
      const who = data.name ? `${data.name} (Room ${data.room || '?'})` : 'Guest';
      const locInfo = data.lat && data.lng ? ` · GPS attached` : '';
      toast.error(
        <div>
          <div className="font-bold">🆘 SOS — {who}</div>
          <div className="text-xs opacity-80">Type: {(data.type || 'emergency').toUpperCase()}{locInfo}</div>
          {data.lat && data.lng && (
            <a href={`https://maps.google.com/?q=${data.lat},${data.lng}`} target="_blank" rel="noreferrer"
              className="text-xs text-blue-300 underline">Open map →</a>
          )}
        </div>,
        { duration: 15000, style: { background: '#1a0000', border: '2px solid #ef4444', color: '#fca5a5' } }
      );
    });

    return () => { socket.off('alert:message'); socket.off('guest:sos'); };
  }, [socket]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages]);

  async function load() {
    try {
      const [alertData, statsData, usersData] = await Promise.all([
        alertApi.list({ limit: 100 }),
        alertApi.stats(),
        authApi.users(),
      ]);
      setAlerts(alertData.alerts);
      setStats(statsData);
      setAllUsers(usersData.users || []);
    } catch { toast.error('Failed to load'); }
  }

  function sendChat() {
    if (!chatInput.trim() || !socket) return;
    socket.emit('alert:message', {
      message: chatInput,
      sender: user?.name,        // legacy field
      senderName: user?.name,    // new field
      toUserId: chatTarget?.id || null,
      alertTitle: chatTarget ? null : (activeAlertId ? alerts.find(a => a.id === activeAlertId)?.title : null),
    });
    setChatInput('');
  }

  const filtered = filter === 'all' ? alerts : alerts.filter(a => a.status === filter);
  const criticalActive = alerts.filter(a => a.severity === 'critical' && a.status === 'active');
  const sosAlerts = alerts.filter(a => { try { return JSON.parse(a.metadata || '{}').sos; } catch { return false; } });

  const typeChartData = stats?.byType?.map(t => ({ name: TYPE_LABELS[t.type] || t.type, value: Number(t.count) })) || [];
  const severityData = stats?.bySeverity?.map((s, i) => ({ name: s.severity, value: Number(s.count), fill: PIE_COLORS[i] || '#64748b' })) || [];

  const tabs = [
    { id: 'alerts',     label: 'Alerts',    icon: <AlertTriangle size={14} /> },
    { id: 'analytics',  label: 'Analytics', icon: <Activity size={14} /> },
    { id: 'chat',       label: 'Team Chat', icon: <Zap size={14} /> },
    { id: 'broadcast',  label: 'Broadcast', icon: <Radio size={14} />, dot: true },
    { id: 'evacuation', label: 'Evacuation Map', icon: <Map size={14} />, dot: false },
  ];

  return (
    <div className="flex h-full overflow-hidden" style={{ height: 'calc(100vh - 64px)' }}>

      {/* ── Sidebar ─────────────────────────────────────────────────── */}
      <div className="w-72 shrink-0 border-r border-slate-800 flex flex-col overflow-hidden">
        <div className="p-4 border-b border-slate-800">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-bold text-white text-sm" style={{ fontFamily: 'Space Grotesk' }}>🚨 Active Crises</h2>
            <span className="text-xs bg-red-500/20 text-red-400 px-2 py-0.5 rounded-full">{criticalActive.length} critical</span>
          </div>
          <div className="flex gap-1 flex-wrap">
            {FILTERS.map(f => (
              <button key={f} onClick={() => setFilter(f)}
                className={`text-xs px-2 py-1 rounded-md transition-all capitalize ${filter === f ? 'bg-red-500/20 text-red-400' : 'text-slate-500 hover:text-white'}`}>
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {filtered.length === 0 ? (
            <div className="text-center py-8">
              <CheckCircle size={32} className="text-emerald-500/30 mx-auto mb-2" />
              <p className="text-xs text-slate-500">All clear</p>
            </div>
          ) : filtered.map(alert => {
            const hasSOS = (() => { try { return JSON.parse(alert.metadata || '{}').sos; } catch { return false; } })();
            const hasGps = alert.device_lat && alert.device_lng;
            return (
              <button key={alert.id}
                onClick={() => { setActiveAlertId(alert.id); setActiveTab('alerts'); }}
                className={`w-full text-left rounded-xl p-3 transition-all border ${activeAlertId === alert.id ? 'border-red-500/40 bg-red-500/5' : 'border-slate-700/50 hover:border-slate-600'}`}
                style={{ background: activeAlertId === alert.id ? 'rgba(239,68,68,0.05)' : '#12192b' }}>
                <div className="flex items-start gap-2">
                  <span className="text-base mt-0.5">{getAlertIcon(alert.type)}</span>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-semibold text-white truncate">{alert.title}</div>
                    <div className="text-xs text-slate-500 truncate mt-0.5">{alert.location}</div>
                    <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                      <span className="text-xs px-1.5 py-0.5 rounded-md"
                        style={{ background: `${SEVERITY_CONFIG[alert.severity]?.color}20`, color: SEVERITY_CONFIG[alert.severity]?.color }}>
                        {alert.severity}
                      </span>
                      {hasSOS && <span className="text-xs text-red-400 font-bold">SOS</span>}
                      {hasGps && <span className="text-xs text-emerald-400 flex items-center gap-0.5"><Navigation size={9} />GPS</span>}
                      <span className="text-xs text-slate-600">{timeAgo(alert.created_at)}</span>
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* SOS GPS quick links */}
        {sosAlerts.filter(a => a.device_lat).length > 0 && (
          <div className="p-3 border-t border-slate-800">
            <p className="text-xs font-semibold text-emerald-400 mb-2 flex items-center gap-1">
              <Navigation size={11} /> SOS + GPS
            </p>
            {sosAlerts.filter(a => a.device_lat).slice(0, 3).map(a => (
              <a key={a.id} href={`https://maps.google.com/?q=${a.device_lat},${a.device_lng}`}
                target="_blank" rel="noreferrer"
                className="block text-xs text-blue-400 hover:text-blue-300 mb-1 truncate">
                🗺 {a.triggered_by_name || 'Guest'} →
              </a>
            ))}
          </div>
        )}
      </div>

      {/* ── Main ────────────────────────────────────────────────────── */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Tabs */}
        <div className="flex border-b border-slate-800 px-4">
          {tabs.map(tab => (
            <button key={tab.id} onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-3 text-xs font-medium border-b-2 transition-all relative ${
                activeTab === tab.id ? 'border-red-500 text-red-400' : 'border-transparent text-slate-500 hover:text-white'
              }`}>
              {tab.icon} {tab.label}
              {tab.dot && <span className="absolute top-2 right-1 w-1.5 h-1.5 rounded-full bg-red-500" />}
            </button>
          ))}
          <div className="ml-auto flex items-center py-2">
            <button onClick={load} className="text-xs text-slate-500 hover:text-white px-3 py-1.5 rounded-lg border border-slate-700 hover:border-slate-500 transition-all">
              Refresh
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-hidden">

          {/* ALERTS TAB */}
          {activeTab === 'alerts' && (
            <div className="h-full overflow-y-auto">
              {activeAlertId ? (
                <AlertDetail alertId={activeAlertId} onClose={() => setActiveAlertId(null)} />
              ) : (
                <div className="flex flex-col items-center justify-center h-full text-center">
                  <AlertTriangle size={48} className="text-slate-700 mb-3" />
                  <p className="text-slate-500 text-sm">Select an alert from the sidebar</p>
                  <p className="text-slate-600 text-xs mt-1">Click any alert to view details, GPS location & respond</p>
                </div>
              )}
            </div>
          )}

          {/* ANALYTICS TAB */}
          {activeTab === 'analytics' && (
            <div className="overflow-y-auto h-full p-4 space-y-4">
              <div className="grid grid-cols-4 gap-3">
                <StatCard label="Total Alerts" value={stats?.total || 0} icon={<AlertTriangle size={16} />} color="#ef4444" />
                <StatCard label="Active" value={stats?.active || 0} icon={<Activity size={16} />} color="#f97316" />
                <StatCard label="Critical" value={stats?.critical || 0} icon={<Zap size={16} />} color="#ef4444" />
                <StatCard label="Resolved" value={stats?.resolved || 0} icon={<CheckCircle size={16} />} color="#10b981" />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="rounded-xl p-4" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
                  <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-4">Alerts by Type</h3>
                  <ResponsiveContainer width="100%" height={180}>
                    <BarChart data={typeChartData}>
                      <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#64748b' }} />
                      <YAxis tick={{ fontSize: 10, fill: '#64748b' }} />
                      <Tooltip contentStyle={{ background: '#1a2235', border: '1px solid #1e2d45', borderRadius: 8, fontSize: 12 }} />
                      <Bar dataKey="value" fill="#ef4444" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="rounded-xl p-4" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
                  <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-4">By Severity</h3>
                  <ResponsiveContainer width="100%" height={180}>
                    <PieChart>
                      <Pie data={severityData} cx="50%" cy="50%" innerRadius={40} outerRadius={70} dataKey="value">
                        {severityData.map((entry, i) => <Cell key={i} fill={entry.fill} />)}
                      </Pie>
                      <Tooltip contentStyle={{ background: '#1a2235', border: '1px solid #1e2d45', borderRadius: 8, fontSize: 12 }}
                        formatter={(v, n) => [v, n]} />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="flex flex-wrap gap-2 justify-center mt-2">
                    {severityData.map(s => (
                      <span key={s.name} className="text-xs flex items-center gap-1">
                        <span className="w-2 h-2 rounded-full inline-block" style={{ background: s.fill }} />
                        <span className="text-slate-400">{s.name}: {s.value}</span>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
              {/* GPS SOS tracker */}
              <div className="rounded-xl p-4" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
                <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                  <Navigation size={12} className="text-emerald-400" /> GPS-Tracked SOS Alerts
                </h3>
                {sosAlerts.length === 0 ? (
                  <p className="text-xs text-slate-500">No SOS alerts yet</p>
                ) : sosAlerts.slice(0, 8).map(a => (
                  <div key={a.id} className="flex items-center gap-3 py-2 border-b border-slate-800 last:border-0">
                    <span className="text-base">🆘</span>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-medium text-white truncate">{a.title}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {a.resolved_address
                          ? `📍 ${a.resolved_address.substring(0, 55)}…`
                          : a.device_lat
                          ? `📍 ${Number(a.device_lat).toFixed(5)}, ${Number(a.device_lng).toFixed(5)} ±${Math.round(a.device_accuracy || 0)}m`
                          : '📍 No GPS'}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <span className="text-xs text-slate-600">{timeAgo(a.created_at)}</span>
                      {a.device_lat && (
                        <a href={`https://maps.google.com/?q=${a.device_lat},${a.device_lng}`}
                          target="_blank" rel="noreferrer" className="text-xs text-blue-400 hover:text-blue-300">
                          Map →
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {/* Team directory */}
              <div className="rounded-xl p-4" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
                <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                  <Users size={12} /> Team Directory
                </h3>
                <div className="space-y-2">
                  {allUsers.filter(u => u.id !== user?.id).slice(0, 8).map(u => (
                    <div key={u.id} className="flex items-center justify-between py-1.5">
                      <div className="flex items-center gap-2">
                        <div className="w-7 h-7 rounded-full bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center text-xs font-bold text-white">
                          {(u.name || '?').charAt(0)}
                        </div>
                        <div>
                          <div className="text-xs font-medium text-white">{u.name}</div>
                          <div className="text-xs text-slate-500 capitalize">{u.role}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {u.phone && <span className="text-xs text-slate-500 flex items-center gap-1"><Phone size={9} />{u.phone}</span>}
                        <button onClick={() => { setChatTarget(u); setActiveTab('chat'); }}
                          className="text-xs px-2 py-1 rounded-lg bg-blue-500/10 text-blue-400 hover:bg-blue-500/20 transition-all">
                          Message
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* CHAT TAB */}
          {activeTab === 'chat' && (
            <div className="flex h-full">
              {/* User list sidebar */}
              <div className="w-44 border-r border-slate-800 flex flex-col overflow-hidden shrink-0">
                <div className="p-3 border-b border-slate-800">
                  <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">To</p>
                </div>
                <div className="flex-1 overflow-y-auto p-2 space-y-1">
                  <button onClick={() => setChatTarget(null)}
                    className={`w-full text-left rounded-lg p-2 text-xs transition-all ${!chatTarget ? 'bg-blue-500/20 text-blue-400' : 'text-slate-400 hover:bg-slate-800'}`}>
                    📢 All Team
                    <div className="text-slate-500 text-xs">Broadcast</div>
                  </button>
                  {allUsers.filter(u => u.id !== user?.id).map(u => (
                    <button key={u.id} onClick={() => setChatTarget(u)}
                      className={`w-full text-left rounded-lg p-2 text-xs transition-all ${chatTarget?.id === u.id ? 'bg-blue-500/20 text-blue-400' : 'text-slate-400 hover:bg-slate-800'}`}>
                      <div className="font-medium text-white truncate">{u.name}</div>
                      <div className="text-slate-500 capitalize">{u.role}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Messages */}
              <div className="flex-1 flex flex-col overflow-hidden">
                <div className="p-3 border-b border-slate-800 flex items-center gap-2">
                  <span className="text-xs text-slate-400">
                    {chatTarget
                      ? <><span className="text-white font-medium">{chatTarget.name}</span> <span className="text-slate-600">— DM · SMS notification will be sent</span></>
                      : <span className="text-slate-400">All Team — broadcast message</span>
                    }
                  </span>
                </div>
                <div className="flex-1 overflow-y-auto p-4 space-y-3">
                  {chatMessages.length === 0 ? (
                    <div className="text-center py-12">
                      <Zap size={32} className="text-slate-700 mx-auto mb-2" />
                      <p className="text-xs text-slate-500">No messages yet. Start coordinating.</p>
                    </div>
                  ) : chatMessages.map((msg, i) => {
                    const isMe = msg.userId === user?.id;
                    // Filter by current chat target
                    const isVisible = !chatTarget ||
                      (msg.toUserId === chatTarget.id && msg.userId === user?.id) ||
                      (msg.userId === chatTarget.id && (!msg.toUserId || msg.toUserId === user?.id)) ||
                      (!msg.toUserId); // broadcast
                    if (!isVisible) return null;
                    return (
                      <div key={i} className={`flex gap-2 ${isMe ? 'justify-end' : 'justify-start'}`}>
                        {!isMe && (
                          <div className="w-6 h-6 rounded-full bg-gradient-to-br from-red-500 to-orange-600 flex items-center justify-center text-xs font-bold text-white shrink-0 mt-1">
                            {(msg.senderName || '?').charAt(0)}
                          </div>
                        )}
                        <div className={`rounded-xl px-3 py-2 max-w-xs ${isMe ? 'bg-blue-600/20 border border-blue-500/30' : ''}`}
                          style={isMe ? {} : { background: '#1a2235', border: '1px solid #1e2d45' }}>
                          {!isMe && (
                            <div className="text-xs font-semibold mb-0.5" style={{ color: '#60a5fa' }}>
                              {msg.senderName || msg.sender || 'Unknown'}
                            </div>
                          )}
                          <div className="text-sm text-white">{msg.message}</div>
                          <div className="text-xs text-slate-500 mt-1">
                            {msg.timestamp ? new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  <div ref={chatEndRef} />
                </div>
                <div className="p-4 border-t border-slate-800 flex gap-2">
                  <input value={chatInput} onChange={e => setChatInput(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && sendChat()}
                    className="crisis-input flex-1" placeholder={chatTarget ? `Message ${chatTarget.name}…` : 'Broadcast to all team…'} />
                  <button onClick={sendChat}
                    className="px-4 py-2 rounded-xl text-white flex items-center gap-1.5 text-sm font-medium"
                    style={{ background: 'linear-gradient(135deg, #ef4444, #b91c1c)' }}>
                    <Send size={14} /> Send
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* BROADCAST TAB */}
          {activeTab === 'broadcast' && <BroadcastPanel />}

          {/* EVACUATION MAP TAB */}
          {activeTab === 'evacuation' && (
            <div className="h-full overflow-hidden">
              <EvacuationServicePanel />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
