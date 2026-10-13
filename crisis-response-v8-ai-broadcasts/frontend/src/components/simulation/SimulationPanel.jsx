import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import { Play, Square, Zap, Clock, Activity } from 'lucide-react';
import { simulationApi } from '../../utils/api';
import { useSensorStore, useSimulationStore } from '../../store';
import { sensorApi } from '../../utils/api';
import { ALERT_ICONS, TYPE_LABELS } from '../../utils/helpers';

const SCENARIOS = [
  { id: 'fire_emergency', label: '🔥 Fire Emergency', desc: 'Fire + Evacuation + Panic cascade', color: '#f97316' },
  { id: 'mass_casualty', label: '🏥 Mass Casualty', desc: 'Medical + Panic + Evacuation', color: '#ef4444' },
  { id: 'security_incident', label: '🔒 Security Incident', desc: 'Security + Intruder + Panic', color: '#8b5cf6' },
  { id: 'infrastructure', label: '⚡ Infrastructure Failure', desc: 'Power + Flood + Gas', color: '#f59e0b' },
];

export default function SimulationPanel() {
  const { sensors } = useSensorStore();
  const { autoSimulation, setAutoSimulation, simulationLog, addLog } = useSimulationStore();
  const [config, setConfig] = useState(null);
  const [selectedType, setSelectedType] = useState('fire');
  const [selectedLocation, setSelectedLocation] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => { loadConfig(); loadSensors(); }, []);

  async function loadConfig() {
    try {
      const data = await simulationApi.config();
      setConfig(data);
      if (data.locations[0]) setSelectedLocation(data.locations[0].location);
    } catch { }
  }

  async function loadSensors() {
    try {
      const { sensors } = await sensorApi.list();
      useSensorStore.getState().setSensors(sensors);
    } catch { }
  }

  async function triggerAlert() {
    setLoading(true);
    try {
      const { alert } = await simulationApi.trigger(selectedType, selectedLocation || undefined);
      toast.success(`🚨 Alert triggered: ${alert.title}`);
      addLog({ type: 'trigger', message: `Triggered: ${alert.title} at ${alert.location}` });
    } catch (err) {
      toast.error(err?.error || 'Failed to trigger');
    } finally { setLoading(false); }
  }

  async function toggleAuto() {
    try {
      if (autoSimulation) {
        await simulationApi.stopAuto();
        setAutoSimulation(false);
        toast('⏹️ Auto-simulation stopped');
      } else {
        await simulationApi.startAuto();
        setAutoSimulation(true);
        toast.success('🎮 Auto-simulation started! Alerts will fire every 30-90s');
      }
    } catch { toast.error('Failed to toggle simulation'); }
  }

  async function runScenario(scenarioId) {
    try {
      await simulationApi.scenario(scenarioId);
      const scenario = SCENARIOS.find(s => s.id === scenarioId);
      toast.success(`🎬 Scenario "${scenario?.label}" started!`);
      addLog({ type: 'scenario', message: `Scenario started: ${scenario?.label}` });
    } catch { toast.error('Failed to start scenario'); }
  }

  const alertTypes = config?.alertTypes || [];
  const locations = config?.locations || [];

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-4xl mx-auto">

        {/* Header */}
        <div className="mb-8">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-10 h-10 rounded-xl bg-purple-500/20 border border-purple-500/30 flex items-center justify-center">
              <Activity size={20} className="text-purple-400" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-white" style={{ fontFamily: 'Space Grotesk' }}>Simulation Control</h1>
              <p className="text-slate-400 text-sm">Hardware simulation engine for testing crisis response</p>
            </div>
          </div>
        </div>

        {/* Auto simulation toggle */}
        <div className="rounded-2xl p-6 mb-6" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-semibold text-white mb-1">🤖 Auto-Simulation Engine</h2>
              <p className="text-sm text-slate-400">Continuously fires random alerts every 30–90 seconds, simulating real sensors.</p>
            </div>
            <motion.button
              onClick={toggleAuto}
              whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }}
              className="flex items-center gap-2 px-5 py-3 rounded-xl font-semibold text-white transition-all"
              style={{
                background: autoSimulation
                  ? 'linear-gradient(135deg, #374151, #1f2937)'
                  : 'linear-gradient(135deg, #7c3aed, #5b21b6)',
                boxShadow: autoSimulation ? 'none' : '0 4px 20px rgba(124,58,237,0.3)',
              }}>
              {autoSimulation ? <Square size={16} /> : <Play size={16} />}
              {autoSimulation ? 'Stop Auto' : 'Start Auto'}
            </motion.button>
          </div>

          {autoSimulation && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}
              className="mt-4 flex items-center gap-2 text-sm text-purple-400 bg-purple-500/10 px-4 py-2 rounded-xl border border-purple-500/20">
              <div className="w-2 h-2 bg-purple-400 rounded-full animate-pulse" />
              Auto-simulation running — alerts generating randomly
            </motion.div>
          )}
        </div>

        {/* Manual trigger */}
        <div className="rounded-2xl p-6 mb-6" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
          <h2 className="font-semibold text-white mb-4">⚡ Manual Alert Trigger</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-5">
            {/* Type select */}
            <div>
              <label className="block text-xs text-slate-400 uppercase tracking-wider mb-2">Alert Type</label>
              <div className="grid grid-cols-3 gap-2">
                {alertTypes.slice(0, 9).map(t => (
                  <button key={t.type} onClick={() => setSelectedType(t.type)}
                    className="p-2 rounded-xl text-center transition-all text-xs"
                    style={{
                      background: selectedType === t.type ? 'rgba(239,68,68,0.15)' : '#0f172a',
                      border: `1px solid ${selectedType === t.type ? '#ef4444' : '#1e2d45'}`,
                    }}>
                    <div className="text-lg mb-0.5">{ALERT_ICONS[t.type] || '⚠️'}</div>
                    <div style={{ color: selectedType === t.type ? '#ef4444' : '#94a3b8' }}>
                      {TYPE_LABELS[t.type] || t.type}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Location select */}
            <div>
              <label className="block text-xs text-slate-400 uppercase tracking-wider mb-2">Location</label>
              <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
                {locations.map(loc => (
                  <button key={loc.location} onClick={() => setSelectedLocation(loc.location)}
                    className="w-full text-left px-3 py-2 rounded-xl text-sm transition-all"
                    style={{
                      background: selectedLocation === loc.location ? 'rgba(239,68,68,0.1)' : '#0f172a',
                      border: `1px solid ${selectedLocation === loc.location ? '#ef4444' : '#1e2d45'}`,
                      color: selectedLocation === loc.location ? '#fca5a5' : '#94a3b8',
                    }}>
                    {loc.location} <span className="text-xs opacity-50">· Floor {loc.floor}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          <motion.button onClick={triggerAlert} disabled={loading}
            whileHover={{ scale: 1.01 }} whileTap={{ scale: 0.99 }}
            className="flex items-center gap-2 px-6 py-3 rounded-xl font-semibold text-white transition-all disabled:opacity-50"
            style={{ background: 'linear-gradient(135deg, #ef4444, #b91c1c)', boxShadow: '0 4px 20px rgba(239,68,68,0.3)' }}>
            <Zap size={16} />
            {loading ? 'Triggering...' : `Trigger ${TYPE_LABELS[selectedType] || selectedType} Alert`}
          </motion.button>
        </div>

        {/* Scenarios */}
        <div className="rounded-2xl p-6 mb-6" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
          <h2 className="font-semibold text-white mb-4">🎬 Crisis Scenarios</h2>
          <p className="text-sm text-slate-400 mb-4">Pre-built multi-alert scenarios that cascade over a few seconds.</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {SCENARIOS.map(scenario => (
              <motion.button key={scenario.id} onClick={() => runScenario(scenario.id)}
                whileHover={{ scale: 1.01 }} whileTap={{ scale: 0.98 }}
                className="text-left p-4 rounded-xl transition-all"
                style={{ background: `${scenario.color}10`, border: `1px solid ${scenario.color}30` }}>
                <div className="font-semibold text-white text-sm mb-1">{scenario.label}</div>
                <div className="text-xs text-slate-400">{scenario.desc}</div>
              </motion.button>
            ))}
          </div>
        </div>

        {/* Sensor status */}
        <div className="rounded-2xl p-6 mb-6" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
          <h2 className="font-semibold text-white mb-4">📡 Sensor Status</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {sensors.slice(0, 8).map(sensor => (
              <div key={sensor.id} className="p-3 rounded-xl" style={{ background: '#0f172a', border: '1px solid #1e2d45' }}>
                <div className="text-xs text-slate-500 mb-1">{sensor.type}</div>
                <div className="text-sm font-medium text-white truncate">{sensor.location}</div>
                <div className="mt-2 flex items-center gap-1.5">
                  <div className={`w-1.5 h-1.5 rounded-full ${
                    sensor.status === 'online' ? 'bg-emerald-400' :
                    sensor.status === 'alert' ? 'bg-red-400 animate-pulse' : 'bg-slate-500'
                  }`} />
                  <span className={`text-xs ${
                    sensor.status === 'online' ? 'text-emerald-400' :
                    sensor.status === 'alert' ? 'text-red-400' : 'text-slate-500'
                  }`}>{sensor.status}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Simulation log */}
        <div className="rounded-2xl p-6" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
          <h2 className="font-semibold text-white mb-4 flex items-center gap-2">
            <Clock size={16} /> Simulation Log
          </h2>
          <div className="space-y-2 max-h-64 overflow-y-auto font-mono text-xs">
            {simulationLog.length === 0 ? (
              <div className="text-slate-500 text-center py-4">No simulation events yet</div>
            ) : (
              simulationLog.map(entry => (
                <div key={entry.id} className="flex items-center gap-3 py-1 border-b border-slate-800/50">
                  <span className="text-slate-600 shrink-0">
                    {new Date(entry.timestamp).toLocaleTimeString()}
                  </span>
                  <span className={
                    entry.type === 'alert_triggered' ? 'text-red-400' :
                    entry.type === 'scenario' ? 'text-purple-400' : 'text-slate-400'
                  }>{entry.message}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
