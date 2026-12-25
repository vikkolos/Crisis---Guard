/**
 * EvacuationNavigator v4 — Pixel-Accurate AI Pathfinding Edition
 *
 * Key features:
 *  • Uses /api/evacuation/pathfind → Python A* on pixel walkability grid
 *  • Shows overlayImageB64 (path rendered directly on floor plan by Python PIL)
 *  • Path strictly follows corridors — no straight-line wall shortcuts
 *  • Room start point = exact detected pixel position from Gemini Vision
 *  • Dynamic hazard blocking → reruns A* with blocked exits
 *  • Turn-by-turn navigation with voice
 *  • Walkability grid debug view (toggleable)
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import {
  Navigation, Upload, MapPin, AlertTriangle, CheckCircle,
  Volume2, VolumeX, ChevronRight, ArrowLeft, ArrowRight,
  ArrowUp, Loader, X, Route, Flame, Map, Building2,
  StepForward, RotateCcw, Bell, DoorOpen, ZoomIn, ZoomOut,
  ImageOff, Eye, GitBranch, Plus, Grid, RefreshCw
} from 'lucide-react';
import { useAuthStore, useSocketStore } from '../../store';
import { evacuationApi, cameraApi } from '../../utils/api';

/* ─── Helpers ───────────────────────────────────────────────────── */
function normalizeRoom(r) {
  if (r == null) return '';
  return String(r).trim().replace(/^room\s*/i, '').replace(/\s+/g, '').toLowerCase();
}

