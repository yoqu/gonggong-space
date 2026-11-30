"""Realistic robot figurines for the sandbox, from Hunyuan 3D bases refined in Blender.

The two base bodies were generated (then retopologized with its 低模拓扑, triangles, adaptive count) on
3d.hunyuan.tencent.com from concept renders (~/.cache/gonggong-sandbox-props/art/robot/ref) and saved as
~/.cache/gonggong-sandbox-props/hunyuan/robot-{a,b}.glb (low) and robot-{a,b}-high.glb. For every figurine key this script:
  1. stands the base up one unit tall on y = 0, facing +z, and decimates it to the triangle budget;
  2. sorts its faces by the generated texture into shell / frame / visor and gives them the renderer's materials
     (Mat_Vinyl in the figure's brand color, Mat_Titanium graphite, Mat_Obsidian visor);
  3. cuts it into the rig's rigid parts (Body, Arm_L, Arm_R, Leg_L, Leg_R) at shoulders and hips, each with its
     joint as origin; the visor becomes its own node with unit-sized local coordinates, so the renderer's status
     faces (scan line, question pip, error cross…) show on it;
  4. carries over the old figurine's Accessory (its emblem), fitted to the new body;
  5. exports apps/web/src/features/factory/models/<key>.glb (positions and normals only).

Run: /Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/sandbox-props/robots.py [-- key1 key2]
"""

import json
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MODELS = os.path.join(ROOT, "apps/web/src/features/factory/models")
CACHE = os.path.expanduser("~/.cache/gonggong-sandbox-props/hunyuan")
OLD = os.path.join(CACHE, "old")
BUDGET = 12000
# Where the vinyl figurines' head began, as a fraction of their height.
OLD_HEAD = 0.55
# Head gear that sat low on the old big head and would cover the visor: raised by this much.
ACCESSORY_LIFT = {"role-compass": 0.13}
# Props that belong on the floor beside the robot rather than on it (x, y, z of the accessory origin).
ACCESSORY_AT = {"role-steps": (0.26, 0.0, 0.07)}

# key: (base, shell color, accent color). Agents take the slender body, roles the compact one.
FIGURES = {
    "claude": ("a", "#d97757", "#c15f3c"),
    "codex": ("a", "#6864f7", "#3941ff"),
    "gemini": ("a", "#5c8eff", "#3d5fe0"),
    "codebuddy": ("a", "#2ea99d", "#6c4dff"),
    "pi": ("a", "#525b6e", "#262b36"),
    "deepseek": ("a", "#5a7cff", "#3552e8"),
    "antigravity": ("a", "#5390ff", "#3186ff"),
    "opencode": ("a", "#2a2c32", "#0a0a0a"),
    "qwen": ("a", "#4768ff", "#082dff"),
    "kimi": ("a", "#303242", "#0b0b12"),
    "goose": ("a", "#e8e4dc", "#2b2a28"),
    "copilot": ("a", "#454d58", "#1b2028"),
    "role-gong": ("b", "#2f6bff", "#0fa3a0"),
    "role-hammock": ("b", "#a3b5ff", "#4b5fd6"),
    "role-braces": ("b", "#a0a9b5", "#39424f"),
    "role-focus": ("b", "#7a6dff", "#23198a"),
    "role-steps": ("b", "#8be07a", "#239a3c"),
    "role-blank": ("b", "#ffc3d6", "#d8578a"),
    "role-no": ("b", "#ffcf40", "#ec7300"),
    "role-abacus": ("b", "#5fdcf0", "#0a82a8"),
    "role-invert": ("b", "#57d6b8", "#0b7d68"),
    "role-sentry": ("b", "#56688a", "#121a2a"),
    "role-spring": ("b", "#c08eff", "#6a2bd6"),
    "role-compass": ("b", "#e8c089", "#a26a2e"),
    "role-loop": ("b", "#ff9270", "#d8342c"),
}

