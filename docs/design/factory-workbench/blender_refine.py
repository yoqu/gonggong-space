"""
Gonggong IP 2.0 3D Matte Gumdrop Figurine Pipeline — Blender 5.3+ (bpy)
Sculpts all 25 Gonggong characters (12 Official Agents + 共字君 + 12 Role Personas) matching
IP 2.0 matte gumdrop art (`apps/web/src/features/home/stage/{looks,figure,wear}.ts` and
`packages/protocol/src/agents.ts`), rigs each into the 6 named glTF nodes
(Body, Arm_L, Arm_R, Leg_L, Leg_R, Accessory) grounded flush on Y = 0, and exports
binary glTF 2.0 (.glb) files + manifest.json.

Run via:
  /Users/luxelakes/.homebrew/bin/blender --background --python docs/design/factory-workbench/blender_refine.py
"""

import json
import math
import os
import re
import sys
import time

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector
from mathutils.bvhtree import BVHTree

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
MODELS_DIR = os.path.join(SCRIPT_DIR, "models")
os.makedirs(MODELS_DIR, exist_ok=True)


# ─────────────────────────────────────────────────────────────────────────────
# Coordinate & Color Utilities (glTF Y-up -> Blender Z-up)
# ─────────────────────────────────────────────────────────────────────────────
# In glTF export with export_yup=True:
#   Blender (X, Y, Z) -> glTF (X, Z, -Y)
# So glTF (x, y_up, z_front) maps to Blender (x, -z_front, y_up).


def pt(x, y_up, z_front):
    return Vector((x, -z_front, y_up))


def rot_bl(rx=0.0, ry_up=0.0, rz_front=0.0):
    """Convert glTF Euler (rx pitch, ry yaw, rz roll) to Blender Euler (X, Y, Z)."""
    return Euler((rx, -rz_front, ry_up), "XYZ")


def srgb_to_linear_ch(c):
    c = max(0.0, min(1.0, float(c)))
    if c <= 0.04045:
        return c / 12.92
    return ((c + 0.055) / 1.055) ** 2.4


def hex_rgb(h):
    h = h.lstrip("#")
    return (
        int(h[0:2], 16) / 255.0,
        int(h[2:4], 16) / 255.0,
        int(h[4:6], 16) / 255.0,
    )


def mix_rgb(a, b, f):
    return (
        a[0] + (b[0] - a[0]) * f,
        a[1] + (b[1] - a[1]) * f,
        a[2] + (b[2] - a[2]) * f,
    )


def agent_body_hex(from_hex, to_hex):
    """Exact match to `agentBody` in apps/web/src/features/home/stage/looks.ts."""
    a = [int(from_hex[1 + i * 2 : 3 + i * 2], 16) for i in range(3)]
    b = [int(to_hex[1 + i * 2 : 3 + i * 2], 16) for i in range(3)]
    return "#" + "".join(f"{round(a[i] * 0.45 + b[i] * 0.55):02x}" for i in range(3))


# ─────────────────────────────────────────────────────────────────────────────
# IP 2.0 Gumdrop Geometry Math (exact 1.03x chubby match to 2D figure.ts silhouette)
# ─────────────────────────────────────────────────────────────────────────────

BODY_W = 0.81  # Horizontal diameter (X)
BODY_H = 0.835  # Body height (Y) — matches 2D 1.02x chubby gumdrop ratio
BODY_D = 0.66  # Front-to-back depth (Z) — plush collectible depth
BASE_Y = 0.098  # Gumdrop bottom sits cleanly over plump white oval feet (Y = 0..0.145)
TOP_Y = BASE_Y + BODY_H  # 0.933
DEPTH_RATIO = BODY_D / BODY_W


def _sample_gumdrop_half_profile():
    """Sample exact IP 2.0 gumdrop (r_norm, y_norm) from bottom center to top crown."""
    pts = [(0.0, 0.0), (0.20, 0.0), (0.34, 0.0), (0.40, 0.0)]
    # Bottom rounded corner quadratic bezier: (0.40, 0) -> (0.50, 0) -> (0.50, 0.14)
    q0, q1, q2 = (0.40, 0.0), (0.50, 0.0), (0.50, 0.14)
    for i in range(1, 6):
        t = i / 5.0
        mt = 1.0 - t
        r = mt * mt * q0[0] + 2 * mt * t * q1[0] + t * t * q2[0]
        y = mt * mt * q0[1] + 2 * mt * t * q1[1] + t * t * q2[1]
        pts.append((r, y))
    # Main dome cubic bezier: (0.50, 0.14) -> (0.52, 0.60) -> (0.36, 1.00) -> (0.0, 1.00)
    p0, p1, p2, p3 = (0.50, 0.14), (0.52, 0.60), (0.36, 1.00), (0.0, 1.00)
    steps = 18
    for i in range(1, steps + 1):
        t = i / float(steps)
        mt = 1.0 - t
        r = (
            mt**3 * p0[0]
            + 3 * mt**2 * t * p1[0]
            + 3 * mt * t**2 * p2[0]
            + t**3 * p3[0]
        )
        y = (
            mt**3 * p0[1]
            + 3 * mt**2 * t * p1[1]
            + 3 * mt * t**2 * p2[1]
            + t**3 * p3[1]
        )
        pts.append((r, y))
    return pts


GUMDROP_PROFILE = _sample_gumdrop_half_profile()


def gumdrop_radii(y_norm):
    """Return (rx, rz) half-extents of the gumdrop cross-section at normalized height y_norm in [0, 1]."""
    y_clamped = max(0.0, min(1.0, y_norm))
    # Monotonic y_norm from index 3 onward
    prof = GUMDROP_PROFILE[3:]
    for i in range(len(prof) - 1):
        r0, y0 = prof[i]
        r1, y1 = prof[i + 1]
        if y0 <= y_clamped <= y1:
            f = 0.0 if y1 <= y0 else (y_clamped - y0) / (y1 - y0)
            rn = r0 + (r1 - r0) * f
            rx = rn * BODY_W
            return rx, rx * DEPTH_RATIO
    return 0.0, 0.0


def gumdrop_front_z(x, y_up):
    """Exact front surface +Z of the gumdrop at world (x, y_up)."""
    yn = (y_up - BASE_Y) / BODY_H
    rx, rz = gumdrop_radii(yn)
    if rx <= 1e-5:
        return 0.0
    u = x / rx
    if abs(u) >= 0.995:
        return rz * math.sqrt(max(0.0, 1.0 - 0.995 * 0.995))
    return rz * math.sqrt(max(0.0, 1.0 - u * u))


def gumdrop_surface_normal(x, y_up):
    """Approximate outward unit normal (nx, ny_up, nz_front) on front gumdrop surface."""
    eps = 0.008
    z0 = gumdrop_front_z(x, y_up)
    zx = gumdrop_front_z(x + eps, y_up)
    zy = gumdrop_front_z(x, min(TOP_Y - 0.005, y_up + eps))
    tx = Vector((eps, 0.0, zx - z0))
    ty = Vector((0.0, eps, zy - z0))
    n = tx.cross(ty)
    if n.length < 1e-6:
        return Vector((0.0, 0.0, 1.0))
    n.normalize()
    if n.z < 0:
        n = -n
    return n


# ─────────────────────────────────────────────────────────────────────────────
# SVG Path Parser (Full M/L/H/V/C/S/Q/T/A/Z with compact arc flags)
# ─────────────────────────────────────────────────────────────────────────────

