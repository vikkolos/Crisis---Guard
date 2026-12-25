const express = require('express');
const router = express.Router();
const http = require('http');
const https = require('https');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const { get, all, run, persistDb } = require('../models/database');
const { authMiddleware } = require('../middleware/auth');
const { processCameraThreatDetection, clearCameraDanger } = require('../services/cameraThreatService');

const LAYOUTS_DIR = path.resolve(__dirname, '..', '..', 'uploads', 'layouts');
const MEDIA_DIR = path.resolve(__dirname, '..', '..', 'uploads', 'camera_media');
const AI_EVIDENCE_DIR = path.resolve(__dirname, '..', '..', 'ai_evidence');

[LAYOUTS_DIR, MEDIA_DIR, AI_EVIDENCE_DIR].forEach((dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

const layoutUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, LAYOUTS_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname) || '.png';
      cb(null, `layout_${Date.now()}_${uuidv4().slice(0, 8)}${ext}`);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
});

const mediaUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, MEDIA_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname) || '.mp4';
      cb(null, `cam_feed_${Date.now()}_${uuidv4().slice(0, 8)}${ext}`);
    },
  }),
  limits: { fileSize: 100 * 1024 * 1024 },
});

// Static serving for uploaded layouts & test camera videos
router.use('/layouts/image', express.static(LAYOUTS_DIR));
router.use('/media/file', express.static(MEDIA_DIR));

// Same-origin HTTP/MJPEG stream proxy (lets phone IP Webcam streams render & run AI pixel analysis without CORS blocking)
router.get('/proxy-stream', (req, res) => {
  let targetUrl = String(req.query.url || '').trim();
  if (targetUrl && !/^https?:\/\//i.test(targetUrl)) {
    targetUrl = `http://${targetUrl}`;
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(400).json({ error: 'Only http/https stream URLs supported' });
    }
  } catch {
    return res.status(400).json({ error: 'Invalid stream URL' });
  }

  req.setTimeout(0);
  res.setTimeout(0);

  let activeUpstream = null;

  function openUpstream(urlObj, allowVideoFallback) {
    const client = urlObj.protocol === 'https:' ? https : http;
    const opts = {
      timeout: 8000,
      rejectUnauthorized: false,
    };
    const uReq = client.get(urlObj.toString(), opts, (upRes) => {
      const ctype = String(upRes.headers['content-type'] || '').toLowerCase();
      // If user pasted IP Webcam root URL (http://ip:8080) returning HTML, try /video automatically
      if (allowVideoFallback && ctype.includes('text/html') && (urlObj.pathname === '/' || urlObj.pathname === '')) {
        upRes.resume();
        const nextUrl = new URL(urlObj.toString());
        nextUrl.pathname = '/video';
        return openUpstream(nextUrl, false);
      }

      res.writeHead(upRes.statusCode || 200, {
        'Content-Type': upRes.headers['content-type'] || 'multipart/x-mixed-replace; boundary=frame',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Access-Control-Allow-Origin': '*',
      });
      upRes.pipe(res);
    });

    activeUpstream = uReq;
    uReq.on('timeout', () => {
      uReq.destroy(new Error('Connection timed out (check same Wi-Fi / phone IP)'));
    });
    uReq.on('error', (err) => {
      console.warn(`[Camera Proxy] ${urlObj.toString()} -> ${err.message}`);
      if (!res.headersSent) res.status(502).json({ error: `Stream unreachable: ${err.message}` });
      else res.end();
    });
  }

  openUpstream(parsed, true);

  req.on('close', () => {
    if (activeUpstream) activeUpstream.destroy();
  });
});

function canManageCameras(role) {
  return ['admin', 'dispatcher'].includes(role);
}

// ── BUILDING LAYOUTS (user-supplied only) ────────────────────────────────────
router.get('/layouts', authMiddleware, (_req, res) => {
  const layouts = all('SELECT * FROM floor_layouts ORDER BY floor_number ASC, created_at DESC');
  res.json({
    layouts: layouts.map((l) => ({
      ...l,
      imageUrl: `/api/cameras/layouts/image/${l.image_filename}`,
    })),
  });
});

router.post('/layouts', authMiddleware, layoutUpload.single('file'), (req, res) => {
  if (!canManageCameras(req.user.role)) {
    return res.status(403).json({ error: 'Only admins and dispatchers can upload layouts' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'Building layout image file is required' });
  }

  const { name, floor_number = 1, description = '', image_width = 0, image_height = 0 } = req.body;
  const layoutName = (name || path.parse(req.file.originalname).name || 'Building Layout').trim();
  const id = uuidv4();

  run(
    `INSERT INTO floor_layouts (id,name,floor_number,description,image_filename,image_width,image_height,created_by)
     VALUES (?,?,?,?,?,?,?,?)`,
    [
      id,
      layoutName,
      Number(floor_number) || 1,
      description,
      req.file.filename,
      Number(image_width) || 0,
      Number(image_height) || 0,
      req.user.id,
    ]
  );

  const created = get('SELECT * FROM floor_layouts WHERE id=?', [id]);
  persistDb();
  const payload = { ...created, imageUrl: `/api/cameras/layouts/image/${created.image_filename}` };
  req.app.get('io')?.emit('camera:layout_added', payload);
  res.status(201).json({ layout: payload });
});

