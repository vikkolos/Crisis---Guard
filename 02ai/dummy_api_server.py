"""
Threat Alert API Server + Live Web Dashboard
Receives alerts from the detection system and displays them on a live dashboard.

Usage:
    python dummy_api_server.py
    Then open http://localhost:5000 in your browser
"""

import sys
sys.stdout.reconfigure(encoding='utf-8')
sys.stderr.reconfigure(encoding='utf-8')

from flask import Flask, request, jsonify, send_from_directory
import os
import time
import json

app = Flask(__name__)

# Evidence storage
EVIDENCE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "api_received_evidence")
os.makedirs(EVIDENCE_DIR, exist_ok=True)

# In-memory alert store
alerts = []
alert_count = 0


# ── API Endpoints ──────────────────────────────────────

@app.route("/api/alert", methods=["POST"])
def receive_alert():
    global alert_count
    alert_count += 1

    alert_data_raw = request.form.get("alert_data", "{}")
    try:
        alert_data = json.loads(alert_data_raw)
    except json.JSONDecodeError:
        alert_data = {}

    threat_type = alert_data.get("threat_type", "UNKNOWN")
    confidence = alert_data.get("confidence", "0%")
    actions = alert_data.get("actions", [])
    timestamp = alert_data.get("timestamp", time.strftime("%Y-%m-%d %H:%M:%S"))
    duration = alert_data.get("sustained_duration_sec", 0)
    people_count = alert_data.get("people_count", 0)
    fire_regions = alert_data.get("fire_regions", 0)
    evidence_type = alert_data.get("evidence_type", "unknown")

    # Save evidence file
    evidence_filename = None
    evidence_file = request.files.get("evidence_file")
    if evidence_file:
        ext = os.path.splitext(evidence_file.filename)[1] or ".bin"
        evidence_filename = f"alert_{alert_count}_{threat_type}_{timestamp.replace(':', '-').replace(' ', '_')}{ext}"
        saved_path = os.path.join(EVIDENCE_DIR, evidence_filename)
        evidence_file.save(saved_path)
        file_size = os.path.getsize(saved_path)
    else:
        file_size = 0

    # Store alert
    alert_entry = {
        "id": alert_count,
        "threat_type": threat_type,
        "confidence": confidence,
        "actions": actions,
        "timestamp": timestamp,
        "sustained_sec": round(duration, 1),
        "people_count": people_count,
        "fire_regions": fire_regions,
        "evidence_type": evidence_type,
        "evidence_filename": evidence_filename,
        "file_size_kb": round(file_size / 1024, 1) if file_size else 0,
        "received_at": time.strftime("%Y-%m-%d %H:%M:%S")
    }
    alerts.insert(0, alert_entry)  # newest first

    # Console log
    icon = "🔴" if "violence" in threat_type.lower() else "🔥"
    print(f"\n  {icon} ALERT #{alert_count}: {threat_type} | {confidence} | {evidence_type} | {evidence_filename or 'no file'}")

    return jsonify({
        "status": "received",
        "alert_id": alert_count,
        "message": f"Alert #{alert_count} processed - {threat_type} acknowledged"
    }), 200


@app.route("/api/alerts", methods=["GET"])
def get_alerts():
    return jsonify({"alerts": alerts, "total": alert_count}), 200


@app.route("/api/status", methods=["GET"])
def server_status():
    return jsonify({
        "status": "online",
        "total_alerts": alert_count,
        "server_time": time.strftime("%Y-%m-%d %H:%M:%S")
    }), 200


@app.route("/evidence/<filename>")
def serve_evidence(filename):
    return send_from_directory(EVIDENCE_DIR, filename)


# ── Dashboard ──────────────────────────────────────────