# Measured on each base one unit tall (height slices, see the review sheet): in the A-pose an arm is whatever lies
# beyond the gap at |x| > arm(z), which narrows from the hands up to the shoulder; legs end at the hip.
JOINTS = {
    "a": {
        "arm": [(0.36, 0.15), (0.54, 0.14), (0.58, 0.12), (0.62, 0.11), (0.66, 0.09), (0.76, 0.09), (0.84, 0.115)],
        "shoulder": (0.12, 0.79),
        "hip": (0.06, 0.47),
        "head": 0.85,
    },
    "b": {
        "arm": [(0.32, 0.20), (0.46, 0.19), (0.50, 0.18), (0.54, 0.15), (0.58, 0.14), (0.62, 0.13), (0.70, 0.12),
                (0.84, 0.13)],
        "shoulder": (0.15, 0.74),
        "hip": (0.07, 0.44),
        "head": 0.82,
    },
}


def arm_threshold(joints, z):
    """|x| beyond which a face at height z belongs to an arm (None: no arm at that height)."""
    table = joints["arm"]
    if z < table[0][0] or z > table[-1][0]:
        return None
    for (z0, t0), (z1, t1) in zip(table, table[1:]):
        if z0 <= z <= z1:
            return t0 + (t1 - t0) * (z - z0) / (z1 - z0)
    return table[-1][1]


