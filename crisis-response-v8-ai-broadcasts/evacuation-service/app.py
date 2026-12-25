from flask import Flask, request, jsonify, send_from_directory
from flask_cors import CORS
import os
import json
import base64
import time
import uuid
import hashlib
from functools import wraps
from datetime import datetime, timedelta
import logging
from dotenv import load_dotenv
from PIL import Image
import io

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
load_dotenv(os.path.join(BASE_DIR, ".env"))

# Setup logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = Flask(__name__)
CORS(app, resources={r"/api/*": {"origins": "*"}})

UPLOAD_FOLDER = os.path.join(BASE_DIR, "uploads")
CACHE_FOLDER = os.path.join(BASE_DIR, "cache")
os.makedirs(UPLOAD_FOLDER, exist_ok=True)
os.makedirs(CACHE_FOLDER, exist_ok=True)

FLOOR_PLANS_DB = os.path.join(BASE_DIR, "floor_plans.json")

# ============================================================
# MODEL FALLBACK CHAIN
# Tries models in order until one works
# ============================================================
GEMINI_MODELS = [
    "gemini-2.5-flash",           # Active fast multimodal model
    "gemini-2.5-pro",             # Most capable reasoning
    "gemini-2.0-flash",           # Legacy fallback
    "gemini-1.5-flash",           # Legacy fallback
    "gemini-2.0-flash-lite",      # Lightest fallback
]

# Configuration
MAX_RETRIES = 3
INITIAL_RETRY_DELAY = 3
CACHE_DURATION = timedelta(hours=48)

# Track which model is currently working
_active_model_idx = 0


