# 🚨 CrisisGuard v2.0 — Hackathon Edition


## AI Setup — Gemini Key Required for Blueprint Analysis

1. Get a free Gemini API key at https://aistudio.google.com/app/apikey
2. Open `backend/.env`
3. Set: `GEMINI_API_KEY=your_actual_key_here`

Gemini is used for:
- Two-pass floor plan analysis (vision description → structured JSON extraction)
- Turn-by-turn evacuation step narration

Python A* pathfinding and path drawing work WITHOUT any API key.
Anthropic key (optional) is only used for voice emergency classification.


> **Real-time Emergency Response System** — with GPS-tracked SOS, Twilio SMS, Guest Registration & Admin Broadcasts

---

## 🏆 What's New in v2.0

| Feature | Description |
|---|---|
| 📱 **SMS via Twilio** | Real SMS sent on every SOS, admin broadcast, and responder assignment |
| 🛰 **GPS Location on SOS** | Guest's exact device coordinates captured and reverse-geocoded on distress signal |
| 🗺 **Live Map in Alert Detail** | OpenStreetMap iframe embedded directly in the alert detail panel |
| 👤 **Guest Registration** | New users can self-register with a **required phone number** for SMS alerts |
| 📢 **Admin Mass Broadcast** | Dispatcher/admin can send a single alert as SMS blast to all user groups |
| ✅ **SMS Confirmation** | Guest receives confirmation SMS when their SOS is received |
| 🚑 **Responder Assignment SMS** | When a responder is assigned, they get an SMS with map link |

---

## 🚀 Quick Start

### 1. Configure Twilio (for real SMS)
```bash
# Sign up free at https://www.twilio.com/try-twilio
# Get a phone number, then edit backend/.env:
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your_auth_token
TWILIO_PHONE_NUMBER=+1XXXXXXXXXX
```
> **Without Twilio credentials**, the app still works fully — SMS messages are logged to the console instead.

### 2. Install & Run
```bash
npm install          # install root deps
npm run dev          # starts backend (port 3001) + frontend (port 5173) concurrently
```

Or separately:
```bash
cd backend && npm install && npm run dev
cd frontend && npm install && npm run dev
```

---

## 🎯 How the New Features Work

### GPS-Tracked SOS
1. Guest opens the app → browser prompts for location permission
2. GPS coordinates are captured in background using `navigator.geolocation`
3. On SOS hold → coordinates are reverse-geocoded via Nominatim (free, no key needed)
4. Alert is created with `device_lat`, `device_lng`, `device_accuracy`, `resolved_address`
5. Dispatcher sees an embedded OpenStreetMap in the alert detail + "Open in Google Maps" link
6. SMS sent to all admins/dispatchers with GPS coordinates and Google Maps link

### SMS Flow (Twilio)
```
Guest holds SOS button
    → alertApi.create() called with GPS coords
    → backend/src/routes/alerts.js → sms.sendSOSAlert()  [to admins]
    → sms.sendSOSConfirmation()  [to guest]

Admin assigns responder
    → sms.sendResponderAssignment()  [to responder with map link]

Admin broadcasts alert
    → POST /api/alerts/broadcast
    → sms.broadcastAlertSMS()  [to all matching roles]
    → socket.io emit('broadcast:alert')  [in-app popup for all connected users]
```

### Guest Registration (phone required)
- New **Register** tab on login page
- Phone field highlighted with orange — clearly required for SMS
- International format validated (+91XXXXXXXXXX, +1XXXXXXXXXX, etc.)
- After registration, user immediately receives SMS-enabled protection

---

## 📋 Demo Accounts

| Role | Email | Password |
|---|---|---|
| Admin | admin@hotel.com | password123 |
| Dispatcher | dispatcher@hotel.com | password123 |
| Staff | staff1@hotel.com | password123 |
| Guest | guest1@hotel.com | password123 |

---

## 🏗 Architecture

```
crisis-response/
├── backend/
│   ├── src/
│   │   ├── models/database.js     ← SQLite + GPS columns + broadcasts table
│   │   ├── routes/
│   │   │   ├── alerts.js          ← SOS GPS handling, broadcast endpoint, responder SMS
│   │   │   └── auth.js            ← Registration with phone validation
│   │   ├── services/
│   │   │   └── sms.js             ← Twilio wrapper: SOS, confirm, broadcast, responder
│   │   └── index.js               ← Socket.io with GPS-enriched SOS event
│   └── .env                       ← Add TWILIO_* here
└── frontend/
    └── src/
        ├── pages/Login.jsx                          ← Login + Register tabs
        ├── components/
        │   ├── guest/GuestDashboard.jsx             ← GPS capture, broadcast banner, SMS status
        │   ├── dispatcher/
        │   │   ├── DispatcherDashboard.jsx          ← GPS alert list, SOS tracker, Broadcast tab
        │   │   └── BroadcastPanel.jsx               ← NEW: Mass SMS broadcast UI
        │   └── common/AlertDetail.jsx               ← GPS block + embedded map
        └── utils/api.js                             ← register(), broadcast(), updatePhone()
```

---

## 🌐 API Endpoints (New)

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/auth/register` | Register new user with phone |
| `PATCH` | `/api/auth/me/phone` | Update phone/SMS opt-in |
| `POST` | `/api/alerts/broadcast` | Admin mass broadcast + SMS blast |
| `GET` | `/api/alerts/broadcasts/history` | Broadcast history |

Alert create `POST /api/alerts` now accepts:
```json
{
  "device_lat": 12.9716,
  "device_lng": 77.5946,
  "device_accuracy": 15.3,
  "resolved_address": "MG Road, Bengaluru, Karnataka, India"
}
```
