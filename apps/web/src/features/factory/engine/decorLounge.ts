import {
  airAt,
  drawDeskPlant,
  drawFicusTree,
  drawMonsteraPlanter,
  drawOliveTree,
  drawPlanterTrough,
  localTRS,
  PAL,
} from './decorPlants'
import { mat4Mul, mat4RotateY, mat4Translate, mix3, TRS } from './math'
import { prop } from './props'
import { type DrawSink, MAT } from './renderer'

const COFFEE_H = 0.34

/** Lounge furniture: rug, sofas, coffee table, espresso bar, credenza, lamp and prints. */

export interface LoungeOpts {
  activeSteam?: boolean
}

/**
 * Draws a low warm-oak architectural studio credenza / bookshelf stocked with
 * vertical hardcover books, matte ceramic vase w/ foliage sprig, and a brushed-aluminum studio speaker.
 */
function drawLoungeCredenza(
  renderer: DrawSink,
  x: number,
  z: number,
  rotY: number,
  nightBlend: number,
  time: number,
) {
  const root = mat4Mul(mat4Translate(x, 0.044, z), mat4RotateY(rotY))
  const oakCol = mix3(PAL.oakWarm, [0.54, 0.4, 0.27], nightBlend * 0.42)
  const aluCol = mix3(PAL.aluBright, [0.42, 0.45, 0.52], nightBlend)

  renderer.add(
    'plane',
    localTRS(root, 0, 0.008, 0, 0, 1.78, 1, 0.68),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.32,
    0,
    false,
  )
  for (const lx of [-0.66, 0.66]) {
    for (const lz of [-0.14, 0.14]) {
      renderer.add(
        'cyl',
        localTRS(root, lx, 0.06, lz, 0, 0.035, 0.12, 0.035),
        PAL.titaniumDark,
        MAT.TITANIUM,
        [0, 0, 0],
        1,
        0,
        false,
      )
    }
  }
  renderer.add('bevelBox', localTRS(root, 0, 0.13, 0, 0, 1.52, 0.04, 0.4), oakCol, MAT.OAK_WOOD)
  renderer.add('bevelBox', localTRS(root, 0, 0.54, 0, 0, 1.54, 0.042, 0.42), oakCol, MAT.OAK_WOOD)
  renderer.add('bevelBox', localTRS(root, -0.74, 0.335, 0, 0, 0.04, 0.38, 0.4), oakCol, MAT.OAK_WOOD)
  renderer.add('bevelBox', localTRS(root, 0.74, 0.335, 0, 0, 0.04, 0.38, 0.4), oakCol, MAT.OAK_WOOD)
  renderer.add('bevelBox', localTRS(root, 0.02, 0.335, 0, 0, 0.035, 0.38, 0.38), oakCol, MAT.OAK_WOOD)
  renderer.add(
    'sharpBox',
    localTRS(root, 0, 0.335, -0.185, 0, 1.44, 0.38, 0.02),
    oakCol,
    MAT.WOOD_SLAT,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add('bevelBox', localTRS(root, -0.36, 0.335, 0.18, 0, 0.68, 0.34, 0.022), oakCol, MAT.WOOD_SLAT)

  const bookCols = [
    [0.78, 0.36, 0.28],
    [0.24, 0.42, 0.58],
    [0.86, 0.72, 0.34],
    [0.26, 0.5, 0.38],
    [0.9, 0.88, 0.83],
    [0.45, 0.36, 0.62],
  ]
  bookCols.forEach((col, i) => {
    const bx = 0.15 + i * 0.088
    const bh = 0.22 + (i % 3) * 0.035
    const tilt = i === bookCols.length - 1 ? -0.16 : 0
    renderer.add(
      'bevelBox',
      localTRS(root, bx, 0.15 + bh * 0.5, 0.02, 0, 0.055, bh, 0.22, 0, tilt),
      col,
      MAT.CERAMIC,
      [0, 0, 0],
      1,
      0,
      false,
    )
  })

  // Studio speaker + sage ceramic vase w/ foliage + warm sculptural lamp
  renderer.add('bevelBox', localTRS(root, -0.48, 0.68, 0.0, 0.12, 0.28, 0.24, 0.16), aluCol, MAT.ALUMINUM)
  renderer.add(
    'cyl',
    localTRS(root, -0.48, 0.67, 0.082, 0.12, 0.13, 0.012, 0.13, Math.PI * 0.5, 0),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(root, -0.38, 0.74, 0.082, 0.12, 0.045, 0.014, 0.045, Math.PI * 0.5, 0),
    PAL.pillowTerra,
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )

  renderer.add(
    'ribbedPot',
    localTRS(root, 0.34, 0.66, -0.02, 0.3, 0.14, 0.21, 0.14),
    PAL.ceramicSage,
    MAT.CERAMIC,
  )
  const vAir = airAt(x, z, time)
  for (let i = 0; i < 3; i++) {
    const a = i * 2.1 + 0.5
    const sway =
      vAir.z * 1.65 * Math.cos(a + rotY) + vAir.flutter * 0.85 * Math.sin(i * 1.9 + 0.7) + vAir.gust * 0.04
    renderer.add(
      'leafBlade',
      localTRS(root, 0.34 + vAir.x * 0.35, 0.76, -0.02 + vAir.z * 0.25, a, 0.24, 0.26, 0.24, -0.65 + sway, 0),
      i === 0 ? PAL.leafShoot : PAL.leafOlive,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      i * 0.6,
      false,
    )
  }

  const on = nightBlend
  const lampEm = on >= 0.05 ? [1.8 * on, 1.15 * on, 0.42 * on] : [0.14, 0.11, 0.06]
  renderer.add(
    'cyl',
    localTRS(root, 0.58, 0.59, 0.02, 0, 0.09, 0.06, 0.09),
    PAL.brassWarm,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sphere',
    localTRS(root, 0.58, 0.68, 0.02, 0, 0.15, 0.14, 0.15),
    on >= 0.05 ? [1.0, 0.94, 0.8] : [0.95, 0.93, 0.89],
    MAT.EMISSIVE,
    lampEm,
    0.95,
    0,
    false,
  )
  if (on >= 0.05) {
    const poolEm = [1.2 * on, 0.75 * on, 0.28 * on]
    renderer.add(
      'plane',
      localTRS(root, 0.52, 0.564, 0.02, 0, 0.64, 1, 0.42),
      [1, 1, 1],
      MAT.GLOW_POOL,
      poolEm,
      0.3 * on,
      0,
      false,
    )
  }
}

/**
 * Draws a sculptural brushed-brass Arc Floor Lamp beside the left Lounge sofa
 * casting a soft warm 3000K light pool when indoor lamps are active (dusk/night).
 */
function drawLoungeArcLamp(renderer: DrawSink, x: number, z: number, nightBlend: number) {
  const root = mat4Translate(x, 0.044, z)
  const on = nightBlend
  const warmEm = on >= 0.05 ? [2.05 * on, 1.32 * on, 0.48 * on] : [0.16, 0.12, 0.06]

  renderer.add(
    'plane',
    localTRS(root, 0, 0.008, 0, 0, 0.62, 1, 0.62),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.3,
    0,
    false,
  )
  // Heavy travertine cylinder base
  renderer.add('cyl', localTRS(root, 0, 0.16, 0, 0, 0.28, 0.32, 0.28), PAL.travertine, MAT.TRAVERTINE)
  // Slender brushed-brass vertical pole + 2-segment graceful cantilever arc toward +X/+Z
  renderer.add('cyl', localTRS(root, 0, 0.82, 0, 0, 0.028, 1.05, 0.028), PAL.brassWarm, MAT.ALUMINUM)
  renderer.add(
    'cyl',
    localTRS(root, 0.16, 1.46, 0.06, -0.35, 0.024, 0.46, 0.024, 0, -0.68),
    PAL.brassWarm,
    MAT.ALUMINUM,
  )
  renderer.add(
    'cyl',
    localTRS(root, 0.44, 1.56, 0.16, -0.35, 0.022, 0.34, 0.022, 0, -1.28),
    PAL.brassWarm,
    MAT.ALUMINUM,
  )
  // Warm brushed-brass dome shade + 3000K Edison bulb + soft floor spill pool (no opaque glass cone!)
  const sx = 0.62,
    sy = 1.48,
    sz = 0.22
  renderer.add('cone', localTRS(root, sx, sy, sz, 0, 0.32, 0.15, 0.32), PAL.brassWarm, MAT.ALUMINUM)
  renderer.add(
    'sphere',
    localTRS(root, sx, sy - 0.06, sz, 0, 0.11, 0.09, 0.11),
    on >= 0.05 ? [1.0, 0.93, 0.76] : [0.9, 0.88, 0.84],
    MAT.EMISSIVE,
    warmEm,
    0.98,
    0,
    false,
  )
  if (on >= 0.05) {
    const poolEm = [1.3 * on, 0.8 * on, 0.29 * on]
    renderer.add(
      'plane',
      localTRS(root, sx, 0.016, sz, 0, 1.32, 1, 1.32),
      [1, 1, 1],
      MAT.GLOW_POOL,
      poolEm,
      0.36 * on,
      0,
      false,
    )
  }
}

/**
 * Draws a minimalist framed Bauhaus / Foster+Partners architectural art print on an easel panel near the sliding door.
 */
function drawLoungeFramedPrint(renderer: DrawSink, x: number, z: number, rotY: number, nightBlend: number) {
  const root = mat4Mul(mat4Translate(x, 0.044, z), mat4RotateY(rotY))
  const oakCol = mix3(PAL.oakWarm, [0.54, 0.4, 0.27], nightBlend * 0.4)

  renderer.add(
    'plane',
    localTRS(root, 0, 0.008, 0, 0, 0.92, 1, 0.44),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.24,
    0,
    false,
  )
  // Slim matte-black studio easel stand
  renderer.add(
    'bevelBox',
    localTRS(root, -0.34, 0.56, 0, 0, 0.032, 1.12, 0.032, -0.06, 0),
    PAL.titaniumDark,
    MAT.TITANIUM,
  )
  renderer.add(
    'bevelBox',
    localTRS(root, 0.34, 0.56, 0, 0, 0.032, 1.12, 0.032, -0.06, 0),
    PAL.titaniumDark,
    MAT.TITANIUM,
  )
  renderer.add(
    'bevelBox',
    localTRS(root, 0, 0.32, 0.02, 0, 0.78, 0.032, 0.05),
    PAL.titaniumDark,
    MAT.TITANIUM,
  )
  // Warm oak gallery frame + crisp ivory mat board
  renderer.add('bevelBox', localTRS(root, 0, 0.78, 0.01, 0, 0.8, 0.88, 0.035, -0.06, 0), oakCol, MAT.OAK_WOOD)
  renderer.add(
    'sharpBox',
    localTRS(root, 0, 0.78, 0.03, 0, 0.72, 0.8, 0.008, -0.06, 0),
    [0.95, 0.94, 0.9],
    MAT.CERAMIC,
    [0.04, 0.04, 0.04],
    1,
    0,
    false,
  )
  // Minimalist geometric architectural composition (terracotta arch, slate circle, sage block)
  renderer.add(
    'bevelBox',
    localTRS(root, -0.1, 0.72, 0.036, 0, 0.26, 0.42, 0.006, -0.06, 0),
    PAL.pillowTerra,
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(root, 0.14, 0.9, 0.036, 0, 0.22, 0.008, 0.22, Math.PI * 0.5 - 0.06, 0),
    [0.22, 0.28, 0.36],
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    localTRS(root, 0.12, 0.58, 0.036, 0, 0.26, 0.14, 0.006, -0.06, 0),
    PAL.pillowSage,
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
}

/**
 * Draws the upgraded photorealistic Living Lounge furniture & botanicals (Env R3 upgrade):
 * - Woven wool rug, 2 bouclé sofas, oak coffee table, oak credenza
 * - Sculptural brushed-brass Arc Floor Lamp + Framed Architectural Print
 * - Upgraded travertine/oak-slat espresso bar w/ overhead pendant gantry & warm Edison cones
 * - Multi-species botanical showcase: Ficus (NW), Olive Tree (NE), Monstera (SE) + Snake-Plant/ivy troughs
 */
export function drawLoungeFurniture(
  renderer: DrawSink,
  origin: [number, number],
  time = 0,
  nightBlend = 0,
  opts: LoungeOpts = {},
) {
  const [cx, cz] = origin
  const activeSteam = opts.activeSteam !== false
  const on = nightBlend
  const aluCol = mix3(PAL.aluBright, [0.42, 0.45, 0.52], nightBlend)
  const oakCol = mix3(PAL.oakWarm, [0.54, 0.4, 0.27], nightBlend * 0.4)
  const rugCol = mix3(PAL.rugOat, [0.34, 0.33, 0.31], nightBlend * 0.7)
  const sofaCol = mix3(PAL.sofaBoucle, [0.38, 0.38, 0.41], nightBlend * 0.65)
  const travCol = mix3(PAL.travertine, [0.46, 0.44, 0.41], nightBlend * 0.6)

  // 1. Woven Wool Area Rug + Warm Dusk/Night Pavilion Ambient Floor Pool
  renderer.add(
    'slab',
    TRS(cx - 0.15, 0.05, cz + 0.18, 0, 5.55, 0.014, 3.35),
    rugCol,
    MAT.FABRIC_RUG,
    [0, 0, 0],
    1,
    0,
    false,
  )
  if (on >= 0.05) {
    renderer.add(
      'plane',
      TRS(cx - 0.15, 0.06, cz - 0.15, 0, 6.0, 1, 4.2),
      [1, 1, 1],
      MAT.GLOW_POOL,
      [1.18 * on, 0.74 * on, 0.28 * on],
      0.22 * on,
      0,
      false,
    )
  }

  // 2. Two Modular Cushioned Bouclé Sofas
  const sofas = [
    { x: cx - 1.6, z: cz - 0.94, p1: PAL.pillowTerra, p2: PAL.pillowSage },
    { x: cx + 1.4, z: cz - 0.94, p1: PAL.pillowOchre, p2: PAL.pillowSage },
  ]
  for (const s of sofas) {
    const sRoot = mat4Translate(s.x, 0.044, s.z)
    renderer.add(
      'plane',
      localTRS(sRoot, 0, 0.008, 0.05, 0, 2.55, 1, 1.24),
      [0, 0, 0],
      MAT.SHADOW_BLOB,
      [0, 0, 0],
      0.34,
      0,
      false,
    )
    for (const lx of [-0.9, 0.9]) {
      for (const lz of [-0.26, 0.24]) {
        renderer.add(
          'cyl',
          localTRS(sRoot, lx, 0.05, lz, 0, 0.04, 0.1, 0.04),
          PAL.titaniumDark,
          MAT.TITANIUM,
          [0, 0, 0],
          1,
          0,
          false,
        )
      }
    }
    renderer.add('bevelBox', localTRS(sRoot, 0, 0.11, -0.02, 0, 2.04, 0.06, 0.66), oakCol, MAT.OAK_WOOD)
    renderer.add('pillBox', localTRS(sRoot, -0.47, 0.19, 0.04, 0, 0.92, 0.13, 0.54), sofaCol, MAT.FABRIC_RUG)
    renderer.add('pillBox', localTRS(sRoot, 0.47, 0.19, 0.04, 0, 0.92, 0.13, 0.54), sofaCol, MAT.FABRIC_RUG)
    renderer.add(
      'pillBox',
      localTRS(sRoot, 0, 0.38, -0.27, 0, 1.98, 0.34, 0.16, -0.1, 0),
      sofaCol,
      MAT.FABRIC_RUG,
    )
    renderer.add('pillBox', localTRS(sRoot, -0.99, 0.28, -0.02, 0, 0.14, 0.24, 0.64), sofaCol, MAT.FABRIC_RUG)
    renderer.add('pillBox', localTRS(sRoot, 0.99, 0.28, -0.02, 0, 0.14, 0.24, 0.64), sofaCol, MAT.FABRIC_RUG)
    renderer.add(
      'pillBox',
      localTRS(sRoot, -0.82, 0.34, -0.15, 0.35, 0.22, 0.22, 0.1, -0.18, 0.14),
      s.p1,
      MAT.FABRIC_RUG,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'pillBox',
      localTRS(sRoot, 0.82, 0.34, -0.15, -0.32, 0.22, 0.22, 0.1, -0.16, -0.12),
      s.p2,
      MAT.FABRIC_RUG,
      [0, 0, 0],
      1,
      0,
      false,
    )
  }

  // 3. Sculptural Brushed-Brass Arc Floor Lamp beside left sofa + Framed Architectural Print near sliding door
  drawLoungeArcLamp(renderer, cx - 2.86, cz - 1.15, nightBlend)
  drawLoungeFramedPrint(renderer, cx - 3.84, cz - 1.72, Math.PI * 0.5, nightBlend)

  // 4. Low Warm-Oak Coffee Table with Stacked Design Magazines, Ceramic Tray, 2 Demitasse Cups & Tiny Succulent
  const ctRoot = mat4Translate(cx - 1.55, 0.044, cz + 0.24)
  renderer.add(
    'plane',
    localTRS(ctRoot, 0, 0.01, 0, 0, 1.58, 1, 0.98),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.3,
    0,
    false,
  )
  // Poly Haven modern_coffee_table_01 (CC0): oak frame, concrete top, 0.34 m tall with its long side along x.
  renderer.add(
    prop('coffeeTable'),
    localTRS(ctRoot, 0, 0, 0, Math.PI / 2, COFFEE_H, COFFEE_H, COFFEE_H),
    [1, 1, 1],
    MAT.PROP,
    [0, 0, 0],
    1,
    0.55,
  )
  // The tabletop things stand on its top, 0.075 m above where the old oak slab was.
  const topRoot = mat4Mul(ctRoot, mat4Translate(0, COFFEE_H - 0.265, 0))
  // Stacked architectural design magazines with crisp colored covers
  renderer.add(
    'bevelBox',
    localTRS(topRoot, -0.32, 0.274, 0.05, 0.12, 0.3, 0.022, 0.23),
    [0.22, 0.34, 0.48],
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'bevelBox',
    localTRS(topRoot, -0.3, 0.296, 0.03, -0.08, 0.26, 0.02, 0.2),
    PAL.ceramicIvory,
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'bevelBox',
    localTRS(topRoot, -0.31, 0.315, 0.04, 0.04, 0.22, 0.016, 0.17),
    PAL.pillowTerra,
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
  // Matte ivory ceramic serving tray with 2 demitasse espresso cups
  renderer.add(
    'bevelBox',
    localTRS(topRoot, 0.26, 0.272, 0.02, -0.05, 0.38, 0.016, 0.28),
    PAL.ceramicIvory,
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(topRoot, 0.18, 0.312, 0.05, 0, 0.068, 0.062, 0.068),
    PAL.ceramicTerra,
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(topRoot, 0.18, 0.34, 0.05, 0, 0.052, 0.01, 0.052),
    [0.18, 0.09, 0.04],
    MAT.OBSIDIAN,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(topRoot, 0.34, 0.312, -0.03, 0, 0.068, 0.062, 0.068),
    PAL.ceramicSage,
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(topRoot, 0.34, 0.34, -0.03, 0, 0.052, 0.01, 0.052),
    [0.18, 0.09, 0.04],
    MAT.OBSIDIAN,
    [0, 0, 0],
    1,
    0,
    false,
  )
  // Tiny tabletop ceramic succulent beside tray
  drawDeskPlant(renderer, cx - 1.55 - 0.02, 0.306, cz + 0.24 - 0.14, 0.62, time)

  // 5. Low Oak Media Credenza / Bookshelf along South-West Wall
  drawLoungeCredenza(renderer, cx - 3.68, cz + 2.25, Math.PI * 0.5, nightBlend, time)

  // 6. Upgraded Artisan Espresso Bar + Overhead Pendant Gantry & Warm Edison Cones
  const barX = cx - 0.55
  const barZ = cz - 2.85
  renderer.add(
    'plane',
    TRS(barX, 0.048, barZ, 0, 4.75, 1, 1.48),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.36,
    0,
    false,
  )
  renderer.add('bevelBox', TRS(barX, 0.38, barZ, 0, 3.85, 0.68, 0.64), travCol, MAT.TRAVERTINE)
  renderer.add(
    'sharpBox',
    TRS(barX, 0.38, barZ + 0.326, 0, 3.56, 0.56, 0.018),
    oakCol,
    MAT.WOOD_SLAT,
    [0, 0, 0],
    1,
    0,
    false,
  )

  const barLed = on >= 0.05 ? [1.75 * on, 1.12 * on, 0.4 * on] : [0.14, 0.1, 0.05]
  renderer.add(
    'sharpBox',
    TRS(barX, 0.69, barZ + 0.338, 0, 3.52, 0.024, 0.02),
    on >= 0.05 ? [1, 0.9, 0.68] : [0.76, 0.74, 0.7],
    MAT.EMISSIVE,
    barLed,
    1,
    0,
    false,
  )
  if (on >= 0.05) {
    const barPoolEm = [1.2 * on, 0.75 * on, 0.28 * on]
    renderer.add(
      'plane',
      TRS(barX, 0.052, barZ + 0.68, 0, 3.9, 1, 1.05),
      [1, 1, 1],
      MAT.GLOW_POOL,
      barPoolEm,
      0.3 * on,
      0,
      false,
    )
  }
  renderer.add('bevelBox', TRS(barX, 0.75, barZ, 0, 3.96, 0.065, 0.74), oakCol, MAT.OAK_WOOD)

  const espX = barX - 0.95
  renderer.add('bevelBox', TRS(espX, 0.97, barZ - 0.04, 0, 0.72, 0.38, 0.42), PAL.titaniumDark, MAT.TITANIUM)
  renderer.add('bevelBox', TRS(espX, 1.06, barZ + 0.14, 0, 0.58, 0.13, 0.14), aluCol, MAT.ALUMINUM)
  renderer.add(
    'sharpBox',
    TRS(espX - 0.21, 1.11, barZ + 0.215, 0, 0.1, 0.024, 0.018),
    [1, 0.8, 0.3],
    MAT.EMISSIVE,
    [2.6, 1.35, 0.2],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    TRS(espX - 0.56, 0.92, barZ - 0.04, 0, 0.16, 0.28, 0.16),
    PAL.titaniumDark,
    MAT.TITANIUM,
  )
  renderer.add(
    'cone',
    TRS(espX - 0.56, 1.13, barZ - 0.04, 0, 0.18, 0.16, 0.18),
    [0.22, 0.16, 0.12],
    MAT.GLASS,
    [0, 0, 0],
    0.45,
    0,
    false,
  )

  renderer.add(
    'cyl',
    TRS(barX + 0.15, 0.845, barZ + 0.06, 0, 0.12, 0.12, 0.12),
    PAL.ceramicIvory,
    MAT.CERAMIC,
  )
  renderer.add(
    'cyl',
    TRS(barX + 0.31, 0.845, barZ - 0.02, 0, 0.12, 0.12, 0.12),
    PAL.ceramicIvory,
    MAT.CERAMIC,
  )
  renderer.add('cyl', TRS(barX + 0.23, 0.96, barZ + 0.02, 0, 0.11, 0.11, 0.11), PAL.ceramicTerra, MAT.CERAMIC)

  // Glass pour-over coffee carafe + wooden collar on espresso bar counter
  const carX = barX + 0.58
  renderer.add(
    'cyl',
    TRS(carX, 0.865, barZ + 0.04, 0, 0.145, 0.16, 0.145),
    [0.88, 0.94, 0.98],
    MAT.GLASS,
    [0.02, 0.03, 0.04],
    0.38,
    0,
    false,
  )
  renderer.add(
    'cyl',
    TRS(carX, 0.822, barZ + 0.04, 0, 0.115, 0.065, 0.115),
    [0.18, 0.09, 0.04],
    MAT.OBSIDIAN,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    TRS(carX, 0.905, barZ + 0.04, 0, 0.092, 0.038, 0.092),
    oakCol,
    MAT.OAK_WOOD,
    [0, 0, 0],
    1,
    0,
    false,
  )

  const domeX = barX + 1.1
  renderer.add(
    'cyl',
    TRS(domeX, 0.8, barZ + 0.02, 0, 0.46, 0.032, 0.46),
    oakCol,
    MAT.OAK_WOOD,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'pillBox',
    TRS(domeX - 0.07, 0.85, barZ + 0.04, 0.4, 0.14, 0.065, 0.09),
    [0.8, 0.54, 0.24],
    MAT.OAK_WOOD,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'pillBox',
    TRS(domeX + 0.08, 0.85, barZ - 0.02, -0.3, 0.13, 0.06, 0.09),
    [0.76, 0.48, 0.22],
    MAT.OAK_WOOD,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sphere',
    TRS(domeX, 0.89, barZ + 0.02, 0, 0.42, 0.34, 0.42),
    [0.92, 0.96, 0.99],
    MAT.GLASS,
    [0.06, 0.06, 0.06],
    0.32,
    0,
    false,
  )
  renderer.add(
    'sphere',
    TRS(domeX, 1.07, barZ + 0.02, 0, 0.055, 0.055, 0.055),
    [0.92, 0.96, 0.99],
    MAT.GLASS,
    [0.06, 0.06, 0.06],
    0.5,
    0,
    false,
  )

  // Overhead Pendant Gantry + 3 Visibly Suspended Brass Pendants
  const gantryY = 2.02
  renderer.add(
    'cyl',
    TRS(barX - 1.82, gantryY * 0.5 + 0.38, barZ - 0.26, 0, 0.042, gantryY - 0.72, 0.042),
    PAL.titaniumDark,
    MAT.TITANIUM,
  )
  renderer.add(
    'cyl',
    TRS(barX + 1.82, gantryY * 0.5 + 0.38, barZ - 0.26, 0, 0.042, gantryY - 0.72, 0.042),
    PAL.titaniumDark,
    MAT.TITANIUM,
  )
  renderer.add(
    'bevelBox',
    TRS(barX, gantryY, barZ - 0.26, 0, 3.72, 0.045, 0.045),
    PAL.titaniumDark,
    MAT.TITANIUM,
  )
  renderer.add(
    'bevelBox',
    TRS(barX, gantryY, barZ + 0.04, 0, 3.68, 0.032, 0.032),
    PAL.titaniumDark,
    MAT.TITANIUM,
  )
  renderer.add(
    'bevelBox',
    TRS(barX - 1.82, gantryY, barZ - 0.11, 0, 0.036, 0.036, 0.34),
    PAL.titaniumDark,
    MAT.TITANIUM,
  )
  renderer.add(
    'bevelBox',
    TRS(barX + 1.82, gantryY, barZ - 0.11, 0, 0.036, 0.036, 0.34),
    PAL.titaniumDark,
    MAT.TITANIUM,
  )

  const pendEm = on >= 0.05 ? [2.0 * on, 1.28 * on, 0.46 * on] : [0.16, 0.12, 0.06]
  const pendPoolEm = [1.28 * on, 0.79 * on, 0.29 * on]
  for (const px of [barX - 1.05, barX + 0.05, barX + 1.1]) {
    renderer.add(
      'cyl',
      TRS(px, 1.84, barZ + 0.04, 0, 0.014, 0.34, 0.014),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add('cone', TRS(px, 1.62, barZ + 0.04, 0, 0.32, 0.15, 0.32), PAL.brassWarm, MAT.ALUMINUM)
    renderer.add(
      'sphere',
      TRS(px, 1.54, barZ + 0.04, 0, 0.1, 0.09, 0.1),
      on >= 0.05 ? [1.0, 0.93, 0.76] : [0.9, 0.88, 0.84],
      MAT.EMISSIVE,
      pendEm,
      0.98,
      0,
      false,
    )
    if (on >= 0.05) {
      renderer.add(
        'plane',
        TRS(px, 0.788, barZ + 0.04, 0, 1.12, 1, 0.68),
        [1, 1, 1],
        MAT.GLOW_POOL,
        pendPoolEm,
        0.36 * on,
        0,
        false,
      )
    }
  }

  // Two sleek oak-and-titanium bar stools
  for (const sx of [barX - 0.12, barX + 1.48]) {
    const sz = barZ + 0.7
    renderer.add(
      'plane',
      TRS(sx, 0.048, sz, 0, 0.48, 1, 0.48),
      [0, 0, 0],
      MAT.SHADOW_BLOB,
      [0, 0, 0],
      0.24,
      0,
      false,
    )
    renderer.add(
      'cyl',
      TRS(sx, 0.06, sz, 0, 0.28, 0.02, 0.28),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'cyl',
      TRS(sx, 0.25, sz, 0, 0.04, 0.36, 0.04),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add('cyl', TRS(sx, 0.44, sz, 0, 0.32, 0.055, 0.32), oakCol, MAT.OAK_WOOD)
  }

  if (activeSteam) {
    const steamCol = mix3([0.62, 0.59, 0.56], [0.92, 0.9, 0.88], nightBlend)
    const steamEm = mix3([0.04, 0.04, 0.03], [0.36, 0.32, 0.28], nightBlend)
    const sAir = airAt(espX, barZ, time)
    for (let s = 0; s < 6; s++) {
      const life = (time * 0.48 + s * (1 / 6)) % 1.0
      const sy = 1.24 + life * 0.86
      const driftZ = life * life * (0.12 + sAir.z * 11.5)
      const driftX = life * sAir.x * 10.0
      const sx = espX + 0.06 + driftX + Math.sin(time * 2.0 + s * 1.4) * (0.04 + life * 0.11)
      const sz = barZ + 0.08 + driftZ + Math.cos(time * 1.6 + s * 1.1) * 0.04
      const sc = 0.12 + life * 0.19
      const fade = Math.sin(life * Math.PI) * (0.52 * (1 - nightBlend) + 0.46 * nightBlend)
      renderer.add(
        'sphere',
        TRS(sx, sy, sz, 0, sc, sc * 0.78, sc),
        steamCol,
        MAT.GLASS,
        steamEm,
        fade,
        0,
        false,
      )
    }
  }

  // 7. Multi-Species Botanical Showcase: Ficus (NW), Mediterranean Olive Tree (NE), Tropical Monstera (SE)!
  drawFicusTree(renderer, cx - 3.45, cz - 2.85, 1.08, time, 1.1, 0.044, nightBlend)
  drawOliveTree(renderer, cx + 3.35, cz - 2.75, 1.04, time, 2.7, 0.044, nightBlend)
  drawMonsteraPlanter(renderer, cx + 3.35, cz + 2.75, 1.12, time, 4.3, 0.044, nightBlend)

  drawPlanterTrough(renderer, cx + 3.82, cz + 0.15, 2.3, Math.PI * 0.5, time, 0.044)
  drawPlanterTrough(renderer, cx - 1.95, cz + 3.28, 2.5, 0, time, 0.044)
}
