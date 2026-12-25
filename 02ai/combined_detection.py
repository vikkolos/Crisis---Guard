import cv2
import math
import sys
import os
import numpy as np
from collections import deque
import torch
import time
import json
import logging
import winsound
import requests
import threading
import base64
import argparse

# Fix Windows console encoding for emoji/unicode output
sys.stdout.reconfigure(encoding='utf-8')
sys.stderr.reconfigure(encoding='utf-8')

# ============================================
# PATCH: Fix missing torch_load in ultralytics
# (YOLOv5 repo expects it but ultralytics 8.0.200 doesn't have it)
# ============================================
import ultralytics.utils.patches as _patches
if not hasattr(_patches, 'torch_load'):
    _patches.torch_load = torch.load

from ultralytics import YOLO

# Add YOLOv5 to path for fire detection model
YOLOV5_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "yolov5-fire-detection", "yolov5")
sys.path.insert(0, YOLOV5_DIR)

from models.common import DetectMultiBackend
from utils.general import non_max_suppression, scale_boxes, check_img_size
from utils.torch_utils import select_device
from utils.dataloaders import letterbox

# ============================================
# ACTION CLASSES (Violence Detection)
# ============================================
ACTION_CLASSES = {
    0: "PUNCHING", 1: "KICKING", 2: "SLAPPING", 3: "PUSHING",
    4: "CHOKING", 5: "STABBING", 6: "HITTING_WITH_STICK",
    7: "HITTING_WITH_BOTTLE", 8: "CROWD_FIGHT", 9: "STREET_FIGHT",
    10: "DOMESTIC_FIGHT", 11: "WEAPON_ATTACK", 12: "PERSON_FALLING",
    13: "GRABBING_VIOLENTLY", 14: "GROUP_ASSAULT",
    15: "WALKING", 16: "TALKING", 17: "HANDSHAKE", 18: "HUGGING",
    19: "SITTING", 20: "RUNNING", 21: "DANCING", 22: "CLAPPING",
    23: "WAVING", 24: "PLAYING", 25: "WORKING", 26: "EATING",
    27: "PEOPLE_CHATTING", 28: "NORMAL_CROWD", 29: "PEOPLE_PASSING_BY"
}
CLASS_TO_ID = {v: k for k, v in ACTION_CLASSES.items()}


