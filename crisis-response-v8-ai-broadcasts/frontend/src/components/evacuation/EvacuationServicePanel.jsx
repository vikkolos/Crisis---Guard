/**
 * EvacuationServicePanel
 *
 * Full evacuation-system UI integrated into the v7 dispatcher dashboard.
 * Calls the Flask backend (evacuation-service/app.py) via the /evacuation-api proxy.
 *
 * Matches the exact UX of evacuation-system/frontend/src/App.js:
 *  - Tab 1: Emergency Evacuation — select floor, enter situation, get AI route
 *  - Tab 2: Upload Floor Plans   — drag-drop upload, Gemini analysis, delete
 *
 * Styled to match the v7 dark theme (slate/red palette).
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  Upload, AlertTriangle, Map, Building2, Trash2, RefreshCw,
  Volume2, VolumeX, CheckCircle, DoorOpen, Flame, Wind,
  Waves, Globe, Shield, X, ChevronRight, Mic
} from 'lucide-react';
import { useSocketStore } from '../../store';
import { cameraApi } from '../../utils/api';

// ── Flask backend via Vite proxy ──────────────────────────────────────────────
const FLASK = axios.create({ baseURL: '/evacuation-api', timeout: 120000 });

// ── Danger types (mirrors evacuation-system App.js) ───────────────────────────
const DANGER_TYPES = [
  { id: 'fire',       label: 'Fire',       emoji: '🔥', icon: Flame  },
  { id: 'smoke',      label: 'Smoke',      emoji: '💨', icon: Wind   },
  { id: 'gas_leak',   label: 'Gas Leak',   emoji: '⚠️', icon: Wind   },
  { id: 'flood',      label: 'Flood',      emoji: '🌊', icon: Waves  },
  { id: 'earthquake', label: 'Earthquake', emoji: '🌍', icon: Globe  },
  { id: 'security',   label: 'Security',   emoji: '🚨', icon: Shield },
];

// ── Voice helpers ─────────────────────────────────────────────────────────────
function speakText(text, onEnd) {
  if (!window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const utt = new SpeechSynthesisUtterance(text);
  utt.rate = 0.95; utt.pitch = 1.0; utt.volume = 1.0;
  const voices = window.speechSynthesis.getVoices();
  const pref = voices.find(v => v.lang.startsWith('en') && v.name.includes('Google'))
            || voices.find(v => v.lang.startsWith('en')) || voices[0];
  if (pref) utt.voice = pref;
  utt.onend = onEnd;
  window.speechSynthesis.speak(utt);
}
function stopSpeech() { window.speechSynthesis?.cancel(); }

// ─────────────────────────────────────────────────────────────────────────────
export default function EvacuationServicePanel() {
  const { socket } = useSocketStore();
  const [tab, setTab] = useState('evacuate'); // 'evacuate' | 'manage'
  const [floorPlans, setFloorPlans] = useState([]);
  const [selectedFloor, setSelectedFloor] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadingMsg, setLoadingMsg] = useState('');
  const [route, setRoute] = useState(null);
  const [speaking, setSpeaking] = useState(false);
  const [flaskOnline, setFlaskOnline] = useState(null); // null=checking, true, false

  // Emergency form
  const [userLocation, setUserLocation] = useState('');
  const [dangerZone, setDangerZone] = useState('');
  const [dangerType, setDangerType] = useState('fire');
  const [additionalInfo, setAdditionalInfo] = useState('');
  const [camDangerZones, setCamDangerZones] = useState([]);

  useEffect(() => {
    cameraApi.dangerZones().then((d) => setCamDangerZones(d.dangerZones || [])).catch(() => {});
  }, []);

  useEffect(() => {
    if (!socket) return;
    const onMark = ({ dangerZone: dz }) => {
      if (dz) setCamDangerZones((prev) => [dz, ...prev.filter((x) => x.camera_id !== dz.camera_id)]);
    };
    const onClear = ({ cameraId }) => {
      setCamDangerZones((prev) => prev.filter((x) => x.camera_id !== cameraId));
    };
    socket.on('camera:danger_marked', onMark);
    socket.on('camera:danger_cleared', onClear);
    return () => {
      socket.off('camera:danger_marked', onMark);
      socket.off('camera:danger_cleared', onClear);
    };
  }, [socket]);

  // Upload form
  const [uploadFile, setUploadFile] = useState(null);
  const [uploadPreview, setUploadPreview] = useState(null);
  const [floorName, setFloorName] = useState('');
  const [floorNumber, setFloorNumber] = useState('');
  const [floorDesc, setFloorDesc] = useState('');
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef();

  // ── Check Flask is running ──────────────────────────────────────────────────
  useEffect(() => {
    FLASK.get('/health')
      .then(() => setFlaskOnline(true))
      .catch(() => setFlaskOnline(false));
  }, []);

  // ── Load floor plans ────────────────────────────────────────────────────────
  const loadFloorPlans = useCallback(async () => {
    try {
      const r = await FLASK.get('/floor-plans');
      setFloorPlans(r.data);
      setSelectedFloor(prev => (prev === null && r.data.length > 0) ? r.data[0] : prev);
    } catch {
      // Flask not running — handled by flaskOnline state
    }
  }, []);

  useEffect(() => { loadFloorPlans(); }, [loadFloorPlans]);

  // ── File handling ───────────────────────────────────────────────────────────
  const handleFilePick = (file) => {
    if (!file) return;
    setUploadFile(file);
    const reader = new FileReader();
    reader.onload = e => setUploadPreview(e.target.result);
    reader.readAsDataURL(file);
    if (!floorName) setFloorName(file.name.replace(/\.[^/.]+$/, ''));
  };

  const handleDrop = (e) => {
    e.preventDefault(); setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFilePick(file);
  };

  // ── Upload ──────────────────────────────────────────────────────────────────
  const handleUpload = async () => {
    if (!uploadFile || !floorName || !floorNumber) {
      toast.error('Please fill in all fields and select a file'); return;
    }
    setLoading(true);
    setLoadingMsg('Uploading floor plan & analyzing with Gemini AI...');
    const fd = new FormData();
    fd.append('file', uploadFile);
    fd.append('floor_name', floorName);
    fd.append('floor_number', floorNumber);
    fd.append('description', floorDesc);
    try {
      const uploadResult = await FLASK.post('/upload-floor-plan', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      toast.success(`Floor plan "${floorName}" uploaded & analyzed!`);
      setUploadFile(null); setUploadPreview(null);
      setFloorName(''); setFloorNumber(''); setFloorDesc('');
      await loadFloorPlans();
      setTab('evacuate');

      // Broadcast to all connected clients so guest dashboards see the blueprint immediately
      if (socket) {
        const analysis = uploadResult.data?.analysis || {};
        socket.emit('blueprint:updated', {
          summary: analysis.layout_summary || `${floorName} uploaded`,
          exits: (analysis.exits || []).map((e, i) => ({
            id: e.id || `exit_${i}`,
            label: e.name || `Exit ${i + 1}`,
            direction: e.location || 'nearby',
            floor: 1,
            notes: e.type || '',
          })),
          zones: (analysis.zones || []).map((z, i) => ({
            id: z.id || `zone_${i}`,
            label: z.name || `Zone ${i + 1}`,
            floor: 1,
            nearestExit: analysis.exits?.[0]?.id || null,
            secondaryExit: analysis.exits?.[1]?.id || null,
            dangerLevel: 'low',
            rooms: [],
          })),
          rooms: (analysis.rooms || []).map(r => r.name || r.id || ''),
          _fromFlask: true,
          _flaskFloorId: uploadResult.data?.floor_id,
          _floorName: floorName,
        });
      }
    } catch (e) {
      const msg = e.response?.data?.error || e.message || 'Upload failed';
      const hint = e.response?.data?.hint || '';
      toast.error(hint ? `${msg} — ${hint}` : msg);
    } finally { setLoading(false); }
  };

  // ── Delete ──────────────────────────────────────────────────────────────────
  const handleDelete = async (id, e) => {
    e.stopPropagation();
    if (!window.confirm('Delete this floor plan?')) return;
    try {
      await FLASK.delete(`/delete-floor-plan/${id}`);
      toast.success('Floor plan deleted');
      if (selectedFloor?.id === id) setSelectedFloor(null);
      await loadFloorPlans();
    } catch { toast.error('Delete failed'); }
  };

  // ── Get evacuation route ────────────────────────────────────────────────────
  const handleGetRoute = async () => {
    if (!selectedFloor) { toast.error('Select a floor plan first'); return; }
    if (!userLocation || !dangerZone) { toast.error('Enter your location and danger zone'); return; }
    setLoading(true);
    setLoadingMsg('Gemini AI calculating safest evacuation route...');
    setRoute(null);
    try {
      const r = await FLASK.post('/get-evacuation-route', {
        floor_id:       selectedFloor.id,
        user_location:  userLocation,
        danger_zone:    dangerZone,
        danger_type:    dangerType,
        additional_info: additionalInfo,
      });
      setRoute(r.data.route);
      toast.success('Evacuation route calculated!');
      const announcement = r.data.route?.voice_announcement || '';
      if (announcement) {
        setTimeout(() => { setSpeaking(true); speakText(announcement, () => setSpeaking(false)); }, 500);
      }
    } catch (e) {
      const msg = e.response?.data?.error || e.message || 'Failed to calculate route';
      toast.error(msg);
    } finally { setLoading(false); }
  };

  // ── Voice ───────────────────────────────────────────────────────────────────
  const handleSpeak = () => {
    if (speaking) { stopSpeech(); setSpeaking(false); return; }
    const text = route?.voice_announcement || 'No announcement available.';
    setSpeaking(true);
    speakText(text, () => setSpeaking(false));
  };

  const handleSpeakSteps = () => {
    if (!route) return;
    if (speaking) { stopSpeech(); setSpeaking(false); return; }
    const steps = route.primary_route?.steps?.join('. ') || '';
    const full = `Emergency evacuation instructions. ${steps}. Safety tips: ${route.safety_tips?.join('. ')}. Assembly point: ${route.assembly_point}`;
    setSpeaking(true);
    speakText(full, () => setSpeaking(false));
  };

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  // Flask offline warning
  if (flaskOnline === false) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-4 p-8 text-center">
        <div className="text-4xl">🚨</div>
        <h3 className="text-lg font-bold text-white">Evacuation Service Offline</h3>
        <p className="text-sm text-slate-400 max-w-sm">
          The Flask evacuation service is not running. Start it from the <code className="text-red-400">evacuation-service/</code> folder:
        </p>
        <div className="rounded-lg px-4 py-3 text-left text-xs font-mono text-slate-300" style={{ background: '#0d1117', border: '1px solid #1e2d45' }}>
          <div className="text-slate-500 mb-1"># In evacuation-service/ folder:</div>
          <div>pip install -r requirements.txt</div>
          <div>python app.py</div>
        </div>
        <button onClick={() => { FLASK.get('/health').then(() => { setFlaskOnline(true); loadFloorPlans(); }).catch(() => {}); }}
          className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white"
          style={{ background: '#ef4444' }}>
          <RefreshCw size={14} /> Retry Connection
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full overflow-hidden">

      {/* ── Sidebar ─────────────────────────────────────────────────────────── */}
      <div className="w-64 shrink-0 flex flex-col overflow-hidden" style={{ borderRight: '1px solid #1e2d45' }}>

        {/* Tab switcher */}
        <div className="p-3 flex gap-1" style={{ borderBottom: '1px solid #1e2d45' }}>
          <button onClick={() => setTab('evacuate')}
            className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-semibold transition-all"
            style={tab === 'evacuate'
              ? { background: 'rgba(239,68,68,0.15)', color: '#f87171', border: '1px solid rgba(239,68,68,0.3)' }
              : { color: '#64748b', border: '1px solid transparent' }}>
            <AlertTriangle size={12} /> Evacuate
          </button>
          <button onClick={() => setTab('manage')}
            className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-semibold transition-all"
            style={tab === 'manage'
              ? { background: 'rgba(239,68,68,0.15)', color: '#f87171', border: '1px solid rgba(239,68,68,0.3)' }
              : { color: '#64748b', border: '1px solid transparent' }}>
            <Upload size={12} /> Upload
          </button>
        </div>

        {/* Floor list */}
        <div className="p-3" style={{ borderBottom: '1px solid #1e2d45' }}>
          <div className="text-xs font-semibold text-slate-500 uppercase tracking-widest mb-2">Building Floors</div>
          {floorPlans.length === 0 ? (
            <div className="text-xs text-slate-600 text-center py-4">
              No floor plans yet.<br />Go to Upload tab.
            </div>
          ) : floorPlans.map(fp => (
            <div key={fp.id}
              onClick={() => { setSelectedFloor(fp); setRoute(null); }}
              className="rounded-lg p-2.5 mb-1.5 cursor-pointer transition-all"
              style={selectedFloor?.id === fp.id
                ? { background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.35)' }
                : { background: '#0f1623', border: '1px solid #1e2d45' }}>
              <div className="flex items-start justify-between">
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-bold text-white truncate">{fp.floor_name}</div>
                  <div className="text-xs text-slate-500 font-mono">Floor {fp.floor_number}</div>
                  {fp.exits?.length > 0 && (
                    <div className="text-xs mt-0.5" style={{ color: '#10b981' }}>
                      {fp.exits.length} exit{fp.exits.length !== 1 ? 's' : ''}
                    </div>
                  )}
                </div>
                <button onClick={e => handleDelete(fp.id, e)}
                  className="text-slate-600 hover:text-red-400 transition-colors ml-1 mt-0.5">
                  <Trash2 size={11} />
                </button>
              </div>
            </div>
          ))}
        </div>

        {/* Selected floor exit list */}
        {selectedFloor && (
          <div className="p-3 overflow-y-auto flex-1">
            <div className="text-xs font-semibold text-slate-500 uppercase tracking-widest mb-2">Exits</div>
            {selectedFloor.exits?.map((ex, i) => (
              <div key={i} className="flex items-start gap-1.5 mb-1.5">
                <DoorOpen size={10} className="text-emerald-400 mt-0.5 shrink-0" />
                <div className="text-xs text-slate-300">{ex.name}</div>
              </div>
            ))}
            {selectedFloor.zones?.map((z, i) => (
              <div key={i} className="flex items-start gap-1.5 mb-1.5">
                <Map size={10} className="text-blue-400 mt-0.5 shrink-0" />
                <div className="text-xs text-slate-400">{z.name}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── Main content ────────────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto p-5">

        {/* ══ EVACUATE TAB ══════════════════════════════════════════════════ */}
        {tab === 'evacuate' && (
          <>
            {/* Emergency control panel */}
            <div className="rounded-xl p-5 mb-4 relative overflow-hidden"
              style={{ background: 'linear-gradient(135deg, rgba(239,68,68,0.1), rgba(239,68,68,0.04))', border: '1px solid rgba(239,68,68,0.3)' }}>
              {/* animated top bar */}
              <div className="absolute top-0 left-0 right-0 h-0.5"
                style={{ background: 'linear-gradient(90deg, #ef4444, #f97316)', animation: 'pulse 2s ease-in-out infinite' }} />

              <div className="flex items-center gap-2 mb-1">
                <span className="text-red-400 text-xs font-mono tracking-widest animate-pulse">●</span>
                <span className="text-red-400 text-xs font-mono tracking-widest">EMERGENCY CONTROL PANEL</span>
              </div>
              <h2 className="text-base font-bold text-white mb-4">Evacuation Route Calculator</h2>

              {!selectedFloor && (
                <div className="text-xs text-amber-400 mb-3 flex items-center gap-1.5 px-3 py-2 rounded-lg"
                  style={{ background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.3)' }}>
                  <AlertTriangle size={12} /> Select a floor plan from the sidebar first
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 mb-3">
                <div>
                  <label className="block text-xs font-mono text-slate-500 mb-1.5 tracking-wide">YOUR CURRENT LOCATION</label>
                  <input className="w-full px-3 py-2 rounded-lg text-xs text-white outline-none transition-all"
                    style={{ background: '#0f1623', border: '1px solid #1e2d45' }}
                    placeholder="e.g. Room 203, North Wing"
                    value={userLocation} onChange={e => setUserLocation(e.target.value)} />
                </div>
                <div>
                  <label className="block text-xs font-mono text-slate-500 mb-1.5 tracking-wide">DANGER / INCIDENT ZONE</label>
                  <input className="w-full px-3 py-2 rounded-lg text-xs text-white outline-none transition-all"
                    style={{ background: '#0f1623', border: '1px solid #1e2d45' }}
                    placeholder="e.g. Kitchen, East Stairwell"
                    value={dangerZone} onChange={e => setDangerZone(e.target.value)} />
                  {camDangerZones.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {camDangerZones.map((dz) => (
                        <button
                          key={dz.id}
                          type="button"
                          onClick={() => {
                            setDangerZone(dz.area_name);
                            setDangerType(dz.threat_type === 'violence' ? 'security' : dz.threat_type);
                          }}
                          className="text-[10px] px-2 py-0.5 rounded bg-red-500/15 border border-red-500/40 text-red-300 hover:bg-red-500/30"
                        >
                          📹 {dz.area_name} ({dz.threat_type})
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Danger type grid */}
              <div className="mb-3">
                <label className="block text-xs font-mono text-slate-500 mb-1.5 tracking-wide">INCIDENT TYPE</label>
                <div className="grid grid-cols-6 gap-1.5">
                  {DANGER_TYPES.map(dt => (
                    <button key={dt.id} onClick={() => setDangerType(dt.id)}
                      className="flex flex-col items-center gap-1 py-2 rounded-lg text-xs font-semibold transition-all"
                      style={dangerType === dt.id
                        ? { background: 'rgba(239,68,68,0.15)', color: '#f87171', border: '1px solid rgba(239,68,68,0.4)' }
                        : { background: '#0f1623', color: '#64748b', border: '1px solid #1e2d45' }}>
                      <span className="text-base leading-none">{dt.emoji}</span>
                      <span className="text-xs">{dt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="mb-4">
                <label className="block text-xs font-mono text-slate-500 mb-1.5 tracking-wide">ADDITIONAL DETAILS (optional)</label>
                <input className="w-full px-3 py-2 rounded-lg text-xs text-white outline-none"
                  style={{ background: '#0f1623', border: '1px solid #1e2d45' }}
                  placeholder="e.g. Smoke spreading to corridor, sprinklers active..."
                  value={additionalInfo} onChange={e => setAdditionalInfo(e.target.value)} />
              </div>

              <div className="flex gap-2 flex-wrap">
                <button onClick={handleGetRoute} disabled={loading || !selectedFloor}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{ background: '#ef4444' }}>
                  <DoorOpen size={13} />
                  {loading ? loadingMsg : 'CALCULATE SAFE ROUTE'}
                </button>
                {route && (
                  <button onClick={handleSpeak}
                    className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-all"
                    style={speaking
                      ? { background: 'rgba(245,158,11,0.2)', color: '#fbbf24', border: '1px solid rgba(245,158,11,0.4)' }
                      : { background: 'rgba(59,130,246,0.15)', color: '#60a5fa', border: '1px solid rgba(59,130,246,0.3)' }}>
                    {speaking ? <VolumeX size={13} /> : <Volume2 size={13} />}
                    {speaking ? 'STOP' : 'PLAY ANNOUNCEMENT'}
                  </button>
                )}
              </div>
            </div>

            {/* Floor image */}
            {selectedFloor && (
              <div className="rounded-xl mb-4 overflow-hidden" style={{ border: '1px solid #1e2d45' }}>
                <div className="px-4 py-3 flex items-center gap-2" style={{ borderBottom: '1px solid #1e2d45' }}>
                  <Map size={14} className="text-slate-400" />
                  <span className="text-sm font-bold text-white">{selectedFloor.floor_name} — Floor Plan</span>
                </div>
                <div className="relative">
                  <img src={`/evacuation-api/floor-plan-image/${selectedFloor.id}`}
                    alt={selectedFloor.floor_name}
                    className="w-full object-contain max-h-72" style={{ background: '#060a10' }} />
                  {route && (
                    <div className="absolute inset-0 pointer-events-none"
                      style={{ background: 'radial-gradient(ellipse at 50% 40%, rgba(239,68,68,0.2) 0%, transparent 60%)', animation: 'pulse 2s ease-in-out infinite' }} />
                  )}
                </div>
                {selectedFloor.layout_summary && (
                  <div className="px-4 py-3">
                    <p className="text-xs text-slate-400 leading-relaxed">
                      <span className="text-slate-300 font-semibold">AI Analysis: </span>
                      {selectedFloor.layout_summary}
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Route result */}
            {route && (() => {
              const isTrapped = route.can_evacuate === false || String(route.status || '').toUpperCase() === 'SHELTER_IN_PLACE';
              const shelterMeasures = route.shelter_in_place_measures || [];
              return (
              <>
                <div className="rounded-xl p-4 mb-4"
                  style={{
                    background: isTrapped ? '#1c1206' : '#0f1623',
                    border: `1.5px solid ${isTrapped ? 'rgba(245,158,11,0.55)' : '#1e2d45'}`,
                  }}>
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      {isTrapped
                        ? <AlertTriangle size={16} className="text-amber-400 animate-pulse" />
                        : <CheckCircle size={16} className="text-emerald-400" />}
                      <span className="text-sm font-bold text-white">
                        {isTrapped ? '🛑 STAY WHERE YOU ARE — SHELTER IN PLACE' : 'Evacuation Route'}
                      </span>
                    </div>
                    <span className="text-xs font-mono px-2 py-0.5 rounded-full"
                      style={{
                        background: isTrapped ? 'rgba(245,158,11,0.2)' : 'rgba(239,68,68,0.2)',
                        color: isTrapped ? '#fbbf24' : '#f87171',
                        border: `1px solid ${isTrapped ? 'rgba(245,158,11,0.45)' : 'rgba(239,68,68,0.3)'}`,
                      }}>
                      ● {isTrapped ? 'TRAPPED / NO SAFE EXIT' : `${route.urgency_level || 'HIGH'} URGENCY`}
                    </span>
                  </div>

                  {/* Meta tags */}
                  <div className="flex flex-wrap gap-1.5 mb-3">
                    {[
                      { label: `🚨 ${dangerType.toUpperCase()} in ${dangerZone}`, color: 'red' },
                      { label: `📍 From: ${userLocation}`, color: 'blue' },
                      { label: isTrapped ? '🛑 Exit: Blocked — Stay Put' : `🚪 Exit: ${route.primary_route?.exit_used}`, color: isTrapped ? 'amber' : 'green' },
                      { label: `⏱ ${route.primary_route?.estimated_time || (isTrapped ? 'Shelter Now' : '')}`, color: 'amber' },
                    ].map((t, i) => (
                      <span key={i} className="text-xs px-2 py-0.5 rounded-full font-mono"
                        style={{
                          background: `rgba(${t.color === 'red' ? '239,68,68' : t.color === 'blue' ? '59,130,246' : t.color === 'green' ? '16,185,129' : '245,158,11'},0.15)`,
                          color: t.color === 'red' ? '#f87171' : t.color === 'blue' ? '#60a5fa' : t.color === 'green' ? '#34d399' : '#fbbf24',
                          border: `1px solid rgba(${t.color === 'red' ? '239,68,68' : t.color === 'blue' ? '59,130,246' : t.color === 'green' ? '16,185,129' : '245,158,11'},0.3)`,
                        }}>
                        {t.label}
                      </span>
                    ))}
                  </div>

                  {/* Danger assessment */}
                  {route.danger_zone_assessment && (
                    <div className="text-xs rounded-lg px-3 py-2 mb-3 leading-relaxed"
                      style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)', color: '#fca5a5' }}>
                      ⚠️ {route.danger_zone_assessment}
                    </div>
                  )}

                  {isTrapped ? (
                    <div className="rounded-lg p-3.5 mb-3" style={{ background: '#0c0802', border: '1px solid rgba(245,158,11,0.45)' }}>
                      <div className="text-xs font-mono text-amber-400 mb-2 tracking-wider font-bold">
                        🛑 ALL SAFE EGRESS BLOCKED — FOLLOW THESE SAFETY MEASURES IMMEDIATELY
                      </div>
                      <ol className="space-y-2">
                        {shelterMeasures.map((m, i) => (
                          <li key={i} className="flex gap-2.5 text-xs text-amber-100 leading-relaxed">
                            <span className="w-5 h-5 rounded-full flex items-center justify-center text-xs shrink-0 font-bold"
                              style={{ background: 'rgba(245,158,11,0.2)', color: '#fbbf24' }}>{i + 1}</span>
                            <span>{m}</span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  ) : (
                    /* Routes */
                    <div className="grid grid-cols-2 gap-3 mb-3">
                      {/* Primary */}
                      <div className="rounded-lg p-3" style={{ background: '#060a10', border: '1px solid rgba(16,185,129,0.3)' }}>
                        <div className="text-xs font-mono text-emerald-400 mb-2 tracking-widest">✅ PRIMARY ROUTE</div>
                        <ol className="space-y-1.5">
                          {route.primary_route?.steps?.map((step, i) => (
                            <li key={i} className="flex gap-2 text-xs text-slate-300">
                              <span className="w-4 h-4 rounded-full flex items-center justify-center text-xs shrink-0 mt-0.5 font-mono"
                                style={{ background: 'rgba(16,185,129,0.15)', color: '#10b981' }}>{i + 1}</span>
                              {step}
                            </li>
                          ))}
                        </ol>
                      </div>

                      {/* Alternate */}
                      <div className="rounded-lg p-3" style={{ background: '#060a10', border: '1px solid rgba(245,158,11,0.3)' }}>
                        <div className="text-xs font-mono text-amber-400 mb-2 tracking-widest">⚠️ ALTERNATE ROUTE</div>
                        <ol className="space-y-1.5">
                          {route.alternate_route?.steps?.map((step, i) => (
                            <li key={i} className="flex gap-2 text-xs text-slate-300">
                              <span className="w-4 h-4 rounded-full flex items-center justify-center text-xs shrink-0 mt-0.5 font-mono"
                                style={{ background: 'rgba(245,158,11,0.15)', color: '#f59e0b' }}>{i + 1}</span>
                              {step}
                            </li>
                          ))}
                        </ol>
                        {route.alternate_route?.exit_used && (
                          <div className="text-xs mt-2 font-mono" style={{ color: '#f59e0b' }}>
                            Alt exit: {route.alternate_route.exit_used}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Safety tips */}
                  {route.safety_tips?.length > 0 && (
                    <div className="mb-3">
                      <div className="text-xs font-semibold text-slate-500 mb-2">SAFETY TIPS</div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {route.safety_tips.map((tip, i) => (
                          <div key={i} className="flex items-start gap-2 text-xs text-slate-300 rounded-lg px-2.5 py-2"
                            style={{ background: '#060a10', border: '1px solid #1e2d45' }}>
                            <span className="text-amber-400 mt-0.5">💡</span> {tip}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Assembly point */}
                  {route.assembly_point && (
                    <div className="text-xs rounded-lg px-3 py-2" style={{ background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.25)', color: '#34d399' }}>
                      🏁 <strong>Assembly Point:</strong> {route.assembly_point}
                    </div>
                  )}
                </div>

                {/* Voice panel */}
                {route.voice_announcement && (
                  <div className="rounded-xl p-4" style={{ background: 'rgba(59,130,246,0.06)', border: '1px solid rgba(59,130,246,0.2)' }}>
                    <div className="text-xs font-semibold text-blue-400 mb-2 flex items-center gap-1.5">
                      <Mic size={12} /> VOICE ANNOUNCEMENT SCRIPT
                    </div>
                    <p className="text-xs text-slate-400 font-mono leading-relaxed mb-3">{route.voice_announcement}</p>
                    <div className="flex gap-2">
                      <button onClick={handleSpeak}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold"
                        style={{ background: 'rgba(59,130,246,0.15)', color: '#60a5fa', border: '1px solid rgba(59,130,246,0.3)' }}>
                        {speaking ? <VolumeX size={12} /> : <Volume2 size={12} />}
                        {speaking ? 'STOP' : 'PLAY ANNOUNCEMENT'}
                      </button>
                      <button onClick={handleSpeakSteps}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold"
                        style={{ background: '#0f1623', color: '#94a3b8', border: '1px solid #1e2d45' }}>
                        <Volume2 size={12} /> READ FULL INSTRUCTIONS
                      </button>
                    </div>
                  </div>
                )}
              </>
              );
            })()}

            {!selectedFloor && !route && (
              <div className="flex flex-col items-center justify-center py-16 text-center">
                <Building2 size={40} className="text-slate-700 mb-3" />
                <div className="text-sm font-bold text-slate-400 mb-1">No Floor Plan Selected</div>
                <p className="text-xs text-slate-600">Upload floor plans via the Upload tab, then select a floor from the sidebar.</p>
              </div>
            )}
          </>
        )}

        {/* ══ MANAGE/UPLOAD TAB ═════════════════════════════════════════════ */}
        {tab === 'manage' && (
          <>
            <div className="mb-4">
              <h2 className="text-sm font-bold text-white mb-0.5">Upload Floor Plans</h2>
              <p className="text-xs text-slate-500">Add building floor plans for AI-powered evacuation routing</p>
            </div>

            {/* Upload card */}
            <div className="rounded-xl p-4 mb-4" style={{ background: '#0f1623', border: '1px solid #1e2d45' }}>
              <div className="flex items-center gap-2 mb-1">
                <Upload size={14} className="text-slate-400" />
                <span className="text-sm font-bold text-white">Add New Floor Plan</span>
              </div>
              <p className="text-xs text-slate-500 mb-4">Upload an image (PNG, JPG). Gemini AI will automatically identify exits, rooms, and zones.</p>

              {/* Drop zone */}
              {!uploadPreview ? (
                <div
                  onClick={() => fileRef.current.click()}
                  onDragOver={e => { e.preventDefault(); setDragging(true); }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={handleDrop}
                  className="rounded-xl p-8 text-center cursor-pointer transition-all mb-4"
                  style={dragging
                    ? { border: '2px dashed #3b82f6', background: 'rgba(59,130,246,0.05)' }
                    : { border: '2px dashed #1e2d45', background: '#060a10' }}>
                  <div className="text-3xl mb-2">📋</div>
                  <div className="text-sm font-semibold text-slate-300 mb-1">Drop your floor plan here</div>
                  <div className="text-xs text-slate-600">PNG, JPG, JPEG, GIF, WEBP · Click to browse</div>
                  <input ref={fileRef} type="file" className="hidden"
                    accept=".png,.jpg,.jpeg,.gif,.webp"
                    onChange={e => handleFilePick(e.target.files[0])} />
                </div>
              ) : (
                <div className="mb-4">
                  <div className="rounded-lg overflow-hidden mb-2" style={{ border: '1px solid #1e2d45' }}>
                    <img src={uploadPreview} alt="Preview" className="w-full object-contain max-h-48" style={{ background: '#060a10' }} />
                  </div>
                  <button onClick={() => { setUploadFile(null); setUploadPreview(null); }}
                    className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors">
                    <X size={12} /> Remove & choose different file
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 mb-3">
                <div>
                  <label className="block text-xs font-mono text-slate-500 mb-1.5 tracking-wide">FLOOR NAME *</label>
                  <input className="w-full px-3 py-2 rounded-lg text-xs text-white outline-none"
                    style={{ background: '#060a10', border: '1px solid #1e2d45' }}
                    placeholder="e.g. Ground Floor, 2nd Floor"
                    value={floorName} onChange={e => setFloorName(e.target.value)} />
                </div>
                <div>
                  <label className="block text-xs font-mono text-slate-500 mb-1.5 tracking-wide">FLOOR NUMBER *</label>
                  <input className="w-full px-3 py-2 rounded-lg text-xs text-white outline-none"
                    style={{ background: '#060a10', border: '1px solid #1e2d45' }}
                    placeholder="e.g. 0, 1, 2, B1"
                    value={floorNumber} onChange={e => setFloorNumber(e.target.value)} />
                </div>
              </div>

              <div className="mb-4">
                <label className="block text-xs font-mono text-slate-500 mb-1.5 tracking-wide">DESCRIPTION (optional)</label>
                <input className="w-full px-3 py-2 rounded-lg text-xs text-white outline-none"
                  style={{ background: '#060a10', border: '1px solid #1e2d45' }}
                  placeholder="e.g. Main lobby and conference rooms"
                  value={floorDesc} onChange={e => setFloorDesc(e.target.value)} />
              </div>

              <button onClick={handleUpload} disabled={loading}
                className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                style={{ background: '#ef4444' }}>
                <Upload size={13} />
                {loading ? loadingMsg : 'UPLOAD & ANALYZE WITH GEMINI AI'}
              </button>
            </div>

            {/* Existing plans */}
            {floorPlans.length > 0 && (
              <div className="rounded-xl p-4" style={{ background: '#0f1623', border: '1px solid #1e2d45' }}>
                <div className="flex items-center gap-2 mb-1">
                  <Building2 size={14} className="text-slate-400" />
                  <span className="text-sm font-bold text-white">Uploaded Floor Plans</span>
                </div>
                <p className="text-xs text-slate-500 mb-3">{floorPlans.length} floor plan{floorPlans.length !== 1 ? 's' : ''} in system</p>

                <div className="space-y-3">
                  {floorPlans.map(fp => (
                    <div key={fp.id} className="flex items-start gap-3 pb-3" style={{ borderBottom: '1px solid #1e2d45' }}>
                      <img src={`/evacuation-api/floor-plan-image/${fp.id}`}
                        alt={fp.floor_name}
                        className="w-16 h-12 object-cover rounded-lg shrink-0"
                        style={{ border: '1px solid #1e2d45', background: '#060a10' }} />
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-bold text-white mb-0.5">{fp.floor_name}</div>
                        <div className="text-xs text-slate-500 font-mono mb-1.5">Floor {fp.floor_number} · {fp.exits?.length || 0} exits</div>
                        <div className="flex flex-wrap gap-1">
                          {fp.exits?.slice(0, 3).map((ex, i) => (
                            <span key={i} className="text-xs px-1.5 py-0.5 rounded font-mono"
                              style={{ background: 'rgba(16,185,129,0.1)', color: '#34d399', border: '1px solid rgba(16,185,129,0.25)' }}>
                              {ex.name}
                            </span>
                          ))}
                          {fp.zones?.slice(0, 2).map((z, i) => (
                            <span key={i} className="text-xs px-1.5 py-0.5 rounded font-mono"
                              style={{ background: 'rgba(59,130,246,0.1)', color: '#60a5fa', border: '1px solid rgba(59,130,246,0.25)' }}>
                              {z.name}
                            </span>
                          ))}
                        </div>
                      </div>
                      <button onClick={e => handleDelete(fp.id, e)}
                        className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs transition-all shrink-0"
                        style={{ color: '#f87171', border: '1px solid rgba(239,68,68,0.25)', background: 'rgba(239,68,68,0.08)' }}>
                        <Trash2 size={11} /> Delete
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Loading overlay */}
      {loading && (
        <div className="fixed inset-0 flex flex-col items-center justify-center z-50"
          style={{ background: 'rgba(7,8,10,0.85)', backdropFilter: 'blur(8px)' }}>
          <div className="w-12 h-12 rounded-full border-2 border-slate-700 border-t-red-500 animate-spin mb-4" />
          <div className="text-sm font-bold text-white mb-1">Processing...</div>
          <div className="text-xs text-slate-400 font-mono">{loadingMsg}</div>
        </div>
      )}
    </div>
  );
}
