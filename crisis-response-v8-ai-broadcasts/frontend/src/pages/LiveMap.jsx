import React, { useState, useEffect } from 'react';
import { MapContainer, TileLayer, Marker, Popup, Circle, useMap } from 'react-leaflet';
import L from 'leaflet';
import { motion } from 'framer-motion';
import toast from 'react-hot-toast';
import { alertApi, sensorApi } from '../utils/api';
import { useAlertStore, useSensorStore } from '../store';
import AlertDetail from '../components/common/AlertDetail';
import { SEVERITY_CONFIG, STATUS_CONFIG, getAlertIcon, timeAgo } from '../utils/helpers';

// Fix Leaflet default icons
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon-2x.png',
  iconUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-icon.png',
  shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png',
});

function createAlertIcon(severity, type) {
  const colors = { critical: '#ef4444', high: '#f59e0b', medium: '#3b82f6', low: '#10b981' };
  const color = colors[severity] || '#64748b';
  const icon = getAlertIcon(type);
  return L.divIcon({
    html: `<div style="
      background:${color}20;border:2px solid ${color};border-radius:50%;
      width:36px;height:36px;display:flex;align-items:center;justify-content:center;
      font-size:16px;box-shadow:0 0 12px ${color}80;
      animation: ${severity === 'critical' ? 'criticalPulse 1.5s infinite' : 'none'};
    ">${icon}</div>`,
    className: '',
    iconSize: [36, 36],
    iconAnchor: [18, 18],
  });
}

