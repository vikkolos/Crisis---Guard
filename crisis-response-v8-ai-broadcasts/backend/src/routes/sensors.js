const express = require('express');
const router = express.Router();
const { get, all, run } = require('../models/database');
const { authMiddleware } = require('../middleware/auth');

router.get('/venue/map', authMiddleware, (req, res) => {
  const { floor } = req.query;
  const rooms = floor !== undefined
    ? all('SELECT * FROM venue_map WHERE floor=? ORDER BY zone', [Number(floor)])
    : all('SELECT * FROM venue_map ORDER BY floor, zone');
  res.json({ rooms });
});

router.get('/notifications/all', authMiddleware, (req, res) => {
  const notifications = all(
    `SELECT n.*, a.title as alert_title, a.severity, a.type
     FROM notifications n LEFT JOIN alerts a ON n.alert_id=a.id
     WHERE n.user_id=? ORDER BY n.sent_at DESC LIMIT 50`,
    [req.user.id]
  );
  res.json({ notifications });
});

router.get('/', authMiddleware, (req, res) => {
  const sensors = all('SELECT * FROM sensors ORDER BY floor, zone');
  res.json({ sensors });
});

router.get('/:id', authMiddleware, (req, res) => {
  const sensor = get('SELECT * FROM sensors WHERE id=?', [req.params.id]);
  if (!sensor) return res.status(404).json({ error: 'Sensor not found' });
  res.json({ sensor });
});

router.patch('/:id', authMiddleware, (req, res) => {
  const { status, last_reading } = req.body;
  run("UPDATE sensors SET status=?, last_reading=?, last_seen=datetime('now') WHERE id=?",
    [status||'online', last_reading||null, req.params.id]);
  const updated = get('SELECT * FROM sensors WHERE id=?', [req.params.id]);
  res.json({ sensor: updated });
});

module.exports = router;