_SVG_CMD_RE = re.compile(r"[MmLlHhVvCcSsQqTtAaZz]")
_SVG_NUM_RE = re.compile(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?")


def _svg_arc_to_points(x1, y1, rx, ry, phi_deg, large_arc, sweep, x2, y2, segs_per_90=4):
    """Convert SVG endpoint elliptical arc to polyline points (excluding start, including end)."""
    rx, ry = abs(rx), abs(ry)
    if rx < 1e-7 or ry < 1e-7 or (abs(x1 - x2) < 1e-7 and abs(y1 - y2) < 1e-7):
        return [(x2, y2)]
    phi = math.radians(phi_deg % 360.0)
    cp, sp = math.cos(phi), math.sin(phi)
    dx2, dy2 = (x1 - x2) * 0.5, (y1 - y2) * 0.5
    x1p = cp * dx2 + sp * dy2
    y1p = -sp * dx2 + cp * dy2

    lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if lam > 1.0:
        s = math.sqrt(lam)
        rx *= s
        ry *= s

    num = max(0.0, rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p)
    den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
    coef = math.sqrt(num / den) if den > 1e-12 else 0.0
    if large_arc == sweep:
        coef = -coef
    cxp = coef * (rx * y1p / ry)
    cyp = coef * (-ry * x1p / rx)
    cx = cp * cxp - sp * cyp + (x1 + x2) * 0.5
    cy = sp * cxp + cp * cyp + (y1 + y2) * 0.5

    def vec_ang(ux, uy, vx, vy):
        dot = ux * vx + uy * vy
        mag = math.hypot(ux, uy) * math.hypot(vx, vy)
        c = max(-1.0, min(1.0, dot / mag if mag > 1e-12 else 1.0))
        a = math.acos(c)
        return -a if (ux * vy - uy * vx) < 0 else a

    ux, uy = (x1p - cxp) / rx, (y1p - cyp) / ry
    vx, vy = (-x1p - cxp) / rx, (-y1p - cyp) / ry
    theta1 = vec_ang(1.0, 0.0, ux, uy)
    dtheta = vec_ang(ux, uy, vx, vy)
    if not sweep and dtheta > 0:
        dtheta -= 2.0 * math.pi
    elif sweep and dtheta < 0:
        dtheta += 2.0 * math.pi

    steps = max(2, int(math.ceil(abs(dtheta) / (math.pi * 0.5) * segs_per_90)))
    out = []
    for i in range(1, steps + 1):
        t = theta1 + dtheta * (i / float(steps))
        ct, st = math.cos(t), math.sin(t)
        px = cp * (rx * ct) - sp * (ry * st) + cx
        py = sp * (rx * ct) + cp * (ry * st) + cy
        out.append((px, py))
    return out


def parse_svg_path(d, curve_steps=5, min_dist=0.14, max_seg=2.0):
    """Parse an SVG path string into a list of closed 2D polylines in SVG 24x24 space."""
    n = len(d)
    pos = 0

    def skip_ws():
        nonlocal pos
        while pos < n and d[pos] in " \t\r\n,":
            pos += 1

    def read_num():
        nonlocal pos
        skip_ws()
        m = _SVG_NUM_RE.match(d, pos)
        if not m:
            raise ValueError(f"Expected number at {pos} in SVG path: {d[pos:pos+20]!r}")
        pos = m.end()
        return float(m.group(0))

    def read_flag():
        nonlocal pos
        skip_ws()
        if pos >= n or d[pos] not in "01":
            raise ValueError(f"Expected flag at {pos} in SVG path: {d[pos:pos+20]!r}")
        v = int(d[pos])
        pos += 1
        return v

    def has_num():
        skip_ws()
        return pos < n and _SVG_NUM_RE.match(d, pos) is not None

    subpaths = []
    cur = []
    cx, cy = 0.0, 0.0
    sx, sy = 0.0, 0.0
    last_c = None
    last_q = None
    cmd = None

    def flush():
        nonlocal cur
        if len(cur) >= 3:
            cleaned = [cur[0]]
            for p in cur[1:]:
                if math.hypot(p[0] - cleaned[-1][0], p[1] - cleaned[-1][1]) >= min_dist:
                    cleaned.append(p)
            if len(cleaned) >= 2 and math.hypot(cleaned[0][0] - cleaned[-1][0], cleaned[0][1] - cleaned[-1][1]) < min_dist:
                cleaned.pop()
            if len(cleaned) >= 3:
                # Subdivide long straight edges so extruded shapes conform smoothly to curved gumdrop
                sub = []
                m = len(cleaned)
                for idx in range(m):
                    p0 = cleaned[idx]
                    p1 = cleaned[(idx + 1) % m]
                    sub.append(p0)
                    dist = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
                    if dist > max_seg:
                        steps = int(math.ceil(dist / max_seg))
                        for k in range(1, steps):
                            f = k / float(steps)
                            sub.append((p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f))
                subpaths.append(sub)
        cur = []

    while pos < n:
        skip_ws()
        if pos >= n:
            break
        if _SVG_CMD_RE.match(d, pos):
            cmd = d[pos]
            pos += 1
        elif cmd is None:
            break

        if cmd in "Zz":
            flush()
            cx, cy = sx, sy
            last_c = last_q = None
            cmd = None
            continue

        while True:
            if cmd in "Mm":
                x, y = read_num(), read_num()
                if cmd == "m":
                    x += cx
                    y += cy
                flush()
                cx, cy = x, y
                sx, sy = x, y
                cur = [(cx, cy)]
                last_c = last_q = None
                cmd = "L" if cmd == "M" else "l"
            elif cmd in "Ll":
                x, y = read_num(), read_num()
                if cmd == "l":
                    x += cx
                    y += cy
                cx, cy = x, y
                cur.append((cx, cy))
                last_c = last_q = None
            elif cmd in "Hh":
                x = read_num()
                cx = x + cx if cmd == "h" else x
                cur.append((cx, cy))
                last_c = last_q = None
            elif cmd in "Vv":
                y = read_num()
                cy = y + cy if cmd == "v" else y
                cur.append((cx, cy))
                last_c = last_q = None
            elif cmd in "Cc":
                x1, y1 = read_num(), read_num()
                x2, y2 = read_num(), read_num()
                x, y = read_num(), read_num()
                if cmd == "c":
                    x1 += cx
                    y1 += cy
                    x2 += cx
                    y2 += cy
                    x += cx
                    y += cy
                for i in range(1, curve_steps + 1):
                    t = i / float(curve_steps)
                    mt = 1.0 - t
                    px = mt**3 * cx + 3 * mt**2 * t * x1 + 3 * mt * t**2 * x2 + t**3 * x
                    py = mt**3 * cy + 3 * mt**2 * t * y1 + 3 * mt * t**2 * y2 + t**3 * y
                    cur.append((px, py))
                last_c = (x2, y2)
                last_q = None
                cx, cy = x, y
            elif cmd in "Ss":
                x2, y2 = read_num(), read_num()
                x, y = read_num(), read_num()
                if cmd == "s":
                    x2 += cx
                    y2 += cy
                    x += cx
                    y += cy
                if last_c is not None:
                    x1, y1 = 2 * cx - last_c[0], 2 * cy - last_c[1]
                else:
                    x1, y1 = cx, cy
                for i in range(1, curve_steps + 1):
                    t = i / float(curve_steps)
                    mt = 1.0 - t
                    px = mt**3 * cx + 3 * mt**2 * t * x1 + 3 * mt * t**2 * x2 + t**3 * x
                    py = mt**3 * cy + 3 * mt**2 * t * y1 + 3 * mt * t**2 * y2 + t**3 * y
                    cur.append((px, py))
                last_c = (x2, y2)
                last_q = None
                cx, cy = x, y
            elif cmd in "Qq":
                x1, y1 = read_num(), read_num()
                x, y = read_num(), read_num()
                if cmd == "q":
                    x1 += cx
                    y1 += cy
                    x += cx
                    y += cy
                for i in range(1, curve_steps + 1):
                    t = i / float(curve_steps)
                    mt = 1.0 - t
                    px = mt**2 * cx + 2 * mt * t * x1 + t**2 * x
                    py = mt**2 * cy + 2 * mt * t * y1 + t**2 * y
                    cur.append((px, py))
                last_q = (x1, y1)
                last_c = None
                cx, cy = x, y
            elif cmd in "Tt":
                x, y = read_num(), read_num()
                if cmd == "t":
                    x += cx
                    y += cy
                if last_q is not None:
                    x1, y1 = 2 * cx - last_q[0], 2 * cy - last_q[1]
                else:
                    x1, y1 = cx, cy
                for i in range(1, curve_steps + 1):
                    t = i / float(curve_steps)
                    mt = 1.0 - t
                    px = mt**2 * cx + 2 * mt * t * x1 + t**2 * x
                    py = mt**2 * cy + 2 * mt * t * y1 + t**2 * y
                    cur.append((px, py))
                last_q = (x1, y1)
                last_c = None
                cx, cy = x, y
            elif cmd in "Aa":
                rx, ry = read_num(), read_num()
                rot = read_num()
                la, sw = read_flag(), read_flag()
                x, y = read_num(), read_num()
                if cmd == "a":
                    x += cx
                    y += cy
                cur.extend(_svg_arc_to_points(cx, cy, rx, ry, rot, la, sw, x, y))
                cx, cy = x, y
                last_c = last_q = None
            else:
                break

            if not has_num():
                break

    flush()
    return subpaths


# ─────────────────────────────────────────────────────────────────────────────
# Scene & Material System (exact Mat_* naming contract for glbLoader.ts)
# ─────────────────────────────────────────────────────────────────────────────

COL_WHITE = (0.985, 0.988, 0.995)
COL_INK = hex_rgb("#10203a")
COL_LIGHT_INK = hex_rgb("#f4f6fb")
COL_BLUSH_TINT = (1.0, 128.0 / 255.0, 150.0 / 255.0)
COL_ALUMINUM = hex_rgb("#9aa6b8")
COL_BRASS = hex_rgb("#f2a623")


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0


class MaterialCache:
    def __init__(self):
        self._cache = {}

    def get(self, family, tag, srgb, alpha=1.0, emissive_srgb=None, emission_strength=1.8):
        key = (family, tag)
        if key in self._cache:
            return self._cache[key]

        name = f"Mat_{family}_{tag}"
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        lin = (
            srgb_to_linear_ch(srgb[0]),
            srgb_to_linear_ch(srgb[1]),
            srgb_to_linear_ch(srgb[2]),
            1.0,
        )
        bsdf.inputs["Base Color"].default_value = lin

        if family == "Vinyl":
            bsdf.inputs["Metallic"].default_value = 0.0
            bsdf.inputs["Roughness"].default_value = 0.68
            if "Specular IOR Level" in bsdf.inputs:
                bsdf.inputs["Specular IOR Level"].default_value = 0.24
        elif family == "Obsidian":
            bsdf.inputs["Metallic"].default_value = 0.04
            bsdf.inputs["Roughness"].default_value = 0.14
        elif family == "Brass":
            bsdf.inputs["Metallic"].default_value = 0.88
            bsdf.inputs["Roughness"].default_value = 0.28
        elif family == "Aluminum":
            bsdf.inputs["Metallic"].default_value = 0.86
            bsdf.inputs["Roughness"].default_value = 0.30
        elif family == "Crystal":
            bsdf.inputs["Metallic"].default_value = 0.0
            bsdf.inputs["Roughness"].default_value = 0.10
            bsdf.inputs["Alpha"].default_value = min(0.84, alpha)
        elif family == "Emissive":
            bsdf.inputs["Metallic"].default_value = 0.0
            bsdf.inputs["Roughness"].default_value = 0.25
            em = emissive_srgb if emissive_srgb is not None else srgb
            em_lin = (
                srgb_to_linear_ch(em[0]),
                srgb_to_linear_ch(em[1]),
                srgb_to_linear_ch(em[2]),
                1.0,
            )
            if "Emission Color" in bsdf.inputs:
                bsdf.inputs["Emission Color"].default_value = em_lin
            if "Emission Strength" in bsdf.inputs:
                bsdf.inputs["Emission Strength"].default_value = emission_strength

        if alpha < 0.999 and family != "Crystal":
            bsdf.inputs["Alpha"].default_value = alpha

        self._cache[key] = mat
        return mat


# ─────────────────────────────────────────────────────────────────────────────
# Figurine Builder — Clean IP 2.0 Sculpting & Rigged 6-Node Export
# ─────────────────────────────────────────────────────────────────────────────


class FigurineBuilder:
    def __init__(self, key):
        self.key = key
        self.mats = MaterialCache()
        self.groups = {
            "Body": [],
            "Arm_L": [],
            "Arm_R": [],
            "Leg_L": [],
            "Leg_R": [],
            "Accessory": [],
        }
        self.pivots = {
            "Body": pt(0.0, BASE_Y + 0.35 * BODY_H, 0.0),
            "Arm_L": pt(-0.34, BASE_Y + 0.45 * BODY_H, 0.01),
            "Arm_R": pt(0.34, BASE_Y + 0.45 * BODY_H, 0.01),
            "Leg_L": pt(-0.16, 0.15, 0.02),
            "Leg_R": pt(0.16, 0.15, 0.02),
            "Accessory": pt(0.0, TOP_Y + 0.06, 0.0),
        }
        self._id = 0
        self._allow_float = set()

    def allow_float(self, obj):
        if obj is not None:
            self._allow_float.add(obj.name)
        return obj

    def set_pivot(self, group, x, y_up, z_front):
        self.pivots[group] = pt(x, y_up, z_front)

    def _next_name(self, prefix):
        self._id += 1
        return f"{self.key}_{prefix}_{self._id}"

    def _register(self, group, obj, mat, smooth=True):
        bpy.context.collection.objects.link(obj)
        if obj.type == "MESH":
            if mat is not None:
                if obj.data.materials:
                    obj.data.materials[0] = mat
                else:
                    obj.data.materials.append(mat)
            if smooth:
                for p in obj.data.polygons:
                    p.use_smooth = True
        self.groups[group].append(obj)
        return obj

    def sphere(self, group, center, radii, mat, rot=(0, 0, 0), subdivisions=2, subsurf=0):
        """Smooth ellipsoid via Icosphere. `radii` are full diameters (dx, dy_up, dz_front)."""
        mesh = bpy.data.meshes.new(self._next_name("sph"))
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=subdivisions, radius=0.5)
        dx, dy_up, dz_front = radii
        bmesh.ops.scale(bm, vec=Vector((dx, dz_front, dy_up)), verts=bm.verts)
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(mesh.name, mesh)
        obj.location = pt(*center)
        obj.rotation_euler = rot_bl(*rot)
        self._register(group, obj, mat, smooth=True)
        if subsurf > 0:
            sub = obj.modifiers.new(name="Subsurf", type="SUBSURF")
            sub.levels = subsurf
            sub.render_levels = subsurf
        return obj

    def box(self, group, center, size, mat, rot=(0, 0, 0), bevel=0.012, bevel_segs=2):
        mesh = bpy.data.meshes.new(self._next_name("box"))
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        sx, sy_up, sz_front = size
        bmesh.ops.scale(bm, vec=Vector((sx, sz_front, sy_up)), verts=bm.verts)
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(mesh.name, mesh)
        obj.location = pt(*center)
        obj.rotation_euler = rot_bl(*rot)
        self._register(group, obj, mat, smooth=True)
        bw = min(bevel, min(size) * 0.42)
        if bw > 0.001:
            bev = obj.modifiers.new(name="Bevel", type="BEVEL")
            bev.width = bw
            bev.segments = bevel_segs
            bev.limit_method = "NONE"
            bev.miter_outer = "MITER_ARC"
        return obj

    def pill(self, group, center, size, mat, rot=(0, 0, 0), subsurf=1):
        min_dim = min(size)
        obj = self.box(group, center, size, mat, rot=rot, bevel=min_dim * 0.34, bevel_segs=1)
        if subsurf > 0:
            sub = obj.modifiers.new(name="Subsurf", type="SUBSURF")
            sub.levels = subsurf
            sub.render_levels = subsurf
        return obj

    def cyl(self, group, center, diam_x, height_y, diam_z, mat, rot=(0, 0, 0), segs=18, bevel=0.005):
        mesh = bpy.data.meshes.new(self._next_name("cyl"))
        bm = bmesh.new()
        bmesh.ops.create_cone(
            bm, cap_ends=True, cap_tris=False, segments=segs, radius1=0.5, radius2=0.5, depth=1.0
        )
        bmesh.ops.scale(bm, vec=Vector((diam_x, diam_z, height_y)), verts=bm.verts)
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(mesh.name, mesh)
        obj.location = pt(*center)
        obj.rotation_euler = rot_bl(*rot)
        self._register(group, obj, mat, smooth=True)
        bw = min(bevel, min(diam_x, diam_z, height_y) * 0.25)
        if bw > 0.0012:
            bev = obj.modifiers.new(name="Bevel", type="BEVEL")
            bev.width = bw
            bev.segments = 2
            bev.limit_method = "ANGLE"
            bev.angle_limit = math.radians(35)
        return obj

    def cone(self, group, center, diam_bottom, height_y, diam_top, mat, rot=(0, 0, 0), segs=16):
        mesh = bpy.data.meshes.new(self._next_name("cone"))
        bm = bmesh.new()
        bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=segs,
            radius1=diam_bottom * 0.5,
            radius2=max(0.002, diam_top * 0.5),
            depth=height_y,
        )
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(mesh.name, mesh)
        obj.location = pt(*center)
        obj.rotation_euler = rot_bl(*rot)
        self._register(group, obj, mat, smooth=True)
        return obj

    def torus(self, group, center, major_r, minor_r, mat, rot=(0, 0, 0), maj_segs=26, min_segs=10, scale=(1, 1, 1)):
        mesh = bpy.data.meshes.new(self._next_name("tor"))
        bm = bmesh.new()
        verts_grid = []
        sx, sy_up, sz_front = scale
        for i in range(maj_segs):
            theta = (2.0 * math.pi * i) / maj_segs
            ct, st = math.cos(theta), math.sin(theta)
            ring = []
            for j in range(min_segs):
                phi = (2.0 * math.pi * j) / min_segs
                cp, sp = math.cos(phi), math.sin(phi)
                r = major_r + minor_r * cp
                ring.append(bm.verts.new((r * ct * sx, r * st * sz_front, minor_r * sp * sy_up)))
            verts_grid.append(ring)
        for i in range(maj_segs):
            i2 = (i + 1) % maj_segs
            for j in range(min_segs):
                j2 = (j + 1) % min_segs
                bm.faces.new((verts_grid[i][j], verts_grid[i2][j], verts_grid[i2][j2], verts_grid[i][j2]))
        bm.normal_update()
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(mesh.name, mesh)
        obj.location = pt(*center)
        obj.rotation_euler = rot_bl(*rot)
        self._register(group, obj, mat, smooth=True)
        return obj

    def star4(self, group, center, rx, ry, rz, mat, rot=(0, 0, 0), inner=0.28):
        """Crisp sculpted 4-point sparkle star."""
        mesh = bpy.data.meshes.new(self._next_name("star4"))
        bm = bmesh.new()
        vf = bm.verts.new((0, -rz * 0.5, 0))
        vb = bm.verts.new((0, rz * 0.5, 0))
        ring = []
        for i in range(8):
            a = i * math.pi * 0.25
            sc = 1.0 if i % 2 == 0 else inner
            ring.append(bm.verts.new((math.sin(a) * rx * 0.5 * sc, 0, math.cos(a) * ry * 0.5 * sc)))
        for i in range(8):
            j = (i + 1) % 8
            bm.faces.new((vf, ring[j], ring[i]))
            bm.faces.new((vb, ring[i], ring[j]))
        bm.normal_update()
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(mesh.name, mesh)
        obj.location = pt(*center)
        obj.rotation_euler = rot_bl(*rot)
        self._register(group, obj, mat, smooth=True)
        return obj

    def curve_tube(self, group, points_r, mat, bevel_res=3, res_u=6, cyclic=False, poly=False):
        """3D smooth tube with variable radius per control point: [(x, y_up, z_front, r), ...]."""
        cdata = bpy.data.curves.new(self._next_name("crv"), type="CURVE")
        cdata.dimensions = "3D"
        cdata.resolution_u = res_u
        cdata.bevel_depth = 1.0
        cdata.bevel_resolution = bevel_res
        cdata.use_fill_caps = not cyclic
        spline = cdata.splines.new(type="POLY" if poly else "NURBS")
        spline.points.add(len(points_r) - 1)
        for idx, (x, y_up, z_front, r) in enumerate(points_r):
            p = pt(x, y_up, z_front)
            spline.points[idx].co = (p.x, p.y, p.z, 1.0)
            spline.points[idx].radius = r
        spline.use_cyclic_u = cyclic
        if not poly:
            spline.use_endpoint_u = not cyclic
            spline.order_u = min(4, len(points_r))

        cobj = bpy.data.objects.new(cdata.name, cdata)
        bpy.context.collection.objects.link(cobj)
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        mesh = bpy.data.meshes.new_from_object(cobj.evaluated_get(depsgraph))
        bpy.data.objects.remove(cobj, do_unlink=True)
        bpy.data.curves.remove(cdata, do_unlink=True)
        obj = bpy.data.objects.new(self._next_name("tube"), mesh)
        self._register(group, obj, mat, smooth=True)
        return obj

    def surface_extruded_2d(self, group, polylines_xy, mat, z_embed=0.009, z_proud=0.009, flat_z=None):
        """
        Triangulate 2D polylines with exact even-odd fill via Blender's 2D Curve engine,
        extrude cleanly, and conform onto the gumdrop front surface (or flat_z plane).
        polylines_xy: list of closed loops of (x_world, y_up_world).
        """
        if not polylines_xy:
            return None
        cdata = bpy.data.curves.new(self._next_name("svg"), type="CURVE")
        cdata.dimensions = "2D"
        cdata.fill_mode = "BOTH"
        half_t = (z_embed + z_proud) * 0.5
        cdata.extrude = half_t
        cdata.bevel_depth = 0.0
        for loop in polylines_xy:
            if len(loop) < 3:
                continue
            sp = cdata.splines.new(type="POLY")
            sp.points.add(len(loop) - 1)
            for idx, (x, y_up) in enumerate(loop):
                sp.points[idx].co = (x, y_up, 0.0, 1.0)
            sp.use_cyclic_u = True

        cobj = bpy.data.objects.new(cdata.name, cdata)
        bpy.context.collection.objects.link(cobj)
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        mesh = bpy.data.meshes.new_from_object(cobj.evaluated_get(depsgraph))
        bpy.data.objects.remove(cobj, do_unlink=True)
        bpy.data.curves.remove(cdata, do_unlink=True)

        # Subdivide wide flat spans with vertical/horizontal slices BEFORE warping onto convex gumdrop
        # so broad solid marks (codex, deepseek, codebuddy, gong) never let the belly poke through!
        bm = bmesh.new()
        bm.from_mesh(mesh)
        if bm.verts:
            xs = [v.co.x for v in bm.verts]
            ys = [v.co.y for v in bm.verts]
            min_x, max_x = min(xs), max(xs)
            min_y, max_y = min(ys), max(ys)
            if flat_z is None:
                step_x = 0.068
                if max_x - min_x > step_x:
                    nx = int((max_x - min_x) / step_x)
                    for i in range(1, nx + 1):
                        px = min_x + (max_x - min_x) * (i / float(nx + 1))
                        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
                        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=Vector((px, 0.0, 0.0)), plane_no=Vector((1.0, 0.0, 0.0)))
                step_y = 0.095
                if max_y - min_y > step_y:
                    ny = int((max_y - min_y) / step_y)
                    for i in range(1, ny + 1):
                        py = min_y + (max_y - min_y) * (i / float(ny + 1))
                        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
                        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=Vector((0.0, py, 0.0)), plane_no=Vector((0.0, 1.0, 0.0)))

        # Curve lives in Blender XY (x, y_up) with extrusion along Blender Z in [-half_t, +half_t].
        # Map (x, y_up, z_c) -> glTF (x, y_up, z_surf + z_offset) -> Blender (x, -(z_surf + z_offset), y_up).
        shift = (z_proud - z_embed) * 0.5
        for v in bm.verts:
            x = v.co.x
            y_up = v.co.y
            z_off = v.co.z + shift
            zs = flat_z if flat_z is not None else gumdrop_front_z(x, y_up)
            v.co = pt(x, y_up, zs + z_off)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(mesh)
        bm.free()

        obj = bpy.data.objects.new(self._next_name("emblem"), mesh)
        self._register(group, obj, mat, smooth=False)
        return obj

    # ── IP 2.0 Core Anatomy ───────────────────────────────────────────────────

    def add_gumdrop_body(self, body_rgb, gradient_hex=None):
        """
        Exact IP 2.0 matte gumdrop body lathed from figure.ts bezier silhouette.
        Supports seamless 13-band vertical gradient (used by CodeBuddy).
        """
        segs = 40
        prof = GUMDROP_PROFILE
        mesh = bpy.data.meshes.new(self._next_name("gumdrop"))
        bm = bmesh.new()

        rings = []
        v_bottom = bm.verts.new(pt(0.0, BASE_Y, 0.0))
        v_top = bm.verts.new(pt(0.0, TOP_Y, 0.0))

        # Interior profile rings (excluding bottom center index 0 and top center last)
        ring_ynorms = []
        for rn, yn in prof[1:-1]:
            rx = rn * BODY_W
            rz = rx * DEPTH_RATIO
            y_up = BASE_Y + yn * BODY_H
            ring = []
            for i in range(segs):
                th = (2.0 * math.pi * i) / segs
                ring.append(bm.verts.new(pt(math.sin(th) * rx, y_up, math.cos(th) * rz)))
            rings.append(ring)
            ring_ynorms.append(yn)

        # Materials setup
        if gradient_hex is not None:
            c_top = hex_rgb(gradient_hex[0])
            c_bot = hex_rgb(gradient_hex[1])
            n_bands = 13
            band_mats = []
            for b_idx in range(n_bands):
                f_down = b_idx / float(n_bands - 1)
                c = mix_rgb(c_top, c_bot, f_down)
                band_mats.append(self.mats.get("Vinyl", f"{self.key}_grad_{b_idx}", c))
            for m in band_mats:
                mesh.materials.append(m)

            def mat_idx_for_yn(yn):
                down = 1.0 - yn
                t = max(0.0, min(1.0, (down - 0.25) / 0.75))
                return min(n_bands - 1, int(round(t * (n_bands - 1))))
        else:
            m_body = self.mats.get("Vinyl", f"{self.key}_body", body_rgb)
            mesh.materials.append(m_body)

            def mat_idx_for_yn(_yn):
                return 0

        # Bottom cap fan
        r0 = rings[0]
        mi_bot = mat_idx_for_yn(0.0)
        for i in range(segs):
            j = (i + 1) % segs
            f = bm.faces.new((v_bottom, r0[j], r0[i]))
            f.material_index = mi_bot

        # Side quads
        for k in range(len(rings) - 1):
            ra, rb = rings[k], rings[k + 1]
            yn_mid = (ring_ynorms[k] + ring_ynorms[k + 1]) * 0.5
            mi = mat_idx_for_yn(yn_mid)
            for i in range(segs):
                j = (i + 1) % segs
                f = bm.faces.new((ra[i], ra[j], rb[j], rb[i]))
                f.material_index = mi

        # Top cap fan
        rl = rings[-1]
        mi_top = mat_idx_for_yn(1.0)
        for i in range(segs):
            j = (i + 1) % segs
            f = bm.faces.new((v_top, rl[i], rl[j]))
            f.material_index = mi_top

        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(mesh)
        bm.free()

        obj = bpy.data.objects.new(mesh.name, mesh)
        self._register("Body", obj, None, smooth=True)
        return obj

    def add_ip2_feet(self):
        """Two plump pillowed matte white oval feet flush at Y = 0, overlapping cleanly into gumdrop base."""
        m_white = self.mats.get("Vinyl", "white_foot", COL_WHITE)
        foot_x = 0.172
        foot_y = 0.068
        foot_z = 0.056
        self.set_pivot("Leg_L", -foot_x, 0.148, 0.02)
        self.set_pivot("Leg_R", foot_x, 0.148, 0.02)
        for grp, sign in (("Leg_L", -1), ("Leg_R", 1)):
            fx = sign * foot_x
            # Fuller rounded oval foot matching 2D IP 2.0 proportions
            self.sphere(grp, (fx, foot_y, foot_z), (0.268, 0.138, 0.305), m_white, subdivisions=2, subsurf=1)
            # Smooth white ankle bridge tucked cleanly into gumdrop bottom so walking/swinging never gaps
            self.cyl(grp, (fx, 0.115, 0.022), 0.125, 0.105, 0.125, m_white, segs=16, bevel=0.008)

    def add_ip2_arms(self, arm_rgb):
        """Natural gently-angled matte body-colored stubby arms + plump pillowed white mittens with seamless thumbs."""
        m_arm = self.mats.get("Vinyl", f"{self.key}_arm", arm_rgb)
        m_glove = self.mats.get("Vinyl", "white_glove", COL_WHITE)
        sh_y = BASE_Y + 0.45 * BODY_H
        sh_x = 0.355
        self.set_pivot("Arm_L", -sh_x, sh_y, 0.02)
        self.set_pivot("Arm_R", sh_x, sh_y, 0.02)
        for grp, sign in (("Arm_L", -1), ("Arm_R", 1)):
            # Natural downward-forward stubby arm curve (eliminates stiff sideways T-pose)
            pts = [
                (sign * 0.28, sh_y + 0.015, 0.005, 0.072),
                (sign * 0.38, sh_y - 0.035, 0.028, 0.070),
                (sign * 0.445, sh_y - 0.115, 0.062, 0.066),
                (sign * 0.468, sh_y - 0.155, 0.082, 0.060),
            ]
            self.curve_tube(grp, pts, m_arm, bevel_res=3, res_u=6)
            # Plump pillowed white mitten glove
            gx, gy, gz = sign * 0.478, sh_y - 0.192, 0.098
            self.sphere(grp, (gx, gy, gz), (0.192, 0.190, 0.178), m_glove, subdivisions=2, subsurf=1)
            # Snug inner-top-front thumb nub blended smoothly into mitten palm
            self.sphere(
                grp,
                (gx - sign * 0.066, gy + 0.044, gz + 0.044),
                (0.088, 0.092, 0.084),
                m_glove,
                subdivisions=2,
                subsurf=0,
            )

    def _curved_patch_from_loop(self, group, cx, cy, loop_xy, mat, z_embed=0.014, z_proud=0.014):
        """Build a smooth concentric-ring curved shell conformed onto the convex gumdrop front."""
        n = len(loop_xy)
        mesh = bpy.data.meshes.new(self._next_name("patch"))
        bm = bmesh.new()
        rings_f = []
        rings_b = []
        scales = (0.35, 0.72, 1.0)
        vc_f = bm.verts.new(pt(cx, cy, gumdrop_front_z(cx, cy) + z_proud))
        vc_b = bm.verts.new(pt(cx, cy, gumdrop_front_z(cx, cy) - z_embed))
        for sc in scales:
            rf, rb = [], []
            for lx, ly in loop_xy:
                px = cx + (lx - cx) * sc
                py = cy + (ly - cy) * sc
                zs = gumdrop_front_z(px, py)
                # Gentle pillowed bevel on outer ring
                zp = z_proud * (0.72 if sc == 1.0 else 1.0)
                rf.append(bm.verts.new(pt(px, py, zs + zp)))
                rb.append(bm.verts.new(pt(px, py, zs - z_embed)))
            rings_f.append(rf)
            rings_b.append(rb)
        # Front & back fans and ring bands
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((vc_f, rings_f[0][i], rings_f[0][j]))
            bm.faces.new((vc_b, rings_b[0][j], rings_b[0][i]))
        for k in range(len(scales) - 1):
            for i in range(n):
                j = (i + 1) % n
                bm.faces.new((rings_f[k][i], rings_f[k + 1][i], rings_f[k + 1][j], rings_f[k][j]))
                bm.faces.new((rings_b[k][j], rings_b[k + 1][j], rings_b[k + 1][i], rings_b[k][i]))
        # Side wall
        of, ob = rings_f[-1], rings_b[-1]
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((of[i], ob[i], ob[j], of[j]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(mesh.name, mesh)
        self._register(group, obj, mat, smooth=True)
        return obj

    def add_rounded_rect_plate(self, group, cx, cy, rw, rh, rad, mat, z_embed=0.016, z_proud=0.018):
        """Create a smooth curved rounded rectangle conformed onto the gumdrop front surface."""
        r = min(rad, rw * 0.48, rh * 0.48)
        hx, hy = rw * 0.5 - r, rh * 0.5 - r
        corners = [
            (cx + hx, cy + hy, 0.0, math.pi * 0.5),
            (cx - hx, cy + hy, math.pi * 0.5, math.pi),
            (cx - hx, cy - hy, math.pi, math.pi * 1.5),
            (cx + hx, cy - hy, math.pi * 1.5, math.pi * 2.0),
        ]
        raw = []
        for ox, oy, a0, a1 in corners:
            for i in range(5):
                a = a0 + (a1 - a0) * (i / 4.0)
                raw.append((ox + math.cos(a) * r, oy + math.sin(a) * r))
        # Subdivide long straight sides (top/bottom/left/right) so curved projection never chords through body
        loop = []
        m = len(raw)
        for i in range(m):
            p0 = raw[i]
            p1 = raw[(i + 1) % m]
            loop.append(p0)
            dist = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
            if dist > 0.055:
                steps = int(math.ceil(dist / 0.055))
                for k in range(1, steps):
                    f = k / float(steps)
                    loop.append((p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f))
        return self._curved_patch_from_loop(group, cx, cy, loop, mat, z_embed=z_embed, z_proud=z_proud)

    def add_ip2_face(self, look, body_rgb):
        """Conformed IP 2.0 face: optional visor plate, dot eyes, cheeks, brows, smile/beak/wavy."""
        plate = look.get("plate")
        z_lift = 0.0
        if plate:
            m_plate = self.mats.get("Vinyl", f"{self.key}_plate", hex_rgb(plate["fill"]))
            self.add_rounded_rect_plate(
                "Body",
                0.0,
                BASE_Y + 0.71 * BODY_H,
                0.64 * BODY_W,
                0.285 * BODY_H,
                0.12 * BODY_W,
                m_plate,
                z_embed=0.016,
                z_proud=0.018,
            )
            z_lift = 0.017

        ink_hex = (plate["ink"] if plate else None) or look.get("ink") or "#10203a"
        is_light_ink = ink_hex.lower() == "#f4f6fb"
        if is_light_ink:
            m_ink = self.mats.get("Vinyl", "light_eye", COL_LIGHT_INK)
        else:
            m_ink = self.mats.get("Obsidian", "dark_eye", COL_INK)

        ey = BASE_Y + 0.72 * BODY_H
        ex = 0.148 * BODY_W
        eye_w = 0.092 * BODY_W  # Cute vertically-oval expressive eyes matching Round 1 2D
        eye_h = 0.105 * BODY_W
        m_catch = self.mats.get("Vinyl", "eye_catchlight", COL_WHITE)

        # Cheeks (alpha-premixed matte vinyl blush)
        if look.get("cheeks"):
            blush_rgb = mix_rgb(body_rgb, COL_BLUSH_TINT, 0.56)
            m_blush = self.mats.get("Vinyl", f"{self.key}_blush", blush_rgb)
            chy = BASE_Y + 0.65 * BODY_H
            chx = 0.258 * BODY_W
            for s in (-1, 1):
                z_s = gumdrop_front_z(s * chx, chy) + z_lift
                yaw = -s * 0.42
                self.sphere(
                    "Body",
                    (s * chx, chy, z_s + 0.002),
                    (0.108 * BODY_W, 0.070 * BODY_W, 0.024),
                    m_blush,
                    rot=(0.0, yaw, 0.0),
                    subdivisions=2,
                )

        # Vertically-oval expressive eyes with subtle matte catch-dot on dark ink eyes
        for s in (-1, 1):
            z_s = gumdrop_front_z(s * ex, ey) + z_lift
            yaw = -s * 0.22
            self.sphere(
                "Body",
                (s * ex, ey, z_s + 0.005),
                (eye_w, eye_h, 0.042),
                m_ink,
                rot=(0.0, yaw, 0.0),
                subdivisions=2,
            )
            if not is_light_ink:
                cx_dot = s * ex - eye_w * 0.20
                cy_dot = ey + eye_h * 0.22
                self.sphere(
                    "Body",
                    (cx_dot, cy_dot, z_s + 0.021),
                    (eye_w * 0.28, eye_w * 0.28, 0.018),
                    m_catch,
                    rot=(0.0, yaw, 0.0),
                    subdivisions=1,
                )

        # Brows (stern or worry)
        brow = look.get("brow")
        if brow:
            k = 1.0 if brow == "stern" else -1.0
            r = 0.046 * BODY_W
            for s in (-1, 1):
                x0 = s * (ex + r * 1.48)
                y0 = ey + r * (1.88 + 0.44 * k)
                x1 = s * (ex - r * 0.72)
                y1 = ey + r * (1.88 - 0.44 * k)
                xm, ym = (x0 + x1) * 0.5, (y0 + y1) * 0.5
                pts = [
                    (x0, y0, gumdrop_front_z(x0, y0) + z_lift + 0.007, 0.013),
                    (xm, ym, gumdrop_front_z(xm, ym) + z_lift + 0.009, 0.013),
                    (x1, y1, gumdrop_front_z(x1, y1) + z_lift + 0.007, 0.013),
                ]
                self.curve_tube("Body", pts, m_ink, bevel_res=2, res_u=4)

        # Mouth
        my = BASE_Y + 0.63 * BODY_H
        mouth = look.get("mouth")
        if mouth == "beak":
            m_beak = self.mats.get("Vinyl", "goose_beak", hex_rgb("#f5a524"))
            z_s = gumdrop_front_z(0.0, my) + z_lift
            mesh = bpy.data.meshes.new(self._next_name("beak"))
            bm = bmesh.new()
            hw = 0.072 * BODY_W
            hh = 0.042 * BODY_W
            v_l = bm.verts.new(pt(-hw, my + hh * 0.85, z_s - 0.010))
            v_r = bm.verts.new(pt(hw, my + hh * 0.85, z_s - 0.010))
            v_b = bm.verts.new(pt(0.0, my - hh * 1.15, z_s - 0.006))
            v_tip = bm.verts.new(pt(0.0, my - hh * 0.1, z_s + 0.058))
            bm.faces.new((v_l, v_r, v_tip))
            bm.faces.new((v_r, v_b, v_tip))
            bm.faces.new((v_b, v_l, v_tip))
            bm.faces.new((v_l, v_b, v_r))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(mesh)
            bm.free()
            obj = bpy.data.objects.new(mesh.name, mesh)
            self._register("Body", obj, m_beak, smooth=True)
            bev = obj.modifiers.new(name="Bevel", type="BEVEL")
            bev.width = 0.009
            bev.segments = 2
        elif mouth == "wavy":
            pts = []
            for i in range(9):
                u = (i / 8.0) * 2.0 - 1.0
                mx = u * 0.074 * BODY_W
                my_i = my + math.sin(u * math.pi) * 0.017 * BODY_W
                zs = gumdrop_front_z(mx, my_i) + z_lift
                pts.append((mx, my_i, zs + 0.007, 0.0125))
            self.curve_tube("Body", pts, m_ink, bevel_res=2, res_u=5)
        else:
            # Crisp readable IP 2.0 smile arc embedded cleanly into surface or visor plate
            pts = []
            for i in range(7):
                u = (i / 6.0) * 2.0 - 1.0
                mx = u * 0.060 * BODY_W
                my_i = my + (u * u - 0.5) * 0.032 * BODY_W
                zs = gumdrop_front_z(mx, my_i) + z_lift
                pts.append((mx, my_i, zs + 0.004, 0.014))
            self.curve_tube("Body", pts, m_ink, bevel_res=2, res_u=5)

    def add_chest_mark(self, paths, y_norm=0.33, size_ratio=0.35):
        """Extrude official 24x24 SVG chest mark paths cleanly onto the gumdrop chest."""
        if not paths:
            return
        m_mark = self.mats.get("Vinyl", "chest_mark", COL_WHITE)
        scale = (size_ratio * BODY_W) / 24.0
        cy = BASE_Y + y_norm * BODY_H
        for d in paths:
            loops_24 = parse_svg_path(d, curve_steps=3, min_dist=0.38, max_seg=3.6)
            loops_world = [
                [((sx - 12.0) * scale, cy + (12.0 - sy) * scale) for (sx, sy) in loop]
                for loop in loops_24
            ]
            self.surface_extruded_2d("Body", loops_world, m_mark, z_embed=0.012, z_proud=0.012)

    # ── All 34 IP 2.0 Wearables ───────────────────────────────────────────────

    def _add_chest_badge_base(self, cx, cy, r):
        """Round matte white circular badge mounted smoothly on chest-right."""
        m_white = self.mats.get("Vinyl", "badge_white", COL_WHITE)
        loop = [(cx + math.cos(a) * r, cy + math.sin(a) * r) for a in (i * math.pi * 2 / 20 for i in range(20))]
        self._curved_patch_from_loop("Body", cx, cy, loop, m_white, z_embed=0.014, z_proud=0.014)

    def _add_neck_band(self, y_norm, thickness, fill_rgb, tag):
        """Wrap a smooth thick band/scarf all the way around the gumdrop at height y_norm."""
        m = self.mats.get("Vinyl", tag, fill_rgb)
        rx, rz = gumdrop_radii(y_norm)
        cy = BASE_Y + y_norm * BODY_H
        pts = []
        n = 24
        for i in range(n):
            th = (2.0 * math.pi * i) / n
            pts.append((math.sin(th) * (rx + 0.010), cy, math.cos(th) * (rz + 0.010), thickness))
        return self.curve_tube("Body", pts, m, bevel_res=3, res_u=4, cyclic=True)

    def add_wear(self, wear_key, look):
        W, H = BODY_W, BODY_H

        if wear_key == "tuft":
            m = self.mats.get("Vinyl", "claude_tuft", hex_rgb("#f59a32"))
            m_hi = self.mats.get("Vinyl", "claude_tuft_hi", hex_rgb("#ffbe62"))
            self.set_pivot("Accessory", 0.0, TOP_Y, 0.0)
            # Three sculpted teardrop flame-curls rooted cleanly into crown
            for ox, oy, tip_x, tip_y, r0 in (
                (-0.075, 0.94, -0.145, 1.07, 0.048),
                (0.0, 0.96, 0.0, 1.15, 0.058),
                (0.075, 0.94, 0.145, 1.07, 0.048),
            ):
                pts = [
                    (ox * W, BASE_Y + oy * H, 0.01, r0),
                    ((ox + tip_x) * 0.5 * W, BASE_Y + (oy + tip_y) * 0.5 * H, 0.015, r0 * 0.78),
                    (tip_x * W, BASE_Y + tip_y * H, 0.01, r0 * 0.24),
                ]
                self.curve_tube("Accessory", pts, m, bevel_res=3, res_u=5)
            self.sphere("Accessory", (0.0, BASE_Y + 1.035 * H, 0.036), (0.085 * W, 0.095 * W, 0.052 * W), m_hi, subdivisions=2)

        elif wear_key == "earPods":
            m_out = self.mats.get("Vinyl", "codex_pod", hex_rgb("#cbc2ff"))
            m_in = self.mats.get("Vinyl", "codex_pod_in", hex_rgb("#9b8cff"))
            py = BASE_Y + 0.72 * H
            rx, _ = gumdrop_radii(0.72)
            for s in (-1, 1):
                self.pill("Body", (s * (rx + 0.02), py, 0.0), (0.105 * W, 0.21 * W, 0.145 * W), m_out, subsurf=1)
                self.pill("Body", (s * (rx + 0.055), py, 0.0), (0.045 * W, 0.11 * W, 0.075 * W), m_in, subsurf=1)

        elif wear_key == "statusDot":
            m = self.mats.get("Emissive", "codex_dot", hex_rgb("#2dd4bf"), emissive_srgb=hex_rgb("#5eead4"), emission_strength=1.2)
            cx, cy, cz = 0.35 * W, BASE_Y + 1.01 * H, 0.05
            self.set_pivot("Accessory", cx, cy, cz)
            self.allow_float(self.sphere("Accessory", (cx, cy, cz), (0.098 * W, 0.098 * W, 0.098 * W), m, subdivisions=2))

        elif wear_key == "sparkles":
            m = self.mats.get("Emissive", "gemini_star", hex_rgb("#4f8aff"), emissive_srgb=hex_rgb("#8cb8ff"), emission_strength=0.95)
            cx, cy, cz = 0.44 * W, BASE_Y + 1.03 * H, 0.05
            self.set_pivot("Accessory", cx, cy, cz)
            self.allow_float(self.star4("Accessory", (cx, cy, cz), 0.29 * W, 0.29 * W, 0.078 * W, m, rot=(0, -0.18, 0)))
            self.allow_float(
                self.star4("Accessory", (0.58 * W, BASE_Y + 0.87 * H, 0.07), 0.17 * W, 0.17 * W, 0.050 * W, m, rot=(0, -0.18, 0))
            )

        elif wear_key == "hood":
            # Cozy fitted matte off-white hoodie hugging the upper gumdrop down to shoulders, with oval teal face opening
            m_hood = self.mats.get("Vinyl", "cb_hood", hex_rgb("#f4f6fa"))
            m_rim = self.mats.get("Vinyl", "cb_hood_rim", hex_rgb("#d6deec"))
            m_white = self.mats.get("Vinyl", "cb_string", COL_WHITE)
            m_tip = self.mats.get("Vinyl", "cb_tip", hex_rgb("#6c4dff"))

            face_y = BASE_Y + 0.71 * H
            mesh = bpy.data.meshes.new(self._next_name("hood_shell"))
            bm = bmesh.new()
            n_phi = 24
            n_lat = 9
            lat_params = [
                (0.64, 0.96, 0.96, 0.98),  # inner edge tucked softly onto teal face
                (0.68, 1.04, 1.04, 1.05),  # front rolled rim
            ]
            for k in range(n_lat):
                t = k / float(n_lat - 1)
                a = 0.74 + (math.pi - 0.74) * t
                lat_params.append((a, 1.07, 1.06, 1.09))

            rings = []
            for a, sx, sy, sz in lat_params[:-1]:
                sa, ca = math.sin(a), math.cos(a)
                ring = []
                for j in range(n_phi):
                    phi = (2.0 * math.pi * j) / n_phi
                    ux, uy = math.cos(phi) * sa, math.sin(phi) * sa
                    uz = ca
                    # Taper wider at cheeks/shoulders, snugger over dome crown like a real hoodie
                    y_raw = face_y + uy * 0.305 * H * sy
                    yn_est = max(0.45, min(1.0, (y_raw - BASE_Y) / H))
                    rx_g, rz_g = gumdrop_radii(yn_est)
                    rx_fit = max(0.44 * W, rx_g * 1.07)
                    rz_fit = max(0.40 * BODY_D, rz_g * 1.08)
                    px = ux * rx_fit * sx
                    py = y_raw
                    pz = -0.015 + uz * rz_fit * sz
                    # Smooth lower collar line: dips slightly at back/sides, stays clear above chest mark in front
                    min_y = BASE_Y + (0.50 * H if pz > 0.0 else 0.44 * H)
                    if py < min_y:
                        py = min_y
                    ring.append(bm.verts.new(pt(px, py, pz)))
                rings.append(ring)

            v_back = bm.verts.new(pt(0.0, face_y, -0.015 - 0.45 * BODY_D * 1.09))
            for k in range(len(rings) - 1):
                ra, rb = rings[k], rings[k + 1]
                for j in range(n_phi):
                    j2 = (j + 1) % n_phi
                    bm.faces.new((ra[j], rb[j], rb[j2], ra[j2]))
            rl = rings[-1]
            for j in range(n_phi):
                j2 = (j + 1) % n_phi
                bm.faces.new((rl[j], v_back, rl[j2]))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(mesh)
            bm.free()
            obj = bpy.data.objects.new(mesh.name, mesh)
            self._register("Body", obj, m_hood, smooth=True)

            # Soft rolled light-slate trim ring right around the oval face opening
            rim_pts = []
            for j in range(26):
                phi = (2.0 * math.pi * j) / 26
                ux, uy = math.cos(phi) * math.sin(0.66), math.sin(phi) * math.sin(0.66)
                py = max(BASE_Y + 0.50 * H, face_y + uy * 0.305 * H * 1.02)
                yn_est = max(0.45, min(1.0, (py - BASE_Y) / H))
                rx_g, rz_g = gumdrop_radii(yn_est)
                px = ux * max(0.44 * W, rx_g * 1.05) * 1.01
                pz = -0.015 + math.cos(0.66) * max(0.40 * BODY_D, rz_g * 1.06) * 1.04
                rim_pts.append((px, py, pz, 0.020))
            self.curve_tube("Body", rim_pts, m_rim, bevel_res=3, res_u=4, cyclic=True)

            # Drawstrings hanging either side of the chest mark with purple tips
            for s in (-1, 1):
                dx = s * 0.255 * W
                y_top = BASE_Y + 0.505 * H
                y_bot = BASE_Y + 0.35 * H
                pts = [
                    (dx * 0.94, y_top, gumdrop_front_z(dx * 0.94, y_top) + 0.012, 0.013),
                    (dx, (y_top + y_bot) * 0.5, gumdrop_front_z(dx, (y_top + y_bot) * 0.5) + 0.014, 0.012),
                    (dx * 1.02, y_bot, gumdrop_front_z(dx * 1.02, y_bot) + 0.014, 0.012),
                ]
                self.curve_tube("Body", pts, m_white, bevel_res=2, res_u=4)
                self.sphere(
                    "Body",
                    (dx * 1.02, y_bot - 0.015, gumdrop_front_z(dx * 1.02, y_bot - 0.015) + 0.016),
                    (0.044, 0.048, 0.044),
                    m_tip,
                    subdivisions=2,
                )

        elif wear_key == "cube":
            m_w = self.mats.get("Vinyl", "pi_cube", COL_WHITE)
            m_eye = self.mats.get("Obsidian", "dark_eye", COL_INK)
            cx, cy, cz = 0.53 * W, BASE_Y + 0.87 * H, 0.06
            self.set_pivot("Accessory", cx, cy, cz)
            sz = 0.215 * W
            self.allow_float(self.box("Accessory", (cx, cy, cz), (sz, sz, sz), m_w, rot=(0.08, -0.22, -0.06), bevel=0.032, bevel_segs=3))
            for s in (-1, 1):
                self.allow_float(
                    self.sphere(
                        "Accessory",
                        (cx + s * 0.040 * W, cy + 0.014, cz + sz * 0.50),
                        (0.036 * W, 0.038 * W, 0.022 * W),
                        m_eye,
                        subdivisions=1,
                    )
                )
            # Crisp curved smile on Pi's companion cube matching Round 1 2D
            smile_pts = [
                (cx - 0.032 * W, cy - 0.018, cz + sz * 0.50, 0.0095),
                (cx, cy - 0.032, cz + sz * 0.52, 0.0095),
                (cx + 0.032 * W, cy - 0.018, cz + sz * 0.50, 0.0095),
            ]
            self.allow_float(self.curve_tube("Accessory", smile_pts, m_eye, bevel_res=2, res_u=4))

        elif wear_key == "wave":
            m_w = self.mats.get("Vinyl", "ds_wave", hex_rgb("#7fc3ff"))
            m_foam = self.mats.get("Vinyl", "ds_foam", hex_rgb("#d5eeff"))
            m_bub = self.mats.get("Emissive", "ds_bubble", hex_rgb("#7fc8ff"), emissive_srgb=hex_rgb("#bce4ff"), emission_strength=0.45)
            self.set_pivot("Accessory", 0.0, TOP_Y, 0.0)
            pts = [
                (-0.31 * W, BASE_Y + 0.90 * H, 0.02, 0.028),
                (-0.13 * W, BASE_Y + 1.02 * H, 0.02, 0.056),
                (0.09 * W, BASE_Y + 1.06 * H, 0.02, 0.064),
                (0.27 * W, BASE_Y + 1.01 * H, 0.02, 0.048),
                (0.35 * W, BASE_Y + 0.94 * H, 0.02, 0.024),
                (0.22 * W, BASE_Y + 0.92 * H, 0.02, 0.018),
            ]
            self.curve_tube("Accessory", pts, m_w, bevel_res=3, res_u=6)
            foam_pts = [
                (-0.18 * W, BASE_Y + 0.96 * H, 0.065, 0.016),
                (0.02 * W, BASE_Y + 1.04 * H, 0.072, 0.022),
                (0.20 * W, BASE_Y + 0.99 * H, 0.062, 0.015),
            ]
            self.curve_tube("Accessory", foam_pts, m_foam, bevel_res=2, res_u=5)
            # Two crisp luminous sea-foam bubbles upper-right
            self.allow_float(self.sphere("Accessory", (0.42 * W, BASE_Y + 1.04 * H, 0.04), (0.085 * W, 0.085 * W, 0.085 * W), m_bub, subdivisions=2))
            self.allow_float(self.sphere("Accessory", (0.52 * W, BASE_Y + 1.15 * H, 0.04), (0.114 * W, 0.114 * W, 0.114 * W), m_bub, subdivisions=2))

        elif wear_key == "halo":
            m = self.mats.get("Emissive", "ag_halo", hex_rgb("#b9a8ff"), emissive_srgb=hex_rgb("#d6ccff"), emission_strength=0.72)
            cy = BASE_Y + 1.13 * H
            self.set_pivot("Accessory", 0.0, cy, 0.0)
            self.allow_float(
                self.torus("Accessory", (0.0, cy, 0.0), 0.26 * W, 0.032 * W, m, rot=(0.06, 0.0, -0.22), maj_segs=32, min_segs=12)
            )

        elif wear_key == "led":
            m = self.mats.get("Emissive", "oc_led", hex_rgb("#4ade80"), emission_strength=1.5)
            lx, ly = 0.22 * W, BASE_Y + 0.625 * H
            zs = gumdrop_front_z(lx, ly) + 0.016
            self.sphere("Body", (lx, ly, zs + 0.002), (0.056 * W, 0.056 * W, 0.032 * W), m, subdivisions=2)

        elif wear_key == "crown":
            m = self.mats.get("Vinyl", "qwen_crown", hex_rgb("#95c4ff"))
            m_pearl = self.mats.get("Vinyl", "qwen_pearl", hex_rgb("#dcebff"))
            base_y = BASE_Y + 0.945 * H
            self.set_pivot("Accessory", 0.0, base_y + 0.05, 0.0)
            # Plump circular band seated solidly into crown dome
            self.torus("Accessory", (0.0, base_y, 0.0), 0.195 * W, 0.046 * W, m, maj_segs=28, min_segs=12)
            # Chunky rounded 5-point royal crown peaks with pearl tips matching Round 1 2D
            peaks = [
                (0.0, 0.175 * H, 0.125 * W),
                (0.88, 0.140 * H, 0.105 * W),
                (-0.88, 0.140 * H, 0.105 * W),
                (2.25, 0.130 * H, 0.098 * W),
                (-2.25, 0.130 * H, 0.098 * W),
            ]
            for ang, ph, bw in peaks:
                px = math.sin(ang) * 0.19 * W
                pz = math.cos(ang) * 0.19 * W
                self.cone("Accessory", (px, base_y + ph * 0.48, pz), bw, ph, 0.038 * W, m, segs=14)
                self.sphere("Accessory", (px, base_y + ph * 0.98, pz), (0.054 * W, 0.054 * W, 0.054 * W), m_pearl, subdivisions=2)

        elif wear_key == "moon":
            m = self.mats.get("Emissive", "kimi_moon", hex_rgb("#ffc93c"), emissive_srgb=hex_rgb("#ffd66b"), emission_strength=0.45)
            m_st = self.mats.get("Emissive", "kimi_star", hex_rgb("#ffe89e"), emission_strength=0.75)
            cx, cy, cz = 0.35 * W, BASE_Y + 1.03 * H, 0.04
            self.set_pivot("Accessory", cx, cy, cz)
            r = 0.11 * W
            pts = []
            steps = 13
            for i in range(steps):
                t = i / float(steps - 1)
                ang = math.radians(55 + t * 230)
                rad = 0.038 * W * math.sin(t * math.pi) ** 0.7 + 0.007 * W
                pts.append((cx + math.cos(ang) * r, cy + math.sin(ang) * r, cz, rad))
            self.allow_float(self.curve_tube("Accessory", pts, m, bevel_res=3, res_u=6))
            self.allow_float(self.star4("Accessory", (cx + 0.08 * W, cy + 0.06 * W, cz + 0.02), 0.085 * W, 0.085 * W, 0.03 * W, m_st))

        elif wear_key == "feathers":
            m = self.mats.get("Vinyl", "goose_feather", COL_WHITE)
            self.set_pivot("Accessory", 0.0, TOP_Y, 0.0)
            for ox, oy, rz in ((-0.068, 1.01, 0.42), (0.0, 1.05, 0.0), (0.068, 1.01, -0.42)):
                self.sphere(
                    "Accessory",
                    (ox * W, BASE_Y + oy * H, 0.01),
                    (0.064 * W, 0.175 * W, 0.056 * W),
                    m,
                    rot=(0.0, 0.0, rz),
                    subdivisions=2,
                )

        elif wear_key == "goggles":
            m_frame = self.mats.get("Aluminum", "cop_goggle", hex_rgb("#5fb6eb"))
            m_lens = self.mats.get("Crystal", "cop_lens", hex_rgb("#b9e6ff"), alpha=0.82)
            self._add_neck_band(0.87, 0.024, hex_rgb("#3c95cc"), "cop_strap")
            gy = BASE_Y + 0.905 * H
            for s in (-1, 1):
                gx = s * 0.142 * W
                zs = gumdrop_front_z(gx, gy)
                yaw = -s * 0.28
                rot = (math.pi * 0.5 - 0.30, yaw, 0.0)
                self.torus("Body", (gx, gy, zs + 0.018), 0.092 * W, 0.022 * W, m_frame, rot=rot, maj_segs=24, min_segs=10)
                self.cyl("Body", (gx, gy, zs + 0.014), 0.172 * W, 0.028 * W, 0.172 * W, m_lens, rot=rot, segs=20)

        elif wear_key == "scarf":
            self._add_neck_band(0.50, 0.048, hex_rgb("#7cc8f2"), "cop_scarf")
            m_tail = self.mats.get("Vinyl", "cop_scarf_tail", hex_rgb("#5eb2e6"))
            cy = BASE_Y + 0.49 * H
            rx, rz = gumdrop_radii(0.50)
            # Sculpted side scarf knot
            self.pill("Body", (rx * 0.65, cy, rz * 0.72), (0.11 * W, 0.13 * W, 0.09 * W), m_tail, subsurf=1)
            pts = [
                (rx * 0.85, cy, rz * 0.42, 0.040),
                (rx + 0.08, cy - 0.03, rz * 0.30, 0.036),
                (rx + 0.18, cy - 0.08, rz * 0.14, 0.024),
            ]
            self.curve_tube("Body", pts, m_tail, bevel_res=3, res_u=5)

        elif wear_key == "orb":
            # Crisp warm glowing amber orb (no milky crystal shell muting #FFB224)
            m_core = self.mats.get("Emissive", "gong_orb", hex_rgb("#ffb224"), emissive_srgb=hex_rgb("#ffb224"), emission_strength=1.2)
            cy = BASE_Y + 1.15 * H
            self.set_pivot("Accessory", 0.0, cy, 0.0)
            self.allow_float(self.sphere("Accessory", (0.0, cy, 0.0), (0.195 * W, 0.195 * W, 0.195 * W), m_core, subdivisions=2))

        elif wear_key == "cloudScarf":
            self._add_neck_band(0.50, 0.046, hex_rgb("#b5beff"), "ham_scarf")
            m_tail = self.mats.get("Vinyl", "ham_scarf_tail", hex_rgb("#9fa9ff"))
            m_cloud = self.mats.get("Vinyl", "ham_cloud", COL_WHITE)
            cy = BASE_Y + 0.49 * H
            rx, rz = gumdrop_radii(0.50)
            pts = [
                (-rx * 0.85, cy, rz * 0.40, 0.038),
                (-(rx + 0.08), cy - 0.03, rz * 0.30, 0.034),
                (-(rx + 0.17), cy - 0.08, rz * 0.15, 0.024),
            ]
            self.curve_tube("Body", pts, m_tail, bevel_res=3, res_u=5)
            for ox in (-0.23, 0.02, 0.25):
                px = ox * W
                zs = gumdrop_front_z(px, cy) + 0.048
                for dx, dy, dr in ((-0.030, -0.004, 0.040), (0.0, 0.012, 0.052), (0.030, -0.004, 0.040)):
                    self.sphere("Body", (px + dx, cy + dy, zs), (dr, dr, dr * 0.78), m_cloud, subdivisions=1)

        elif wear_key == "thought":
            m_w = self.mats.get("Vinyl", "ham_thought", COL_WHITE)
            m_rim = self.mats.get("Vinyl", "ham_thought_rim", hex_rgb("#96a2ff"))
            cx, cy, cz = 0.46 * W, BASE_Y + 1.14 * H, 0.04
            self.set_pivot("Accessory", cx, cy, cz)
            for ox, oy, r in ((0.31, 1.00, 0.056), (0.39, 1.07, 0.078)):
                self.allow_float(self.sphere("Accessory", (ox * W, BASE_Y + oy * H, cz), (r * W, r * W, r * W), m_w, subdivisions=2))
                self.allow_float(self.sphere("Accessory", (ox * W, BASE_Y + oy * H, cz - 0.012), (r * 1.18 * W, r * 1.18 * W, r * 0.75 * W), m_rim, subdivisions=1))
            for dx, dy, dr in ((-0.07, -0.01, 0.118), (0.0, 0.025, 0.148), (0.07, -0.01, 0.118)):
                self.allow_float(self.sphere("Accessory", (cx + dx * W, cy + dy * W, cz), (dr * W, dr * W, dr * 0.85 * W), m_w, subdivisions=2))
                self.allow_float(self.sphere("Accessory", (cx + dx * W, cy + dy * W, cz - 0.014), (dr * 1.16 * W, dr * 1.16 * W, dr * 0.68 * W), m_rim, subdivisions=1))

        elif wear_key == "braces":
            m_w = self.mats.get("Vinyl", "braces_white", COL_WHITE)
            m_bg = self.mats.get("Vinyl", "braces_edge", hex_rgb("#4d5768"))
            self.set_pivot("Accessory", 0.0, BASE_Y + 0.75 * H, 0.0)
            for s in (-1, 1):
                bx = s * 0.495 * W
                inw = -s * 0.076 * W
                outw = s * 0.068 * W
                pts_f = [
                    (bx + inw, BASE_Y + 0.925 * H, 0.03, 0.025),
                    (bx + inw * 0.25, BASE_Y + 0.91 * H, 0.03, 0.025),
                    (bx, BASE_Y + 0.86 * H, 0.03, 0.025),
                    (bx, BASE_Y + 0.795 * H, 0.03, 0.025),
                    (bx + outw * 0.65, BASE_Y + 0.762 * H, 0.03, 0.025),
                    (bx + outw, BASE_Y + 0.75 * H, 0.03, 0.025),
                    (bx + outw * 0.65, BASE_Y + 0.738 * H, 0.03, 0.025),
                    (bx, BASE_Y + 0.705 * H, 0.03, 0.025),
                    (bx, BASE_Y + 0.64 * H, 0.03, 0.025),
                    (bx + inw * 0.25, BASE_Y + 0.59 * H, 0.03, 0.025),
                    (bx + inw, BASE_Y + 0.575 * H, 0.03, 0.025),
                ]
                pts_b = [(x, y, z - 0.012, r * 1.32) for (x, y, z, r) in pts_f]
                self.allow_float(self.curve_tube("Accessory", pts_f, m_w, bevel_res=3, res_u=4, poly=True))
                self.allow_float(self.curve_tube("Accessory", pts_b, m_bg, bevel_res=3, res_u=4, poly=True))

        elif wear_key == "headphones":
            m_w = self.mats.get("Vinyl", "hp_white", COL_WHITE)
            m_pad = self.mats.get("Vinyl", "hp_pad", hex_rgb("#d8dee9"))
            # Over-the-crown arch band
            band_pts = []
            for i in range(13):
                a = math.pi * (i / 12.0)  # 0 (right) -> pi (left)
                px = math.cos(a) * 0.47 * W
                py = BASE_Y + 0.70 * H + math.sin(a) * 0.37 * H
                band_pts.append((px, py, 0.0, 0.030))
            self.curve_tube("Body", band_pts, m_w, bevel_res=3, res_u=5)
            # Plush ear cups hugging sides of head
            for s in (-1, 1):
                ey = BASE_Y + 0.70 * H
                self.pill("Body", (s * 0.455 * W, ey, 0.0), (0.145 * W, 0.25 * W, 0.22 * W), m_w, subsurf=1)
                self.pill("Body", (s * 0.41 * W, ey, 0.0), (0.08 * W, 0.20 * W, 0.18 * W), m_pad, subsurf=1)

        elif wear_key == "flame":
            cx, cy, r = 0.22 * W, BASE_Y + 0.44 * H, 0.098 * W
            self._add_chest_badge_base(cx, cy, r)
            m_fl = self.mats.get("Vinyl", "focus_flame", hex_rgb("#ff6a2a"))
            # Raised flame icon on badge
            fl_loop = [
                (cx, cy + r * 0.68),
                (cx + r * 0.36, cy + r * 0.18),
                (cx + r * 0.44, cy - r * 0.24),
                (cx + r * 0.24, cy - r * 0.56),
                (cx, cy - r * 0.66),
                (cx - r * 0.24, cy - r * 0.56),
                (cx - r * 0.42, cy - r * 0.22),
                (cx - r * 0.30, cy + r * 0.18),
            ]
            self.surface_extruded_2d("Body", [fl_loop], m_fl, z_embed=0.004, z_proud=0.019)

        elif wear_key == "sprout":
            m_leaf = self.mats.get("Vinyl", "steps_leaf", hex_rgb("#6be34a"))
            m_stem = self.mats.get("Vinyl", "steps_stem", hex_rgb("#2f8a1f"))
            self.set_pivot("Accessory", 0.0, TOP_Y, 0.0)
            self.cyl("Accessory", (0.0, TOP_Y + 0.02, 0.0), 0.032 * W, 0.09 * H, 0.032 * W, m_stem, segs=12)
            for rz, lx, ly in ((0.78, -0.095, 0.095), (0.0, 0.0, 0.125), (-0.78, 0.095, 0.095)):
                self.sphere(
                    "Accessory",
                    (lx * W, TOP_Y + ly * H, 0.0),
                    (0.088 * W, 0.195 * W, 0.056 * W),
                    m_leaf,
                    rot=(0.0, 0.0, rz),
                    subdivisions=2,
                )

        elif wear_key == "sakura":
            m_petal = self.mats.get("Vinyl", "blank_petal", hex_rgb("#ffd3e2"))
            m_core = self.mats.get("Vinyl", "blank_core", hex_rgb("#ffc93c"))
            m_leaf = self.mats.get("Vinyl", "blank_leaf", hex_rgb("#7fd36a"))
            m_dot = self.mats.get("Vinyl", "blank_mole", hex_rgb("#b8456f"))
            # Beauty mark dot on right cheek (Body)
            mx, my = 0.275 * W, BASE_Y + 0.60 * H
            self.sphere("Body", (mx, my, gumdrop_front_z(mx, my) + 0.004), (0.022 * W, 0.022 * W, 0.012 * W), m_dot, subdivisions=1)
            # 5-petal sakura flower perched upper-left crown (Accessory, pivoted at flower center)
            fx, fy = -0.22 * W, BASE_Y + 0.945 * H
            fz = gumdrop_front_z(fx, fy) + 0.024
            self.set_pivot("Accessory", fx, fy, fz)
            # Two little green leaves peeking behind petals
            for ang in (-2.5, 2.5):
                self.sphere(
                    "Accessory",
                    (fx + math.cos(ang) * 0.10 * W, fy + math.sin(ang) * 0.072 * W, fz - 0.014),
                    (0.115 * W, 0.062 * W, 0.038 * W),
                    m_leaf,
                    rot=(0.0, 0.0, ang),
                    subdivisions=2,
                )
            for i in range(5):
                a = (i / 5.0) * math.pi * 2.0 + math.pi * 0.5
                self.sphere(
                    "Accessory",
                    (fx + math.cos(a) * 0.068 * W, fy + math.sin(a) * 0.068 * W, fz + 0.004),
                    (0.102 * W, 0.102 * W, 0.052 * W),
                    m_petal,
                    subdivisions=2,
                )
            self.sphere("Accessory", (fx, fy, fz + 0.022), (0.058 * W, 0.058 * W, 0.042 * W), m_core, subdivisions=2)

        elif wear_key == "collar":
            # Sculpted Peter Pan scalloped neckline collar hugging beneath the chin + pastel rose bow (matches Round 1 2D!)
            m_w = self.mats.get("Vinyl", "blank_collar", COL_WHITE)
            m_bow = self.mats.get("Vinyl", "blank_bow", hex_rgb("#ec75a6"))
            self._add_neck_band(0.50, 0.020, COL_WHITE, "blank_collar_band")
            cy = BASE_Y + 0.48 * H
            for s in (-1, 1):
                # Curved scalloped lapel conformed smoothly across upper chest
                loop = []
                for i in range(14):
                    t = i / 13.0
                    # Top inner neckline from center outward, then rounded lower lapel curve back to center
                    if i < 7:
                        u = i / 6.0
                        lx = s * (0.01 + u * 0.31) * W
                        ly = cy + (0.025 - u * 0.010) * H
                    else:
                        u = (i - 7) / 6.0
                        lx = s * (0.32 - u * 0.31) * W
                        ly = cy - (0.025 + math.sin(u * math.pi) * 0.068) * H
                    loop.append((lx, ly))
                self._curved_patch_from_loop("Body", s * 0.16 * W, cy - 0.03 * H, loop, m_w, z_embed=0.012, z_proud=0.022)
            # Crisp rose ribbon bow at neckline center
            z_knot = gumdrop_front_z(0.0, cy + 0.005 * H) + 0.025
            m_bow = self.mats.get("Vinyl", "blank_bow", hex_rgb("#ec75a6"))
            self.sphere("Body", (0.0, cy + 0.005 * H, z_knot), (0.072 * W, 0.068 * W, 0.050 * W), m_bow, subdivisions=2)
            for s in (-1, 1):
                self.sphere("Body", (s * 0.068 * W, cy - 0.002 * H, z_knot - 0.005), (0.078 * W, 0.056 * W, 0.036 * W), m_bow, rot=(0, 0, -s * 0.24), subdivisions=2)

        elif wear_key == "clipboard":
            m_board = self.mats.get("Vinyl", "no_board", hex_rgb("#ffd27a"))
            m_paper = self.mats.get("Vinyl", "no_paper", COL_WHITE)
            m_clip = self.mats.get("Vinyl", "no_clip", hex_rgb("#e0861a"))
            m_chk = self.mats.get("Vinyl", "no_check", hex_rgb("#2bb673"))
            cx, cy = 0.22 * W, BASE_Y + 0.43 * H
            self.add_rounded_rect_plate("Body", cx, cy, 0.19 * W, 0.23 * W, 0.03 * W, m_board, z_embed=0.014, z_proud=0.014)
            self.add_rounded_rect_plate("Body", cx, cy - 0.01 * W, 0.14 * W, 0.165 * W, 0.015 * W, m_paper, z_embed=0.004, z_proud=0.020)
            self.add_rounded_rect_plate("Body", cx, cy + 0.095 * W, 0.078 * W, 0.038 * W, 0.014 * W, m_clip, z_embed=0.004, z_proud=0.024)
            for dy in (0.022 * W, -0.038 * W):
                pts = [
                    (cx - 0.042 * W, cy + dy, gumdrop_front_z(cx - 0.042 * W, cy + dy) + 0.024, 0.0075),
                    (cx - 0.018 * W, cy + dy - 0.020 * W, gumdrop_front_z(cx - 0.018 * W, cy + dy - 0.020 * W) + 0.024, 0.0075),
                    (cx + 0.042 * W, cy + dy + 0.022 * W, gumdrop_front_z(cx + 0.042 * W, cy + dy + 0.022 * W) + 0.024, 0.0075),
                ]
                self.curve_tube("Body", pts, m_chk, bevel_res=2, res_u=3, poly=True)

        elif wear_key == "glasses":
            m_cyan = self.mats.get("Vinyl", "ab_glasses", hex_rgb("#62e2f5"))
            m_rim = self.mats.get("Vinyl", "ab_glasses_dark", hex_rgb("#0b6475"))
            gy = BASE_Y + 0.72 * H
            for s in (-1, 1):
                gx = s * 0.16 * W
                zs = gumdrop_front_z(gx, gy) + 0.024
                yaw = -s * 0.22
                rot = (math.pi * 0.5, yaw, 0.0)
                self.torus("Body", (gx, gy, zs), 0.106 * W, 0.017 * W, m_cyan, rot=rot, maj_segs=26, min_segs=8)
                self.torus("Body", (gx, gy, zs - 0.007), 0.106 * W, 0.020 * W, m_rim, rot=rot, maj_segs=26, min_segs=8)
                rx, _ = gumdrop_radii(0.72)
                pts = [
                    (s * 0.255 * W, gy, zs - 0.008, 0.013),
                    (s * (rx + 0.015), gy, 0.08, 0.013),
                    (s * (rx - 0.02), gy, -0.02, 0.013),
                ]
                self.curve_tube("Body", pts, m_rim, bevel_res=2, res_u=4)
            z_end = gumdrop_front_z(0.16 * W, gy) + 0.020
            zb = gumdrop_front_z(0.0, gy) + 0.026
            self.curve_tube(
                "Body",
                [(-0.072 * W, gy + 0.002, z_end, 0.016), (0.0, gy + 0.022, zb, 0.016), (0.072 * W, gy + 0.002, z_end, 0.016)],
                m_cyan,
                bevel_res=2,
                res_u=4,
            )

        elif wear_key == "beads":
            m_wood = self.mats.get("Vinyl", "ab_wood", hex_rgb("#b7713a"))
            m_c = self.mats.get("Vinyl", "ab_bead_c", hex_rgb("#3fd6ea"))
            m_w = self.mats.get("Vinyl", "ab_bead_w", COL_WHITE)
            self.set_pivot("Accessory", 0.0, TOP_Y + 0.04, 0.0)
            y_bar = BASE_Y + 1.09 * H
            # Arch frame seated deeply into crown sides
            pts = [
                (-0.26 * W, BASE_Y + 0.86 * H, 0.0, 0.019),
                (-0.26 * W, y_bar, 0.0, 0.019),
                (0.26 * W, y_bar, 0.0, 0.019),
                (0.26 * W, BASE_Y + 0.86 * H, 0.0, 0.019),
            ]
            self.curve_tube("Accessory", pts, m_wood, bevel_res=3, res_u=4, poly=True)
            for i in range(5):
                bx = (-0.17 + i * 0.085) * W
                self.sphere("Accessory", (bx, y_bar, 0.0), (0.088 * W, 0.098 * W, 0.088 * W), m_w if i % 2 else m_c, subdivisions=2)

        elif wear_key == "hourglass":
            m_glass = self.mats.get("Crystal", "inv_glass", hex_rgb("#e6fff7"), alpha=0.58)
            m_sand = self.mats.get("Vinyl", "inv_sand", hex_rgb("#2bb673"))
            m_cap = self.mats.get("Brass", "inv_cap", hex_rgb("#f7b93e"))
            cx, cy = 0.22 * W, BASE_Y + 0.44 * H
            zs = gumdrop_front_z(cx, cy) + 0.026
            a, b = 0.074 * W, 0.108 * W
            self.cone("Body", (cx, cy + b * 0.5, zs), 0.018 * W, b, a * 2.0, m_glass, segs=18)
            self.cone("Body", (cx, cy - b * 0.5, zs), a * 2.0, b, 0.018 * W, m_glass, segs=18)
            self.cone("Body", (cx, cy - b * 0.65, zs + 0.004), a * 1.48, b * 0.64, 0.012 * W, m_sand, segs=14)
            for dy in (-b, b):
                self.cyl("Body", (cx, cy + dy, zs), a * 2.48, 0.032 * W, a * 1.85, m_cap, segs=18)
            self.cyl("Body", (cx, cy, zs - 0.028), 0.06 * W, b * 1.7, 0.07 * W, m_cap, segs=12)

        elif wear_key == "helmet":
            m_hel = self.mats.get("Vinyl", "sen_helmet", hex_rgb("#e8edf5"))
            m_ear_w = self.mats.get("Vinyl", "sen_ear_w", COL_WHITE)
            m_ear_c = self.mats.get("Vinyl", "sen_ear_c", hex_rgb("#56688a"))
            # Sleek white helmet bezel framing the mint visor plate cleanly (slightly lower proudness than mint plate)
            self.add_rounded_rect_plate(
                "Body", 0.0, BASE_Y + 0.71 * H, 0.74 * W, 0.355 * H, 0.15 * W, m_hel, z_embed=0.018, z_proud=0.011
            )
            # Rear/side headband connecting ear pods around the BACK of the head (never crossing the front visor!)
            ey = BASE_Y + 0.72 * H
            rx, rz = gumdrop_radii(0.72)
            band_pts = []
            for i in range(15):
                # th=0 is front (+Z); go from +65 deg around back (180 deg) to +295 deg
                th = math.radians(65.0 + (230.0 * i) / 14.0)
                band_pts.append((math.sin(th) * (rx + 0.010), ey, math.cos(th) * (rz + 0.010), 0.024))
            self.curve_tube("Body", band_pts, m_hel, bevel_res=3, res_u=4)
            for s in (-1, 1):
                self.cyl("Body", (s * (rx + 0.025), ey, 0.0), 0.19 * W, 0.095 * W, 0.19 * W, m_ear_w, rot=(0, 0, math.pi * 0.5), segs=20)
                self.cyl("Body", (s * (rx + 0.068), ey, 0.0), 0.09 * W, 0.032 * W, 0.09 * W, m_ear_c, rot=(0, 0, math.pi * 0.5), segs=16)

        elif wear_key == "antenna":
            m_rod = self.mats.get("Aluminum", "sen_rod", COL_ALUMINUM)
            m_led = self.mats.get("Emissive", "sen_beacon", hex_rgb("#ff4d4d"), emission_strength=1.9)
            self.set_pivot("Accessory", 0.0, TOP_Y, 0.0)
            self.cyl("Accessory", (0.0, BASE_Y + 1.05 * H, 0.0), 0.030 * W, 0.22 * H, 0.030 * W, m_rod, segs=14)
            self.sphere("Accessory", (0.0, BASE_Y + 1.18 * H, 0.0), (0.115 * W, 0.115 * W, 0.115 * W), m_led, subdivisions=2)

        elif wear_key == "bandage":
            m_ba = self.mats.get("Vinyl", "sp_bandage", hex_rgb("#ffc89a"))
            m_pad = self.mats.get("Vinyl", "sp_pad", hex_rgb("#f2a477"))
            bx, by = 0.145 * W, BASE_Y + 0.89 * H
            ang = 0.42
            ca, sa = math.cos(ang), math.sin(ang)

            def rot_loop(rw, rh, rad):
                r = min(rad, rw * 0.48, rh * 0.48)
                hx, hy = rw * 0.5 - r, rh * 0.5 - r
                pts = []
                for ox, oy, a0, a1 in (
                    (hx, hy, 0, math.pi * 0.5),
                    (-hx, hy, math.pi * 0.5, math.pi),
                    (-hx, -hy, math.pi, math.pi * 1.5),
                    (hx, -hy, math.pi * 1.5, math.pi * 2.0),
                ):
                    for i in range(5):
                        a = a0 + (a1 - a0) * (i / 4.0)
                        lx, ly = ox + math.cos(a) * r, oy + math.sin(a) * r
                        pts.append((bx + lx * ca - ly * sa, by + lx * sa + ly * ca))
                return pts

            self._curved_patch_from_loop("Body", bx, by, rot_loop(0.30 * W, 0.095 * W, 0.045 * W), m_ba, z_embed=0.014, z_proud=0.012)
            self._curved_patch_from_loop("Body", bx, by, rot_loop(0.095 * W, 0.075 * W, 0.015 * W), m_pad, z_embed=0.004, z_proud=0.017)

        elif wear_key == "coil":
            m_w = self.mats.get("Vinyl", "sp_coil", COL_WHITE)
            for yn in (0.43, 0.35, 0.27):
                cy = BASE_Y + yn * H
                pts = []
                for i in range(17):
                    th = (2.0 * math.pi * i) / 16
                    lx = math.cos(th) * 0.145 * W
                    ly = math.sin(th) * 0.036 * W + lx * 0.14
                    zs = gumdrop_front_z(lx, cy + ly) + 0.010
                    pts.append((lx, cy + ly, zs, 0.013))
                self.curve_tube("Body", pts, m_w, bevel_res=2, res_u=4, cyclic=True)

        elif wear_key == "compass":
            m_gold = self.mats.get("Brass", "cp_gold", COL_BRASS)
            m_dial = self.mats.get("Vinyl", "cp_dial", COL_WHITE)
            m_n = self.mats.get("Vinyl", "cp_north", hex_rgb("#ef4444"))
            m_s = self.mats.get("Vinyl", "cp_south", hex_rgb("#3b82f6"))
            cy = BASE_Y + 1.11 * H
            self.set_pivot("Accessory", 0.0, cy, 0.0)
            r = 0.118 * W
            self.cone("Accessory", (0.0, BASE_Y + 0.99 * H, 0.0), 0.105 * W, 0.12 * H, 0.044 * W, m_gold, segs=14)
            self.torus("Accessory", (0.0, cy, 0.0), r, 0.024 * W, m_gold, rot=(math.pi * 0.5, 0, 0), maj_segs=26, min_segs=10)
            self.cyl("Accessory", (0.0, cy, 0.0), r * 1.9, 0.032 * W, r * 1.9, m_dial, rot=(math.pi * 0.5, 0, 0), segs=24)
            # Bold red-north / blue-south diamond compass needle sitting razor-sharp on the white dial
            self.cone("Accessory", (0.0, cy + r * 0.36, 0.026 * W), 0.052 * W, r * 0.72, 0.004, m_n, segs=8)
            self.cone("Accessory", (0.0, cy - r * 0.36, 0.026 * W), 0.052 * W, r * 0.72, 0.004, m_s, rot=(math.pi, 0, 0), segs=8)
            self.sphere("Accessory", (0.0, cy, 0.032 * W), (0.038 * W, 0.038 * W, 0.028 * W), m_gold, subdivisions=1)

        elif wear_key == "heart":
            m_w = self.mats.get("Vinyl", "loop_heart_w", COL_WHITE)
            m_r = self.mats.get("Vinyl", "loop_heart_r", hex_rgb("#e0392b"))
            cx, cy, cz = 0.33 * W, BASE_Y + 1.00 * H, 0.05
            self.set_pivot("Accessory", cx, cy, cz)
            s = 0.105 * W

            def heart_loop(sc):
                pts = []
                for i in range(24):
                    t = (2.0 * math.pi * i) / 24
                    hx = 16.0 * (math.sin(t) ** 3)
                    hy = 13.0 * math.cos(t) - 5.0 * math.cos(2 * t) - 2.0 * math.cos(3 * t) - math.cos(4 * t)
                    pts.append((cx + (hx / 16.0) * s * sc, cy + (hy / 16.0) * s * sc))
                return pts

            self.allow_float(self.surface_extruded_2d("Accessory", [heart_loop(1.16)], m_r, z_embed=0.016, z_proud=0.016, flat_z=cz))
            self.allow_float(self.surface_extruded_2d("Accessory", [heart_loop(0.86)], m_w, z_embed=0.022, z_proud=0.022, flat_z=cz))

        elif wear_key == "cycle":
            cx, cy, r = 0.22 * W, BASE_Y + 0.44 * H, 0.098 * W
            self._add_chest_badge_base(cx, cy, r)
            m_red = self.mats.get("Vinyl", "loop_cycle", hex_rgb("#e0392b"))
            for base_a in (0.0, math.pi):
                pts = []
                for i in range(7):
                    a = base_a + 0.35 + (2.25 * i) / 6.0
                    px, py = cx + math.cos(a) * r * 0.52, cy + math.sin(a) * r * 0.52
                    pts.append((px, py, gumdrop_front_z(px, py) + 0.013, 0.010))
                self.curve_tube("Body", pts, m_red, bevel_res=2, res_u=4)
                # Little arrowhead tip seated into badge
                ea = base_a + 2.60
                tx, ty = cx + math.cos(ea) * r * 0.52, cy + math.sin(ea) * r * 0.52
                self.sphere("Body", (tx, ty, gumdrop_front_z(tx, ty) + 0.013), (0.028 * W, 0.028 * W, 0.020 * W), m_red, subdivisions=1)

    def ensure_accessory_node(self, body_rgb):
        """Ensure every figurine exports all 6 contract nodes cleanly."""
        if self.groups["Accessory"]:
            return
        m = self.mats.get("Vinyl", f"{self.key}_body", body_rgb)
        self.set_pivot("Accessory", 0.0, BASE_Y + 0.50 * BODY_H, 0.0)
        self.box("Accessory", (0.0, BASE_Y + 0.50 * BODY_H, 0.0), (0.03, 0.03, 0.03), m, bevel=0.004, bevel_segs=1)

    # ── Automated 3D Gap / Connectivity Validator (BVHTree) ──────────────────

    @staticmethod
    def _aabb_overlap(a, b, eps=0.0):
        return (
            a[0].x <= b[1].x + eps
            and a[1].x >= b[0].x - eps
            and a[0].y <= b[1].y + eps
            and a[1].y >= b[0].y - eps
            and a[0].z <= b[1].z + eps
            and a[1].z >= b[0].z - eps
        )

    @staticmethod
    def _point_inside_bvh(point, bvh):
        hits = 0
        origin = point.copy()
        direction = Vector((0.00013, 0.00017, 1.0)).normalized()
        for _ in range(32):
            loc, _norm, idx, _dist = bvh.ray_cast(origin, direction)
            if idx is None:
                break
            hits += 1
            origin = loc + direction * 1e-4
        return (hits % 2) == 1

    def _validate_connectivity(self, all_baked):
        n = len(all_baked)
        if n == 0:
            return {"totalParts": 0, "connectedParts": 0, "allowedFloating": [], "defects": []}

        bvhs, aabbs, verts_list, volumes = [], [], [], []
        for entry in all_baked:
            mesh = entry["obj"].data
            verts = [v.co.copy() for v in mesh.vertices]
            polys = [tuple(p.vertices) for p in mesh.polygons]
            verts_list.append(verts)
            bvhs.append(BVHTree.FromPolygons(verts, polys))
            xs = [v.x for v in verts]
            ys = [v.y for v in verts]
            zs = [v.z for v in verts]
            mn = Vector((min(xs), min(ys), min(zs)))
            mx = Vector((max(xs), max(ys), max(zs)))
            aabbs.append((mn, mx))
            volumes.append(max(0.0, (mx.x - mn.x) * (mx.y - mn.y) * (mx.z - mn.z)))

        adj = [set() for _ in range(n)]
        for i in range(n):
            for j in range(i + 1, n):
                if not self._aabb_overlap(aabbs[i], aabbs[j], eps=0.002):
                    continue
                connected = bool(bvhs[i].overlap(bvhs[j]))
                if not connected:
                    if verts_list[i] and self._point_inside_bvh(verts_list[i][0], bvhs[j]):
                        connected = True
                    elif verts_list[j] and self._point_inside_bvh(verts_list[j][0], bvhs[i]):
                        connected = True
                if connected:
                    adj[i].add(j)
                    adj[j].add(i)

        body_indices = [i for i, e in enumerate(all_baked) if e["group"] == "Body"]
        root = max(body_indices, key=lambda idx: volumes[idx]) if body_indices else max(range(n), key=lambda idx: volumes[idx])

        main_comp = set()
        stack = [root]
        while stack:
            cur = stack.pop()
            if cur in main_comp:
                continue
            main_comp.add(cur)
            for nb in adj[cur]:
                if nb not in main_comp:
                    stack.append(nb)

        allowed_floating = []
        defects = []
        for i in range(n):
            if i in main_comp:
                continue
            min_gap = float("inf")
            nearest_part = None
            sample_verts = verts_list[i]
            if len(sample_verts) > 64:
                step = max(1, len(sample_verts) // 64)
                sample_verts = sample_verts[::step]
            for j in main_comp:
                for v in sample_verts:
                    _loc, _norm, _idx, dist = bvhs[j].find_nearest(v)
                    if dist is not None and dist < min_gap:
                        min_gap = dist
                        nearest_part = all_baked[j]["name"]

            mn, mx = aabbs[i]
            rec = {
                "name": all_baked[i]["name"],
                "group": all_baked[i]["group"],
                "material": all_baked[i]["material"],
                "gap_m": round(min_gap, 4),
                "nearest": nearest_part,
                "gltfCenter": [round((mn.x + mx.x) * 0.5, 4), round((mn.z + mx.z) * 0.5, 4), round(-(mn.y + mx.y) * 0.5, 4)],
                "gltfSize": [round(mx.x - mn.x, 4), round(mx.z - mn.z, 4), round(mx.y - mn.y, 4)],
            }
            if all_baked[i]["allow_float"]:
                allowed_floating.append(rec)
            else:
                defects.append(rec)

        return {
            "totalParts": n,
            "connectedParts": len(main_comp),
            "allowedFloatingCount": len(allowed_floating),
            "defectCount": len(defects),
            "allowedFloating": allowed_floating,
            "defects": defects,
        }

    # ── Finalize, Join per Rig Node, Ground on Y = 0, Export GLB ──────────────

    def finalize_and_export(self, filepath, audit_only=False):
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()

        baked_by_group = {}
        all_baked = []
        for group_name in ("Body", "Arm_L", "Arm_R", "Leg_L", "Leg_R", "Accessory"):
            objs = self.groups[group_name]
            if not objs:
                continue
            baked_objs = []
            for o in objs:
                orig_name = o.name
                mat_name = o.data.materials[0].name if o.data.materials else "None"
                eval_o = o.evaluated_get(depsgraph)
                baked_mesh = bpy.data.meshes.new_from_object(
                    eval_o, preserve_all_data_layers=True, depsgraph=depsgraph
                )
                baked_mesh.transform(o.matrix_world)
                bo = bpy.data.objects.new(orig_name + "_b", baked_mesh)
                bpy.context.collection.objects.link(bo)
                baked_objs.append(bo)
                all_baked.append(
                    {
                        "group": group_name,
                        "name": orig_name,
                        "material": mat_name,
                        "obj": bo,
                        "allow_float": orig_name in self._allow_float,
                    }
                )
                bpy.data.objects.remove(o, do_unlink=True)
            baked_by_group[group_name] = baked_objs

        connectivity = self._validate_connectivity(all_baked)
        if audit_only:
            return {"key": self.key, "connectivity": connectivity}

        node_objects = []
        for group_name in ("Body", "Arm_L", "Arm_R", "Leg_L", "Leg_R", "Accessory"):
            baked_objs = baked_by_group.get(group_name)
            if not baked_objs:
                continue
            bpy.ops.object.select_all(action="DESELECT")
            for bo in baked_objs:
                bo.select_set(True)
            bpy.context.view_layer.objects.active = baked_objs[0]
            if len(baked_objs) > 1:
                bpy.ops.object.join()
            joined = bpy.context.view_layer.objects.active
            joined.name = group_name
            joined.data.name = f"{self.key}_{group_name}"

            pivot = self.pivots[group_name]
            joined.data.transform(Matrix.Translation(-pivot))
            joined.location = pivot
            node_objects.append(joined)

        bpy.context.view_layer.update()

        min_z = float("inf")
        max_z = float("-inf")
        for obj in node_objects:
            for v in obj.data.vertices:
                wz = (obj.matrix_world @ v.co).z
                if wz < min_z:
                    min_z = wz
                if wz > max_z:
                    max_z = wz

        if min_z != float("inf"):
            for obj in node_objects:
                obj.location.z -= min_z
            height = max_z - min_z
        else:
            height = 1.0

        bpy.context.view_layer.update()

        total_tris = 0
        total_verts = 0
        node_info = {}
        materials_used = set()
        for obj in node_objects:
            mesh = obj.data
            mesh.calc_loop_triangles()
            tris = len(mesh.loop_triangles)
            verts = len(mesh.vertices)
            total_tris += tris
            total_verts += verts
            for m in mesh.materials:
                if m:
                    materials_used.add(m.name)
            loc = obj.location
            node_info[obj.name] = {
                "triangles": tris,
                "vertices": verts,
                "pivot": [round(loc.x, 4), round(loc.z, 4), round(-loc.y, 4)],
            }

        bpy.ops.export_scene.gltf(
            filepath=filepath,
            export_format="GLB",
            export_normals=True,
            export_materials="EXPORT",
            export_yup=True,
            export_apply=True,
            export_texcoords=False,
        )

        size_bytes = os.path.getsize(filepath)
        return {
            "key": self.key,
            "file": os.path.basename(filepath),
            "bytes": size_bytes,
            "triangles": total_tris,
            "vertices": total_verts,
            "height": round(height, 4),
            "minY": 0.0,
            "nodes": list(node_info.keys()),
            "nodeDetails": node_info,
            "materials": sorted(materials_used),
            "connectivity": {
                "totalParts": connectivity["totalParts"],
                "connectedParts": connectivity["connectedParts"],
                "allowedFloatingCount": connectivity["allowedFloatingCount"],
                "defectCount": connectivity["defectCount"],
            },
        }


# ═════════════════════════════════════════════════════════════════════════════
# Truth Source Data (packages/protocol/src/agents.ts + looks.ts)
# ═════════════════════════════════════════════════════════════════════════════

MARK = {
    "claude": [
        "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"
    ],
    "codex": [
        "M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457z"
    ],
    "gemini": [
        "M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z"
    ],
    "codebuddy": [
        "M18.777 1.647c.28-.02.536.114.972.51 1.018.926 2.437 2.828 3.318 4.452l.34.631.482.24.11.06v3.638a5.206 5.206 0 00-5.32-1.23c-.491.166-1.021.471-2.08 1.082l-6.09 3.516c-1.057.61-1.586.916-1.975 1.259a5.208 5.208 0 00-1.493 5.572c.165.49.471 1.02 1.082 2.08l.315.543h-3.26c-.685 0-1.34-.135-1.939-.377-.169-.956-.009-1.789.469-2.335.158-.18.164-.189.13-.493a11.846 11.846 0 01-.057-1.711l.02-.444-.667-1.18C2.1 15.622 1.445 14.078 1.192 12.9c-.133-.647-.125-.934.04-1.146.1-.128.427-.261.822-.334.994-.175 3.162-.017 5.575.41l.25.043.551-.487c.915-.81 1.522-1.264 2.641-1.962 1.167-.73 2.484-1.331 3.967-1.807l.476-.152.261-.688c.937-2.471 1.896-4.293 2.58-4.9.235-.21.25-.22.422-.23z",
        "M12.139 18.2a1.203 1.203 0 011.642.44l1.296 2.243a1.204 1.204 0 01-2.083 1.203l-1.296-2.243a1.203 1.203 0 01.44-1.644zM18.629 14.452a1.203 1.203 0 011.642.44l1.295 2.244a1.203 1.203 0 11-2.083 1.203l-1.295-2.243a1.203 1.203 0 01.44-1.644z",
    ],
    "pi": [
        "M1 1h16.5v11H12v5.5H6.5V23H1z",
        "M17.5 12H23v11h-5.5z",
    ],
    "deepseek": [
        "M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588z"
    ],
    "antigravity": [
        "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"
    ],
    "opencode": [
        "M16 6H8v12h8V6zm4 16H4V2h16v20z"
    ],
    "qwen": [
        "M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z"
    ],
    "kimi": [
        "M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.770c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z",
        "M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z",
    ],
    "goose": [
        "M21.595 23.61c1.167-.254 2.405-.944 2.405-.944l-2.167-1.784a12.124 12.124 0 01-2.695-3.131 12.127 12.127 0 00-3.97-4.049l-.794-.462a1.115 1.115 0 01-.488-.815.844.844 0 01.154-.575c.413-.582 2.548-3.115 2.94-3.44.503-.416 1.065-.762 1.586-1.159.074-.056.148-.112.221-.17.003-.002.007-.004.009-.007.167-.131.325-.272.45-.438.453-.524.563-.988.59-1.193-.061-.197-.244-.639-.753-1.148.319.02.705.272 1.056.569.235-.376.481-.773.727-1.171.165-.266-.08-.465-.086-.471h-.001V3.22c-.007-.007-.206-.25-.471-.086-.567.35-1.134.702-1.639 1.021 0 0-.597-.012-1.305.599a2.464 2.464 0 00-.438.45l-.007.009c-.058.072-.114.147-.17.221-.397.521-.743 1.083-1.16 1.587-.323.391-2.857 2.526-3.44 2.94a.842.842 0 01-.574.153 1.115 1.115 0 01-.815-.488l-.462-.794a12.123 12.123 0 00-4.049-3.97 12.133 12.133 0 01-3.13-2.695L1.332 0S.643 1.238.39 2.405c.352.428 1.27 1.49 2.34 2.302C1.58 4.167.73 3.75.06 3.4c-.103.765-.063 1.92.043 2.816.726.317 1.961.806 3.219 1.066-1.006.236-2.11.278-2.961.262.15.554.358 1.119.64 1.688.119.263.25.52.39.77.452.125 2.222.383 3.164.171l-2.51.897a27.776 27.776 0 002.544 2.726c2.031-1.092 2.494-1.241 4.018-2.238-2.467 2.008-3.108 2.828-3.8 3.67l-.483.678c-.25.351-.469.725-.65 1.117-.61 1.31-1.47 4.1-1.47 4.1-.154.486.202.842.674.674 0 0 2.79-.861 4.1-1.47.392-.182.766-.4 1.118-.65l.677-.483c.227-.187.453-.37.701-.586 0 0 1.705 2.02 3.458 3.349l.896-2.511c-.211.942.046 2.712.17 3.163.252.142.509.272.772.392.569.28 1.134.49 1.688.64-.016-.853.026-1.956.261-2.962.26 1.258.75 2.493 1.067 3.219.895.106 2.051.146 2.816.043a73.87 73.87 0 01-1.308-2.67c.811 1.07 1.874 1.988 2.302 2.34h-.001z"
    ],
    "copilot": [
        "M19.245 5.364c1.322 1.36 1.877 3.216 2.11 5.817.622 0 1.2.135 1.592.654l.73.964c.21.278.323.61.323.955v2.62c0 .339-.173.669-.453.868C20.239 19.602 16.157 21.5 12 21.5c-4.6 0-9.205-2.583-11.547-4.258-.28-.2-.452-.53-.453-.868v-2.62c0-.345.113-.679.321-.956l.73-.963c.392-.517.974-.654 1.593-.654l.029-.297c.25-2.446.81-4.213 2.082-5.52 2.461-2.54 5.71-2.851 7.146-2.864h.198c1.436.013 4.685.323 7.146 2.864zm-7.244 4.328c-.284 0-.613.016-.962.05-.123.447-.305.85-.57 1.108-1.05 1.023-2.316 1.18-2.994 1.18-.638 0-1.306-.13-1.851-.464-.516.165-1.012.403-1.044.996a65.882 65.882 0 00-.063 2.884l-.002.48c-.002.563-.005 1.126-.013 1.69.002.326.204.63.51.765 2.482 1.102 4.83 1.657 6.99 1.657 2.156 0 4.504-.555 6.985-1.657a.854.854 0 00.51-.766c.03-1.682.006-3.372-.076-5.053-.031-.596-.528-.83-1.046-.996-.546.333-1.212.464-1.85.464-.677 0-1.942-.157-2.993-1.18-.266-.258-.447-.661-.57-1.108-.32-.032-.64-.049-.96-.05zm-2.525 4.013c.539 0 .976.426.976.95v1.753c0 .525-.437.95-.976.95a.964.964 0 01-.976-.95v-1.752c0-.525.437-.951.976-.951zm5 0c.539 0 .976.426.976.95v1.753c0 .525-.437.95-.976.95a.964.964 0 01-.976-.95v-1.752c0-.525.437-.951.976-.951zM7.635 5.087c-1.05.102-1.935.438-2.385.906-.975 1.037-.765 3.668-.21 4.224.405.394 1.17.657 1.995.657h.09c.649-.013 1.785-.176 2.73-1.11.435-.41.705-1.433.675-2.47-.03-.834-.27-1.52-.63-1.813-.39-.336-1.275-.482-2.265-.394zm6.465.394c-.36.292-.6.98-.63 1.813-.03 1.037.24 2.06.675 2.47.968.957 2.136 1.104 2.776 1.11h.044c.825 0 1.59-.263 1.995-.657.555-.556.765-3.187-.21-4.224-.45-.468-1.335-.804-2.385-.906-.99-.088-1.875.058-2.265.394zM12 7.615c-.24 0-.525.015-.84.044.03.16.045.336.06.526l-.001.159a2.94 2.94 0 01-.014.25c.225-.022.425-.027.612-.028h.366c.187 0 .387.006.612.028-.015-.146-.015-.277-.015-.409.015-.19.03-.365.06-.526a9.29 9.29 0 00-.84-.044z"
    ],
    "role-gong": [
        "M7 3h3v13H7zM14 3h3v13h-3z",
        "M3 6.4h18v3H3zM2 13.6h20v3H2z",
        "M7.6 18h2.8l-3.1 4.8H4.5zM13.6 18h2.8l3.1 4.8h-2.8z",
    ],
}

CHARACTERS = [
    # 12 Official Agents
    {"key": "claude", "category": "agent", "body": agent_body_hex("#eda789", "#c15f3c"), "cheeks": True, "wear": ["tuft"]},
    {"key": "codex", "category": "agent", "body": agent_body_hex("#b1a7ff", "#3941ff"), "wear": ["earPods", "statusDot"]},
    {"key": "gemini", "category": "agent", "body": agent_body_hex("#7fb2ff", "#3d5fe0"), "wear": ["sparkles"]},
    {"key": "codebuddy", "category": "agent", "body": agent_body_hex("#2ea99d", "#6c4dff"), "gradient": ("#2ea99d", "#6c4dff"), "wear": ["hood"], "mark_y": 0.29, "mark_size": 0.30},
    {"key": "pi", "category": "agent", "body": agent_body_hex("#8a93a6", "#262b36"), "plate": {"fill": "#dfe4ec", "ink": "#10203a"}, "wear": ["cube"]},
    {"key": "deepseek", "category": "agent", "body": agent_body_hex("#8aa0ff", "#3552e8"), "wear": ["wave"]},
    {"key": "antigravity", "category": "agent", "body": agent_body_hex("#749bff", "#3186ff"), "wear": ["halo"]},
    {"key": "opencode", "category": "agent", "body": agent_body_hex("#5a5a5a", "#0a0a0a"), "plate": {"fill": "#444a55", "ink": "#f4f6fb"}, "wear": ["led"]},
    {"key": "qwen", "category": "agent", "body": agent_body_hex("#6f86ff", "#082dff"), "wear": ["crown"]},
    {"key": "kimi", "category": "agent", "body": agent_body_hex("#4a4a58", "#0b0b12"), "ink": "#f4f6fb", "wear": ["moon"]},
    {"key": "goose", "category": "agent", "body": agent_body_hex("#5c5a55", "#161614"), "ink": "#f4f6fb", "mouth": "beak", "wear": ["feathers"]},
    {"key": "copilot", "category": "agent", "body": agent_body_hex("#57606a", "#0d1117"), "ink": "#f4f6fb", "wear": ["goggles", "scarf"], "mark_y": 0.27, "mark_size": 0.31},
    # 共字君
    {"key": "role-gong", "category": "role", "body": "#3b7bff", "cheeks": True, "wear": ["orb"]},
    # 12 Role Personas (no agent chest mark)
    {"key": "role-hammock", "category": "role", "body": "#8792f2", "cheeks": True, "wear": ["cloudScarf", "thought"]},
    {"key": "role-braces", "category": "role", "body": "#7b818c", "brow": "stern", "wear": ["braces"]},
    {"key": "role-focus", "category": "role", "body": "#3d32b6", "ink": "#f4f6fb", "wear": ["headphones", "flame"]},
    {"key": "role-steps", "category": "role", "body": "#55bf3c", "wear": ["sprout"]},
    {"key": "role-blank", "category": "role", "body": "#ef89b0", "cheeks": True, "wear": ["sakura", "collar"]},
    {"key": "role-no", "category": "role", "body": "#f5900f", "brow": "stern", "wear": ["clipboard"]},
    {"key": "role-abacus", "category": "role", "body": "#16afc8", "wear": ["glasses", "beads"]},
    {"key": "role-invert", "category": "role", "body": "#1fa588", "brow": "worry", "mouth": "wavy", "wear": ["hourglass"]},
    {"key": "role-sentry", "category": "role", "body": "#1e2a45", "plate": {"fill": "#8ff0c8", "ink": "#10203a"}, "wear": ["helmet", "antenna"]},
    {"key": "role-spring", "category": "role", "body": "#8d4fe0", "wear": ["bandage", "coil"]},
    {"key": "role-compass", "category": "role", "body": "#b9773a", "wear": ["compass"]},
    {"key": "role-loop", "category": "role", "body": "#ec5642", "cheeks": True, "wear": ["heart", "cycle"]},
]


def build_character(b: FigurineBuilder, spec: dict):
    body_rgb = hex_rgb(spec["body"])
    grad = spec.get("gradient")
    arm_rgb = hex_rgb(grad[1]) if grad else body_rgb
    b.add_gumdrop_body(body_rgb, gradient_hex=grad)
    b.add_ip2_feet()
    b.add_ip2_arms(arm_rgb)
    b.add_ip2_face(spec, body_rgb)
    chest = MARK.get(spec["key"], [])
    if chest:
        b.add_chest_mark(chest, y_norm=spec.get("mark_y", 0.32), size_ratio=spec.get("mark_size", 0.34))
    for wkey in spec.get("wear", []):
        b.add_wear(wkey, spec)
    b.ensure_accessory_node(body_rgb)


def main():
    t0 = time.time()
    extra_args = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    audit_only = "--audit-only" in extra_args
    filter_keys = set(a for a in extra_args if not a.startswith("--")) or None
    manifest_path = os.path.join(MODELS_DIR, "manifest.json")
    existing = {}
    if filter_keys and os.path.exists(manifest_path):
        with open(manifest_path, "r", encoding="utf-8") as f:
            existing = json.load(f).get("figurines", {})

    figurines = dict(existing)
    total_defects = 0
    for spec in CHARACTERS:
        key = spec["key"]
        if filter_keys and key not in filter_keys:
            continue
        clear_scene()
        builder = FigurineBuilder(key)
        build_character(builder, spec)
        out_path = os.path.join(MODELS_DIR, f"{key}.glb")
        info = builder.finalize_and_export(out_path, audit_only=audit_only)
        conn = info["connectivity"]
        total_defects += conn["defectCount"]
        if audit_only:
            status = "OK" if conn["defectCount"] == 0 else f"DEFECTS={conn['defectCount']}"
            print(
                f"[AUDIT] {key:14s} | parts={conn['totalParts']:2d} connected={conn['connectedParts']:2d} "
                f"allowedFloat={conn['allowedFloatingCount']:2d} | {status}"
            )
            for d in conn["defects"]:
                print(
                    f"   [GAP] {d['group']:9s} {d['name']:24s} ({d['material']:24s}) "
                    f"gap={d['gap_m']:.4f}m center={d['gltfCenter']} size={d['gltfSize']} nearest={d['nearest']}"
                )
            continue
        info["category"] = spec["category"]
        figurines[key] = info
        flag = "" if conn["defectCount"] == 0 else f" | !! DEFECTS={conn['defectCount']}"
        print(
            f"[IP 2.0] {key:14s} | {info['triangles']:5d} tris | {info['bytes']/1024:6.1f} KB | "
            f"h={info['height']:.3f}m | parts={conn['connectedParts']}/{conn['totalParts']} (float={conn['allowedFloatingCount']}){flag}"
        )
        for d in conn.get("defects", []):
            print(f"   [GAP] {d['group']:9s} {d['name']} gap={d['gap_m']:.4f}m")

    if audit_only:
        print(f"[AUDIT] Done in {time.time() - t0:.2f}s — total_defects={total_defects}")
        return

    manifest = {
        "generator": f"Blender {bpy.app.version_string}",
        "round": "ip-v2",
        "count": len(figurines),
        "coordinateSystem": "glTF 2.0 Y-up, grounded flush at Y=0, front facing +Z",
        "nodeContract": ["Body", "Arm_L", "Arm_R", "Leg_L", "Leg_R", "Accessory"],
        "materialPrefixes": [
            "Mat_Vinyl",
            "Mat_Brass",
            "Mat_Aluminum",
            "Mat_Crystal",
            "Mat_Obsidian",
            "Mat_Emissive",
        ],
        "figurines": figurines,
    }
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)

    print(f"[IP 2.0] Exported {len(figurines)} figurines to {MODELS_DIR} in {time.time() - t0:.2f}s (defects={total_defects})")


if __name__ == "__main__":
    main()
