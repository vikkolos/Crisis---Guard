import React, { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import {
  Camera, Upload, Plus, Trash2, Save, Compass, Radio, ShieldAlert,
  LayoutGrid, Columns, Map as MapIcon, X, Copy, Crosshair, Film, Video, Cpu, Globe
} from 'lucide-react';
import { cameraApi } from '../../utils/api';
import { useAuthStore, useSocketStore } from '../../store';
import BuildingLayoutMapper from './BuildingLayoutMapper';
import CameraFeedTile from './CameraFeedTile';

const SOURCE_TYPES = [
  { id: 'webcam', label: 'Webcam', icon: <Video size={13} /> },
  { id: 'video', label: 'Video Clip', icon: <Film size={13} /> },
  { id: 'stream', label: 'Stream URL', icon: <Globe size={13} /> },
  { id: 'ai_stream', label: 'Python AI', icon: <Cpu size={13} /> },
];

export default function CameraCommandDashboard() {
  const { user } = useAuthStore();
  const { socket } = useSocketStore();
  const canEdit = ['admin', 'dispatcher'].includes(user?.role);

  const [layouts, setLayouts] = useState([]);
  const [selectedLayoutId, setSelectedLayoutId] = useState(null);
  const [cameras, setCameras] = useState([]);
  const [dangerZones, setDangerZones] = useState([]);
  const [selectedCameraId, setSelectedCameraId] = useState(null);
  const [liveFrames, setLiveFrames] = useState({}); // { [cameraId]: { frameBase64, ... } }
  const [viewMode, setViewMode] = useState('split'); // 'split' | 'map' | 'grid'
  const [showAllFeeds, setShowAllFeeds] = useState(true);
  const [placingMode, setPlacingMode] = useState(false);
  const [yoloOnline, setYoloOnline] = useState(false);
  const [loading, setLoading] = useState(true);

  // Connected browser webcam devices
  const [videoDevices, setVideoDevices] = useState([]);

  // Upload Building Layout Modal state
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [layoutFile, setLayoutFile] = useState(null);
  const [layoutName, setLayoutName] = useState('');
  const [layoutFloor, setLayoutFloor] = useState(1);
  const [uploadingLayout, setUploadingLayout] = useState(false);

  // Quick Add Camera Modal (when clicking layout in place mode)
  const [pendingPoint, setPendingPoint] = useState(null); // { x, y }
  const [newCamForm, setNewCamForm] = useState({
    name: '',
    target_area: '',
    zone: 'Main Floor',
    direction_deg: 0,
    fov_deg: 70,
    range_pct: 0.22,
    source_type: 'webcam',
    source_url: '',
    device_id: '',
    auto_broadcast: true,
  });

  // Inspector draft for selected camera
  const [draft, setDraft] = useState(null);
  const [savingCam, setSavingCam] = useState(false);
  const [uploadingMedia, setUploadingMedia] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [layoutRes, camRes] = await Promise.all([
        cameraApi.getLayouts(),
        cameraApi.list(),
      ]);
      const loadedLayouts = layoutRes.layouts || [];
      setLayouts(loadedLayouts);
      setCameras(camRes.cameras || []);
      setDangerZones(camRes.dangerZones || []);

      setSelectedLayoutId((prev) => {
        if (prev && loadedLayouts.some((l) => l.id === prev)) return prev;
        return loadedLayouts[0]?.id || null;
      });
    } catch {
      toast.error('Failed to load camera & layout data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  // Poll PyTorch YOLOv5s + YOLOv8n inference server status
  useEffect(() => {
    let active = true;
    const checkYolo = () => {
      cameraApi.yoloStatus()
        .then((res) => { if (active) setYoloOnline(Boolean(res?.online)); })
        .catch(() => { if (active) setYoloOnline(false); });
    };
    checkYolo();
    const id = setInterval(checkYolo, 8000);
    return () => { active = false; clearInterval(id); };
  }, []);

  // Enumerate connected webcams for feed dropdown
  const refreshVideoDevices = useCallback(async (requestPerm = false) => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      if (requestPerm && navigator.mediaDevices.getUserMedia) {
        const tmp = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        tmp.getTracks().forEach((t) => t.stop());
      }
      const devs = await navigator.mediaDevices.enumerateDevices();
      const cams = devs.filter((d) => d.kind === 'videoinput');
      setVideoDevices(cams);
      if (requestPerm) {
        toast.success(`Detected ${cams.length} camera device${cams.length === 1 ? '' : 's'}`);
      }
    } catch (err) {
      if (requestPerm) toast.error(err?.message || 'Allow browser camera permission to list webcams');
    }
  }, []);

  useEffect(() => { refreshVideoDevices(false); }, [refreshVideoDevices]);

  // Sync inspector draft when selectedCameraId or cameras list changes
  const selectedCamera = cameras.find((c) => c.id === selectedCameraId) || null;
  useEffect(() => {
    if (!selectedCamera) {
      setDraft(null);
      return;
    }
    setDraft({
      id: selectedCamera.id,
      name: selectedCamera.name,
      target_area: selectedCamera.target_area,
      floor: selectedCamera.floor,
      zone: selectedCamera.zone || 'General',
      direction_deg: Math.round(selectedCamera.direction_deg || 0),
      fov_deg: Math.round(selectedCamera.fov_deg || 70),
      range_pct: Number(selectedCamera.range_pct || 0.22),
      source_type: selectedCamera.source_type || 'webcam',
      source_url: selectedCamera.source_url || '',
      device_id: selectedCamera.device_id || '',
      auto_broadcast: selectedCamera.auto_broadcast !== 0,
    });
  }, [
    selectedCamera?.id,
    selectedCamera?.name,
    selectedCamera?.target_area,
    selectedCamera?.direction_deg,
    selectedCamera?.fov_deg,
    selectedCamera?.range_pct,
    selectedCamera?.source_type,
    selectedCamera?.source_url,
    selectedCamera?.device_id,
    selectedCamera?.auto_broadcast,
  ]);

  // Real-time Socket.IO sync for multi-camera dashboard
  useEffect(() => {
    if (!socket) return;

    const onLayoutAdded = (layout) => {
      setLayouts((prev) => [...prev.filter((l) => l.id !== layout.id), layout]);
      setSelectedLayoutId((prev) => prev || layout.id);
    };
    const onLayoutDeleted = ({ id }) => {
      setLayouts((prev) => prev.filter((l) => l.id !== id));
      setCameras((prev) => prev.filter((c) => c.layout_id !== id));
      setDangerZones((prev) => prev.filter((d) => d.layout_id !== id));
    };
    const onCamAdded = (cam) => {
      setCameras((prev) => [...prev.filter((c) => c.id !== cam.id), cam]);
    };
    const onCamUpdated = (cam) => {
      setCameras((prev) => prev.map((c) => (c.id === cam.id ? cam : c)));
    };
    const onCamDeleted = ({ id }) => {
      setCameras((prev) => prev.filter((c) => c.id !== id));
      setDangerZones((prev) => prev.filter((d) => d.camera_id !== id));
      setSelectedCameraId((prev) => (prev === id ? null : prev));
    };
    const onDangerMarked = ({ camera, dangerZone }) => {
      if (camera) {
        setCameras((prev) => prev.map((c) => (c.id === camera.id ? camera : c)));
      }
      if (dangerZone) {
        setDangerZones((prev) => [dangerZone, ...prev.filter((d) => d.camera_id !== dangerZone.camera_id)]);
      }
    };
    const onDangerCleared = ({ cameraId, camera }) => {
      if (camera) {
        setCameras((prev) => prev.map((c) => (c.id === camera.id ? camera : c)));
      } else {
        setCameras((prev) => prev.map((c) => (c.id === cameraId ? { ...c, active_threat: null } : c)));
      }
      setDangerZones((prev) => prev.filter((d) => d.camera_id !== cameraId));
    };
    const onFrame = (payload) => {
      if (!payload?.cameraId) return;
      setLiveFrames((prev) => ({ ...prev, [payload.cameraId]: payload }));
    };

    socket.on('camera:layout_added', onLayoutAdded);
    socket.on('camera:layout_deleted', onLayoutDeleted);
    socket.on('camera:added', onCamAdded);
    socket.on('camera:updated', onCamUpdated);
    socket.on('camera:deleted', onCamDeleted);
    socket.on('camera:danger_marked', onDangerMarked);
    socket.on('camera:danger_cleared', onDangerCleared);
    socket.on('camera:frame', onFrame);

    return () => {
      socket.off('camera:layout_added', onLayoutAdded);
      socket.off('camera:layout_deleted', onLayoutDeleted);
      socket.off('camera:added', onCamAdded);
      socket.off('camera:updated', onCamUpdated);
      socket.off('camera:deleted', onCamDeleted);
      socket.off('camera:danger_marked', onDangerMarked);
      socket.off('camera:danger_cleared', onDangerCleared);
      socket.off('camera:frame', onFrame);
    };
  }, [socket]);

  const currentLayout = layouts.find((l) => l.id === selectedLayoutId) || null;
  const layoutCameras = cameras.filter((c) => c.layout_id === selectedLayoutId);
  const layoutDangerZones = dangerZones.filter((d) => d.layout_id === selectedLayoutId && d.status === 'active');
  const feedCameras = showAllFeeds ? cameras : layoutCameras;

  // ── Upload User Building Layout ──────────────────────────────────────────
  async function handleUploadLayout(e) {
    e.preventDefault();
    if (!layoutFile) { toast.error('Select a building layout image'); return; }
    setUploadingLayout(true);
    try {
      const fd = new FormData();
      fd.append('file', layoutFile);
      fd.append('name', layoutName.trim() || layoutFile.name.replace(/\.[^/.]+$/, ''));
      fd.append('floor_number', String(layoutFloor || 1));

      const { layout } = await cameraApi.uploadLayout(fd);
      setLayouts((prev) => [...prev.filter((l) => l.id !== layout.id), layout]);
      setSelectedLayoutId(layout.id);
      setShowUploadModal(false);
      setLayoutFile(null);
      setLayoutName('');
      setLayoutFloor(1);
      setPlacingMode(true);
      toast.success('Building layout uploaded! Click on the floor plan to place cameras.');
    } catch (err) {
      toast.error(err?.error || 'Layout upload failed');
    } finally {
      setUploadingLayout(false);
    }
  }

  async function handleDeleteLayout(id) {
    if (!window.confirm('Delete this building layout and all cameras mapped on it?')) return;
    try {
      await cameraApi.deleteLayout(id);
      toast.success('Layout deleted');
    } catch {
      toast.error('Failed to delete layout');
    }
  }

  // ── Place New Camera on Click ────────────────────────────────────────────
  function handlePlaceCameraAt(x, y) {
    if (!currentLayout) return;
    const nextIdx = layoutCameras.length + 1;
    setPendingPoint({ x, y });
    setNewCamForm({
      name: `CAM-${String(nextIdx).padStart(2, '0')}`,
      target_area: '',
      zone: currentLayout.name || 'Main Wing',
      direction_deg: 0,
      fov_deg: 70,
      range_pct: 0.22,
      source_type: 'webcam',
      source_url: '',
      device_id: videoDevices[0]?.deviceId || '',
      auto_broadcast: true,
    });
  }

  async function handleConfirmNewCamera(e) {
    e.preventDefault();
    if (!pendingPoint || !currentLayout) return;
    if (!newCamForm.name.trim() || !newCamForm.target_area.trim()) {
      toast.error('Camera Name and Pointed Target Area are required');
      return;
    }
    try {
      const { camera } = await cameraApi.create({
        ...newCamForm,
        layout_id: currentLayout.id,
        floor: currentLayout.floor_number || 1,
        x: pendingPoint.x,
        y: pendingPoint.y,
      });
      setCameras((prev) => [...prev.filter((c) => c.id !== camera.id), camera]);
      setSelectedCameraId(camera.id);
      setPendingPoint(null);
      setPlacingMode(false);
      toast.success(`Mapped ${camera.name} -> ${camera.target_area}. Drag cyan handle to aim angle.`);
    } catch (err) {
      toast.error(err?.error || 'Failed to add camera');
    }
  }

  // ── Interactive Map Geometry Drag Handlers ───────────────────────────────
  function handleChangeGeometry(camId, patch) {
    setCameras((prev) => prev.map((c) => (c.id === camId ? { ...c, ...patch } : c)));
    if (selectedCameraId === camId) {
      setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    }
  }

  async function handleCommitGeometry(cam) {
    try {
      const { camera } = await cameraApi.update(cam.id, {
        x: cam.x,
        y: cam.y,
        direction_deg: cam.direction_deg,
        range_pct: cam.range_pct,
      });
      setCameras((prev) => prev.map((c) => (c.id === camera.id ? camera : c)));
    } catch {
      toast.error('Failed to save camera position/angle');
    }
  }

  async function handleSaveInspector() {
    if (!draft) return;
    if (!draft.name.trim() || !draft.target_area.trim()) {
      toast.error('Camera name and pointed target area are required');
      return;
    }
    setSavingCam(true);
    try {
      const { camera } = await cameraApi.update(draft.id, draft);
      setCameras((prev) => prev.map((c) => (c.id === camera.id ? camera : c)));
      toast.success(`Updated ${camera.name}`);
    } catch (err) {
      toast.error(err?.error || 'Save failed');
    } finally {
      setSavingCam(false);
    }
  }

  async function handleDeleteCamera(id) {
    if (!window.confirm('Remove this camera from the building layout?')) return;
    try {
      await cameraApi.remove(id);
      toast.success('Camera removed');
    } catch {
      toast.error('Delete failed');
    }
  }

  async function handleUploadTestVideo(file, targetSetter) {
    if (!file) return;
    setUploadingMedia(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const { url } = await cameraApi.uploadMedia(fd);
      targetSetter(url);
      toast.success('Test video uploaded & attached to camera');
    } catch (err) {
      toast.error(err?.error || 'Video upload failed');
    } finally {
      setUploadingMedia(false);
    }
  }

  // ── Detection Trigger & Auto Danger / Auto Broadcast Callback ────────────
  const handleTriggerDetection = useCallback(async (cameraId, payload) => {
    try {
      const res = await cameraApi.triggerDetection(cameraId, payload);
      if (res.danger_zone) {
        setDangerZones((prev) => [res.danger_zone, ...prev.filter((d) => d.camera_id !== cameraId)]);
      }
      if (res.camera) {
        setCameras((prev) => prev.map((c) => (c.id === cameraId ? res.camera : c)));
      }
      if (!res.throttled) {
        const threatUpper = String(payload?.threat_type || 'FIRE').toUpperCase();
        toast.error(
          `⚠️ ${threatUpper} at ${res.target_area} — Danger Zone marked & Broadcast dispatched!`,
          { duration: 7000 }
        );
      }
    } catch (err) {
      toast.error(err?.error || 'Failed to report camera threat');
    }
  }, []);

  const handleClearDanger = useCallback(async (cameraId) => {
    try {
      await cameraApi.clearDanger(cameraId);
      toast.success('Danger zone cleared');
    } catch {
      toast.error('Failed to clear danger zone');
    }
  }, []);

  const allActiveDanger = dangerZones.filter((d) => d.status === 'active');

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-slate-400 text-sm" style={{ height: 'calc(100vh - 64px)' }}>
        Loading Camera Command & Layout Mapper...
      </div>
    );
  }

  return (
    <div className="flex flex-col overflow-hidden" style={{ height: 'calc(100vh - 64px)', background: '#090d16' }}>
      {/* Top Workspace Bar */}
      <div className="px-4 py-2.5 border-b border-slate-800 flex items-center gap-3 flex-wrap shrink-0"
        style={{ background: '#0d1322' }}>
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg flex items-center justify-center bg-sky-500/15 border border-sky-500/30 text-sky-400">
            <Camera size={16} />
          </div>
          <div>
            <h1 className="text-sm font-bold text-white leading-tight" style={{ fontFamily: 'Space Grotesk' }}>
              Camera Mapping & Multi-Feed Command
            </h1>
            <p className="text-[11px] text-slate-400">
              Map viewing angles on your layout · Auto-mark danger area & auto-broadcast on detection
            </p>
          </div>
        </div>

        {/* Layout Selector */}
        <div className="flex items-center gap-2 ml-2">
          {layouts.length > 0 && (
            <select
              value={selectedLayoutId || ''}
              onChange={(e) => { setSelectedLayoutId(e.target.value); setSelectedCameraId(null); }}
              className="px-3 py-1.5 rounded-lg text-xs text-white bg-slate-900 border border-slate-700 focus:outline-none focus:border-sky-500"
            >
              {layouts.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} (Floor {l.floor_number})
                </option>
              ))}
            </select>
          )}

          {canEdit && (
            <button
              onClick={() => setShowUploadModal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-all"
            >
              <Upload size={13} /> Upload Layout
            </button>
          )}

          {canEdit && currentLayout && (
            <>
              <button
                onClick={() => setPlacingMode((v) => !v)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                  placingMode
                    ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                    : 'bg-slate-800 border-slate-700 text-slate-200 hover:border-sky-500'
                }`}
              >
                <Crosshair size={13} /> {placingMode ? 'Cancel Placing' : '+ Map Camera'}
              </button>

              <button
                onClick={() => handleDeleteLayout(currentLayout.id)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-red-400 hover:bg-slate-800 transition-all"
                title="Delete current layout"
              >
                <Trash2 size={14} />
              </button>
            </>
          )}
        </div>

        {/* Right Controls: YOLO Engine Badge + Danger Count + View Modes */}
        <div className="ml-auto flex items-center gap-2">
          <span
            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border flex items-center gap-1.5 ${
              yoloOnline
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
            }`}
            title={
              yoloOnline
                ? 'YOLOv5s (Fire) + YOLOv8n (Violence) PyTorch models active on all live camera feeds'
                : 'Start `cd 02ai && python yolo_camera_service.py` to run real YOLOv5s + YOLOv8n models on feeds'
            }
          >
            <Cpu size={12} /> {yoloOnline ? 'YOLOv5s + v8n Active' : 'YOLO Offline (JS Fallback)'}
          </span>

          {allActiveDanger.length > 0 && (
            <span className="px-2.5 py-1 rounded-full bg-red-500/20 border border-red-500/50 text-red-300 text-xs font-bold flex items-center gap-1.5 animate-pulse">
              <ShieldAlert size={13} /> {allActiveDanger.length} Danger Area{allActiveDanger.length > 1 ? 's' : ''}
            </span>
          )}

          <div className="flex items-center rounded-lg p-0.5 bg-slate-900 border border-slate-800 text-xs">
            {[
              { id: 'split', label: 'Split', icon: <Columns size={12} /> },
              { id: 'map', label: 'Layout', icon: <MapIcon size={12} /> },
              { id: 'grid', label: 'All Feeds', icon: <LayoutGrid size={12} /> },
            ].map((m) => (
              <button
                key={m.id}
                onClick={() => setViewMode(m.id)}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-all ${
                  viewMode === m.id ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:text-white'
                }`}
              >
                {m.icon} {m.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Split Body */}
      <div className="flex-1 flex overflow-hidden p-3 gap-3">
        {/* LEFT PANE: Interactive Building Layout + Selected Camera Angle Inspector */}
        {viewMode !== 'grid' && (
          <div className={`flex flex-col gap-3 overflow-hidden ${viewMode === 'map' ? 'w-full' : 'w-1/2 min-w-[420px]'}`}>
            <div className="flex-1 min-h-0">
              <BuildingLayoutMapper
                layout={currentLayout}
                cameras={layoutCameras}
                dangerZones={layoutDangerZones}
                selectedCameraId={selectedCameraId}
                placingMode={placingMode}
                canEdit={canEdit}
                onSelectCamera={setSelectedCameraId}
                onPlaceCameraAt={handlePlaceCameraAt}
                onChangeCameraGeometry={handleChangeGeometry}
                onCommitCameraGeometry={handleCommitGeometry}
                onClearDanger={handleClearDanger}
                onOpenUploadModal={() => setShowUploadModal(true)}
              />
            </div>

            {/* Selected Camera Inspector & Angle / Feed Controls */}
            {draft && canEdit && (
              <div className="rounded-xl p-3 border border-slate-800 shrink-0" style={{ background: '#0e1526' }}>
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <div className="flex items-center gap-2">
                    <Compass size={14} className="text-sky-400" />
                    <span className="text-xs font-bold text-white">Camera Field Inspector — {draft.name}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleSaveInspector}
                      disabled={savingCam}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold transition-all disabled:opacity-40"
                    >
                      <Save size={12} /> {savingCam ? 'Saving...' : 'Save'}
                    </button>
                    <button
                      onClick={() => handleDeleteCamera(draft.id)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-800 transition-all"
                      title="Delete camera"
                    >
                      <Trash2 size={13} />
                    </button>
                    <button
                      onClick={() => setSelectedCameraId(null)}
                      className="p-1 rounded text-slate-500 hover:text-white"
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 text-xs mb-2.5">
                  <div>
                    <label className="text-[10px] text-slate-400 uppercase block mb-0.5">Camera Name</label>
                    <input
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      className="crisis-input !py-1.5 !text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-slate-400 uppercase block mb-0.5">Pointed Area (Danger Label)</label>
                    <input
                      value={draft.target_area}
                      onChange={(e) => setDraft({ ...draft, target_area: e.target.value })}
                      placeholder="e.g. East Kitchen Corridor"
                      className="crisis-input !py-1.5 !text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-slate-400 uppercase block mb-0.5">Zone</label>
                    <input
                      value={draft.zone}
                      onChange={(e) => setDraft({ ...draft, zone: e.target.value })}
                      className="crisis-input !py-1.5 !text-xs"
                    />
                  </div>
                </div>

                {/* Angle, FOV, Reach Sliders */}
                <div className="grid grid-cols-3 gap-3 text-xs mb-2.5">
                  <div>
                    <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                      <span>View Angle</span>
                      <span className="text-sky-300 font-mono">{draft.direction_deg}°</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="359"
                      value={draft.direction_deg}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setDraft({ ...draft, direction_deg: val });
                        handleChangeGeometry(draft.id, { direction_deg: val });
                      }}
                      className="w-full accent-sky-500"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                      <span>FOV Cone</span>
                      <span className="text-sky-300 font-mono">{draft.fov_deg}°</span>
                    </div>
                    <input
                      type="range"
                      min="20"
                      max="150"
                      value={draft.fov_deg}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setDraft({ ...draft, fov_deg: val });
                        handleChangeGeometry(draft.id, { fov_deg: val });
                      }}
                      className="w-full accent-sky-500"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[10px] text-slate-400 mb-0.5">
                      <span>Reach</span>
                      <span className="text-sky-300 font-mono">{Math.round(draft.range_pct * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min="8"
                      max="55"
                      value={Math.round(draft.range_pct * 100)}
                      onChange={(e) => {
                        const val = Number(e.target.value) / 100;
                        setDraft({ ...draft, range_pct: val });
                        handleChangeGeometry(draft.id, { range_pct: val });
                      }}
                      className="w-full accent-sky-500"
                    />
                  </div>
                </div>

                {/* Source selector & Auto-broadcast */}
                <div className="flex items-center gap-2 flex-wrap text-xs">
                  <div className="flex gap-1">
                    {SOURCE_TYPES.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setDraft({ ...draft, source_type: st.id })}
                        className={`flex items-center gap-1 px-2 py-1 rounded border text-[11px] transition-all ${
                          draft.source_type === st.id
                            ? 'bg-sky-500/20 border-sky-400 text-sky-300'
                            : 'bg-slate-900 border-slate-700 text-slate-400'
                        }`}
                      >
                        {st.icon} {st.label}
                      </button>
                    ))}
                  </div>

                  {draft.source_type === 'webcam' && (
                    <div className="flex-1 flex items-center gap-1.5 min-w-[180px]">
                      <select
                        value={draft.device_id}
                        onChange={(e) => setDraft({ ...draft, device_id: e.target.value })}
                        className="flex-1 px-2 py-1 rounded bg-slate-900 border border-slate-700 text-white text-xs"
                      >
                        <option value="">Default Webcam</option>
                        {videoDevices.map((d, idx) => (
                          <option key={d.deviceId || idx} value={d.deviceId}>
                            {d.label || `Webcam ${idx + 1}`}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => refreshVideoDevices(true)}
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-sky-300 shrink-0"
                        title="Grant camera permission & refresh connected webcams"
                      >
                        Detect
                      </button>
                    </div>
                  )}

                  {draft.source_type === 'video' && (
                    <div className="flex-1 flex items-center gap-1.5 min-w-[180px]">
                      <input
                        value={draft.source_url}
                        onChange={(e) => setDraft({ ...draft, source_url: e.target.value })}
                        placeholder="/api/cameras/media/file/..."
                        className="crisis-input !py-1 !text-xs flex-1"
                      />
                      <label className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer shrink-0 text-[11px]">
                        {uploadingMedia ? '...' : 'Upload MP4'}
                        <input
                          type="file"
                          accept="video/*"
                          className="hidden"
                          onChange={(e) => handleUploadTestVideo(e.target.files?.[0], (url) => setDraft((p) => ({ ...p, source_url: url })))}
                        />
                      </label>
                    </div>
                  )}

                  {draft.source_type === 'stream' && (
                    <input
                      value={draft.source_url}
                      onChange={(e) => setDraft({ ...draft, source_url: e.target.value })}
                      placeholder="http://camera-ip:port/video"
                      className="crisis-input !py-1 !text-xs flex-1 min-w-[160px]"
                    />
                  )}

                  {draft.source_type === 'ai_stream' && (
                    <button
                      type="button"
                      onClick={() => {
                        const cmd = `python combined_detection.py --camera-id ${draft.id} --source 0 --push-stream`;
                        navigator.clipboard?.writeText(cmd);
                        toast.success('Copied Python AI multi-cam command');
                      }}
                      className="flex-1 flex items-center justify-between px-2.5 py-1 rounded bg-slate-900 border border-slate-700 text-[11px] font-mono text-sky-300 truncate"
                      title="Copy Python CLI command"
                    >
                      <span className="truncate">--camera-id {draft.id}</span>
                      <Copy size={11} className="shrink-0 ml-1" />
                    </button>
                  )}

                  <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer ml-auto">
                    <input
                      type="checkbox"
                      checked={draft.auto_broadcast}
                      onChange={(e) => setDraft({ ...draft, auto_broadcast: e.target.checked })}
                      className="accent-red-500"
                    />
                    <Radio size={11} className="text-red-400" /> Auto-Broadcast
                  </label>
                </div>
              </div>
            )}
          </div>
        )}

        {/* RIGHT PANE: Concurrent Multi-Camera Wall */}
        {viewMode !== 'map' && (
          <div className={`flex flex-col rounded-2xl overflow-hidden ${viewMode === 'grid' ? 'w-full' : 'w-1/2'}`}
            style={{ background: '#0b111e', border: '1px solid #1e2d45' }}>
            <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <LayoutGrid size={14} className="text-emerald-400" />
                <span className="text-xs font-bold text-white">
                  Concurrent Camera Feeds ({feedCameras.length})
                </span>
              </div>

              {layouts.length > 1 && (
                <button
                  onClick={() => setShowAllFeeds((v) => !v)}
                  className="text-[11px] px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 hover:text-white transition-all"
                >
                  {showAllFeeds ? 'Showing: All Layouts' : 'Showing: This Layout'}
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              {feedCameras.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center p-6">
                  <Camera size={36} className="text-slate-700 mb-3" />
                  <p className="text-sm font-semibold text-slate-300">No Cameras Mapped Yet</p>
                  <p className="text-xs text-slate-500 mt-1 max-w-sm">
                    {currentLayout
                      ? 'Click "+ Map Camera" above and click anywhere on your building layout to pin a camera and set its viewing angle.'
                      : 'First upload a building layout image on the left, then click on the layout to place multiple concurrent cameras.'}
                  </p>
                </div>
              ) : (
                <div className={`grid gap-3 ${viewMode === 'grid' ? 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3' : 'grid-cols-1 xl:grid-cols-2'}`}>
                  {feedCameras.map((cam) => (
                    <CameraFeedTile
                      key={cam.id}
                      camera={cam}
                      isSelected={cam.id === selectedCameraId}
                      yoloOnline={yoloOnline}
                      liveSocketFrame={liveFrames[cam.id]}
                      onSelect={(cid) => {
                        setSelectedCameraId(cid);
                        const found = cameras.find((x) => x.id === cid);
                        if (found && found.layout_id !== selectedLayoutId) {
                          setSelectedLayoutId(found.layout_id);
                        }
                      }}
                      onTriggerDetection={handleTriggerDetection}
                      onClearDanger={handleClearDanger}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* UPLOAD BUILDING LAYOUT MODAL */}
      <AnimatePresence>
        {showUploadModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
            onClick={(e) => e.target === e.currentTarget && setShowUploadModal(false)}
          >
            <motion.form
              initial={{ scale: 0.94, y: 12 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.94, y: 12 }}
              onSubmit={handleUploadLayout}
              className="w-full max-w-md rounded-2xl p-6 space-y-4"
              style={{ background: '#141c2f', border: '1px solid #1e2d45' }}
            >
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-white text-base">Upload User Building Layout</h3>
                <button type="button" onClick={() => setShowUploadModal(false)} className="text-slate-400 hover:text-white">
                  <X size={18} />
                </button>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5 uppercase">Layout / Wing Name *</label>
                <input
                  value={layoutName}
                  onChange={(e) => setLayoutName(e.target.value)}
                  placeholder="e.g. Ground Floor Main Wing"
                  className="crisis-input"
                  required
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5 uppercase">Floor Number</label>
                <input
                  type="number"
                  value={layoutFloor}
                  onChange={(e) => setLayoutFloor(e.target.value)}
                  className="crisis-input"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5 uppercase">Floor Plan Image (PNG / JPG / WEBP) *</label>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    setLayoutFile(f || null);
                    if (f && !layoutName) setLayoutName(f.name.replace(/\.[^/.]+$/, ''));
                  }}
                  className="block w-full text-xs text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-blue-600 file:text-white file:font-semibold hover:file:bg-blue-500"
                  required
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowUploadModal(false)}
                  className="px-4 py-2 rounded-lg text-xs text-slate-400 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={uploadingLayout}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-40"
                >
                  {uploadingLayout ? 'Uploading...' : 'Upload Layout'}
                </button>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* PLACE CAMERA AT (X, Y) MODAL */}
      <AnimatePresence>
        {pendingPoint && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
            onClick={(e) => e.target === e.currentTarget && setPendingPoint(null)}
          >
            <motion.form
              initial={{ scale: 0.94, y: 12 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.94, y: 12 }}
              onSubmit={handleConfirmNewCamera}
              className="w-full max-w-md rounded-2xl p-6 space-y-3.5"
              style={{ background: '#141c2f', border: '1px solid #1e2d45' }}
            >
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-white text-base">Map Camera on Building Layout</h3>
                <button type="button" onClick={() => setPendingPoint(null)} className="text-slate-400 hover:text-white">
                  <X size={18} />
                </button>
              </div>
              <p className="text-xs text-slate-400">
                Position pinned at ({Math.round(pendingPoint.x * 100)}%, {Math.round(pendingPoint.y * 100)}%). Specify the pointed location so broadcasts name the exact area.
              </p>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1 uppercase">Camera Name *</label>
                  <input
                    value={newCamForm.name}
                    onChange={(e) => setNewCamForm({ ...newCamForm, name: e.target.value })}
                    className="crisis-input"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1 uppercase">Zone</label>
                  <input
                    value={newCamForm.zone}
                    onChange={(e) => setNewCamForm({ ...newCamForm, zone: e.target.value })}
                    className="crisis-input"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1 uppercase">Pointed Target Area / Location *</label>
                <input
                  value={newCamForm.target_area}
                  onChange={(e) => setNewCamForm({ ...newCamForm, target_area: e.target.value })}
                  placeholder="e.g. East Wing Kitchen, Main Lobby, Corridor B"
                  className="crisis-input"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-400 mb-1 uppercase">Initial Angle: {newCamForm.direction_deg}°</label>
                  <input
                    type="range"
                    min="0"
                    max="359"
                    value={newCamForm.direction_deg}
                    onChange={(e) => setNewCamForm({ ...newCamForm, direction_deg: Number(e.target.value) })}
                    className="w-full accent-sky-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1 uppercase">FOV Spread: {newCamForm.fov_deg}°</label>
                  <input
                    type="range"
                    min="20"
                    max="150"
                    value={newCamForm.fov_deg}
                    onChange={(e) => setNewCamForm({ ...newCamForm, fov_deg: Number(e.target.value) })}
                    className="w-full accent-sky-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1 uppercase">Feed Source</label>
                <div className="grid grid-cols-4 gap-1.5 mb-2">
                  {SOURCE_TYPES.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setNewCamForm({ ...newCamForm, source_type: st.id })}
                      className={`py-1.5 rounded-lg text-[11px] flex items-center justify-center gap-1 border ${
                        newCamForm.source_type === st.id
                          ? 'bg-sky-500/20 border-sky-400 text-sky-300'
                          : 'bg-slate-900 border-slate-700 text-slate-400'
                      }`}
                    >
                      {st.icon} {st.label}
                    </button>
                  ))}
                </div>

                {newCamForm.source_type === 'webcam' && (
                  <div className="flex items-center gap-2">
                    <select
                      value={newCamForm.device_id}
                      onChange={(e) => setNewCamForm({ ...newCamForm, device_id: e.target.value })}
                      className="crisis-input flex-1"
                    >
                      <option value="">Default Webcam</option>
                      {videoDevices.map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `Webcam ${idx + 1}`}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => refreshVideoDevices(true)}
                      className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-sky-300 shrink-0"
                      title="Unlock browser permission & refresh camera list"
                    >
                      Detect
                    </button>
                  </div>
                )}

                {newCamForm.source_type === 'video' && (
                  <div className="flex items-center gap-2">
                    <input
                      value={newCamForm.source_url}
                      onChange={(e) => setNewCamForm({ ...newCamForm, source_url: e.target.value })}
                      placeholder="Video URL or upload file →"
                      className="crisis-input flex-1"
                    />
                    <label className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-white cursor-pointer shrink-0">
                      {uploadingMedia ? '...' : 'Upload'}
                      <input
                        type="file"
                        accept="video/*"
                        className="hidden"
                        onChange={(e) => handleUploadTestVideo(e.target.files?.[0], (url) => setNewCamForm((p) => ({ ...p, source_url: url })))}
                      />
                    </label>
                  </div>
                )}

                {newCamForm.source_type === 'stream' && (
                  <input
                    value={newCamForm.source_url}
                    onChange={(e) => setNewCamForm({ ...newCamForm, source_url: e.target.value })}
                    placeholder="http://camera-ip:port/video"
                    className="crisis-input"
                  />
                )}
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={newCamForm.auto_broadcast}
                  onChange={(e) => setNewCamForm({ ...newCamForm, auto_broadcast: e.target.checked })}
                  className="accent-red-500"
                />
                Automatically mark danger zone & send Broadcast when fire/violence is detected
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPendingPoint(null)}
                  className="px-4 py-2 rounded-lg text-xs text-slate-400 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white"
                >
                  Place Camera
                </button>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
