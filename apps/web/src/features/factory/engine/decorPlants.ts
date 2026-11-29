import {
  type Mat4,
  mat4Mul,
  mat4RotateX,
  mat4RotateY,
  mat4RotateZ,
  mat4Scale,
  mat4Translate,
  type Vec3,
} from './math'
import { prop } from './props'
import { type DrawSink, MAT } from './renderer'

/** Studio plants ported from the factory-workbench demo, plus the shared decor helpers. */

/**
 * Air through the open north windows drifting south: gust fronts travel down the room so neighbouring plants
 * lean together a beat apart. `phaseLag` lets canopies and tips trail their branches.
 */
export function airAt(x: number, z: number, t: number, phaseLag = 0) {
  const tt = t - phaseLag
  const front = z * 0.42 - tt * 1.05 + Math.sin(x * 0.27 + tt * 0.13) * 1.4
  const swell = 0.5 + 0.5 * Math.sin(z * 0.19 - tt * 0.47 + x * 0.11)
  const gust = (0.5 + 0.5 * Math.sin(front)) ** 3 * (0.72 + 0.28 * swell)
  const s = 0.32 + 0.68 * gust
  return {
    x: (Math.sin(tt * 0.41 + z * 0.23 + x * 0.11) * 0.75 + Math.cos(tt * 0.89 + x * 0.31) * 0.25) * 0.009 * s,
    z: 0.044 * s,
    flutter:
      (Math.sin(tt * 6.1 + x * 3.7 + z * 2.3) * 0.6 + Math.sin(tt * 9.3 + x * 1.3 - z * 1.1) * 0.4) *
      0.078 *
      s,
    gust,
  }
}

export const PAL = {
  oakWarm: [0.76, 0.58, 0.39],
  oakLight: [0.81, 0.65, 0.47],
  barkDark: [0.32, 0.22, 0.15],
  barkOlive: [0.54, 0.46, 0.37],
  soilDark: [0.13, 0.1, 0.07],
  travertine: [0.88, 0.84, 0.76],
  travertineWarm: [0.85, 0.8, 0.71],
  ceramicIvory: [0.94, 0.93, 0.89],
  ceramicTerra: [0.78, 0.48, 0.35],
  ceramicSage: [0.64, 0.72, 0.65],
  aluBright: [0.84, 0.86, 0.89],
  aluMid: [0.74, 0.76, 0.8],
  brassWarm: [0.78, 0.62, 0.36],
  titaniumDark: [0.18, 0.2, 0.24],
  charcoalSeat: [0.23, 0.25, 0.29],
  rugOat: [0.83, 0.79, 0.73],
  rugWorkshop: [0.84, 0.83, 0.8],
  sofaBoucle: [0.86, 0.84, 0.79],
  pillowSage: [0.46, 0.59, 0.49],
  pillowTerra: [0.79, 0.44, 0.32],
  pillowOchre: [0.84, 0.67, 0.3],
  // Rich deep-green Ficus & waxy tropical jade-emerald Monstera palette
  leafDeep: [0.14, 0.34, 0.18],
  leafForest: [0.18, 0.41, 0.22],
  leafOlive: [0.3, 0.55, 0.28],
  leafShoot: [0.46, 0.71, 0.36],
  leafMonsteraDark: [0.1, 0.3, 0.17],
  leafMonsteraMid: [0.14, 0.37, 0.21],
  leafMonsteraBright: [0.24, 0.52, 0.29],
  leafGrass: [0.28, 0.46, 0.25],
  leafGrassTip: [0.54, 0.58, 0.32],
  // Silvery-sage Mediterranean Olive palette
  oliveDeep: [0.26, 0.39, 0.26],
  oliveMid: [0.38, 0.5, 0.36],
  oliveSilver: [0.49, 0.59, 0.45],
  leafSnakeDark: [0.16, 0.38, 0.21],
  leafSnakeEdge: [0.42, 0.65, 0.31],
  leafIvy: [0.22, 0.49, 0.24],
} satisfies Record<string, Vec3>