function speak(text) {
  if (!window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 0.92; u.pitch = 1.0; u.volume = 1.0;
  const voices = window.speechSynthesis.getVoices();
  const pref = voices.find(v => v.lang === 'en-US' && v.name.toLowerCase().includes('google'))
            || voices.find(v => v.lang === 'en-US')
            || voices[0];
  if (pref) u.voice = pref;
  window.speechSynthesis.speak(u);
}

function DirectionIcon({ instruction = '', size = 24 }) {
  const d = instruction.toLowerCase();
  if (d.includes('left'))  return <ArrowLeft  size={size} className="text-red-400" />;
  if (d.includes('right')) return <ArrowRight size={size} className="text-red-400" />;
  if (d.includes('down') || d.includes('descend') || d.includes('stair'))
    return <span style={{ fontSize: size-2, lineHeight:1, color:'#f87171' }}>↓</span>;
  if (d.includes('up') || d.includes('ascend'))
    return <span style={{ fontSize: size-2, lineHeight:1, color:'#f87171' }}>↑</span>;
  if (d.includes('exit') || d.includes('outside') || d.includes('assembly'))
    return <DoorOpen size={size} className="text-emerald-400" />;
  if (d.includes('stay') || d.includes('calm') || d.includes('wait'))
    return <span style={{ fontSize: size-2, lineHeight:1 }}>✋</span>;
  return <ArrowUp size={size} className="text-red-400" />;
}

/* ═══════════════════════════════════════════════════════════════════
   PATH OVERLAY VIEWER
   Shows the rendered overlay image from the Python A* engine
═══════════════════════════════════════════════════════════════════ */
function PathOverlayViewer({ overlayB64, walkGridB64, title, subtitle, distM }) {
  const [zoom, setZoom]     = useState(1);
  const [showGrid, setShowGrid] = useState(false);

  const src = overlayB64 ? `data:image/png;base64,${overlayB64}` : null;
  const gridSrc = walkGridB64 ? `data:image/png;base64,${walkGridB64}` : null;

  if (!src) return (
    <div className="rounded-xl p-4 flex items-center gap-3 text-center"
      style={{ background: '#111927', border: '1px solid #1e2d45' }}>
      <ImageOff size={20} className="text-slate-600" />
      <p className="text-xs text-slate-500">No path image available.</p>
    </div>
  );

  return (
    <div className="rounded-2xl overflow-hidden" style={{ border: '1px solid #1e2d45', background: '#060a10' }}>
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
        <div>
          <p className="text-sm font-bold text-white flex items-center gap-2">
            <GitBranch size={14} className="text-red-400" />
            {title || 'Evacuation Path'}
          </p>
          {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
          {distM != null && (
            <p className="text-xs text-emerald-400/80 mt-0.5">
              ~{distM}m · A* pixel pathfinding · corridor-accurate route
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {walkGridB64 && (
            <button onClick={() => setShowGrid(g => !g)} title="Toggle walkability grid"
              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all ${showGrid ? 'text-blue-400 bg-blue-400/10' : 'text-slate-500 hover:text-white hover:bg-slate-800'}`}>
              <Grid size={13} />
            </button>
          )}
          <button onClick={() => setZoom(z => Math.max(0.4, z - 0.25))}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 transition-all">
            <ZoomOut size={13} />
          </button>
          <span className="text-xs text-slate-500 w-9 text-center">{Math.round(zoom*100)}%</span>
          <button onClick={() => setZoom(z => Math.min(4, z + 0.25))}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 transition-all">
            <ZoomIn size={13} />
          </button>
          <button onClick={() => setZoom(1)}
            className="text-xs text-slate-600 hover:text-slate-400 px-2 py-1 rounded transition-all">
            1:1
          </button>
        </div>
      </div>

      {/* Image */}
      <div className="overflow-auto" style={{ maxHeight: 460, background: '#040710' }}>
        <div style={{
          transform: `scale(${zoom})`,
          transformOrigin: 'top left',
          transition: 'transform 0.2s ease',
          display: 'inline-block',
          minWidth: '100%',
        }}>
          <img
            src={showGrid && gridSrc ? gridSrc : src}
            alt={showGrid ? 'Walkability grid' : 'Evacuation path overlay'}
            style={{ width: '100%', display: 'block', imageRendering: zoom > 1.5 ? 'pixelated' : 'auto' }}
          />
        </div>
      </div>

      {showGrid && (
        <div className="px-4 py-2 border-t border-slate-800">
          <p className="text-xs text-slate-500">
            <span className="text-red-400">■</span> = A* path cells
            <span className="ml-3 text-white">■</span> = walkable
            <span className="ml-3 text-slate-700">■</span> = wall/obstacle
          </p>
        </div>
      )}

      {/* Legend */}
      <div className="px-4 py-2.5 border-t border-slate-800 flex flex-wrap gap-3">
        <span className="flex items-center gap-1.5 text-xs text-slate-400">
          <span className="w-5 h-1 bg-red-500 rounded inline-block" />
          Computed A* path
        </span>
        <span className="flex items-center gap-1.5 text-xs text-slate-400">
          <span className="w-3 h-3 rounded-full bg-blue-500 inline-block" />
          Your room
        </span>
        <span className="flex items-center gap-1.5 text-xs text-slate-400">
          <span className="w-3 h-3 rounded-full bg-emerald-500 inline-block" />
          Emergency exit
        </span>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   BLUEPRINT UPLOAD PANEL
═══════════════════════════════════════════════════════════════════ */
export function BlueprintUploadPanel({ onBlueprintAnalyzed }) {
  const [dragging,  setDragging]  = useState(false);
  const [file,      setFile]      = useState(null);
  const [preview,   setPreview]   = useState(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [stage,     setStage]     = useState('');
  const [result,    setResult]    = useState(null);
  const [error,     setError]     = useState(null);
  const inputRef = useRef();

  useEffect(() => {
    const stored = localStorage.getItem('facility_blueprint');
    if (stored) { try { setResult(JSON.parse(stored)); } catch {} }
  }, []);

  function handleFile(f) {
    if (!f) return;
    if (!f.type.startsWith('image/')) { toast.error('Please upload an image (PNG, JPG, WEBP)'); return; }
    if (f.size > 15 * 1024 * 1024)   { toast.error('Image too large — max 15MB'); return; }
    setFile(f); setResult(null); setError(null);
    const reader = new FileReader();
    reader.onload = e => setPreview(e.target.result);
    reader.readAsDataURL(f);
  }

  async function analyze() {
    if (!file || !preview) return;
    setAnalyzing(true); setError(null);
    try {
      setStage('Pass 1: Gemini Vision reading floor plan…');
      const base64 = preview.split(',')[1];
      await new Promise(r => setTimeout(r, 100));
      setStage('Pass 2: Gemini extracting pixel-accurate room & exit coordinates…');
      const blueprint = await evacuationApi.analyzeBlueprint(base64, file.type || 'image/png');
      setStage('Saving blueprint metadata…');
      await new Promise(r => setTimeout(r, 50));
      // Store image separately in sessionStorage (can be large) and metadata in localStorage
      const imageKey = 'facility_blueprint_image';
      try { sessionStorage.setItem(imageKey, preview); } catch { /* quota - ok, full map view gracefully falls back */ }
      // Strip the large imageBase64 from localStorage to avoid quota errors
      const storedMeta = { ...blueprint, uploadedAt: new Date().toISOString(), filename: file.name };
      if (storedMeta.spatialData) storedMeta.spatialData = { ...storedMeta.spatialData, imageBase64: '__session__' };
      localStorage.setItem('facility_blueprint', JSON.stringify(storedMeta));
      // The full blueprint (with image) goes to the callback for in-memory use
      const stored = { ...blueprint, uploadedAt: new Date().toISOString(), filename: file.name, previewDataUrl: preview };
      localStorage.setItem('facility_blueprint', JSON.stringify(stored));
      setResult(stored);
      onBlueprintAnalyzed?.(stored);
      const sd = blueprint.spatialData;
      toast.success(
        `${blueprint.exits?.length || 0} exits · ${sd?.rooms?.length || blueprint.rooms?.length || 0} rooms · A* pathfinding ready`
      );
    } catch (err) {
      const msg = err?.error || err?.message || 'Analysis failed';
      setError(msg);
      toast.error('Blueprint analysis failed: ' + msg);
    } finally {
      setAnalyzing(false); setStage('');
    }
  }

  function clearBlueprint() {
    localStorage.removeItem('facility_blueprint');
    setFile(null); setPreview(null); setResult(null); setError(null);
    onBlueprintAnalyzed?.(null);
    toast('Blueprint cleared.', { icon: '🗑' });
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-xl flex items-center justify-center"
          style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.25)' }}>
          <Map size={18} className="text-red-400" />
        </div>
        <div>
          <h3 className="text-sm font-bold text-white">Floor Plan — Pixel-Accurate Pathfinding</h3>
          <p className="text-xs text-slate-500">Gemini Vision extracts room pixels → Python A* on walkability grid → corridor-accurate routes</p>
          <p className="text-xs text-slate-600 mt-0.5">No hardcoded coordinates · No wall shortcuts · Every room gets a unique path</p>
        </div>
      </div>

      {!result && (
        <>
          <div
            onDragOver={e => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={e => { e.preventDefault(); setDragging(false); handleFile(e.dataTransfer.files[0]); }}
            onClick={() => !analyzing && inputRef.current?.click()}
            className="relative rounded-2xl border-2 border-dashed cursor-pointer transition-all flex flex-col items-center justify-center py-10 px-6 text-center select-none"
            style={{
              borderColor: dragging ? '#ef4444' : file ? '#b91c1c' : '#1e2d45',
              background: dragging ? 'rgba(239,68,68,0.04)' : '#111827',
            }}>
            <input ref={inputRef} type="file" accept="image/*" className="hidden" onChange={e => handleFile(e.target.files[0])} />
            {preview ? (
              <>
                <img src={preview} alt="Blueprint" className="max-h-56 rounded-xl object-contain mb-3 border border-slate-700 shadow-lg" />
                <p className="text-xs text-slate-400">{file?.name} · {(file?.size/1024).toFixed(0)} KB</p>
              </>
            ) : (
              <>
                <Upload size={32} className="text-red-400 mb-3 opacity-60" />
                <p className="text-sm font-semibold text-slate-300">Drop floor plan image here</p>
                <p className="text-xs text-slate-500 mt-1.5">PNG · JPG · WEBP · Any floor plan layout</p>
                <p className="text-xs text-slate-600 mt-1">AI reads pixel positions of rooms, corridors & exits</p>
              </>
            )}
          </div>

          {error && (
            <div className="rounded-xl px-4 py-3 text-xs text-red-400 flex items-start gap-2"
              style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)' }}>
              <AlertTriangle size={13} className="shrink-0 mt-0.5" /> {error}
            </div>
          )}

          {preview && (
            <button onClick={analyze} disabled={analyzing}
              className="w-full py-3 rounded-xl font-bold text-sm flex flex-col items-center gap-1 transition-all"
              style={{
                background: analyzing ? '#1e2d45' : 'linear-gradient(135deg,#dc2626,#b91c1c)',
                color: analyzing ? '#64748b' : '#fff',
              }}>
              {analyzing ? (
                <><span className="flex items-center gap-2"><Loader size={15} className="animate-spin" /> Analyzing…</span>
                  {stage && <span className="text-xs opacity-60">{stage}</span>}</>
              ) : (
                <span className="flex items-center gap-2"><GitBranch size={15} /> Analyze Floor Plan & Enable A* Pathfinding</span>
              )}
            </button>
          )}
        </>
      )}

      {result && (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
          className="rounded-2xl overflow-hidden" style={{ border: '1px solid rgba(16,185,129,0.3)', background: '#0f1a2e' }}>
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CheckCircle size={14} className="text-emerald-400" />
              <span className="text-sm font-bold text-emerald-400">Blueprint active</span>
              {result.spatialData?.rooms?.length && (
                <span className="text-xs text-red-400/70 flex items-center gap-1">
                  <GitBranch size={10} /> A* ready
                </span>
              )}
              {result.filename && <span className="text-xs text-slate-500">· {result.filename}</span>}
            </div>
            <button onClick={clearBlueprint} className="text-xs text-slate-600 hover:text-red-400 transition-colors flex items-center gap-1">
              <X size={12} /> Clear
            </button>
          </div>
          {result.previewDataUrl && (
            <img src={result.previewDataUrl} alt="Blueprint" className="w-full max-h-44 object-contain border-b border-slate-800 bg-slate-900" />
          )}
          <div className="p-4 space-y-3">
            <p className="text-xs text-slate-400">{result.summary}</p>
            <div className="grid grid-cols-4 gap-2">
              {[
                { label: 'Exits',  value: result.exits?.length || 0 },
                { label: 'Rooms',  value: result.spatialData?.rooms?.length || result.rooms?.length || 0 },
                { label: 'Floors', value: result.floorCount || '?' },
                { label: 'Engine', value: 'A*' },
              ].map(s => (
                <div key={s.label} className="rounded-xl p-2 text-center" style={{ background: '#1a2235' }}>
                  <p className="text-base font-black text-white">{s.value}</p>
                  <p className="text-xs text-slate-500">{s.label}</p>
                </div>
              ))}
            </div>
            <div className="space-y-1">
              {result.exits?.map(e => (
                <div key={e.id} className="flex items-center gap-2 text-xs">
                  <div className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                  <span className="text-white font-medium">{e.label}</span>
                  {e.notes && <span className="text-slate-500 truncate">— {e.notes}</span>}
                </div>
              ))}
            </div>
            <p className="text-xs text-red-400/60 flex items-center gap-1">
              <GitBranch size={10} /> Pixel-accurate A* routing · corridors only · no wall shortcuts
            </p>
          </div>
        </motion.div>
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   HAZARD SIMULATOR
═══════════════════════════════════════════════════════════════════ */
function HazardSimulator({ blueprint, activeHazards, onHazardChange }) {
  const [newHazard, setNewHazard] = useState('');
  const exits = blueprint?.exits || [];

  function addHazard(label) {
    const l = (label || newHazard).trim();
    if (!l) return;
    if (!activeHazards.some(h => h.label.toLowerCase() === l.toLowerCase()))
      onHazardChange([...activeHazards, { label: l, id: Date.now() }]);
    setNewHazard('');
  }

  function removeHazard(id) {
    onHazardChange(activeHazards.filter(h => h.id !== id));
  }

  return (
    <div className="rounded-xl overflow-hidden" style={{ border: '1px solid rgba(239,68,68,0.2)', background: '#0d0a0a' }}>
      <div className="px-4 py-2.5 border-b border-red-900/30 flex items-center gap-2">
        <Flame size={13} className="text-red-400" />
        <span className="text-xs font-bold text-red-400">Hazard Simulator</span>
        <span className="text-xs text-slate-600">· blocks exits, forces A* reroute</span>
      </div>
      <div className="p-3 space-y-2">
        <div className="flex flex-wrap gap-1.5">
          {exits.map(exit => {
            const active = activeHazards.some(h => h.label.toLowerCase() === exit.label.toLowerCase());
            return (
              <button key={exit.id}
                onClick={() => active
                  ? onHazardChange(activeHazards.filter(h => h.label.toLowerCase() !== exit.label.toLowerCase()))
                  : addHazard(exit.label)}
                className="text-xs px-2.5 py-1 rounded-lg font-medium transition-all"
                style={{
                  background: active ? 'rgba(239,68,68,0.2)' : '#1a2235',
                  border: `1px solid ${active ? 'rgba(239,68,68,0.5)' : '#1e2d45'}`,
                  color: active ? '#fca5a5' : '#64748b',
                }}>
                {active ? '🔥' : '+'} {exit.label.slice(0, 18)}
              </button>
            );
          })}
        </div>
        <div className="flex gap-2">
          <input value={newHazard} onChange={e => setNewHazard(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && addHazard()}
            placeholder="Type exit name to block…"
            className="flex-1 px-3 py-1.5 rounded-lg text-xs bg-slate-900 border border-slate-700 text-white placeholder-slate-600 focus:outline-none focus:border-red-500" />
          <button onClick={() => addHazard()}
            className="px-3 py-1.5 rounded-lg text-xs text-white flex items-center gap-1"
            style={{ background: 'rgba(239,68,68,0.3)', border: '1px solid rgba(239,68,68,0.4)' }}>
            <Plus size={12} /> Block
          </button>
        </div>
        {activeHazards.length > 0 && (
          <div className="space-y-1">
            {activeHazards.map(h => (
              <div key={h.id} className="flex items-center justify-between px-2.5 py-1.5 rounded-lg"
                style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.15)' }}>
                <div className="flex items-center gap-1.5">
                  <Flame size={10} className="text-red-400" />
                  <span className="text-xs text-red-300">{h.label}</span>
                </div>
                <button onClick={() => removeHazard(h.id)} className="text-slate-600 hover:text-red-400 transition-colors">
                  <X size={11} />
                </button>
              </div>
            ))}
            <p className="text-xs text-slate-600">A* automatically reroutes around blocked exits →</p>
          </div>
        )}
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   TURN-BY-TURN NAVIGATION
═══════════════════════════════════════════════════════════════════ */
function TurnByTurn({ route, voiceOn, onToggleVoice, onReset }) {
  const [step, setStep]       = useState(0);
  const [done, setDone]       = useState(false);
  const isTrapped = !!(route?.shelterInPlace || route?.canEvacuate === false);

  useEffect(() => {
    if (voiceOn && route?.steps?.[0]) {
      const prefix = isTrapped ? 'Attention. Shelter in place. Do not exit. ' : 'Evacuation started. ';
      speak(prefix + route.steps[0].instruction + '. ' + route.steps[0].detail);
    }
  }, []);

  if (done) return (
    <motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}
      className="rounded-2xl p-6 text-center" style={{ background: isTrapped ? '#1c1206' : '#0a1f12', border: `2px solid ${isTrapped ? 'rgba(245,158,11,0.5)' : 'rgba(16,185,129,0.5)'}` }}>
      <div className="w-14 h-14 rounded-full mx-auto mb-3 flex items-center justify-center" style={{ background: isTrapped ? 'rgba(245,158,11,0.15)' : 'rgba(16,185,129,0.15)' }}>
        <CheckCircle size={28} className={isTrapped ? 'text-amber-400' : 'text-emerald-400'} />
      </div>
      <p className="text-base font-black text-white mb-1">{isTrapped ? 'All safety measures completed' : 'You reached the exit!'}</p>
      <p className="text-xs text-slate-400 mb-4">{isTrapped ? 'Stay low by an exterior window, signal responders, and wait for rescue.' : 'Move to the assembly point and wait for staff.'}</p>
      <button onClick={onReset} className="text-xs text-slate-500 hover:text-white flex items-center justify-center gap-1.5 mx-auto transition-colors">
        <RotateCcw size={11} /> Start over
      </button>
    </motion.div>
  );

  const s      = route.steps[step];
  const isLast = step === route.steps.length - 1;
  const pct    = (step / route.steps.length) * 100;

  function next() {
    if (isLast) {
      setDone(true);
      if (voiceOn) speak(isTrapped ? 'Safety measures complete. Stay where you are and wait for emergency responders.' : 'You have reached the exit. Move to the assembly point.');
      return;
    }
    const n = step + 1; setStep(n);
    if (voiceOn) speak(`Step ${n+1}. ${route.steps[n].instruction}. ${route.steps[n].detail}`);
  }
  function prev() {
    const p = Math.max(0, step - 1); setStep(p);
    if (voiceOn) speak(route.steps[p].instruction);
  }

  return (
    <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }}
      className="rounded-2xl overflow-hidden" style={{ border: `2px solid ${isTrapped ? 'rgba(245,158,11,0.65)' : 'rgba(239,68,68,0.4)'}`, background: '#0a0d14' }}>
      <div className="px-4 py-3 flex items-center justify-between" style={{ background: isTrapped ? 'rgba(245,158,11,0.12)' : 'rgba(239,68,68,0.08)' }}>
        <div className="flex items-center gap-2">
          <div className={`w-2 h-2 rounded-full animate-pulse ${isTrapped ? 'bg-amber-400' : 'bg-red-400'}`} />
          <span className={`text-xs font-bold tracking-wider uppercase ${isTrapped ? 'text-amber-400' : 'text-red-400'}`}>
            {isTrapped ? '🛑 SHELTER IN PLACE — STAY PUT' : `→ ${route.exitLabel || 'Exit'}`}
          </span>
          {!isTrapped && route.totalDistM && <span className="text-xs text-slate-600">~{route.totalDistM}m</span>}
        </div>
        <div className="flex items-center gap-2">
          <button onClick={onToggleVoice} className="text-slate-500 hover:text-white transition-colors">
            {voiceOn ? <Volume2 size={14} /> : <VolumeX size={14} />}
          </button>
          <button onClick={onReset} className="text-slate-500 hover:text-white transition-colors"><X size={14} /></button>
        </div>
      </div>
      <div className="h-1 bg-slate-900">
        <motion.div className="h-full" style={{ background: isTrapped ? 'linear-gradient(90deg,#f59e0b,#ef4444)' : 'linear-gradient(90deg,#ef4444,#f97316)' }}
          animate={{ width: pct + '%' }} transition={{ duration: 0.3 }} />
      </div>
      <div className="px-4 py-4 space-y-3">
        <div className="flex justify-between text-xs text-slate-500">
          <span>{isTrapped ? 'Safety Measure' : 'Step'} {step+1} of {route.steps.length}</span>
          <span>{s?.distance || ''}</span>
        </div>
        <div className="rounded-2xl p-4 flex items-center gap-4" style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
          <div className="w-14 h-14 rounded-2xl flex items-center justify-center shrink-0"
            style={{ background: isTrapped ? 'rgba(245,158,11,0.14)' : 'rgba(239,68,68,0.12)', border: `1px solid ${isTrapped ? 'rgba(245,158,11,0.35)' : 'rgba(239,68,68,0.2)'}` }}>
            {isTrapped ? <AlertTriangle size={26} className="text-amber-400" /> : <DirectionIcon instruction={s?.instruction} size={26} />}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xl font-black text-white leading-tight">{s?.instruction}</p>
            <p className="text-sm text-slate-400 mt-1">{s?.detail}</p>
            {s?.warning && (
              <div className="flex items-center gap-1.5 mt-2 px-2.5 py-1.5 rounded-lg"
                style={{ background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.2)' }}>
                <AlertTriangle size={11} className="text-amber-400 shrink-0" />
                <p className="text-xs text-amber-400">{s.warning}</p>
              </div>
            )}
          </div>
        </div>
        {!isLast && route.steps[step+1] && (
          <div className="rounded-xl px-3 py-2 flex items-center gap-2" style={{ background: '#111827', border: '1px solid #1e2d45' }}>
            <ChevronRight size={13} className="text-slate-600 shrink-0" />
            <span className="text-xs text-slate-500">Then: </span>
            <span className="text-xs text-slate-400 truncate">{route.steps[step+1].instruction} — {route.steps[step+1].detail}</span>
          </div>
        )}
        <div className="flex gap-2">
          <button onClick={prev} disabled={step === 0}
            className="px-4 py-2.5 rounded-xl text-sm font-medium disabled:opacity-25 transition-all"
            style={{ background: '#1a2235', border: '1px solid #1e2d45', color: '#94a3b8' }}>← Back</button>
          <button onClick={next}
            className="flex-1 py-2.5 rounded-xl font-bold text-sm text-white flex items-center justify-center gap-2"
            style={{ background: isLast ? 'linear-gradient(135deg,#10b981,#059669)' : (isTrapped ? 'linear-gradient(135deg,#d97706,#b45309)' : 'linear-gradient(135deg,#ef4444,#b91c1c)') }}>
            {isLast
              ? <><CheckCircle size={15} /> {isTrapped ? 'Done — Sheltering Safely' : "I'm at the exit"}</>
              : <>Next <ChevronRight size={15} /></>}
          </button>
        </div>
        {voiceOn && (
          <button onClick={() => speak(`${s?.instruction}. ${s?.detail}`)}
            className="w-full py-2 rounded-xl text-xs text-slate-600 hover:text-slate-300 flex items-center justify-center gap-1.5 transition-colors"
            style={{ background: '#111827', border: '1px solid #1a2235' }}>
            <Volume2 size={11} /> Repeat instruction
          </button>
        )}
      </div>
    </motion.div>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   MAIN EVACUATION NAVIGATOR
═══════════════════════════════════════════════════════════════════ */
export default function EvacuationNavigator({ incidentLocation, dangerZones = [] }) {
  const { user }   = useAuthStore();
  const { socket } = useSocketStore();

  const [blueprint,     setBlueprint]     = useState(null);
  const [route,         setRoute]         = useState(null);
  const [loading,       setLoading]       = useState(false);
  const [navigating,    setNavigating]    = useState(false);
  const [voiceOn,       setVoiceOn]       = useState(true);
  const [selectedZone,  setSelectedZone]  = useState(null);
  const [evacNotice,    setEvacNotice]    = useState(null);
  const [evacAlert,     setEvacAlert]     = useState(null);
  const [showFullMap,   setShowFullMap]   = useState(false);
  const [showPathMap,   setShowPathMap]   = useState(false);
  const [roomNotFound,  setRoomNotFound]  = useState(null);
  const [activeHazards, setActiveHazards] = useState([]);
  const [cameraDangers, setCameraDangers] = useState([]);

  // Sync live camera danger zones from /cameras
  useEffect(() => {
    cameraApi.dangerZones()
      .then((d) => setCameraDangers(d.dangerZones || []))
      .catch(() => {});
  }, []);

  const normUserRoom = normalizeRoom(user?.room);
  const hasRoom      = !!normUserRoom;

  // Load blueprint — restore large imageBase64 from sessionStorage if needed
  // Falls back to fetching from Flask evacuation service when nothing in localStorage
  useEffect(() => {
    const stored = localStorage.getItem('facility_blueprint');
    if (stored) {
      try {
        const bp = JSON.parse(stored);
        // Restore image from sessionStorage if it was split out
        if (bp.spatialData?.imageBase64 === '__session__') {
          const img = sessionStorage.getItem('facility_blueprint_image');
          if (img) {
            const b64 = img.split(',')[1] || img;
            bp.spatialData = { ...bp.spatialData, imageBase64: b64 };
            bp.previewDataUrl = img;
          }
        }
        setBlueprint(bp);
        if (hasRoom && bp.rooms?.length > 0) {
          if (!bp.rooms.map(r => normalizeRoom(r)).includes(normUserRoom)) {
            setShowFullMap(true);
            setRoomNotFound(`Room ${user.room} not found in blueprint (${bp.rooms.length} rooms mapped).`);
          }
        }
      } catch {}
    } else {
      // No localStorage blueprint — try fetching from Flask evacuation service
      (async () => {
        try {
          const res = await fetch('/evacuation-api/floor-plans');
          if (!res.ok) return;
          const plans = await res.json();
          if (plans && plans.length > 0) {
            // Build a compatible blueprint from the first Flask floor plan
            const fp = plans[0]; // Use first uploaded plan

            // Extract room numbers from the analysis rooms array
            const analysisRooms = fp.rooms || [];
            const roomNames = analysisRooms.map(r => {
              // Extract room number from name like "Room 301" → "301"
              const name = r.name || r.id || '';
              const match = name.match(/\d+/);
              return match ? match[0] : name;
            }).filter(Boolean);

            const mappedExits = (fp.exits || []).map((e, i) => ({
              id:        e.id || `exit_${i}`,
              label:     e.name || `Exit ${i + 1}`,
              direction: e.location || 'nearby',
              floor:     1,
              notes:     e.type || '',
            }));

            const mappedZones = (fp.zones || []).map((z, i) => ({
              id:            z.id || `zone_${i}`,
              label:         z.name || `Zone ${i + 1}`,
              floor:         1,
              nearestExit:   fp.exits?.[0]?.id || null,
              secondaryExit: fp.exits?.[1]?.id || null,
              dangerLevel:   'low',
              rooms:         [],
            }));

            // Build roomToExit mapping — assign each room to the first exit
            const roomToExit = {};
            const roomToZone = {};
            const defaultExit = fp.exits?.[0]?.id || mappedExits[0]?.id || null;
            const defaultZone = mappedZones[0]?.id || null;
            for (const rn of roomNames) {
              const normR = normalizeRoom(rn);
              roomToExit[normR] = defaultExit;
              if (defaultZone) roomToZone[normR] = defaultZone;
            }

            const flaskBp = {
              exits: mappedExits,
              zones: mappedZones,
              paths: [],
              rooms: roomNames,
              roomToExit,
              roomToZone,
              dangerZones: [],
              floorCount: 1,
              buildingType: 'facility',
              summary: fp.layout_summary || `${fp.floor_name} — ${(fp.exits || []).length} exits`,
              spatialData: null,
              // Image URL from Flask so the map can be displayed
              previewDataUrl: fp.id ? `/evacuation-api/floor-plan-image/${fp.id}` : null,
              _fromFlask: true,
              _flaskFloorId: fp.id,
              _floorName: fp.floor_name,
            };
            setBlueprint(flaskBp);
            console.log('[EvacNav] Loaded blueprint from Flask:', fp.floor_name, '—', roomNames.length, 'rooms');
          }
        } catch (e) {
          console.warn('[EvacNav] Flask fetch failed:', e);
          // Flask not running — that's fine, guest sees the generic guidance
        }
      })();
    }
  }, []);

  // Socket
  useEffect(() => {
    if (!socket) return;
    socket.on('blueprint:updated', (data) => {
      if (!data) {
        setBlueprint(null);
        localStorage.removeItem('facility_blueprint');
        sessionStorage.removeItem('facility_blueprint_image');
      } else {
        // Ensure all required fields exist (Flask-origin blueprints may lack some)
        const bp = {
          paths:       [],
          rooms:       [],
          roomToExit:  {},
          roomToZone:  {},
          dangerZones: [],
          floorCount:  1,
          buildingType:'facility',
          spatialData: null,
          ...data,
        };

        // Store image in sessionStorage, metadata in localStorage
        if (bp.previewDataUrl) {
          try { sessionStorage.setItem('facility_blueprint_image', bp.previewDataUrl); } catch {}
        }
        const meta = { ...bp };
        if (meta.spatialData?.imageBase64 && meta.spatialData.imageBase64 !== '__session__') {
          meta.spatialData = { ...meta.spatialData, imageBase64: '__session__' };
        }
        try { localStorage.setItem('facility_blueprint', JSON.stringify(meta)); } catch {}
        setBlueprint(bp);
      }
      setRoute(null); setNavigating(false); setSelectedZone(null);
      setShowFullMap(false); setShowPathMap(false); setRoomNotFound(null);
    });
    socket.on('evacuation:ready', (data) => {
      setEvacNotice(data);
      toast('🚪 Evacuation routes available', {
        duration: 10000,
        style: { background: '#1a2235', border: '1px solid rgba(239,68,68,0.4)', color: '#e2e8f0' },
      });
    });
    socket.on('evacuation:alert', (data) => {
      setEvacAlert(data);
      speak('Attention. ' + (data.title || 'Emergency evacuation required.') + ' Please evacuate immediately.');
      toast.error('🚨 EVACUATE NOW — ' + (data.title || 'Emergency'), { duration: 30000 });
    });
    socket.on('camera:danger_marked', ({ dangerZone }) => {
      if (dangerZone) {
        setCameraDangers((prev) => [dangerZone, ...prev.filter((d) => d.camera_id !== dangerZone.camera_id)]);
      }
    });
    socket.on('camera:danger_cleared', ({ cameraId }) => {
      setCameraDangers((prev) => prev.filter((d) => d.camera_id !== cameraId));
    });
    return () => {
      socket.off('blueprint:updated');
      socket.off('evacuation:ready');
      socket.off('evacuation:alert');
      socket.off('camera:danger_marked');
      socket.off('camera:danger_cleared');
    };
  }, [socket, hasRoom, normUserRoom]);

  useEffect(() => {
    if (!blueprint?.zones || hasRoom) return;
    if (blueprint.zones.length === 1) setSelectedZone(blueprint.zones[0].id);
  }, [blueprint]);

  const mappedCamDangers = cameraDangers.map((z) => ({
    label: `${z.area_name} (${z.threat_type})`,
    areaName: z.area_name,
    threatType: z.threat_type,
    x: z.x,
    y: z.y,
    direction_deg: z.direction_deg,
    fov_deg: z.fov_deg,
    range_pct: z.range_pct,
  }));
  const allDanger = [...mappedCamDangers, ...dangerZones, ...activeHazards, ...(blueprint?.dangerZones || [])];

  function isExitBlocked(exit) {
    return allDanger.some(d => {
      const dl = (d.label || String(d)).toLowerCase();
      return dl.split(' ').some(w => w.length > 3 && (exit.label || '').toLowerCase().includes(w));
    });
  }

  // Fetch route
  const fetchRoute = useCallback(async (zoneId) => {
    if (!blueprint) return;
    setLoading(true); setRoute(null); setShowFullMap(false); setShowPathMap(false); setRoomNotFound(null);
    try {
      const hasSpatial = !!(blueprint.spatialData?.rooms?.length && blueprint.spatialData?.imageBase64);
      let result;

      if (hasRoom) {
        const fn = hasSpatial ? evacuationApi.pathfind : evacuationApi.getRoomRoute;
        result = await fn({
          roomNumber: user.room,
          blueprint: {
            exits:       blueprint.exits,
            zones:       blueprint.zones,
            paths:       blueprint.paths,
            rooms:       blueprint.rooms,
            roomToExit:  blueprint.roomToExit,
            roomToZone:  blueprint.roomToZone,
            summary:     blueprint.summary,
            dangerZones: blueprint.dangerZones,
            spatialData: blueprint.spatialData,
            _flaskFloorId: blueprint._flaskFloorId,
          },
          dangerZones:     allDanger,
          incidentLocation,
        });
      } else {
        const zone = blueprint.zones?.find(z => z.id === zoneId);
        if (!zone) { setLoading(false); return; }
        result = await evacuationApi.getRoute({
          zone, exits: blueprint.exits || [],
          blueprint: { summary: blueprint.summary, paths: blueprint.paths, _flaskFloorId: blueprint._flaskFloorId },
          incidentLocation, dangerZones: allDanger,
        });
      }

      if (result.notInBlueprint) {
        setShowFullMap(true);
        setRoomNotFound(result.message || `Room ${user.room} was not found in the blueprint.`);
        setLoading(false); return;
      }

      const exitObj = blueprint.exits?.find(e => e.label === result.exitLabel || e.id === result.exitId)
                   || blueprint.exits?.[0];
      setRoute({ ...result, exit: exitObj });
      if (result.overlayImageB64) setShowPathMap(true);
      if ((result.shelterInPlace || result.canEvacuate === false) && voiceOn) {
        speak(result.voiceAnnouncement || `Attention. Stay where you are inside Room ${user?.room || 'your room'}. No safe exit route is clear. Seal the door and await rescue.`);
      }
    } catch (err) {
      toast.error('Could not calculate route — follow emergency exit signs');
      console.error('[Route]', err);
    } finally {
      setLoading(false);
    }
  }, [blueprint, user, hasRoom, allDanger, incidentLocation]);

  // Recompute when hazards change (debounced)
  useEffect(() => {
    if (!route || loading || !blueprint) return;
    const t = setTimeout(() => fetchRoute(selectedZone), 900);
    return () => clearTimeout(t);
  }, [activeHazards]);

  // ── No blueprint ─────────────────────────────────────────────────
  if (!blueprint) return (
    <div className="rounded-2xl p-5 flex items-start gap-4" style={{ background: '#111827', border: '1px solid #1e2d45' }}>
      <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
        style={{ background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.2)' }}>
        <Building2 size={18} className="text-emerald-400" />
      </div>
      <div>
        <p className="text-sm font-bold text-white">No Blueprint Uploaded</p>
        <p className="text-xs text-slate-400 mt-1">Follow exit signs and move away from the building.</p>
        <div className="mt-3 space-y-1 text-xs text-slate-500">
          <div>🚪 Follow green EXIT signs to the nearest door</div>
          <div>🚫 Do not use elevators — always use stairs</div>
          <div>🏁 Move to the assembly point away from the building</div>
          <div>📞 Call emergency services if in immediate danger</div>
        </div>
      </div>
    </div>
  );

  // ── Turn-by-turn ──────────────────────────────────────────────────
  if (navigating && route) return (
    <div className="space-y-3">
      <TurnByTurn route={route} voiceOn={voiceOn}
        onToggleVoice={() => setVoiceOn(v => !v)}
        onReset={() => { setNavigating(false); setRoute(null); setShowPathMap(false); }} />
      {showPathMap && route.overlayImageB64 && (
        <PathOverlayViewer
          overlayB64={route.overlayImageB64}
          walkGridB64={route.walkGridB64}
          title="Your Route" subtitle={`→ ${route.exitLabel}`} distM={route.totalDistM} />
      )}
    </div>
  );

  // ── Full map fallback ─────────────────────────────────────────────
  if (showFullMap && !showPathMap) {
    const src = blueprint.previewDataUrl;
    return (
      <div className="space-y-3">
        {roomNotFound && (
          <div className="rounded-xl px-3 py-2.5 flex items-start gap-2"
            style={{ background: 'rgba(245,158,11,0.07)', border: '1px solid rgba(245,158,11,0.25)' }}>
            <AlertTriangle size={13} className="text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-xs font-semibold text-amber-400">Room not in blueprint</p>
              <p className="text-xs text-slate-500 mt-0.5">{roomNotFound}</p>
            </div>
          </div>
        )}
        {src ? (
          <div className="rounded-2xl overflow-hidden" style={{ border: '1px solid #1e2d45', background: '#060a10' }}>
            <div className="px-4 py-3 border-b border-slate-800">
              <p className="text-sm font-bold text-white flex items-center gap-2"><Eye size={14} className="text-blue-400" />Full Facility Blueprint</p>
              <p className="text-xs text-slate-500 mt-0.5">Locate your room and find the nearest exit</p>
            </div>
            <div className="overflow-auto" style={{ maxHeight: 420, background: '#040710' }}>
              <img src={src} alt="Blueprint" style={{ width: '100%', display: 'block' }} />
            </div>
          </div>
        ) : (
          <div className="rounded-xl p-4 flex items-center gap-3" style={{ background: '#111927', border: '1px solid #1e2d45' }}>
            <ImageOff size={20} className="text-slate-600" />
            <p className="text-xs text-slate-500">Blueprint image not available. Contact staff.</p>
          </div>
        )}
        <button onClick={() => setShowFullMap(false)}
          className="w-full py-2 rounded-xl text-xs text-slate-500 hover:text-white border border-slate-800 hover:border-slate-600 transition-all">
          ← Back to route selector
        </button>
      </div>
    );
  }

  // ── Main panel ────────────────────────────────────────────────────
  return (
    <div className="space-y-3">

      <AnimatePresence>
        {evacNotice && !evacAlert && (
          <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
            className="rounded-xl px-4 py-3 flex items-start gap-3"
            style={{ background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(59,130,246,0.3)' }}>
            <Bell size={14} className="text-blue-400 shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-xs font-semibold text-blue-400">Evacuation routes now available</p>
              <p className="text-xs text-slate-500 mt-0.5">
                {evacNotice.exitsCount} exits mapped · tap below to get your route
              </p>
            </div>
            <button onClick={() => setEvacNotice(null)} className="text-slate-600 hover:text-white shrink-0"><X size={12} /></button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {evacAlert && (
          <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
            className="rounded-2xl p-4" style={{ background: 'rgba(239,68,68,0.12)', border: '2px solid rgba(239,68,68,0.6)' }}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-black text-red-400 flex items-center gap-2"><span className="animate-pulse">🚨</span> EVACUATE NOW</p>
                <p className="text-xs text-white mt-0.5">{evacAlert.title || 'Emergency evacuation ordered'}</p>
              </div>
              <button onClick={() => setEvacAlert(null)} className="text-slate-500 hover:text-white shrink-0"><X size={14} /></button>
            </div>
            <button onClick={() => fetchRoute(selectedZone)}
              className="mt-3 w-full py-2 rounded-xl text-xs font-bold text-white flex items-center justify-center gap-2"
              style={{ background: 'linear-gradient(135deg,#ef4444,#b91c1c)' }}>
              <Navigation size={13} /> Get my evacuation route now
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Path map overlay */}
      <AnimatePresence>
        {showPathMap && route?.overlayImageB64 && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
            <PathOverlayViewer
              overlayB64={route.overlayImageB64}
              walkGridB64={route.walkGridB64}
              title="AI-Computed Evacuation Path"
              subtitle={`A* corridor-accurate · → ${route.exitLabel}`}
              distM={route.totalDistM} />
            <button onClick={() => setShowPathMap(false)}
              className="w-full mt-1 py-1.5 rounded-xl text-xs text-slate-600 hover:text-slate-400 transition-colors">
              Hide map
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main card */}
      <div className="rounded-2xl overflow-hidden" style={{ border: '1px solid #1e2d45', background: '#111827' }}>
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Route size={15} className="text-red-400" />
            <span className="text-sm font-bold text-white">Evacuation Routes</span>
            {blueprint.spatialData?.imageBase64 && (
              <span className="text-xs text-red-400/60 flex items-center gap-1"><GitBranch size={10} /> A* active</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => { setShowFullMap(true); setShowPathMap(false); }}
              className="text-xs text-slate-500 hover:text-blue-400 transition-colors flex items-center gap-1">
              <Eye size={12} /> Map
            </button>
            <button onClick={() => setVoiceOn(v => !v)} className="text-slate-500 hover:text-white transition-colors">
              {voiceOn ? <Volume2 size={14} /> : <VolumeX size={14} />}
            </button>
          </div>
        </div>

        <div className="p-4 space-y-4">
          {/* Exits */}
          <div>
            <p className="text-xs text-slate-500 uppercase tracking-wider mb-2">Building Exits</p>
            <div className="space-y-1.5">
              {blueprint.exits?.map(exit => {
                const blocked = isExitBlocked(exit);
                return (
                  <div key={exit.id} className="flex items-center gap-2.5 rounded-xl px-3 py-2.5"
                    style={{ background: blocked ? 'rgba(239,68,68,0.05)' : 'rgba(16,185,129,0.05)', border: '1px solid ' + (blocked ? 'rgba(239,68,68,0.2)' : 'rgba(16,185,129,0.15)') }}>
                    {blocked ? <Flame size={13} className="text-red-400 shrink-0" /> : <CheckCircle size={13} className="text-emerald-400 shrink-0" />}
                    <div className="flex-1 min-w-0">
                      <span className="text-xs font-semibold" style={{ color: blocked ? '#f87171' : '#34d399' }}>{exit.label}</span>
                      {exit.notes && <span className="text-xs text-slate-600 ml-1.5">· {exit.notes}</span>}
                    </div>
                    {blocked && <span className="text-xs font-bold text-red-500 shrink-0">BLOCKED</span>}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Room-based routing */}
          {hasRoom ? (() => {
            const normR = normalizeRoom(user.room);
            const exitId = blueprint.roomToExit?.[normR];
            const exit   = blueprint.exits?.find(e => e.id === exitId) || blueprint.exits?.[0];
            const roomInBP = blueprint.rooms?.map(r => normalizeRoom(r)).includes(normR);
            const hasSpatial = !!(blueprint.spatialData?.rooms?.length && blueprint.spatialData?.imageBase64);
            return (
              <div className="rounded-xl p-4 space-y-3"
                style={{ background: 'rgba(239,68,68,0.05)', border: '1px solid rgba(239,68,68,0.2)' }}>
                <div className="flex items-center gap-2">
                  <MapPin size={14} className="text-red-400" />
                  <p className="text-sm font-bold text-white">Room {user.room}</p>
                  {roomInBP
                    ? <span className="text-xs text-emerald-400/70 ml-auto">✓ In blueprint</span>
                    : <span className="text-xs text-amber-400/70 ml-auto">⚠ Not detected</span>}
                </div>
                {hasSpatial && (
                  <p className="text-xs text-red-400/70 flex items-center gap-1">
                    <GitBranch size={10} /> Pixel A* pathfinding · exact room coordinates from Vision
                  </p>
                )}
                {exit && (
                  <p className="text-xs text-slate-400">
                    Nearest exit: <span className={isExitBlocked(exit) ? 'text-red-400 font-semibold' : 'text-emerald-400 font-semibold'}>{exit.label}</span>
                    {isExitBlocked(exit) && <span className="text-amber-400 ml-1">⚠ blocked — will reroute</span>}
                  </p>
                )}
                <button onClick={() => fetchRoute(null)} disabled={loading}
                  className="w-full py-2.5 rounded-xl font-bold text-sm text-white flex items-center justify-center gap-2 transition-all"
                  style={{ background: loading ? '#1e2d45' : 'linear-gradient(135deg,#dc2626,#b91c1c)', color: loading ? '#475569' : '#fff' }}>
                  {loading
                    ? <><Loader size={14} className="animate-spin" /> Running A* pathfinder…</>
                    : <><Navigation size={14} /> Get My Route from Room {user.room}</>}
                </button>
              </div>
            );
          })() : (
            <div>
              <p className="text-xs text-slate-500 uppercase tracking-wider mb-2">Select Your Location</p>
              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                {blueprint.zones?.map(zone => {
                  const isSel = selectedZone === zone.id;
                  return (
                    <button key={zone.id} onClick={() => { setSelectedZone(zone.id); setRoute(null); setShowPathMap(false); }}
                      className="w-full text-left rounded-xl px-3 py-2.5 transition-all"
                      style={{ background: isSel ? 'rgba(239,68,68,0.08)' : '#1a2235', border: '1px solid ' + (isSel ? 'rgba(239,68,68,0.35)' : '#1e2d45') }}>
                      <div className="flex items-center gap-2">
                        <MapPin size={12} className={isSel ? 'text-red-400' : 'text-slate-600'} />
                        <span className="text-xs font-medium" style={{ color: isSel ? '#f87171' : '#e2e8f0' }}>{zone.label}</span>
                        {zone.floor && <span className="text-xs text-slate-600 ml-auto shrink-0">Floor {zone.floor}</span>}
                      </div>
                    </button>
                  );
                })}
              </div>
              <button onClick={() => { setShowFullMap(true); setShowPathMap(false); }}
                className="w-full mt-2 py-2 rounded-xl text-xs text-blue-400/70 hover:text-blue-400 border border-slate-800 hover:border-blue-500/30 flex items-center justify-center gap-1.5 transition-all">
                <Eye size={11} /> View full blueprint map
              </button>
              <button onClick={() => selectedZone && fetchRoute(selectedZone)} disabled={!selectedZone || loading}
                className="w-full mt-2 py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all"
                style={{ background: (!selectedZone || loading) ? '#1e2d45' : 'linear-gradient(135deg,#dc2626,#b91c1c)', color: (!selectedZone || loading) ? '#475569' : '#fff' }}>
                {loading ? <><Loader size={15} className="animate-spin" /> Computing…</> : <><Navigation size={15} /> Get Evacuation Route</>}
              </button>
            </div>
          )}

          {/* Route preview (or Shelter-in-Place alert when trapped) */}
          <AnimatePresence>
            {route && !navigating && (() => {
              const isTrapped = !!(route.shelterInPlace || route.canEvacuate === false);
              return (
              <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}
                className="rounded-2xl overflow-hidden"
                style={{
                  border: `1.5px solid ${isTrapped ? 'rgba(245,158,11,0.6)' : 'rgba(239,68,68,0.25)'}`,
                  background: isTrapped ? '#1c1206' : '#0f1a2e',
                }}>
                <div className="px-4 py-3 border-b" style={{ borderColor: isTrapped ? 'rgba(245,158,11,0.25)' : '#1e293b' }}>
                  <div className="flex items-center gap-2 mb-0.5">
                    {isTrapped
                      ? <AlertTriangle size={14} className="text-amber-400 animate-pulse" />
                      : <CheckCircle size={13} className="text-emerald-400" />}
                    <span className="text-xs font-bold text-white">
                      {isTrapped
                        ? <span className="text-amber-400">🛑 STAY WHERE YOU ARE — SHELTER IN PLACE</span>
                        : <>Route to: <span className="text-emerald-400">{route.exit?.label || route.exitLabel}</span></>}
                    </span>
                    <span className="text-xs text-slate-500 ml-auto">{route.steps?.length} {isTrapped ? 'measures' : 'steps'}</span>
                  </div>
                  {route.reason && <p className="text-xs text-slate-300 mt-1">{route.reason}</p>}
                  {!isTrapped && route.totalDistM ? <p className="text-xs text-red-400/60">~{route.totalDistM}m corridor distance</p> : null}
                  <div className="flex items-center gap-2 mt-1">
                    <span className="text-xs text-amber-400/80">
                      {route.source === 'astar+shelter' ? '✦ A* verified all exit paths pass through active danger'
                       : route.source === 'flask+gemini' ? '✦ Gemini Vision live floor-plan analysis'
                       : route.source === 'astar+gemini' ? '✦ A* pixel pathfinding · Gemini-extracted coords'
                       : route.source === 'dijkstra+ai' ? '✦ Dijkstra graph routing'
                       : route.source === 'blueprint' ? '✦ Pre-mapped route'
                       : '✦ Dynamic safety guidance'}
                    </span>
                    {route.overlayImageB64 && !showPathMap && (
                      <button onClick={() => setShowPathMap(true)}
                        className="text-xs text-blue-400 hover:text-blue-300 underline transition-colors">
                        Show on map
                      </button>
                    )}
                  </div>
                </div>
                <div className="px-4 py-3 space-y-2.5 max-h-60 overflow-y-auto">
                  {route.steps?.map((s, i) => (
                    <div key={i} className="flex items-start gap-3">
                      <div className="w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold shrink-0 mt-0.5"
                        style={{
                          background: isTrapped ? 'rgba(245,158,11,0.16)' : 'rgba(239,68,68,0.12)',
                          color: isTrapped ? '#fbbf24' : '#f87171',
                        }}>{i+1}</div>
                      <div className="flex-1">
                        <p className="text-xs font-semibold text-white">{s.instruction}</p>
                        <p className="text-xs text-slate-400">{s.detail}</p>
                        {s.warning && (
                          <p className="text-xs text-amber-400 mt-0.5 flex items-center gap-1">
                            <AlertTriangle size={10} />{s.warning}
                          </p>
                        )}
                      </div>
                      {s.distance && <span className="text-xs text-slate-600 ml-auto shrink-0">{s.distance}</span>}
                    </div>
                  ))}
                </div>
                <div className="px-4 py-3 border-t flex gap-2" style={{ borderColor: isTrapped ? 'rgba(245,158,11,0.2)' : '#1e293b' }}>
                  <button onClick={() => setNavigating(true)}
                    className="flex-1 py-2.5 rounded-xl font-bold text-sm text-white flex items-center justify-center gap-2"
                    style={{ background: isTrapped ? 'linear-gradient(135deg,#d97706,#b45309)' : 'linear-gradient(135deg,#dc2626,#b91c1c)' }}>
                    <StepForward size={15} />
                    {isTrapped
                      ? (voiceOn ? 'Walk Through Safety Measures (Voice)' : 'Walk Through Safety Measures')
                      : (voiceOn ? 'Start Navigation (Voice On)' : 'Start Navigation')}
                  </button>
                </div>
              </motion.div>
              );
            })()}
          </AnimatePresence>

          {/* Hazard simulator */}
          <HazardSimulator blueprint={blueprint} activeHazards={activeHazards} onHazardChange={setActiveHazards} />

          {/* Danger warnings */}
          {allDanger.length > 0 && (
            <div className="rounded-xl px-3 py-2.5 flex items-start gap-2"
              style={{ background: 'rgba(239,68,68,0.06)', border: '1px solid rgba(239,68,68,0.15)' }}>
              <AlertTriangle size={13} className="text-red-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-semibold text-red-400">Active hazards — A* routes around these</p>
                <p className="text-xs text-slate-500 mt-0.5">{allDanger.map(d => d.label || d).join(' · ')}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
