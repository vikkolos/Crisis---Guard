# CrisisGuard — AI Surveillance & Emergency Response Platform

CrisisGuard is an end-to-end, real-time AI surveillance, multi-camera layout mapping, emergency broadcast, and hazard-aware indoor evacuation platform. It unifies custom computer vision threat detection (`YOLOv5s` fire + `YOLOv8n` violence), interactive building-layout camera FOV mapping, live role-based command dashboards, and dynamic `Gemini 2.5 Flash` + 8-directional `A*` evacuation routing (with **Shelter-in-Place** safety guidance when exits are blocked).

---

## Key Features

- **Dual-Model AI Threat Detection (`02ai/`)**
  - Custom-trained **YOLOv5s** flame/fire detection (`yolov5s_best.pt`) and **YOLOv8n** person tracking + kinetic motion analysis for violence/altercations.
  - Sustained verification timer to filter transient false alarms, cooldown guards, and automated JPEG snapshot + 5-second AVI forensic evidence capture.
  - Shared multi-camera PyTorch inference server (`yolo_camera_service.py` on port `:5001`) that loads weights once and serves multiple cameras concurrently with real-time bounding-box overlays.

- **Interactive Building-Layout Camera Mapper (`/cameras`)**
  - Upload any custom building floor-plan image (`.png`, `.jpg`, `.webp`).
  - Click to place cameras, drag pins to reposition, and drag the **cyan Aim handle** to mark exact viewing angle (`0°–359°`), FOV spread (`20°–150°`), and coverage range.
  - Supports **multiple concurrent feeds** in the same dashboard: laptop **Webcams**, **Mobile IP Streams** (same-origin MJPEG/HTTP proxy at `/api/cameras/proxy-stream`), uploaded **Video Clips**, and direct **Python AI** streams.
  - Everything persists in SQLite (`floor_layouts`, `cameras`, `camera_danger_zones`) across restarts and re-logins.

- **Automated Danger Zones & Area-Specific Broadcasts**
  - When fire or violence is confirmed on a mapped camera, that camera's FOV cone turns pulsing hatched red on the floor plan as an active **Danger Zone**.
  - Automatically dispatches a critical alert, real-time **Socket.IO** `broadcast:alert`, and **Twilio SMS** broadcast explicitly naming the hazard type and the pointed target area.

- **Hazard-Aware Evacuation & Shelter-in-Place (`evacuation-service/` + `spatial_analyzer.py`)**
  - Two-pass **Gemini 2.5 Flash** Vision floor-plan analysis + **8-directional A\*** pixel pathfinding with string-pulling and Douglas-Peucker smoothing.
  - Active camera danger zones are stamped directly onto the A\* walkability grid (with a 10° safety margin) to route occupants away from hazards.
  - **Trapped / Shelter-in-Place Safety:** When all exits are blocked or the only egress path crosses an active danger zone, the system instructs occupants to **`STAY WHERE YOU ARE — SHELTER IN PLACE`** and provides hazard-specific safety measures.

- **Role-Based Crisis Dashboards & SOS**
  - JWT RBAC across **Admin**, **Dispatcher**, **Staff**, and **Guest** roles.
  - Guest dashboard includes hold-to-send **GPS SOS**, multilingual **Voice SOS**, live broadcast banners, and personalized evacuation instructions.
  - Dispatcher dashboard includes analytics charts, live OpenStreetMap GIS view, team chat, mass broadcasts, and floor-plan management.

---

## Project Structure

```text
.
├── 02ai/                                     # AI Threat Detection (Python / PyTorch)
│   ├── combined_detection.py                 # Standalone & CLI multi-cam YOLOv5s + YOLOv8n detector
│   ├── yolo_camera_service.py                # Shared YOLO inference microservice (:5001)
│   ├── violence/                             # YOLOv8n weights & config
│   └── yolov5-fire-detection/                # Custom YOLOv5s fire model & training results
└── crisis-response-v8-ai-broadcasts/
    ├── backend/                              # Node.js + Express + Socket.IO + SQLite (:3001)
    │   ├── .env.example
    │   └── src/
    │       ├── models/database.js            # SQLite schema & seed data (sql.js)
    │       ├── routes/                       # auth, alerts, cameras, evacuation, sensors, voice, simulation
    │       ├── services/                     # cameraThreatService.js, sms.js
    │       └── spatial_analyzer.py           # 8-directional A* pathfinder + danger zone stamping
    ├── evacuation-service/                   # Flask + Gemini 2.5 Flash Vision service (:5000)
    │   ├── .env.example
    │   ├── app.py
    │   └── requirements.txt
    ├── frontend/                             # React 18 + Vite 5 + Tailwind CSS (:5173)
    │   ├── vite.config.js
    │   └── src/
    │       ├── components/cameras/           # BuildingLayoutMapper, CameraFeedTile, CameraCommandDashboard
    │       ├── components/dispatcher/        # DispatcherDashboard, BroadcastPanel
    │       ├── components/evacuation/        # EvacuationNavigator, EvacuationServicePanel
    │       ├── components/guest/             # GuestDashboard, VoicePanicButton, GuestEvacuationInstructions
    │       ├── components/staff/             # StaffDashboard
    │       └── pages/                        # Login, LiveMap
    └── package.json                          # Convenience scripts (npm run dev)
```

---

## Prerequisites