# ============================================
# VIOLENCE DETECTOR (YOLOv8n + Motion Analysis)
# ============================================
class ViolenceDetector:
    def __init__(self):
        print("  Loading Violence Detection (YOLOv8n)...")
        model_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "violence", "yolov8n.pt")
        self.model = YOLO(model_path)
        print("  ✓ Violence model loaded")

        self.person_positions = {}
        self.motion_history = deque(maxlen=50)
        self.prev_gray = None

        # Detection parameters
        self.PUNCH_SPEED = 45
        self.KICK_SPEED = 55
        self.FIGHT_DISTANCE = 70
        self.MOTION_THRESHOLD = 8000

        # Alert settings
        self.alert_cooldown = 2
        self.total_alerts = 0
        self.action_stats = {}

    def calculate_motion(self, frame):
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        gray = cv2.GaussianBlur(gray, (21, 21), 0)
        if self.prev_gray is None:
            self.prev_gray = gray
            return 0
        diff = cv2.absdiff(self.prev_gray, gray)
        thresh = cv2.threshold(diff, 25, 255, cv2.THRESH_BINARY)[1]
        motion = np.sum(thresh) / 255
        self.motion_history.append(motion)
        self.prev_gray = gray
        return motion

    def detect_attack_pattern(self, positions):
        if len(positions) < 8:
            return None, 0
        speeds = []
        for i in range(1, len(positions)):
            dist = math.sqrt(
                (positions[i][0] - positions[i-1][0])**2 +
                (positions[i][1] - positions[i-1][1])**2
            )
            speeds.append(dist)
        max_speed = max(speeds)

        direction_changes = 0
        for i in range(2, len(positions)):
            prev_dx = positions[i-1][0] - positions[i-2][0]
            curr_dx = positions[i][0] - positions[i-1][0]
            if (prev_dx > 0 and curr_dx < 0) or (prev_dx < 0 and curr_dx > 0):
                direction_changes += 1

        if max_speed > self.PUNCH_SPEED and direction_changes <= 2:
            return "PUNCHING", min(0.9, max_speed / 70)
        if max_speed > self.KICK_SPEED and direction_changes <= 1:
            return "KICKING", min(0.9, max_speed / 80)
        if max_speed > 35 and direction_changes >= 2:
            return "SLAPPING", min(0.8, max_speed / 60)
        return None, 0

    def detect_violence(self, frame, persons):
        if len(persons) < 2:
            return False, 0, []
        motion = self.calculate_motion(frame)
        if motion < self.MOTION_THRESHOLD:
            return False, 0, []

        min_distance = float('inf')
        for i in range(len(persons)):
            for j in range(i + 1, len(persons)):
                dist = math.sqrt(
                    (persons[i][0] - persons[j][0])**2 +
                    (persons[i][1] - persons[j][1])**2
                )
                min_distance = min(min_distance, dist)
        if min_distance > self.FIGHT_DISTANCE:
            return False, 0, []

        detected_actions = []
        violence_score = 0
        for person_id, positions in self.person_positions.items():
            if len(positions) > 8:
                action, confidence = self.detect_attack_pattern(list(positions))
                if action:
                    detected_actions.append(action)
                    violence_score += confidence

        if motion > 15000 and min_distance < 60:
            if len(persons) == 2:
                detected_actions.append("STREET_FIGHT")
                violence_score += 0.7
            elif len(persons) >= 3:
                detected_actions.append("CROWD_FIGHT")
                violence_score += 0.8

        detected_actions = list(set(detected_actions))
        final_score = min(1.0, violence_score)
        is_violence = final_score >= 0.6 and len(detected_actions) > 0
        return is_violence, final_score, detected_actions

    def update_tracking(self, persons):
        current = {i: pos for i, pos in enumerate(persons)}
        for pid, pos in current.items():
            if pid not in self.person_positions:
                self.person_positions[pid] = deque(maxlen=20)
            self.person_positions[pid].append(pos)
        for pid in list(self.person_positions.keys()):
            if pid not in current:
                del self.person_positions[pid]

    def process_frame(self, frame):
        """Run violence detection on a frame. Returns detection results."""
        results = self.model(frame, verbose=False)

        persons = []
        person_boxes = []
        for r in results:
            if r.boxes:
                for box in r.boxes:
                    if int(box.cls[0]) == 0:  # Person class
                        x1, y1, x2, y2 = map(int, box.xyxy[0])
                        cx = (x1 + x2) // 2
                        cy = (y1 + y2) // 2
                        persons.append((cx, cy))
                        person_boxes.append((x1, y1, x2, y2))

        self.update_tracking(persons)
        is_violence, confidence, actions = self.detect_violence(frame, persons)

        return {
            "is_violence": is_violence,
            "confidence": confidence,
            "actions": actions,
            "persons": persons,
            "person_boxes": person_boxes
        }


# ============================================
# FIRE DETECTOR (YOLOv5s Custom-Trained)
# ============================================
class FireDetector:
    def __init__(self):
        print("  Loading Fire Detection (YOLOv5s)...")
        weights_path = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                     "yolov5-fire-detection", "model", "yolov5s_best.pt")
        self.device = select_device("")
        self.model = DetectMultiBackend(weights_path, device=self.device)
        self.stride = self.model.stride
        self.names = self.model.names
        self.img_size = check_img_size(640, s=self.stride)
        self.model.warmup(imgsz=(1, 3, self.img_size, self.img_size))
        self.conf_thres = 0.25
        self.iou_thres = 0.45
        self.total_alerts = 0
        print(f"  ✓ Fire model loaded (classes: {self.names})")

    def process_frame(self, frame):
        """Run fire detection on a frame. Returns detection results."""
        # Preprocess using yolov5's letterbox
        img = letterbox(frame, self.img_size, stride=int(self.stride), auto=True)[0]
        img = img.transpose((2, 0, 1))[::-1]  # HWC to CHW, BGR to RGB
        img = np.ascontiguousarray(img)
        img = torch.from_numpy(img).to(self.device)
        img = img.float() / 255.0
        if len(img.shape) == 3:
            img = img[None]

        # Inference
        pred = self.model(img)
        pred = non_max_suppression(pred, self.conf_thres, self.iou_thres, max_det=1000)

        fire_boxes = []
        fire_confs = []

        for det in pred:
            if len(det):
                det[:, :4] = scale_boxes(img.shape[2:], det[:, :4], frame.shape).round()
                for *xyxy, conf, cls in reversed(det):
                    x1, y1, x2, y2 = int(xyxy[0]), int(xyxy[1]), int(xyxy[2]), int(xyxy[3])
                    fire_boxes.append((x1, y1, x2, y2))
                    fire_confs.append(float(conf))

        is_fire = len(fire_boxes) > 0
        max_conf = max(fire_confs) if fire_confs else 0

        return {
            "is_fire": is_fire,
            "confidence": max_conf,
            "fire_boxes": fire_boxes,
            "fire_confs": fire_confs
        }


