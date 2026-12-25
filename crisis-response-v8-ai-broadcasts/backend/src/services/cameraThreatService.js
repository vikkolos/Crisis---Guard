const { v4: uuidv4 } = require('uuid');
const { get, all, run, persistDb } = require('../models/database');
const sms = require('./sms');

// In-memory cooldown tracker so concurrent detections don't spam duplicate broadcasts/SMS
const COOLDOWN_MS = 25000;
const recentTriggers = new Map();

/**
 * Shared service invoked by both /api/alerts/ai-detect (Python) and
 * /api/cameras/:id/detect (Dashboard concurrent feed monitor).
 *
 * When linked to a mapped camera:
 *   1. Creates the active critical alert scoped to camera.target_area.
 *   2. Marks the camera's pointed FOV region as an active danger zone in DB + Socket.IO.
 *   3. Automatically issues a mass broadcast request (in-app Socket.IO + SMS) stating
 *      what hazard (fire/violence) is occurring in that exact pointed area.
 */
async function processCameraThreatDetection({
  io,
  cameraId = null,
  threatType = 'FIRE',
  confidence = 0.85,
  actions = [],
  sustainedSec = 0,
  peopleCount = 0,
  fireRegions = 0,
  evidenceType = 'image',
  evidenceFilename = null,
  evidenceFileSize = 0,
  sourceTimestamp = null,
  fallbackRoom = '306',
  triggeredBy = 'ai-detection-system',
}) {
  const upperType = String(threatType || 'UNKNOWN').toUpperCase();
  const isViolence = upperType.includes('VIOLENCE');
  const isFire = upperType.includes('FIRE');
  const alertType = isFire ? 'fire' : (isViolence ? 'violence' : 'emergency');
  const conf = typeof confidence === 'string' ? parseFloat(confidence) : Number(confidence || 0);
  const sustained = typeof sustainedSec === 'string' ? parseFloat(sustainedSec) : Number(sustainedSec || 0);

  let parsedActions = [];
  if (Array.isArray(actions)) parsedActions = actions;
  else if (typeof actions === 'string') {
    try { parsedActions = JSON.parse(actions); } catch { parsedActions = []; }
  }

  const camera = cameraId ? get('SELECT * FROM cameras WHERE id=?', [cameraId]) : null;
  const targetArea = camera ? camera.target_area : `Room ${fallbackRoom}`;
  const floorNum = camera ? Number(camera.floor || 1) : 3;
  const zoneName = camera ? (camera.zone || 'General') : 'Wing-B';
  const cameraLabel = camera ? `${camera.name} (${targetArea})` : targetArea;

  // Cooldown check per camera + threat so multi-FPS streams don't duplicate alerts/SMS
  if (camera) {
    const ck = `${camera.id}:${alertType}`;
    const lastTs = recentTriggers.get(ck) || 0;
    const nowTs = Date.now();
    if (nowTs - lastTs < COOLDOWN_MS && camera.active_threat === alertType) {
      const existingZone = get(
        "SELECT * FROM camera_danger_zones WHERE camera_id=? AND status='active' ORDER BY created_at DESC LIMIT 1",
        [camera.id]
      );
      return {
        throttled: true,
        alert_id: camera.last_alert_id,
        broadcast_id: camera.last_broadcast_id,
        danger_zone: existingZone || null,
        camera,
        target_area: targetArea,
      };
    }
    recentTriggers.set(ck, nowTs);
  }

  const alertTitle = isFire
    ? `🔥 AI: Fire Detected in ${targetArea}`
    : (isViolence ? `🚨 AI: Violence Detected in ${targetArea}` : `⚠️ AI: Threat Detected in ${targetArea}`);

  const alertDescription = [
    camera
      ? `Camera "${camera.name}" detected sustained ${alertType.toUpperCase()} at ${targetArea} (angle ${Math.round(camera.direction_deg)}°).`
      : `AI detection system triggered after ${sustained.toFixed(1)}s sustained detection.`,
    `Confidence: ${(conf * 100).toFixed(0)}%`,
    isViolence && parsedActions.length ? `Actions: ${parsedActions.join(', ')}` : null,
    isViolence && peopleCount ? `People involved: ${peopleCount}` : null,
    isFire && fireRegions ? `Fire regions detected: ${fireRegions}` : null,
    `Evidence type: ${evidenceType}`,
  ].filter(Boolean).join('\n');

  const alertId = uuidv4();
  const metadataObj = {
    ai_detection: true,
    threat_type: upperType,
    confidence: conf,
    actions: parsedActions,
    sustained_duration_sec: sustained,
    people_count: Number(peopleCount || 0),
    fire_regions: Number(fireRegions || 0),
    evidence_type: evidenceType,
    evidence_filename: evidenceFilename,
    evidence_file_size_kb: Math.round((evidenceFileSize || 0) / 1024),
    source_timestamp: sourceTimestamp || new Date().toISOString(),
    camera_id: camera ? camera.id : null,
    camera_name: camera ? camera.name : null,
    layout_id: camera ? camera.layout_id : null,
    target_area: targetArea,
    direction_deg: camera ? camera.direction_deg : null,
    fov_deg: camera ? camera.fov_deg : null,
    range_pct: camera ? camera.range_pct : null,
    x: camera ? camera.x : null,
    y: camera ? camera.y : null,
  };

  run(
    `INSERT INTO alerts
     (id,type,severity,status,title,description,location,floor,zone,lat,lng,
      triggered_by,triggered_by_role,sensor_id,metadata)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      alertId, alertType, 'critical', 'active', alertTitle, alertDescription,
      targetArea, floorNum, zoneName, 40.7131, -74.0057,
      triggeredBy, 'system', camera ? camera.id : null,
      JSON.stringify(metadataObj),
    ]
  );

  run(
    'INSERT INTO alert_updates (id,alert_id,user_id,user_name,action,message) VALUES (?,?,?,?,?,?)',
    [
      uuidv4(), alertId, triggeredBy,
      camera ? `Camera AI (${camera.name})` : 'AI Detection System',
      'created',
      `🤖 Auto-generated by ${cameraLabel} — ${upperType} in ${targetArea}`,
    ]
  );

  const createdAlert = get('SELECT * FROM alerts WHERE id=?', [alertId]);
  if (io && createdAlert) {
    io.emit('alert:new', { ...createdAlert, metadata: metadataObj });
  }

  let dangerZone = null;
  let broadcastRecord = null;

  // Step 2: Mark the exact area pointed to by the camera as an active Danger Zone
  if (camera) {
    // Supersede any prior active danger zone for this same camera so each camera maintains one clean live polygon
    run(
      "UPDATE camera_danger_zones SET status='cleared', cleared_at=datetime('now') WHERE camera_id=? AND status='active'",
      [camera.id]
    );

    const dzId = uuidv4();
    run(
      `INSERT INTO camera_danger_zones
       (id,camera_id,layout_id,area_name,threat_type,confidence,x,y,direction_deg,fov_deg,range_pct,alert_id,status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        dzId, camera.id, camera.layout_id, targetArea, alertType, conf,
        camera.x, camera.y, camera.direction_deg, camera.fov_deg, camera.range_pct,
        alertId, 'active',
      ]
    );

    run(
      "UPDATE cameras SET active_threat=?, last_alert_id=?, last_detection_at=datetime('now') WHERE id=?",
      [alertType, alertId, camera.id]
    );

    dangerZone = get('SELECT * FROM camera_danger_zones WHERE id=?', [dzId]);

    // Step 3: Automatically fire Broadcast Request if auto_broadcast is enabled on camera
    if (camera.auto_broadcast !== 0) {
      const broadcastId = uuidv4();
      const targetRoles = ['guest', 'staff', 'dispatcher', 'admin'];
      const threatHuman = isFire ? 'Fire' : (isViolence ? 'Violence / Altercation' : 'Emergency Threat');
      const bTitle = isFire
        ? `🔥 AUTO-BROADCAST: Fire Detected in ${targetArea}`
        : `🚨 AUTO-BROADCAST: Violence Detected in ${targetArea}`;
      const bMessage =
        `Automated surveillance alert from ${camera.name}: ${threatHuman} has been detected in ${targetArea} ` +
        `(Floor ${floorNum}, ${zoneName}). The area covered by this camera is now marked as a DANGER ZONE. ` +
        `Stay away from ${targetArea} and follow evacuation routes immediately.`;

      run(
        'INSERT INTO broadcasts (id,title,message,severity,target_roles,created_by) VALUES (?,?,?,?,?,?)',
        [broadcastId, bTitle, bMessage, 'critical', JSON.stringify(targetRoles), 'ai-camera-system']
      );

      run('UPDATE camera_danger_zones SET broadcast_id=? WHERE id=?', [broadcastId, dzId]);
      run('UPDATE cameras SET last_broadcast_id=? WHERE id=?', [broadcastId, camera.id]);
      dangerZone = get('SELECT * FROM camera_danger_zones WHERE id=?', [dzId]);

      broadcastRecord = {
        id: broadcastId,
        title: bTitle,
        message: bMessage,
        severity: 'critical',
        from: `Camera AI · ${camera.name}`,
        timestamp: new Date().toISOString(),
        emergencyType: isFire ? 'fire' : 'security',
        rawThreatType: alertType,
        emergencyLocation: targetArea,
        cameraId: camera.id,
        cameraName: camera.name,
        layoutId: camera.layout_id,
        autoBroadcast: true,
      };

      if (io) {
        io.emit('broadcast:alert', broadcastRecord);
      }

      sms.broadcastAlertSMS({
        title: bTitle,
        description: bMessage,
        severity: 'critical',
        roles: targetRoles,
      }).then((result) => {
        run('UPDATE broadcasts SET sms_sent=1, sms_count=? WHERE id=?', [result.sent, broadcastId]);
        console.log(`📡 Auto-Broadcast ${broadcastId} (${targetArea}): ${result.sent}/${result.total} SMS sent`);
      }).catch((err) => console.error('Auto-Broadcast SMS error:', err));
    } else {
      sms.sendSOSAlert({
        guestName: `Camera AI (${camera.name})`,
        room: targetArea,
        type: alertType,
        lat: null,
        lng: null,
        address: `${targetArea}, Floor ${floorNum}, ${zoneName}`,
      }).catch((err) => console.error('Camera AI SMS error:', err));
    }

    const updatedCamera = get('SELECT * FROM cameras WHERE id=?', [camera.id]);
    persistDb();
    if (io) {
      io.emit('camera:danger_marked', { camera: updatedCamera, dangerZone, alert: createdAlert, broadcast: broadcastRecord });
      io.emit('camera:updated', updatedCamera);
    }
  } else {
    // Preserve exact legacy SMS behavior for standalone combined_detection.py calls without camera_id
    sms.sendSOSAlert({
      guestName: 'AI Detection System',
      room: targetArea,
      type: alertType,
      lat: null,
      lng: null,
      address: `${targetArea}, Floor ${floorNum}, ${zoneName}`,
    }).catch((err) => console.error('AI detect SMS error:', err));
  }

  return {
    throttled: false,
    alert_id: alertId,
    alert: { ...createdAlert, metadata: metadataObj },
    camera: camera ? get('SELECT * FROM cameras WHERE id=?', [camera.id]) : null,
    danger_zone: dangerZone,
    broadcast: broadcastRecord,
    target_area: targetArea,
  };
}

