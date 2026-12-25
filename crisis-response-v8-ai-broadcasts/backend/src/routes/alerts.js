const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs');
const { get, all, run } = require('../models/database');
const { authMiddleware } = require('../middleware/auth');
const sms = require('../services/sms');
const { processCameraThreatDetection, clearDangerByAlertId } = require('../services/cameraThreatService');

// ── Multer for AI evidence file uploads ──────────────────────────────────────
const multer = require('multer');
const AI_EVIDENCE_DIR = path.resolve(__dirname, '..', '..', 'ai_evidence');
if (!fs.existsSync(AI_EVIDENCE_DIR)) fs.mkdirSync(AI_EVIDENCE_DIR, { recursive: true });

const evidenceStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, AI_EVIDENCE_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || '.bin';
    cb(null, `${Date.now()}_${uuidv4().slice(0, 8)}${ext}`);
  },
});
const evidenceUpload = multer({ storage: evidenceStorage, limits: { fileSize: 50 * 1024 * 1024 } });

// ── Serve AI evidence files statically ───────────────────────────────────────
router.use('/ai-evidence', express.static(AI_EVIDENCE_DIR));

// ── IMPORTANT: specific routes must come BEFORE /:id routes ──────────────────

// ── AI Detection Endpoint (no auth — called by Python detection system) ──────
router.post('/ai-detect', evidenceUpload.single('evidence_file'), async (req, res) => {
  const {
    threat_type = 'UNKNOWN',
    confidence = 0,
    actions = '[]',
    room = '306',
    camera_id = null,
    sustained_duration_sec = 0,
    people_count = 0,
    fire_regions = 0,
    evidence_type = 'unknown',
    timestamp,
  } = req.body;

  const evidenceFilename = req.file ? req.file.filename : null;
  const evidenceFileSize = req.file ? req.file.size : 0;

  const result = await processCameraThreatDetection({
    io: req.app.get('io'),
    cameraId: camera_id || null,
    threatType: threat_type,
    confidence,
    actions,
    sustainedSec: sustained_duration_sec,
    peopleCount: people_count,
    fireRegions: fire_regions,
    evidenceType: evidence_type,
    evidenceFilename,
    evidenceFileSize,
    sourceTimestamp: timestamp,
    fallbackRoom: room,
    triggeredBy: camera_id ? `camera:${camera_id}` : 'ai-detection-system',
  });

  const icon = String(threat_type).toUpperCase().includes('FIRE') ? '🔥' : '🔴';
  const fileNote = evidenceFilename ? ` | File: ${evidenceFilename}` : '';
  console.log(`\n  ${icon} AI ALERT: ${threat_type} | Area: ${result.target_area} | Alert ID: ${result.alert_id}${fileNote}`);

  res.status(result.throttled ? 200 : 201).json({
    status: result.throttled ? 'throttled' : 'received',
    alert_id: result.alert_id,
    broadcast_id: result.broadcast?.id || null,
    danger_zone_id: result.danger_zone?.id || null,
    target_area: result.target_area,
    message: `AI alert processed — ${threat_type} in ${result.target_area}`,
    evidence_filename: evidenceFilename,
  });
});

// Stats
router.get('/meta/stats', authMiddleware, (req, res) => {
  const total    = get('SELECT COUNT(*) as count FROM alerts').count;
  const active   = get("SELECT COUNT(*) as count FROM alerts WHERE status='active'").count;
  const critical = get("SELECT COUNT(*) as count FROM alerts WHERE severity='critical' AND status!='resolved'").count;
  const resolved = get("SELECT COUNT(*) as count FROM alerts WHERE status='resolved'").count;
  const byType     = all('SELECT type, COUNT(*) as count FROM alerts GROUP BY type');
  const bySeverity = all('SELECT severity, COUNT(*) as count FROM alerts GROUP BY severity');
  const recent     = all('SELECT * FROM alerts ORDER BY created_at DESC LIMIT 5');
  res.json({ total, active, critical, resolved, byType, bySeverity, recent });
});

// ── BROADCAST routes — MUST be before /:id ───────────────────────────────────