@app.route("/")
def dashboard():
    return """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Threat Detection Dashboard</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
  :root {
    --bg: #0a0e1a;
    --surface: #111827;
    --surface2: #1a2235;
    --border: #1e2d4a;
    --text: #e2e8f0;
    --text-dim: #7b8ba5;
    --red: #ef4444;
    --red-glow: rgba(239, 68, 68, 0.25);
    --orange: #f97316;
    --orange-glow: rgba(249, 115, 22, 0.25);
    --green: #22c55e;
    --green-glow: rgba(34, 197, 94, 0.15);
    --cyan: #06b6d4;
    --purple: #a855f7;
  }

  * { margin: 0; padding: 0; box-sizing: border-box; }

  body {
    font-family: 'Inter', sans-serif;
    background: var(--bg);
    color: var(--text);
    min-height: 100vh;
  }

  /* ── Header ── */
  .header {
    background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 100%);
    border-bottom: 1px solid var(--border);
    padding: 20px 32px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    position: sticky;
    top: 0;
    z-index: 100;
    backdrop-filter: blur(12px);
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 14px;
  }

  .header-icon {
    width: 42px; height: 42px;
    background: linear-gradient(135deg, var(--red), var(--orange));
    border-radius: 10px;
    display: flex; align-items: center; justify-content: center;
    font-size: 22px;
    box-shadow: 0 4px 15px var(--red-glow);
  }

  .header h1 {
    font-size: 22px;
    font-weight: 800;
    letter-spacing: -0.5px;
    background: linear-gradient(90deg, #fff, #94a3b8);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
  }

  .header h1 span {
    font-weight: 500;
    font-size: 14px;
    display: block;
    background: none;
    -webkit-text-fill-color: var(--text-dim);
  }

  .status-badge {
    display: flex; align-items: center; gap: 8px;
    padding: 8px 16px;
    border-radius: 20px;
    font-size: 13px; font-weight: 600;
    border: 1px solid var(--border);
    background: var(--surface);
  }

  .status-dot {
    width: 8px; height: 8px;
    border-radius: 50%;
    background: var(--green);
    box-shadow: 0 0 8px var(--green);
    animation: pulse-dot 2s infinite;
  }

  @keyframes pulse-dot {
    0%, 100% { opacity: 1; box-shadow: 0 0 8px var(--green); }
    50% { opacity: 0.5; box-shadow: 0 0 16px var(--green); }
  }

  /* ── Stats Bar ── */
  .stats-bar {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 16px;
    padding: 20px 32px;
  }

  .stat-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 18px 20px;
    transition: transform 0.2s, box-shadow 0.2s;
  }

  .stat-card:hover {
    transform: translateY(-2px);
    box-shadow: 0 8px 25px rgba(0,0,0,0.3);
  }

  .stat-label {
    font-size: 12px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: var(--text-dim);
    margin-bottom: 6px;
  }

  .stat-value {
    font-size: 32px;
    font-weight: 800;
  }

  .stat-value.red { color: var(--red); }
  .stat-value.orange { color: var(--orange); }
  .stat-value.cyan { color: var(--cyan); }
  .stat-value.green { color: var(--green); }

  /* ── Alert Feed ── */
  .feed-container {
    padding: 0 32px 32px;
  }

  .feed-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 16px;
  }

  .feed-title {
    font-size: 18px;
    font-weight: 700;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .live-tag {
    font-size: 11px;
    font-weight: 700;
    padding: 3px 10px;
    border-radius: 12px;
    background: var(--red);
    color: #fff;
    animation: blink 1.5s infinite;
    text-transform: uppercase;
    letter-spacing: 1px;
  }

  @keyframes blink {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.4; }
  }

  .empty-state {
    text-align: center;
    padding: 80px 20px;
    color: var(--text-dim);
  }

  .empty-state .icon { font-size: 48px; margin-bottom: 16px; }
  .empty-state p { font-size: 15px; }

  /* ── Alert Card ── */
  .alert-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 14px;
    margin-bottom: 14px;
    overflow: hidden;
    transition: transform 0.2s, box-shadow 0.3s;
    animation: slideIn 0.4s ease-out;
  }

  .alert-card:hover {
    transform: translateY(-2px);
    box-shadow: 0 12px 30px rgba(0,0,0,0.4);
  }

  .alert-card.violence { border-left: 4px solid var(--red); }
  .alert-card.fire { border-left: 4px solid var(--orange); }

  @keyframes slideIn {
    from { opacity: 0; transform: translateY(-15px); }
    to { opacity: 1; transform: translateY(0); }
  }

  .alert-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px;
    border-bottom: 1px solid var(--border);
  }

  .alert-badge {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .alert-icon {
    width: 36px; height: 36px;
    border-radius: 8px;
    display: flex; align-items: center; justify-content: center;
    font-size: 18px;
  }

  .alert-icon.violence-icon {
    background: var(--red-glow);
    border: 1px solid var(--red);
  }

  .alert-icon.fire-icon {
    background: var(--orange-glow);
    border: 1px solid var(--orange);
  }

  .alert-type {
    font-size: 16px;
    font-weight: 700;
  }

  .alert-type.violence-text { color: var(--red); }
  .alert-type.fire-text { color: var(--orange); }

  .alert-id {
    font-size: 12px;
    color: var(--text-dim);
    font-weight: 500;
  }

  .alert-time {
    font-size: 13px;
    color: var(--text-dim);
    font-weight: 500;
    text-align: right;
  }

  .alert-body {
    display: flex;
    gap: 20px;
    padding: 16px 20px;
  }

  .alert-evidence {
    flex-shrink: 0;
    width: 260px;
    height: 195px;
    border-radius: 10px;
    overflow: hidden;
    background: #000;
    border: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .alert-evidence img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .alert-evidence video {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .no-evidence {
    color: var(--text-dim);
    font-size: 13px;
  }

  .alert-meta {
    flex: 1;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    align-content: start;
  }

  .meta-item {
    background: var(--surface2);
    border-radius: 8px;
    padding: 10px 14px;
  }

  .meta-label {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    color: var(--text-dim);
    margin-bottom: 3px;
  }

  .meta-value {
    font-size: 15px;
    font-weight: 700;
  }

  .meta-value.highlight-red { color: var(--red); }
  .meta-value.highlight-orange { color: var(--orange); }
  .meta-value.highlight-cyan { color: var(--cyan); }

  .actions-list {
    grid-column: 1 / -1;
    background: var(--surface2);
    border-radius: 8px;
    padding: 10px 14px;
  }

  .action-tag {
    display: inline-block;
    padding: 3px 10px;
    margin: 2px 4px 2px 0;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
    background: var(--red-glow);
    color: var(--red);
    border: 1px solid rgba(239,68,68,0.3);
  }

  /* ── JSON Panel ── */
  .json-toggle {
    font-size: 12px;
    color: var(--cyan);
    cursor: pointer;
    padding: 8px 20px;
    border-top: 1px solid var(--border);
    font-weight: 600;
    user-select: none;
  }

  .json-toggle:hover { background: var(--surface2); }

  .json-panel {
    display: none;
    padding: 12px 20px 16px;
    border-top: 1px solid var(--border);
    background: #0d1117;
  }

  .json-panel.open { display: block; }

  .json-panel pre {
    font-family: 'Courier New', monospace;
    font-size: 12px;
    color: var(--cyan);
    white-space: pre-wrap;
    word-break: break-all;
    line-height: 1.6;
  }

  /* ── Responsive ── */
  @media (max-width: 900px) {
    .stats-bar { grid-template-columns: repeat(2, 1fr); }
    .alert-body { flex-direction: column; }
    .alert-evidence { width: 100%; height: 220px; }
  }
</style>
</head>
<body>

<div class="header">
  <div class="header-left">
    <div class="header-icon">🛡️</div>
    <h1>
      Threat Detection Dashboard
      <span>Real-time violence & fire alert monitoring</span>
    </h1>
  </div>
  <div class="status-badge">
    <div class="status-dot"></div>
    <span id="statusText">Connected</span>
  </div>
</div>

<div class="stats-bar">
  <div class="stat-card">
    <div class="stat-label">Total Alerts</div>
    <div class="stat-value cyan" id="statTotal">0</div>
  </div>
  <div class="stat-card">
    <div class="stat-label">Violence Alerts</div>
    <div class="stat-value red" id="statViolence">0</div>
  </div>
  <div class="stat-card">
    <div class="stat-label">Fire Alerts</div>
    <div class="stat-value orange" id="statFire">0</div>
  </div>
  <div class="stat-card">
    <div class="stat-label">Last Update</div>
    <div class="stat-value green" id="statTime" style="font-size:18px;">--</div>
  </div>
</div>

<div class="feed-container">
  <div class="feed-header">
    <div class="feed-title">
      Alert Feed
      <span class="live-tag">LIVE</span>
    </div>
  </div>
  <div id="alertFeed">
    <div class="empty-state">
      <div class="icon">📡</div>
      <p>Waiting for threat alerts...</p>
      <p style="margin-top:8px;font-size:13px;">Run <code>combined_detection.py</code> to start detecting</p>
    </div>
  </div>
</div>

<script>
let knownCount = 0;

function renderAlert(a) {
  const isViolence = a.threat_type.toLowerCase().includes('violence');
  const cls = isViolence ? 'violence' : 'fire';
  const icon = isViolence ? '👊' : '🔥';
  const iconCls = isViolence ? 'violence-icon' : 'fire-icon';
  const textCls = isViolence ? 'violence-text' : 'fire-text';
  const hlCls = isViolence ? 'highlight-red' : 'highlight-orange';

  let evidenceHTML = '<span class="no-evidence">No evidence</span>';
  if (a.evidence_filename) {
    if (a.evidence_type === 'image') {
      evidenceHTML = `<img src="/evidence/${a.evidence_filename}" alt="Evidence" loading="lazy">`;
    } else if (a.evidence_type === 'video') {
      evidenceHTML = `<video src="/evidence/${a.evidence_filename}" controls muted preload="metadata"></video>`;
    }
  }

  let actionsHTML = '';
  if (a.actions && a.actions.length > 0) {
    const tags = a.actions.map(ac => `<span class="action-tag">${ac}</span>`).join('');
    actionsHTML = `
      <div class="actions-list">
        <div class="meta-label">Actions Detected</div>
        <div style="margin-top:6px;">${tags}</div>
      </div>`;
  }

  const jsonStr = JSON.stringify(a, null, 2);
  const cardId = 'card-' + a.id;

  return `
  <div class="alert-card ${cls}">
    <div class="alert-top">
      <div class="alert-badge">
        <div class="alert-icon ${iconCls}">${icon}</div>
        <div>
          <div class="alert-type ${textCls}">${a.threat_type}</div>
          <div class="alert-id">Alert #${a.id} · ${a.evidence_type}</div>
        </div>
      </div>
      <div class="alert-time">${a.timestamp}</div>
    </div>
    <div class="alert-body">
      <div class="alert-evidence">${evidenceHTML}</div>
      <div class="alert-meta">
        <div class="meta-item">
          <div class="meta-label">Confidence</div>
          <div class="meta-value ${hlCls}">${a.confidence}</div>
        </div>
        <div class="meta-item">
          <div class="meta-label">Sustained</div>
          <div class="meta-value highlight-cyan">${a.sustained_sec}s</div>
        </div>
        <div class="meta-item">
          <div class="meta-label">People</div>
          <div class="meta-value">${a.people_count}</div>
        </div>
        <div class="meta-item">
          <div class="meta-label">File Size</div>
          <div class="meta-value">${a.file_size_kb} KB</div>
        </div>
        ${actionsHTML}
      </div>
    </div>
    <div class="json-toggle" onclick="toggleJSON('${cardId}')">▶ View Raw API Payload</div>
    <div class="json-panel" id="${cardId}"><pre>${jsonStr}</pre></div>
  </div>`;
}

function toggleJSON(id) {
  const el = document.getElementById(id);
  el.classList.toggle('open');
  const toggle = el.previousElementSibling;
  toggle.textContent = el.classList.contains('open') ? '▼ Hide Raw API Payload' : '▶ View Raw API Payload';
}

async function poll() {
  try {
    const res = await fetch('/api/alerts');
    const data = await res.json();
    const total = data.total;
    const list = data.alerts;

    document.getElementById('statTotal').textContent = total;
    const vCount = list.filter(a => a.threat_type.toLowerCase().includes('violence')).length;
    const fCount = list.filter(a => a.threat_type.toLowerCase().includes('fire')).length;
    document.getElementById('statViolence').textContent = vCount;
    document.getElementById('statFire').textContent = fCount;
    document.getElementById('statTime').textContent = new Date().toLocaleTimeString();
    document.getElementById('statusText').textContent = 'Connected';

    if (total !== knownCount) {
      knownCount = total;
      const feed = document.getElementById('alertFeed');
      if (list.length === 0) {
        feed.innerHTML = '<div class="empty-state"><div class="icon">📡</div><p>Waiting for alerts...</p></div>';
      } else {
        feed.innerHTML = list.map(renderAlert).join('');
      }
    }
  } catch (e) {
    document.getElementById('statusText').textContent = 'Disconnected';
  }
}

setInterval(poll, 1500);
poll();
</script>
</body>
</html>"""


if __name__ == "__main__":
    print("=" * 60)
    print("  THREAT DETECTION API + DASHBOARD")
    print("=" * 60)
    print(f"  Dashboard:  http://localhost:5000")
    print(f"  API Alert:  POST http://localhost:5000/api/alert")
    print(f"  API Status: GET  http://localhost:5000/api/status")
    print(f"  Evidence:   {EVIDENCE_DIR}")
    print("=" * 60)
    print("  Waiting for alerts...\n")

    app.run(host="0.0.0.0", port=5000, debug=False)
