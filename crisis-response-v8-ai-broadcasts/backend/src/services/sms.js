/**
 * CrisisGuard SMS Service — Twilio
 *
 * Indian number note:
 *   Twilio Indian numbers (+91xxx) cannot send SMS to other +91 numbers without
 *   DLT registration (TRAI regulation, error 21659). Options:
 *   1. Set TWILIO_TEST_OVERRIDE_PHONE to a non-Indian number (e.g. +1xxx) — all SMS redirect there
 *   2. Set TWILIO_WHATSAPP_MODE=true — use WhatsApp instead (works in India without DLT)
 *   3. Register your business at https://trai.gov.in for DLT, then SMS to Indian numbers works
 */

let twilioClient = null;

function getTwilioClient() {
  if (twilioClient) return twilioClient;
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token || sid.startsWith('ACxxx')) {
    console.warn('⚠️  Twilio not configured — SMS will only be logged');
    return null;
  }
  try {
    const twilio = require('twilio');
    twilioClient = twilio(sid, token);
    console.log('✅ Twilio client ready');
    return twilioClient;
  } catch (e) {
    console.error('❌ Twilio init failed:', e.message);
    return null;
  }
}

/**
 * Normalize phone to E.164.
 * Handles Indian 10-digit, 0-prefix, international, and already-E164 numbers.
 */
function normalizePhone(raw) {
  if (!raw) return null;
  let num = String(raw).replace(/[\s\-().]/g, '');
  if (num.startsWith('+')) return num;
  if (num.startsWith('00')) return '+' + num.slice(2);
  if (num.startsWith('0') && num.length === 11) return '+91' + num.slice(1);
  if (/^\d{10}$/.test(num)) return '+91' + num;
  return '+' + num;
}

/**
 * Resolve the actual destination number.
 * If TWILIO_TEST_OVERRIDE_PHONE is set, ALL sms go there (useful for demos
 * where the Twilio number can't send to its own country).
 */
function resolveDestination(phone) {
  const override = process.env.TWILIO_TEST_OVERRIDE_PHONE;
  if (override && override.trim() && !override.includes('XXXXXXXXXX')) {
    return normalizePhone(override.trim());
  }
  return normalizePhone(phone);
}

/**
 * Send a single SMS (or WhatsApp message if TWILIO_WHATSAPP_MODE=true).
 */
async function sendSMS(to, body) {
  if (!to) return { success: false, reason: 'No phone number' };

  const destination = resolveDestination(to);
  if (!destination || destination.length < 8) {
    console.warn(`⚠️  Skipping SMS — bad phone: "${to}"`);
    return { success: false, reason: 'Invalid phone number' };
  }

  const client = getTwilioClient();
  if (!client) {
    console.log(`📱 [SMS LOG] → ${destination}\n   ${body}\n`);
    return { success: true, mock: true };
  }

  const whatsappMode = process.env.TWILIO_WHATSAPP_MODE === 'true';
  const fromNumber = process.env.TWILIO_PHONE_NUMBER;

  // Prevent sending to yourself (Twilio error 21266)
  const normalizedFrom = normalizePhone(fromNumber);
  if (destination === normalizedFrom && !whatsappMode) {
    console.warn(`⚠️  Skipping SMS — cannot send to own Twilio number: ${destination}`);
    console.log(`📱 [SMS SKIPPED — same number] → ${destination}\n   ${body}\n`);
    return { success: false, reason: 'To == From, skipped' };
  }

  const from = whatsappMode ? `whatsapp:${fromNumber}` : fromNumber;
  const toFormatted = whatsappMode ? `whatsapp:${destination}` : destination;

  try {
    const msg = await client.messages.create({ body, from, to: toFormatted });
    console.log(`📱 SMS ✅ → ${destination} | SID: ${msg.sid}`);
    return { success: true, sid: msg.sid };
  } catch (err) {
    // Provide specific guidance for common Indian Twilio errors
    if (err.code === 21659) {
      console.error(
        `❌ SMS blocked (Indian DLT restriction) → ${destination}\n` +
        `   Fix: Set TWILIO_TEST_OVERRIDE_PHONE=+1XXXXXXXXXX in .env to redirect SMS,\n` +
        `   OR set TWILIO_WHATSAPP_MODE=true and use WhatsApp sandbox,\n` +
        `   OR register at trai.gov.in for DLT to send SMS to Indian numbers.`
      );
    } else if (err.code === 21266) {
      console.error(`❌ SMS blocked — To and From are the same number: ${destination}`);
    } else {
      console.error(`❌ SMS failed → ${destination}: [${err.code}] ${err.message}`);
    }
    return { success: false, error: err.message, code: err.code };
  }
}

