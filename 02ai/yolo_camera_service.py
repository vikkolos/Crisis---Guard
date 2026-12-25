"""
CrisisGuard Multi-Camera YOLO Inference Service (Port 5001)
=============================================================
Loads your custom YOLOv5s (Fire) and YOLOv8n (Violence + Motion) models ONCE
and serves concurrent `/cameras` feeds (Laptop Webcam, Mobile IP Stream, Video Clips)
with per-camera isolated motion tracking & sustained verification timers.

Start:
    cd c:\\cepheus2.0\\final\\02ai
    python yolo_camera_service.py
"""

import base64
import math
import os
import sys
import threading
import time
from collections import deque

import cv2
import numpy as np
from flask import Flask, jsonify, request
from flask_cors import CORS

# Ensure stdout handles UTF-8 on Windows
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

# Import exact FireDetector and ViolenceDetector classes from combined_detection.py
from combined_detection import FireDetector, ViolenceDetector

app = Flask(__name__)
CORS(app)

SUSTAINED_THRESHOLD = float(os.environ.get("YOLO_SUSTAINED_SEC", "4.0"))
COOLDOWN_SEC = float(os.environ.get("YOLO_COOLDOWN_SEC", "25.0"))

print("=" * 66)
print("  Loading CrisisGuard Real YOLO Multi-Camera Inference Service...")
print("=" * 66)
fire_detector = FireDetector()
base_violence_detector = ViolenceDetector()
inference_lock = threading.Lock()
camera_states = {}


class PerCameraState:
    """Isolated motion history and sustained threat timers per mapped camera."""

    def __init__(self, shared_yolo_model):
        self.model = shared_yolo_model
        self.person_positions = {}
        self.motion_history = deque(maxlen=50)
        self.prev_gray = None
        self.PUNCH_SPEED = base_violence_detector.PUNCH_SPEED
        self.KICK_SPEED = base_violence_detector.KICK_SPEED
        self.FIGHT_DISTANCE = base_violence_detector.FIGHT_DISTANCE
        self.MOTION_THRESHOLD = base_violence_detector.MOTION_THRESHOLD

        self.fire_start = None
        self.fire_triggered = False
        self.fire_last_api = 0.0

        self.violence_start = None
        self.violence_triggered = False
        self.violence_last_api = 0.0

    def calculate_motion(self, frame):
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        gray = cv2.GaussianBlur(gray, (21, 21), 0)
        if self.prev_gray is None:
            self.prev_gray = gray
            return 0
        diff = cv2.absdiff(self.prev_gray, gray)
        thresh = cv2.threshold(diff, 25, 255, cv2.THRESH_BINARY)[1]
        motion = float(np.sum(thresh) / 255.0)
        self.motion_history.append(motion)
        self.prev_gray = gray
        return motion

    def detect_attack_pattern(self, positions):
        if len(positions) < 6:
            return None, 0
        speeds = [
            math.hypot(positions[i][0] - positions[i - 1][0], positions[i][1] - positions[i - 1][1])
            for i in range(1, len(positions))
        ]
        max_speed = max(speeds) if speeds else 0
        dir_changes = 0
        for i in range(2, len(positions)):
            prev_dx = positions[i - 1][0] - positions[i - 2][0]
            curr_dx = positions[i][0] - positions[i - 1][0]
            if (prev_dx > 0 and curr_dx < 0) or (prev_dx < 0 and curr_dx > 0):
                dir_changes += 1
        if max_speed > self.PUNCH_SPEED and dir_changes <= 2:
            return "PUNCHING", min(0.9, max_speed / 70.0)
        if max_speed > self.KICK_SPEED and dir_changes <= 1:
            return "KICKING", min(0.9, max_speed / 80.0)
        if max_speed > 35 and dir_changes >= 2:
            return "SLAPPING", min(0.8, max_speed / 60.0)
        return None, 0

    def detect_violence(self, frame, persons):
        if len(persons) < 2:
            return False, 0.0, []
        motion = self.calculate_motion(frame)
        if motion < self.MOTION_THRESHOLD:
            return False, 0.0, []
        min_dist = float("inf")
        for i in range(len(persons)):
            for j in range(i + 1, len(persons)):
                dist = math.hypot(persons[i][0] - persons[j][0], persons[i][1] - persons[j][1])
                min_dist = min(min_dist, dist)
        if min_dist > self.FIGHT_DISTANCE:
            return False, 0.0, []
        detected_actions = []
        violence_score = 0.0
        for _, positions in self.person_positions.items():
            if len(positions) > 6:
                act, conf = self.detect_attack_pattern(list(positions))
                if act:
                    detected_actions.append(act)
                    violence_score += conf
        if motion > 15000 and min_dist < 60:
            if len(persons) == 2:
                detected_actions.append("STREET_FIGHT")
                violence_score += 0.7
            elif len(persons) >= 3:
                detected_actions.append("CROWD_FIGHT")
                violence_score += 0.8
        detected_actions = list(set(detected_actions))
        final_score = min(1.0, violence_score)
        is_violence = final_score >= 0.6 and len(detected_actions) > 0
        return is_violence, float(final_score), detected_actions

    def update_tracking(self, persons):
        current = {i: pos for i, pos in enumerate(persons)}
        for pid, pos in current.items():
            if pid not in self.person_positions:
                self.person_positions[pid] = deque(maxlen=20)
            self.person_positions[pid].append(pos)
        for pid in list(self.person_positions.keys()):
            if pid not in current:
                del self.person_positions[pid]


