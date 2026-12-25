/**
 * GuestEvacuationInstructions
 *
 * Shows AI-generated personalized evacuation instructions for a specific guest
 * based on their room number and the emergency broadcast details.
 *
 * AI Call Flow:
 *   Guest sees broadcast → clicks "Get My Instructions" →
 *   POST /api/evacuation/guest-instructions (room + emergency type + location + floor plan) →
 *   Claude/Gemini generates personalized step-by-step escape plan →
 *   Displayed in this component
 */

import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { AlertTriangle, CheckCircle, X, Navigation, ChevronRight, Loader, ShieldAlert, Route, ArrowRight } from 'lucide-react';
import toast from 'react-hot-toast';

const URGENCY_CONFIG = {
  critical: { color: '#ef4444', bg: 'rgba(239,68,68,0.12)', border: 'rgba(239,68,68,0.4)', label: 'CRITICAL', pulse: true },
  high:     { color: '#f97316', bg: 'rgba(249,115,22,0.12)', border: 'rgba(249,115,22,0.4)', label: 'HIGH', pulse: false },
  medium:   { color: '#f59e0b', bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.3)', label: 'MEDIUM', pulse: false },
};

const EMERGENCY_ICONS = {
  fire: '🔥', smoke: '💨', flood: '🌊', security: '🚨',
  medical: '🏥', earthquake: '🌍', gas_leak: '⚠️', other: '🔔',
};

function StepCard({ step, index, isAlternate }) {
  const hasWarning = step.warning && step.warning.trim();
  return (
    <motion.div
      initial={{ opacity: 0, x: -10 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ delay: index * 0.07 }}
      className="flex gap-3 py-3 border-b border-slate-800 last:border-0"
    >
      {/* Step number */}
      <div className="shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold"
        style={{
          background: isAlternate ? 'rgba(59,130,246,0.2)' : 'rgba(239,68,68,0.2)',
          color: isAlternate ? '#60a5fa' : '#f87171',
          border: `1px solid ${isAlternate ? 'rgba(59,130,246,0.4)' : 'rgba(239,68,68,0.3)'}`,
        }}>
        {step.step}
      </div>

      {/* Content */}
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-white">{step.action}</p>
        <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">{step.detail}</p>
        {hasWarning && (
          <div className="flex items-center gap-1.5 mt-1.5 px-2 py-1 rounded-md"
            style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.25)' }}>
            <AlertTriangle size={10} className="text-red-400 shrink-0" />
            <p className="text-xs text-red-300">{step.warning}</p>
          </div>
        )}
      </div>
    </motion.div>
  );
}

