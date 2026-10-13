import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Mic, MicOff, Zap, Globe, CheckCircle, X, Send } from 'lucide-react';
import toast from 'react-hot-toast';
import { voiceApi, alertApi } from '../../utils/api';
import { useAuthStore, useSocketStore } from '../../store';

const LANGUAGES = [
  { code: 'en-US', label: 'English',   flag: '🇺🇸', short: 'en' },
  { code: 'hi-IN', label: 'हिंदी',      flag: '🇮🇳', short: 'hi' },
  { code: 'es-ES', label: 'Español',   flag: '🇪🇸', short: 'es' },
  { code: 'fr-FR', label: 'Français',  flag: '🇫🇷', short: 'fr' },
  { code: 'ar-SA', label: 'العربية',   flag: '🇸🇦', short: 'ar' },
  { code: 'zh-CN', label: '中文',       flag: '🇨🇳', short: 'zh' },
  { code: 'de-DE', label: 'Deutsch',   flag: '🇩🇪', short: 'de' },
  { code: 'ja-JP', label: '日本語',     flag: '🇯🇵', short: 'ja' },
  { code: 'pt-BR', label: 'Português', flag: '🇧🇷', short: 'pt' },
  { code: 'ru-RU', label: 'Русский',   flag: '🇷🇺', short: 'ru' },
];

const TYPE_CONFIG = {
  fire:     { icon: '🔥', color: '#f97316' },
  medical:  { icon: '🏥', color: '#ef4444' },
  security: { icon: '🔒', color: '#8b5cf6' },
  accident: { icon: '⛑️',  color: '#f59e0b' },
  panic:    { icon: '🆘', color: '#ef4444' },
  other:    { icon: '⚠️', color: '#64748b' },
};

// Local keyword check — runs instantly, no API needed
const TRIGGER_WORDS = [
  'help','help me','emergency','fire','danger','attack','bleeding','cant breathe',
  "can't breathe",'chest pain','call police','someone help','save me','911','ambulance',
  'bachao','madad','aag','khatara','ayuda','emergencia','fuego','socorro',
  'aidez','urgence','au feu','au secours','hilfe','notfall','救命','助けて',
  '긴급','мساعدة','нجدة','помогите','пожар',
];

function localMatch(text) {
  const lower = text.toLowerCase();
  return TRIGGER_WORDS.some(w => lower.includes(w));
}

