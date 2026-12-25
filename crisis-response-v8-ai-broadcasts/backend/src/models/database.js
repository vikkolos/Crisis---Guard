const initSqlJs = require('sql.js');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');

const DB_PATH = path.resolve(process.env.DB_PATH || './crisis.db');
let db = null;

function persistDb() {
  if (!db) return;
  try { const data = db.export(); fs.writeFileSync(DB_PATH, Buffer.from(data)); } catch (e) {}
}

function getDb() {
  if (!db) throw new Error('Database not initialized. Call initDb() first.');
  return db;
}

function run(sql, params = []) { db.run(sql, params); }

function get(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  if (stmt.step()) { const row = stmt.getAsObject(); stmt.free(); return row; }
  stmt.free();
  return undefined;
}

function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

async function initDb() {
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    db = new SQL.Database();
  }
  run('PRAGMA foreign_keys = ON');
  createSchema();
  migrateSchema();
  seedInitialData();
  setInterval(persistDb, 5000);
  console.log('✅ Database initialized');
  return db;
}

function createSchema() {
  const tables = [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL, role TEXT NOT NULL, room TEXT, phone TEXT,
      sms_opt_in INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now')), last_seen TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY, type TEXT NOT NULL, severity TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active', title TEXT NOT NULL, description TEXT,
      location TEXT NOT NULL, floor INTEGER DEFAULT 1, zone TEXT DEFAULT 'Unknown',
      lat REAL DEFAULT 40.7128, lng REAL DEFAULT -74.006,
      device_lat REAL, device_lng REAL, device_accuracy REAL, resolved_address TEXT,
      triggered_by TEXT, triggered_by_role TEXT, assigned_to TEXT, sensor_id TEXT,
      metadata TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')),
      acknowledged_at TEXT, resolved_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS alert_updates (
      id TEXT PRIMARY KEY, alert_id TEXT NOT NULL, user_id TEXT, user_name TEXT,
      action TEXT NOT NULL, message TEXT, metadata TEXT DEFAULT '{}',
      created_at TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS responders (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, alert_id TEXT NOT NULL,
      status TEXT DEFAULT 'en_route', eta_minutes INTEGER DEFAULT 5,
      assigned_at TEXT DEFAULT (datetime('now')), arrived_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS sensors (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL,
      location TEXT NOT NULL, floor INTEGER DEFAULT 1, zone TEXT,
      lat REAL, lng REAL, status TEXT DEFAULT 'online',
      last_reading TEXT, last_seen TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY, alert_id TEXT, user_id TEXT, channel TEXT NOT NULL,
      message TEXT NOT NULL, status TEXT DEFAULT 'sent', sms_sid TEXT,
      sent_at TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS venue_map (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL,
      floor INTEGER NOT NULL, zone TEXT, capacity INTEGER,
      lat REAL NOT NULL, lng REAL NOT NULL, width REAL, height REAL
    )`,
    `CREATE TABLE IF NOT EXISTS broadcasts (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, message TEXT,
      severity TEXT DEFAULT 'medium', target_roles TEXT DEFAULT 'all',
      created_by TEXT, sms_sent INTEGER DEFAULT 0, sms_count INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS floor_layouts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      floor_number INTEGER DEFAULT 1,
      description TEXT DEFAULT '',
      image_filename TEXT NOT NULL,
      image_width INTEGER DEFAULT 0,
      image_height INTEGER DEFAULT 0,
      created_by TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS cameras (
      id TEXT PRIMARY KEY,
      layout_id TEXT NOT NULL,
      name TEXT NOT NULL,
      target_area TEXT NOT NULL,
      floor INTEGER DEFAULT 1,
      zone TEXT DEFAULT 'General',
      x REAL NOT NULL,
      y REAL NOT NULL,
      direction_deg REAL DEFAULT 0,
      fov_deg REAL DEFAULT 70,
      range_pct REAL DEFAULT 0.22,
      source_type TEXT DEFAULT 'webcam',
      source_url TEXT DEFAULT '',
      device_id TEXT DEFAULT '',
      auto_broadcast INTEGER DEFAULT 1,
      status TEXT DEFAULT 'online',
      active_threat TEXT,
      last_alert_id TEXT,
      last_broadcast_id TEXT,
      last_detection_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS camera_danger_zones (
      id TEXT PRIMARY KEY,
      camera_id TEXT NOT NULL,
      layout_id TEXT NOT NULL,
      area_name TEXT NOT NULL,
      threat_type TEXT NOT NULL,
      confidence REAL DEFAULT 0,
      x REAL NOT NULL,
      y REAL NOT NULL,
      direction_deg REAL NOT NULL,
      fov_deg REAL NOT NULL,
      range_pct REAL NOT NULL,
      alert_id TEXT,
      broadcast_id TEXT,
      status TEXT DEFAULT 'active',
      created_at TEXT DEFAULT (datetime('now')),
      cleared_at TEXT
    )`,
  ];
  tables.forEach(sql => run(sql));
}

function migrateSchema() {
  const migrations = [
    "ALTER TABLE alerts ADD COLUMN device_lat REAL",
    "ALTER TABLE alerts ADD COLUMN device_lng REAL",
    "ALTER TABLE alerts ADD COLUMN device_accuracy REAL",
    "ALTER TABLE alerts ADD COLUMN resolved_address TEXT",
    "ALTER TABLE users ADD COLUMN sms_opt_in INTEGER DEFAULT 1",
    "ALTER TABLE notifications ADD COLUMN sms_sid TEXT",
  ];
  migrations.forEach(sql => { try { run(sql); } catch (_) {} });
}

function seedInitialData() {
  const existing = get('SELECT COUNT(*) as count FROM users');
  if (existing && Number(existing.count) > 0) return;
  const hash = bcrypt.hashSync('password123', 10);
  // Demo seed users — phones are null so SMS isn't sent to fake/same numbers.
  // In real deployment, staff/admin set their phones via profile settings.
  // Guests enter their phone during registration (required field).
  const users = [
    [uuidv4(), 'Admin User',     'admin@hotel.com',      hash, 'admin',      null,  null, 1],
    [uuidv4(), 'Sarah Chen',     'dispatcher@hotel.com', hash, 'dispatcher', null,  null, 1],
    [uuidv4(), 'Mike Rodriguez', 'staff1@hotel.com',     hash, 'staff',      null,  null, 1],
    [uuidv4(), 'Emma Williams',  'staff2@hotel.com',     hash, 'staff',      null,  null, 1],
    [uuidv4(), 'James Park',     'staff3@hotel.com',     hash, 'staff',      null,  null, 1],
    [uuidv4(), 'John Doe',       'guest1@hotel.com',     hash, 'guest',      '208', null, 1],
    [uuidv4(), 'Alice Johnson',  'guest2@hotel.com',     hash, 'guest',      '315', null, 1],
    [uuidv4(), 'Bob Martinez',   'guest3@hotel.com',     hash, 'guest',      '412', null, 1],
  ];
  users.forEach(u => run('INSERT INTO users (id,name,email,password,role,room,phone,sms_opt_in) VALUES (?,?,?,?,?,?,?,?)', u));
  const sensors = [
    ['sensor-smoke-201',   'Smoke Detector Room 201', 'smoke',       'Room 201',     2, 'Wing-A',     40.7128, -74.0060],
    ['sensor-smoke-305',   'Smoke Detector Room 305', 'smoke',       'Room 305',     3, 'Wing-B',     40.7130, -74.0058],
    ['sensor-motion-lobby','Motion Sensor Lobby',     'motion',      'Main Lobby',   1, 'Lobby',      40.7125, -74.0065],
    ['sensor-panic-208',   'Panic Button Room 208',   'panic',       'Room 208',     2, 'Wing-A',     40.7129, -74.0061],
    ['sensor-co-kitchen',  'CO Detector Kitchen',     'co',          'Main Kitchen', 1, 'Kitchen',    40.7124, -74.0067],
    ['sensor-flood-base',  'Flood Sensor Basement',   'flood',       'Basement',     0, 'Basement',   40.7122, -74.0063],
    ['sensor-panic-lobby', 'Staff Panic Lobby',       'panic',       'Front Desk',   1, 'Lobby',      40.7126, -74.0064],
    ['sensor-temp-pool',   'Temperature Pool Area',   'temperature', 'Pool Area',    1, 'Recreation', 40.7123, -74.0062],
  ];
  sensors.forEach(s => run('INSERT INTO sensors (id,name,type,location,floor,zone,lat,lng,status) VALUES (?,?,?,?,?,?,?,?,?)', [...s, 'online']));
  const rooms = [
    ['room-lobby','Main Lobby','common',1,'Lobby',200,40.7125,-74.0065,30,20],
    ['room-restaurant','Restaurant','dining',1,'Dining',100,40.7124,-74.0063,25,15],
    ['room-pool','Pool Area','recreation',1,'Recreation',50,40.7123,-74.0061,20,20],
    ['room-kitchen','Main Kitchen','kitchen',1,'Kitchen',20,40.7124,-74.0067,15,12],
    ['room-201','Room 201','guest_room',2,'Wing-A',4,40.7128,-74.0060,8,6],
    ['room-208','Room 208','guest_room',2,'Wing-A',4,40.7129,-74.0061,8,6],
    ['room-305','Room 305','guest_room',3,'Wing-B',4,40.7130,-74.0058,8,6],
    ['room-315','Room 315','guest_room',3,'Wing-B',4,40.7131,-74.0057,8,6],
    ['room-412','Room 412','guest_room',4,'Wing-C',4,40.7132,-74.0056,8,6],
    ['room-basement','Basement','utility',0,'Basement',10,40.7122,-74.0063,40,30],
  ];
  rooms.forEach(r => run('INSERT INTO venue_map (id,name,type,floor,zone,capacity,lat,lng,width,height) VALUES (?,?,?,?,?,?,?,?,?,?)', r));
  persistDb();
  console.log('✅ Seed data inserted');
}

module.exports = { initDb, getDb, run, get, all, persistDb };