# ============================================
# ALERT API SENDER (background thread)
# → Sends alerts to CrisisGuard v8 backend
# ============================================
CRISIS_API_URL = "http://localhost:3001/api/alerts/ai-detect"
CAMERA_FRAME_URL_TEMPLATE = "http://localhost:3001/api/cameras/{camera_id}/frame"

def push_frame_to_dashboard(camera_id, frame, is_fire, is_violence, fire_conf, violence_conf, fps):
    """Push a throttled annotated JPEG frame to CrisisGuard so /cameras displays the live feed."""
    if not camera_id:
        return
    try:
        small = cv2.resize(frame, (480, 360))
        ok, buf = cv2.imencode(".jpg", small, [int(cv2.IMWRITE_JPEG_QUALITY), 65])
        if not ok:
            return
        b64 = base64.b64encode(buf.tobytes()).decode("ascii")
        def _post():
            try:
                requests.post(
                    CAMERA_FRAME_URL_TEMPLATE.format(camera_id=camera_id),
                    json={
                        "frameBase64": b64,
                        "isFire": bool(is_fire),
                        "isViolence": bool(is_violence),
                        "fireConf": float(fire_conf),
                        "violenceConf": float(violence_conf),
                        "fps": int(fps),
                    },
                    timeout=2,
                )
            except Exception:
                pass
        threading.Thread(target=_post, daemon=True).start()
    except Exception:
        pass

def send_alert_to_api(threat_type, confidence, actions, evidence_path, evidence_type,
                      people_count=0, fire_regions=0, sustained_sec=0,
                      camera_id=None, target_area="306"):
    """Send alert + evidence file to crisis-response-v8 backend in a background thread."""
    def _send():
        try:
            # Send as multipart form data so we can include the evidence file
            form_data = {
                "threat_type": threat_type,
                "confidence": str(confidence),
                "actions": json.dumps(actions),
                "room": str(target_area or "306"),
                "sustained_duration_sec": str(sustained_sec),
                "people_count": str(people_count),
                "fire_regions": str(fire_regions),
                "evidence_type": evidence_type,
                "timestamp": time.strftime("%Y-%m-%d %H:%M:%S")
            }
            if camera_id:
                form_data["camera_id"] = str(camera_id)

            files = {}
            if evidence_path and os.path.exists(evidence_path):
                fname = os.path.basename(evidence_path)
                mime = "image/jpeg" if fname.endswith(".jpg") else "video/x-msvideo"
                files["evidence_file"] = (fname, open(evidence_path, "rb"), mime)

            label = f"Camera {camera_id}" if camera_id else f"Room {target_area}"
            print(f"  📡 Sending alert to CrisisGuard: {threat_type} ({label})...")
            if files:
                print(f"  📎 Attaching evidence: {os.path.basename(evidence_path)}")

            resp = requests.post(CRISIS_API_URL, data=form_data, files=files, timeout=30)
            body = resp.json()
            print(f"  ✅ CrisisGuard Response [{resp.status_code}]: {body.get('message', 'OK')}")
            if body.get('alert_id'):
                print(f"  🆔 Alert ID: {body['alert_id']}")
            if body.get('evidence_filename'):
                print(f"  🖼️  Evidence saved as: {body['evidence_filename']}")
        except requests.exceptions.ConnectionError:
            print(f"  ⚠️  CrisisGuard API unreachable (is crisis-response-v8 backend running on port 3001?)")
        except Exception as e:
            print(f"  ❌ API error: {e}")

    threading.Thread(target=_send, daemon=True).start()