function clearCameraDanger({ io, cameraId, clearedBy = 'system' }) {
  const camera = get('SELECT * FROM cameras WHERE id=?', [cameraId]);
  if (!camera) return null;

  run(
    "UPDATE camera_danger_zones SET status='cleared', cleared_at=datetime('now') WHERE camera_id=? AND status='active'",
    [cameraId]
  );
  run(
    'UPDATE cameras SET active_threat=NULL WHERE id=?',
    [cameraId]
  );

  recentTriggers.delete(`${cameraId}:fire`);
  recentTriggers.delete(`${cameraId}:violence`);

  const updatedCamera = get('SELECT * FROM cameras WHERE id=?', [cameraId]);
  persistDb();
  if (io) {
    io.emit('camera:danger_cleared', { cameraId, layoutId: camera.layout_id, clearedBy, camera: updatedCamera });
    io.emit('camera:updated', updatedCamera);
  }
  return updatedCamera;
}

function clearDangerByAlertId({ io, alertId, clearedBy = 'system' }) {
  if (!alertId) return;
  const activeZones = all("SELECT DISTINCT camera_id FROM camera_danger_zones WHERE alert_id=? AND status='active'", [alertId]);
  activeZones.forEach((z) => clearCameraDanger({ io, cameraId: z.camera_id, clearedBy }));
}

module.exports = {
  processCameraThreatDetection,
  clearCameraDanger,
  clearDangerByAlertId,
};
