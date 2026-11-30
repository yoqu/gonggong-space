"""Sandbox props from Poly Haven (CC0): download, trim, decimate and export small GLBs for the 3D campus.

Run: /Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/sandbox-props/build.py
Writes apps/web/src/features/factory/props/<key>.glb, then packs it with gltf-transform (meshopt geometry, WebP
textures; three.js decodes both without extra files). Each prop keeps only its base-color textures (the campus
shader lights them itself), sits on y = 0 centered on x/z and is one unit tall.
"""

import json
import os
import subprocess
import urllib.request

import bpy

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "apps/web/src/features/factory/props")
CACHE = os.path.expanduser("~/.cache/gonggong-sandbox-props")

GLTF_TRANSFORM = "@gltf-transform/cli@4.5.1"

# key: (Poly Haven id, triangle budget per part (by a word of its object name; others keep theirs), texture size,
# material names to drop). Soil and pebbles are barely seen: they give their triangles to the leaves.
PROPS = {
    "ficus": ("potted_plant_01", {"leaves": 30000, "stem": 3000, "pot": 2500, "pebbles": 1200}, 512, []),
    "monstera": ("potted_plant_02", {"pot": 2500, "dirt": 1200}, 512, []),
    "succulent": ("potted_plant_04", {"pot": 1500, "ground": 600}, 256, []),
    # The monstera without its pot and soil, for planter troughs.
    "monsteraFoliage": ("potted_plant_02", {}, 512, ["potted_plant_02_pot"]),
    "coffeeTable": ("modern_coffee_table_01", {}, 512, []),
}


def get(url):
    # The Poly Haven API turns away Python's default user agent.
    req = urllib.request.Request(url, headers={"User-Agent": "gonggong-sandbox-props"})
    with urllib.request.urlopen(req) as r:
        return r.read()


def fetch(asset_id):
    folder = os.path.join(CACHE, asset_id)
    gltf = os.path.join(folder, f"{asset_id}.gltf")
    if os.path.exists(gltf):
        return gltf
    files = json.loads(get(f"https://api.polyhaven.com/files/{asset_id}"))["gltf"]["1k"]["gltf"]
    os.makedirs(folder, exist_ok=True)
    for rel, f in [(f"{asset_id}.gltf", files), *files["include"].items()]:
        path = os.path.join(folder, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as out:
            out.write(get(f["url"]))
    return gltf


def triangles(objs):
    return sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in objs)


def build(key, asset_id, budgets, tex_size, drop):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=fetch(asset_id))
    for o in list(bpy.data.objects):
        dropped = any(s.material and s.material.name in drop for s in o.material_slots)
        if o.type != "MESH" or dropped or (drop and "dirt" in o.name):
            bpy.data.objects.remove(o)
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    before = triangles(meshes)
    for o in meshes:
        budget = next((b for word, b in budgets.items() if word in o.name), None)
        tris = triangles([o])
        if budget and tris > budget:
            # Collapse keeps the silhouette better than planar dissolve on these scans.
            mod = o.modifiers.new("decimate", "DECIMATE")
            mod.ratio = budget / tris
            mod.use_collapse_triangulate = True
            bpy.context.view_layer.objects.active = o
            bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


    # Blender is Z-up: stand the prop on z = 0, centered on x / y, one unit tall (scenes scale it to their height).
    xs, ys, zs = zip(*(v.co for v in obj.data.vertices))
    dx, dy, dz = -(min(xs) + max(xs)) / 2, -(min(ys) + max(ys)) / 2, -min(zs)
    k = 1 / (max(zs) - min(zs))
    for v in obj.data.vertices:
        v.co.x = (v.co.x + dx) * k
        v.co.y = (v.co.y + dy) * k
        v.co.z = (v.co.z + dz) * k
    footprint = ((max(xs) - min(xs)) * k, (max(ys) - min(ys)) * k)

    for mat in obj.data.materials:
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        for name in ("Normal", "Roughness", "Metallic", "Alpha"):
            for link in list(bsdf.inputs[name].links):
                mat.node_tree.links.remove(link)
    for img in bpy.data.images:
        if img.users and img.size[0] > tex_size:
            img.scale(tex_size, tex_size)

    os.makedirs(OUT, exist_ok=True)
    out = os.path.join(OUT, f"{key}.glb")
    bpy.ops.export_scene.gltf(
        filepath=out,
        export_format="GLB",
        export_image_format="JPEG",
        export_jpeg_quality=82,
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_animations=False,
        export_cameras=False,
        export_lights=False,
    )
    raw = os.path.getsize(out) // 1024
    subprocess.run(
        ["npx", "-y", GLTF_TRANSFORM, "optimize", out, out, "--compress", "meshopt", "--texture-compress", "webp",
         "--simplify", "false"],
        check=True,
        capture_output=True,
    )
    w, d = footprint
    size = f"{raw} -> {os.path.getsize(out) // 1024}"
    print(f"[props] {key}: {asset_id} {before} -> {triangles([obj])} tris, {size} KB, footprint {w:.2f} x {d:.2f}")


# PROPS_ONLY=key1,key2 rebuilds just those.
only = [k for k in os.environ.get("PROPS_ONLY", "").split(",") if k]
for key, spec in PROPS.items():
    if not only or key in only:
        build(key, *spec)
