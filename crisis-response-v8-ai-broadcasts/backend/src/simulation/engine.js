const { v4: uuidv4 } = require('uuid');
const { get, all, run } = require('../models/database');

const ALERT_TYPES = [
  { type: 'fire',       severity: 'critical', titles: ['Fire Detected', 'Smoke Alert', 'Fire Alarm Triggered'],       sensorTypes: ['smoke'] },
  { type: 'medical',    severity: 'high',     titles: ['Medical Emergency', 'Guest Unresponsive', 'Cardiac Event'],   sensorTypes: ['panic'] },
  { type: 'security',   severity: 'high',     titles: ['Unauthorized Access', 'Suspicious Activity'],                 sensorTypes: ['motion'] },
  { type: 'panic',      severity: 'critical', titles: ['Panic Button Activated', 'Guest in Danger'],                  sensorTypes: ['panic'] },
  { type: 'flood',      severity: 'medium',   titles: ['Water Leak Detected', 'Flooding Alert', 'Pipe Burst'],        sensorTypes: ['flood'] },
  { type: 'gas',        severity: 'critical', titles: ['Gas Leak Detected', 'CO Alert', 'Hazardous Gas Level'],       sensorTypes: ['co'] },
  { type: 'power',      severity: 'medium',   titles: ['Power Outage', 'Electrical Fault'],                           sensorTypes: [] },
  { type: 'evacuation', severity: 'critical', titles: ['Evacuation Required', 'Emergency Evacuation'],                sensorTypes: [] },
  { type: 'intruder',   severity: 'high',     titles: ['Intruder Alert', 'Armed Individual Reported'],                sensorTypes: ['motion'] },
  { type: 'accident',   severity: 'medium',   titles: ['Slip and Fall', 'Guest Injury', 'Pool Incident'],             sensorTypes: [] },
];

const LOCATIONS = [
  { location: 'Room 208',        floor: 2,  zone: 'Wing-A',     lat: 40.7129, lng: -74.0061 },
  { location: 'Room 305',        floor: 3,  zone: 'Wing-B',     lat: 40.7130, lng: -74.0058 },
  { location: 'Main Lobby',      floor: 1,  zone: 'Lobby',      lat: 40.7125, lng: -74.0065 },
  { location: 'Restaurant',      floor: 1,  zone: 'Dining',     lat: 40.7124, lng: -74.0063 },
  { location: 'Pool Area',       floor: 1,  zone: 'Recreation', lat: 40.7123, lng: -74.0062 },
  { location: 'Main Kitchen',    floor: 1,  zone: 'Kitchen',    lat: 40.7124, lng: -74.0067 },
  { location: 'Basement',        floor: 0,  zone: 'Basement',   lat: 40.7122, lng: -74.0063 },
  { location: 'Parking Garage',  floor: -1, zone: 'Parking',    lat: 40.7121, lng: -74.0064 },
  { location: 'Conference Room', floor: 2,  zone: 'Business',   lat: 40.7128, lng: -74.0059 },
  { location: 'Room 412',        floor: 4,  zone: 'Wing-C',     lat: 40.7132, lng: -74.0056 },
];

let io;
let simulationActive = false;
let simulationTimeout = null;
let sensorInterval = null;
const autoResolveTimers = {};

function initSimulation(socketIo) {
  io = socketIo;
  startSensorHeartbeat();
  console.log('🎮 Simulation engine initialized');
}

function startSensorHeartbeat() {
  if (sensorInterval) clearInterval(sensorInterval);
  sensorInterval = setInterval(() => {
    try {
      const sensors = all('SELECT * FROM sensors');
      const updated = sensors.map(s => {
        const reading = generateReading(s.type);
        run("UPDATE sensors SET last_reading=?, last_seen=datetime('now') WHERE id=?",
          [JSON.stringify(reading), s.id]);
        return { ...s, last_reading: reading };
      });
      io?.emit('sensors:update', updated);
    } catch {}
  }, 5000);
}

function generateReading(type) {
  switch (type) {
    case 'smoke':       return { value: +(Math.random() * 20).toFixed(2),  unit: 'ppm',  normal: true };
    case 'temperature': return { value: +(20 + Math.random() * 5).toFixed(1), unit: '°C', normal: true };
    case 'motion':      return { detected: Math.random() > 0.85, timestamp: new Date().toISOString() };
    case 'flood':       return { value: +(Math.random() * 2).toFixed(2),   unit: 'mm',   normal: true };
    case 'co':          return { value: +(Math.random() * 5).toFixed(2),   unit: 'ppm',  normal: true };
    case 'panic':       return { pressed: false, lastCheck: new Date().toISOString() };
    default:            return { status: 'nominal', timestamp: new Date().toISOString() };
  }
}