export function localTRS(
  root: Mat4,
  x: number,
  y: number,
  z: number,
  ry = 0,
  sx = 1,
  sy = 1,
  sz = 1,
  rx = 0,
  rz = 0,
) {
  let m = mat4Mul(root, mat4Translate(x, y, z))
  if (ry) m = mat4Mul(m, mat4RotateY(ry))
  if (rx) m = mat4Mul(m, mat4RotateX(rx))
  if (rz) m = mat4Mul(m, mat4RotateZ(rz))
  return mat4Mul(m, mat4Scale(sx, sy, sz))
}

export function seededNoise(seed: number, idx: number) {
  const v = Math.sin(seed * 127.1 + idx * 311.7) * 43758.5453
  return v - Math.floor(v)
}

function drawPlanterUplights(renderer: DrawSink, root: Mat4, soilY: number, nightBlend: number) {
  const on = nightBlend
  if (on <= 0.05) return
  const upEm = [1.45 * on, 0.92 * on, 0.34 * on]
  const poolEm = [1.22 * on, 0.76 * on, 0.28 * on]
  renderer.add(
    'cyl',
    localTRS(root, 0.16, soilY + 0.015, 0.1, 0, 0.045, 0.016, 0.045),
    [1, 0.92, 0.72],
    MAT.EMISSIVE,
    upEm,
    0.95,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(root, -0.15, soilY + 0.015, -0.11, 0, 0.045, 0.016, 0.045),
    [1, 0.92, 0.72],
    MAT.EMISSIVE,
    upEm,
    0.95,
    0,
    false,
  )
  renderer.add(
    'plane',
    localTRS(root, 0, soilY + 0.024, 0, 0, 0.52, 1, 0.52),
    [1, 1, 1],
    MAT.GLOW_POOL,
    poolEm,
    0.3 * on,
    0,
    false,
  )
}

/**
 * A Poly Haven potted plant (props.ts) `height` tall: a soft contact shadow, the plant turned by `seed` so
 * neighbours differ, and warm uplights in its soil at night. `soil` is the soil line as a share of the height.
 */
/** The scans are shot in shade: lift them to sit with the campus's daylight greens. */
const MONSTERA_TINT = [1.2, 1.24, 1.16]
const FICUS_TINT = [1.12, 1.16, 1.08]

function drawPottedPlant(
  renderer: DrawSink,
  key: 'ficus' | 'monstera',
  x: number,
  z: number,
  height: number,
  soil: number,
  seed: number,
  baseY: number,
  nightBlend: number,
) {
  const root = mat4Translate(x, baseY, z)
  const spread = height * (key === 'ficus' ? 0.62 : 0.85)
  renderer.add(
    'plane',
    localTRS(root, 0, 0.008, 0, 0, spread, 1, spread),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.34,
    0,
    false,
  )
  renderer.add(
    prop(key),
    localTRS(root, 0, 0, 0, seed * 2.3, height, height, height),
    key === 'monstera' ? MONSTERA_TINT : FICUS_TINT,
    MAT.PROP,
  )
  drawPlanterUplights(renderer, mat4Mul(root, mat4Scale(height, 1, height)), height * soil, nightBlend)
}

export function drawFicusTree(
  renderer: DrawSink,
  x: number,
  z: number,
  scale = 1.0,
  _time = 0,
  seed = 0,
  baseY = 0,
  nightBlend = 0,
) {
  drawPottedPlant(renderer, 'ficus', x, z, 1.9 * scale, 0.27, seed, baseY, nightBlend)
}

export function drawMonsteraPlanter(
  renderer: DrawSink,
  x: number,
  z: number,
  scale = 1.0,
  _time = 0,
  seed = 0,
  baseY = 0,
  nightBlend = 0,
) {
  drawPottedPlant(renderer, 'monstera', x, z, 1.25 * scale, 0.42, seed, baseY, nightBlend)
}

