/**
 * Lightweight concurrent client-side video frame threat analyzer.
 * Runs non-blocking at ~2 FPS per active camera feed (webcam/video/stream)
 * to detect sustained Flame / Fire chromaticity + flicker and rapid multi-region
 * kinetic bursts (violence/altercation), capturing a JPEG evidence frame
 * once sustained threshold is reached.
 */

const SAMPLE_W = 80;
const SAMPLE_H = 60;

export function createMonitorState() {
  return {
    prevGray: null,
    prevFirePixels: 0,
    fireStartMs: null,
    violenceStartMs: null,
    lastTriggerMs: 0,
    canvas: document.createElement('canvas'),
  };
}

/**
 * Analyze a <video> or <img> frame element and return live scores + sustained trigger info.
 */
export function analyzeMediaElement(mediaEl, state, options = {}) {
  const {
    sustainedMs = 2800,
    cooldownMs = 25000,
  } = options;

  if (!mediaEl || !state) return null;

  const isVideo = mediaEl.tagName === 'VIDEO';
  if (isVideo && (mediaEl.readyState < 2 || mediaEl.paused || mediaEl.ended)) {
    return null;
  }
  if (!isVideo && !mediaEl.complete) return null;

  const canvas = state.canvas;
  if (canvas.width !== SAMPLE_W) canvas.width = SAMPLE_W;
  if (canvas.height !== SAMPLE_H) canvas.height = SAMPLE_H;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  try {
    ctx.drawImage(mediaEl, 0, 0, SAMPLE_W, SAMPLE_H);
  } catch {
    // Tainted cross-origin stream cannot be read by canvas pixel analyzer
    return { corsBlocked: true, fireScore: 0, violenceScore: 0, fireSec: 0, violenceSec: 0, trigger: null };
  }

  const imgData = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
  const totalPixels = SAMPLE_W * SAMPLE_H;
  const currGray = new Uint8Array(totalPixels);

  let flameCoreCount = 0;
  let flameHaloCount = 0;
  let motionPixels = 0;

  for (let i = 0, p = 0; i < imgData.length; i += 4, p++) {
    const r = imgData[i];
    const g = imgData[i + 1];
    const b = imgData[i + 2];

    // Luminance (BT.601)
    const lum = (77 * r + 150 * g + 29 * b) >> 8;
    currGray[p] = lum;

    // Flame / fire detection: high luminance + strong R >= G > B separation
    const rbDiff = r - b;
    const rgDiff = r - g;
    if (r >= 200 && g >= 90 && g <= r + 10 && b <= 135 && rbDiff >= 75 && lum >= 135) {
      flameCoreCount++;
    } else if (r >= 175 && g >= 65 && r > g && g > b + 15 && rbDiff >= 65) {
      flameHaloCount++;
    }

    if (state.prevGray) {
      const diff = Math.abs(lum - state.prevGray[p]);
      if (diff > 28) motionPixels++;
    }
  }

  state.prevGray = currGray;

  const coreRatio = flameCoreCount / totalPixels;
  const haloRatio = (flameCoreCount + flameHaloCount) / totalPixels;
  const motionRatio = motionPixels / totalPixels;

  // Flicker bonus when flame area pulses slightly between frames
  const flickerDelta = Math.abs(flameCoreCount - state.prevFirePixels);
  state.prevFirePixels = flameCoreCount;
  const hasFlamePresence = coreRatio >= 0.015 && haloRatio >= 0.025;
  const isFireFrame = coreRatio >= 0.022 || (hasFlamePresence && flickerDelta >= 2);
  const fireScore = isFireFrame ? Math.min(0.99, 0.55 + coreRatio * 8.5 + (flickerDelta > 1 ? 0.08 : 0)) : Math.min(0.45, coreRatio * 12);

  // Rapid wide-scene kinetic agitation (heuristic fallback for non-Python browser streams)
  const isViolenceFrame = !isFireFrame && motionRatio >= 0.24;
  const violenceScore = isViolenceFrame ? Math.min(0.95, 0.55 + motionRatio * 1.4) : Math.min(0.45, motionRatio * 1.2);

  const now = Date.now();
  if (isFireFrame) {
    if (!state.fireStartMs) state.fireStartMs = now;
  } else {
    state.fireStartMs = null;
  }

  if (isViolenceFrame) {
    if (!state.violenceStartMs) state.violenceStartMs = now;
  } else {
    state.violenceStartMs = null;
  }

  const fireElapsedMs = state.fireStartMs ? now - state.fireStartMs : 0;
  const violenceElapsedMs = state.violenceStartMs ? now - state.violenceStartMs : 0;

  let trigger = null;
  const cooldownReady = now - state.lastTriggerMs >= cooldownMs;

  if (cooldownReady && fireElapsedMs >= sustainedMs) {
    state.lastTriggerMs = now;
    trigger = {
      threat_type: 'FIRE',
      confidence: Number(fireScore.toFixed(2)),
      sustained_sec: Number((fireElapsedMs / 1000).toFixed(1)),
      fire_regions: Math.max(1, Math.round(coreRatio * 100)),
      frameBase64: captureSnapshotBase64(mediaEl),
    };
  } else if (cooldownReady && violenceElapsedMs >= sustainedMs) {
    state.lastTriggerMs = now;
    trigger = {
      threat_type: 'VIOLENCE',
      confidence: Number(violenceScore.toFixed(2)),
      sustained_sec: Number((violenceElapsedMs / 1000).toFixed(1)),
      actions: ['KINETIC_ALTERCATION'],
      frameBase64: captureSnapshotBase64(mediaEl),
    };
  }

  return {
    corsBlocked: false,
    fireScore,
    violenceScore,
    fireSec: fireElapsedMs / 1000,
    violenceSec: violenceElapsedMs / 1000,
    isFireFrame,
    isViolenceFrame,
    trigger,
  };
}

export function captureSnapshotBase64(mediaEl) {
  try {
    const snap = document.createElement('canvas');
    const w = mediaEl.videoWidth || mediaEl.naturalWidth || 640;
    const h = mediaEl.videoHeight || mediaEl.naturalHeight || 480;
    const scale = Math.min(1, 640 / Math.max(w, 1));
    snap.width = Math.max(160, Math.round(w * scale));
    snap.height = Math.max(120, Math.round(h * scale));
    const ctx = snap.getContext('2d');
    ctx.drawImage(mediaEl, 0, 0, snap.width, snap.height);
    return snap.toDataURL('image/jpeg', 0.8);
  } catch {
    return null;
  }
}