function triggerSimulatedAlert(alertType, locationData) {
  const typeConfig = ALERT_TYPES.find(t => t.type === alertType) || ALERT_TYPES[0];
  const loc = locationData
    ? (typeof locationData === 'string' ? LOCATIONS.find(l => l.location === locationData) : locationData)
    : LOCATIONS[Math.floor(Math.random() * LOCATIONS.length)];

  const title = typeConfig.titles[Math.floor(Math.random() * typeConfig.titles.length)];

  let sensor = null;
  if (typeConfig.sensorTypes.length) {
    const placeholders = typeConfig.sensorTypes.map(() => '?').join(',');
    const sensorList = all(`SELECT * FROM sensors WHERE type IN (${placeholders})`, typeConfig.sensorTypes);
    if (sensorList.length) sensor = sensorList[Math.floor(Math.random() * sensorList.length)];
  }

  const adminUser = get("SELECT id FROM users WHERE role='admin' LIMIT 1");
  const id = uuidv4();

  run(`INSERT INTO alerts (id,type,severity,status,title,description,location,floor,zone,lat,lng,triggered_by,triggered_by_role,sensor_id,metadata)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
    id, alertType, typeConfig.severity, 'active', title,
    generateDescription(alertType, loc?.location || 'Unknown'),
    loc?.location || 'Unknown',
    loc?.floor ?? 1,
    loc?.zone || 'Unknown',
    (loc?.lat || 40.7128) + (Math.random() * 0.001 - 0.0005),
    (loc?.lng || -74.006)  + (Math.random() * 0.001 - 0.0005),
    adminUser?.id || null, 'system', sensor?.id || null,
    JSON.stringify({ simulated: true, sensor_type: sensor?.type, auto_detected: true }),
  ]);

  run('INSERT INTO alert_updates (id,alert_id,user_name,action,message) VALUES (?,?,?,?,?)',
    [uuidv4(), id, 'System', 'created',
     `Auto-detected by ${sensor?.name || 'monitoring system'}`]);

  if (sensor) {
    run("UPDATE sensors SET status='alert' WHERE id=?", [sensor.id]);
    setTimeout(() => { try { run("UPDATE sensors SET status='online' WHERE id=?", [sensor.id]); } catch {} }, 30000);
  }

  const alertRow = get('SELECT * FROM alerts WHERE id=?', [id]);
  const emittable = { ...alertRow, metadata: { simulated: true, sensor_type: sensor?.type } };

  io?.emit('alert:new', emittable);
  io?.emit('simulation:alert_triggered', {
    message: `🚨 Simulated ${alertType} alert at ${loc?.location || 'Unknown'}`,
    alert: emittable,
  });

  console.log(`🚨 Sim: ${title} @ ${loc?.location}`);

  // Auto-resolve low/medium
  if (['low', 'medium'].includes(typeConfig.severity)) {
    const delay = 60000 + Math.random() * 120000;
    autoResolveTimers[id] = setTimeout(() => autoResolve(id), delay);
  }

  return emittable;
}

function autoResolve(alertId) {
  try {
    const alert = get('SELECT * FROM alerts WHERE id=?', [alertId]);
    if (!alert || alert.status === 'resolved') return;
    run("UPDATE alerts SET status='resolved', resolved_at=datetime('now') WHERE id=?", [alertId]);
    run('INSERT INTO alert_updates (id,alert_id,user_name,action,message) VALUES (?,?,?,?,?)',
      [uuidv4(), alertId, 'System', 'status:resolved', 'Auto-resolved — situation clear']);
    const updated = get('SELECT * FROM alerts WHERE id=?', [alertId]);
    io?.emit('alert:updated', { ...updated, metadata: JSON.parse(updated.metadata || '{}') });
    delete autoResolveTimers[alertId];
  } catch {}
}

function startAutoSimulation() {
  if (simulationActive) return;
  simulationActive = true;

  function scheduleNext() {
    const delay = 30000 + Math.random() * 60000;
    simulationTimeout = setTimeout(() => {
      if (!simulationActive) return;
      const t = ALERT_TYPES[Math.floor(Math.random() * ALERT_TYPES.length)];
      try { triggerSimulatedAlert(t.type); } catch {}
      scheduleNext();
    }, delay);
  }
  scheduleNext();
  io?.emit('simulation:started', { message: 'Auto-simulation started' });
  console.log('🎮 Auto-simulation started');
}

function stopAutoSimulation() {
  simulationActive = false;
  if (simulationTimeout) { clearTimeout(simulationTimeout); simulationTimeout = null; }
  io?.emit('simulation:stopped', { message: 'Auto-simulation stopped' });
  console.log('⏹️ Auto-simulation stopped');
}

function generateDescription(type, location) {
  const map = {
    fire:      `Smoke and fire detected at ${location}. Immediate evacuation may be required.`,
    medical:   `Medical emergency at ${location}. Guest requires immediate medical attention.`,
    security:  `Security incident at ${location}. Unauthorized access or suspicious behavior.`,
    panic:     `Panic button activated at ${location}. Guest in distress — immediate help needed.`,
    flood:     `Water accumulation at ${location}. Pipe burst or flooding in progress.`,
    gas:       `Hazardous gas levels at ${location}. Evacuate area immediately.`,
    power:     `Power disruption at ${location}. Backup systems engaged.`,
    evacuation:`Emergency evacuation required. Use designated emergency exits.`,
    intruder:  `Intruder alert at ${location}. Lockdown procedures initiated.`,
    accident:  `Guest injury at ${location}. Medical attention required.`,
  };
  return map[type] || `Emergency at ${location}. Staff responding.`;
}

module.exports = { initSimulation, triggerSimulatedAlert, startAutoSimulation, stopAutoSimulation, ALERT_TYPES, LOCATIONS };
