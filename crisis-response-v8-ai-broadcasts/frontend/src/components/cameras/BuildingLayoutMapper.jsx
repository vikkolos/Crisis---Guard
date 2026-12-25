import React, { useState, useRef, useEffect } from 'react';
import { Plus, Crosshair, AlertTriangle, ShieldAlert, CheckCircle, Video, Upload } from 'lucide-react';

/**
 * Compute an SVG pie-sector (camera Field-of-View cone) path in pixel space.
 * Angles follow screen geometry: 0° = right (East), 90° = down (South), 180° = left, 270° = up.
 */
function buildFovSectorPath(cx, cy, radius, directionDeg, fovDeg) {
  const half = fovDeg / 2;
  const startRad = ((directionDeg - half) * Math.PI) / 180;
  const endRad = ((directionDeg + half) * Math.PI) / 180;

  const x1 = cx + radius * Math.cos(startRad);
  const y1 = cy + radius * Math.sin(startRad);
  const x2 = cx + radius * Math.cos(endRad);
  const y2 = cy + radius * Math.sin(endRad);
  const largeArc = fovDeg > 180 ? 1 : 0;

  return `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`;
}

export default function BuildingLayoutMapper({
  layout,
  cameras,
  dangerZones,
  selectedCameraId,
  placingMode,
  canEdit,
  onSelectCamera,
  onPlaceCameraAt,
  onChangeCameraGeometry,
  onCommitCameraGeometry,
  onClearDanger,
  onOpenUploadModal,
}) {
  const svgRef = useRef(null);
  const [imgDims, setImgDims] = useState({ w: 1000, h: 700 });
  const [dragState, setDragState] = useState(null); // { type: 'move' | 'rotate', cameraId }

  const vbW = 1000;
  const vbH = Math.max(300, Math.round((vbW * imgDims.h) / Math.max(imgDims.w, 1)));

  // Convert mouse event clientX/Y into normalized layout coords [0..1]
  function getNormCoords(e) {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / rect.height));
    return { x, y };
  }

  useEffect(() => {
    if (!dragState) return;

    function handleMove(e) {
      const coords = getNormCoords(e);
      if (!coords) return;
      const cam = cameras.find((c) => c.id === dragState.cameraId);
      if (!cam) return;

      if (dragState.type === 'move') {
        onChangeCameraGeometry?.(cam.id, { x: Number(coords.x.toFixed(4)), y: Number(coords.y.toFixed(4)) });
      } else if (dragState.type === 'rotate') {
        const cx = cam.x * vbW;
        const cy = cam.y * vbH;
        const mx = coords.x * vbW;
        const my = coords.y * vbH;
        const dx = mx - cx;
        const dy = my - cy;
        const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
        const distNorm = Math.sqrt(dx * dx + dy * dy) / Math.max(vbW, vbH);
        const nextRange = Math.max(0.08, Math.min(0.55, Number(distNorm.toFixed(3))));
        onChangeCameraGeometry?.(cam.id, {
          direction_deg: Math.round(deg),
          range_pct: nextRange,
        });
      }
    }

    function handleUp() {
      const cam = cameras.find((c) => c.id === dragState.cameraId);
      if (cam) {
        onCommitCameraGeometry?.(cam);
      }
      setDragState(null);
    }

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [dragState, cameras, vbW, vbH]);

  function handleSvgClick(e) {
    if (!placingMode || !canEdit || dragState) return;
    const coords = getNormCoords(e);
    if (coords) onPlaceCameraAt?.(coords.x, coords.y);
  }

  if (!layout) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center rounded-2xl border border-dashed border-slate-700"
        style={{ background: '#0c1220' }}>
        <div className="w-16 h-16 rounded-2xl flex items-center justify-center mb-4"
          style={{ background: 'rgba(59,130,246,0.12)', border: '1px solid rgba(59,130,246,0.3)' }}>
          <Upload size={28} className="text-blue-400" />
        </div>
        <h3 className="text-lg font-bold text-white mb-2" style={{ fontFamily: 'Space Grotesk' }}>
          Upload Your Building Layout
        </h3>
        <p className="text-xs text-slate-400 max-w-md leading-relaxed mb-5">
          Upload any building floor plan image from your computer. Once uploaded, click on the layout to map each
          camera’s exact location, drag its Field-of-View cone to mark the viewing angle, and assign its live feed.
        </p>
        {canEdit && (
          <button
            onClick={onOpenUploadModal}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold text-white transition-all hover:opacity-95"
            style={{ background: 'linear-gradient(135deg, #2563eb, #1d4ed8)', boxShadow: '0 4px 18px rgba(37,99,235,0.35)' }}>
            <Plus size={16} /> Upload Building Layout
          </button>
        )}
      </div>
    );
  }

  const activeDangerByCam = new Map();
  (dangerZones || []).forEach((dz) => {
    if (dz.status === 'active') activeDangerByCam.set(dz.camera_id, dz);
  });

  const diag = Math.max(vbW, vbH);

  return (
    <div className="flex flex-col h-full rounded-2xl overflow-hidden" style={{ background: '#0b111e', border: '1px solid #1e2d45' }}>
      {/* Sub-header */}
      <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-bold text-white truncate">{layout.name}</span>
          <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-400">
            Floor {layout.floor_number}
          </span>
          <span className="text-xs text-slate-500">
            · {cameras.length} camera{cameras.length === 1 ? '' : 's'} mapped
          </span>
        </div>
        <div className="flex items-center gap-3 text-xs">
          {placingMode ? (
            <span className="px-2.5 py-1 rounded-lg bg-blue-500/20 border border-blue-400/50 text-blue-300 font-medium flex items-center gap-1.5 animate-pulse">
              <Crosshair size={12} /> Click anywhere on the floor plan to place camera
            </span>
          ) : (
            <span className="text-slate-500 hidden sm:inline">
              Drag camera dot to move · Drag cyan aim handle to set viewing angle
            </span>
          )}
        </div>
      </div>

      {/* Interactive Floor Plan Canvas */}
      <div className="flex-1 overflow-auto flex items-center justify-center p-3" style={{ background: '#060a12' }}>
        <div
          className="relative w-full max-w-full shadow-2xl rounded-xl overflow-hidden select-none"
          style={{
            aspectRatio: `${imgDims.w} / ${imgDims.h}`,
            maxHeight: '100%',
            border: '1px solid #1e293b',
            cursor: placingMode ? 'crosshair' : (dragState ? 'grabbing' : 'default'),
          }}
        >
          <img
            src={layout.imageUrl}
            alt={layout.name}
            draggable={false}
            onLoad={(e) => {
              const nw = e.currentTarget.naturalWidth || 1000;
              const nh = e.currentTarget.naturalHeight || 700;
              setImgDims({ w: nw, h: nh });
            }}
            className="w-full h-full object-contain block pointer-events-none"
          />

          <svg
            ref={svgRef}
            viewBox={`0 0 ${vbW} ${vbH}`}
            onClick={handleSvgClick}
            className="absolute inset-0 w-full h-full"
          >
            <defs>
              {/* Diagonal danger hatch pattern for areas pointed to by alerting cameras */}
              <pattern id="dangerHatch" width="14" height="14" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
                <rect width="14" height="14" fill="rgba(239, 68, 68, 0.24)" />
                <line x1="0" y1="0" x2="0" y2="14" stroke="rgba(248, 113, 113, 0.72)" strokeWidth="5" />
              </pattern>
              <radialGradient id="fireGlow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="rgba(249,115,22,0.55)" />
                <stop offset="100%" stopColor="rgba(239,68,68,0.12)" />
              </radialGradient>
            </defs>

            {cameras.map((cam) => {
              const cx = cam.x * vbW;
              const cy = cam.y * vbH;
              const radius = (cam.range_pct || 0.22) * diag;
              const dir = Number(cam.direction_deg || 0);
              const fov = Number(cam.fov_deg || 70);
              const isSelected = cam.id === selectedCameraId;
              const dz = activeDangerByCam.get(cam.id);
              const threat = cam.active_threat || dz?.threat_type || null;
              const isDanger = Boolean(threat);
              const isFire = threat === 'fire';

              const dirRad = (dir * Math.PI) / 180;
              const aimX = cx + radius * Math.cos(dirRad);
              const aimY = cy + radius * Math.sin(dirRad);

              // Target focal point ~62% along the camera sight line
              const targetX = cx + radius * 0.62 * Math.cos(dirRad);
              const targetY = cy + radius * 0.62 * Math.sin(dirRad);

              const sectorPath = buildFovSectorPath(cx, cy, radius, dir, fov);

              const coneFill = isDanger
                ? 'url(#dangerHatch)'
                : (isSelected ? 'rgba(56, 189, 248, 0.28)' : 'rgba(16, 185, 129, 0.18)');
              const coneStroke = isDanger
                ? '#ef4444'
                : (isSelected ? '#38bdf8' : '#34d399');

              return (
                <g key={cam.id}>
                  {/* Pulsing Danger Target Ring in pointed area */}
                  {isDanger && (
                    <>
                      <circle cx={targetX} cy={targetY} r={radius * 0.34} fill="url(#fireGlow)" stroke="#ef4444" strokeWidth="2.5" strokeDasharray="6 4">
                        <animate attributeName="r" values={`${radius * 0.25};${radius * 0.42};${radius * 0.25}`} dur="1.4s" repeatCount="indefinite" />
                        <animate attributeName="opacity" values="0.95;0.45;0.95" dur="1.4s" repeatCount="indefinite" />
                      </circle>
                    </>
                  )}

                  {/* Field of View Cone */}
                  <path
                    d={sectorPath}
                    fill={coneFill}
                    stroke={coneStroke}
                    strokeWidth={isDanger ? 3 : (isSelected ? 2.5 : 1.5)}
                    strokeDasharray={isDanger ? '8 4' : undefined}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onSelectCamera?.(cam.id);
                    }}
                    style={{ cursor: 'pointer' }}
                  />

                  {/* Centerline sight vector */}
                  <line
                    x1={cx}
                    y1={cy}
                    x2={aimX}
                    y2={aimY}
                    stroke={isDanger ? '#fca5a5' : (isSelected ? '#7dd3fc' : 'rgba(110,231,183,0.7)')}
                    strokeWidth={isSelected ? 2 : 1.2}
                    strokeDasharray="4 4"
                    pointerEvents="none"
                  />

                  {/* Danger Area Callout Badge on pointed location */}
                  {isDanger && (
                    <g transform={`translate(${targetX}, ${Math.max(24, targetY - 14)})`} pointerEvents="none">
                      <rect
                        x="-95"
                        y="-16"
                        width="190"
                        height="30"
                        rx="6"
                        fill="#7f1d1d"
                        stroke="#ef4444"
                        strokeWidth="2"
                      />
                      <text
                        x="0"
                        y="3"
                        textAnchor="middle"
                        fill="#ffffff"
                        fontSize="12"
                        fontWeight="bold"
                        fontFamily="Inter, sans-serif"
                      >
                        {`${isFire ? '🔥 FIRE DANGER' : '🚨 VIOLENCE'}: ${cam.target_area.slice(0, 18)}`}
                      </text>
                    </g>
                  )}

                  {/* Camera Origin Pin */}
                  <g
                    transform={`translate(${cx}, ${cy})`}
                    onMouseDown={(ev) => {
                      ev.stopPropagation();
                      onSelectCamera?.(cam.id);
                      if (canEdit && !placingMode) {
                        setDragState({ type: 'move', cameraId: cam.id });
                      }
                    }}
                    style={{ cursor: canEdit && !placingMode ? 'grab' : 'pointer' }}
                  >
                    {isSelected && (
                      <circle r="19" fill="none" stroke="#38bdf8" strokeWidth="2" strokeDasharray="4 3" />
                    )}
                    <circle
                      r="13"
                      fill={isDanger ? '#dc2626' : (isSelected ? '#0284c7' : '#0f172a')}
                      stroke={isDanger ? '#fecaca' : (isSelected ? '#e0f2fe' : '#34d399')}
                      strokeWidth="2.5"
                    />
                    <text
                      x="0"
                      y="4"
                      textAnchor="middle"
                      fill="#ffffff"
                      fontSize="11"
                      fontWeight="bold"
                      fontFamily="Inter, sans-serif"
                      pointerEvents="none"
                    >
                      C
                    </text>

                    {/* Camera name pill */}
                    <g transform="translate(0, 22)" pointerEvents="none">
                      <rect
                        x="-58"
                        y="-9"
                        width="116"
                        height="18"
                        rx="4"
                        fill="rgba(15, 23, 42, 0.9)"
                        stroke={isDanger ? '#ef4444' : '#334155'}
                        strokeWidth="1"
                      />
                      <text
                        x="0"
                        y="3"
                        textAnchor="middle"
                        fill={isDanger ? '#fca5a5' : '#e2e8f0'}
                        fontSize="10"
                        fontWeight="600"
                        fontFamily="Inter, sans-serif"
                      >
                        {cam.name.slice(0, 18)} ({Math.round(dir)}°)
                      </text>
                    </g>
                  </g>

                  {/* Interactive Aim / Angle Drag Handle (visible for selected camera when editing) */}
                  {isSelected && canEdit && !placingMode && (
                    <g
                      transform={`translate(${aimX}, ${aimY})`}
                      onMouseDown={(ev) => {
                        ev.stopPropagation();
                        setDragState({ type: 'rotate', cameraId: cam.id });
                      }}
                      style={{ cursor: 'crosshair' }}
                    >
                      <circle r="11" fill="#0ea5e9" stroke="#ffffff" strokeWidth="2.5" />
                      <circle r="3.5" fill="#ffffff" />
                      <text
                        x="0"
                        y="-15"
                        textAnchor="middle"
                        fill="#7dd3fc"
                        fontSize="10"
                        fontWeight="bold"
                        pointerEvents="none"
                      >
                        Aim {Math.round(dir)}°
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Active Danger Zones Strip at bottom of map */}
      {(dangerZones || []).filter((dz) => dz.status === 'active').length > 0 && (
        <div className="px-4 py-2.5 border-t border-red-500/40 flex items-center gap-2 flex-wrap"
          style={{ background: 'rgba(127, 29, 29, 0.25)' }}>
          <ShieldAlert size={15} className="text-red-400 shrink-0 animate-pulse" />
          <span className="text-xs font-bold text-red-300 uppercase tracking-wide">Marked Danger Zones:</span>
          {dangerZones.filter((dz) => dz.status === 'active').map((dz) => (
            <div key={dz.id} className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-red-950/80 border border-red-500/50 text-xs text-red-100">
              <span>{dz.threat_type === 'fire' ? '🔥' : '🚨'}</span>
              <span className="font-semibold">{dz.area_name}</span>
              <span className="text-red-400 uppercase text-[10px]">({dz.threat_type})</span>
              <button
                onClick={() => onClearDanger?.(dz.camera_id)}
                className="ml-1 px-1.5 py-0.5 rounded bg-red-500/20 hover:bg-emerald-500/30 text-red-200 hover:text-emerald-200 text-[10px] font-semibold transition-all"
                title="Clear danger status"
              >
                Clear
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