export default function GuestEvacuationInstructions({ broadcastData, roomNumber, onClose, floorPlanAnalysis }) {
  const [loading, setLoading] = useState(false);
  const [instructions, setInstructions] = useState(null);
  const [error, setError] = useState(null);
  const [activeRoute, setActiveRoute] = useState('primary'); // 'primary' | 'alternate'

  const emergencyIcon = EMERGENCY_ICONS[broadcastData?.emergencyType] || '🚨';

  async function fetchInstructions() {
    setLoading(true);
    setError(null);
    try {
      if (!floorPlanAnalysis?.id) {
        throw new Error('No floor plan uploaded yet. Please follow staff guidance and posted evacuation signs.');
      }

      const res = await fetch('/evacuation-api/get-evacuation-route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          floor_id: floorPlanAnalysis.id,
          user_location: `Room ${roomNumber}`,
          danger_zone: broadcastData?.emergencyLocation || broadcastData?.title || 'unknown location',
          danger_type: broadcastData?.emergencyType || 'emergency',
          additional_info: broadcastData?.message || '',
        }),
      });

      const result = await res.json();

      if (!res.ok || !result.success) {
        throw new Error(result.error || 'Failed to generate evacuation route');
      }

      const r = result.route || {};

      // Map Flask response shape → UI shape expected by this component
      const primarySteps = (r.primary_route?.steps || []).map((s, i) => {
        const colonIdx = s.indexOf(':');
        const action = colonIdx > -1 ? s.slice(0, colonIdx).replace(/^Step\s*\d+[:\s]*/i, '').trim() : `Step ${i + 1}`;
        const detail = colonIdx > -1 ? s.slice(colonIdx + 1).trim() : s;
        return { step: i + 1, action: action || `Step ${i + 1}`, detail, warning: null };
      });

      const altSteps = (r.alternate_route?.steps || []).map((s, i) => {
        const colonIdx = s.indexOf(':');
        const action = colonIdx > -1 ? s.slice(0, colonIdx).replace(/^Step\s*\d+[:\s]*/i, '').trim() : `Step ${i + 1}`;
        const detail = colonIdx > -1 ? s.slice(colonIdx + 1).trim() : s;
        return { step: i + 1, action: action || `Step ${i + 1}`, detail, warning: null };
      });

      const urgencyMap = { HIGH: 'high', CRITICAL: 'critical', MEDIUM: 'medium', LOW: 'medium' };
      const urgency = urgencyMap[(r.urgency_level || 'HIGH').toUpperCase()] || 'high';
      const canEvacuate = r.can_evacuate !== false && String(r.status || '').toUpperCase() !== 'SHELTER_IN_PLACE';
      const shelterMeasures = Array.isArray(r.shelter_in_place_measures) ? r.shelter_in_place_measures : [];

      setInstructions({
        canEvacuate,
        shelterInPlace: !canEvacuate,
        blockedReason: r.blocked_reason || null,
        shelterMeasures,
        summary: r.danger_zone_assessment || (canEvacuate
          ? `Evacuate from Room ${roomNumber} immediately. Follow the route below.`
          : `STAY WHERE YOU ARE inside Room ${roomNumber} — no safe exit route is clear.`),
        urgency: canEvacuate ? urgency : 'critical',
        primaryRoute: {
          exitName: r.primary_route?.exit_used || (canEvacuate ? 'Nearest Exit' : 'NONE — SHELTER IN PLACE'),
          steps: canEvacuate ? primarySteps : (shelterMeasures.length ? shelterMeasures.map((txt, idx) => {
            const ci = txt.indexOf(':');
            return {
              step: idx + 1,
              action: ci > -1 ? txt.slice(0, ci).trim() : `Safety Measure ${idx + 1}`,
              detail: ci > -1 ? txt.slice(ci + 1).trim() : txt,
              warning: idx === 0 ? (r.blocked_reason || 'Exit path passes through danger area') : null,
            };
          }) : primarySteps),
        },
        alternateRoute: {
          exitName: r.alternate_route?.exit_used || 'Alternate Exit',
          steps: canEvacuate ? altSteps : [],
        },
        doNotDo: (r.safety_tips || []).filter(t =>
          /do not|don't|avoid|never/i.test(t)
        ),
        assemblyPoint: r.assembly_point || null,
        specialNote: r.safety_tips?.filter(t =>
          !/do not|don't|avoid|never/i.test(t)
        ).join(' ') || null,
      });
    } catch (err) {
      setError(err?.message || 'Could not generate instructions. Please follow staff guidance.');
      toast.error('Could not load evacuation route. Follow staff guidance.');
    } finally {
      setLoading(false);
    }
  }

  const urgency = URGENCY_CONFIG[instructions?.urgency] || URGENCY_CONFIG.high;
  const currentRoute = activeRoute === 'primary'
    ? instructions?.primaryRoute
    : instructions?.alternateRoute;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 p-0 sm:items-center sm:p-4"
    >
      <motion.div
        initial={{ y: 60, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 60, opacity: 0 }}
        className="w-full max-w-lg rounded-t-2xl sm:rounded-2xl overflow-hidden"
        style={{ background: '#0a0d14', border: '1px solid rgba(239,68,68,0.3)', maxHeight: '92vh' }}
      >
        {/* Header */}
        <div className="px-4 py-4 flex items-center justify-between"
          style={{ background: 'linear-gradient(135deg, #1a0a0a, #0f172a)', borderBottom: '1px solid rgba(239,68,68,0.2)' }}>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center text-xl"
              style={{ background: 'rgba(239,68,68,0.15)', border: '1px solid rgba(239,68,68,0.3)' }}>
              {emergencyIcon}
            </div>
            <div>
              <h2 className="font-bold text-white text-sm" style={{ fontFamily: 'Space Grotesk' }}>
                My Evacuation Instructions
              </h2>
              <p className="text-xs text-slate-400">Room {roomNumber} · AI-generated for your location</p>
            </div>
          </div>
          <button onClick={onClose}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:text-white hover:bg-slate-800 transition-all">
            <X size={16} />
          </button>
        </div>

        <div className="overflow-y-auto" style={{ maxHeight: 'calc(92vh - 72px)' }}>
          <div className="p-4 space-y-4">

            {/* Emergency context pill */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-1 rounded-full text-xs font-semibold text-red-300"
                style={{ background: 'rgba(239,68,68,0.15)', border: '1px solid rgba(239,68,68,0.3)' }}>
                {emergencyIcon} {(broadcastData?.emergencyType || 'Emergency').toUpperCase()}
              </span>
              {broadcastData?.emergencyLocation && (
                <span className="px-2.5 py-1 rounded-full text-xs text-orange-300"
                  style={{ background: 'rgba(249,115,22,0.1)', border: '1px solid rgba(249,115,22,0.25)' }}>
                  📍 {broadcastData.emergencyLocation}
                </span>
              )}
            </div>

            {/* Fetch trigger — before instructions load */}
            {!instructions && !loading && !error && (
              <div className="rounded-2xl p-6 text-center"
                style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
                <div className="text-4xl mb-3">🤖</div>
                <h3 className="font-bold text-white mb-1" style={{ fontFamily: 'Space Grotesk' }}>
                  Get Your Personal Escape Plan
                </h3>
                <p className="text-xs text-slate-400 mb-4 leading-relaxed">
                  AI will analyze the building floor plan and the incident at{' '}
                  <strong className="text-orange-300">{broadcastData?.emergencyLocation || 'the incident location'}</strong>{' '}
                  to generate step-by-step evacuation instructions specific to <strong className="text-white">Room {roomNumber}</strong>.
                </p>
                {floorPlanAnalysis?.id ? (
                  <p className="text-xs text-emerald-400 mb-4 flex items-center justify-center gap-1.5">
                    <CheckCircle size={12} /> Floor plan loaded — personalized route available
                  </p>
                ) : (
                  <p className="text-xs text-yellow-500 mb-4 flex items-center justify-center gap-1.5">
                    <AlertTriangle size={12} /> No floor plan uploaded — general guidance will be provided
                  </p>
                )}
                <motion.button
                  whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }}
                  onClick={fetchInstructions}
                  className="w-full py-3 rounded-xl font-bold text-white flex items-center justify-center gap-2"
                  style={{ background: 'linear-gradient(135deg, #ef4444, #b91c1c)', boxShadow: '0 4px 20px rgba(239,68,68,0.35)' }}>
                  <Navigation size={16} /> Generate My Evacuation Route
                </motion.button>
              </div>
            )}

            {/* Loading state */}
            {loading && (
              <div className="rounded-2xl p-8 flex flex-col items-center gap-4"
                style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
                <div className="relative">
                  <div className="w-14 h-14 rounded-full flex items-center justify-center text-2xl"
                    style={{ background: 'rgba(239,68,68,0.15)', border: '1px solid rgba(239,68,68,0.3)' }}>
                    🤖
                  </div>
                  <Loader size={14} className="text-red-400 animate-spin absolute -top-1 -right-1" />
                </div>
                <div className="text-center">
                  <p className="text-sm font-semibold text-white mb-1">AI Analyzing Your Situation…</p>
                  <p className="text-xs text-slate-500">
                    Checking Room {roomNumber} position against the {broadcastData?.emergencyType || 'emergency'} at {broadcastData?.emergencyLocation || 'the incident'}
                  </p>
                </div>
                <div className="w-full bg-slate-800 rounded-full h-1.5">
                  <motion.div
                    className="h-1.5 rounded-full bg-red-500"
                    animate={{ width: ['0%', '90%'] }}
                    transition={{ duration: 3, ease: 'easeInOut' }}
                  />
                </div>
              </div>
            )}

            {/* Error state */}
            {error && !loading && (
              <div className="rounded-xl p-4 flex gap-3"
                style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}>
                <AlertTriangle size={16} className="text-red-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-red-300">Could not generate instructions</p>
                  <p className="text-xs text-slate-400 mt-0.5">{error}</p>
                  <button onClick={fetchInstructions}
                    className="mt-2 text-xs text-red-400 underline">Try again</button>
                </div>
              </div>
            )}

            {/* Instructions loaded */}
            {instructions && !loading && (
              <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-4">

                {/* Urgency + Summary */}
                {instructions.shelterInPlace ? (
                  <div className="rounded-xl p-4"
                    style={{ background: 'rgba(245,158,11,0.14)', border: '2px solid rgba(245,158,11,0.65)' }}>
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-amber-500 text-black animate-pulse">
                        🛑 STAY WHERE YOU ARE — SHELTER IN PLACE
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-white leading-relaxed">{instructions.summary}</p>
                    {instructions.blockedReason && (
                      <p className="text-xs text-amber-300 mt-1.5">{instructions.blockedReason}</p>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl p-4"
                    style={{ background: urgency.bg, border: `1px solid ${urgency.border}` }}>
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-xs font-bold px-2 py-0.5 rounded-full"
                        style={{ background: urgency.color, color: '#fff' }}>
                        {urgency.label}
                      </span>
                      <span className="text-xs text-slate-400">AI Assessment · Room {roomNumber}</span>
                    </div>
                    <p className="text-sm text-white leading-relaxed">{instructions.summary}</p>
                  </div>
                )}

                {/* Route tabs (hidden when sheltering in place) */}
                {!instructions.shelterInPlace && (
                  <div className="flex gap-2">
                    <button
                      onClick={() => setActiveRoute('primary')}
                      className="flex-1 py-2 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5"
                      style={{
                        background: activeRoute === 'primary' ? 'rgba(239,68,68,0.2)' : '#1a2235',
                        border: `1px solid ${activeRoute === 'primary' ? 'rgba(239,68,68,0.5)' : '#1e2d45'}`,
                        color: activeRoute === 'primary' ? '#f87171' : '#64748b',
                      }}>
                      <Route size={12} /> Primary Route
                    </button>
                    {instructions.alternateRoute?.steps?.length > 0 && (
                      <button
                        onClick={() => setActiveRoute('alternate')}
                        className="flex-1 py-2 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5"
                        style={{
                          background: activeRoute === 'alternate' ? 'rgba(59,130,246,0.2)' : '#1a2235',
                          border: `1px solid ${activeRoute === 'alternate' ? 'rgba(59,130,246,0.4)' : '#1e2d45'}`,
                          color: activeRoute === 'alternate' ? '#60a5fa' : '#64748b',
                        }}>
                        <ArrowRight size={12} /> Backup Route
                      </button>
                    )}
                  </div>
                )}

                {/* Route steps / Shelter-in-Place Measures */}
                {currentRoute && (
                  <div className="rounded-xl overflow-hidden"
                    style={{
                      background: '#1a2235',
                      border: `1px solid ${instructions.shelterInPlace ? 'rgba(245,158,11,0.45)' : '#1e2d45'}`,
                    }}>
                    <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-300">
                        {instructions.shelterInPlace
                          ? `🛡️ Shelter-in-Place Safety Measures — Room ${roomNumber}`
                          : `${activeRoute === 'primary' ? '🟢 Primary' : '🔵 Backup'} — ${currentRoute.exitName}`}
                      </span>
                      <span className="text-xs text-slate-600">{currentRoute.steps?.length} {instructions.shelterInPlace ? 'measures' : 'steps'}</span>
                    </div>
                    <div className="px-4">
                      {(currentRoute.steps || []).map((step, i) => (
                        <StepCard key={i} step={step} index={i} isAlternate={activeRoute === 'alternate'} />
                      ))}
                    </div>
                  </div>
                )}

                {/* Do not do */}
                {instructions.doNotDo?.length > 0 && (
                  <div className="rounded-xl p-4"
                    style={{ background: 'rgba(239,68,68,0.07)', border: '1px solid rgba(239,68,68,0.2)' }}>
                    <p className="text-xs font-bold text-red-400 uppercase tracking-wider mb-2">⛔ Do NOT</p>
                    <div className="space-y-1.5">
                      {instructions.doNotDo.map((item, i) => (
                        <div key={i} className="flex items-start gap-2">
                          <span className="text-red-500 text-xs mt-0.5">✗</span>
                          <p className="text-xs text-slate-300">{item}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Assembly point */}
                {instructions.assemblyPoint && (
                  <div className="rounded-xl p-4 flex gap-3"
                    style={{ background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.25)' }}>
                    <CheckCircle size={16} className="text-emerald-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-xs font-bold text-emerald-400 mb-0.5">Assembly Point</p>
                      <p className="text-xs text-slate-300">{instructions.assemblyPoint}</p>
                    </div>
                  </div>
                )}

                {/* Special note */}
                {instructions.specialNote && (
                  <div className="rounded-xl p-3 flex gap-2"
                    style={{ background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.2)' }}>
                    <ShieldAlert size={14} className="text-yellow-400 shrink-0 mt-0.5" />
                    <p className="text-xs text-yellow-200">{instructions.specialNote}</p>
                  </div>
                )}

                {/* Refresh */}
                <button onClick={fetchInstructions}
                  className="w-full py-2 rounded-xl text-xs text-slate-500 border border-slate-800 hover:text-slate-300 hover:border-slate-600 transition-all">
                  ↻ Regenerate Instructions
                </button>
              </motion.div>
            )}

            {/* Footer note */}
            <p className="text-center text-xs text-slate-600 pb-2">
              Always follow instructions from on-site staff · Call 112 for immediate help
            </p>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}