def get_api_key():
    """Get and validate the Gemini API key."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        load_dotenv()
        api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise ValueError("GEMINI_API_KEY not set. Please set it in .env file")
    return api_key


def get_cache_key(floor_id, image_data):
    content = f"{floor_id}_{hashlib.md5(image_data).hexdigest()}"
    return hashlib.md5(content.encode()).hexdigest()


def get_cached_analysis(cache_key):
    cache_file = os.path.join(CACHE_FOLDER, f"{cache_key}.json")
    if os.path.exists(cache_file):
        try:
            with open(cache_file, 'r') as f:
                cache_data = json.load(f)
                cache_time = datetime.fromisoformat(cache_data['timestamp'])
                if datetime.now() - cache_time < CACHE_DURATION:
                    logger.info(f"Using cached analysis for {cache_key}")
                    return cache_data['analysis']
        except Exception as e:
            logger.warning(f"Cache read error: {e}")
    return None


def cache_analysis(cache_key, analysis):
    cache_file = os.path.join(CACHE_FOLDER, f"{cache_key}.json")
    try:
        cache_data = {
            'timestamp': datetime.now().isoformat(),
            'analysis': analysis
        }
        with open(cache_file, 'w') as f:
            json.dump(cache_data, f)
        logger.info(f"Cached analysis for {cache_key}")
    except Exception as e:
        logger.warning(f"Cache write error: {e}")


def call_gemini_with_fallback(prompt, image_data=None):
    """
    Call Gemini API with automatic model fallback.
    Tries each model in GEMINI_MODELS until one succeeds.
    Returns (response_text, model_used) or raises Exception.
    """
    global _active_model_idx
    api_key = get_api_key()

    # Try the new google-genai SDK first
    try:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=api_key)

        # Start from the last known working model
        models_to_try = GEMINI_MODELS[_active_model_idx:] + GEMINI_MODELS[:_active_model_idx]

        last_error = None
        for i, model_name in enumerate(models_to_try):
            for attempt in range(MAX_RETRIES):
                try:
                    logger.info(f"Trying model {model_name} (attempt {attempt + 1})")

                    if image_data:
                        contents = [
                            types.Part.from_bytes(data=image_data, mime_type="image/png"),
                            types.Part.from_text(text=prompt),
                        ]
                        response = client.models.generate_content(
                            model=model_name,
                            contents=contents,
                        )
                    else:
                        response = client.models.generate_content(
                            model=model_name,
                            contents=prompt,
                        )

                    if response and response.text:
                        # Remember this working model
                        actual_idx = GEMINI_MODELS.index(model_name) if model_name in GEMINI_MODELS else 0
                        _active_model_idx = actual_idx
                        logger.info(f"Success with model: {model_name}")
                        return response.text, model_name

                except Exception as e:
                    err_str = str(e).lower()
                    last_error = e

                    is_quota = any(k in err_str for k in ['429', 'quota', 'rate limit', 'resource_exhausted', 'resource exhausted'])
                    is_not_found = any(k in err_str for k in ['404', 'not found', 'invalid', 'does not exist'])

                    if is_not_found:
                        logger.warning(f"Model {model_name} not available, trying next")
                        break  # Try next model immediately

                    if is_quota and attempt < MAX_RETRIES - 1:
                        delay = INITIAL_RETRY_DELAY * (2 ** attempt)
                        logger.info(f"Rate limit on {model_name}, waiting {delay}s...")
                        time.sleep(delay)
                        continue

                    if is_quota:
                        logger.warning(f"Model {model_name} quota exhausted, trying next model")
                        break  # Try next model

                    # Other errors — retry with backoff
                    if attempt < MAX_RETRIES - 1:
                        time.sleep(INITIAL_RETRY_DELAY)
                        continue
                    else:
                        logger.warning(f"Model {model_name} failed after {MAX_RETRIES} attempts")
                        break

        raise Exception(f"All Gemini models failed. Last error: {last_error}")

    except ImportError:
        # Fallback to old google-generativeai SDK
        logger.warning("New google-genai SDK not available, falling back to old SDK")
        return _call_with_old_sdk(prompt, image_data, api_key)


def _call_with_old_sdk(prompt, image_data, api_key):
    """Fallback using the deprecated google-generativeai SDK."""
    import warnings
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        import google.generativeai as genai
        genai.configure(api_key=api_key)

    models_to_try = GEMINI_MODELS
    last_error = None

    for model_name in models_to_try:
        try:
            model = genai.GenerativeModel(model_name)

            if image_data:
                response = model.generate_content(
                    [prompt, {"mime_type": "image/png", "data": base64.b64encode(image_data).decode()}],
                    request_options={'timeout': 90}
                )
            else:
                response = model.generate_content(prompt, request_options={'timeout': 90})

            if response and response.text:
                return response.text, model_name

        except Exception as e:
            last_error = e
            err_str = str(e).lower()
            is_quota = any(k in err_str for k in ['429', 'quota', 'rate limit', 'resource_exhausted'])
            if is_quota:
                logger.warning(f"Quota exhausted for {model_name}, trying next")
                continue
            raise

    raise Exception(f"All models failed. Last: {last_error}")


def extract_json_from_text(text):
    """Robustly extract JSON from model response text."""
    text = text.strip()

    # Strip markdown code fences
    if "```json" in text:
        text = text.split("```json")[1].split("```")[0].strip()
    elif "```" in text:
        text = text.split("```")[1].split("```")[0].strip()

    # Find the first { and last }
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1:
        text = text[start:end + 1]

    return json.loads(text)


def load_floor_plans():
    if os.path.exists(FLOOR_PLANS_DB):
        try:
            with open(FLOOR_PLANS_DB, "r") as f:
                return json.load(f)
        except Exception:
            return {}
    return {}


def save_floor_plans(data):
    with open(FLOOR_PLANS_DB, "w") as f:
        json.dump(data, f, indent=2)


# ============================================================
# ROUTES
# ============================================================

@app.route("/api/health", methods=["GET"])
def health():
    try:
        api_key = get_api_key()
        key_ok = True
    except Exception:
        key_ok = False
        api_key = ""

    return jsonify({
        "status": "ok",
        "message": "Emergency Evacuation System Running",
        "active_model": GEMINI_MODELS[_active_model_idx],
        "available_models": GEMINI_MODELS,
        "api_key_configured": key_ok,
        "cache_enabled": True,
        "timestamp": datetime.now().isoformat()
    })


@app.route("/api/upload-floor-plan", methods=["POST"])
def upload_floor_plan():
    if "file" not in request.files:
        return jsonify({"error": "No file provided"}), 400

    file = request.files["file"]
    floor_name = request.form.get("floor_name", "Floor 1").strip()
    floor_number = request.form.get("floor_number", "1").strip()
    description = request.form.get("description", "").strip()

    if not file.filename:
        return jsonify({"error": "No file selected"}), 400

    allowed = {"png", "jpg", "jpeg", "gif", "webp"}
    ext = file.filename.rsplit(".", 1)[-1].lower() if "." in file.filename else ""
    if ext not in allowed:
        return jsonify({"error": f"File type not allowed. Supported: {', '.join(allowed)}"}), 400

    if not floor_name:
        return jsonify({"error": "Floor name is required"}), 400

    file_id = str(uuid.uuid4())
    filename = f"{file_id}.{ext}"
    filepath = os.path.join(UPLOAD_FOLDER, filename)
    file.save(filepath)
    logger.info(f"File saved: {filename}")

    with open(filepath, 'rb') as f:
        raw_image_data = f.read()

    cache_key = get_cache_key(file_id, raw_image_data)
    cached_analysis = get_cached_analysis(cache_key)

    if cached_analysis:
        analysis = cached_analysis
        model_used = "cache"
        logger.info(f"Using cached analysis for {file_id}")
    else:
        try:
            # Resize image for API efficiency
            img = Image.open(io.BytesIO(raw_image_data))
            if img.mode != 'RGB':
                img = img.convert('RGB')
            if img.size[0] > 1024 or img.size[1] > 1024:
                img.thumbnail((1024, 1024), Image.Resampling.LANCZOS)

            buf = io.BytesIO()
            img.save(buf, format="PNG")
            buf.seek(0)
            img_data = buf.read()

            analysis_prompt = """You are a building safety analyst. Analyze this floor plan image and identify all safety-relevant features.