# ============================================
# SUSTAINED DETECTION TRACKER
# ============================================
class SustainedDetectionTracker:
    """Tracks how long a threat has been continuously detected.
    Only triggers alert+API after SUSTAINED_THRESHOLD seconds."""

    SUSTAINED_THRESHOLD = 7  # seconds of continuous detection before triggering
    EVIDENCE_VIDEO_DURATION = 5  # seconds of video evidence to capture
    API_COOLDOWN = 30  # don't re-send API for same threat within this window

    def __init__(self, camera_id=None, target_area="306"):
        self.camera_id = camera_id
        self.target_area = target_area
        # Violence tracking
        self.violence_start = None  # when continuous violence started
        self.violence_triggered = False
        self.violence_last_api = 0
        # Fire tracking
        self.fire_start = None
        self.fire_triggered = False
        self.fire_last_api = 0
        # Evidence recording
        self.evidence_writer = None
        self.evidence_recording = False
        self.evidence_start_time = 0
        self.evidence_path = None
        self.evidence_threat_type = None
        self.evidence_meta = {}
        # Buffer last few frames for snapshot
        self.frame_buffer = deque(maxlen=5)

    def update(self, is_violence, violence_conf, actions, persons,
               is_fire, fire_conf, fire_boxes, frame):
        """Call every frame. Handles sustained tracking, evidence capture, and API calls."""
        current_time = time.time()
        h, w = frame.shape[:2]
        self.frame_buffer.append(frame.copy())

        # ── Violence sustained tracking ──
        if is_violence:
            if self.violence_start is None:
                self.violence_start = current_time
            elapsed = current_time - self.violence_start
            if elapsed >= self.SUSTAINED_THRESHOLD and not self.violence_triggered:
                self.violence_triggered = True
                if current_time - self.violence_last_api > self.API_COOLDOWN:
                    self._trigger_alert("VIOLENCE", violence_conf, actions, frame, w, h,
                                        people_count=len(persons), sustained=elapsed)
                    self.violence_last_api = current_time
        else:
            self.violence_start = None
            self.violence_triggered = False

        # ── Fire sustained tracking ──
        if is_fire:
            if self.fire_start is None:
                self.fire_start = current_time
            elapsed = current_time - self.fire_start
            if elapsed >= self.SUSTAINED_THRESHOLD and not self.fire_triggered:
                self.fire_triggered = True
                if current_time - self.fire_last_api > self.API_COOLDOWN:
                    self._trigger_alert("FIRE", fire_conf, [], frame, w, h,
                                        fire_regions=len(fire_boxes), sustained=elapsed)
                    self.fire_last_api = current_time
        else:
            self.fire_start = None
            self.fire_triggered = False

        # ── Evidence video recording (if active) ──
        if self.evidence_recording and self.evidence_writer:
            self.evidence_writer.write(frame)
            if current_time - self.evidence_start_time >= self.EVIDENCE_VIDEO_DURATION:
                self._finish_evidence_video()

    def _trigger_alert(self, threat_type, confidence, actions, frame, w, h,
                       people_count=0, fire_regions=0, sustained=0):
        """Capture snapshot + start 5s video, then send to API."""
        timestamp = time.strftime("%Y%m%d_%H%M%S")
        evidence_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "evidence")
        os.makedirs(evidence_dir, exist_ok=True)

        # 1) Save snapshot immediately
        snap_path = os.path.join(evidence_dir, f"{threat_type}_{timestamp}.jpg")
        cv2.imwrite(snap_path, frame)
        print(f"\n  📸 Evidence snapshot saved: {snap_path}")

        # Send snapshot to API right away
        send_alert_to_api(
            threat_type=threat_type,
            confidence=confidence,
            actions=actions,
            evidence_path=snap_path,
            evidence_type="image",
            people_count=people_count,
            fire_regions=fire_regions,
            sustained_sec=sustained,
            camera_id=self.camera_id,
            target_area=self.target_area,
        )

        # 2) Start 5-second evidence video
        vid_path = os.path.join(evidence_dir, f"{threat_type}_{timestamp}_clip.avi")
        fourcc = cv2.VideoWriter_fourcc(*'XVID')
        self.evidence_writer = cv2.VideoWriter(vid_path, fourcc, 20.0, (w, h))
        self.evidence_recording = True
        self.evidence_start_time = time.time()
        self.evidence_path = vid_path
        self.evidence_threat_type = threat_type
        self.evidence_meta = {
            "confidence": confidence,
            "actions": actions,
            "people_count": people_count,
            "fire_regions": fire_regions,
            "sustained": sustained
        }
        print(f"  🎬 Recording 5s evidence video: {vid_path}")

    def _finish_evidence_video(self):
        """Finish video recording (saved locally, not sent to API)."""
        if self.evidence_writer:
            self.evidence_writer.release()
            self.evidence_writer = None
        self.evidence_recording = False
        print(f"  🎬 Evidence video saved locally: {self.evidence_path}")

    def get_sustained_info(self):
        """Returns current sustained durations for HUD display."""
        now = time.time()
        v_dur = (now - self.violence_start) if self.violence_start else 0
        f_dur = (now - self.fire_start) if self.fire_start else 0
        return v_dur, f_dur, self.evidence_recording

    def cleanup(self):
        if self.evidence_writer:
            self.evidence_writer.release()