def srgb(hex_color):
    c = [int(hex_color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c] + [1.0]


def material(name, color, metallic=0.0, roughness=0.5):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    return mat


def import_joined(path):
    """Every mesh of a glTF joined into one object, world matrices baked into the vertices."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    new = set(bpy.data.objects) - before
    meshes = [o for o in new if o.type == "MESH"]
    for o in meshes:
        o.data = o.data.copy()
        m = o.matrix_world.copy()
        o.parent = None
        o.data.transform(m)
        o.matrix_world = Matrix.Identity(4)
    for o in new - set(meshes):
        bpy.data.objects.remove(o)
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    return bpy.context.view_layer.objects.active


def drop_needles(me):
    """Collapsing leaves strips of sliver triangles hanging from shoulder to shin: drop faces far longer than wide."""
    bm = bmesh.new()
    bm.from_mesh(me)

    def sliver(f):
        longest = max(e.calc_length() for e in f.edges)
        # No real panel on a one-unit robot spans a quarter of its height.
        return longest > 0.25 or (longest > 0.03 and longest * longest > 400 * max(f.calc_area(), 1e-12))

    needles = [f for f in bm.faces if sliver(f)]
    bmesh.ops.delete(bm, geom=needles, context="FACES")
    bm.to_mesh(me)
    bm.free()
    return len(needles)


def load_base(base):
    """The retopologized base, one unit tall on z = 0 (Blender z-up) and decimated, with each face's color taken
    from the textured high model at the nearest point."""
    from mathutils.bvhtree import BVHTree
    from mathutils.geometry import barycentric_transform

    bpy.ops.wm.read_factory_settings(use_empty=True)
    high = import_joined(os.path.join(CACHE, f"robot-{base}-high.glb"))
    obj = import_joined(os.path.join(CACHE, f"robot-{base}.glb"))
    co = np.array([v.co for v in obj.data.vertices])
    lo, hi = co.min(0), co.max(0)
    norm = Matrix.Scale(1 / (hi[2] - lo[2]), 4) @ Matrix.Translation(
        Vector((-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2]))
    )
    obj.data.transform(norm)
    high.data.transform(norm)

    me = obj.data
    if len(me.polygons) > BUDGET:
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        decimate = obj.modifiers.new("decimate", "DECIMATE")
        decimate.ratio = BUDGET / len(me.polygons)
        decimate.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=decimate.name)
    drop_needles(me)

    hm = high.data
    hm.calc_loop_triangles()
    img = next(n.image for m in hm.materials for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image)
    w, h = img.size
    px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
    uv = hm.uv_layers.active.data
    tris = list(hm.loop_triangles)
    bvh = BVHTree.FromPolygons([v.co for v in hm.vertices], [t.vertices for t in tris])
    colors = np.zeros((len(me.polygons), 3), dtype=np.float32)
    for p in me.polygons:
        hit, _, index, _ = bvh.find_nearest(p.center)
        if hit is None:
            continue
        t = tris[index]
        a, b, c = (hm.vertices[i].co for i in t.vertices)
        ua, ub, uc = (uv[li].uv.to_3d() for li in t.loops)
        u = barycentric_transform(hit, a, b, c, ua, ub, uc)
        colors[p.index] = px[min(h - 1, max(0, int(u.y * h))), min(w - 1, max(0, int(u.x * w))), :3]
    bpy.data.objects.remove(high)
    return obj, colors


def classify(obj, colors, joints):
    """Per face: 0 shell, 1 frame, 2 visor (the dark glass on the front of the head)."""
    me = obj.data
    lum = colors @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    kinds = np.where(lum < 0.18, 1, 0)
    for p in me.polygons:
        if kinds[p.index] == 1 and p.center.z > joints["head"] and p.normal.y < -0.3:
            kinds[p.index] = 2
    return kinds


def slot_of(center, joints):
    x, z = center.x, center.z
    t = arm_threshold(joints, z)
    if t is not None and abs(x) > t:
        return "Arm_L" if x < 0 else "Arm_R"
    hx, hz = joints["hip"]
    # The thigh's top plate rises past the hip joint beside the pelvis.
    if z < hz or (z < hz + 0.07 and abs(x) > hx * 0.8):
        return "Leg_L" if x < 0 else "Leg_R"
    return "Body"


def pivot(slot, joints):
    sx, sz = joints["shoulder"]
    hx, hz = joints["hip"]
    return {
        "Body": Vector((0, 0, hz + 0.05)),
        "Arm_L": Vector((-sx, 0, sz)),
        "Arm_R": Vector((sx, 0, sz)),
        "Leg_L": Vector((-hx, 0, hz)),
        "Leg_R": Vector((hx, 0, hz)),
    }[slot]


def split(obj, kinds, joints, mats):
    """One object per slot (plus the visor), each with its joint as origin and only plain materials."""
    me = obj.data
    me.materials.clear()
    for m in mats:
        me.materials.append(m)
    for p in me.polygons:
        p.material_index = int(kinds[p.index])
    groups = {}
    for p in me.polygons:
        key = "Visor" if kinds[p.index] == 2 else slot_of(p.center, joints)
        groups.setdefault(key, []).append(p.index)
    out = {}
    for key, faces in groups.items():
        bm = bmesh.new()
        bm.from_mesh(me)
        keep = set(faces)
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.index not in keep], context="FACES")
        part = bpy.data.meshes.new(key)
        bm.to_mesh(part)
        bm.free()
        for m in me.materials:
            part.materials.append(m)
        ob = bpy.data.objects.new(key, part)
        bpy.context.scene.collection.objects.link(ob)
        origin = pivot("Body" if key == "Visor" else key, joints)
        part.transform(Matrix.Translation(-origin))
        ob.location = origin
        out[key] = ob
    bpy.data.objects.remove(obj)
    visor = out.pop("Visor", None)
    if visor:
        # Unit-sized local coordinates centered on the visor, its front at +y local... the renderer reads the
        # screen in the visor's own space, so scale the mesh up and the node down.
        co = np.array([v.co for v in visor.data.vertices])
        lo, hi = co.min(0), co.max(0)
        center = Vector(((lo + hi) / 2).tolist())
        size = max(hi[0] - lo[0], hi[2] - lo[2])
        visor.data.transform(Matrix.Scale(1 / size, 4) @ Matrix.Translation(-center))
        body = out["Body"]
        visor.parent = body
        visor.matrix_parent_inverse = Matrix.Identity(4)
        visor.location = center
        visor.scale = (size, size, size)
        visor.name = "Body_visor"
    return out


def accessory(key, body, joints):
    """The old figurine's Accessory node, rescaled to the new body's size and kept where it sat relative to it."""
    path = os.path.join(OLD, f"{key}.glb")
    if not os.path.exists(path):
        return None
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    new = set(bpy.data.objects) - before
    acc = next((o for o in new if o.name.split(".")[0] == "Accessory"), None)
    old_body = next((o for o in new if o.name.split(".")[0] == "Body"), None)
    keep = set()
    if acc:
        stack = [acc]
        while stack:
            o = stack.pop()
            keep.add(o)
            stack.extend(o.children)

    def bounds(objs):
        pts = [o.matrix_world @ Vector(c) for o in objs if o.type == "MESH" for c in o.bound_box]
        return Vector([min(p[i] for p in pts) for i in range(3)]), Vector([max(p[i] for p in pts) for i in range(3)])

    if acc and old_body:
        olo, ohi = bounds([old_body, *old_body.children_recursive])
        nlo, nhi = bounds([body, *body.children_recursive])
        rel = [(acc.matrix_world.translation[i] - olo[i]) / max(ohi[i] - olo[i], 1e-3) for i in range(3)]
        scale = min(1.0, (nhi.x - nlo.x) / max(ohi.x - olo.x, 1e-3) * 1.15)
        target = Vector([nlo[i] + rel[i] * (nhi[i] - nlo[i]) for i in range(3)])
        # Heights by the whole figure, piecewise: the vinyl figures' head filled their top ~45%, the robot's head
        # only its top ~15%, so head gear maps onto the head and the rest onto the body below it.
        z = acc.matrix_world.translation.z
        old_top = max(ohi.z, z)
        oz = (z - 0.0) / max(old_top, 1e-3)
        head = joints["head"]
        target.z = head + (oz - OLD_HEAD) / (1 - OLD_HEAD) * (1 - head) if oz > OLD_HEAD else oz / OLD_HEAD * head
        target.z = max(target.z, 0.06) + ACCESSORY_LIFT.get(key, 0.0)
        if key in ACCESSORY_AT:
            target = Vector(ACCESSORY_AT[key])
        acc.parent = None
        acc.matrix_world = Matrix.Translation(target) @ Matrix.Scale(scale, 4)
        acc.name = "Accessory"
    for o in new - keep:
        bpy.data.objects.remove(o)
    return acc


def build(key):
    base, shell, accent = FIGURES[key]
    joints = JOINTS[base]
    obj, colors = load_base(base)
    kinds = classify(obj, colors, joints)
    mats = [
        material(f"Mat_Vinyl_{key}_shell", srgb(shell), roughness=0.4),
        material("Mat_Titanium_frame", srgb("#2b2e33"), metallic=0.85, roughness=0.36),
        material("Mat_Obsidian_eye", srgb("#07080a"), roughness=0.05),
    ]
    # Smooth shading split only at the hardest edges: shared vertices keep the file small (a figure is at most a
    # few hundred pixels tall, softer panel edges do not show).
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(80))
    parts = split(obj, kinds, joints, mats)
    accessory(key, parts["Body"], joints)
    out = os.path.join(MODELS, f"{key}.glb")
    bpy.ops.export_scene.gltf(
        filepath=out,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=False,
        export_normals=True,
        export_materials="EXPORT",
        export_animations=False,
        export_cameras=False,
        export_lights=False,
    )
    tris = sum(len(o.data.polygons) for o in bpy.data.objects if o.type == "MESH")
    print(f"[robots] {key}: base {base}, {tris} faces, {os.path.getsize(out) // 1024} KB")


keys = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else list(FIGURES)
for key in keys:
    build(key)