Respond with ONLY valid JSON (no markdown, no extra text):
{
  "exits": [{"id": "exit1", "name": "Main Entrance", "location": "south wall center", "type": "main"}],
  "rooms": [{"id": "room1", "name": "Office 101", "location": "NW corner"}],
  "corridors": ["Main corridor running north-south through center"],
  "emergency_features": ["Fire extinguisher near stairwell", "Sprinkler system"],
  "layout_summary": "Two-sentence description of the overall floor layout and key features.",
  "zones": [{"id": "zone_A", "name": "North Zone", "description": "Administrative offices"}]
}

If you cannot clearly identify features, make reasonable assumptions based on what's visible. Always return valid JSON."""

            response_text, model_used = call_gemini_with_fallback(analysis_prompt, img_data)
            analysis = extract_json_from_text(response_text)
            cache_analysis(cache_key, analysis)
            logger.info(f"Analysis complete for {file_id} using {model_used}")

        except Exception as e:
            logger.error(f"Error analyzing floor plan: {str(e)}")
            # Clean up uploaded file on failure
            try:
                os.remove(filepath)
            except Exception:
                pass
            return jsonify({
                "success": False,
                "error": f"Failed to analyze floor plan: {str(e)}",
                "hint": "Check your Gemini API key quota at https://ai.dev/rate-limit"
            }), 500

    floor_plans = load_floor_plans()
    floor_plans[file_id] = {
        "id": file_id,
        "floor_name": floor_name,
        "floor_number": floor_number,
        "description": description,
        "filename": filename,
        "analysis": analysis,
        "uploaded_at": datetime.now().isoformat(),
        "model_used": model_used
    }
    save_floor_plans(floor_plans)

    return jsonify({
        "success": True,
        "floor_id": file_id,
        "floor_name": floor_name,
        "analysis": analysis,
        "model_used": model_used,
        "cached": cached_analysis is not None
    })


@app.route("/api/floor-plans", methods=["GET"])
def get_floor_plans():
    floor_plans = load_floor_plans()
    result = []
    for fid, fp in floor_plans.items():
        result.append({
            "id": fp["id"],
            "floor_name": fp["floor_name"],
            "floor_number": fp["floor_number"],
            "description": fp.get("description", ""),
            "filename": fp.get("filename", ""),
            "exits": fp["analysis"].get("exits", []),
            "rooms": fp["analysis"].get("rooms", []),
            "zones": fp["analysis"].get("zones", []),
            "corridors": fp["analysis"].get("corridors", []),
            "emergency_features": fp["analysis"].get("emergency_features", []),
            "layout_summary": fp["analysis"].get("layout_summary", ""),
            "uploaded_at": fp.get("uploaded_at", "")
        })

    def sort_key(x):
        try:
            return int(x.get("floor_number", "0"))
        except (ValueError, TypeError):
            return 0

    result.sort(key=sort_key)
    return jsonify(result)


@app.route("/api/floor-plan-image/<floor_id>", methods=["GET"])
def get_floor_plan_image(floor_id):
    floor_plans = load_floor_plans()
    if floor_id not in floor_plans:
        return jsonify({"error": "Floor plan not found"}), 404
    fp = floor_plans[floor_id]
    return send_from_directory(os.path.abspath(UPLOAD_FOLDER), fp["filename"])