// POST /alerts/broadcast — send mass alert + SMS
router.post('/broadcast', authMiddleware, async (req, res) => {
  if (!['admin', 'dispatcher'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Only admins and dispatchers can broadcast' });
  }
  const { title, message, severity = 'medium', target_roles, emergency_type, emergency_location } = req.body;
  if (!title) return res.status(400).json({ error: 'title is required' });

  const roles = Array.isArray(target_roles) ? target_roles : ['guest', 'staff', 'dispatcher', 'admin'];
  const broadcastId = uuidv4();

  run('INSERT INTO broadcasts (id,title,message,severity,target_roles,created_by) VALUES (?,?,?,?,?,?)',
    [broadcastId, title, message || '', severity, JSON.stringify(roles), req.user.id]);

  // Emit in-app alert immediately to all connected sockets
  req.app.get('io')?.emit('broadcast:alert', {
    id: broadcastId, title, message, severity,
    from: req.user.name, timestamp: new Date().toISOString(),
    // NEW: emergency context so guests can request personalized AI instructions
    emergencyType: emergency_type || null,
    emergencyLocation: emergency_location || null,
  });

  // Fire SMS in background — don't block response
  sms.broadcastAlertSMS({ title, description: message, severity, roles })
    .then(result => {
      run('UPDATE broadcasts SET sms_sent=1, sms_count=? WHERE id=?', [result.sent, broadcastId]);
      console.log(`📡 Broadcast ${broadcastId}: ${result.sent}/${result.total} SMS sent`);
    })
    .catch(err => console.error('Broadcast SMS error:', err));

  res.status(201).json({ broadcast: { id: broadcastId, title, severity, roles } });
});

// GET /alerts/broadcasts/history
router.get('/broadcasts/history', authMiddleware, (req, res) => {
  if (!['admin', 'dispatcher'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const broadcasts = all(
    'SELECT b.*, u.name as created_by_name FROM broadcasts b LEFT JOIN users u ON b.created_by=u.id ORDER BY b.created_at DESC LIMIT 20'
  );
  res.json({ broadcasts });
});

// ── List all alerts ───────────────────────────────────────────────────────────
router.get('/', authMiddleware, (req, res) => {
  const { status, severity, limit = 50 } = req.query;
  let sql = `SELECT a.*, u.name as triggered_by_name
             FROM alerts a LEFT JOIN users u ON a.triggered_by = u.id`;
  const params = [];
  const conds = [];
  if (status)   { conds.push('a.status = ?');   params.push(status); }
  if (severity) { conds.push('a.severity = ?'); params.push(severity); }
  if (req.user.role === 'guest') {
    conds.push("(a.triggered_by = ? OR a.severity IN ('high','critical'))");
    params.push(req.user.id);
  }
  if (conds.length) sql += ' WHERE ' + conds.join(' AND ');
  sql += ' ORDER BY a.created_at DESC LIMIT ?';
  params.push(Number(limit));
  const alerts = all(sql, params).map(a => ({ ...a, metadata: JSON.parse(a.metadata || '{}') }));
  res.json({ alerts });
});

// ── Create alert — with GPS + SMS ────────────────────────────────────────────
router.post('/', authMiddleware, async (req, res) => {
  const { type, severity, title, description, location, floor, zone, lat, lng,
          device_lat, device_lng, device_accuracy, resolved_address,
          sensor_id, metadata } = req.body;

  if (!type || !severity || !title || !location) {
    return res.status(400).json({ error: 'type, severity, title, location required' });
  }

  const id = uuidv4();
  const finalLat = device_lat || lat || 40.7128;
  const finalLng = device_lng || lng || -74.006;

  run(`INSERT INTO alerts
       (id,type,severity,status,title,description,location,floor,zone,lat,lng,
        device_lat,device_lng,device_accuracy,resolved_address,
        triggered_by,triggered_by_role,sensor_id,metadata)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, type, severity, 'active', title, description || '', location,
     floor || 1, zone || 'Unknown', finalLat, finalLng,
     device_lat || null, device_lng || null, device_accuracy || null,
     resolved_address || null,
     req.user.id, req.user.role, sensor_id || null, JSON.stringify(metadata || {})]);

  run('INSERT INTO alert_updates (id,alert_id,user_id,user_name,action,message) VALUES (?,?,?,?,?,?)',
    [uuidv4(), id, req.user.id, req.user.name, 'created',
     `Alert created by ${req.user.name} (${req.user.role})`]);

  if (device_lat && device_lng) {
    run('INSERT INTO alert_updates (id,alert_id,user_id,user_name,action,message) VALUES (?,?,?,?,?,?)',
      [uuidv4(), id, req.user.id, req.user.name, 'gps_attached',
       `📍 GPS captured: ${Number(device_lat).toFixed(5)}, ${Number(device_lng).toFixed(5)} ±${Math.round(device_accuracy || 0)}m`]);
  }

  const created = get('SELECT * FROM alerts WHERE id=?', [id]);
  req.app.get('io')?.emit('alert:new', { ...created, metadata: metadata || {} });

  // SMS for SOS / panic
  const isSOS = metadata?.sos || type === 'panic';
  if (isSOS) {
    const triggerUser = get('SELECT name, phone, room FROM users WHERE id=?', [req.user.id]);
    // Alert admins/dispatchers
    sms.sendSOSAlert({
      guestName: triggerUser?.name || req.user.name,
      room: triggerUser?.room || metadata?.room,
      type,
      lat: device_lat,
      lng: device_lng,
      address: resolved_address,
    }).catch(err => console.error('SOS alert SMS error:', err));

    // Confirm to the guest
    if (triggerUser?.phone) {
      sms.sendSOSConfirmation({
        guestPhone: triggerUser.phone,
        guestName: triggerUser.name,
        type,
      }).catch(err => console.error('SOS confirmation SMS error:', err));
    }
  }

  res.status(201).json({ alert: { ...created, metadata: metadata || {} } });
});

// ── Single alert ──────────────────────────────────────────────────────────────
router.get('/:id', authMiddleware, (req, res) => {
  const alert = get(
    'SELECT a.*, u.name as triggered_by_name FROM alerts a LEFT JOIN users u ON a.triggered_by=u.id WHERE a.id=?',
    [req.params.id]
  );
  if (!alert) return res.status(404).json({ error: 'Alert not found' });
  const updates = all('SELECT * FROM alert_updates WHERE alert_id=? ORDER BY created_at ASC', [req.params.id]);
  const responders = all(
    'SELECT r.*, u.name, u.role, u.phone FROM responders r JOIN users u ON r.user_id=u.id WHERE r.alert_id=?',
    [req.params.id]
  );
  res.json({ alert: { ...alert, metadata: JSON.parse(alert.metadata || '{}') }, updates, responders });
});

// ── Update alert status ───────────────────────────────────────────────────────
router.patch('/:id/status', authMiddleware, (req, res) => {
  const { status, message } = req.body;
  const valid = ['active', 'acknowledged', 'responding', 'resolved', 'false_alarm'];
  if (!valid.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  const alert = get('SELECT * FROM alerts WHERE id=?', [req.params.id]);
  if (!alert) return res.status(404).json({ error: 'Alert not found' });
  const now = new Date().toISOString();
  const ack = status === 'acknowledged' ? now : null;
  const res_ = (status === 'resolved' || status === 'false_alarm') ? now : null;
  run('UPDATE alerts SET status=?, acknowledged_at=COALESCE(?,acknowledged_at), resolved_at=COALESCE(?,resolved_at) WHERE id=?',
    [status, ack, res_, req.params.id]);
  run('INSERT INTO alert_updates (id,alert_id,user_id,user_name,action,message) VALUES (?,?,?,?,?,?)',
    [uuidv4(), req.params.id, req.user.id, req.user.name,
     `status:${status}`, message || `Status → ${status} by ${req.user.name}`]);
  const updated = get('SELECT * FROM alerts WHERE id=?', [req.params.id]);
  req.app.get('io')?.emit('alert:updated', { ...updated, metadata: JSON.parse(updated.metadata || '{}') });
  if (status === 'resolved' || status === 'false_alarm') {
    clearDangerByAlertId({ io: req.app.get('io'), alertId: req.params.id, clearedBy: req.user.name });
  }
  res.json({ alert: updated });
});

// ── Assign responder + SMS ────────────────────────────────────────────────────
router.post('/:id/responders', authMiddleware, async (req, res) => {
  const { user_id, eta_minutes } = req.body;
  const existing = get('SELECT id FROM responders WHERE alert_id=? AND user_id=?', [req.params.id, user_id]);
  if (existing) return res.status(400).json({ error: 'Already assigned' });
  const rid = uuidv4();
  run('INSERT INTO responders (id,user_id,alert_id,status,eta_minutes) VALUES (?,?,?,?,?)',
    [rid, user_id, req.params.id, 'en_route', eta_minutes || 5]);
  const u = get('SELECT name, role, phone FROM users WHERE id=?', [user_id]);
  const alert = get('SELECT * FROM alerts WHERE id=?', [req.params.id]);
  run('INSERT INTO alert_updates (id,alert_id,user_id,user_name,action,message) VALUES (?,?,?,?,?,?)',
    [uuidv4(), req.params.id, req.user.id, req.user.name, 'responder_assigned',
     `${u?.name} dispatched (ETA: ${eta_minutes || 5} min)`]);
  req.app.get('io')?.emit('alert:responder_assigned', {
    alert_id: req.params.id,
    responder: { id: rid, user_id, name: u?.name, eta_minutes }
  });

  if (u?.phone) {
    sms.sendResponderAssignment({
      responderPhone: u.phone,
      alertTitle: alert?.title || 'Emergency Alert',
      location: alert?.location,
      lat: alert?.device_lat || alert?.lat,
      lng: alert?.device_lng || alert?.lng,
    }).catch(err => console.error('Responder SMS error:', err));
  }

  res.status(201).json({ responder: { id: rid, user_id, alert_id: req.params.id, eta_minutes } });
});

// ── Add update/note ───────────────────────────────────────────────────────────
router.post('/:id/updates', authMiddleware, (req, res) => {
  const { action, message, metadata } = req.body;
  const uid = uuidv4();
  run('INSERT INTO alert_updates (id,alert_id,user_id,user_name,action,message,metadata) VALUES (?,?,?,?,?,?,?)',
    [uid, req.params.id, req.user.id, req.user.name, action || 'note', message, JSON.stringify(metadata || {})]);
  const update = get('SELECT * FROM alert_updates WHERE id=?', [uid]);
  req.app.get('io')?.emit('alert:update_added', { alert_id: req.params.id, update });
  res.status(201).json({ update });
});

module.exports = router;
