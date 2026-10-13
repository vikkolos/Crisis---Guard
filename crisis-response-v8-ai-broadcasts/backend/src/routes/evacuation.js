/**
 * CrisisGuard Evacuation API v5 — Gemini Vision + Pixel-Accurate A* Pathfinding
 *
 * Blueprint analysis uses Google Gemini (gemini-2.0-flash) Vision:
 *   Pass 1 — free-form floor plan description (reliable for ANY complexity)
 *   Pass 2 — structured JSON extraction from the description (no image needed)
 *   Pass 3 — JSON repair if parse fails
 *
 * Pathfinding uses the Python spatial_analyzer.py (pure A*, no AI):
 *   • Builds pixel walkability grid from image
 *   • Finds door-proxy entry points from room bboxes
 *   • A* 8-directional on grid
 *   • String-pull + Douglas-Peucker smoothing
 *   • Draws path, room marker, exit marker, arrows on original image (PIL)
 *
 * Turn-by-turn step narration also uses Gemini.
 *
 * Routes:
 *   POST /analyze-blueprint   — Gemini two-pass → spatialData
 *   POST /pathfind            — Python A* → overlayImageB64 + steps
 *   POST /route               — legacy zone-based fallback
 *   POST /room-route          — legacy → proxies to /pathfind
 */

const express   = require('express');
const router    = express.Router();
const { spawn } = require('child_process');
const path      = require('path');
const { authMiddleware } = require('../middleware/auth');

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
const ANALYZER_PY = path.join(__dirname, '..', 'spatial_analyzer.py');

/* ─── Model fallback chain — tries each until one works ──────────────────── */
const GEMINI_MODELS = [
  'gemini-2.0-flash',
  'gemini-2.5-flash',
  'gemini-1.5-flash',
  'gemini-2.0-flash-lite',
  'gemini-2.5-pro',
];
const MAX_RETRIES = 2;

/* ─── API key helpers ────────────────────────────────────────────────────── */
function geminiKey() {
  const k = process.env.GEMINI_API_KEY;
  return k && k !== 'your_gemini_api_key_here' ? k : null;
}

/* ─── Gemini call with automatic model fallback ──────────────────────────── */
async function callGemini(parts, maxTokens) {
  const key = geminiKey();
  if (!key) throw new Error('GEMINI_API_KEY not set');

  let lastError = null;

  for (const model of GEMINI_MODELS) {
    const url = GEMINI_API_BASE + model + ':generateContent?key=' + key;
    const body = {
      contents: [{ parts }],
      safetySettings: [
        { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" }
      ],
      generationConfig: {
        maxOutputTokens: maxTokens || 4096,
        temperature:     0.1,
        responseMimeType: 'application/json',
      },
    };

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        const res = await fetch(url, {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify(body),
        });

        const rawText = await res.text();
        if (res.ok) {
          const data = JSON.parse(rawText);
          const candidate = data?.candidates?.[0];
          const text = candidate?.content?.parts?.[0]?.text || '';
          if (text) {
            console.log(`[Gemini] Success with ${model}`);
            return text.trim();
          } else if (candidate?.finishReason === 'SAFETY') {
             throw new Error('Gemini safety block triggered');
          }
        }
        
        const errText = rawText;
        const errLower = errText.toLowerCase();
        const isQuota = res.status === 429 || errLower.includes('quota') || errLower.includes('rate limit') || errLower.includes('resource_exhausted');
        const isNotFound = res.status === 404 || errLower.includes('not found') || errLower.includes('does not exist');

        lastError = new Error(`${model}: ${res.status} ${errText.slice(0, 200)}`);

        if (isNotFound) {
          console.warn(`[Gemini] ${model} not available, trying next`);
          break; // next model
        }

        if (isQuota && attempt < MAX_RETRIES - 1) {
          const delay = 2000 * (attempt + 1);
          console.log(`[Gemini] ${model} rate-limited, waiting ${delay}ms…`);
          await new Promise(r => setTimeout(r, delay));
          continue; // retry same model
        }

        if (isQuota) {
          console.warn(`[Gemini] ${model} quota exhausted, trying next model`);
          break; // next model
        }

        // Other error — retry once then move on
        if (attempt < MAX_RETRIES - 1) continue;
        break;

      } catch (fetchErr) {
        lastError = fetchErr;
        if (attempt < MAX_RETRIES - 1) continue;
        break;
      }
    }
  }

  throw new Error('All Gemini models failed. Last: ' + (lastError?.message || 'unknown'));
}

/* ─── Robust JSON extractor ──────────────────────────────────────────────── */
function extractJSON(raw) {
  const text  = raw.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  const start = text.indexOf('{');
  const end   = text.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('No JSON object found in response');
  return JSON.parse(text.slice(start, end + 1));
}

function normalizeRoom(r) {
  if (r == null) return '';
  return String(r).trim().replace(/^room\s*/i, '').replace(/\s+/g, '').toLowerCase();
}