function createSensorIcon(type, status) {
  const color = status === 'online' ? '#10b981' : status === 'alert' ? '#ef4444' : '#64748b';
  const icons = { smoke: '💨', motion: '👁', panic: '🔴', co: '☣', flood: '💧', temperature: '🌡' };
  return L.divIcon({
    html: `<div style="
      background:#1a2235;border:1px solid ${color};border-radius:6px;
      width:28px;height:28px;display:flex;align-items:center;justify-content:center;
      font-size:12px;opacity:0.9;
    ">${icons[type] || '📡'}</div>`,
    className: '',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

export default function LiveMap() {
  const { alerts, setAlerts } = useAlertStore();
  const { sensors, setSensors } = useSensorStore();
  const [activeAlertId, setActiveAlertId] = useState(null);
  const [showSensors, setShowSensors] = useState(true);
  const [showResolved, setShowResolved] = useState(false);
  const [loading, setLoading] = useState(true);
  const center = [40.7126, -74.0063];

  useEffect(() => { load(); }, []);

  async function load() {
    try {
      const [alertData, sensorData] = await Promise.all([
        alertApi.list({ limit: 100 }),
        sensorApi.list(),
      ]);
      setAlerts(alertData.alerts);
      setSensors(sensorData.sensors);
    } catch { toast.error('Failed to load map data'); }
    finally { setLoading(false); }
  }

  const visibleAlerts = alerts.filter(a => showResolved ? true : a.status !== 'resolved' && a.status !== 'false_alarm');

  return (
    <div className="flex flex-col h-full" style={{ height: 'calc(100vh - 64px)' }}>
      {/* Controls */}
      <div className="h-12 border-b border-slate-800 flex items-center px-4 gap-3">
        <span className="text-sm font-semibold text-white" style={{ fontFamily: 'Space Grotesk' }}>🗺️ Live Map</span>
        <div className="flex items-center gap-2 ml-4">
          {[
            { label: 'Sensors', value: showSensors, set: setShowSensors },
            { label: 'Resolved', value: showResolved, set: setShowResolved },
          ].map(({ label, value, set }) => (
            <button key={label} onClick={() => set(!value)}
              className={`text-xs px-3 py-1 rounded-lg transition-all ${value ? 'bg-red-500/20 text-red-400' : 'text-slate-500 hover:text-white bg-slate-800'}`}>
              {label}
            </button>
          ))}
        </div>

        <div className="ml-auto flex items-center gap-3 text-xs text-slate-400">
          <span className="flex items-center gap-1"><span className="w-2 h-2 bg-red-500 rounded-full" /> Active ({alerts.filter(a=>a.status==='active').length})</span>
          <span className="flex items-center gap-1"><span className="w-2 h-2 bg-emerald-500 rounded-full" /> Sensor ({sensors.length})</span>
        </div>
      </div>

      {/* Map */}
      <div className="flex-1 relative">
        {loading ? (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-900/80 z-50">
            <div className="text-white animate-pulse">Loading map...</div>
          </div>
        ) : null}

        <MapContainer center={center} zoom={17} style={{ height: '100%', width: '100%' }}
          zoomControl={true}>
          <TileLayer
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          />

          {/* Alert markers */}
          {visibleAlerts.map(alert => alert.lat && alert.lng ? (
            <React.Fragment key={alert.id}>
              <Marker
                position={[alert.lat, alert.lng]}
                icon={createAlertIcon(alert.severity, alert.type)}
                eventHandlers={{ click: () => setActiveAlertId(alert.id) }}>
                <Popup>
                  <div style={{ fontFamily: 'Inter, sans-serif', minWidth: 200 }}>
                    <div className="font-bold text-sm">{alert.title}</div>
                    <div className="text-xs text-gray-500 mt-1">{alert.location}</div>
                    <div className="text-xs mt-1">
                      <span style={{ color: SEVERITY_CONFIG[alert.severity]?.color }}>{alert.severity.toUpperCase()}</span>
                      <span className="mx-1">·</span>
                      <span>{STATUS_CONFIG[alert.status]?.label}</span>
                    </div>
                    <div className="text-xs text-gray-400 mt-1">{timeAgo(alert.created_at)}</div>
                    <button onClick={() => setActiveAlertId(alert.id)}
                      style={{ marginTop: 8, padding: '4px 10px', background: '#ef4444', color: 'white', border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 12 }}>
                      View Details →
                    </button>
                  </div>
                </Popup>
              </Marker>
              {/* Radius circle for critical */}
              {alert.severity === 'critical' && alert.status === 'active' && (
                <Circle center={[alert.lat, alert.lng]} radius={30}
                  color={SEVERITY_CONFIG[alert.severity]?.color} fillColor={SEVERITY_CONFIG[alert.severity]?.color} fillOpacity={0.05} weight={1} />
              )}
            </React.Fragment>
          ) : null)}

          {/* Sensor markers */}
          {showSensors && sensors.map(sensor => sensor.lat && sensor.lng ? (
            <Marker key={sensor.id}
              position={[sensor.lat, sensor.lng]}
              icon={createSensorIcon(sensor.type, sensor.status)}>
              <Popup>
                <div style={{ fontFamily: 'Inter, sans-serif' }}>
                  <div className="font-bold text-sm">{sensor.name}</div>
                  <div className="text-xs text-gray-500">{sensor.location} · Floor {sensor.floor}</div>
                  <div className="text-xs mt-1" style={{ color: sensor.status === 'online' ? '#10b981' : '#ef4444' }}>
                    ● {sensor.status.toUpperCase()}
                  </div>
                </div>
              </Popup>
            </Marker>
          ) : null)}
        </MapContainer>

        {/* Legend overlay */}
        <div className="absolute bottom-4 left-4 z-[1000] rounded-xl p-3 text-xs space-y-1.5"
          style={{ background: 'rgba(10,13,20,0.9)', border: '1px solid #1e2d45', backdropFilter: 'blur(8px)' }}>
          <div className="font-semibold text-slate-300 mb-2">Legend</div>
          {Object.entries(SEVERITY_CONFIG).map(([key, val]) => (
            <div key={key} className="flex items-center gap-2">
              <div className="w-3 h-3 rounded-full" style={{ background: val.color }} />
              <span className="text-slate-400 capitalize">{key}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Alert detail */}
      {activeAlertId && (
        <AlertDetail alertId={activeAlertId} onClose={() => setActiveAlertId(null)} />
      )}
    </div>
  );
}
