require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const morgan = require('morgan');
const jwt = require('jsonwebtoken');

const { initDb } = require('./models/database');
const { initSimulation } = require('./simulation/engine');
const { JWT_SECRET } = require('./middleware/auth');
const sms = require('./services/sms');

const authRoutes       = require('./routes/auth');
const alertRoutes      = require('./routes/alerts');
const sensorRoutes     = require('./routes/sensors');
const simulationRoutes = require('./routes/simulation');
const voiceRoutes      = require('./routes/voice');
const evacuationRoutes = require('./routes/evacuation');
const cameraRoutes     = require('./routes/cameras');

const app    = express();
const server = http.createServer(app);

// Accept any localhost port for development (fixes ECONNABORTED from proxy changes)
const ORIGINS = (origin, callback) => {
  if (!origin || /^http:\/\/localhost(:\d+)?$/.test(origin)) {
    callback(null, true);
  } else {
    callback(new Error('Not allowed by CORS'));
  }
};

const io = new Server(server, {
  cors: { origin: ORIGINS, methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'], credentials: true },
  pingTimeout: 60000,
  pingInterval: 25000,
  connectTimeout: 45000,
  transports: ['websocket', 'polling'],
});

app.use(cors({ origin: ORIGINS, credentials: true }));
// Handle preflight
app.options('*', cors({ origin: ORIGINS, credentials: true }));
app.use(morgan('dev'));
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));
app.set('io', io);

app.use('/api/auth',       authRoutes);
app.use('/api/alerts',     alertRoutes);
app.use('/api/sensors',    sensorRoutes);
app.use('/api/simulation', simulationRoutes);
app.use('/api/voice',      voiceRoutes);
app.use('/api/evacuation', evacuationRoutes);
app.use('/api/cameras',    cameraRoutes);
app.get('/health', (_req, res) => res.json({ status: 'ok', timestamp: new Date().toISOString() }));

// ── Socket.IO ──────────────────────────────────────────────────────────────
io.use((socket, next) => {
  const token = socket.handshake.auth.token;
  if (!token) return next(new Error('Authentication required'));
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    socket.userId   = decoded.id;
    socket.userRole = decoded.role;
    next();
  } catch {
    next(new Error('Invalid token'));
  }
});

io.on('connection', (socket) => {
  console.log(`🔌 Connected: ${socket.userId} (${socket.userRole})`);
  socket.join(`role:${socket.userRole}`);
  socket.join(`user:${socket.userId}`);
  socket.emit('connected', { userId: socket.userId, role: socket.userRole });

  // ── Guest SOS — enriched with user details ──────────────────────────────
  socket.on('guest:sos', data => {
    const { get } = require('./models/database');
    const user = get('SELECT name, room, phone FROM users WHERE id=?', [socket.userId]);
    const payload = {
      userId: socket.userId,
      name: user?.name || 'Unknown Guest',
      room: user?.room || data.room,
      phone: user?.phone,
      ...data,
      timestamp: new Date().toISOString(),
    };
    io.to('role:dispatcher').to('role:staff').to('role:admin').emit('guest:sos', payload);
  });

  // ── Chat messages — with SMS notification to offline/background users ───
  socket.on('alert:message', async data => {
    const { get, all } = require('./models/database');
    const sender = get('SELECT name, role FROM users WHERE id=?', [socket.userId]);

    const payload = {
      ...data,
      userId: socket.userId,
      senderName: sender?.name || 'Unknown',
      role: sender?.role || socket.userRole,
      timestamp: new Date().toISOString(),
    };

    io.emit('alert:message', payload);

    // Send SMS notification to the target user if direct message
    if (data.toUserId && data.toUserId !== socket.userId) {
      const recipient = get('SELECT name, phone FROM users WHERE id=?', [data.toUserId]);
      if (recipient?.phone) {
        sms.sendChatNotification({
          toPhone: recipient.phone,
          toName: recipient.name,
          fromName: sender?.name || 'A team member',
          message: data.message,
          alertTitle: data.alertTitle || null,
        }).catch(err => console.error('Chat SMS error:', err));
      }
    }
  });

  // ── Responder location updates ──────────────────────────────────────────
  socket.on('responder:location', data => {
    socket.broadcast.emit('responder:location', {
      userId: socket.userId,
      ...data,
      timestamp: new Date().toISOString(),
    });
  });

  // ── Blueprint updated by admin — broadcast to all users ──────────────────
  socket.on('blueprint:updated', (data) => {
    if (!['admin', 'dispatcher'].includes(socket.userRole)) return;
    console.log('Blueprint updated by ' + socket.userId);
    const payload = data ? Object.assign({}, data, { updatedBy: socket.userId, updatedAt: new Date().toISOString() }) : null;
    io.emit('blueprint:updated', payload);
    if (payload) {
      io.to('role:guest').to('role:staff').emit('evacuation:ready', {
        message: 'Evacuation routes are now available. Open Evacuation Routes to see your path to safety.',
        exitsCount: payload.exits ? payload.exits.length : 0,
        summary: payload.summary || '',
        timestamp: new Date().toISOString(),
      });
    }
  });

  socket.on('evacuation:alert', (data) => {
    if (!['admin', 'dispatcher', 'staff'].includes(socket.userRole)) return;
    io.to('role:guest').to('role:staff').emit('evacuation:alert', Object.assign({}, data, { sentBy: socket.userId, timestamp: new Date().toISOString() }));
  });

  socket.on('disconnect', () => {
    console.log(`🔌 Disconnected: ${socket.userId}`);
    io.emit('user:disconnected', { userId: socket.userId });
  });
});

const PORT = process.env.PORT || 3001;

initDb().then(() => {
  initSimulation(io);
  server.listen(PORT, () => {
    console.log(`\n🚀 CrisisGuard v2.0 → http://localhost:${PORT}`);
    console.log(`\n📋 Demo accounts (password: password123):`);
    console.log(`   admin@hotel.com | dispatcher@hotel.com | staff1@hotel.com | guest1@hotel.com`);
    console.log(`\n📱 Twilio: ${process.env.TWILIO_ACCOUNT_SID ? '✅ Configured' : '⚠️  Not configured (mock mode)'}`);
    console.log(`🗺  GPS tracking: ✅ Enabled`);
    console.log(`🎙️  Voice AI: ${process.env.ANTHROPIC_API_KEY ? '✅ Configured' : '⚠️  Set ANTHROPIC_API_KEY for AI classification'}\n`);
  });
}).catch(err => {
  console.error('❌ Failed to start:', err);
  process.exit(1);
});

module.exports = { app, server };