def get_cam_state(camera_id: str) -> PerCameraState:
    if camera_id not in camera_states:
        camera_states[camera_id] = PerCameraState(base_violence_detector.model)
    return camera_states[camera_id]


@app.route("/health", methods=["GET"])
def health():
    return jsonify({
        "status": "ok",
        "models": ["YOLOv5s (Fire)", "YOLOv8n (Violence + Motion)"],
        "sustained_threshold_sec": SUSTAINED_THRESHOLD,
        "active_cameras": len(camera_states),
    })


@app.route("/infer", methods=["POST"])
def infer():
    data = request.get_json(silent=True) or {}
    camera_id = str(data.get("camera_id") or "default")
    b64 = data.get("frameBase64", "")
    if not b64:
        return jsonify({"error": "frameBase64 required"}), 400

    if "," in b64:
        b64 = b64.split(",", 1)[1]

    try:
        img_bytes = base64.b64decode(b64)
        np_arr = np.frombuffer(img_bytes, dtype=np.uint8)
        frame = cv2.imdecode(np_arr, cv2.IMREAD_COLOR)
        if frame is None:
            return jsonify({"error": "Invalid JPEG/image frame"}), 400
    except Exception as exc:
        return jsonify({"error": f"Decode error: {exc}"}), 400

    h, w = frame.shape[:2]

    with inference_lock:
        cam = get_cam_state(camera_id)

        # 1. Run custom-trained YOLOv5s Fire Detection
        fire_res = fire_detector.process_frame(frame)

        # 2. Run YOLOv8n Person Detection + Kinetic Violence Analysis
        v_results = cam.model(frame, verbose=False)
        persons = []
        person_boxes = []
        for r in v_results:
            if r.boxes:
                for box in r.boxes:
                    if int(box.cls[0]) == 0:
                        x1, y1, x2, y2 = map(int, box.xyxy[0])
                        persons.append(((x1 + x2) // 2, (y1 + y2) // 2))
                        person_boxes.append([x1, y1, x2, y2])

        cam.update_tracking(persons)
        is_violence, violence_conf, actions = cam.detect_violence(frame, persons)

        now = time.time()

        # Sustained Fire timer
        triggered_threat = None
        if fire_res["is_fire"]:
            if cam.fire_start is None:
                cam.fire_start = now
            f_elapsed = now - cam.fire_start
            if f_elapsed >= SUSTAINED_THRESHOLD and not cam.fire_triggered:
                cam.fire_triggered = True
                if now - cam.fire_last_api >= COOLDOWN_SEC:
                    triggered_threat = {
                        "threat_type": "FIRE",
                        "confidence": round(float(fire_res["confidence"]), 3),
                        "sustained_sec": round(f_elapsed, 1),
                        "fire_regions": len(fire_res["fire_boxes"]),
                    }
                    cam.fire_last_api = now
        else:
            cam.fire_start = None
            cam.fire_triggered = False
            f_elapsed = 0.0

        # Sustained Violence timer
        if is_violence:
            if cam.violence_start is None:
                cam.violence_start = now
            v_elapsed = now - cam.violence_start
            if v_elapsed >= SUSTAINED_THRESHOLD and not cam.violence_triggered:
                cam.violence_triggered = True
                if not triggered_threat and (now - cam.violence_last_api >= COOLDOWN_SEC):
                    triggered_threat = {
                        "threat_type": "VIOLENCE",
                        "confidence": round(float(violence_conf), 3),
                        "sustained_sec": round(v_elapsed, 1),
                        "actions": actions,
                        "people_count": len(persons),
                    }
                    cam.violence_last_api = now
        else:
            cam.violence_start = None
            cam.violence_triggered = False
            v_elapsed = 0.0

    fire_boxes_norm = [
        {
            "x1": round(bx[0] / w, 4),
            "y1": round(bx[1] / h, 4),
            "x2": round(bx[2] / w, 4),
            "y2": round(bx[3] / h, 4),
            "conf": round(float(fire_res["fire_confs"][idx]), 2) if idx < len(fire_res["fire_confs"]) else 0.0,
        }
        for idx, bx in enumerate(fire_res["fire_boxes"])
    ]
    person_boxes_norm = [
        {
            "x1": round(bx[0] / w, 4),
            "y1": round(bx[1] / h, 4),
            "x2": round(bx[2] / w, 4),
            "y2": round(bx[3] / h, 4),
        }
        for bx in person_boxes
    ]

    return jsonify({
        "model_engine": "YOLOv5s + YOLOv8n",
        "is_fire": bool(fire_res["is_fire"]),
        "fire_conf": round(float(fire_res["confidence"]), 3),
        "fire_boxes": fire_boxes_norm,
        "is_violence": bool(is_violence),
        "violence_conf": round(float(violence_conf), 3),
        "actions": actions,
        "person_boxes": person_boxes_norm,
        "people_count": len(persons),
        "fire_sustained_sec": round(f_elapsed, 1),
        "violence_sustained_sec": round(v_elapsed, 1),
        "sustained_threshold": SUSTAINED_THRESHOLD,
        "triggered_threat": triggered_threat,
    })


if __name__ == "__main__":
    print("✅ YOLO Multi-Camera Service ready on http://localhost:5001")
    app.run(host="0.0.0.0", port=5001, threaded=True)
