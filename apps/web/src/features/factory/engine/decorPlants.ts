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
 * Draws a lush indoor architectural Ficus tree with 3-way forked trunk, 9 layered clusters,
 * 12 protruding fanned leaf blades, dark mulch soil bed & optional warm Night uplights.
 */
export function drawFicusTree(
  renderer: DrawSink,
  x: number,
  z: number,
  scale = 1.0,
  time = 0,
  seed = 0,
  baseY = 0,
  nightBlend = 0,
) {
  const s = scale
  const root = mat4Mul(mat4Translate(x, baseY, z), mat4Scale(s, s, s))

  // Grounded contact shadow (planter base + wider soft dappled canopy shade)
  renderer.add(
    'plane',
    localTRS(root, 0, 0.008, 0, 0, 1.18, 1, 1.18),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.34,
    0,
    false,
  )
  renderer.add(
    'plane',
    localTRS(root, 0.14, 0.006, 0.1, 0, 2.05, 1, 1.92),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.21,
    0,
    false,
  )
  renderer.add(
    'plane',
    localTRS(root, -0.18, 0.006, -0.12, 0, 1.45, 1, 1.38),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.14,
    0,
    false,
  )

  // Ribbed architectural planter pot + dark shadow plinth + rich dark mulch soil disc
  const useCeramic = Math.floor(Math.abs(seed)) % 3 === 2
  const potCol = useCeramic ? PAL.ceramicIvory : PAL.travertine
  const potMat = useCeramic ? MAT.CERAMIC : MAT.TRAVERTINE
  renderer.add(
    'cyl',
    localTRS(root, 0, 0.025, 0, 0, 0.46, 0.05, 0.46),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add('ribbedPot', localTRS(root, 0, 0.26, 0, seed * 0.7, 0.62, 0.46, 0.62), potCol, potMat)
  renderer.add(
    'cyl',
    localTRS(root, 0, 0.47, 0, 0, 0.55, 0.045, 0.55),
    PAL.soilDark,
    MAT.TRAVERTINE,
    [0, 0, 0],
    1,
    0,
    false,
  )
  drawPlanterUplights(renderer, root, 0.49, nightBlend)

  // Main trunk + 3-way forked upper limbs + secondary twigs (root steady, branches flex with height)
  const air = airAt(x, z, time)
  const airCrown = airAt(x, z, time, 0.26)
  const airTip = airAt(x, z, time, 0.4)
  const swayX = air.x + Math.sin(time * 0.9 + seed * 1.9) * 0.003
  const swayZ = air.z
  renderer.add(
    'cyl',
    localTRS(
      root,
      swayX * 0.14,
      0.78,
      swayZ * 0.14,
      seed * 0.5,
      0.095,
      0.66,
      0.095,
      0.04 + swayZ * 0.35,
      -0.05 - swayX * 0.45,
    ),
    PAL.barkDark,
    MAT.OAK_WOOD,
  )
  const limbs = [
    { dx: -0.12, dy: 1.12, dz: 0.07, rx: 0.26, rz: 0.42, len: 0.5, r: 0.054 },
    { dx: 0.13, dy: 1.16, dz: -0.06, rx: -0.24, rz: -0.38, len: 0.54, r: 0.054 },
    { dx: 0.02, dy: 1.24, dz: -0.1, rx: -0.36, rz: 0.12, len: 0.46, r: 0.048 },
    { dx: -0.22, dy: 1.32, dz: 0.16, rx: 0.34, rz: 0.55, len: 0.3, r: 0.032 },
    { dx: 0.24, dy: 1.38, dz: -0.14, rx: -0.3, rz: -0.5, len: 0.32, r: 0.032 },
    { dx: 0.05, dy: 1.44, dz: 0.14, rx: 0.4, rz: -0.18, len: 0.28, r: 0.03 },
  ]
  for (const b of limbs) {
    const hw = Math.max(0, (b.dy - 0.55) / 1.0)
    const bx = b.dx + swayX * hw * 0.6
    const bz = b.dz + swayZ * hw * 0.6
    renderer.add(
      'cyl',
      localTRS(root, bx, b.dy, bz, 0, b.r, b.len, b.r, b.rx + swayZ * hw * 1.35, b.rz - swayX * hw * 1.15),
      PAL.barkDark,
      MAT.OAK_WOOD,
    )
  }

  // 9 rich layered foliage clusters (phase-lagged crown follows branches)
  const clusters = [
    { x: 0.0, y: 1.46, z: 0.0, sx: 0.64, sy: 0.46, sz: 0.6, col: PAL.leafForest },
    { x: -0.29, y: 1.28, z: 0.17, sx: 0.5, sy: 0.36, sz: 0.48, col: PAL.leafDeep },
    { x: 0.31, y: 1.32, z: -0.15, sx: 0.52, sy: 0.38, sz: 0.46, col: PAL.leafForest },
    { x: 0.17, y: 1.56, z: 0.22, sx: 0.44, sy: 0.34, sz: 0.42, col: PAL.leafOlive },
    { x: -0.23, y: 1.58, z: -0.18, sx: 0.46, sy: 0.36, sz: 0.44, col: PAL.leafOlive },
    { x: 0.04, y: 1.75, z: -0.04, sx: 0.42, sy: 0.32, sz: 0.4, col: PAL.leafShoot },
    { x: -0.1, y: 1.18, z: -0.26, sx: 0.4, sy: 0.3, sz: 0.38, col: PAL.leafDeep },
    { x: 0.26, y: 1.18, z: 0.2, sx: 0.38, sy: 0.28, sz: 0.36, col: PAL.leafDeep },
    { x: -0.34, y: 1.43, z: -0.02, sx: 0.36, sy: 0.28, sz: 0.34, col: PAL.leafOlive },
  ]
  const crownX = airCrown.x + Math.sin(time * 0.9 - 0.25 + seed * 1.9) * 0.004
  const crownZ = airCrown.z
  clusters.forEach((c, idx) => {
    const jx = (seededNoise(seed, idx * 3) - 0.5) * 0.08
    const jz = (seededNoise(seed, idx * 3 + 1) - 0.5) * 0.08
    const lift = Math.max(0.25, (c.y - 0.95) * 1.45)
    const cx = c.x + jx + crownX * lift + airCrown.flutter * 0.055 * Math.sin(idx * 1.7)
    const cz = c.z + jz + crownZ * lift
    const tiltX = crownZ * 0.85 * lift + airCrown.flutter * 0.18 * Math.cos(idx * 1.3)
    const tiltZ = -crownX * 0.85 * lift
    renderer.add(
      'foliageCluster',
      localTRS(root, cx, c.y, cz, seed + idx * 0.9, c.sx, c.sy, c.sz, tiltX, tiltZ),
      c.col,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      seed + idx * 0.37,
      idx < 4,
    )
  })

  // 12 protruding fanned botanical leafBlade sprigs (tips trail slightly & flutter)
  for (let i = 0; i < 12; i++) {
    const tier = i < 7 ? 0 : 1
    const ang = seed * 1.3 + (i / (tier === 0 ? 7 : 5)) * Math.PI * 2 + tier * 0.48
    const rad = tier === 0 ? 0.3 : 0.18
    const ly = tier === 0 ? 1.3 + (i % 3) * 0.12 : 1.66 + (i % 2) * 0.1
    const tipLift = Math.max(0.35, (ly - 0.95) * 1.55)
    const lSway = airTip.flutter * 1.15 * Math.sin(seed + i * 1.3) + airTip.gust * 0.06
    const lScale = tier === 0 ? 0.54 + (i % 2) * 0.1 : 0.46
    const col = tier === 1 ? PAL.leafShoot : i % 2 === 0 ? PAL.leafOlive : PAL.leafForest
    renderer.add(
      'leafBlade',
      localTRS(
        root,
        Math.cos(ang) * rad + airTip.x * tipLift,
        ly,
        Math.sin(ang) * rad + airTip.z * tipLift,
        ang,
        lScale,
        lScale,
        lScale,
        (tier === 1 ? -0.45 : -0.18) + lSway,
        0,
      ),
      col,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      seed + i * 0.41,
      false,
    )
  }
}

/**
 * Draws a lush tropical Monstera Deliciosa planter (Env R3 species diversity):
 * - Ribbed terracotta or travertine planter + dark mulch soil + warm Night uplights
 * - 10 sweeping arched petioles with broad tropical fan leaves (`broadLeaf`)
 */
export function drawMonsteraPlanter(
  renderer: DrawSink,
  x: number,
  z: number,
  scale = 1.0,
  time = 0,
  seed = 0,
  baseY = 0,
  nightBlend = 0,
) {
  const s = scale
  const root = mat4Mul(mat4Translate(x, baseY, z), mat4Scale(s, s, s))
  const air = airAt(x, z, time)

  // Grounded shadow
  renderer.add(
    'plane',
    localTRS(root, 0, 0.008, 0, 0, 1.32, 1, 1.32),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.34,
    0,
    false,
  )
  renderer.add(
    'plane',
    localTRS(root, 0.08, 0.006, 0.06, 0, 1.78, 1, 1.72),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.18,
    0,
    false,
  )

  // Ribbed terracotta or warm stone pot + sculpted lip rim + dark mulch soil + Night uplights
  const useTerra = Math.floor(Math.abs(seed * 3)) % 2 === 0
  const potCol = useTerra ? PAL.ceramicTerra : PAL.travertineWarm
  const potMat = useTerra ? MAT.CERAMIC : MAT.TRAVERTINE
  renderer.add(
    'cyl',
    localTRS(root, 0, 0.025, 0, 0, 0.5, 0.05, 0.5),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add('ribbedPot', localTRS(root, 0, 0.24, 0, seed * 0.5, 0.68, 0.42, 0.68), potCol, potMat)
  renderer.add(
    'torus',
    localTRS(root, 0, 0.445, 0, 0, 0.68, 0.42, 0.68),
    potCol,
    potMat,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(root, 0, 0.435, 0, 0, 0.6, 0.045, 0.6),
    PAL.soilDark,
    MAT.TRAVERTINE,
    [0, 0, 0],
    1,
    0,
    false,
  )
  drawPlanterUplights(renderer, root, 0.46, nightBlend)

  // 10 sweeping tropical Monstera stems + waxy jade-emerald fan leaves in 2 lush tiers
  const fronds = 10
  for (let i = 0; i < fronds; i++) {
    const upper = i >= 6
    const idxInTier = upper ? i - 6 : i
    const countInTier = upper ? 4 : 6
    const ang = seed * 1.7 + (idxInTier / countInTier) * Math.PI * 2 + (upper ? 0.52 : 0.1)
    const breeze = air.flutter * Math.cos(i * 1.4) + air.gust * 0.06 * Math.cos(ang)
    const stemLen = upper ? 0.62 + (i % 2) * 0.1 : 0.44 + (i % 3) * 0.08
    const stemTilt = upper ? 0.3 : 0.58
    const cx = Math.sin(ang) * stemLen * Math.sin(stemTilt)
    const cz = Math.cos(ang) * stemLen * Math.sin(stemTilt)
    const topY = 0.44 + stemLen * Math.cos(stemTilt)

    // Visible curved dark-green petiole stem
    renderer.add(
      'cyl',
      localTRS(
        root,
        cx * 0.48,
        0.44 + (topY - 0.44) * 0.5,
        cz * 0.48,
        ang,
        0.036,
        stemLen,
        0.036,
        stemTilt,
        0,
      ),
      PAL.leafMonsteraDark,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      seed + i,
      false,
    )
    // Waxy tropical jade-emerald broad fan leaf
    const lScale = upper ? 0.7 + (i % 2) * 0.14 : 0.84 + (i % 3) * 0.1
    const col = upper ? PAL.leafMonsteraBright : i % 2 === 0 ? PAL.leafMonsteraMid : PAL.leafMonsteraDark
    renderer.add(
      'broadLeaf',
      localTRS(
        root,
        cx * 0.94,
        topY,
        cz * 0.94,
        ang,
        lScale,
        lScale,
        lScale,
        (upper ? -0.22 : 0.22) + breeze,
        0,
      ),
      col,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      seed + i * 0.55,
      i < 4,
    )
  }
}

/**
 * Draws a sculptural Mediterranean Olive Tree (Env R3 species diversity):
 * - Clean matte ceramic/travertine planter + dark mulch soil + warm Night uplights
 * - Twisting 3-stem pale-warm olive bark trunk + airy forked branches
 * - Feathery silvery-olive canopy clusters + 14 delicate narrow leafBlade sprigs
 */
export function drawOliveTree(
  renderer: DrawSink,
  x: number,
  z: number,
  scale = 1.0,
  time = 0,
  seed = 0,
  baseY = 0,
  nightBlend = 0,
) {
  const s = scale
  const root = mat4Mul(mat4Translate(x, baseY, z), mat4Scale(s, s, s))

  renderer.add(
    'plane',
    localTRS(root, 0, 0.008, 0, 0, 1.15, 1, 1.15),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.32,
    0,
    false,
  )
  renderer.add(
    'plane',
    localTRS(root, 0.16, 0.006, 0.1, 0, 2.15, 1, 2.02),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.19,
    0,
    false,
  )
  renderer.add(
    'plane',
    localTRS(root, -0.2, 0.006, -0.14, 0, 1.5, 1, 1.42),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.13,
    0,
    false,
  )

  // Architectural matte-ivory ceramic cylinder planter + dark mulch soil + Night uplights
  renderer.add(
    'cyl',
    localTRS(root, 0, 0.025, 0, 0, 0.44, 0.05, 0.44),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'ribbedPot',
    localTRS(root, 0, 0.27, 0, seed * 0.4, 0.58, 0.48, 0.58),
    PAL.ceramicIvory,
    MAT.CERAMIC,
  )
  renderer.add(
    'cyl',
    localTRS(root, 0, 0.495, 0, 0, 0.5, 0.04, 0.5),
    PAL.soilDark,
    MAT.TRAVERTINE,
    [0, 0, 0],
    1,
    0,
    false,
  )
  drawPlanterUplights(renderer, root, 0.515, nightBlend)

  const air = airAt(x, z, time)
  const airCrown = airAt(x, z, time, 0.28)
  const airTip = airAt(x, z, time, 0.44)
  const swayX = air.x * 1.15
  const swayZ = air.z * 1.15

  // Twisting 3-stem Mediterranean pale-warm trunk + airy reaching limbs (height-weighted flex)
  const stems = [
    { x: -0.04, y: 0.86, z: 0.02, rx: 0.12, rz: 0.18, len: 0.76, r: 0.062 },
    { x: 0.05, y: 0.9, z: -0.03, rx: -0.14, rz: -0.16, len: 0.82, r: 0.058 },
    { x: 0.0, y: 0.82, z: -0.05, rx: -0.18, rz: 0.08, len: 0.68, r: 0.048 },
    // Airy forked upper branches
    { x: -0.24, y: 1.38, z: 0.14, rx: 0.3, rz: 0.48, len: 0.56, r: 0.034 },
    { x: 0.25, y: 1.44, z: -0.14, rx: -0.28, rz: -0.44, len: 0.6, r: 0.034 },
    { x: 0.04, y: 1.54, z: 0.16, rx: 0.34, rz: -0.12, len: 0.48, r: 0.03 },
    { x: -0.12, y: 1.52, z: -0.22, rx: -0.36, rz: 0.22, len: 0.5, r: 0.03 },
  ]
  for (const b of stems) {
    const hw = Math.max(0, (b.y - 0.55) / 1.05)
    renderer.add(
      'cyl',
      localTRS(
        root,
        b.x + swayX * hw * 0.58,
        b.y,
        b.z + swayZ * hw * 0.58,
        seed * 0.3,
        b.r,
        b.len,
        b.r,
        b.rx + swayZ * hw * 1.4,
        b.rz - swayX * hw * 1.2,
      ),
      PAL.barkOlive,
      MAT.OAK_WOOD,
    )
  }

  // Airy, open silvery-olive canopy puffs (phase-lagged crown follows branches)
  const puffs = [
    { x: -0.36, y: 1.58, z: 0.22, sx: 0.44, sy: 0.26, sz: 0.4, col: PAL.oliveMid },
    { x: 0.38, y: 1.66, z: -0.22, sx: 0.46, sy: 0.26, sz: 0.42, col: PAL.oliveSilver },
    { x: 0.1, y: 1.82, z: 0.24, sx: 0.4, sy: 0.24, sz: 0.38, col: PAL.oliveSilver },
    { x: -0.18, y: 1.78, z: -0.3, sx: 0.42, sy: 0.25, sz: 0.4, col: PAL.oliveDeep },
    { x: 0.02, y: 1.98, z: -0.02, sx: 0.44, sy: 0.26, sz: 0.42, col: PAL.oliveSilver },
    { x: -0.24, y: 1.44, z: -0.16, sx: 0.34, sy: 0.22, sz: 0.34, col: PAL.oliveDeep },
    { x: 0.26, y: 1.46, z: 0.18, sx: 0.36, sy: 0.22, sz: 0.34, col: PAL.oliveMid },
  ]
  const crownX = airCrown.x * 1.2
  const crownZ = airCrown.z * 1.2
  puffs.forEach((c, idx) => {
    const lift = Math.max(0.3, (c.y - 1.05) * 1.45)
    const tiltX = crownZ * 0.9 * lift + airCrown.flutter * 0.2 * Math.sin(idx * 1.7)
    const tiltZ = -crownX * 0.9 * lift
    renderer.add(
      'foliageCluster',
      localTRS(
        root,
        c.x + crownX * lift + airCrown.flutter * 0.045 * Math.sin(idx * 2.1),
        c.y,
        c.z + crownZ * lift,
        seed + idx * 1.1,
        c.sx,
        c.sy,
        c.sz,
        tiltX,
        tiltZ,
      ),
      c.col,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      seed + idx * 0.5,
      idx < 3,
    )
  })

  // 14 feathery narrow silvery-olive sprigs (delicate tip flutter with phase lag)
  for (let i = 0; i < 14; i++) {
    const ang = seed * 1.1 + (i / 14) * Math.PI * 2
    const rad = 0.22 + (i % 3) * 0.14
    const ly = 1.48 + (i % 4) * 0.14
    const tipLift = Math.max(0.4, (ly - 1.05) * 1.55)
    const lSway = airTip.flutter * 1.35 * Math.sin(seed + i * 0.9) + airTip.gust * 0.065
    const col = i % 3 === 0 ? PAL.oliveSilver : i % 3 === 1 ? PAL.oliveMid : PAL.oliveDeep
    renderer.add(
      'leafBlade',
      localTRS(
        root,
        Math.cos(ang) * rad + airTip.x * 1.2 * tipLift,
        ly,
        Math.sin(ang) * rad + airTip.z * 1.2 * tipLift,
        ang,
        0.3,
        0.46,
        0.46,
        -0.28 + lSway,
        0,
      ),
      col,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      seed + i * 0.3,
      false,
    )
  }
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

  const clumpN = Math.max(3, Math.round(w * 1.7))
  for (let c = 0; c < clumpN; c++) {
    const cx = -w * 0.4 + (c / Math.max(1, clumpN - 1)) * w * 0.8
    const a = airAt(x + cx, z, time)
    const breeze = a.flutter * Math.sin(c * 1.9) + a.gust * 0.05

    renderer.add(
      'foliageCluster',
      localTRS(root, cx, h + 0.17, 0, c * 1.2, 0.4, 0.25, 0.36),
      c % 2 === 0 ? PAL.leafDeep : PAL.leafForest,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      c * 0.7,
      false,
    )

    for (let s = 0; s < 3; s++) {
      const syaw = (s / 3) * Math.PI * 2 + c * 0.85
      const sxOff = (s - 1) * 0.055
      const szOff = (s + c) % 2 === 0 ? 0.04 : -0.04
      const sH = 0.62 + (s % 2) * 0.18 + (c % 2) * 0.08
      const sCol = s === 1 ? PAL.leafSnakeEdge : PAL.leafSnakeDark
      renderer.add(
        'leafBlade',
        localTRS(root, cx + sxOff, h + 0.08, szOff, syaw, 0.34, sH, sH, -1.24 + breeze * 0.6, 0),
        sCol,
        MAT.LEAF_RICH,
        [0, 0, 0],
        1,
        c + s * 0.5,
        false,
      )
    }

    for (let f = 0; f < 4; f++) {
      const yaw = (f / 4) * Math.PI * 2 + c * 0.55 + 0.3
      const pitch = -0.28 - (f % 2) * 0.22 + breeze
      const fScale = 0.54 + (f % 2) * 0.14
      const col = f % 3 === 0 ? PAL.leafShoot : f % 3 === 1 ? PAL.leafOlive : PAL.leafForest
      renderer.add(
        'leafBlade',
        localTRS(root, cx, h + 0.12, 0, yaw, fScale, fScale, fScale, pitch, 0),
        col,
        MAT.LEAF_RICH,
        [0, 0, 0],
        1,
        c + f * 0.4,
        false,
      )
    }

    const ivySide = c % 2 === 0 ? 1 : -1
    const ivyYaw = ivySide > 0 ? 0 : Math.PI
    renderer.add(
      'leafBlade',
      localTRS(
        root,
        cx + 0.06,
        h + 0.05,
        ivySide * (d * 0.46),
        ivyYaw + 0.18,
        0.38,
        0.38,
        0.44,
        0.72 + breeze * 0.5,
        0,
      ),
      PAL.leafIvy,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      c * 1.3,
      false,
    )
    renderer.add(
      'leafBlade',
      localTRS(
        root,
        cx - 0.08,
        h + 0.03,
        ivySide * (d * 0.48),
        ivyYaw - 0.22,
        0.32,
        0.32,
        0.38,
        0.92 + breeze * 0.4,
        0,
      ),
      PAL.leafOlive,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      c * 1.7,
      false,
    )
  }
}

/**
 * Draws a cute tiny ceramic pot + succulent / fern rosette for desks and tables.
 */
export function drawDeskPlant(renderer: DrawSink, x: number, y: number, z: number, scale = 1.0, time = 0) {
  const s = scale
  const root = mat4Mul(mat4Translate(x, y, z), mat4Scale(s, s, s))
  renderer.add(
    'ribbedPot',
    localTRS(root, 0, 0.055, 0, 0.4, 0.115, 0.11, 0.115),
    PAL.ceramicTerra,
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(root, 0, 0.108, 0, 0, 0.095, 0.014, 0.095),
    PAL.soilDark,
    MAT.TRAVERTINE,
    [0, 0, 0],
    1,
    0,
    false,
  )
  const air = airAt(x, z, time)
  const sway = air.flutter * 0.5 + air.gust * 0.025
  for (let i = 0; i < 6; i++) {
    const ang = (i / 6) * Math.PI * 2 + 0.2
    renderer.add(
      'leafBlade',
      localTRS(root, 0, 0.112, 0, ang, 0.16, 0.16, 0.16, -0.32 + sway, 0),
      i % 2 === 0 ? PAL.leafForest : PAL.leafOlive,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      i * 0.5,
      false,
    )
  }
  for (let i = 0; i < 4; i++) {
    const ang = (i / 4) * Math.PI * 2 + 0.55
    renderer.add(
      'leafBlade',
      localTRS(root, 0, 0.122, 0, ang, 0.11, 0.12, 0.11, -0.68 + sway, 0),
      PAL.leafShoot,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      i * 0.9,
      false,
    )
  }
}