/** SOS alert → all admins and dispatchers */
async function sendSOSAlert({ guestName, room, type, lat, lng, address }) {
  const { all } = require('../models/database');
  // Only send to users who have a real phone AND it's not the Twilio number itself
  const fromNorm = normalizePhone(process.env.TWILIO_PHONE_NUMBER);
  const recipients = all(
    "SELECT phone, name FROM users WHERE role IN ('admin','dispatcher') AND phone IS NOT NULL AND phone != ''"
  ).filter(u => {
    const p = normalizePhone(u.phone);
    return p && p !== fromNorm; // skip if same as Twilio from-number
  });

  if (recipients.length === 0) {
    console.log('📱 [SOS SMS] No eligible recipients (all phones are same as Twilio from-number or empty). Set real phones in user profiles.');
    return [];
  }

  console.log(`📡 SOS SMS → ${recipients.length} recipient(s): ${recipients.map(r => r.name).join(', ')}`);

  const mapLink = lat && lng ? `https://maps.google.com/?q=${lat},${lng}` : null;
  const locationLine = address
    ? `Location: ${String(address).substring(0, 80)}`
    : mapLink
    ? `GPS: ${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`
    : 'Location: Unknown';

  const body = [
    '🚨 CRISISGUARD SOS ALERT',
    `Guest: ${guestName} | Room: ${room || 'Unknown'}`,
    `Emergency: ${(type || 'UNKNOWN').toUpperCase()}`,
    locationLine,
    mapLink ? `Map: ${mapLink}` : null,
    `Time: ${new Date().toLocaleTimeString()}`,
    'Open CrisisGuard app to respond',
  ].filter(Boolean).join('\n');

  const results = await Promise.allSettled(recipients.map(u => sendSMS(u.phone, body)));
  const sent = results.filter(r => r.status === 'fulfilled' && r.value?.success).length;
  console.log(`📡 SOS SMS result: ${sent}/${recipients.length} delivered`);
  return results;
}

/** Confirmation SMS to the guest who sent SOS */
async function sendSOSConfirmation({ guestPhone, guestName, type }) {
  if (!guestPhone) return { success: false, reason: 'No guest phone' };
  const body = [
    '✅ CrisisGuard: SOS Received',
    `Hi ${(guestName || 'Guest').split(' ')[0]}, your ${type || 'emergency'} alert is received.`,
    'Emergency responders have been notified.',
    'Stay where you are. For life-threatening danger, call 112.',
  ].join('\n');
  return sendSMS(guestPhone, body);
}

/** Broadcast SMS to selected roles */
async function broadcastAlertSMS({ title, description, severity, roles }) {
  const { all } = require('../models/database');
  const fromNorm = normalizePhone(process.env.TWILIO_PHONE_NUMBER);
  const targetRoles = Array.isArray(roles) ? roles : ['guest', 'staff', 'dispatcher', 'admin'];
  const placeholders = targetRoles.map(() => '?').join(',');
  const users = all(
    `SELECT phone, name, role FROM users
     WHERE role IN (${placeholders}) AND phone IS NOT NULL AND phone != '' AND sms_opt_in = 1`,
    targetRoles
  ).filter(u => {
    const p = normalizePhone(u.phone);
    return p && p !== fromNorm;
  });

  if (users.length === 0) {
    console.log('📡 [Broadcast SMS] No eligible recipients. Users need real phone numbers different from the Twilio from-number.');
    return { sent: 0, failed: 0, total: 0 };
  }

  console.log(`📡 Broadcast SMS → ${users.length} users (${targetRoles.join(', ')})`);

  const emoji = severity === 'critical' ? '🚨' : severity === 'high' ? '⚠️' : 'ℹ️';
  const body = [
    `${emoji} CRISISGUARD BROADCAST`,
    title,
    description || null,
    `Severity: ${(severity || 'INFO').toUpperCase()}`,
    'Follow all staff instructions.',
  ].filter(Boolean).join('\n');

  const results = await Promise.allSettled(users.map(u => sendSMS(u.phone, body)));
  const sent = results.filter(r => r.status === 'fulfilled' && r.value?.success).length;
  const failed = users.length - sent;
  console.log(`📡 Broadcast done: ${sent} sent, ${failed} failed`);
  return { sent, failed, total: users.length };
}

/** SMS to responder when assigned */
async function sendResponderAssignment({ responderPhone, alertTitle, location, lat, lng }) {
  if (!responderPhone) return { success: false, reason: 'No phone' };
  const mapLink = lat && lng ? `https://maps.google.com/?q=${lat},${lng}` : null;
  const body = [
    '🚑 CrisisGuard: You Are Assigned',
    `Alert: ${alertTitle}`,
    `Location: ${location || 'See app'}`,
    mapLink ? `Map: ${mapLink}` : null,
    'Open CrisisGuard for full details.',
  ].filter(Boolean).join('\n');
  return sendSMS(responderPhone, body);
}

/** SMS notification for a direct chat/DM */
async function sendChatNotification({ toPhone, fromName, message, alertTitle }) {
  if (!toPhone) return { success: false, reason: 'No phone' };
  const body = [
    '💬 CrisisGuard Message',
    `From: ${fromName}`,
    alertTitle ? `Re: ${alertTitle}` : null,
    `"${String(message).substring(0, 120)}"`,
    'Reply in CrisisGuard app.',
  ].filter(Boolean).join('\n');
  return sendSMS(toPhone, body);
}

module.exports = {
  sendSMS,
  normalizePhone,
  sendSOSAlert,
  sendSOSConfirmation,
  broadcastAlertSMS,
  sendResponderAssignment,
  sendChatNotification,
};