@app.route("/api/get-evacuation-route", methods=["POST"])
def get_evacuation_route():
    data = request.get_json()
    if not data:
        return jsonify({"error": "Invalid request body"}), 400

    floor_id = data.get("floor_id")
    user_location = data.get("user_location", "unknown location").strip()
    danger_zone = data.get("danger_zone", "unknown zone").strip()
    danger_type = data.get("danger_type", "fire").strip()
    additional_info = data.get("additional_info", "").strip()

    if not floor_id:
        return jsonify({"error": "floor_id is required"}), 400

    floor_plans = load_floor_plans()
    if floor_id not in floor_plans:
        return jsonify({"error": "Floor plan not found"}), 404

    fp = floor_plans[floor_id]
    analysis = fp["analysis"]
    img_path = os.path.join(UPLOAD_FOLDER, fp["filename"])

    try:
        with open(img_path, 'rb') as f:
            raw_image_data = f.read()

        img = Image.open(io.BytesIO(raw_image_data))
        if img.mode != 'RGB':
            img = img.convert('RGB')
        buf = io.BytesIO()
        if img.size[0] > 800 or img.size[1] > 800:
            img.thumbnail((800, 800), Image.Resampling.LANCZOS)
        img.save(buf, format="PNG")
        buf.seek(0)
        img_data = buf.read()

        exits_list = ", ".join([f"{e.get('name','?')} ({e.get('location','?')})" for e in analysis.get("exits", [])])
        zones_list = ", ".join([z.get("name", "?") for z in analysis.get("zones", [])])
        rooms_list = ", ".join([f"{r.get('name','?')} ({r.get('location','?')})" for r in analysis.get("rooms", [])])
        corridors_list = "; ".join(analysis.get("corridors", []))
        additional_context = f"\nAdditional info: {additional_info}" if additional_info else ""

        prompt = f"""You are an expert life-safety & emergency evacuation coordinator inspecting the attached floor plan image.

EMERGENCY SITUATION:
- Incident Type: {danger_type.upper()}
- Danger / Blocked Area(s): {danger_zone}
- Person's Current Location: {user_location}
- Floor: {fp['floor_name']} (Floor {fp['floor_number']})
{additional_context}

KNOWN EXITS: {exits_list or "See floor plan"}
ROOMS: {rooms_list or "See floor plan"}
CORRIDORS: {corridors_list or "See floor plan"}
ZONES: {zones_list or "See floor plan"}

FLOOR LAYOUT SUMMARY:
{analysis.get('layout_summary', 'See floor plan image')}

CRITICAL SAFETY DECISION RULE (CHECK CONNECTIVITY ON THE FLOOR PLAN IMAGE CAREFULLY):
1. Trace every door/corridor leading from "{user_location}" toward all exits on the floor plan image.
2. Check if at least ONE safe exit path exists that does NOT pass through, touch, or enter "{danger_zone}" (or adjacent smoke/hazard zone).
3. IF there is ONLY ONE corridor/way out from "{user_location}" AND that route is blocked by or forces the occupant through "{danger_zone}" (OR if every reachable exit is blocked by "{danger_zone}"):
   - You MUST set "can_evacuate": false and "status": "SHELTER_IN_PLACE".
   - Do NOT tell the occupant to walk through the fire/danger!
   - Instruct the occupant clearly to STAY WHERE THEY ARE inside "{user_location}", seal the room against the hazard, and provide 5-7 concrete, actionable "shelter_in_place_measures" tailored to "{danger_type}".
4. Otherwise (when a safe path avoiding "{danger_zone}" exists):
   - Set "can_evacuate": true and "status": "EVACUATE".
   - Give exact, room-specific turn-by-turn steps tailored to "{user_location}" and avoiding "{danger_zone}".

Respond with ONLY valid JSON (no markdown fences):
{{
  "can_evacuate": true,
  "status": "EVACUATE",
  "blocked_reason": null,
  "primary_route": {{
    "steps": ["Step 1: Immediately...", "Step 2: Turn...", "Step 3: Proceed..."],
    "exit_used": "Safe Exit name (or 'NONE — SHELTER IN PLACE' when trapped)",
    "estimated_time": "X minutes (or 'Stay Put' when trapped)",
    "distance": "approx X meters (or '0m' when trapped)"
  }},
  "alternate_route": {{
    "steps": ["Step 1: ...", "Step 2: ..."],
    "exit_used": "Alternate exit name (empty steps [] when trapped)",
    "estimated_time": "X minutes",
    "distance": "approx X meters"
  }},
  "shelter_in_place_measures": [
    "Keep the door closed and feel it with the back of your hand before ever touching the handle.",
    "Seal gaps around doors and air vents with wet towels, clothing, or duct tape.",
    "Turn off any AC, heater, or ventilation fans to stop smoke circulation.",
    "Stay low to the floor where the air is cleaner if smoke enters.",
    "Move toward an exterior window (do not jump), signal rescuers with a flashlight or bright cloth, and call emergency services with your exact room location."
  ],
  "danger_zone_assessment": "Clear assessment of the hazard at {danger_zone}, whether exits from {user_location} remain passable or cut off, and why.",
  "zones_to_avoid": ["{danger_zone}"],
  "safety_tips": [
    "Stay low to avoid smoke",
    "Do not use elevators",
    "Close doors behind you",
    "Follow emergency responder instructions"
  ],
  "assembly_point": "Designated safe assembly area (or 'Remain sealed inside {user_location} until rescued by responders' if trapped)",
  "urgency_level": "CRITICAL",
  "voice_announcement": "Clear spoken announcement matching EVACUATE or STAY WHERE YOU ARE / SHELTER IN PLACE status."
}}"""

        response_text, model_used = call_gemini_with_fallback(prompt, img_data)
        route = extract_json_from_text(response_text)

        # Normalize trapped / shelter-in-place flags deterministically
        can_evac = route.get("can_evacuate")
        status_str = str(route.get("status", "")).upper()
        if can_evac is False or "SHELTER" in status_str or "TRAPPED" in status_str or "STAY" in status_str:
            route["can_evacuate"] = False
            route["status"] = "SHELTER_IN_PLACE"
            if not route.get("shelter_in_place_measures"):
                route["shelter_in_place_measures"] = [
                    f"STAY INSIDE {user_location} — the only exit path crosses {danger_zone}.",
                    "Keep all doors closed; place wet towels or clothing tightly along door cracks and vents.",
                    "Shut off HVAC, fans, or air conditioning immediately.",
                    "Stay low below any smoke layer and breathe through a damp cloth if needed.",
                    "Signal rescuers from a window using a phone flashlight or bright cloth and call 100 / 112 with your exact room number.",
                ]
        else:
            route["can_evacuate"] = True
            route["status"] = "EVACUATE"

    except FileNotFoundError:
        return jsonify({
            "success": False,
            "error": "Floor plan image file not found. Please re-upload the floor plan."
        }), 500
    except Exception as e:
        logger.error(f"Error getting evacuation route: {str(e)}")
        return jsonify({
            "success": False,
            "error": f"Failed to generate route: {str(e)}",
            "hint": "Check your Gemini API key quota at https://ai.dev/rate-limit"
        }), 500

    return jsonify({
        "success": True,
        "floor_name": fp["floor_name"],
        "route": route,
        "model_used": model_used,
        "timestamp": datetime.now().isoformat()
    })


