import { airAt, drawOliveTree, localTRS, PAL } from './decorPlants'
import { mat4Mul, mat4RotateY, mat4Translate, mix3 } from './math'
import { type DrawSink, MAT } from './renderer'

/** Paths, bollards, wayfinding and the pocket garden of the courtyard. */

/**
 * Draws a sleek matte-black architectural path bollard light (0.42m tall)
 * with warm 2700K recessed cap glow + soft downward terrazzo light pool in Night Mode.
 */
export function drawPathBollard(renderer: DrawSink, x: number, z: number, nightBlend = 0) {
  const root = mat4Translate(x, 0, z)
  const on = nightBlend
  const warmEm = on >= 0.05 ? [1.95 * on, 1.24 * on, 0.44 * on] : [0.14, 0.1, 0.05]

  renderer.add(
    'plane',
    localTRS(root, 0, 0.008, 0, 0, 0.36, 1, 0.36),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.32,
    0,
    false,
  )
  // Matte-black cylindrical post + flanged base
  renderer.add(
    'cyl',
    localTRS(root, 0, 0.014, 0, 0, 0.14, 0.024, 0.14),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add('cyl', localTRS(root, 0, 0.18, 0, 0, 0.092, 0.32, 0.092), PAL.titaniumDark, MAT.TITANIUM)
  // Warm 2700K recessed emitter louver band (off at noon, glows dusk -> night)
  renderer.add(
    'cyl',
    localTRS(root, 0, 0.365, 0, 0, 0.082, 0.065, 0.082),
    on >= 0.05 ? [1.0, 0.92, 0.72] : [0.76, 0.74, 0.7],
    MAT.EMISSIVE,
    warmEm,
    0.96,
    0,
    false,
  )
  // Brushed brass accent ring + overhanging matte-black cap
  renderer.add(
    'cyl',
    localTRS(root, 0, 0.332, 0, 0, 0.098, 0.014, 0.098),
    PAL.brassWarm,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add('cyl', localTRS(root, 0, 0.412, 0, 0, 0.118, 0.032, 0.118), PAL.titaniumDark, MAT.TITANIUM)

  // Soft downward warm 2700K terrazzo light-spill pool (strictly gated by lampOn, soft below bloom threshold)
  if (on >= 0.05) {
    const poolEm = [1.3 * on, 0.8 * on, 0.29 * on]
    renderer.add(
      'plane',
      localTRS(root, 0, 0.012, 0, 0, 1.15, 1, 1.15),
      [1, 1, 1],
      MAT.GLOW_POOL,
      poolEm,
      0.38 * on,
      0,
      false,
    )
  }
}

/**
 * Draws a sleek minimalist Apple-Park Campus Wayfinding Stele / Monolith (0.95m tall):
 * - Brushed anodized aluminum chassis + warm vertical oak-slat side accent
 * - Matte dark-slate directory panel w/ clean engraved horizontal lines & zone color dots
 * - Warm 2700K Night base accent strip & soft terrazzo glow pool
 */
export function drawWayfindingStele(renderer: DrawSink, x: number, z: number, nightBlend = 0, rotY = 0) {
  const root = mat4Mul(mat4Translate(x, 0, z), mat4RotateY(rotY))
  const aluCol = mix3(PAL.aluBright, [0.42, 0.45, 0.52], nightBlend)
  const oakCol = mix3(PAL.oakWarm, [0.54, 0.4, 0.27], nightBlend * 0.4)

  // Grounded contact shadow
  renderer.add(
    'plane',
    localTRS(root, 0, 0.008, 0, 0, 0.72, 1, 0.48),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.34,
    0,
    false,
  )

  // Matte-black titanium anchor shoe
  renderer.add('bevelBox', localTRS(root, 0, 0.03, 0, 0, 0.48, 0.06, 0.18), PAL.titaniumDark, MAT.TITANIUM)
  // Brushed aluminum monolith chassis (0.95m tall) + warm oak-slat vertical accent bar on left edge
  renderer.add('bevelBox', localTRS(root, 0, 0.5, 0, 0, 0.44, 0.9, 0.09), aluCol, MAT.ALUMINUM)
  renderer.add('bevelBox', localTRS(root, -0.175, 0.5, 0, 0, 0.08, 0.84, 0.098), oakCol, MAT.WOOD_SLAT)
  // Matte dark-slate directory inset faces (front & back)
  renderer.add(
    'sharpBox',
    localTRS(root, 0.035, 0.54, 0.046, 0, 0.3, 0.68, 0.008),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    localTRS(root, 0.035, 0.54, -0.046, 0, 0.3, 0.68, 0.008),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )

  // Clean engraved horizontal directory lines & zone indicator dots (Lounge emerald, Workshops sky, Courtyard amber)
  const rows = [
    { y: 0.74, dot: [0.22, 1.55, 0.85], w: 0.17 },
    { y: 0.6, dot: [0.18, 1.25, 2.35], w: 0.19 },
    { y: 0.46, dot: [2.25, 1.45, 0.32], w: 0.15 },
    { y: 0.34, dot: [0.75, 0.82, 0.92], w: 0.13 },
  ]
  for (const side of [1, -1]) {
    const fz = side * 0.052
    for (const r of rows) {
      renderer.add(
        'sphere',
        localTRS(root, -0.075, r.y, fz, 0, 0.024, 0.024, 0.012),
        [1, 1, 1],
        MAT.EMISSIVE,
        r.dot,
        0.95,
        0,
        false,
      )
      renderer.add(
        'sharpBox',
        localTRS(root, 0.045, r.y, fz, 0, r.w, 0.014, 0.006),
        [0.88, 0.9, 0.94],
        MAT.CERAMIC,
        [0.1, 0.12, 0.15],
        1,
        0,
        false,
      )
    }
  }

  // Warm 2700K recessed Night/Dusk base accent strip + soft terrazzo glow pool
  const on = nightBlend
  const baseEm = on >= 0.05 ? [1.75 * on, 1.12 * on, 0.4 * on] : [0.12, 0.09, 0.04]
  renderer.add(
    'sharpBox',
    localTRS(root, 0, 0.068, 0.055, 0, 0.4, 0.014, 0.012),
    on >= 0.05 ? [1, 0.92, 0.74] : [0.72, 0.7, 0.66],
    MAT.EMISSIVE,
    baseEm,
    0.96,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    localTRS(root, 0, 0.068, -0.055, 0, 0.4, 0.014, 0.012),
    on >= 0.05 ? [1, 0.92, 0.74] : [0.72, 0.7, 0.66],
    MAT.EMISSIVE,
    baseEm,
    0.96,
    0,
    false,
  )
  if (on >= 0.05) {
    const poolEm = [1.22 * on, 0.76 * on, 0.28 * on]
    renderer.add(
      'plane',
      localTRS(root, 0, 0.012, 0, 0, 1.05, 1, 0.8),
      [1, 1, 1],
      MAT.GLOW_POOL,
      poolEm,
      0.32 * on,
      0,
      false,
    )
  }
}

/**
 * Draws an Apple-Park Courtyard Pocket Garden Island (~2.7m x 2.3m):
 * - Harmonized pale warm architectural travertine plinth (#dcd4c6) with slim brass perimeter trim
 * - Multi-stem Mediterranean Olive tree in recessed dark mulch bed w/ Night uplights & dappled shade
 * - Integrated warm slatted-oak courtyard bench + ornamental sedge grass + Night step-light glow
 */
export function drawPocketGardenIsland(renderer: DrawSink, x: number, z: number, time = 0, nightBlend = 0) {
  const root = mat4Translate(x, 0, z)
  const oakCol = mix3(PAL.oakWarm, [0.54, 0.4, 0.27], nightBlend * 0.4)
  // Refined pale warm architectural travertine matching espresso bar & troughs!
  const travCol = mix3([0.87, 0.84, 0.78], [0.44, 0.43, 0.41], nightBlend * 0.62)

  // Soft widened ambient ground contact shadow
  renderer.add(
    'plane',
    localTRS(root, 0, 0.006, 0, 0, 3.45, 1, 2.95),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.34,
    0,
    false,
  )

  // Recessed titanium reveal base + pale warm travertine plinth + 4 SLIM brushed-brass perimeter trim strips
  renderer.add(
    'sharpBox',
    localTRS(root, 0, 0.024, 0, 0, 2.52, 0.048, 2.12),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add('bevelBox', localTRS(root, 0, 0.095, 0, 0, 2.7, 0.11, 2.3), travCol, MAT.TRAVERTINE)
  // Slim perimeter brass edge inlay (leaves pale warm travertine top fully visible!)
  renderer.add(
    'sharpBox',
    localTRS(root, 0, 0.151, -1.12, 0, 2.66, 0.006, 0.032),
    PAL.brassWarm,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    localTRS(root, 0, 0.151, 1.12, 0, 2.66, 0.006, 0.032),
    PAL.brassWarm,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    localTRS(root, -1.32, 0.151, 0, 0, 0.032, 0.006, 2.26),
    PAL.brassWarm,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    localTRS(root, 1.32, 0.151, 0, 0, 0.032, 0.006, 2.26),
    PAL.brassWarm,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )

  // Recessed dark organic mulch garden bed (north-left portion of plinth)
  renderer.add(
    'bevelBox',
    localTRS(root, -0.35, 0.158, -0.22, 0, 1.56, 0.036, 1.44),
    PAL.soilDark,
    MAT.TRAVERTINE,
    [0, 0, 0],
    1,
    0,
    false,
  )

  // Sculptural multi-stem Mediterranean Olive tree rising from garden bed
  drawOliveTree(renderer, x - 0.38, z - 0.24, 1.06, time, 5.4, 0.14, nightBlend)

  // Low ornamental grass / sedge border tufts & smooth architectural river stones
  const grassSpots: [number, number][] = [
    [-0.95, -0.75],
    [-0.95, -0.22],
    [-0.95, 0.32],
    [-0.35, -0.78],
    [0.24, -0.75],
    [0.28, -0.2],
  ]
  grassSpots.forEach(([gx, gz], idx) => {
    const a = airAt(x + gx, z + gz, time)
    const breeze = a.flutter * Math.sin(idx * 2.3) + a.gust * 0.07
    for (let b = 0; b < 4; b++) {
      const a = (b / 4) * Math.PI * 2 + idx * 0.7
      renderer.add(
        'leafBlade',
        localTRS(root, gx, 0.17, gz, a, 0.18, 0.42, 0.42, -0.88 + breeze, 0),
        b % 2 === 0 ? PAL.leafGrass : PAL.leafGrassTip,
        MAT.LEAF_RICH,
        [0, 0, 0],
        1,
        idx + b * 0.3,
        false,
      )
    }
  })
  renderer.add(
    'sphere',
    localTRS(root, 0.14, 0.19, 0.24, 0.4, 0.26, 0.12, 0.2),
    [0.64, 0.62, 0.59],
    MAT.TRAVERTINE,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sphere',
    localTRS(root, -0.78, 0.185, 0.26, -0.3, 0.2, 0.1, 0.16),
    [0.74, 0.72, 0.68],
    MAT.TRAVERTINE,
    [0, 0, 0],
    1,
    0,
    false,
  )

  // Integrated Warm Slatted-Oak Courtyard Bench along South-East edge of plinth
  const bRoot = mat4Mul(root, mat4Translate(0.28, 0.15, 0.76))
  renderer.add('bevelBox', localTRS(bRoot, -0.58, 0.1, 0, 0, 0.05, 0.2, 0.38), PAL.titaniumDark, MAT.TITANIUM)
  renderer.add('bevelBox', localTRS(bRoot, 0.58, 0.1, 0, 0, 0.05, 0.2, 0.38), PAL.titaniumDark, MAT.TITANIUM)
  renderer.add('bevelBox', localTRS(bRoot, 0, 0.21, 0, 0, 1.56, 0.065, 0.46), oakCol, MAT.WOOD_SLAT)

  // Soft recessed warm 2700K step-light glow around plinth (linked to lampOn)
  const on = nightBlend
  if (on >= 0.05) {
    const stepEm = [1.85 * on, 1.18 * on, 0.42 * on]
    const poolEm = [1.25 * on, 0.78 * on, 0.29 * on]
    renderer.add(
      'sharpBox',
      localTRS(root, 0, 0.048, 1.11, 0, 2.38, 0.018, 0.018),
      [1, 0.92, 0.72],
      MAT.EMISSIVE,
      stepEm,
      0.96,
      0,
      false,
    )
    renderer.add(
      'plane',
      localTRS(root, 0, 0.014, 1.32, 0, 2.85, 1, 0.96),
      [1, 1, 1],
      MAT.GLOW_POOL,
      poolEm,
      0.34 * on,
      0,
      false,
    )
  }
}
