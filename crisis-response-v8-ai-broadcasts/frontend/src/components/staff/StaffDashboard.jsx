import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import toast from 'react-hot-toast';
import { CheckCircle, MapPin, Clock, Filter } from 'lucide-react';
import { alertApi } from '../../utils/api';
import { useAlertStore, useAuthStore } from '../../store';
import AlertCard from '../common/AlertCard';
import AlertDetail from '../common/AlertDetail';
import StatCard from '../common/StatCard';
import EvacuationNavigator from '../evacuation/EvacuationNavigator';

const FILTERS = ['all', 'active', 'acknowledged', 'responding', 'resolved'];

export default function StaffDashboard() {
  const { user } = useAuthStore();
  const { alerts, setAlerts } = useAlertStore();
  const [filter, setFilter] = useState('active');
  const [activeAlertId, setActiveAlertId] = useState(null);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    load();
  }, []);

  async function load() {
    setLoading(true);
    try {
      const [alertData, statsData] = await Promise.all([
        alertApi.list({ limit: 50 }),
        alertApi.stats(),
      ]);
      setAlerts(alertData.alerts);
      setStats(statsData);
    } catch { toast.error('Failed to load data'); }
    finally { setLoading(false); }
  }

  async function quickAcknowledge(alertId, e) {
    e.stopPropagation();
    try {
      await alertApi.updateStatus(alertId, 'acknowledged');
      toast.success('Alert acknowledged');
      load();
    } catch { toast.error('Failed'); }
  }

  const filtered = filter === 'all' ? alerts : alerts.filter(a => a.status === filter);

  const criticalCount = alerts.filter(a => a.severity === 'critical' && a.status === 'active').length;

  return (
    <div className="flex h-full" style={{ height: 'calc(100vh - 64px)' }}>
      {/* Main content */}
      <div className="flex-1 overflow-y-auto p-6">

        {/* Header */}
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-white" style={{ fontFamily: 'Space Grotesk' }}>
            Staff Dashboard
          </h1>
          <p className="text-slate-400 text-sm mt-1">Welcome, {user?.name} · Monitor and respond to alerts</p>
        </div>

        {/* Critical banner */}
        {criticalCount > 0 && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            className="rounded-xl p-4 mb-5 animate-critical flex items-center gap-3"
            style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.4)' }}>
            <span className="text-2xl">🚨</span>
            <div>
              <div className="font-bold text-red-400">{criticalCount} CRITICAL ALERT{criticalCount > 1 ? 'S' : ''} ACTIVE</div>
              <div className="text-xs text-slate-400 mt-0.5">Immediate response required</div>
            </div>
          </motion.div>
        )}

        {/* Stats */}
        {stats && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
            <StatCard label="Active" value={stats.active} icon="🔴" color="#ef4444" animate />
            <StatCard label="Critical" value={stats.critical} icon="🚨" color="#f97316" animate />
            <StatCard label="Total Today" value={stats.total} icon="📋" color="#3b82f6" />
            <StatCard label="Resolved" value={stats.resolved} icon="✅" color="#10b981" />
          </div>
        )}

        {/* Filter tabs */}
        <div className="flex items-center gap-1 mb-4 flex-wrap">
          <Filter size={14} className="text-slate-500 mr-1" />
          {FILTERS.map(f => (
            <button key={f} onClick={() => setFilter(f)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all capitalize ${
                filter === f ? 'bg-red-500/20 text-red-400 border border-red-500/30' : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}>
              {f}
              {f !== 'all' && <span className="ml-1 text-slate-500">({alerts.filter(a => f === 'all' || a.status === f).length})</span>}
            </button>
          ))}
          <button onClick={load} className="ml-auto text-xs text-slate-500 hover:text-white px-2 py-1 hover:bg-slate-800 rounded">↻ Refresh</button>
        </div>

        {/* Alert list */}
        {loading ? (
          <div className="text-center py-12 text-slate-500">Loading alerts...</div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-12">
            <CheckCircle size={40} className="text-emerald-500 mx-auto mb-3" />
            <p className="text-slate-400">No {filter} alerts</p>
          </div>
        ) : (
          <div className="space-y-3">
            {filtered.map(alert => (
              <div key={alert.id} className="relative">
                <AlertCard alert={alert} onClick={() => setActiveAlertId(alert.id)} />
                {alert.status === 'active' && (
                  <button
                    onClick={(e) => quickAcknowledge(alert.id, e)}
                    className="absolute top-3 right-3 text-xs px-2 py-1 rounded-lg bg-amber-500/10 text-amber-400 border border-amber-500/20 hover:bg-amber-500/20 transition-all z-10">
                    Ack
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Evacuation navigator for staff */}
      <div className="px-4 pb-4">
        <EvacuationNavigator compact />
      </div>

      {/* Alert detail */}
      {activeAlertId && (
        <AlertDetail alertId={activeAlertId} onClose={() => setActiveAlertId(null)} />
      )}
    </div>
  );
}