/** The olive spot takes a taller, turned ficus: one tree model reads better than two half-matching ones. */
export function drawOliveTree(
  renderer: DrawSink,
  x: number,
  z: number,
  scale = 1.0,
  _time = 0,
  seed = 0,
  baseY = 0,
  nightBlend = 0,
) {
  drawPottedPlant(renderer, 'ficus', x, z, 2.1 * scale, 0.27, seed + 1.3, baseY, nightBlend)
}

/**
 * Draws an architectural stone planter trough with Snake Plant blades, fern fronds & cascading ivy.
 */
export function drawPlanterTrough(
  renderer: DrawSink,
  x: number,
  z: number,
  len = 2.4,
  rotY = 0,
  time = 0,
  baseY = 0,
) {
  const root = mat4Mul(mat4Translate(x, baseY, z), mat4RotateY(rotY))
  const w = Math.max(1.0, len)
  const d = 0.52
  const h = 0.42

  renderer.add(
    'plane',
    localTRS(root, 0, 0.008, 0, 0, w + 0.58, 1, d + 0.54),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.34,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    localTRS(root, 0, 0.03, 0, 0, w - 0.08, 0.06, d - 0.08),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'bevelBox',
    localTRS(root, 0, h * 0.5 + 0.04, 0, 0, w, h, d),
    PAL.travertineWarm,
    MAT.TRAVERTINE,
  )
  renderer.add(
    'bevelBox',
    localTRS(root, 0, h + 0.045, 0, 0, w + 0.03, 0.028, d + 0.03),
    PAL.aluMid,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    localTRS(root, 0, h + 0.04, 0, 0, w - 0.09, 0.03, d - 0.09),
    PAL.soilDark,
    MAT.TRAVERTINE,
    [0, 0, 0],
    1,
    0,
    false,
  )

  const pebbleN = Math.max(5, Math.floor(w * 2.8))
  for (let p = 0; p < pebbleN; p++) {
    const px = -w * 0.43 + (p / Math.max(1, pebbleN - 1)) * w * 0.86
    const pz = (seededNoise(x + z, p) - 0.5) * 0.24
    const pCol = p % 2 === 0 ? [0.76, 0.74, 0.7] : [0.54, 0.53, 0.5]
    renderer.add(
      'sphere',
      localTRS(root, px, h + 0.062, pz, 0, 0.11, 0.045, 0.085),
      pCol,
      MAT.TRAVERTINE,
      [0, 0, 0],
      1,
      0,
      false,
    )
  }

  // Monstera foliage (the scan without its pot) rooted in the soil.
  const n = Math.max(3, Math.round(w / 0.55))
  for (let c = 0; c < n; c++) {
    const cx = -w * 0.4 + (c / Math.max(1, n - 1)) * w * 0.8
    const k = 0.62 * (0.85 + seededNoise(x + z, c + 7) * 0.3)
    renderer.add(
      prop('monsteraFoliage'),
      localTRS(root, cx, h + 0.02, (seededNoise(x, c) - 0.5) * 0.12, c * 2.1 + x, k, k, k),
      MONSTERA_TINT,
      MAT.PROP,
      [0, 0, 0],
      1,
      0,
      c % 2 === 0,
    )
  }
}

/** A small succulent for desks and shelves, `0.28 * scale` tall. */
export function drawDeskPlant(renderer: DrawSink, x: number, y: number, z: number, scale = 1.0, _time = 0) {
  const h = 0.28 * scale
  renderer.add(prop('succulent'), TRSy(x, y, z, h), [1, 1, 1], MAT.PROP, [0, 0, 0], 1, 0, false)
}

const TRSy = (x: number, y: number, z: number, s: number) =>
  mat4Mul(mat4Translate(x, y, z), mat4Scale(s, s, s))
