#!/usr/bin/env python3
"""
CrisisGuard Spatial Analyzer v3 — Pixel-Accurate Pathfinding Engine
====================================================================

Pipeline:
  1. Decode floor-plan image → grayscale walkability grid (0=open, 1=wall)
  2. For each room bbox, probe outward on all 4 edges to find the nearest
     walkable cell OUTSIDE the room (the "door proxy") — no hardcoding
  3. A* (8-directional, octile heuristic) on the walkability grid
  4. String-pulling + Douglas-Peucker smoothing
  5. Draw path, room beacon, exit beacon, arrows, legend on original image

Input stdin JSON:
  imageBase64, mediaType, rooms[], exits[], targetRoomId,
  targetExitId, blockedIds[], gridResolution

Output stdout JSON:
  success, pathSmoothed, totalDistPx, totalDistM,
  roomPixel, exitPixel, exitLabel, exitId,
  overlayImageB64, walkGridB64, imageWidth, imageHeight, error
"""

import sys, json, base64, io, heapq, math
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from collections import deque


# ─────────────────────────────────────────────────────────────────────────────
#  I/O
# ─────────────────────────────────────────────────────────────────────────────
def decode_image(b64: str) -> Image.Image:
    return Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB")

def encode_image(img: Image.Image, fmt="PNG") -> str:
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return base64.b64encode(buf.getvalue()).decode()


# ─────────────────────────────────────────────────────────────────────────────
#  Walkability grid
#  0 = walkable (corridor / room interior / open area)
#  1 = wall / obstacle
# ─────────────────────────────────────────────────────────────────────────────
def build_walkability_grid(img: Image.Image,
                            resolution: int = 4,
                            wall_thresh: int = 80) -> np.ndarray:
    """
    Converts image to binary grid at the given resolution (pixels per cell).
    Dark pixels (< wall_thresh) are walls. No aggressive dilation —
    thin lines (room borders) remain as single-cell barriers so A*
    navigates around them naturally via door-proxy entry points.
    """
    rgb  = np.array(img, dtype=np.float32)
    gray = 0.299*rgb[:,:,0] + 0.587*rgb[:,:,1] + 0.114*rgb[:,:,2]
    H, W = gray.shape
    wall_px = gray < wall_thresh

    GH = math.ceil(H / resolution)
    GW = math.ceil(W / resolution)
    grid = np.zeros((GH, GW), dtype=np.uint8)

    for gr in range(GH):
        for gc in range(GW):
            r1 = gr * resolution;  r2 = min(r1 + resolution, H)
            c1 = gc * resolution;  c2 = min(c1 + resolution, W)
            patch = wall_px[r1:r2, c1:c2]
            # >55% of the patch is dark → wall cell
            grid[gr, gc] = 1 if patch.mean() > 0.55 else 0

    return grid