- **Node.js** v18+ and `npm`
- **Python** 3.10+
- **Optional API keys** (for live cloud features):
  - `GEMINI_API_KEY` — Google AI Studio (floor-plan analysis & dynamic evacuation steps)
  - `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` — SMS broadcasts (mock/console mode when unset)
  - `ANTHROPIC_API_KEY` — optional voice emergency classification (keyword fallback when unset)

---

## Setup & Installation

1. **Clone the repository**
   ```bash
   git clone https://github.com/vikkolos/Crisis---Guard.git
   cd Crisis---Guard
   ```

2. **Install Node dependencies**
   ```bash
   cd crisis-response-v8-ai-broadcasts
   npm run install:all
   ```

3. **Install Python dependencies**
   ```bash
   cd evacuation-service
   pip install -r requirements.txt
   ```
   *(For the YOLO service in `02ai/`, ensure `torch`, `ultralytics`, `opencv-python`, `flask`, `flask-cors`, `numpy`, `pillow`, and `requests` are installed.)*

4. **Configure environment variables**
   Copy the example files and fill in your own keys (**never commit real `.env` files**):
   - `crisis-response-v8-ai-broadcasts/backend/.env.example` → `.env`
   - `crisis-response-v8-ai-broadcasts/evacuation-service/.env.example` → `.env`

---

## Running the Platform

### Option A — 4 Separate Terminals (Recommended for Full YOLO + Evacuation)

**Terminal 1 — Backend API (`:3001`)**
```powershell
cd crisis-response-v8-ai-broadcasts/backend
npm run dev
```

**Terminal 2 — Frontend Web App (`:5173`)**
```powershell
cd crisis-response-v8-ai-broadcasts/frontend
npm run dev
```

**Terminal 3 — Evacuation Service (`:5000`)**
```powershell
cd crisis-response-v8-ai-broadcasts/evacuation-service
python app.py
```

**Terminal 4 — Multi-Camera YOLO Service (`:5001`)**
```powershell
cd 02ai
python yolo_camera_service.py
```

### Option B — Quick Start (Backend + Frontend + Evacuation)
```powershell
cd crisis-response-v8-ai-broadcasts
npm run dev
```

Then open **http://localhost:5173**.

---

## Demo Accounts

All seeded demo accounts use password: **`password123`**

| Role | Email | Default View |
|------|-------|--------------|
| **Admin** | `admin@hotel.com` | `/dispatcher` (plus `/cameras` & `/simulation`) |
| **Dispatcher** | `dispatcher@hotel.com` | `/dispatcher` (plus `/cameras`) |
| **Staff** | `staff1@hotel.com` | `/staff` (plus `/cameras`) |
| **Guest** | `guest1@hotel.com` | `/guest` (Room `208`) |

---

## Connecting a Mobile Camera Alongside Your Laptop Webcam

1. Connect your laptop and phone to the **same Wi-Fi network** (or use your phone's hotspot if campus/office Wi-Fi blocks local device traffic).
2. On your phone:
   - **Android (`IP Webcam`):** Start server and note the stream URL (e.g., `http://<PHONE-IP>:8080/video`).
   - **Android / iOS (`DroidCam` or `Iriun Webcam`):** Connect via Wi-Fi or USB so Windows registers the phone as a second webcam.
3. Open **http://localhost:5173/cameras**, upload your building layout, and map both cameras:
   - Laptop camera → **Webcam** → click **Detect** → select laptop webcam.
   - Phone camera → **Stream URL** (for IP Webcam) or **Webcam** (for DroidCam/Iriun).
4. Drag each camera's **cyan Aim handle** to mark its viewing angle. With Terminal 4 (`yolo_camera_service.py`) running, the top-right badge turns green (**`YOLOv5s + v8n Active`**) and both feeds run real-time YOLO detection concurrently.

---

## Core API Endpoints

| Group | Endpoint | Description |
|-------|----------|-------------|
| **Auth** | `POST /api/auth/login`, `POST /api/auth/register` | JWT login & registration |
| **Alerts** | `GET/POST /api/alerts`, `PATCH /api/alerts/:id/status` | Alert lifecycle & Socket.IO updates |
| **AI Ingest** | `POST /api/alerts/ai-detect` | Multipart AI alert + evidence upload |
| **Broadcasts** | `POST /api/alerts/broadcast`, `GET /api/alerts/broadcasts/history` | Mass in-app + SMS broadcasts |
| **Cameras** | `GET/POST/DELETE /api/cameras/layouts` | User-supplied building floor plans |
| **Cameras** | `GET/POST/PATCH/DELETE /api/cameras` | Camera positions, angles, FOV & sources |
| **YOLO / Stream** | `GET /api/cameras/yolo/status`, `POST /api/cameras/:id/yolo-infer` | Shared YOLOv5s + YOLOv8n inference proxy |
| **Stream Proxy** | `GET /api/cameras/proxy-stream?url=...` | Same-origin MJPEG/HTTP stream proxy |
| **Danger Zones** | `GET /api/cameras/danger-zones`, `POST /api/cameras/:id/clear-danger` | Live FOV danger zone management |
| **Evacuation** | `POST /api/evacuation/pathfind`, `POST /api/evacuation/room-route` | Hazard-aware A\* & Gemini routing |
| **Evacuation** | `POST /api/evacuation/guest-instructions` | Personalized room escape / shelter-in-place |

---

## License

Developed as a Final Year Major Project (VTU — Department of Computer Science and Engineering).
