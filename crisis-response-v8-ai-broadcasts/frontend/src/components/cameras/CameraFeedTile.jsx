import React, { useEffect, useRef, useState } from 'react';
import {
  Flame, ShieldAlert, CheckCircle, Eye, EyeOff, Cpu,
  MapPin, Compass, Radio, AlertTriangle, VideoOff
} from 'lucide-react';
import { createMonitorState, analyzeMediaElement, captureSnapshotBase64 } from '../../utils/cameraMonitor';
import { cameraApi } from '../../utils/api';

/**
 * Single live tile in the concurrent Multi-Camera Grid.
 * Supports:
 *   - webcam     (browser getUserMedia with deviceId)
 *   - video      (uploaded or URL looping MP4/WebM feed)
 *   - stream     (MJPEG / HTTP image feed URL)
 *   - ai_stream  (live annotated JPEG frames pushed via Socket.IO from combined_detection.py)
 */
export default function CameraFeedTile({
  camera,
  isSelected,
  yoloOnline = false,
  liveSocketFrame,
  onSelect,
  onTriggerDetection,
  onClearDanger,
}) {
  const videoRef = useRef(null);
  const imgRef = useRef(null);
  const monitorStateRef = useRef(null);
  const yoloBusyRef = useRef(false);

  const [aiMonitorEnabled, setAiMonitorEnabled] = useState(true);
  const [streamError, setStreamError] = useState(null);
  const [liveStats, setLiveStats] = useState({ fireScore: 0, violenceScore: 0, fireSec: 0, violenceSec: 0, corsBlocked: false, mode: 'browser', fireBoxes: [], personBoxes: [], thresholdSec: 4 });
  const [sendingThreat, setSendingThreat] = useState(false);

  const isDanger = Boolean(camera.active_threat);
  const isFireDanger = camera.active_threat === 'fire';

  // Attach local browser webcam stream when source_type === 'webcam'
  useEffect(() => {
    let mediaStream = null;
    let cancelled = false;
    setStreamError(null);

    if (camera.source_type !== 'webcam') {
      if (videoRef.current && videoRef.current.srcObject) {
        videoRef.current.srcObject = null;
      }
      return undefined;
    }

    async function startWebcam() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStreamError('Browser webcam API unavailable');
        return;
      }
      try {
        const constraints = {
          audio: false,
          video: camera.device_id
            ? { deviceId: { exact: camera.device_id }, width: { ideal: 640 }, height: { ideal: 480 } }
            : { width: { ideal: 640 }, height: { ideal: 480 } },
        };
        mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
        if (cancelled) {
          mediaStream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream;
          await videoRef.current.play().catch(() => {});
        }
      } catch (err) {
        if (!cancelled) {
          setStreamError(err?.message || 'Camera permission denied / busy');
        }
      }
    }

    startWebcam();
    return () => {
      cancelled = true;
      if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop());
    };
  }, [camera.source_type, camera.device_id, camera.source_url]);

  // Concurrent AI monitoring loop: uses REAL PyTorch YOLOv5s + YOLOv8n service when online,
  // otherwise falls back to lightweight browser flame/motion detector.
  useEffect(() => {
    if (!aiMonitorEnabled || camera.source_type === 'ai_stream') return undefined;

    if (!monitorStateRef.current) {
      monitorStateRef.current = createMonitorState();
    }

    const timer = setInterval(async () => {
      const el = (camera.source_type === 'stream') ? imgRef.current : videoRef.current;
      if (!el) return;

      const isVideo = el.tagName === 'VIDEO';
      if (isVideo && (el.readyState < 2 || el.paused || el.ended)) return;
      if (!isVideo && !el.complete) return;

      if (yoloOnline) {
        if (yoloBusyRef.current) return;
        const snap = captureSnapshotBase64(el);
        if (!snap) return;

        yoloBusyRef.current = true;
        try {
          const res = await cameraApi.yoloInfer(camera.id, snap);
          if (res?.yoloOnline) {
            setLiveStats({
              fireScore: res.fire_conf || 0,
              violenceScore: res.violence_conf || 0,
              fireSec: res.fire_sustained_sec || 0,
              violenceSec: res.violence_sustained_sec || 0,
              corsBlocked: false,
              mode: 'yolo',
              fireBoxes: res.fire_boxes || [],
              personBoxes: res.person_boxes || [],
              thresholdSec: res.sustained_threshold || 4,
            });
          }
        } catch {
          // ignore transient frame error
        } finally {
          yoloBusyRef.current = false;
        }
        return;
      }

      const res = analyzeMediaElement(el, monitorStateRef.current, {
        sustainedMs: 2800,
        cooldownMs: 25000,
      });
      if (!res) return;

      setLiveStats({
        fireScore: res.fireScore,
        violenceScore: res.violenceScore,
        fireSec: res.fireSec,
        violenceSec: res.violenceSec,
        corsBlocked: res.corsBlocked,
        mode: 'browser',
        fireBoxes: [],
        personBoxes: [],
        thresholdSec: 2.8,
      });

      if (res.trigger && !sendingThreat) {
        setSendingThreat(true);
        try {
          await onTriggerDetection?.(camera.id, res.trigger);
        } finally {
          setSendingThreat(false);
        }
      }
    }, yoloOnline ? 400 : 500);

    return () => clearInterval(timer);
  }, [aiMonitorEnabled, yoloOnline, camera.id, camera.source_type, sendingThreat, onTriggerDetection]);

  async function handleManualThreat(threatType) {
    if (sendingThreat) return;
    setSendingThreat(true);
    try {
      const el = (camera.source_type === 'stream' || camera.source_type === 'ai_stream')
        ? imgRef.current
        : videoRef.current;
      const snap = el ? captureSnapshotBase64(el) : null;
      await onTriggerDetection?.(camera.id, {
        threat_type: threatType,
        confidence: 0.94,
        sustained_sec: 7.0,
        actions: threatType === 'VIOLENCE' ? ['STREET_FIGHT'] : [],
        fire_regions: threatType === 'FIRE' ? 2 : 0,
        frameBase64: snap,
      });
    } finally {
      setSendingThreat(false);
    }
  }

  return (
    <div
      onClick={() => onSelect?.(camera.id)}
      className={`rounded-xl overflow-hidden flex flex-col transition-all cursor-pointer ${
        isDanger
          ? 'ring-2 ring-red-500 shadow-[0_0_24px_rgba(239,68,68,0.35)]'
          : (isSelected ? 'ring-2 ring-sky-400' : 'hover:border-slate-500')
      }`}
      style={{
        background: isDanger ? '#1a0c12' : '#111827',
        border: `1px solid ${isDanger ? '#ef4444' : (isSelected ? '#38bdf8' : '#1e293b')}`,
      }}
    >
      {/* Top Tile Header */}
      <div className="px-3 py-2 border-b border-slate-800/90 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`w-2 h-2 rounded-full shrink-0 ${isDanger ? 'bg-red-500 animate-ping' : 'bg-emerald-400'}`} />
          <span className="text-xs font-bold text-white truncate">{camera.name}</span>
          <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 flex items-center gap-1 shrink-0">
            <Compass size={10} /> {Math.round(camera.direction_deg)}°
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {camera.auto_broadcast !== 0 && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/30 flex items-center gap-1"
              title="Automatic Broadcast enabled on threat detection">
              <Radio size={9} /> Auto
            </span>
          )}
          {camera.source_type !== 'ai_stream' && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setAiMonitorEnabled((v) => !v); }}
              className={`text-[10px] px-1.5 py-0.5 rounded border flex items-center gap-1 transition-all ${
                aiMonitorEnabled
                  ? (yoloOnline
                    ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-300 font-semibold'
                    : 'bg-amber-500/15 border-amber-500/40 text-amber-300')
                  : 'bg-slate-800 border-slate-700 text-slate-400'
              }`}
              title={yoloOnline ? 'Running YOLOv5s Fire + YOLOv8n Violence models' : 'Browser fallback monitor (start yolo_camera_service.py for real YOLO)'}
            >
              <Cpu size={9} /> {aiMonitorEnabled ? (yoloOnline ? 'YOLO ON' : 'JS ON') : 'AI OFF'}
            </button>
          )}
        </div>
      </div>

      {/* Video / Feed Viewport */}
      <div className="relative aspect-video bg-black flex items-center justify-center overflow-hidden">
        {camera.source_type === 'webcam' && (
          streamError ? (
            <div className="text-center p-4">
              <VideoOff size={24} className="text-slate-500 mx-auto mb-1.5" />
              <p className="text-xs text-red-400">{streamError}</p>
              <p className="text-[10px] text-slate-500 mt-1">Switch source to Video Clip or AI Stream in Inspector</p>
            </div>
          ) : (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-cover"
            />
          )
        )}

        {camera.source_type === 'video' && (
          camera.source_url ? (
            <video
              ref={videoRef}
              src={camera.source_url}
              autoPlay
              loop
              muted
              playsInline
              crossOrigin="anonymous"
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="text-center p-4">
              <VideoOff size={24} className="text-slate-600 mx-auto mb-1" />
              <p className="text-xs text-slate-400">No video assigned yet</p>
            </div>
          )
        )}

        {camera.source_type === 'stream' && (
          camera.source_url ? (
            streamError ? (
              <div className="text-center p-4">
                <VideoOff size={24} className="text-slate-500 mx-auto mb-1.5" />
                <p className="text-xs text-red-400">{streamError}</p>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); setStreamError(null); }}
                  className="mt-2 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200"
                >
                  Retry Stream
                </button>
              </div>
            ) : (
              <img
                ref={imgRef}
                src={
                  camera.source_url.startsWith('/')
                    ? camera.source_url
                    : `/api/cameras/proxy-stream?url=${encodeURIComponent(
                        /^https?:\/\//i.test(camera.source_url.trim())
                          ? camera.source_url.trim()
                          : `http://${camera.source_url.trim()}`
                      )}`
                }
                alt={camera.name}
                className="w-full h-full object-cover"
                onLoad={() => setStreamError(null)}
                onError={() => setStreamError('Stream unreachable — verify IP/URL and Wi-Fi')}
              />
            )
          ) : (
            <div className="text-center p-4">
              <VideoOff size={24} className="text-slate-600 mx-auto mb-1" />
              <p className="text-xs text-slate-400">Enter MJPEG / HTTP stream URL</p>
            </div>
          )
        )}

        {camera.source_type === 'ai_stream' && (
          liveSocketFrame?.frameBase64 ? (
            <img
              ref={imgRef}
              src={`data:image/jpeg;base64,${liveSocketFrame.frameBase64}`}
              alt={camera.name}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="text-center p-3 px-4">
              <Cpu size={22} className="text-sky-400/70 mx-auto mb-1.5" />
              <p className="text-xs text-slate-300 font-medium">Awaiting Python AI Stream</p>
              <p className="text-[10px] text-slate-500 mt-1 font-mono break-all">
                --camera-id {camera.id}
              </p>
            </div>
          )
        )}

        {/* Real YOLO Bounding Boxes Overlay (when YOLOv5s + YOLOv8n service is active) */}
        {aiMonitorEnabled && yoloOnline && (liveStats.fireBoxes?.length > 0 || liveStats.personBoxes?.length > 0) && (
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full pointer-events-none">
            {(liveStats.personBoxes || []).map((b, i) => (
              <rect
                key={`p-${i}`}
                x={b.x1 * 100}
                y={b.y1 * 100}
                width={(b.x2 - b.x1) * 100}
                height={(b.y2 - b.y1) * 100}
                fill="none"
                stroke={liveStats.violenceSec > 0 ? '#ef4444' : '#38bdf8'}
                strokeWidth="0.7"
              />
            ))}
            {(liveStats.fireBoxes || []).map((b, i) => (
              <g key={`f-${i}`}>
                <rect
                  x={b.x1 * 100}
                  y={b.y1 * 100}
                  width={(b.x2 - b.x1) * 100}
                  height={(b.y2 - b.y1) * 100}
                  fill="rgba(249,115,22,0.16)"
                  stroke="#f97316"
                  strokeWidth="1.1"
                />
                <text
                  x={b.x1 * 100}
                  y={Math.max(5, b.y1 * 100 - 1.5)}
                  fill="#fdba74"
                  fontSize="4"
                  fontWeight="bold"
                >
                  FIRE {Math.round((b.conf || 0) * 100)}%
                </text>
              </g>
            ))}
          </svg>
        )}

        {/* Active Danger Overlay Banner */}
        {isDanger && (
          <div className="absolute inset-x-0 top-0 px-2.5 py-1.5 bg-red-600/90 text-white text-xs font-bold flex items-center justify-between animate-pulse">
            <span className="flex items-center gap-1.5 truncate">
              {isFireDanger ? '🔥 FIRE DETECTED' : '🚨 VIOLENCE DETECTED'} · {camera.target_area}
            </span>
            <span className="text-[10px] uppercase bg-black/30 px-1.5 py-0.5 rounded">Danger Zone</span>
          </div>
        )}

        {/* Sustained AI Progress HUD */}
        {aiMonitorEnabled && !isDanger && (liveStats.fireSec > 0.2 || liveStats.violenceSec > 0.2) && (
          <div className="absolute inset-x-2 bottom-2 px-2.5 py-1.5 rounded-lg bg-black/80 border border-orange-500/50 text-[11px] text-orange-300 flex items-center justify-between">
            <span>
              {liveStats.fireSec >= liveStats.violenceSec
                ? `🔥 ${yoloOnline ? 'YOLOv5s Fire' : 'Flame'} (${Math.round(liveStats.fireScore * 100)}%)`
                : `⚡ ${yoloOnline ? 'YOLOv8n Violence' : 'Kinetic Motion'} (${Math.round(liveStats.violenceScore * 100)}%)`}
            </span>
            <span className="font-mono font-bold">
              {Math.max(liveStats.fireSec, liveStats.violenceSec).toFixed(1)}s / {(liveStats.thresholdSec || 4).toFixed(1)}s
            </span>
          </div>
        )}

        {/* Pointed Target Area Tag */}
        <div className="absolute left-2 bottom-2 px-2 py-0.5 rounded bg-slate-950/85 border border-slate-700/80 text-[11px] text-slate-200 flex items-center gap-1 max-w-[75%] truncate">
          <MapPin size={10} className={isDanger ? 'text-red-400' : 'text-emerald-400'} />
          <span className="truncate">{camera.target_area}</span>
        </div>
      </div>

      {/* Bottom Action Bar */}
      <div className="px-3 py-2 border-t border-slate-800/80 flex items-center justify-between gap-1.5 text-[11px]">
        <span className="text-slate-400 truncate">
          Floor {camera.floor} · {camera.zone}
        </span>

        <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            disabled={sendingThreat}
            onClick={() => handleManualThreat('FIRE')}
            className="px-2 py-1 rounded bg-orange-500/15 hover:bg-orange-500/30 border border-orange-500/30 text-orange-300 font-medium transition-all disabled:opacity-40"
            title="Trigger Fire detection + mark pointed area Danger + auto-broadcast"
          >
            🔥 Fire
          </button>
          <button
            type="button"
            disabled={sendingThreat}
            onClick={() => handleManualThreat('VIOLENCE')}
            className="px-2 py-1 rounded bg-red-500/15 hover:bg-red-500/30 border border-red-500/30 text-red-300 font-medium transition-all disabled:opacity-40"
            title="Trigger Violence detection + mark pointed area Danger + auto-broadcast"
          >
            🚨 Violence
          </button>
          {isDanger && (
            <button
              type="button"
              onClick={() => onClearDanger?.(camera.id)}
              className="px-2 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-500/40 text-emerald-300 font-semibold transition-all"
            >
              Clear
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
