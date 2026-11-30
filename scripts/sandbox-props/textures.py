"""Sandbox surface textures from Poly Haven (CC0), packed for the campus shader.

Run: /Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/sandbox-props/textures.py
Writes apps/web/src/features/factory/props/tex-<key>-{albedo,detail}.webp (needs cwebp on PATH):
- albedo: linear base color times ambient occlusion, divided by its mean (stored at 0.5), so the scene keeps its
  palette and the texture only adds real variation;
- detail: OpenGL normal x/y in RG, roughness in B.
"""

import os
import subprocess
import urllib.request

import bpy
import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "apps/web/src/features/factory/props")
CACHE = os.path.expanduser("~/.cache/gonggong-sandbox-props/textures")
SIZE = 512

# key: Poly Haven id. The order is the texture-array layer order (renderer.ts SURFACE).
TEXTURES = {
    "concrete": "concrete_floor_01",
    "oak": "oak_veneer_01",
    "wool": "poly_wool_herringbone",
    "plaster": "white_plaster_02",
}


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "gonggong-sandbox-props"})
    with urllib.request.urlopen(req) as r:
        return r.read()


def load(asset_id, kind):
    path = os.path.join(CACHE, f"{asset_id}_{kind}_1k.jpg")
    if not os.path.exists(path):
        with open(path, "wb") as f:
            f.write(get(f"https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/{asset_id}/{asset_id}_{kind}_1k.jpg"))
    img = bpy.data.images.load(path)
    img.colorspace_settings.name = "Non-Color"
    if tuple(img.size) != (SIZE, SIZE):
        img.scale(SIZE, SIZE)
    px = np.empty(SIZE * SIZE * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    return px.reshape(SIZE, SIZE, 4)


def save(px, name):
    img = bpy.data.images.new(name, SIZE, SIZE, alpha=False, float_buffer=False)
    img.colorspace_settings.name = "Non-Color"
    img.pixels.foreach_set(np.clip(px, 0, 1).astype(np.float32).ravel())
    png = os.path.join(CACHE, f"{name}.png")
    img.filepath_raw = png
    img.file_format = "PNG"
    img.save()
    out = os.path.join(OUT, f"{name}.webp")
    subprocess.run(["cwebp", "-quiet", "-q", "80", png, "-o", out], check=True)
    print("wrote", out, os.path.getsize(out))


os.makedirs(CACHE, exist_ok=True)
for key, asset_id in TEXTURES.items():
    diff = load(asset_id, "diff")
    arm = load(asset_id, "arm")
    lin = np.where(diff[..., :3] <= 0.04045, diff[..., :3] / 12.92, ((diff[..., :3] + 0.055) / 1.055) ** 2.4)
    lin = lin * arm[..., :1]
    albedo = np.ones((SIZE, SIZE, 4), dtype=np.float32)
    albedo[..., :3] = lin / lin.reshape(-1, 3).mean(axis=0) * 0.5
    save(albedo, f"tex-{key}-albedo")

    nor = load(asset_id, "nor_gl")
    detail = np.stack([nor[..., 0], nor[..., 1], arm[..., 1], np.ones_like(arm[..., 0])], axis=-1)
    save(detail, f"tex-{key}-detail")
