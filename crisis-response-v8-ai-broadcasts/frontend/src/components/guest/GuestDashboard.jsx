import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import { Phone, MapPin, Shield, AlertTriangle, Clock, ChevronRight, Navigation, Loader, Route } from 'lucide-react';
import { alertApi } from '../../utils/api';
import { useAuthStore, useAlertStore, useSocketStore } from '../../store';
import AlertDetail from '../common/AlertDetail';
import VoicePanicButton from './VoicePanicButton';
import EvacuationNavigator from '../evacuation/EvacuationNavigator';
import GuestEvacuationInstructions from './GuestEvacuationInstructions';
import { timeAgo, getAlertIcon, SEVERITY_CONFIG, STATUS_CONFIG } from '../../utils/helpers';

// Fetch floor plans directly from the Flask evacuation service via Vite proxy
async function fetchFloorPlans() {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const res = await fetch('/evacuation-api/floor-plans', { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) return [];
    return await res.json(); // [{id, floor_name, exits, zones, layout_summary, ...}]
  } catch {
    return [];
  }
}

const EMERGENCY_TYPES = [
  { type: 'medical',  label: 'Medical',   icon: '🏥', color: '#ef4444', desc: 'Injury, illness, cardiac' },
  { type: 'fire',     label: 'Fire',       icon: '🔥', color: '#f97316', desc: 'Fire, smoke, hazard' },
  { type: 'security', label: 'Security',  icon: '🔒', color: '#8b5cf6', desc: 'Threat, theft, intrusion' },
  { type: 'accident', label: 'Accident',  icon: '⛑️',  color: '#f59e0b', desc: 'Slip, fall, injury' },
  { type: 'panic',    label: 'Panic',     icon: '🆘', color: '#ef4444', desc: 'Immediate danger' },
  { type: 'other',    label: 'Other',     icon: '⚠️', color: '#64748b', desc: 'Any emergency' },
];