@app.route("/api/delete-floor-plan/<floor_id>", methods=["DELETE"])
def delete_floor_plan(floor_id):
    floor_plans = load_floor_plans()
    if floor_id not in floor_plans:
        return jsonify({"error": "Not found"}), 404

    fp = floor_plans[floor_id]
    try:
        file_path = os.path.join(UPLOAD_FOLDER, fp["filename"])
        if os.path.exists(file_path):
            os.remove(file_path)
    except Exception as e:
        logger.warning(f"Could not delete file: {e}")

    del floor_plans[floor_id]
    save_floor_plans(floor_plans)
    return jsonify({"success": True, "message": "Floor plan deleted successfully"})


# ============================================================
# STARTUP
# ============================================================
if __name__ == "__main__":
    import sys
    # Force UTF-8 output on Windows to support special characters
    if sys.stdout.encoding != 'utf-8':
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')

    print("=" * 70)
    print("SAFEEXIT -- EMERGENCY EVACUATION SYSTEM")
    print("=" * 70)
    print(f"Server:       http://localhost:5000")
    print(f"Model chain:  {' -> '.join(GEMINI_MODELS[:3])} ...")
    print(f"Cache TTL:    {CACHE_DURATION}")
    print(f"Max retries:  {MAX_RETRIES} per model")
    print("-" * 70)

    try:
        api_key = get_api_key()
        print(f"[OK] GEMINI_API_KEY found: {api_key}")
    except Exception as e:
        print(f"[ERROR] {e}")
        print("\nCreate a .env file with: GEMINI_API_KEY=your_key_here")
        print("Get API key: https://aistudio.google.com/app/apikey")
        print("=" * 70)
        exit(1)

    try:
        from google import genai
        print("[OK] Using new google-genai SDK")
    except ImportError:
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            import google.generativeai
        print("[WARN] Using legacy google-generativeai SDK")

    print("=" * 70)
    print("Starting server...")
    print("=" * 70)

    app.run(debug=True, host="0.0.0.0", port=5000)