# ─────────────────────────────────────────────────────────────────────────────
#  Door-proxy: find corridor entry point outside a room bbox
# ─────────────────────────────────────────────────────────────────────────────
def find_door_proxy(grid: np.ndarray,
                    bbox: list,
                    cx: int, cy: int,
                    resolution: int,
                    img_size: tuple,
                    probe_depth: int = 30) -> tuple:
    """
    Given a room's bounding box [x1,y1,x2,y2] and center pixel (cx,cy),
    probe outward from each of the 4 edges to find the nearest walkable
    grid cell OUTSIDE the room. Returns (gr, gc) of the best entry point.

    For rooms with no bbox, falls back to BFS from the center.
    """
    GH, GW = grid.shape
    W, H   = img_size

    def px2g(px_x, px_y):
        return (max(0, min(GH-1, int(px_y / resolution))),
                max(0, min(GW-1, int(px_x / resolution))))

    candidates = []

    if bbox and len(bbox) == 4:
        bx1, by1, bx2, by2 = bbox
        # Clamp bbox to image bounds
        bx1, by1 = max(0, bx1), max(0, by1)
        bx2, by2 = min(W-1, bx2), min(H-1, by2)
        mid_x = (bx1 + bx2) // 2
        mid_y = (by1 + by2) // 2

        # Probe from each edge at the midpoint, stepping outward
        edges = [
            # (start_px, step_direction, probe_along_x)
            ('bottom', mid_x, by2, (0, 1)),   # probe downward
            ('top',    mid_x, by1, (0, -1)),  # probe upward
            ('right',  by1 + (by2-by1)//2, bx2, (1, 0)),   # probe rightward  (x, y, dir)
            ('left',   by1 + (by2-by1)//2, bx1, (-1, 0)),  # probe leftward
        ]

        for edge_name, along_coord, start_perp, direction in edges:
            dx, dy = direction
            if dy != 0:
                # Probing vertically: along_coord=mid_x, start_perp=y-edge
                px_x = along_coord
                for step in range(1, probe_depth + 1):
                    py = start_perp + dy * step
                    if not (0 <= py < H):
                        break
                    gr, gc = px2g(px_x, py)
                    if grid[gr, gc] == 0:
                        dist = abs(py - cy) + abs(px_x - cx)
                        candidates.append((dist, gr, gc, edge_name))
                        break
            else:
                # Probing horizontally: along_coord=mid_y, start_perp=x-edge
                py = along_coord
                for step in range(1, probe_depth + 1):
                    px = start_perp + dx * step
                    if not (0 <= px < W):
                        break
                    gr, gc = px2g(px, py)
                    if grid[gr, gc] == 0:
                        dist = abs(px - cx) + abs(py - cy)
                        candidates.append((dist, gr, gc, edge_name))
                        break

    if candidates:
        candidates.sort(key=lambda x: x[0])
        return (candidates[0][1], candidates[0][2])

    # Fallback: BFS from center outward
    gr0, gc0 = px2g(cx, cy)
    q = deque([(gr0, gc0, 0)])
    vis = {(gr0, gc0)}
    while q:
        r, c, d = q.popleft()
        if d > 50:
            break
        if grid[r, c] == 0:
            return (r, c)
        for dr, dc in [(-1,0),(1,0),(0,-1),(0,1),(-1,-1),(-1,1),(1,-1),(1,1)]:
            nr, nc = r+dr, c+dc
            if 0<=nr<GH and 0<=nc<GW and (nr,nc) not in vis:
                vis.add((nr,nc))
                q.append((nr, nc, d+1))

    return (gr0, gc0)


# ─────────────────────────────────────────────────────────────────────────────
#  A* on 8-connected grid
# ─────────────────────────────────────────────────────────────────────────────
def astar(grid: np.ndarray, start: tuple, end: tuple) -> list:
    """
    Returns list of (row,col) from start→end, or [] if no path found.
    Uses octile distance heuristic; supports 8-directional movement.
    """
    GH, GW = grid.shape
    if grid[start[0], start[1]] == 1 or grid[end[0], end[1]] == 1:
        return []

    er, ec = end

    def h(r, c):
        dx, dy = abs(c - ec), abs(r - er)
        return max(dx, dy) + (math.sqrt(2) - 1) * min(dx, dy)

    open_set  = [(h(*start), 0.0, start)]
    came_from = {}
    g_score   = {start: 0.0}
    visited   = set()

    while open_set:
        _, gv, cur = heapq.heappop(open_set)
        if cur in visited:
            continue
        visited.add(cur)

        if cur == end:
            path = []
            while cur in came_from:
                path.append(cur)
                cur = came_from[cur]
            path.append(start)
            return list(reversed(path))

        r, c = cur
        for dr, dc in [(-1,0),(1,0),(0,-1),(0,1),(-1,-1),(-1,1),(1,-1),(1,1)]:
            nr, nc = r + dr, c + dc
            if not (0 <= nr < GH and 0 <= nc < GW) or grid[nr, nc] == 1:
                continue
            move_cost = math.sqrt(2) if (dr and dc) else 1.0
            ng = gv + move_cost
            nb = (nr, nc)
            if ng < g_score.get(nb, float('inf')):
                came_from[nb] = cur
                g_score[nb]   = ng
                heapq.heappush(open_set, (ng + h(nr, nc), ng, nb))

    return []  # unreachable


# ─────────────────────────────────────────────────────────────────────────────
#  Path smoothing
# ─────────────────────────────────────────────────────────────────────────────
def has_los(grid: np.ndarray, p1: tuple, p2: tuple) -> bool:
    """Bresenham line-of-sight — True if no wall cells between p1 and p2."""
    r1, c1 = p1;  r2, c2 = p2
    dr, dc = abs(r2 - r1), abs(c2 - c1)
    sr, sc = (1 if r2 > r1 else -1), (1 if c2 > c1 else -1)
    err    = dr - dc
    r, c   = r1, c1
    GH, GW = grid.shape
    while True:
        if not (0 <= r < GH and 0 <= c < GW) or grid[r, c] == 1:
            return False
        if r == r2 and c == c2:
            return True
        e2 = 2 * err
        if e2 > -dc:  err -= dc; r += sr
        if e2 <  dr:  err += dr; c += sc


def string_pull(path: list, grid: np.ndarray) -> list:
    """Remove redundant waypoints that are in direct line-of-sight."""
    if len(path) <= 2:
        return path
    result = [path[0]]
    i = 0
    while i < len(path) - 1:
        j = len(path) - 1
        while j > i + 1 and not has_los(grid, path[i], path[j]):
            j -= 1
        result.append(path[j])
        i = j
    return result


def douglas_peucker(pts: list, eps: float) -> list:
    if len(pts) <= 2:
        return pts

    def pt_line_dist(p, a, b):
        r, c = p;  r1, c1 = a;  r2, c2 = b
        if a == b:
            return math.hypot(r - r1, c - c1)
        num = abs((r2-r1)*c1 - (c2-c1)*r1 + (c2-c1)*r - (r2-r1)*c + r2*c1 - c2*r1)
        den = math.hypot(r2 - r1, c2 - c1)
        return num / den if den else 0

    dmax, idx = 0.0, 0
    for i in range(1, len(pts) - 1):
        d = pt_line_dist(pts[i], pts[0], pts[-1])
        if d > dmax:
            dmax, idx = d, i

    if dmax > eps:
        return (douglas_peucker(pts[:idx+1], eps)[:-1]
                + douglas_peucker(pts[idx:], eps))
    return [pts[0], pts[-1]]


# ─────────────────────────────────────────────────────────────────────────────
#  Overlay renderer — draws onto the original floor plan
# ─────────────────────────────────────────────────────────────────────────────
def draw_overlay(img: Image.Image,
                 path_px:     list,
                 room_px:     tuple,
                 exit_px:     tuple,
                 room_label:  str,
                 exit_label:  str,
                 blocked_pxs: list = None) -> Image.Image:
    out   = img.convert("RGBA").copy()
    glow  = Image.new("RGBA", out.size, (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glow)

    # ── Glow layer ────────────────────────────────────────────────
    if len(path_px) >= 2:
        flat = [coord for pt in path_px for coord in pt]
        gdraw.line(flat, fill=(239, 68, 68, 55),  width=22)
        gdraw.line(flat, fill=(239, 68, 68, 100), width=14)
    out   = Image.alpha_composite(out, glow)
    draw  = ImageDraw.Draw(out)

    # ── Main path ─────────────────────────────────────────────────
    if len(path_px) >= 2:
        flat = [coord for pt in path_px for coord in pt]
        draw.line(flat, fill=(239, 68, 68, 250), width=5)

    # ── Directional arrows along path ─────────────────────────────
    step = max(1, len(path_px) // 9)
    for i in range(step, len(path_px) - 1, step):
        x1, y1 = path_px[i - 1];  x2, y2 = path_px[i]
        angle = math.atan2(y2 - y1, x2 - x1)
        for side in [0.72 * math.pi, -0.72 * math.pi]:
            lx = x2 - 10 * math.cos(angle) + 9 * math.cos(angle + side)
            ly = y2 - 10 * math.sin(angle) + 9 * math.sin(angle + side)
            draw.line([(int(x2), int(y2)), (int(lx), int(ly))],
                      fill=(255, 130, 130, 220), width=2)

    # ── Waypoint dots ─────────────────────────────────────────────
    dot_step = max(1, len(path_px) // 12)
    for i in range(dot_step, len(path_px) - 1, dot_step):
        x, y = path_px[i]
        r = 5
        draw.ellipse([x-r, y-r, x+r, y+r], fill=(249, 115, 22, 230))

    # ── Blocked zone markers ──────────────────────────────────────
    for bx, by in (blocked_pxs or []):
        r = 20
        draw.ellipse([bx-r, by-r, bx+r, by+r],
                     fill=(239, 68, 68, 50), outline=(239, 68, 68, 200), width=2)
        draw.line([bx-13, by-13, bx+13, by+13], fill=(239, 68, 68, 220), width=3)
        draw.line([bx+13, by-13, bx-13, by+13], fill=(239, 68, 68, 220), width=3)

    # ── Room marker (blue) ────────────────────────────────────────
    rx, ry = room_px
    draw.ellipse([rx-25, ry-25, rx+25, ry+25],
                 fill=(59, 130, 246, 40), outline=(59, 130, 246, 160), width=2)
    draw.ellipse([rx-15, ry-15, rx+15, ry+15],
                 fill=(59, 130, 246, 230), outline=(255, 255, 255, 200), width=2)
    # Label pill above room
    txt  = f"Room {room_label}"
    tw   = len(txt) * 7 + 16
    lx, ly = rx - tw // 2, ry - 44
    draw.rounded_rectangle([lx, ly, lx+tw, ly+20], radius=5,
                            fill=(30, 58, 138, 215), outline=(59, 130, 246, 210))
    draw.text((lx + 8, ly + 3), txt, fill=(191, 219, 254, 255))

    # ── Exit marker (green) ───────────────────────────────────────
    ex, ey = exit_px
    draw.ellipse([ex-27, ey-27, ex+27, ey+27],
                 fill=(16, 185, 129, 40), outline=(16, 185, 129, 160), width=2)
    draw.ellipse([ex-17, ey-17, ex+17, ey+17],
                 fill=(16, 185, 129, 220), outline=(255, 255, 255, 200), width=2)
    draw.text((ex - 14, ey - 7), "EXIT", fill=(255, 255, 255, 245))
    # Label pill below exit
    el   = exit_label[:22]
    etw  = len(el) * 7 + 16
    elx  = ex - etw // 2
    ely  = ey + 30
    draw.rounded_rectangle([elx, ely, elx+etw, ely+20], radius=5,
                            fill=(6, 78, 59, 215), outline=(16, 185, 129, 210))
    draw.text((elx + 8, ely + 3), el, fill=(167, 243, 208, 255))

    # ── Legend (top-left corner) ──────────────────────────────────
    draw.rounded_rectangle([10, 10, 230, 100], radius=8,
                            fill=(8, 12, 28, 215), outline=(30, 58, 100, 200))
    draw.line([22, 32, 62, 32], fill=(239, 68, 68, 230), width=4)
    draw.text((68, 25),  "Evacuation path",     fill=(252, 165, 165, 255))
    draw.ellipse([15, 48, 29, 62], fill=(59,  130, 246, 230))
    draw.text((35, 44),  "Your room location",  fill=(147, 197, 253, 255))
    draw.ellipse([15, 70, 29, 84], fill=(16,  185, 129, 230))
    draw.text((35, 66),  "Emergency exit",      fill=(110, 231, 183, 255))

    return out.convert("RGB")


# ─────────────────────────────────────────────────────────────────────────────
#  Debug: walkability grid visualization
# ─────────────────────────────────────────────────────────────────────────────
def render_walk_grid(grid: np.ndarray, path: list, W: int, H: int) -> str:
    viz = Image.fromarray((1 - grid) * 255, "L").convert("RGB")
    # Highlight A* path cells in red
    for r, c in path[::3]:
        if 0 <= r < viz.height and 0 <= c < viz.width:
            viz.putpixel((c, r), (220, 50, 50))
    return encode_image(viz.resize((W // 4, H // 4), Image.NEAREST))


# ─────────────────────────────────────────────────────────────────────────────
#  Main pipeline
# ─────────────────────────────────────────────────────────────────────────────
def analyze(payload: dict) -> dict:
    try:
        img            = decode_image(payload["imageBase64"])
        W, H           = img.size
        resolution     = int(payload.get("gridResolution", 4))
        rooms          = payload.get("rooms", [])
        exits          = payload.get("exits", [])
        target_room_id = payload.get("targetRoomId")
        target_exit_id = payload.get("targetExitId")
        blocked_ids    = set(payload.get("blockedIds", []))

        # ── Validate inputs ───────────────────────────────────────
        src_room = next((r for r in rooms if r["id"] == target_room_id), None)
        if not src_room:
            return {"success": False,
                    "error": f"Room '{target_room_id}' not found in rooms list"}

        avail_exits = [e for e in exits if e["id"] not in blocked_ids]
        if not avail_exits:
            avail_exits = exits  # all blocked? treat as unblocked for safety

        # ── Build walkability grid ────────────────────────────────
        grid   = build_walkability_grid(img, resolution)
        GH, GW = grid.shape

        def px2g(px_x, px_y):
            return (max(0, min(GH-1, int(px_y / resolution))),
                    max(0, min(GW-1, int(px_x / resolution))))

        def g2px(gr, gc):
            return (gc * resolution + resolution // 2,
                    gr * resolution + resolution // 2)

        # ── Find door-proxy entry for source room ─────────────────
        src_proxy = find_door_proxy(
            grid,
            src_room.get("bbox"),
            int(src_room["cx"]), int(src_room["cy"]),
            resolution, (W, H),
        )

        # ── Path to each available exit — keep shortest ───────────
        # Order: preferred exit first if requested
        if target_exit_id:
            ordered_exits = (
                [e for e in avail_exits if e["id"] == target_exit_id]
                + [e for e in avail_exits if e["id"] != target_exit_id]
            )
        else:
            ordered_exits = avail_exits

        best_path  = None
        best_exit  = None
        best_dist  = float("inf")

        for ex_node in ordered_exits:
            ex_proxy = find_door_proxy(
                grid,
                ex_node.get("bbox"),
                int(ex_node["cx"]), int(ex_node["cy"]),
                resolution, (W, H),
            )
            # If exit center is already walkable, use it directly
            gr_ex, gc_ex = px2g(int(ex_node["cx"]), int(ex_node["cy"]))
            if grid[gr_ex, gc_ex] == 0:
                ex_proxy = (gr_ex, gc_ex)

            path = astar(grid, src_proxy, ex_proxy)
            if not path:
                continue

            dist = sum(
                math.hypot(path[i+1][0]-path[i][0], path[i+1][1]-path[i][1])
                for i in range(len(path)-1)
            ) * resolution

            if dist < best_dist:
                best_dist = dist
                best_path = path
                best_exit = ex_node

        if not best_path:
            return {
                "success": False,
                "error": (
                    "No walkable path found from room to any exit. "
                    "Ensure rooms and exits are connected through corridors "
                    "(light-coloured areas). Walls darker than gray-80 are obstacles."
                ),
            }

        # ── Smooth path ───────────────────────────────────────────
        smoothed = string_pull(best_path, grid)
        if len(smoothed) > 4:
            smoothed = douglas_peucker(smoothed, eps=4.0)

        # ── Convert to pixel coords; pin exact detected positions ─
        room_px = (int(src_room["cx"]), int(src_room["cy"]))
        exit_px = (int(best_exit["cx"]), int(best_exit["cy"]))

        path_px = (
            [room_px]
            + [g2px(r, c) for r, c in smoothed[1:-1]]
            + [exit_px]
        )

        total_px = sum(
            math.hypot(best_path[i+1][0]-best_path[i][0],
                       best_path[i+1][1]-best_path[i][1])
            for i in range(len(best_path)-1)
        ) * resolution

        # ── Render overlay ────────────────────────────────────────
        blocked_pxs = [
            (int(e["cx"]), int(e["cy"]))
            for e in exits if e["id"] in blocked_ids
        ]
        overlay     = draw_overlay(img, path_px, room_px, exit_px,
                                   src_room.get("roomNumber", "?"),
                                   best_exit.get("label", "Exit"),
                                   blocked_pxs)
        overlay_b64 = encode_image(overlay)
        walk_b64    = render_walk_grid(grid, best_path, W, H)

        return {
            "success":         True,
            "pathSmoothed":    [[x, y] for x, y in path_px],
            "totalDistPx":     round(total_px, 1),
            "totalDistM":      round(total_px * 0.05, 1),
            "roomPixel":       list(room_px),
            "exitPixel":       list(exit_px),
            "exitLabel":       best_exit.get("label", "Exit"),
            "exitId":          best_exit.get("id"),
            "overlayImageB64": overlay_b64,
            "walkGridB64":     walk_b64,
            "imageWidth":      W,
            "imageHeight":     H,
            "gridResolution":  resolution,
            "gridShape":       [GH, GW],
            "pathNodeCount":   len(best_path),
            "error":           None,
        }

    except Exception as exc:
        import traceback
        return {
            "success": False,
            "error":   str(exc),
            "trace":   traceback.format_exc(),
        }


if __name__ == "__main__":
    result = analyze(json.loads(sys.stdin.read()))
    sys.stdout.write(json.dumps(result))