router.delete('/layouts/:id', authMiddleware, (req, res) => {
  if (!canManageCameras(req.user.role)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const layout = get('SELECT * FROM floor_layouts WHERE id=?', [req.params.id]);
  if (!layout) return res.status(404).json({ error: 'Layout not found' });

  run('DELETE FROM camera_danger_zones WHERE layout_id=?', [req.params.id]);
  run('DELETE FROM cameras WHERE layout_id=?', [req.params.id]);
  run('DELETE FROM floor_layouts WHERE id=?', [req.params.id]);
  persistDb();

  try {
    const imgPath = path.join(LAYOUTS_DIR, layout.image_filename);
    if (fs.existsSync(imgPath)) fs.unlinkSync(imgPath);
  } catch (_) {}

  req.app.get('io')?.emit('camera:layout_deleted', { id: req.params.id });
  res.json({ deleted: true, id: req.params.id });
});

// ── TEST VIDEO / FEED MEDIA UPLOAD ───────────────────────────────────────────
router.post('/media', authMiddleware, mediaUpload.single('file'), (req, res) => {
  if (!canManageCameras(req.user.role)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  if (!req.file) return res.status(400).json({ error: 'Video file required' });
  res.status(201).json({
    filename: req.file.filename,
    url: `/api/cameras/media/file/${req.file.filename}`,
  });
});

// ── ACTIVE DANGER ZONES ──────────────────────────────────────────────────────
router.get('/danger-zones', authMiddleware, (req, res) => {
  const { layout_id } = req.query;
  const zones = layout_id
    ? all("SELECT * FROM camera_danger_zones WHERE status='active' AND layout_id=? ORDER BY created_at DESC", [layout_id])
    : all("SELECT * FROM camera_danger_zones WHERE status='active' ORDER BY created_at DESC");
  res.json({ dangerZones: zones });
});

// ── CAMERA MAPPING CRUD ──────────────────────────────────────────────────────
router.get('/', authMiddleware, (req, res) => {
  const { layout_id } = req.query;
  const cameras = layout_id
    ? all('SELECT * FROM cameras WHERE layout_id=? ORDER BY created_at ASC', [layout_id])
    : all('SELECT * FROM cameras ORDER BY created_at ASC');
  const dangerZones = layout_id
    ? all("SELECT * FROM camera_danger_zones WHERE status='active' AND layout_id=? ORDER BY created_at DESC", [layout_id])
    : all("SELECT * FROM camera_danger_zones WHERE status='active' ORDER BY created_at DESC");
  res.json({ cameras, dangerZones });
});

router.post('/', authMiddleware, (req, res) => {
  if (!canManageCameras(req.user.role)) {
    return res.status(403).json({ error: 'Only admins and dispatchers can map cameras' });
  }
  const {
    layout_id,
    name,
    target_area,
    floor = 1,
    zone = 'General',
    x,
    y,
    direction_deg = 0,
    fov_deg = 70,
    range_pct = 0.22,
    source_type = 'webcam',
    source_url = '',
    device_id = '',
    auto_broadcast = true,
  } = req.body;

  if (!layout_id || !name || !target_area || x === undefined || y === undefined) {
    return res.status(400).json({ error: 'layout_id, name, target_area, x, and y are required' });
  }

  const layout = get('SELECT id, floor_number FROM floor_layouts WHERE id=?', [layout_id]);
  if (!layout) return res.status(404).json({ error: 'Selected building layout not found' });

  const id = uuidv4();
  const clampedX = Math.max(0.01, Math.min(0.99, Number(x)));
  const clampedY = Math.max(0.01, Math.min(0.99, Number(y)));
  const dir = ((Number(direction_deg) % 360) + 360) % 360;
  const fov = Math.max(15, Math.min(160, Number(fov_deg) || 70));
  const rng = Math.max(0.06, Math.min(0.65, Number(range_pct) || 0.22));

  run(
    `INSERT INTO cameras
     (id,layout_id,name,target_area,floor,zone,x,y,direction_deg,fov_deg,range_pct,
      source_type,source_url,device_id,auto_broadcast,status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id, layout_id, name.trim(), target_area.trim(),
      Number(floor) || layout.floor_number || 1,
      (zone || 'General').trim(),
      clampedX, clampedY, dir, fov, rng,
      source_type, source_url || '', device_id || '',
      auto_broadcast ? 1 : 0,
      'online',
    ]
  );

  const created = get('SELECT * FROM cameras WHERE id=?', [id]);
  persistDb();
  req.app.get('io')?.emit('camera:added', created);
  res.status(201).json({ camera: created });
});

router.patch('/:id', authMiddleware, (req, res) => {
  if (!canManageCameras(req.user.role)) {
    return res.status(403).json({ error: 'Only admins and dispatchers can edit cameras' });
  }
  const existing = get('SELECT * FROM cameras WHERE id=?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Camera not found' });

  const body = req.body;
  const nextX = body.x !== undefined ? Math.max(0.01, Math.min(0.99, Number(body.x))) : existing.x;
  const nextY = body.y !== undefined ? Math.max(0.01, Math.min(0.99, Number(body.y))) : existing.y;
  const nextDir = body.direction_deg !== undefined
    ? (((Number(body.direction_deg) % 360) + 360) % 360)
    : existing.direction_deg;
  const nextFov = body.fov_deg !== undefined ? Math.max(15, Math.min(160, Number(body.fov_deg))) : existing.fov_deg;
  const nextRange = body.range_pct !== undefined ? Math.max(0.06, Math.min(0.65, Number(body.range_pct))) : existing.range_pct;

  run(
    `UPDATE cameras SET
      name=?, target_area=?, floor=?, zone=?, x=?, y=?,
      direction_deg=?, fov_deg=?, range_pct=?,
      source_type=?, source_url=?, device_id=?, auto_broadcast=?
     WHERE id=?`,
    [
      body.name !== undefined ? body.name.trim() : existing.name,
      body.target_area !== undefined ? body.target_area.trim() : existing.target_area,
      body.floor !== undefined ? Number(body.floor) : existing.floor,
      body.zone !== undefined ? body.zone.trim() : existing.zone,
      nextX,
      nextY,
      nextDir,
      nextFov,
      nextRange,
      body.source_type !== undefined ? body.source_type : existing.source_type,
      body.source_url !== undefined ? body.source_url : existing.source_url,
      body.device_id !== undefined ? body.device_id : existing.device_id,
      body.auto_broadcast !== undefined ? (body.auto_broadcast ? 1 : 0) : existing.auto_broadcast,
      req.params.id,
    ]
  );

  // Also sync geometry if a danger zone is currently active for this camera
  run(
    `UPDATE camera_danger_zones SET
      area_name=?, x=?, y=?, direction_deg=?, fov_deg=?, range_pct=?
     WHERE camera_id=? AND status='active'`,
    [
      body.target_area !== undefined ? body.target_area.trim() : existing.target_area,
      nextX, nextY, nextDir, nextFov, nextRange,
      req.params.id,
    ]
  );

  const updated = get('SELECT * FROM cameras WHERE id=?', [req.params.id]);
  persistDb();
  req.app.get('io')?.emit('camera:updated', updated);
  res.json({ camera: updated });
});

router.delete('/:id', authMiddleware, (req, res) => {
  if (!canManageCameras(req.user.role)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const existing = get('SELECT * FROM cameras WHERE id=?', [req.params.id]);
  if (!existing) return res.status(404).json({ error: 'Camera not found' });

  run('DELETE FROM camera_danger_zones WHERE camera_id=?', [req.params.id]);
  run('DELETE FROM cameras WHERE id=?', [req.params.id]);
  persistDb();
  req.app.get('io')?.emit('camera:deleted', { id: req.params.id, layout_id: existing.layout_id });
  res.json({ deleted: true, id: req.params.id });
});

// ── LIVE AI STREAM RELAY FROM PYTHON DETECTOR (no auth — internal camera worker) ──
router.post('/:id/frame', (req, res) => {
  const { frameBase64, isFire = false, isViolence = false, fireConf = 0, violenceConf = 0, fps = 0 } = req.body || {};
  if (!frameBase64) return res.status(400).json({ error: 'frameBase64 required' });

  const camera = get('SELECT id, layout_id, target_area FROM cameras WHERE id=?', [req.params.id]);
  if (!camera) return res.status(404).json({ error: 'Camera not found' });

  req.app.get('io')?.emit('camera:frame', {
    cameraId: req.params.id,
    frameBase64,
    isFire: Boolean(isFire),
    isViolence: Boolean(isViolence),
    fireConf: Number(fireConf || 0),
    violenceConf: Number(violenceConf || 0),
    fps: Number(fps || 0),
    timestamp: Date.now(),
  });
  res.json({ ok: true });
});

// ── CAMERA THREAT DETECTION TRIGGER (Dashboard Monitor / Simulation / AI) ───
router.post('/:id/detect', authMiddleware, async (req, res) => {
  const camera = get('SELECT * FROM cameras WHERE id=?', [req.params.id]);
  if (!camera) return res.status(404).json({ error: 'Camera not found' });

  const {
    threat_type = 'FIRE',
    confidence = 0.88,
    actions = [],
    sustained_sec = 7,
    people_count = 0,
    fire_regions = 1,
    frameBase64 = null,
  } = req.body || {};

  let evidenceFilename = null;
  let evidenceFileSize = 0;

  if (frameBase64 && typeof frameBase64 === 'string') {
    try {
      const cleaned = frameBase64.replace(/^data:image\/\w+;base64,/, '');
      const buf = Buffer.from(cleaned, 'base64');
      evidenceFilename = `cam_${camera.id.slice(0, 8)}_${Date.now()}.jpg`;
      fs.writeFileSync(path.join(AI_EVIDENCE_DIR, evidenceFilename), buf);
      evidenceFileSize = buf.length;
    } catch (_) {}
  }

  const result = await processCameraThreatDetection({
    io: req.app.get('io'),
    cameraId: camera.id,
    threatType: threat_type,
    confidence,
    actions,
    sustainedSec: sustained_sec,
    peopleCount: people_count,
    fireRegions: fire_regions,
    evidenceType: evidenceFilename ? 'image' : 'stream',
    evidenceFilename,
    evidenceFileSize,
    triggeredBy: req.user?.id || 'camera-monitor',
  });

  res.status(result.throttled ? 200 : 201).json(result);
});

// ── REAL YOLO MULTI-CAMERA INFERENCE PROXY (02ai/yolo_camera_service.py) ──
const YOLO_SERVICE_URL = process.env.YOLO_SERVICE_URL || 'http://127.0.0.1:5001';

router.get('/yolo/status', authMiddleware, async (_req, res) => {
  try {
    const r = await fetch(`${YOLO_SERVICE_URL}/health`, { signal: AbortSignal.timeout(2000) });
    if (!r.ok) return res.json({ online: false });
    const data = await r.json();
    return res.json({ online: true, ...data });
  } catch {
    return res.json({ online: false });
  }
});

router.post('/:id/yolo-infer', authMiddleware, async (req, res) => {
  const camera = get('SELECT * FROM cameras WHERE id=?', [req.params.id]);
  if (!camera) return res.status(404).json({ error: 'Camera not found' });

  const { frameBase64 } = req.body || {};
  if (!frameBase64) return res.status(400).json({ error: 'frameBase64 required' });

  try {
    const yoloRes = await fetch(`${YOLO_SERVICE_URL}/infer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        camera_id: camera.id,
        target_area: camera.target_area,
        frameBase64,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!yoloRes.ok) {
      return res.status(502).json({ yoloOnline: false, error: `YOLO service HTTP ${yoloRes.status}` });
    }
    const result = await yoloRes.json();

    let detectionResult = null;
    if (result.triggered_threat) {
      const trig = result.triggered_threat;
      let evidenceFilename = null;
      let evidenceFileSize = 0;
      try {
        const cleaned = String(frameBase64).replace(/^data:image\/\w+;base64,/, '');
        const buf = Buffer.from(cleaned, 'base64');
        evidenceFilename = `yolo_${camera.id.slice(0, 8)}_${Date.now()}.jpg`;
        fs.writeFileSync(path.join(AI_EVIDENCE_DIR, evidenceFilename), buf);
        evidenceFileSize = buf.length;
      } catch (_) {}

      detectionResult = await processCameraThreatDetection({
        io: req.app.get('io'),
        cameraId: camera.id,
        threatType: trig.threat_type,
        confidence: trig.confidence,
        actions: trig.actions || [],
        sustainedSec: trig.sustained_sec,
        peopleCount: trig.people_count || 0,
        fireRegions: trig.fire_regions || 0,
        evidenceType: 'image',
        evidenceFilename,
        evidenceFileSize,
        triggeredBy: `yolo:${camera.id}`,
      });
    }

    return res.json({ yoloOnline: true, ...result, detectionResult });
  } catch {
    return res.json({ yoloOnline: false, fallbackRequired: true });
  }
});

// ── CLEAR ACTIVE DANGER ZONE FOR CAMERA ──────────────────────────────────────
router.post('/:id/clear-danger', authMiddleware, (req, res) => {
  if (!['admin', 'dispatcher', 'staff'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const updated = clearCameraDanger({
    io: req.app.get('io'),
    cameraId: req.params.id,
    clearedBy: req.user.name,
  });
  if (!updated) return res.status(404).json({ error: 'Camera not found' });
  res.json({ camera: updated });
});

module.exports = router;