def parse_args():
    parser = argparse.ArgumentParser(description="CrisisGuard Combined Threat Detection")
    parser.add_argument("--camera-id", default=None, help="Mapped camera ID from CrisisGuard /cameras layout")
    parser.add_argument("--source", default=None, help="Camera index (e.g. 0, 1) or video/RTSP URL")
    parser.add_argument("--target-area", default="306", help="Fallback area name if camera-id is omitted")
    parser.add_argument("--push-stream", action="store_true", help="Push live annotated frames to /api/cameras/:id/frame")
    parser.add_argument("--loop", action="store_true", help="Loop video file when source is a video file")
    parser.add_argument("--headless", action="store_true", help="Run without OpenCV GUI window")
    return parser.parse_args()


# ============================================
# COMBINED DETECTION SYSTEM
# ============================================
def main():
    args = parse_args()
    print("=" * 70)
    print("   🔥🛡️  COMBINED THREAT DETECTION SYSTEM  🛡️🔥")
    print("=" * 70)
    print()
    print("  MODEL 1: Violence Detection (YOLOv8n + Motion Analysis)")
    print("     • Punches, Kicks, Slaps, Street/Crowd Fights")
    print()
    print("  MODEL 2: Fire Detection (YOLOv5s Custom-Trained)")
    print("     • Fire / Flame detection with bounding boxes")
    print()
    print("=" * 70)

    # Load both models
    violence_detector = ViolenceDetector()
    fire_detector = FireDetector()
    tracker = SustainedDetectionTracker(camera_id=args.camera_id, target_area=args.target_area)

    print()
    print("=" * 70)
    print("  ✅ Both models loaded successfully!")
    print(f"  📡 CrisisGuard API: {CRISIS_API_URL}")
    if args.camera_id:
        print(f"  📹 Mapped Camera ID: {args.camera_id} (Stream Push: {'ON' if args.push_stream else 'OFF'})")
    print(f"  ⏱️  Sustained threshold: {tracker.SUSTAINED_THRESHOLD}s")
    print("=" * 70)

    # Open camera or video source
    if args.source is not None:
        src = int(args.source) if str(args.source).isdigit() else args.source
        cap = cv2.VideoCapture(src)
    else:
        cap = cv2.VideoCapture(1)
        if not cap.isOpened():
            cap = cv2.VideoCapture(0)
    if not cap.isOpened():
        print("❌ Cannot access camera!")
        return

    cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)

    print("\n  📷 Camera ready!")
    print("\n  Controls:")
    print("    'q' - Quit")
    print("    's' - Screenshot")
    print("    'd' - Toggle debug info")
    print("    'r' - Manual record toggle")
    print("\n" + "=" * 70 + "\n")

    # Setup logging
    logging.basicConfig(filename='combined_detection_log.txt', level=logging.INFO,
                        format='%(asctime)s - %(message)s')

    # State variables
    debug = True
    last_violence_alert = 0
    last_fire_alert = 0
    violence_alert_end = 0
    fire_alert_end = 0
    last_beep = 0
    last_frame_push = 0
    recording = False
    video_writer = None
    record_start_time = 0

    # FPS tracking
    fps = 0
    fps_counter = 0
    fps_start = time.time()

    while True:
        ret, frame = cap.read()
        if not ret:
            if args.loop and args.source and not str(args.source).isdigit():
                cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                continue
            break

        frame = cv2.flip(frame, 1) if args.source is None or str(args.source).isdigit() else cv2.resize(frame, (640, 480))
        h, w = frame.shape[:2]
        current_time = time.time()

        # ── Run both models ──────────────────────────────
        violence_result = violence_detector.process_frame(frame)
        fire_result = fire_detector.process_frame(frame)

        # ── FPS calculation ──────────────────────────────
        fps_counter += 1
        if current_time - fps_start >= 1.0:
            fps = fps_counter
            fps_counter = 0
            fps_start = current_time

        # ── Unpack results ───────────────────────────────
        is_violence = violence_result["is_violence"]
        is_fire = fire_result["is_fire"]
        violence_conf = violence_result["confidence"]
        fire_conf = fire_result["confidence"]
        actions = violence_result["actions"]
        person_boxes = violence_result["person_boxes"]
        persons = violence_result["persons"]
        fire_boxes = fire_result["fire_boxes"]
        fire_confs = fire_result["fire_confs"]

        # ── Handle violence alerts ───────────────────────
        if is_violence and actions:
            violence_alert_end = current_time + 3
            if current_time - last_violence_alert > violence_detector.alert_cooldown:
                print(f"\n  🔴 VIOLENCE DETECTED!")
                print(f"     Actions: {', '.join(actions)}")
                print(f"     Confidence: {violence_conf:.0%}")
                print(f"     Time: {time.strftime('%H:%M:%S')}\n")
                last_violence_alert = current_time
                violence_detector.total_alerts += 1
                logging.info(f"VIOLENCE: {actions}, Confidence: {violence_conf:.0%}")
                for a in actions:
                    violence_detector.action_stats[a] = violence_detector.action_stats.get(a, 0) + 1

        # ── Handle fire alerts ───────────────────────────
        if is_fire:
            fire_alert_end = current_time + 3
            if current_time - last_fire_alert > 2:
                print(f"\n  🔥 FIRE DETECTED!")
                print(f"     Confidence: {fire_conf:.0%}")
                print(f"     Detections: {len(fire_boxes)}")
                print(f"     Time: {time.strftime('%H:%M:%S')}\n")
                last_fire_alert = current_time
                fire_detector.total_alerts += 1
                logging.info(f"FIRE: Confidence: {fire_conf:.0%}, Count: {len(fire_boxes)}")

        # ── Beep on any threat ───────────────────────────
        if (is_violence or is_fire) and current_time - last_beep > 5:
            try:
                winsound.Beep(1000 if is_violence else 1500, 500)
                last_beep = current_time
            except Exception:
                pass

        # ── Sustained detection tracker + API alerts ─────
        tracker.update(is_violence, violence_conf, actions, persons,
                       is_fire, fire_conf, fire_boxes, frame)
        v_sustained, f_sustained, evidence_rec = tracker.get_sustained_info()

        # ── Auto-record on threat ────────────────────────
        if (is_violence or is_fire) and not recording:
            timestamp = time.strftime("%Y%m%d_%H%M%S")
            if is_violence and is_fire:
                threat = "violence_fire"
            elif is_violence:
                threat = "violence"
            else:
                threat = "fire"
            filename = f"{threat}_{timestamp}.avi"
            fourcc = cv2.VideoWriter_fourcc(*'XVID')
            video_writer = cv2.VideoWriter(filename, fourcc, 20.0, (w, h))
            recording = True
            record_start_time = current_time
            print(f"  📹 Recording started: {filename}")

        if recording:
            video_writer.write(frame)
            if current_time - record_start_time > 10:
                video_writer.release()
                recording = False
                print("  📹 Recording stopped")

        # ══════════════════════════════════════════════════
        #  VISUAL OVERLAY
        # ══════════════════════════════════════════════════

        show_violence_alert = current_time < violence_alert_end
        show_fire_alert = current_time < fire_alert_end

        # ── Background overlay for threats ───────────────
        if show_violence_alert and show_fire_alert:
            overlay = frame.copy()
            cv2.rectangle(overlay, (0, 0), (w, h), (180, 0, 255), -1)
            frame = cv2.addWeighted(overlay, 0.25, frame, 0.75, 0)
        elif show_violence_alert:
            overlay = frame.copy()
            cv2.rectangle(overlay, (0, 0), (w, h), (0, 0, 255), -1)
            frame = cv2.addWeighted(overlay, 0.25, frame, 0.75, 0)
        elif show_fire_alert:
            overlay = frame.copy()
            cv2.rectangle(overlay, (0, 0), (w, h), (0, 100, 255), -1)
            frame = cv2.addWeighted(overlay, 0.25, frame, 0.75, 0)

        # ── Top status banner ────────────────────────────
        cv2.rectangle(frame, (0, 0), (w, 45), (20, 20, 20), -1)
        cv2.putText(frame, "COMBINED THREAT DETECTION", (10, 30),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)

        # ── Violence alert text ──────────────────────────
        y_offset = 70
        if show_violence_alert:
            cv2.putText(frame, "!!! VIOLENCE DETECTED !!!", (10, y_offset),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 255), 3)
            y_offset += 35
            for a in actions[:3]:
                cv2.putText(frame, f"  > {a}", (10, y_offset),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 0, 255), 2)
                y_offset += 28
            bar_w = int(violence_conf * 200)
            cv2.rectangle(frame, (10, y_offset), (210, y_offset + 12), (50, 50, 50), -1)
            cv2.rectangle(frame, (10, y_offset), (10 + bar_w, y_offset + 12), (0, 0, 255), -1)
            cv2.putText(frame, f"{violence_conf:.0%}", (215, y_offset + 11),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.4, (0, 0, 255), 1)
            y_offset += 25

        # ── Fire alert text ──────────────────────────────
        if show_fire_alert:
            cv2.putText(frame, "!!! FIRE DETECTED !!!", (10, y_offset),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 100, 255), 3)
            y_offset += 35
            cv2.putText(frame, f"  > {len(fire_boxes)} fire region(s)", (10, y_offset),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 100, 255), 2)
            y_offset += 28
            bar_w = int(fire_conf * 200)
            cv2.rectangle(frame, (10, y_offset), (210, y_offset + 12), (50, 50, 50), -1)
            cv2.rectangle(frame, (10, y_offset), (10 + bar_w, y_offset + 12), (0, 100, 255), -1)
            cv2.putText(frame, f"{fire_conf:.0%}", (215, y_offset + 11),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.4, (0, 100, 255), 1)
            y_offset += 25

        # ── Normal status ────────────────────────────────
        if not show_violence_alert and not show_fire_alert:
            cv2.putText(frame, "NORMAL - No threats", (10, y_offset),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 255, 0), 2)

        # ── Draw person bounding boxes ───────────────────
        for (x1, y1, x2, y2) in person_boxes:
            color = (0, 0, 255) if show_violence_alert else (0, 255, 0)
            cv2.rectangle(frame, (x1, y1), (x2, y2), color, 2)
            cv2.putText(frame, "Person", (x1, y1 - 5),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.4, color, 1)

        # ── Draw proximity lines between close people ────
        if len(persons) >= 2:
            for i in range(len(persons)):
                for j in range(i + 1, len(persons)):
                    dist = math.sqrt(
                        (persons[i][0] - persons[j][0])**2 +
                        (persons[i][1] - persons[j][1])**2
                    )
                    if dist < 80:
                        cv2.line(frame, persons[i], persons[j], (0, 0, 255), 2)

        # ── Draw fire bounding boxes ─────────────────────
        for idx, (x1, y1, x2, y2) in enumerate(fire_boxes):
            conf = fire_confs[idx] if idx < len(fire_confs) else 0
            cv2.rectangle(frame, (x1, y1), (x2, y2), (0, 80, 255), 3)
            cv2.putText(frame, f"FIRE {conf:.0%}", (x1, y1 - 8),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 80, 255), 2)

        # ── Debug panel (top-right) ──────────────────────
        if debug:
            panel_x = w - 220
            cv2.rectangle(frame, (panel_x, 50), (w - 5, 210), (0, 0, 0), -1)
            cv2.rectangle(frame, (panel_x, 50), (w - 5, 210), (100, 100, 100), 1)
            cv2.putText(frame, f"FPS: {fps}", (panel_x + 8, 72),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 0), 1)
            cv2.putText(frame, f"People: {len(persons)}", (panel_x + 8, 92),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 0), 1)
            cv2.putText(frame, f"Fire regions: {len(fire_boxes)}", (panel_x + 8, 112),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 150, 255), 1)
            cv2.putText(frame, f"Violence alerts: {violence_detector.total_alerts}", (panel_x + 8, 132),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 255), 1)
            cv2.putText(frame, f"Fire alerts: {fire_detector.total_alerts}", (panel_x + 8, 152),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 100, 255), 1)
            # Sustained duration timers
            v_color = (0, 255, 255) if v_sustained < tracker.SUSTAINED_THRESHOLD else (0, 0, 255)
            f_color = (0, 255, 255) if f_sustained < tracker.SUSTAINED_THRESHOLD else (0, 100, 255)
            cv2.putText(frame, f"V sustained: {v_sustained:.1f}s/{tracker.SUSTAINED_THRESHOLD}s", (panel_x + 8, 172),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.38, v_color, 1)
            cv2.putText(frame, f"F sustained: {f_sustained:.1f}s/{tracker.SUSTAINED_THRESHOLD}s", (panel_x + 8, 190),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.38, f_color, 1)
            if recording or evidence_rec:
                cv2.putText(frame, "REC" + (" | EVIDENCE" if evidence_rec else ""), (panel_x + 8, 206),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.38, (0, 0, 255), 2)

        # ── Bottom bar ───────────────────────────────────
        cv2.rectangle(frame, (0, h - 30), (w, h), (20, 20, 20), -1)
        cv2.putText(frame, "Q:Quit | S:Screenshot | D:Debug | R:Record",
                    (10, h - 10), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (180, 180, 180), 1)

        # Recording indicator
        if recording:
            cv2.circle(frame, (w - 20, h - 15), 6, (0, 0, 255), -1)

        # ── Push live frame to CrisisGuard /cameras tile ──
        if args.push_stream and args.camera_id and (current_time - last_frame_push >= 0.18):
            push_frame_to_dashboard(
                args.camera_id, frame, is_fire, is_violence, fire_conf, violence_conf, fps
            )
            last_frame_push = current_time

        # ── Show frame ───────────────────────────────────
        if not args.headless:
            cv2.imshow(f"Combined Threat Detection ({args.camera_id or 'Default'})", frame)

        # ── Handle keys ──────────────────────────────────
        key = (cv2.waitKey(1) & 0xFF) if not args.headless else 255
        if key == ord('q'):
            break
        elif key == ord('s'):
            timestamp = time.strftime("%Y%m%d_%H%M%S")
            cv2.imwrite(f"capture_{timestamp}.jpg", frame)
            print("  📸 Screenshot saved")
        elif key == ord('d'):
            debug = not debug
            print(f"  Debug: {'ON' if debug else 'OFF'}")
        elif key == ord('r'):
            if recording:
                video_writer.release()
                recording = False
                print("  📹 Manual recording stopped")
            else:
                timestamp = time.strftime("%Y%m%d_%H%M%S")
                filename = f"manual_{timestamp}.avi"
                fourcc = cv2.VideoWriter_fourcc(*'XVID')
                video_writer = cv2.VideoWriter(filename, fourcc, 20.0, (w, h))
                recording = True
                record_start_time = current_time
                print(f"  📹 Manual recording started: {filename}")

    # ── Cleanup ──────────────────────────────────────────
    if recording and video_writer:
        video_writer.release()
    tracker.cleanup()
    cap.release()
    cv2.destroyAllWindows()

    # ── Session Summary ──────────────────────────────────
    print("\n" + "=" * 70)
    print("  SESSION SUMMARY")
    print("=" * 70)
    print(f"  Violence alerts: {violence_detector.total_alerts}")
    print(f"  Fire alerts:     {fire_detector.total_alerts}")
    if violence_detector.action_stats:
        print("\n  Violence actions detected:")
        for action, count in violence_detector.action_stats.items():
            aid = CLASS_TO_ID.get(action, "?")
            print(f"    [{aid}] {action}: {count} times")
    print("=" * 70)
    print("\n  System shutdown. Stay safe! 🛡️🔥\n")


if __name__ == "__main__":
    main()
