import { useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import toast from 'react-hot-toast';
import { useAuthStore, useAlertStore, useSocketStore, useSensorStore, useSimulationStore } from '../store';

const SEVERITY_SOUNDS = { critical: '🔴', high: '🟠', medium: '🟡', low: '🟢' };

export function useSocket() {
  const { token, user } = useAuthStore();
  const { addAlert, updateAlert } = useAlertStore();
  const { setSocket, setConnected } = useSocketStore();
  const { setSensors } = useSensorStore();
  const { addLog } = useSimulationStore();
  const socketRef = useRef(null);

  useEffect(() => {
    if (!token) return;

    const socket = io('/', {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      timeout: 20000,
      // Keep alive
      pingTimeout: 60000,
      pingInterval: 25000,
    });

    socketRef.current = socket;
    setSocket(socket);

    socket.on('connect', () => {
      setConnected(true);
      console.log('✅ Socket connected');
    });

    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on('alert:new', (alert) => {
      addAlert(alert);
      const icon = SEVERITY_SOUNDS[alert.severity] || '⚠️';
      const toastFn = alert.severity === 'critical' ? toast.error : alert.severity === 'high' ? toast.error : toast;
      toastFn(
        `${icon} ${alert.title}\n${alert.location}`,
        {
          duration: alert.severity === 'critical' ? 8000 : 5000,
          style: {
            background: alert.severity === 'critical' ? '#1a0a0a' : '#1a1a0a',
            border: `1px solid ${alert.severity === 'critical' ? '#ef4444' : '#f59e0b'}`,
            color: '#e2e8f0',
          }
        }
      );

      // Browser notification
      if (Notification.permission === 'granted' && (user?.role !== 'guest' || alert.severity === 'critical')) {
        new Notification(`CrisisGuard: ${alert.title}`, {
          body: `${alert.location} • ${alert.severity.toUpperCase()}`,
          icon: '/shield.svg',
        });
      }
    });

    socket.on('alert:updated', (alert) => {
      updateAlert(alert);
      if (alert.status === 'resolved') {
        toast.success(`✅ Alert resolved: ${alert.title}`, { duration: 4000 });
      }
    });

    socket.on('alert:responder_assigned', ({ alert_id, responder }) => {
      toast(`👤 Responder assigned to alert`, { duration: 3000 });
    });

    socket.on('sensors:update', (sensors) => {
      setSensors(sensors);
    });

    socket.on('guest:sos', (data) => {
      if (user?.role === 'staff' || user?.role === 'dispatcher' || user?.role === 'admin') {
        const who = data.name ? `${data.name} (Room ${data.room || '?'})` : 'Guest';
        const locInfo = data.lat && data.lng ? ' · GPS ✓' : '';
        const isVoice = data.voiceTriggered;
        const prefix = isVoice ? '🎙️' : '🆘';
        const typeStr = (data.type || 'emergency').toUpperCase();
        const langStr = isVoice && data.detectedLanguage ? ` · lang: ${data.detectedLanguage}` : '';
        const transcriptLine = isVoice && data.message
          ? `\n"${String(data.message).replace('🎙️ VOICE SOS: ', '').substring(0, 70)}"`
          : '';
        toast.error(
          `${prefix} SOS — ${who}\n${typeStr}${locInfo}${langStr}${transcriptLine}`,
          { duration: 15000, style: { background: '#1a0000', border: '2px solid #ef4444', color: '#fca5a5' } }
        );
      }
    });

    socket.on('simulation:alert_triggered', ({ message }) => {
      addLog({ type: 'alert_triggered', message });
    });

    socket.on('simulation:started', () => {
      addLog({ type: 'system', message: '🎮 Auto-simulation started' });
    });

    socket.on('simulation:stopped', () => {
      addLog({ type: 'system', message: '⏹️ Auto-simulation stopped' });
    });

    socket.on('camera:danger_marked', ({ camera, dangerZone }) => {
      if (user?.role === 'staff' || user?.role === 'dispatcher' || user?.role === 'admin') {
        const area = dangerZone?.area_name || camera?.target_area || 'Mapped Area';
        const threat = (dangerZone?.threat_type || camera?.active_threat || 'THREAT').toUpperCase();
        toast.error(
          `📹 ${camera?.name || 'Camera'}: ${threat} detected at ${area} — Danger Zone marked & Broadcast sent`,
          { duration: 9000, style: { background: '#1a0a0a', border: '2px solid #ef4444', color: '#fecaca' } }
        );
      }
    });

    socket.on('broadcast:alert', (data) => {
      if (user?.role !== 'guest') {
        toast.error(
          `📡 ${data.title}\n${data.emergencyLocation ? `Area: ${data.emergencyLocation}` : ''}`,
          { duration: 10000, style: { background: '#1a1118', border: '1px solid #f97316', color: '#fed7aa' } }
        );
      }
    });

    // Request notification permission
    if (Notification.permission === 'default') {
      Notification.requestPermission();
    }

    return () => {
      socket.disconnect();
      setSocket(null);
      setConnected(false);
    };
  }, [token]);

  return socketRef.current;
}
