import {
  type DataTexture,
  DataUtils,
  HalfFloatType,
  PMREMGenerator,
  type Texture,
  type WebGLRenderer,
} from 'three'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import envDayUrl from '../props/env-day.hdr?url&no-inline'
import type { Vec3 } from './math'

/** Image-based light: a prefiltered cube for reflections, nine SH coefficients for diffuse. */
export interface EnvLight {
  cube: Texture
  maxLod: number
  /** Irradiance / π in world space (three.js SH order, basis constants folded in): diffuse = albedo * sh(N). */
  sh: number[]
  /** World → environment direction (column-major 3x3). */
  rot: number[]
  /** Scales the cube's radiance to the SH's exposure. */
  scale: number
}

/** Irradiance/π straight up that the scene's materials were tuned under. */
const UP_IRRADIANCE = 0.53

/** Projects an equirect HDR (three's mapping, flipY) onto SH9 as irradiance / π in world directions. */
export function projectSH(
  data: ArrayLike<number>,
  w: number,
  h: number,
  channels: number,
  rot: readonly number[],
) {
  const sum = new Array<number>(27).fill(0)
  const [r0 = 0, r1 = 0, r2 = 0, r3 = 0, r4 = 0, r5 = 0, r6 = 0, r7 = 0, r8 = 0] = rot
  for (let j = 0; j < h; j++) {
    const theta = (0.5 - (j + 0.5) / h) * Math.PI
    const dOmega = Math.cos(theta) * ((2 * Math.PI) / w) * (Math.PI / h)
    for (let i = 0; i < w; i++) {
      const phi = ((i + 0.5) / w - 0.5) * 2 * Math.PI
      const ex = Math.cos(theta) * Math.cos(phi)
      const ey = Math.sin(theta)
      const ez = Math.cos(theta) * Math.sin(phi)
      // world = rotᵀ · env (rot maps world → env, column-major).
      const x = r0 * ex + r1 * ey + r2 * ez
      const y = r3 * ex + r4 * ey + r5 * ez
      const z = r6 * ex + r7 * ey + r8 * ez
      const basis = [1, y, z, x, x * y, y * z, 3 * z * z - 1, x * z, x * x - y * y]
      const p = (j * w + i) * channels
      for (let c = 0; c < 3; c++) {
        const v = (data[p + c] ?? 0) * dOmega
        for (let b = 0; b < 9; b++) sum[b * 3 + c] = (sum[b * 3 + c] ?? 0) + v * (basis[b] ?? 0)
      }
    }
  }
  // Basis constant squared (projection and evaluation) times the clamped-cosine band factor Â_l / π.
  const norm = [0.282095, 0.488603, 0.488603, 0.488603, 1.092548, 1.092548, 0.315392, 1.092548, 0.546274]
  const band = [1, 2 / 3, 2 / 3, 2 / 3, 1 / 4, 1 / 4, 1 / 4, 1 / 4, 1 / 4]
  return sum.map((v, i) => {
    const b = Math.floor(i / 3)
    return v * (norm[b] ?? 0) ** 2 * (band[b] ?? 0)
  })
}

/** Irradiance / π of SH9 coefficients (projectSH's layout) for a world normal. */
export function evalSH(sh: readonly number[], n: Vec3, c: number) {
  const [x, y, z] = n
  const basis = [1, y, z, x, x * y, y * z, 3 * z * z - 1, x * z, x * x - y * y]
  return basis.reduce((acc, v, b) => acc + v * (sh[b * 3 + c] ?? 0), 0)
}

/** Rotation about +y turning the azimuth of `from` onto that of `to` (column-major 3x3). */
export function yawRotation(from: Vec3, to: Vec3) {
  const a = Math.atan2(to[2], to[0]) - Math.atan2(from[2], from[0])
  const c = Math.cos(a)
  const s = Math.sin(a)
  // x' = x c − z s, z' = x s + z c
  return [c, 0, s, 0, 1, 0, -s, 0, c]
}

/** Loads the day HDRI and prefilters it; the key light's azimuth lines up with the HDRI's brightest side. */
export async function loadEnv(three: WebGLRenderer, keyDir: Vec3): Promise<EnvLight> {
  const tex = (await new HDRLoader().setDataType(HalfFloatType).loadAsync(envDayUrl)) as DataTexture
  const { data, width, height } = tex.image as { data: Uint16Array; width: number; height: number }
  const floats = Float32Array.from(data, (v) => DataUtils.fromHalfFloat(v))
  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1]
  const raw = projectSH(floats, width, height, 4, identity)
  const lum = (b: number) =>
    0.2126 * (raw[b * 3] ?? 0) + 0.7152 * (raw[b * 3 + 1] ?? 0) + 0.0722 * (raw[b * 3 + 2] ?? 0)
  // L1 terms are (y, z, x): the HDRI's dominant light direction in its own frame.
  const dominant: Vec3 = [lum(3), lum(1), lum(2)]
  const rot = yawRotation(keyDir, dominant)
  const sh = projectSH(floats, width, height, 4, rot)
  const up = [0, 1, 2].map((c) => evalSH(sh, [0, 1, 0], c))
  const scale =
    UP_IRRADIANCE / Math.max(0.2126 * (up[0] ?? 0) + 0.7152 * (up[1] ?? 0) + 0.0722 * (up[2] ?? 0), 1e-4)
  const pmrem = new PMREMGenerator(three)
  const target = pmrem.fromEquirectangular(tex)
  pmrem.dispose()
  tex.dispose()
  const size = target.width
  return {
    cube: target.texture,
    maxLod: Math.log2(size),
    sh: sh.map((v) => v * scale),
    rot,
    scale,
  }
}
