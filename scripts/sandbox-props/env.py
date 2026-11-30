"""Sandbox environment light from a Poly Haven (CC0) HDRI: download the 1k HDR and shrink it to 512x256.

Run: /Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/sandbox-props/env.py
Writes apps/web/src/features/factory/props/env-<key>.hdr. The renderer prefilters it (PMREM, a 256 cube needs no
more than 512 px of width) and takes the diffuse light from its spherical harmonics.
"""

import os
import urllib.request

import bpy

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "apps/web/src/features/factory/props")
CACHE = os.path.expanduser("~/.cache/gonggong-sandbox-props/hdri")

ENVS = {"day": "photo_studio_loft_hall"}


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "gonggong-sandbox-props"})
    with urllib.request.urlopen(req) as r:
        return r.read()


os.makedirs(CACHE, exist_ok=True)
for key, asset_id in ENVS.items():
    src = os.path.join(CACHE, f"{asset_id}_1k.hdr")
    if not os.path.exists(src):
        with open(src, "wb") as f:
            f.write(get(f"https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/{asset_id}_1k.hdr"))
    img = bpy.data.images.load(src)
    img.scale(512, 256)
    img.filepath_raw = os.path.join(OUT, f"env-{key}.hdr")
    img.file_format = "HDR"
    img.save()
    print("wrote", img.filepath_raw)
