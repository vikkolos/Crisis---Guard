import cv2
import math
import numpy as np
from collections import deque
from ultralytics import YOLO
import time
import json
import logging
import os
import winsound

# ============================================
# ACTION CLASSES
# ============================================
ACTION_CLASSES = {
    # Violence (0-14)
    0: "PUNCHING",
    1: "KICKING",
    2: "SLAPPING",
    3: "PUSHING",
    4: "CHOKING",
    5: "STABBING",
    6: "HITTING_WITH_STICK",
    7: "HITTING_WITH_BOTTLE",
    8: "CROWD_FIGHT",
    9: "STREET_FIGHT",
    10: "DOMESTIC_FIGHT",
    11: "WEAPON_ATTACK",
    12: "PERSON_FALLING",
    13: "GRABBING_VIOLENTLY",
    14: "GROUP_ASSAULT",

    # Non-violence (15-29)
    15: "WALKING",
    16: "TALKING",
    17: "HANDSHAKE",
    18: "HUGGING",
    19: "SITTING",
    20: "RUNNING",
    21: "DANCING",
    22: "CLAPPING",
    23: "WAVING",
    24: "PLAYING",
    25: "WORKING",
    26: "EATING",
    27: "PEOPLE_CHATTING",
    28: "NORMAL_CROWD",
    29: "PEOPLE_PASSING_BY"
}

CLASS_TO_ID = {v: k for k, v in ACTION_CLASSES.items()}

class ViolenceDetector:
    def __init__(self):
        print("=" * 60)
        print("Loading Violence Detection System...")
        print("=" * 60)
        
        # Load YOLO model
        self.model = YOLO("yolov8n.pt")
        print("✓ Model loaded")
        
        # Tracking
        self.person_positions = {}
        self.motion_history = deque(maxlen=50)
        self.prev_gray = None
        
        # Detection parameters - ADJUSTED FOR REALISTIC DETECTION
        self.PUNCH_SPEED = 45      # Speed threshold for punch
        self.KICK_SPEED = 55       # Speed threshold for kick
        self.FIGHT_DISTANCE = 70   # How close people need to be (pixels)
        self.MOTION_THRESHOLD = 8000  # Minimum motion to consider violence
        
        # Alert settings
        self.alert_cooldown = 2
        self.total_alerts = 0
        self.action_stats = {}
        self.recording = False
        self.video_writer = None
        self.last_beep = 0
        
        # FPS
        self.fps = 0
        self.fps_counter = 0
        self.fps_start = time.time()
        
        # Setup logging
        logging.basicConfig(filename='violence_log.txt', level=logging.INFO,
                           format='%(asctime)s - %(message)s')
        
        print("✓ System ready!")
        print("=" * 60)
    
    def calculate_motion(self, frame):
        """Calculate how much movement is happening"""
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        gray = cv2.GaussianBlur(gray, (21, 21), 0)
        
        if self.prev_gray is None:
            self.prev_gray = gray
            return 0
        
        # Calculate difference between frames
        diff = cv2.absdiff(self.prev_gray, gray)
        thresh = cv2.threshold(diff, 25, 255, cv2.THRESH_BINARY)[1]
        motion = np.sum(thresh) / 255
        self.motion_history.append(motion)
        self.prev_gray = gray
        
        return motion
    
    def detect_movement_speed(self, positions):
        """Calculate how fast someone is moving"""
        if len(positions) < 5:
            return 0
        
        speeds = []
        for i in range(1, len(positions)):
            dist = math.sqrt(
                (positions[i][0] - positions[i-1][0])**2 +
                (positions[i][1] - positions[i-1][1])**2
            )
            speeds.append(dist)
        
        return max(speeds) if speeds else 0
    
    def detect_attack_pattern(self, positions):
        """Detect if movement looks like an attack"""
        if len(positions) < 8:
            return None, 0
        
        # Calculate speeds
        speeds = []
        for i in range(1, len(positions)):
            dist = math.sqrt(
                (positions[i][0] - positions[i-1][0])**2 +
                (positions[i][1] - positions[i-1][1])**2
            )
            speeds.append(dist)
        
        max_speed = max(speeds)
        avg_speed = sum(speeds) / len(speeds)
        
        # Count direction changes (waving = many changes, punch = few changes)
        direction_changes = 0
        for i in range(2, len(positions)):
            prev_dx = positions[i-1][0] - positions[i-2][0]
            curr_dx = positions[i][0] - positions[i-1][0]
            if (prev_dx > 0 and curr_dx < 0) or (prev_dx < 0 and curr_dx > 0):
                direction_changes += 1
        
        # Check for punch (fast, straight line)
        if max_speed > self.PUNCH_SPEED and direction_changes <= 2:
            return "PUNCHING", min(0.9, max_speed / 70)
        
        # Check for kick (very fast)
        if max_speed > self.KICK_SPEED and direction_changes <= 1:
            return "KICKING", min(0.9, max_speed / 80)
        
        # Check for slap (fast with direction changes)
        if max_speed > 35 and direction_changes >= 2:
            return "SLAPPING", min(0.8, max_speed / 60)
        
        return None, 0
    
    def detect_violence(self, frame, persons):
        """Main violence detection"""
        if len(persons) < 2:
            return False, 0, []
        
        # Calculate overall motion
        motion = self.calculate_motion(frame)
        
        # If not enough motion, no violence
        if motion < self.MOTION_THRESHOLD:
            return False, 0, []
        
        # Check how close people are
        min_distance = float('inf')
        for i in range(len(persons)):
            for j in range(i + 1, len(persons)):
                dist = math.sqrt(
                    (persons[i][0] - persons[j][0])**2 +
                    (persons[i][1] - persons[j][1])**2
                )
                min_distance = min(min_distance, dist)
        
        # If people are far apart, no fight
        if min_distance > self.FIGHT_DISTANCE:
            return False, 0, []
        
        # Analyze each person's movement
        detected_actions = []
        violence_score = 0
        
        for person_id, positions in self.person_positions.items():
            if len(positions) > 8:
                action, confidence = self.detect_attack_pattern(list(positions))
                if action:
                    detected_actions.append(action)
                    violence_score += confidence
        
        # Check for fight based on proximity and motion
        if motion > 15000 and min_distance < 60:
            if len(persons) == 2:
                detected_actions.append("STREET_FIGHT")
                violence_score += 0.7
            elif len(persons) >= 3:
                detected_actions.append("CROWD_FIGHT")
                violence_score += 0.8
        
        # Remove duplicates
        detected_actions = list(set(detected_actions))
        final_score = min(1.0, violence_score)
        
        is_violence = final_score >= 0.6 and len(detected_actions) > 0
        
        return is_violence, final_score, detected_actions
    
    def update_tracking(self, persons):
        """Track person positions over time"""
        current = {i: pos for i, pos in enumerate(persons)}
        
        for pid, pos in current.items():
            if pid not in self.person_positions:
                self.person_positions[pid] = deque(maxlen=20)
            self.person_positions[pid].append(pos)
        
        # Remove old tracks
        for pid in list(self.person_positions.keys()):
            if pid not in current:
                del self.person_positions[pid]
    
    def start_recording(self, frame_shape):
        if self.recording:
            return
        timestamp = time.strftime("%Y%m%d_%H%M%S")
        filename = f"violence_{timestamp}.avi"
        fourcc = cv2.VideoWriter_fourcc(*'XVID')
        self.video_writer = cv2.VideoWriter(filename, fourcc, 20.0, 
                                            (frame_shape[1], frame_shape[0]))
        self.recording = True
        self.record_start_time = time.time()
        print(f"📹 Recording started: {filename}")
    
    def stop_recording(self):
        if self.recording and self.video_writer:
            self.video_writer.release()
            self.recording = False
            print("📹 Recording stopped")
    
    def calculate_fps(self):
        self.fps_counter += 1
        if time.time() - self.fps_start >= 1.0:
            self.fps = self.fps_counter
            self.fps_counter = 0
            self.fps_start = time.time()
        return self.fps