async function reverseGeocode(lat, lng) {
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`);
    const d = await r.json();
    return d.display_name || null;
  } catch { return null; }
}

// ─────────────────────────────────────────────────────────────────────────────

export default function VoicePanicButton({ gpsCoords, gpsAddress, onSOSTriggered }) {
  const { user } = useAuthStore();
  const { socket } = useSocketStore();

  const [status, setStatus]               = useState('idle');   // idle|requesting|listening|classifying|confirming|sending|error
  const [language, setLanguage]           = useState('en-US');
  const [showLangPicker, setShowLangPicker] = useState(false);
  const [isSupported, setIsSupported]     = useState(true);
  const [transcript, setTranscript]       = useState('');       // full accumulated transcript this session
  const [interimText, setInterimText]     = useState('');       // live interim words
  const [waveform, setWaveform]           = useState(Array(24).fill(2));
  const [detectionLog, setDetectionLog]   = useState([]);
  const [pendingAlert, setPendingAlert]   = useState(null);
  const [countdown, setCountdown]         = useState(5);
  const [classifyResult, setClassifyResult] = useState(null);

  const recRef          = useRef(null);
  const listeningRef    = useRef(false);
  const transcriptRef   = useRef('');     // mirrors transcript state, accessible in callbacks
  const classifyingRef  = useRef(false);
  const confirmedRef    = useRef(false);  // prevent double-fire after countdown
  const countdownRef    = useRef(null);
  const waveRAFRef      = useRef(null);
  const waveIntervalRef = useRef(null);
  const audioCtxRef     = useRef(null);
  const analyserRef     = useRef(null);
  const streamRef       = useRef(null);

  // ── check browser support ─────────────────────────────────────────────────
  useEffect(() => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) setIsSupported(false);
    return () => cleanup();
  }, []);

  // ── waveform from real audio ──────────────────────────────────────────────
  function startWaveform(stream) {
    try {
      audioCtxRef.current  = new (window.AudioContext || window.webkitAudioContext)();
      analyserRef.current  = audioCtxRef.current.createAnalyser();
      analyserRef.current.fftSize = 64;
      audioCtxRef.current.createMediaStreamSource(stream).connect(analyserRef.current);
      const buf = new Uint8Array(analyserRef.current.frequencyBinCount);
      const tick = () => {
        analyserRef.current?.getByteFrequencyData(buf);
        setWaveform(Array.from({ length: 24 }, (_, i) => {
          const v = buf[Math.floor((i / 24) * buf.length)];
          return Math.max(2, Math.round((v / 255) * 44));
        }));
        waveRAFRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      waveIntervalRef.current = setInterval(() => {
        setWaveform(Array.from({ length: 24 }, () => Math.max(2, Math.floor(Math.random() * 22))));
      }, 80);
    }
  }

  function stopWaveform() {
    if (waveRAFRef.current)   cancelAnimationFrame(waveRAFRef.current);
    if (waveIntervalRef.current) clearInterval(waveIntervalRef.current);
    try { analyserRef.current?.disconnect(); } catch (_) {}
    try { audioCtxRef.current?.close(); }      catch (_) {}
    setWaveform(Array(24).fill(2));
  }

  // ── cleanup everything ────────────────────────────────────────────────────
  function cleanup() {
    listeningRef.current = false;
    if (recRef.current) { try { recRef.current.abort(); } catch (_) {} recRef.current = null; }
    if (streamRef.current) { streamRef.current.getTracks().forEach(t => t.stop()); streamRef.current = null; }
    stopWaveform();
    clearInterval(countdownRef.current);
  }

  // ── start mic + recognition ───────────────────────────────────────────────
  async function startListening() {
    try {
      setStatus('requesting');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      startWaveform(stream);

      // Reset session
      setTranscript('');
      setInterimText('');
      transcriptRef.current = '';
      classifyingRef.current = false;
      confirmedRef.current = false;
      setPendingAlert(null);
      setClassifyResult(null);

      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      const rec = new SR();
      rec.continuous     = true;
      rec.interimResults = true;
      rec.lang           = language;
      rec.maxAlternatives = 1;

      rec.onstart = () => { listeningRef.current = true; setStatus('listening'); };

      rec.onresult = (e) => {
        let final = '', interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) final   += r[0].transcript + ' ';
          else           interim += r[0].transcript;
        }
        setInterimText(interim);
        if (final.trim()) {
          const accumulated = (transcriptRef.current + ' ' + final).trim();
          transcriptRef.current = accumulated;
          setTranscript(accumulated);
        }
      };

      rec.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') return;
        if (e.error === 'not-allowed') { setStatus('error'); listeningRef.current = false; }
      };

      rec.onend = () => {
        if (listeningRef.current) {
          // Auto-restart to keep session alive
          setTimeout(() => { try { rec.start(); } catch (_) {} }, 150);
        }
      };

      recRef.current = rec;
      rec.start();
    } catch (err) {
      setStatus('error');
      toast.error('Microphone access denied');
    }
  }

  // ── stop listening → classify whatever was said ───────────────────────────
  async function stopListening() {
    listeningRef.current = false;
    if (recRef.current) { try { recRef.current.stop(); } catch (_) {} recRef.current = null; }
    stopWaveform();
    if (streamRef.current) { streamRef.current.getTracks().forEach(t => t.stop()); streamRef.current = null; }

    const said = transcriptRef.current.trim();
    setInterimText('');

    if (!said) {
      // Nothing was said at all
      setStatus('idle');
      return;
    }

    // Classify what was said when the user stops
    await classifyAndMaybeAlert(said, true /* stopped = user intended */);
  }

  // ── core classify logic ───────────────────────────────────────────────────
  async function classifyAndMaybeAlert(text, userStopped = false) {
    if (classifyingRef.current) return;
    classifyingRef.current = true;
    setStatus('classifying');

    const langShort = LANGUAGES.find(l => l.code === language)?.short || 'en';
    const hasLocal = localMatch(text);

    let result = null;
    try {
      result = await voiceApi.classify({
        transcript: text,
        language: langShort,
        room: user?.room,
        // Always pass confidence=1 when user manually stopped — they intended it
        confidence: userStopped ? 1.0 : 0.8,
      });
    } catch (err) {
      console.error('classify API error:', err);
      // API failed → fall back to local keyword match
      result = {
        isEmergency: hasLocal,
        type: 'panic',
        severity: 'high',
        // Use relaxed threshold for fallback
        confidence: hasLocal ? 0.75 : 0.1,
        title: hasLocal ? `Voice Emergency — Room ${user?.room || 'Unknown'}` : null,
        description: text.substring(0, 120),
        detectedLanguage: langShort,
        reason: 'API unavailable, keyword match',
        fallback: true,
      };
    }

    classifyingRef.current = false;

    // Add to detection log
    setDetectionLog(prev => [{
      transcript: text.substring(0, 55),
      isEmergency: result?.isEmergency,
      type: result?.type,
      confidence: result?.confidence,
      time: new Date().toLocaleTimeString(),
      reason: result?.reason,
      fallback: result?.fallback,
    }, ...prev].slice(0, 6));

    setClassifyResult(result);

    // ── Decision: should we alert? ─────────────────────────────────────
    // Fire if AI says emergency AND confidence >= 0.55 (relaxed from 0.65)
    // OR if user stopped and local keyword matched (they clearly meant to say it)
    const shouldAlert = result?.isEmergency && (
      (result.confidence >= 0.55) ||
      (userStopped && hasLocal)
    );

    if (shouldAlert) {
      showConfirm({
        type: result.type || 'panic',
        severity: result.severity || 'high',
        title: result.title || `Voice Emergency — ${result.type || 'Panic'}`,
        description: result.description || text,
        transcript: text,
        detectedLanguage: result.detectedLanguage || langShort,
        aiConfidence: result.confidence,
        fallback: result.fallback,
      });
    } else {
      // Not an emergency — go back to idle or listening
      if (listeningRef.current) {
        setStatus('listening');
      } else {
        setStatus('idle');
        if (text.length > 5) {
          // Give feedback so user knows it was heard but not classified as emergency
          toast(`🎙️ Heard: "${text.substring(0, 50)}" — no emergency detected`, {
            duration: 3000,
            style: { background: '#1a2235', border: '1px solid #1e2d45', color: '#94a3b8', fontSize: '12px' },
          });
        }
      }
    }
  }

  // ── show the 5-second confirmation countdown ──────────────────────────────
  function showConfirm(alertData) {
    confirmedRef.current = false;
    setPendingAlert(alertData);
    setStatus('confirming');
    setCountdown(5);

    let c = 5;
    clearInterval(countdownRef.current);
    countdownRef.current = setInterval(() => {
      c -= 1;
      setCountdown(c);
      if (c <= 0) {
        clearInterval(countdownRef.current);
        if (!confirmedRef.current) fireVoiceSOS(alertData);
      }
    }, 1000);
  }

  function cancelAlert() {
    clearInterval(countdownRef.current);
    confirmedRef.current = true;
    setPendingAlert(null);
    setStatus('idle');
    toast('✅ Voice alert cancelled', { duration: 2000, style: { background: '#1a2235', color: '#94a3b8' } });
  }

  function confirmNow() {
    clearInterval(countdownRef.current);
    if (pendingAlert && !confirmedRef.current) {
      confirmedRef.current = true;
      fireVoiceSOS(pendingAlert);
    }
  }

  // ── actually fire the SOS ─────────────────────────────────────────────────
  async function fireVoiceSOS(alertData) {
    confirmedRef.current = true;
    setPendingAlert(null);
    setStatus('sending');

    let address = gpsAddress;
    if (gpsCoords && !address) address = await reverseGeocode(gpsCoords.lat, gpsCoords.lng);

    // Socket broadcast — instant
    socket?.emit('guest:sos', {
      message: `🎙️ VOICE SOS: "${alertData.transcript.substring(0, 80)}"`,
      room: user?.room,
      type: alertData.type,
      userId: user?.id,
      lat: gpsCoords?.lat,
      lng: gpsCoords?.lng,
      voiceTriggered: true,
      detectedLanguage: alertData.detectedLanguage,
    });

    // Create persisted alert
    try {
      await alertApi.create({
        type: alertData.type,
        severity: alertData.severity,
        title: `🎙️ ${alertData.title}`,
        description: `VOICE ALERT. Said: "${alertData.transcript.substring(0, 200)}". AI: ${Math.round((alertData.aiConfidence || 0) * 100)}% confidence. Lang: ${alertData.detectedLanguage}. Guest: ${user?.name}, Room ${user?.room || '?'}.`,
        location: address ? address.substring(0, 60) + '…' : `Room ${user?.room || 'Unknown'}`,
        floor: 2, zone: 'Wing-A',
        device_lat: gpsCoords?.lat || null,
        device_lng: gpsCoords?.lng || null,
        device_accuracy: gpsCoords?.accuracy || null,
        resolved_address: address || null,
        metadata: {
          room: user?.room,
          guest_name: user?.name,
          sos: true,
          voice_triggered: true,
          voice_transcript: alertData.transcript,
          voice_language: alertData.detectedLanguage,
          ai_confidence: alertData.aiConfidence,
        },
      });

      setStatus('idle');
      setTranscript('');
      transcriptRef.current = '';
      onSOSTriggered?.();

      toast.error(
        <div>
          <div className="font-bold">🎙️ Voice SOS Sent!</div>
          <div className="text-xs mt-1 opacity-80">"{alertData.transcript.substring(0, 60)}"</div>
          <div className="text-xs mt-0.5 opacity-60">Help is on the way.</div>
        </div>,
        { duration: 10000, style: { background: '#1a0000', border: '2px solid #ef4444', color: '#fca5a5' } }
      );
    } catch (err) {
      setStatus('idle');
      toast.error('Failed to send voice SOS — tap the red SOS button instead');
    }
  }

  // ── language change restarts recognition ──────────────────────────────────
  useEffect(() => {
    if (recRef.current && listeningRef.current) {
      try { recRef.current.stop(); } catch (_) {} // onend will restart with new lang
    }
  }, [language]);

  // ─────────────────────────────────────────────────────────────────────────
  const currentLang = LANGUAGES.find(l => l.code === language) || LANGUAGES[0];
  const isActive    = ['listening', 'classifying', 'confirming', 'sending'].includes(status);
  const emType      = pendingAlert ? (TYPE_CONFIG[pendingAlert.type] || TYPE_CONFIG.other) : null;
  const displayText = interimText || transcript;

  // ── not supported ──────────────────────────────────────────────────────────
  if (!isSupported) {
    return (
      <div className="rounded-xl p-4 flex items-center gap-3"
        style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
        <MicOff size={18} className="text-slate-500 shrink-0" />
        <div>
          <div className="text-sm font-medium text-slate-300">Voice Trigger Unavailable</div>
          <div className="text-xs text-slate-500 mt-0.5">Requires Chrome or Edge. Use the SOS button instead.</div>
        </div>
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div className="relative">

      {/* ── Confirmation overlay ─────────────────────────────────────── */}
      <AnimatePresence>
        {pendingAlert && (
          <motion.div
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.92 }}
            className="absolute inset-0 z-20 rounded-2xl flex flex-col items-center justify-center p-5 text-center"
            style={{ background: '#07000f', border: `2px solid ${emType?.color}` }}>

            <motion.div animate={{ scale: [1, 1.18, 1] }} transition={{ duration: 0.9, repeat: Infinity }}
              className="text-5xl mb-3">{emType?.icon}</motion.div>

            <div className="text-xs font-bold uppercase tracking-widest mb-1" style={{ color: emType?.color }}>
              🎙️ Voice Emergency Detected
            </div>
            <div className="text-base font-black text-white mb-2" style={{ fontFamily: 'Space Grotesk' }}>
              {pendingAlert.title}
            </div>
            <div className="text-xs text-slate-400 italic mb-1 max-w-[280px]">
              "{pendingAlert.transcript.substring(0, 90)}"
            </div>
            <div className="text-xs text-slate-500 mb-5">
              Confidence {Math.round((pendingAlert.aiConfidence || 0) * 100)}%
              {pendingAlert.fallback && ' · keyword match'}
              {' · '}lang: {pendingAlert.detectedLanguage}
            </div>

            {/* Countdown ring */}
            <div className="relative w-16 h-16 mb-3">
              <svg className="absolute inset-0 -rotate-90" viewBox="0 0 64 64">
                <circle cx="32" cy="32" r="27" fill="none" stroke="rgba(239,68,68,0.12)" strokeWidth="5" />
                <motion.circle cx="32" cy="32" r="27" fill="none"
                  stroke={emType?.color || '#ef4444'} strokeWidth="5" strokeLinecap="round"
                  strokeDasharray={`${2 * Math.PI * 27}`}
                  animate={{ strokeDashoffset: `${2 * Math.PI * 27 * (countdown / 5)}` }}
                  transition={{ duration: 0.9, ease: 'linear' }} />
              </svg>
              <div className="absolute inset-0 flex items-center justify-center">
                <span className="text-2xl font-black text-white">{countdown}</span>
              </div>
            </div>
            <div className="text-xs text-slate-400 mb-4">SOS sends in {countdown}s</div>

            <div className="flex gap-3 w-full">
              <button onClick={cancelAlert}
                className="flex-1 py-2.5 rounded-xl text-sm font-semibold border border-slate-700 text-slate-300 hover:bg-slate-800 transition-all flex items-center justify-center gap-1.5">
                <X size={13} /> Cancel
              </button>
              <button onClick={confirmNow}
                className="flex-1 py-2.5 rounded-xl text-sm font-bold text-white transition-all flex items-center justify-center gap-1.5"
                style={{ background: `linear-gradient(135deg, ${emType?.color}, ${emType?.color}99)` }}>
                <Send size={13} /> Send Now
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── Main panel ───────────────────────────────────────────────── */}
      <div className="rounded-2xl overflow-hidden" style={{
        background: '#0d1220',
        border: `1px solid ${isActive ? 'rgba(239,68,68,0.35)' : '#1e2d45'}`,
        transition: 'border-color 0.4s',
      }}>

        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3"
          style={{ background: '#0a0f1c', borderBottom: '1px solid #1a2235' }}>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Mic size={14} className={isActive ? 'text-red-400' : 'text-slate-500'} />
              {isActive && (
                <motion.div className="absolute -inset-1.5 rounded-full border border-red-500/40"
                  animate={{ scale: [1, 1.6, 1], opacity: [0.7, 0, 0.7] }}
                  transition={{ duration: 1.4, repeat: Infinity }} />
              )}
            </div>
            <span className="text-xs font-semibold text-white">Voice Panic Button</span>
            {status === 'classifying' && (
              <span className="text-xs text-amber-400 flex items-center gap-1">
                <motion.span animate={{ opacity: [1, 0, 1] }} transition={{ duration: 0.5, repeat: Infinity }}>●</motion.span>
                Analyzing…
              </span>
            )}
            {status === 'sending' && (
              <span className="text-xs text-red-400 flex items-center gap-1">
                <motion.span animate={{ opacity: [1, 0, 1] }} transition={{ duration: 0.4, repeat: Infinity }}>●</motion.span>
                Sending SOS…
              </span>
            )}
          </div>

          {/* Language picker */}
          <div className="relative">
            <button onClick={() => setShowLangPicker(p => !p)}
              className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-slate-400 hover:bg-slate-800 transition-all">
              <span>{currentLang.flag}</span>
              <span className="hidden sm:inline">{currentLang.label}</span>
              <Globe size={10} className="opacity-60" />
            </button>
            <AnimatePresence>
              {showLangPicker && (
                <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }}
                  className="absolute right-0 top-8 z-30 rounded-xl py-1.5 w-40 shadow-2xl"
                  style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>
                  {LANGUAGES.map(l => (
                    <button key={l.code} onClick={() => { setLanguage(l.code); setShowLangPicker(false); }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-slate-700/60 transition-all"
                      style={{ color: language === l.code ? '#f87171' : '#94a3b8' }}>
                      <span>{l.flag}</span><span className="flex-1 text-left">{l.label}</span>
                      {language === l.code && <CheckCircle size={10} />}
                    </button>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        <div className="px-4 py-4">
          {/* ── IDLE state ── */}
          {(status === 'idle' || status === 'requesting') && (
            <div className="flex flex-col items-center gap-3 py-1">
              <div className="text-xs text-slate-500 text-center max-w-xs">
                Press <strong className="text-slate-300">Start</strong>, speak your emergency,
                then press <strong className="text-slate-300">Stop</strong>. AI will classify and alert responders.
              </div>
              <button onClick={startListening} disabled={status === 'requesting'}
                className="flex items-center gap-2 px-6 py-3 rounded-xl font-bold text-white text-sm disabled:opacity-50 transition-all active:scale-95"
                style={{ background: 'linear-gradient(135deg,#ef4444,#b91c1c)', boxShadow: '0 4px 18px rgba(239,68,68,0.3)' }}>
                {status === 'requesting'
                  ? <><motion.span animate={{ rotate: 360 }} transition={{ duration: 0.8, repeat: Infinity, ease: 'linear' }}><Zap size={15} /></motion.span> Starting…</>
                  : <><Mic size={15} /> Start Voice Monitoring</>}
              </button>
            </div>
          )}

          {/* ── ERROR state ── */}
          {status === 'error' && (
            <div className="flex items-center gap-3 py-2">
              <MicOff size={20} className="text-red-400 shrink-0" />
              <div>
                <div className="text-sm font-semibold text-white">Microphone Denied</div>
                <div className="text-xs text-slate-500">Allow mic access in browser settings, then refresh the page.</div>
              </div>
            </div>
          )}

          {/* ── LISTENING / CLASSIFYING state ── */}
          {(status === 'listening' || status === 'classifying') && (
            <div>
              {/* Real audio waveform */}
              <div className="flex items-end justify-center gap-[2px] h-12 mb-3">
                {waveform.map((h, i) => (
                  <motion.div key={i}
                    animate={{ height: `${h}px` }}
                    transition={{ duration: 0.07, ease: 'linear' }}
                    className="w-[3px] rounded-full"
                    style={{
                      background: `hsl(${195 + i * 4}, 80%, ${38 + h * 0.5}%)`,
                      minHeight: 2,
                    }} />
                ))}
              </div>

              {/* Live transcript */}
              <div className="rounded-lg px-3 py-2.5 mb-3 min-h-[40px]"
                style={{ background: '#060a12', border: '1px solid #1a2235' }}>
                {displayText ? (
                  <p className="text-xs text-slate-200 leading-relaxed">
                    <span className="text-slate-400">Heard: </span>
                    <span className="italic">"{displayText}"</span>
                  </p>
                ) : (
                  <p className="text-xs text-slate-600 italic">Listening in {currentLang.flag} {currentLang.label}…</p>
                )}
              </div>

              {/* Status + stop button */}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <motion.div className="w-2 h-2 rounded-full bg-red-500"
                    animate={{ opacity: [1, 0.15, 1] }} transition={{ duration: 1.0, repeat: Infinity }} />
                  <span className="text-xs text-slate-400">
                    {status === 'classifying' ? 'Analyzing transcript…' : `Live · ${currentLang.flag} ${currentLang.label}`}
                  </span>
                </div>
                <button onClick={stopListening}
                  disabled={status === 'classifying'}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all disabled:opacity-40"
                  style={{ background: 'rgba(239,68,68,0.15)', color: '#f87171', border: '1px solid rgba(239,68,68,0.3)' }}>
                  <MicOff size={11} /> Stop & Analyze
                </button>
              </div>
            </div>
          )}
        </div>

        {/* ── Trigger phrases hint (when idle) ── */}
        {status === 'idle' && (
          <div className="px-4 pb-3">
            <div className="rounded-lg p-2.5" style={{ background: 'rgba(239,68,68,0.04)', border: '1px solid rgba(239,68,68,0.08)' }}>
              <p className="text-xs text-slate-500 mb-1.5 font-medium">Say things like:</p>
              <div className="flex flex-wrap gap-1">
                {['Help me!','Emergency!','Fire!','Bachao!','Ayuda!','Au secours!','救命!','助けて!'].map(p => (
                  <span key={p} className="text-xs px-1.5 py-0.5 rounded text-slate-400"
                    style={{ background: '#1a2235', border: '1px solid #1e2d45' }}>{p}</span>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ── Last classification result (when idle, after a classify) ── */}
        {status === 'idle' && classifyResult && !pendingAlert && (
          <div className="px-4 pb-3">
            <div className="rounded-lg p-2.5 flex items-start gap-2"
              style={{
                background: classifyResult.isEmergency ? 'rgba(239,68,68,0.07)' : 'rgba(16,185,129,0.05)',
                border: `1px solid ${classifyResult.isEmergency ? 'rgba(239,68,68,0.2)' : 'rgba(16,185,129,0.15)'}`,
              }}>
              <span className="text-base shrink-0">{classifyResult.isEmergency ? '🚨' : '✅'}</span>
              <div>
                <div className="text-xs font-semibold" style={{ color: classifyResult.isEmergency ? '#f87171' : '#34d399' }}>
                  {classifyResult.isEmergency ? 'Emergency detected — sending SOS' : 'No emergency detected'}
                </div>
                <div className="text-xs text-slate-500 mt-0.5">{classifyResult.reason}</div>
              </div>
            </div>
          </div>
        )}

        {/* ── Detection log ── */}
        {detectionLog.length > 0 && (
          <div className="px-4 pb-4">
            <p className="text-xs text-slate-600 uppercase tracking-wider mb-1.5">Session log</p>
            <div className="space-y-1">
              {detectionLog.map((log, i) => (
                <div key={i} className="flex items-center gap-2 text-xs rounded-md px-2 py-1.5"
                  style={{ background: log.isEmergency ? 'rgba(239,68,68,0.07)' : '#0d1220' }}>
                  <span className={log.isEmergency ? 'text-red-400' : 'text-emerald-600'}>
                    {log.isEmergency ? '🚨' : '✓'}
                  </span>
                  <span className="flex-1 text-slate-500 truncate italic">"{log.transcript}"</span>
                  {log.confidence != null && (
                    <span className="text-slate-600 shrink-0">{Math.round(log.confidence * 100)}%</span>
                  )}
                  <span className="text-slate-700 shrink-0">{log.time}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
