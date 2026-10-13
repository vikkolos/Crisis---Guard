const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { get, all, run } = require('../models/database');
const { authMiddleware, JWT_SECRET } = require('../middleware/auth');

// LOGIN
router.post('/login', (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  const user = get('SELECT * FROM users WHERE email = ?', [email]);
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });
  if (!bcrypt.compareSync(password, user.password)) return res.status(401).json({ error: 'Invalid credentials' });
  run("UPDATE users SET last_seen = datetime('now') WHERE id = ?", [user.id]);
  const token = jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '24h' });
  delete user.password;
  // Ensure phone is included in response
  res.json({ token, user: { ...user, phone: user.phone || null } });
});

// REGISTER — new users must provide phone number
router.post('/register', (req, res) => {
  const { name, email, password, phone, role = 'guest', room } = req.body;
  if (!name || !email || !password || !phone) {
    return res.status(400).json({ error: 'name, email, password, and phone are required' });
  }
  // Phone validation — must be E.164 or at least contain digits
  const cleanPhone = phone.replace(/[\s\-().]/g, '');
  if (!/^\+?\d{7,15}$/.test(cleanPhone)) {
    return res.status(400).json({ error: 'Invalid phone number. Use international format e.g. +91XXXXXXXXXX' });
  }
  const existing = get('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) return res.status(409).json({ error: 'Email already registered' });
  const id = uuidv4();
  const hash = bcrypt.hashSync(password, 10);
  const allowedRoles = ['guest']; // Only guests can self-register; staff added by admin
  const finalRole = allowedRoles.includes(role) ? role : 'guest';
  run('INSERT INTO users (id,name,email,password,role,room,phone,sms_opt_in) VALUES (?,?,?,?,?,?,?,?)',
    [id, name, email, hash, finalRole, room || null, cleanPhone, 1]);
  const user = get('SELECT id,name,email,role,room,phone,sms_opt_in,created_at FROM users WHERE id=?', [id]);
  const token = jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '24h' });
  res.status(201).json({ token, user });
});

router.get('/me', authMiddleware, (req, res) => res.json({ user: req.user }));

// Update own phone number / SMS opt-in
router.patch('/me/phone', authMiddleware, (req, res) => {
  const { phone, sms_opt_in } = req.body;
  if (phone !== undefined) {
    const cleanPhone = phone.replace(/[\s\-().]/g, '');
    if (!/^\+?\d{7,15}$/.test(cleanPhone)) {
      return res.status(400).json({ error: 'Invalid phone number' });
    }
    run('UPDATE users SET phone = ? WHERE id = ?', [cleanPhone, req.user.id]);
  }
  if (sms_opt_in !== undefined) {
    run('UPDATE users SET sms_opt_in = ? WHERE id = ?', [sms_opt_in ? 1 : 0, req.user.id]);
  }
  const updated = get('SELECT id,name,email,role,room,phone,sms_opt_in FROM users WHERE id=?', [req.user.id]);
  res.json({ user: updated });
});

router.get('/users', authMiddleware, (req, res) => {
  let users;
  if (req.user.role === 'guest') {
    users = all("SELECT id, name, role, last_seen FROM users WHERE role IN ('staff','dispatcher')");
  } else {
    users = all('SELECT id, name, email, role, room, phone, sms_opt_in, last_seen FROM users');
  }
  res.json({ users });
});

module.exports = router;