// Reverse geocode using nominatim (free, no API key)
async function reverseGeocode(lat, lng) {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`);
    const data = await res.json();
    return data.display_name || null;
  } catch {
    return null;
  }
}

export default function GuestDashboard() {
  const { user } = useAuthStore();
  const { socket } = useSocketStore();
  const { alerts, setAlerts } = useAlertStore();
  const [sosActive, setSosActive] = useState(false);
  const [sosHeld, setSosHeld] = useState(false);
  const [holdProgress, setHoldProgress] = useState(0);
  const [holdTimer, setHoldTimer] = useState(null);
  const [selectedEmergency, setSelectedEmergency] = useState('medical');
  const [activeAlertId, setActiveAlertId] = useState(null);
  const [myAlerts, setMyAlerts] = useState([]);
  const [nearbyAlerts, setNearbyAlerts] = useState([]);
  // GPS state
  const [gpsStatus, setGpsStatus] = useState('idle'); // idle | getting | got | denied
  const [gpsCoords, setGpsCoords] = useState(null);
  const [gpsAddress, setGpsAddress] = useState(null);
  // Broadcast alerts from admin
  const [broadcastAlert, setBroadcastAlert] = useState(null);
  // AI evacuation instructions panel
  const [showEvacInstructions, setShowEvacInstructions] = useState(false);
  // Floor plans from the Flask evacuation service (fetched on mount)
  const [floorPlans, setFloorPlans] = useState([]);

  useEffect(() => { loadAlerts(); }, []);

  // Fetch floor plans from evacuation service so AI instructions have building context
  useEffect(() => {
    fetchFloorPlans().then(plans => setFloorPlans(plans));
  }, []);

  useEffect(() => {
    setMyAlerts(alerts.filter(a => a.triggered_by === user?.id));
    setNearbyAlerts(alerts.filter(a => a.triggered_by !== user?.id && ['high', 'critical'].includes(a.severity) && a.status === 'active'));
  }, [alerts]);

  useEffect(() => {
    if (!socket) return;
    // Listen for admin broadcasts
    socket.on('broadcast:alert', (data) => {
      setBroadcastAlert(data);
      toast(
        <div>
          <div className="font-bold text-red-400">📢 {data.title}</div>
          <div className="text-xs text-slate-400 mt-1">{data.message}</div>
        </div>,
        { duration: 15000, style: { background: '#1a2235', border: '1px solid rgba(239,68,68,0.4)', color: '#e2e8f0' } }
      );
    });
    return () => socket.off('broadcast:alert');
  }, [socket]);

  // Auto-get GPS on load (with permission prompt)
  useEffect(() => {
    if ('geolocation' in navigator) {
      setGpsStatus('getting');
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const { latitude, longitude, accuracy } = pos.coords;
          setGpsCoords({ lat: latitude, lng: longitude, accuracy });
          setGpsStatus('got');
          const addr = await reverseGeocode(latitude, longitude);
          if (addr) setGpsAddress(addr);
        },
        () => setGpsStatus('denied'),
        { timeout: 8000, enableHighAccuracy: true }
      );
    }
  }, []);

  async function loadAlerts() {
    try {
      const { alerts: data } = await alertApi.list({ limit: 20 });
      setAlerts(data);
    } catch { }
  }

  function startHold() {
    setSosHeld(true);
    setHoldProgress(0);
    const start = Date.now();
    const timer = setInterval(() => {
      const progress = Math.min((Date.now() - start) / 2000, 1);
      setHoldProgress(progress);
      if (progress >= 1) { clearInterval(timer); triggerSOS(); }
    }, 50);
    setHoldTimer(timer);
  }

  function endHold() {
    if (holdTimer) clearInterval(holdTimer);
    setSosHeld(false);
    setHoldProgress(0);
    setHoldTimer(null);
  }

  async function triggerSOS() {
    setSosHeld(false);
    setHoldProgress(0);
    setSosActive(true);

    // Get fresh GPS if we don't have it
    let coords = gpsCoords;
    if (!coords && 'geolocation' in navigator) {
      try {
        coords = await new Promise((res, rej) =>
          navigator.geolocation.getCurrentPosition(
            p => res({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
            rej, { timeout: 5000, enableHighAccuracy: true }
          )
        );
        setGpsCoords(coords);
        setGpsStatus('got');
      } catch { }
    }

    socket?.emit('guest:sos', {
      message: `URGENT: Guest needs immediate assistance!`,
      room: user?.room,
      type: selectedEmergency,
      userId: user?.id,
      lat: coords?.lat,
      lng: coords?.lng,
    });

    try {
      const emType = EMERGENCY_TYPES.find(e => e.type === selectedEmergency);
      // Reverse geocode if we have coords
      let address = gpsAddress;
      if (coords && !address) {
        address = await reverseGeocode(coords.lat, coords.lng);
        if (address) setGpsAddress(address);
      }

      await alertApi.create({
        type: selectedEmergency,
        severity: ['panic', 'fire', 'medical'].includes(selectedEmergency) ? 'critical' : 'high',
        title: `🆘 Guest SOS — ${emType?.label || 'Emergency'}`,
        description: `Guest ${user?.name} in Room ${user?.room || 'Unknown'} has activated emergency SOS. Immediate assistance required.`,
        location: address ? `${address.substring(0, 60)}…` : `Room ${user?.room || 'Guest Room'}`,
        floor: 2, zone: 'Wing-A',
        // GPS from device
        device_lat: coords?.lat || null,
        device_lng: coords?.lng || null,
        device_accuracy: coords?.accuracy || null,
        resolved_address: address || null,
        metadata: { room: user?.room, guest_name: user?.name, sos: true }
      });

      const locMsg = coords
        ? `📍 GPS location attached — admins can see your exact position`
        : '📍 Location not captured — enable location for better response';
      toast.success(`🆘 SOS sent! Help is on the way!\n${locMsg}`, { duration: 8000 });
      loadAlerts();
    } catch {
      toast.error('Failed to send SOS');
    }

    setTimeout(() => setSosActive(false), 10000);
  }

  const selectedType = EMERGENCY_TYPES.find(e => e.type === selectedEmergency);

  return (
    <div className="min-h-screen" style={{ background: '#0a0d14' }}>
      <div className="max-w-lg mx-auto px-4 py-6">

        {/* Admin broadcast banner — ENHANCED with AI evacuation button */}
        <AnimatePresence>
          {broadcastAlert && (
            <motion.div initial={{ opacity: 0, y: -20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }}
              className="mb-4 rounded-xl overflow-hidden"
              style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.5)' }}>

              {/* Top bar */}
              <div className="px-4 pt-4 pb-3 animate-critical">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-xs font-bold text-red-400 uppercase tracking-wider">
                        📢 Admin Broadcast
                      </span>
                      {broadcastAlert.emergencyType && (
                        <span className="text-xs px-2 py-0.5 rounded-full font-semibold"
                          style={{ background: 'rgba(239,68,68,0.2)', color: '#f87171' }}>
                          {broadcastAlert.emergencyType.toUpperCase()}
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-semibold text-white">{broadcastAlert.title}</div>
                    {broadcastAlert.emergencyLocation && (
                      <div className="flex items-center gap-1 mt-1">
                        <MapPin size={11} className="text-orange-400" />
                        <span className="text-xs text-orange-300">{broadcastAlert.emergencyLocation}</span>
                      </div>
                    )}
                    {broadcastAlert.message && (
                      <div className="text-xs text-slate-400 mt-1">{broadcastAlert.message}</div>
                    )}
                    <div className="text-xs text-slate-500 mt-1">
                      From: {broadcastAlert.from} · {new Date(broadcastAlert.timestamp).toLocaleTimeString()}
                    </div>
                  </div>
                  <button onClick={() => setBroadcastAlert(null)} className="text-slate-500 hover:text-white text-lg leading-none shrink-0">×</button>
                </div>
              </div>

              {/* AI evacuation CTA — only if emergency context is available */}
              {(broadcastAlert.emergencyType || broadcastAlert.emergencyLocation) && (
                <div className="px-4 pb-4">
                  <motion.button
                    whileHover={{ scale: 1.01 }} whileTap={{ scale: 0.98 }}
                    onClick={() => setShowEvacInstructions(true)}
                    className="w-full py-3 rounded-xl font-bold text-white flex items-center justify-center gap-2 text-sm"
                    style={{
                      background: 'linear-gradient(135deg, #ef4444, #b91c1c)',
                      boxShadow: '0 4px 16px rgba(239,68,68,0.4)',
                    }}>
                    <Route size={15} /> Get My Evacuation Instructions
                  </motion.button>
                  <p className="text-center text-xs text-slate-600 mt-2">
                    🤖 AI generates personalized escape route for Room {user?.room}
                  </p>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Welcome banner */}
        <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }}
          className="rounded-2xl p-5 mb-6"
          style={{ background: 'linear-gradient(135deg, #1a2235, #0f172a)', border: '1px solid #1e2d45' }}>
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-full bg-gradient-to-br from-red-500 to-orange-600 flex items-center justify-center text-lg font-bold text-white">
              {user?.name?.charAt(0)}
            </div>
            <div className="flex-1">
              <h2 className="font-bold text-white" style={{ fontFamily: 'Space Grotesk' }}>Hello, {user?.name?.split(' ')[0]}</h2>
              <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                <span className="text-xs text-slate-400 flex items-center gap-1"><MapPin size={11} /> Room {user?.room || 'N/A'}</span>
                <span className="text-slate-600">·</span>
                <span className="text-xs text-emerald-400 flex items-center gap-1"><Shield size={11} /> Protected</span>
                {user?.phone && (
                  <>
                    <span className="text-slate-600">·</span>
                    <span className="text-xs text-blue-400 flex items-center gap-1"><Phone size={11} /> SMS on</span>
                  </>
                )}
              </div>
            </div>
          </div>
        </motion.div>

        {/* GPS status bar */}
        <div className="mb-4 rounded-xl px-4 py-3 flex items-center gap-3"
          style={{ background: '#1a2235', border: `1px solid ${gpsStatus === 'got' ? 'rgba(16,185,129,0.3)' : gpsStatus === 'denied' ? 'rgba(239,68,68,0.2)' : '#1e2d45'}` }}>
          {gpsStatus === 'getting' && <Loader size={14} className="text-blue-400 animate-spin" />}
          {gpsStatus === 'got' && <Navigation size={14} className="text-emerald-400" />}
          {gpsStatus === 'denied' && <Navigation size={14} className="text-red-400 opacity-50" />}
          {gpsStatus === 'idle' && <Navigation size={14} className="text-slate-500" />}
          <div className="flex-1">
            {gpsStatus === 'getting' && <span className="text-xs text-blue-400">Getting your location…</span>}
            {gpsStatus === 'got' && (
              <span className="text-xs text-emerald-400">
                📍 Location ready — will attach to SOS
                {gpsAddress && <span className="text-slate-500 ml-1">· {gpsAddress.substring(0, 40)}…</span>}
              </span>
            )}
            {gpsStatus === 'denied' && (
              <span className="text-xs text-red-400">⚠ Location denied — SOS will send without GPS. Enable in browser settings.</span>
            )}
            {gpsStatus === 'idle' && <span className="text-xs text-slate-500">Location not available on this device</span>}
          </div>
        </div>

        {/* Nearby alerts banner */}
        <AnimatePresence>
          {nearbyAlerts.length > 0 && (
            <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}
              className="mb-6 rounded-xl p-4 animate-critical"
              style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}>
              <div className="flex items-center gap-2">
                <AlertTriangle size={16} className="text-red-400" />
                <span className="text-sm font-semibold text-red-400">⚠️ Active Emergency Nearby</span>
              </div>
              <p className="text-xs text-slate-400 mt-1">{nearbyAlerts[0]?.title} — {nearbyAlerts[0]?.location}</p>
              <p className="text-xs text-slate-500 mt-1">Follow staff instructions. Stay calm.</p>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Emergency type selector */}
        <div className="mb-6">
          <p className="text-xs text-slate-500 uppercase tracking-wider mb-3">Emergency Type</p>
          <div className="grid grid-cols-3 gap-2">
            {EMERGENCY_TYPES.map(em => (
              <button key={em.type} onClick={() => setSelectedEmergency(em.type)}
                className="p-3 rounded-xl transition-all text-center"
                style={{
                  background: selectedEmergency === em.type ? `${em.color}20` : '#1a2235',
                  border: `1px solid ${selectedEmergency === em.type ? em.color : '#1e2d45'}`,
                }}>
                <div className="text-xl mb-1">{em.icon}</div>
                <div className="text-xs font-medium" style={{ color: selectedEmergency === em.type ? em.color : '#94a3b8' }}>{em.label}</div>
              </button>
            ))}
          </div>
        </div>

        {/* SOS BUTTON */}
        <div className="flex flex-col items-center mb-8">
          <motion.div animate={sosActive ? { scale: [1, 1.05, 1] } : {}} transition={{ repeat: Infinity, duration: 1 }}>
            <div className="relative">
              <svg className="absolute inset-0 -rotate-90" width="200" height="200">
                <circle cx="100" cy="100" r="90" fill="none" stroke="rgba(239,68,68,0.1)" strokeWidth="6" />
                <circle cx="100" cy="100" r="90" fill="none"
                  stroke={selectedType?.color || '#ef4444'} strokeWidth="6"
                  strokeDasharray={`${2 * Math.PI * 90}`}
                  strokeDashoffset={`${2 * Math.PI * 90 * (1 - holdProgress)}`}
                  strokeLinecap="round" className="transition-all duration-75" />
              </svg>
              <button
                onMouseDown={startHold} onMouseUp={endHold} onMouseLeave={endHold}
                onTouchStart={e => { e.preventDefault(); startHold(); }} onTouchEnd={endHold}
                className="sos-button w-44 h-44 flex flex-col items-center justify-center select-none"
                style={{
                  background: sosActive
                    ? 'linear-gradient(135deg, #b91c1c, #7f1d1d)'
                    : `linear-gradient(135deg, ${selectedType?.color || '#ef4444'}, #b91c1c)`,
                  boxShadow: `0 0 ${sosActive ? 60 : 30}px ${selectedType?.color || '#ef4444'}60`
                }}>
                <span className="text-4xl mb-1">{sosActive ? '📡' : selectedType?.icon || '🆘'}</span>
                <span className="text-white font-black text-lg tracking-widest" style={{ fontFamily: 'Space Grotesk' }}>
                  {sosActive ? 'SENT' : 'SOS'}
                </span>
                <span className="text-white/60 text-xs mt-0.5">
                  {sosHeld ? 'Hold...' : sosActive ? 'Help coming!' : 'Hold 2 sec'}
                </span>
              </button>
            </div>
          </motion.div>

          <div className="text-center mt-4 space-y-1">
            <p className="text-xs text-slate-500 max-w-xs">
              {sosActive
                ? '🚨 Emergency services notified. Stay where you are.'
                : `Press and hold to send ${selectedType?.label} emergency to staff`}
            </p>
            {gpsStatus === 'got' && !sosActive && (
              <p className="text-xs text-emerald-500 flex items-center justify-center gap-1">
                <Navigation size={10} /> GPS will be included in SOS
              </p>
            )}
            {user?.phone && !sosActive && (
              <p className="text-xs text-blue-400 flex items-center justify-center gap-1">
                <Phone size={10} /> SMS confirmation will be sent to {user.phone}
              </p>
            )}
          </div>
        </div>

        {/* Voice Panic Button */}
        <div className="mb-6">
          <div className="flex items-center gap-2 mb-3">
            <div className="h-px flex-1 bg-slate-800" />
            <span className="text-xs text-slate-600 uppercase tracking-widest font-medium">or use voice</span>
            <div className="h-px flex-1 bg-slate-800" />
          </div>
          <VoicePanicButton
            gpsCoords={gpsCoords}
            gpsAddress={gpsAddress}
            onSOSTriggered={loadAlerts}
          />
        </div>

        {/* Quick actions */}
        <div className="grid grid-cols-2 gap-3 mb-6">
          <a href="tel:100" className="rounded-xl p-4 flex items-center gap-3 transition-all hover:bg-slate-700/50"
            style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
            <div className="w-10 h-10 rounded-xl bg-red-500/10 flex items-center justify-center">
              <Phone size={18} className="text-red-400" />
            </div>
            <div>
              <div className="text-sm font-semibold text-white">Call 100</div>
              <div className="text-xs text-slate-500">Emergency services</div>
            </div>
          </a>
          <button className="rounded-xl p-4 flex items-center gap-3 transition-all hover:bg-slate-700/50"
            style={{ background: '#1a2235', border: '1px solid #1e2d45' }}
            onClick={() => {
              socket?.emit('guest:sos', { message: 'Guest needs front desk assistance', type: 'other', room: user?.room });
              toast.success('Front desk notified!');
            }}>
            <div className="w-10 h-10 rounded-xl bg-blue-500/10 flex items-center justify-center text-lg">🏨</div>
            <div>
              <div className="text-sm font-semibold text-white">Front Desk</div>
              <div className="text-xs text-slate-500">Contact staff</div>
            </div>
          </button>
        </div>

        {/* My alerts */}
        {myAlerts.length > 0 && (
          <div>
            <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">My Alerts</h3>
            <div className="space-y-2">
              {myAlerts.slice(0, 5).map(alert => {
                const status = STATUS_CONFIG[alert.status];
                const hasGps = alert.device_lat && alert.device_lng;
                return (
                  <button key={alert.id} onClick={() => setActiveAlertId(alert.id)}
                    className="w-full rounded-xl p-4 text-left transition-all hover:bg-slate-700/30 flex items-center gap-3"
                    style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
                    <span className="text-xl">{getAlertIcon(alert.type)}</span>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-white truncate">{alert.title}</div>
                      <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                        <span className="text-xs" style={{ color: status?.color }}>{status?.icon} {status?.label}</span>
                        <span className="text-xs text-slate-600 flex items-center gap-1"><Clock size={10} />{timeAgo(alert.created_at)}</span>
                        {hasGps && <span className="text-xs text-emerald-500 flex items-center gap-1"><Navigation size={9} />GPS</span>}
                      </div>
                    </div>
                    <ChevronRight size={16} className="text-slate-600" />
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Evacuation Navigator */}
        <div className="mb-6">
          <div className="flex items-center gap-2 mb-3">
            <div className="h-px flex-1 bg-slate-800" />
            <span className="text-xs text-slate-600 uppercase tracking-widest font-medium">evacuation routes</span>
            <div className="h-px flex-1 bg-slate-800" />
          </div>
          <EvacuationNavigator
            incidentLocation={nearbyAlerts[0]?.location}
            dangerZones={nearbyAlerts.map(a => ({ label: a.location || a.title }))}
          />
        </div>

        {/* Safety info */}
        <div className="mt-6 rounded-xl p-4" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
          <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">Safety Information</h3>
          <div className="space-y-2 text-xs text-slate-400">
            <div>🚪 Emergency exits: End of each corridor, Floor 1 main lobby</div>
            <div>🔥 Fire assembly point: Hotel south parking lot</div>
            <div>🏥 First aid: Front desk, each floor service room</div>
            <div>📞 Hotel emergency line: ext. 0 from room phone</div>
          </div>
        </div>
      </div>

      {activeAlertId && (
        <AlertDetail alertId={activeAlertId} onClose={() => setActiveAlertId(null)} />
      )}

      {/* AI Evacuation Instructions Modal */}
      <AnimatePresence>
        {showEvacInstructions && broadcastAlert && (
          <GuestEvacuationInstructions
            broadcastData={broadcastAlert}
            roomNumber={user?.room || 'Unknown'}
            floorPlanAnalysis={floorPlans.length > 0 ? floorPlans[0] : null}
            onClose={() => setShowEvacInstructions(false)}
          />
        )}
      </AnimatePresence>
    </div>
  );
}