/* ─── Python spatial analyzer ────────────────────────────────────────────── */
function runSpatialAnalyzer(payload) {
  return new Promise((resolve, reject) => {
    const proc = spawn('python3', [ANALYZER_PY], { timeout: 120000 });
    let stdout = '', stderr = '';
    proc.stdout.on('data', c => { stdout += c; });
    proc.stderr.on('data', c => { stderr += c; });
    proc.on('close', code => {
      if (code !== 0) return reject(new Error('Analyzer exit ' + code + ': ' + stderr.slice(0, 400)));
      try { resolve(JSON.parse(stdout)); }
      catch (e) { reject(new Error('Analyzer JSON parse failed: ' + stdout.slice(0, 200))); }
    });
    proc.on('error', err => reject(new Error('Analyzer spawn error: ' + err.message)));
    proc.stdin.write(JSON.stringify(payload));
    proc.stdin.end();
  });
}

/* ═══════════════════════════════════════════════════════════════════════════
   POST /api/evacuation/analyze-blueprint
   Body: { imageBase64, mediaType }
   Uses Gemini Vision two-pass for reliable analysis of simple AND complex plans
══════════════════════════════════════════════════════════════════════════════ */
router.post('/analyze-blueprint', authMiddleware, async (req, res) => {
  if (!['admin', 'dispatcher'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Admins/dispatchers only' });
  }

  const { imageBase64, mediaType = 'image/png' } = req.body;
  if (!imageBase64) return res.status(400).json({ error: 'imageBase64 required' });

  const key = geminiKey();
  if (!key) {
    console.warn('[Blueprint] No Gemini key — returning demo blueprint');
    return res.json(demoBlueprintFallback());
  }

  try {
    /* ── PASS 1: Free-form visual description via Gemini Vision ─────────────
       We ask for description only — no JSON yet. This is the most reliable
       way to handle complex/dense blueprints. Gemini reads the image fully
       before we ask for structured extraction. */
    console.log('[Blueprint] Pass 1: Gemini visual description...');

    const descriptionText = await callGemini([
      {
        inlineData: { mimeType: mediaType, data: imageBase64 },
      },
      {
        text:
          'You are a building safety engineer analyzing a floor plan image for emergency evacuation AI pathfinding.\n\n' +
          'Study this image very carefully. Describe EVERYTHING you see:\n\n' +
          '1. BUILDING TYPE: What kind of facility is this? (hotel, hospital, office, school, warehouse, etc.)\n' +
          '2. IMAGE DIMENSIONS: Estimate the pixel dimensions of the image (e.g. "approximately 1400 x 1000 pixels")\n' +
          '3. COORDINATE SYSTEM: Top-left corner is (0,0). X increases rightward, Y increases downward.\n' +
          '4. ALL ROOMS: For every room visible:\n' +
          '   - The EXACT room number/label as it appears in the image\n' +
          '   - CENTER pixel position (x, y)\n' +
          '   - Bounding box pixel coordinates [x1, y1, x2, y2] (left, top, right, bottom)\n' +
          '   - Which floor (if multi-floor plan)\n' +
          '5. ALL CORRIDORS AND HALLWAYS: Describe their pixel bounds and which rooms they connect\n' +
          '6. ALL EXITS: For every single exit (emergency exits, main entrance, fire doors, stairwells, back doors):\n' +
          '   - Descriptive label (e.g. "Main Lobby Exit", "Fire Exit North", "Emergency Stairwell A")\n' +
          '   - CENTER pixel position\n' +
          '   - Bounding box pixel coordinates\n' +
          '   - Which floor it serves\n' +
          '7. WALLS: Approximate color (dark gray, black, blue, etc.) and thickness in pixels\n' +
          '8. DANGER ZONES: Any kitchen, boiler room, electrical room, server room, or dead-end corridor\n' +
          '9. OVERALL LAYOUT: How do corridors connect rooms to exits? Describe the general flow.\n\n' +
          'Be VERY specific with pixel coordinates. Every room and exit needs accurate center pixel and bbox.\n' +
          'If room numbers are not visible, invent logical labels (e.g. "Office A", "Conference Room 1").',
      },
    ], 3000);

    console.log('[Blueprint] Pass 1 done. Pass 2: extracting structure...');

    /* ── PASS 2: Structured JSON from description (text only, no image) ─────
       By separating description from extraction, we avoid asking Gemini to
       simultaneously see the image AND format perfect JSON — which is where
       complex blueprints used to fail. */
    const extractPrompt =
      'You are converting a building floor plan description into structured JSON for an AI evacuation pathfinding system.\n\n' +
      'FLOOR PLAN DESCRIPTION:\n' +
      descriptionText + '\n\n' +
      'Convert the description into this EXACT JSON structure. Rules:\n' +
      '- rooms[]: every room. id = "room_101" etc, roomNumber = exact visible text, cx/cy = center pixel, bbox = [x1,y1,x2,y2]\n' +
      '- exits[]: every exit. id = "exit_1" etc, label = descriptive name, cx/cy = center pixel, bbox = [x1,y1,x2,y2]\n' +
      '- paths[]: for EACH room, a direct pixel path to its nearest exit as waypoints\n' +
      '  Each path: { from: room_id, to: exit_id, waypoints: [[x,y],[x,y],...] }\n' +
      '  Waypoints should follow corridors — no cutting through walls\n' +
      '- roomToExit: object mapping roomNumber string to nearest exit id\n' +
      '- rooms_list: flat array of all roomNumber strings (e.g. ["101","102","201"])\n' +
      '- dangerZones[]: high-risk areas. Each: { id, label, cx, cy, reason }\n' +
      '- floorCount: integer\n' +
      '- buildingType: string\n' +
      '- imageWidthEstimate: integer (pixels)\n' +
      '- imageHeightEstimate: integer (pixels)\n' +
      '- wallThicknessPx: integer\n' +
      '- summary: 2-sentence summary of the facility and evacuation layout\n\n' +
      'CRITICAL: Respond ONLY with the JSON object. Start your response with { and end with }.\n' +
      'No markdown, no backticks, no explanation text before or after.\n\n' +
      'Example skeleton (fill with REAL data from the description above):\n' +
      '{"rooms":[{"id":"room_101","roomNumber":"101","cx":245,"cy":180,"bbox":[160,120,330,250],"floor":1}],' +
      '"exits":[{"id":"exit_1","label":"Main Lobby Exit","cx":620,"cy":820,"bbox":[560,800,680,840],"floor":1}],' +
      '"paths":[{"from":"room_101","to":"exit_1","waypoints":[[245,180],[245,400],[500,400],[620,820]]}],' +
      '"roomToExit":{"101":"exit_1"},' +
      '"rooms_list":["101","102"],' +
      '"dangerZones":[],' +
      '"floorCount":1,"buildingType":"hotel",' +
      '"imageWidthEstimate":1200,"imageHeightEstimate":900,' +
      '"wallThicknessPx":4,"summary":"Single floor hotel. Two exits on south and east walls."}';

    let spatialRaw = await callGemini([{ text: extractPrompt }], 6000);

    let spatialData;
    try {
      spatialData = extractJSON(spatialRaw);
    } catch (parseErr) {
      /* ── PASS 3: Repair — ask Gemini to fix its own malformed output ──── */
      console.warn('[Blueprint] JSON parse failed, repair pass...', parseErr.message);
      const repairPrompt =
        'The following text was supposed to be a JSON object but could not be parsed.\n' +
        'Fix it so it is valid JSON. Output ONLY the corrected JSON. Start with { end with }.\n\n' +
        'BROKEN TEXT:\n' + spatialRaw.slice(0, 3000);
      const repaired = await callGemini([{ text: repairPrompt }], 4000);
      spatialData = extractJSON(repaired);
    }

    /* ── Validate and patch missing fields ───────────────────────────────── */
    if (!spatialData.rooms)       spatialData.rooms       = [];
    if (!spatialData.exits)       spatialData.exits       = [{ id: 'exit_1', label: 'Nearest Exit', cx: 100, cy: 100, bbox: [80, 80, 120, 120], floor: 1 }];
    if (!spatialData.paths)       spatialData.paths       = [];
    if (!spatialData.dangerZones) spatialData.dangerZones = [];
    if (!spatialData.roomToExit)  spatialData.roomToExit  = {};
    if (!spatialData.rooms_list)  spatialData.rooms_list  = spatialData.rooms.map(r => String(r.roomNumber || ''));

    console.log('[Blueprint] Gemini extracted: ' + spatialData.rooms.length + ' rooms, ' + spatialData.exits.length + ' exits');

    const blueprint = buildCompatBlueprint(spatialData, imageBase64, mediaType);
    return res.json(blueprint);

  } catch (err) {
    console.error('[Blueprint] Error:', err.message);
    return res.status(500).json({ error: err.message || 'Blueprint analysis failed' });
  }
});

/* ─── Build backward-compatible blueprint object ─────────────────────────── */
function buildCompatBlueprint(spatialData, imageBase64, mediaType) {
  const rooms = spatialData.rooms || [];
  const exits = spatialData.exits || [];

  const floors = [...new Set(rooms.map(r => r.floor || 1))].sort();
  const zones  = floors.map(fl => {
    const flRooms = rooms.filter(r => (r.floor || 1) === fl);
    return {
      id:            'zone_floor_' + fl,
      label:         'Floor ' + fl + ' — ' + flRooms.length + ' rooms',
      floor:         fl,
      nearestExit:   exits[0]?.id || null,
      secondaryExit: exits[1]?.id || null,
      dangerLevel:   'low',
      rooms:         flRooms.map(r => normalizeRoom(r.roomNumber)),
    };
  });

  const roomToZone = {};
  const roomToExit = {};
  for (const zone of zones) {
    for (const rn of zone.rooms) {
      roomToZone[rn] = zone.id;
      roomToExit[rn] = zone.nearestExit;
    }
  }
  // Override with Gemini's more precise roomToExit mapping
  for (const [rn, exitId] of Object.entries(spatialData.roomToExit || {})) {
    roomToExit[normalizeRoom(rn)] = exitId;
  }

  const exitNodes = exits.map(e => ({
    id:        e.id,
    label:     e.label,
    direction: e.direction || 'nearby',
    floor:     e.floor || 1,
    notes:     e.notes || '',
    x:         e.cx,
    y:         e.cy,
  }));

  return {
    exits:       exitNodes,
    zones,
    paths:       [],
    rooms:       spatialData.rooms_list || rooms.map(r => normalizeRoom(r.roomNumber)),
    roomToExit,
    roomToZone,
    dangerZones: (spatialData.dangerZones || []).map(dz => ({
      id:     dz.id || 'dz_' + Math.random().toString(36).slice(2, 6),
      label:  dz.label,
      reason: dz.reason || '',
    })),
    floorCount:  spatialData.floorCount  || 1,
    buildingType:spatialData.buildingType || 'facility',
    summary:     spatialData.summary || (exits.length + ' exits · ' + rooms.length + ' rooms'),
    spatialData: {
      rooms,
      exits,
      paths:              spatialData.paths || [],
      imageBase64,
      mediaType,
      wallThicknessPx:    spatialData.wallThicknessPx    || 4,
      imageWidthEstimate: spatialData.imageWidthEstimate  || null,
      imageHeightEstimate:spatialData.imageHeightEstimate || null,
    },
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   POST /api/evacuation/pathfind
   Body: { roomNumber, blueprint, dangerZones, incidentLocation }
   → Python A* → overlayImageB64 with path drawn on blueprint
══════════════════════════════════════════════════════════════════════════════ */
router.post('/pathfind', authMiddleware, async (req, res) => {
  const { roomNumber, blueprint = {}, dangerZones = [], incidentLocation } = req.body;
  if (!roomNumber) return res.status(400).json({ error: 'roomNumber required' });

  const sd = blueprint.spatialData;
  if (!sd?.rooms?.length || !sd?.imageBase64) {
    return res.status(400).json({ error: 'Blueprint has no spatial data — re-analyze the blueprint first.' });
  }

  const normRoom = normalizeRoom(roomNumber);
  const srcRoom  = sd.rooms.find(r => normalizeRoom(r.roomNumber) === normRoom);

  if (!srcRoom) {
    const known = sd.rooms.map(r => normalizeRoom(r.roomNumber));
    return res.json({
      notInBlueprint: true,
      roomNumber,
      knownRooms:     known,
      message:        'Room ' + roomNumber + ' not found in blueprint. ' + known.length + ' rooms mapped: ' + known.slice(0, 8).join(', ') + (known.length > 8 ? '…' : '') + '.',
    });
  }

  const allDanger     = [...dangerZones, ...(blueprint.dangerZones || [])];
  const blockedLabels = allDanger.map(d => (d.label || String(d)).toLowerCase());
  const blockedIds    = sd.exits
    .filter(e => blockedLabels.some(bl =>
      bl.split(' ').some(w => w.length > 3 && e.label.toLowerCase().includes(w))
    ))
    .map(e => e.id);

  try {
    const result = await runSpatialAnalyzer({
      imageBase64:    sd.imageBase64,
      mediaType:      sd.mediaType || 'image/png',
      rooms:          sd.rooms,
      exits:          sd.exits,
      targetRoomId:   srcRoom.id,
      targetExitId:   null,
      blockedIds,
      gridResolution: 4,
    });

    if (!result.success) {
      return res.status(422).json({
        error:      result.error,
        suggestion: 'Ensure rooms and exits are connected by light-coloured corridors. Dark pixels are walls.',
      });
    }

    const steps = await generateStepsGemini(
      result.pathSmoothed,
      result.exitLabel,
      roomNumber,
      allDanger,
      sd,
    );

    return res.json({
      exitLabel:       result.exitLabel,
      exitId:          result.exitId,
      roomNumber,
      totalDistPx:     result.totalDistPx,
      totalDistM:      result.totalDistM,
      pathSmoothed:    result.pathSmoothed,
      overlayImageB64: result.overlayImageB64,
      walkGridB64:     result.walkGridB64,
      steps,
      source:          'astar+gemini',
      reason:          'A* pixel pathfinding · ' + result.pathNodeCount + ' nodes · ~' + result.totalDistM + 'm',
      blockedCount:    blockedIds.length,
    });

  } catch (err) {
    console.error('[Pathfind] Error:', err.message);
    return res.status(500).json({ error: 'Pathfinding failed: ' + err.message });
  }
});

/* ─── Generate turn-by-turn steps via Gemini ─────────────────────────────── */
async function generateStepsGemini(pathPx, exitLabel, roomNumber, dangerAreas, sd) {
  const key = geminiKey();

  // Describe path segments from waypoints
  const segments = (pathPx || []).slice(1).map((pt, i) => {
    const prev = pathPx[i];
    const dx = pt[0] - prev[0];
    const dy = pt[1] - prev[1];
    const dist = Math.round(Math.hypot(dx, dy) * 0.05);
    const dir = Math.abs(dx) > Math.abs(dy)
      ? (dx > 0 ? 'right' : 'left')
      : (dy > 0 ? 'downward' : 'upward');
    return 'Move ' + dir + ' ~' + dist + 'm';
  });

  if (!key) {
    return defaultSteps(exitLabel, segments);
  }

  const dangerDesc = dangerAreas.length
    ? '\nHazards to avoid: ' + dangerAreas.map(d => d.label || d).join(', ')
    : '';

  const prompt =
    'A guest in Room ' + roomNumber + ' must evacuate to "' + exitLabel + '".\n' +
    'The computed pixel path has ' + (pathPx || []).length + ' waypoints.\n' +
    'Path segments (approximate):\n' + segments.join('\n') + dangerDesc + '\n\n' +
    'Write 4-6 calm, clear evacuation instructions.\n' +
    'Rules:\n' +
    '- instruction: 5-7 words max (e.g. "Turn left at the corridor")\n' +
    '- detail: 10-15 words max (landmarks, safety notes)\n' +
    '- distance: approximate in metres (e.g. "~20m") or null\n' +
    '- warning: only mention hazards from the list above, otherwise null\n' +
    '- Start first step with "Exit your room door"\n' +
    '- End last step with reaching ' + exitLabel + ' and moving to assembly point\n\n' +
    'Respond ONLY with valid JSON. Start with { end with }.\n' +
    '{"steps":[{"instruction":"Exit your room door","detail":"Step into the corridor and turn left","distance":null,"warning":null}]}';

  try {
    const raw    = await callGemini([{ text: prompt }], 1000);
    const parsed = extractJSON(raw);
    return parsed.steps || defaultSteps(exitLabel, segments);
  } catch (e) {
    console.error('[Steps] Gemini step generation failed:', e.message);
    return defaultSteps(exitLabel, segments);
  }
}

function defaultSteps(exitLabel, segments) {
  const steps = [
    { instruction: 'Exit your room door',   detail: 'Step into the corridor carefully',                         distance: null,   warning: null },
    { instruction: 'Follow the path shown', detail: 'The red line on your map shows the safe corridor route',   distance: null,   warning: null },
  ];
  if (segments.length > 1) {
    steps.push({ instruction: 'Continue along corridor', detail: segments[1] || 'Follow the corridor', distance: null, warning: null });
  }
  steps.push({ instruction: 'Do not use elevators', detail: 'Always use stairs during any emergency', distance: null, warning: 'Elevators are unsafe in emergencies' });
  steps.push({ instruction: 'Exit the building',     detail: 'You have reached ' + (exitLabel || 'the exit'),   distance: null,   warning: null });
  steps.push({ instruction: 'Go to assembly point',  detail: 'Move 50m+ away from building and wait for staff', distance: '50m+', warning: null });
  return steps;
}

/* ═══════════════════════════════════════════════════════════════════════════
   POST /api/evacuation/route  (legacy zone-based)
══════════════════════════════════════════════════════════════════════════════ */
router.post('/route', authMiddleware, async (req, res) => {
  const { zone, exits = [], blueprint = {} } = req.body;
  if (!zone) return res.status(400).json({ error: 'zone required' });
  const prePath = blueprint.paths?.find(p => p.from === zone.id);
  if (prePath?.steps?.length > 0) {
    const nearestExit = exits.find(e => e.id === (zone.nearestExit || prePath.to)) || exits[0];
    return res.json({ exitLabel: nearestExit?.label || 'Nearest Exit', reason: 'Pre-mapped route', steps: prePath.steps, source: 'blueprint' });
  }
  return res.json(fallbackRoute(zone, exits));
});

/* ═══════════════════════════════════════════════════════════════════════════
   POST /api/evacuation/room-route  (proxies to /pathfind if spatialData exists)
══════════════════════════════════════════════════════════════════════════════ */
router.post('/room-route', authMiddleware, async (req, res) => {
  const { roomNumber, blueprint = {}, dangerZones = [] } = req.body;
  if (!roomNumber) return res.status(400).json({ error: 'roomNumber required' });

  if (blueprint.spatialData?.rooms?.length && blueprint.spatialData?.imageBase64) {
    const sd       = blueprint.spatialData;
    const normRoom = normalizeRoom(roomNumber);
    const srcRoom  = sd.rooms.find(r => normalizeRoom(r.roomNumber) === normRoom);

    if (!srcRoom) {
      const known = sd.rooms.map(r => normalizeRoom(r.roomNumber));
      return res.json({ notInBlueprint: true, roomNumber, knownRooms: known,
        message: 'Room ' + roomNumber + ' not in blueprint. ' + known.length + ' rooms: ' + known.slice(0, 8).join(', ') + '.' });
    }

    const allDanger     = [...dangerZones, ...(blueprint.dangerZones || [])];
    const blockedLabels = allDanger.map(d => (d.label || String(d)).toLowerCase());
    const blockedIds    = sd.exits.filter(e =>
      blockedLabels.some(bl => bl.split(' ').some(w => w.length > 3 && e.label.toLowerCase().includes(w)))
    ).map(e => e.id);

    try {
      const result = await runSpatialAnalyzer({
        imageBase64: sd.imageBase64, mediaType: sd.mediaType || 'image/png',
        rooms: sd.rooms, exits: sd.exits,
        targetRoomId: srcRoom.id, targetExitId: null,
        blockedIds, gridResolution: 4,
      });
      if (!result.success) return res.status(422).json({ error: result.error });
      const steps = await generateStepsGemini(result.pathSmoothed, result.exitLabel, roomNumber, allDanger, sd);
      return res.json({
        exitLabel: result.exitLabel, exitId: result.exitId, roomNumber,
        totalDistM: result.totalDistM, pathSmoothed: result.pathSmoothed,
        overlayImageB64: result.overlayImageB64, walkGridB64: result.walkGridB64,
        steps, source: 'astar+gemini', reason: 'A* · ~' + result.totalDistM + 'm',
      });
    } catch (err) {
      return res.status(500).json({ error: 'Pathfinding error: ' + err.message });
    }
  }

  // Pure text fallback
  const normRoom   = normalizeRoom(roomNumber);
  const knownRooms = (blueprint.rooms || []).map(r => normalizeRoom(r));
  if (!knownRooms.includes(normRoom) && knownRooms.length > 0) {
    return res.json({ notInBlueprint: true, roomNumber, knownRooms,
      message: 'Room ' + roomNumber + ' not found. ' + knownRooms.length + ' rooms mapped.' });
  }
  const zone    = blueprint.zones?.find(z => z.id === blueprint.roomToZone?.[normRoom]);
  const prePath = blueprint.paths?.find(p => p.from === zone?.id);
  if (prePath?.steps?.length > 0) {
    const exit = blueprint.exits?.find(e => e.id === blueprint.roomToExit?.[normRoom]) || blueprint.exits?.[0];
    return res.json({ exitLabel: exit?.label || 'Nearest Exit', roomNumber, reason: 'Pre-mapped', steps: prePath.steps, source: 'blueprint' });
  }
  return res.json(fallbackRoute(zone || { label: 'Room ' + roomNumber }, blueprint.exits || []));
});

/* ─── Helpers ────────────────────────────────────────────────────────────── */
function fallbackRoute(zone, exits) {
  const exit = exits?.[0];
  return {
    exitLabel: exit?.label || 'Nearest Exit',
    reason:    'Follow building signage',
    source:    'fallback',
    steps: [
      { instruction: 'Stay calm',           detail: 'Breathe and assess your surroundings',            distance: null,   warning: null },
      { instruction: 'Check door first',    detail: 'Touch door — if hot, do NOT open it',             distance: null,   warning: 'Hot door = fire on other side' },
      { instruction: 'Follow exit signs',   detail: 'Look for illuminated green EXIT signs',            distance: null,   warning: null },
      { instruction: 'Use stairs only',     detail: 'Do NOT use elevators during emergencies',          distance: null,   warning: 'Elevators unsafe in emergencies' },
      { instruction: 'Exit the building',   detail: 'Head to ' + (exit ? exit.label : 'nearest exit'), distance: null,   warning: null },
      { instruction: 'Assembly point',      detail: 'Move 50m+ from building, wait for staff',         distance: '50m+', warning: null },
    ],
  };
}

function demoBlueprintFallback() {
  return {
    exits: [
      { id: 'exit_main',  label: 'Main Lobby Exit',       direction: 'south', floor: 1,     notes: 'Primary exit — ground floor' },
      { id: 'exit_stair', label: 'Emergency Stairwell A', direction: 'east',  floor: 'all', notes: 'Serves all floors, do not use elevator' },
    ],
    zones: [
      { id: 'zone_1', label: 'Floor 1', floor: 1, nearestExit: 'exit_main',  secondaryExit: 'exit_stair', dangerLevel: 'low' },
      { id: 'zone_2', label: 'Floor 2', floor: 2, nearestExit: 'exit_stair', secondaryExit: 'exit_main',  dangerLevel: 'low' },
    ],
    paths: [], rooms: ['101','102','201','202'],
    roomToExit: { '101': 'exit_main', '102': 'exit_main', '201': 'exit_stair', '202': 'exit_stair' },
    roomToZone: { '101': 'zone_1',    '102': 'zone_1',    '201': 'zone_2',     '202': 'zone_2' },
    dangerZones: [], floorCount: 2, buildingType: 'demo',
    summary: 'Demo blueprint. Add GEMINI_API_KEY to .env and upload a real floor plan for pixel-accurate A* pathfinding.',
    spatialData: null,
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   POST /api/evacuation/guest-instructions
   Personalized evacuation instructions for a specific guest room.

   Strategy (in order):
     1. If floorPlanAnalysis.id is present → proxy to Flask evacuation service
        (POST /api/get-evacuation-route) which has the actual blueprint image
        on disk and runs a full Gemini vision analysis.
     2. If no floor plan → fall back to Claude/Gemini text-only instructions.
     3. Final fallback → generic hardcoded instructions.

   Body: {
     roomNumber: "101",
     emergencyType: "fire",
     emergencyLocation: "East Wing, Floor 2",
     broadcastTitle: "Fire Alert — East Wing",
     broadcastMessage: "Fire detected in kitchen area",
     floorPlanAnalysis: { id: "...", exits: [...], layout_summary: "..." } | null
   }
══════════════════════════════════════════════════════════════════════════════ */
router.post('/guest-instructions', authMiddleware, async (req, res) => {
  const {
    roomNumber,
    emergencyType    = 'emergency',
    emergencyLocation = 'unknown location',
    broadcastTitle   = 'Emergency Alert',
    broadcastMessage = '',
    floorPlanAnalysis = null,
  } = req.body;

  if (!roomNumber) return res.status(400).json({ error: 'roomNumber is required' });

  /* ── 1. Proxy to Flask evacuation service when a real floor plan exists ─── */
  const floorId = floorPlanAnalysis?.id;
  if (floorId) {
    try {
      const flaskBase = process.env.EVACUATION_SERVICE_URL || 'http://localhost:5000';
      const flaskRes  = await fetch(`${flaskBase}/api/get-evacuation-route`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          floor_id:        floorId,
          user_location:   `Room ${roomNumber}`,
          danger_zone:     emergencyLocation,
          danger_type:     emergencyType,
          additional_info: broadcastMessage || broadcastTitle || '',
        }),
        signal: AbortSignal.timeout(60000),
      });

      if (flaskRes.ok) {
        const flaskData = await flaskRes.json();
        if (flaskData.success && flaskData.route) {
          const r = flaskData.route;

          // Map Flask response shape → the UI shape this route has always returned
          const mapSteps = (rawSteps = []) =>
            rawSteps.map((s, i) => {
              const colonIdx = s.indexOf(':');
              const action   = colonIdx > -1
                ? s.slice(0, colonIdx).replace(/^Step\s*\d+[:\s]*/i, '').trim()
                : `Step ${i + 1}`;
              const detail   = colonIdx > -1 ? s.slice(colonIdx + 1).trim() : s;
              return { step: i + 1, action: action || `Step ${i + 1}`, detail, warning: null };
            });

          const urgencyMap = { HIGH: 'high', CRITICAL: 'critical', MEDIUM: 'medium', LOW: 'medium' };
          const urgency    = urgencyMap[(r.urgency_level || 'HIGH').toUpperCase()] || 'high';

          const doNotSteps = (r.safety_tips || []).filter(t => /do not|don't|avoid|never/i.test(t));
          const specialTips = (r.safety_tips || []).filter(t => !/do not|don't|avoid|never/i.test(t));

          const instructions = {
            summary:        r.danger_zone_assessment || `Evacuate from Room ${roomNumber} immediately.`,
            urgency,
            primaryRoute: {
              exitName: r.primary_route?.exit_used || 'Nearest Exit',
              steps:    mapSteps(r.primary_route?.steps),
            },
            alternateRoute: {
              exitName: r.alternate_route?.exit_used || 'Alternate Exit',
              steps:    mapSteps(r.alternate_route?.steps),
            },
            doNotDo:       doNotSteps.length ? doNotSteps : ['Do not use elevators', 'Do not return to your room'],
            assemblyPoint: r.assembly_point || null,
            specialNote:   specialTips.length ? specialTips.join(' ') : null,
          };

          console.log(`[GuestInstructions] Flask route generated for Room ${roomNumber} (floor ${floorId})`);
          return res.json({
            success: true,
            roomNumber,
            emergencyType,
            emergencyLocation,
            instructions,
            source:      'evacuation-service',
            floorId,
            generatedAt: new Date().toISOString(),
          });
        }
        // Flask returned success:false — log and fall through to AI text
        console.warn('[GuestInstructions] Flask returned error:', flaskData.error);
      } else {
        console.warn('[GuestInstructions] Flask HTTP error:', flaskRes.status);
      }
    } catch (err) {
      console.error('[GuestInstructions] Flask proxy error:', err.message);
      // Fall through to AI text generation
    }
  }

  /* ── 2. AI text-only fallback (no blueprint image available) ────────────── */
  let floorPlanContext = '';
  if (floorPlanAnalysis) {
    const exits = (floorPlanAnalysis.exits || [])
      .map(e => `${e.name || e.id} (${e.location || ''}, type: ${e.type || 'exit'})`)
      .join('; ') || 'See building signage';
    const layoutSummary      = floorPlanAnalysis.layout_summary || '';
    const emergencyFeatures  = (floorPlanAnalysis.emergency_features || []).join(', ') || 'None specified';
    floorPlanContext = `
BUILDING FLOOR PLAN CONTEXT (from AI analysis of uploaded map):
- Layout: ${layoutSummary}
- Known exits: ${exits}
- Emergency features: ${emergencyFeatures}
NOTE: Floor plan image is unavailable for visual pathfinding — using text-based analysis only.
`;
  } else {
    floorPlanContext = '\nNOTE: No floor plan uploaded. Provide general safe evacuation guidance.\n';
  }

  const prompt = `You are an emergency evacuation coordinator. A broadcast emergency alert has been sent and you must give PERSONALIZED, room-specific evacuation instructions to a guest.

EMERGENCY BROADCAST:
- Title: ${broadcastTitle}
- Emergency Type: ${emergencyType.toUpperCase()}
- Incident Location: ${emergencyLocation}
- Additional Details: ${broadcastMessage || 'None'}

GUEST INFORMATION:
- Room Number: ${roomNumber}
${floorPlanContext}

Generate personalized, calm, step-by-step evacuation instructions for Room ${roomNumber}. The instructions must:
1. Be specific to their room number and the incident location
2. Account for the emergency type (fire = stay low, avoid smoke; flood = go up; security = avoid exits near threat)
3. Be written in calm, clear language
4. Include what to do BEFORE leaving the room
5. Give a primary route and a backup route
6. End with assembly point guidance

Respond ONLY with valid JSON:
{
  "summary": "One sentence summary of their situation and urgency",
  "urgency": "high|medium|critical",
  "primaryRoute": {
    "steps": [{"step": 1, "action": "Short title", "detail": "Detailed instruction", "warning": null}],
    "exitName": "Exit name"
  },
  "alternateRoute": {
    "steps": [{"step": 1, "action": "...", "detail": "...", "warning": null}],
    "exitName": "Alternate exit name"
  },
  "doNotDo": ["Do not use elevators", "Do not return to room"],
  "assemblyPoint": "Where to go after evacuating",
  "specialNote": null
}`;

  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  if (anthropicKey && anthropicKey !== 'your_anthropic_api_key_here') {
    try {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type':      'application/json',
          'x-api-key':         anthropicKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model:      'claude-sonnet-4-20250514',
          max_tokens: 1500,
          messages:   [{ role: 'user', content: prompt }],
        }),
      });
      if (response.ok) {
        const data         = await response.json();
        const text         = data.content?.[0]?.text || '';
        const instructions = extractJSON(text);
        return res.json({ success: true, roomNumber, emergencyType, emergencyLocation, instructions, source: 'claude', generatedAt: new Date().toISOString() });
      }
    } catch (err) {
      console.error('[GuestInstructions] Claude error:', err.message);
    }
  }

  const gemKey = geminiKey();
  if (gemKey) {
    let raw = '';
    try {
      raw                    = await callGemini([{ text: prompt }], 1500);
      const instructions     = extractJSON(raw);
      return res.json({ success: true, roomNumber, emergencyType, emergencyLocation, instructions, source: 'gemini', generatedAt: new Date().toISOString() });
    } catch (err) {
      console.error('[GuestInstructions] Gemini error:', err.message);
    }
  }

  /* ── 3. Final hardcoded fallback ─────────────────────────────────────────── */
  const urgencyMap = { fire: 'critical', flood: 'high', security: 'high', earthquake: 'critical' };
  return res.json({
    success: true, roomNumber, emergencyType, emergencyLocation,
    source: 'fallback', generatedAt: new Date().toISOString(),
    instructions: {
      summary:      `Emergency ${emergencyType} reported at ${emergencyLocation}. Evacuate Room ${roomNumber} immediately.`,
      urgency:      urgencyMap[emergencyType] || 'high',
      primaryRoute: {
        exitName: 'Nearest Emergency Exit',
        steps: [
          { step: 1, action: 'Stay calm',          detail: 'Prepare to evacuate. Grab only your key and phone.',                                              warning: null },
          { step: 2, action: 'Check the door',     detail: "Touch the door with the back of your hand. If hot, do NOT open — call for help.",                warning: emergencyType === 'fire' ? 'Hot door means fire outside' : null },
          { step: 3, action: 'Exit your room',     detail: 'Step into the corridor and locate the nearest illuminated EXIT sign.',                            warning: null },
          { step: 4, action: 'Avoid incident area',detail: `The ${emergencyType} is at ${emergencyLocation}. Move in the opposite direction.`,               warning: `Stay away from ${emergencyLocation}` },
          { step: 5, action: 'Use stairs only',    detail: 'Never use elevators during any emergency. Find the stairwell and descend to the ground floor.',   warning: 'Elevators unsafe in emergencies' },
          { step: 6, action: 'Exit the building',  detail: 'Follow staff and EXIT signs to leave through the nearest safe exit.',                             warning: null },
          { step: 7, action: 'Assembly point',     detail: 'Move at least 50m from the building and wait for staff.',                                         warning: 'Do not re-enter the building' },
        ],
      },
      alternateRoute: {
        exitName: 'Secondary Emergency Exit',
        steps: [
          { step: 1, action: 'Use alternate exit', detail: 'If primary route is blocked, find the secondary exit on your floor.', warning: null },
          { step: 2, action: 'Follow signage',     detail: 'Follow illuminated EXIT signs to the nearest stairwell.',             warning: null },
          { step: 3, action: 'Exit and assemble',  detail: 'Leave the building and go to the designated assembly area.',          warning: null },
        ],
      },
      doNotDo:      ['Do not use elevators', 'Do not return to your room', 'Do not use exits near the incident location'],
      assemblyPoint:'Designated assembly area — follow staff instructions on site',
      specialNote:  'No floor plan available for your location. Contact staff immediately if you need assistance.',
    },
  });
});

module.exports = router;