def main():
    print("=" * 70)
    print("VIOLENCE DETECTION SYSTEM")
    print("=" * 70)
    print("\n🔴 Detects:")
    print("   • Punches, Kicks, Slaps")
    print("   • Street Fights, Crowd Fights")
    print("   • Group Assaults")
    print("\n🟢 Ignores:")
    print("   • Waving, Talking, Walking")
    print("   • Normal hand gestures")
    print("   • People just standing")
    print("=" * 70)
    
    detector = ViolenceDetector()
    
    # Open camera
    cap = cv2.VideoCapture(1)
    if not cap.isOpened():
        cap = cv2.VideoCapture(1)
    
    if not cap.isOpened():
        print("❌ Cannot access camera!")
        return
    
    cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
    
    print("\n✅ Camera ready!")
    print("\nControls:")
    print("  'q' - Quit")
    print("  's' - Screenshot")
    print("  'd' - Debug mode")
    print("\n" + "=" * 70 + "\n")
    
    debug = True
    last_alert = 0
    alert_end_time = 0
    
    while True:
        ret, frame = cap.read()
        if not ret:
            break
        
        frame = cv2.flip(frame, 1)
        h, w = frame.shape[:2]
        
        # Detect people
        results = detector.model(frame)
        
        persons = []
        person_boxes = []
        
        for r in results:
            if r.boxes:
                for box in r.boxes:
                    if int(box.cls[0]) == 0:  # Person
                        x1, y1, x2, y2 = map(int, box.xyxy[0])
                        cx = (x1 + x2) // 2
                        cy = (y1 + y2) // 2
                        persons.append((cx, cy))
                        person_boxes.append((x1, y1, x2, y2))
        
        # Update tracking
        detector.update_tracking(persons)
        
        # Detect violence
        is_violence, confidence, actions = detector.detect_violence(frame, persons)
        fps = detector.calculate_fps()
        
        # Handle recording
        if detector.recording:
            detector.video_writer.write(frame)
            if time.time() - detector.record_start_time > 10:
                detector.stop_recording()
        
        current_time = time.time()
        
        # Violence alert
        if is_violence and actions:
            alert_end_time = current_time + 3
            
            if current_time - last_alert > detector.alert_cooldown:
                print(f"\n🔴 VIOLENCE DETECTED!")
                print(f"   Actions: {', '.join(actions)}")
                print(f"   Confidence: {confidence:.0%}")
                print(f"   Time: {time.strftime('%H:%M:%S')}\n")
                
                last_alert = current_time
                detector.total_alerts += 1
                detector.start_recording(frame.shape)
                
                # Beep
                if current_time - detector.last_beep > 5:
                    winsound.Beep(1000, 500)
                    detector.last_beep = current_time
                
                # Log
                logging.info(f"Violence: {actions}, Confidence: {confidence:.0%}")
                
                for a in actions:
                    detector.action_stats[a] = detector.action_stats.get(a, 0) + 1
        
        # Visual feedback
        if current_time < alert_end_time and is_violence:
            # Red screen
            overlay = frame.copy()
            cv2.rectangle(overlay, (0, 0), (w, h), (0, 0, 255), -1)
            frame = cv2.addWeighted(overlay, 0.3, frame, 0.7, 0)
            
            cv2.putText(frame, "!!! VIOLENCE DETECTED !!!", (50, 60),
                       cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 255), 3)
            
            y = 110
            for a in actions[:3]:
                cv2.putText(frame, f"• {a}", (50, y),
                           cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 255), 2)
                y += 35
            
            # Confidence bar
            bar_w = int(confidence * w)
            cv2.rectangle(frame, (0, h-10), (bar_w, h), (0, 0, 255), -1)
        else:
            cv2.putText(frame, "✓ NORMAL", (50, 60),
                       cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 0), 2)
        
        # Draw person boxes
        for (x1, y1, x2, y2) in person_boxes:
            color = (0, 0, 255) if current_time < alert_end_time else (0, 255, 0)
            cv2.rectangle(frame, (x1, y1), (x2, y2), color, 2)
        
        # Draw lines between close people
        if len(persons) >= 2:
            for i in range(len(persons)):
                for j in range(i+1, len(persons)):
                    dist = math.sqrt(
                        (persons[i][0] - persons[j][0])**2 +
                        (persons[i][1] - persons[j][1])**2
                    )
                    if dist < 80:
                        cv2.line(frame, persons[i], persons[j], (0, 0, 255), 2)
        
        # Debug info
        if debug:
            cv2.rectangle(frame, (w-150, 5), (w-5, 100), (0, 0, 0), -1)
            cv2.putText(frame, f"FPS: {fps}", (w-145, 25),
                       cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 0), 1)
            cv2.putText(frame, f"People: {len(persons)}", (w-145, 45),
                       cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 0), 1)
            cv2.putText(frame, f"Alerts: {detector.total_alerts}", (w-145, 65),
                       cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 0), 1)
            if is_violence:
                cv2.putText(frame, f"Score: {confidence:.0%}", (w-145, 85),
                           cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 255), 1)
        
        # Instructions
        cv2.putText(frame, "Q:Quit | S:Save | D:Debug", (10, h-20),
                   cv2.FONT_HERSHEY_SIMPLEX, 0.5, (200, 200, 200), 1)
        
        cv2.imshow("Violence Detection", frame)
        
        # Handle keys
        key = cv2.waitKey(1) & 0xFF
        if key == ord('q'):
            break
        elif key == ord('s'):
            timestamp = time.strftime("%Y%m%d_%H%M%S")
            cv2.imwrite(f"capture_{timestamp}.jpg", frame)
            print("📸 Screenshot saved")
        elif key == ord('d'):
            debug = not debug
            print(f"Debug: {'ON' if debug else 'OFF'}")
    
    # Cleanup
    detector.stop_recording()
    cap.release()
    cv2.destroyAllWindows()
    
    # Summary
    print("\n" + "=" * 70)
    print("SESSION SUMMARY")
    print("=" * 70)
    print(f"Total alerts: {detector.total_alerts}")
    if detector.action_stats:
        print("\nActions detected:")
        for action, count in detector.action_stats.items():
            aid = CLASS_TO_ID.get(action, "?")
            print(f"  [{aid}] {action}: {count} times")
    print("=" * 70)
    print("\nSystem shutdown. Stay safe! 🛡️")

if __name__ == "__main__":
    main()