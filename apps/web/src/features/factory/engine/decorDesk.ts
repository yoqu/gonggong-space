import { drawDeskPlant, localTRS, PAL, seededNoise } from './decorPlants'
import { mat4Mul, mat4RotateY, mat4Translate, mix3, type Vec3 } from './math'
import { type DrawSink, MAT } from './renderer'

export interface DeskOpts {
  statusColor?: Vec3
  ctxPercent?: number
  time?: number
  nightBlend?: number
  liftY?: number
  roundTable?: boolean
  seed?: number
}

/**
 * Draws an upgraded ergonomic studio workstation desk (Env R3 upgrade):
 * - Warm oak desktop + brushed aluminum frame + 3-drawer rolling pedestal
 * - Ultrawide live `MAT.CODE_SCREEN` monitor + articulated matte-aluminum/brass task lamp w/ 3000K warm pool
 * - Seeded desk micro-life: either sculpted studio headphones OR angled portrait secondary code monitor!
 * - Ergonomic task chair at `chairZ = 0.84` (zero bot clipping)
 */
export function drawErgonomicDesk(renderer: DrawSink, x: number, z: number, rotY = 0, opts: DeskOpts = {}) {
  const {
    statusColor = [0.14, 1.22, 2.25],
    ctxPercent = 25,
    time = 0,
    nightBlend = 0,
    liftY = 0,
    roundTable = false,
    seed = 0,
  } = opts

  const root = mat4Mul(mat4Translate(x, liftY, z), mat4RotateY(rotY))
  const on = nightBlend
  const aluCol = mix3(PAL.aluBright, [0.36, 0.38, 0.44], nightBlend)
  const legCol = mix3(PAL.aluMid, [0.26, 0.28, 0.34], nightBlend)
  const oakCol = mix3(PAL.oakLight, [0.54, 0.41, 0.28], nightBlend * 0.42)

  if (roundTable) {
    renderer.add(
      'plane',
      localTRS(root, 0, 0.044, 0, 0, 1.72, 1, 1.72),
      [0, 0, 0],
      MAT.SHADOW_BLOB,
      [0, 0, 0],
      0.34,
      0,
      false,
    )
    renderer.add(
      'cyl',
      localTRS(root, 0, 0.07, 0, 0, 0.62, 0.035, 0.62),
      legCol,
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add('cyl', localTRS(root, 0, 0.25, 0, 0, 0.14, 0.4, 0.14), PAL.titaniumDark, MAT.TITANIUM)
    renderer.add('cyl', localTRS(root, 0, 0.46, 0, 0, 1.22, 0.052, 1.22), oakCol, MAT.OAK_WOOD)
    renderer.add(
      'cyl',
      localTRS(root, 0, 0.488, 0, 0, 0.44, 0.016, 0.44),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'cyl',
      localTRS(root, 0, 0.498, 0, 0, 0.36, 0.012, 0.36),
      [1, 1, 1],
      MAT.EMISSIVE,
      statusColor,
      0.95,
      0,
      false,
    )
    renderer.add(
      'plane',
      localTRS(root, 0, 0.49, 0, 0, 0.88, 1, 0.88),
      [1, 1, 1],
      MAT.GLOW_POOL,
      statusColor,
      0.22 + on * 0.14,
      0,
      false,
    )
    renderer.add(
      'cyl',
      localTRS(root, -0.34, 0.525, 0.24, 0, 0.075, 0.08, 0.075),
      PAL.ceramicIvory,
      MAT.CERAMIC,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'cyl',
      localTRS(root, 0.36, 0.525, -0.22, 0, 0.075, 0.08, 0.075),
      PAL.ceramicIvory,
      MAT.CERAMIC,
      [0, 0, 0],
      1,
      0,
      false,
    )
    drawDeskPlant(
      renderer,
      x + Math.cos(rotY) * 0.02,
      liftY + 0.486,
      z - Math.sin(rotY) * 0.02 - 0.38,
      0.82,
      time,
    )
    return
  }

  // Widened grounded contact shadow under desk, pedestal & chair (`chairZ = 0.98`)
  const chairZ = 0.98
  renderer.add(
    'plane',
    localTRS(root, 0, 0.044, 0.04, 0, 1.78, 1, 1.15),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.34,
    0,
    false,
  )
  renderer.add(
    'plane',
    localTRS(root, 0, 0.044, chairZ - 0.02, 0, 0.82, 1, 0.82),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.26,
    0,
    false,
  )

  // Warm oak beveled desktop + brushed aluminum T-legs + crossbar
  renderer.add('bevelBox', localTRS(root, 0, 0.46, 0, 0, 1.24, 0.048, 0.62), oakCol, MAT.OAK_WOOD)
  for (const sx of [-0.52, 0.52]) {
    renderer.add('bevelBox', localTRS(root, sx, 0.24, -0.02, 0, 0.055, 0.43, 0.055), legCol, MAT.ALUMINUM)
    renderer.add(
      'bevelBox',
      localTRS(root, sx, 0.055, 0.0, 0, 0.06, 0.032, 0.5),
      legCol,
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
  }
  renderer.add(
    'sharpBox',
    localTRS(root, 0, 0.38, -0.18, 0, 1.02, 0.055, 0.04),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )

  // Matte Under-Desk Rolling 3-Drawer File Pedestal
  const pedCol = mix3([0.3, 0.32, 0.36], [0.18, 0.2, 0.24], nightBlend)
  renderer.add('bevelBox', localTRS(root, 0.33, 0.23, -0.03, 0, 0.28, 0.34, 0.4), pedCol, MAT.TITANIUM)
  for (const dy of [0.14, 0.235, 0.33]) {
    renderer.add(
      'sharpBox',
      localTRS(root, 0.33, dy, 0.174, 0, 0.12, 0.014, 0.012),
      aluCol,
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
  }

  // Dark wool desk mat + mechanical keyboard + wireless mouse
  renderer.add(
    'slab',
    localTRS(root, -0.05, 0.486, 0.08, 0, 0.68, 0.008, 0.28),
    [0.2, 0.22, 0.25],
    MAT.FABRIC_RUG,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'bevelBox',
    localTRS(root, -0.11, 0.498, 0.09, 0, 0.38, 0.018, 0.135),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    localTRS(root, -0.11, 0.509, 0.09, 0, 0.35, 0.008, 0.105),
    [0.82, 0.84, 0.87],
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'pillBox',
    localTRS(root, 0.18, 0.5, 0.1, -0.08, 0.065, 0.024, 0.105),
    aluCol,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )

  // Slim ultrawide aluminum-backed Studio Display + live scrolling MAT.CODE_SCREEN
  renderer.add(
    'bevelBox',
    localTRS(root, -0.04, 0.492, -0.19, 0, 0.22, 0.016, 0.14),
    aluCol,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'bevelBox',
    localTRS(root, -0.04, 0.57, -0.2, 0, 0.08, 0.16, 0.024),
    aluCol,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add('bevelBox', localTRS(root, -0.04, 0.7, -0.175, 0, 0.66, 0.31, 0.024), aluCol, MAT.ALUMINUM)
  renderer.add(
    'sharpBox',
    localTRS(root, -0.04, 0.7, -0.164, 0, 0.635, 0.285, 0.01),
    [0.06, 0.07, 0.09],
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    localTRS(root, -0.04, 0.7, -0.156, 0, 0.6, 0.255, 0.008),
    [1, 1, 1],
    MAT.CODE_SCREEN,
    statusColor,
    1,
    seed + x * 0.37,
    false,
  )

  // High-readability vertical context-usage level column on back-right desk corner + monitor-base indicator
  const ctxRatio = Math.max(0.1, Math.min(1.0, (ctxPercent || 10) / 100))
  const ctxEm =
    ctxPercent >= 80 ? [2.35, 1.05, 0.14] : ctxPercent >= 60 ? [2.15, 1.48, 0.22] : [0.16, 1.45, 2.25]
  const gx = 0.355
  const gz = -0.215
  const fillH = Math.max(0.032, 0.215 * ctxRatio)
  renderer.add(
    'cyl',
    localTRS(root, gx, 0.495, gz, 0, 0.068, 0.022, 0.068),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(root, gx, 0.616, gz, 0, 0.06, 0.242, 0.06),
    [0.84, 0.92, 0.98],
    MAT.GLASS,
    [0.03, 0.05, 0.07],
    0.34,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(root, gx, 0.508 + fillH * 0.5, gz, 0, 0.042, fillH, 0.042),
    [1, 1, 1],
    MAT.EMISSIVE,
    ctxEm,
    0.96,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(root, gx, 0.74, gz, 0, 0.066, 0.014, 0.066),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    localTRS(root, -0.04, 0.502, -0.125, 0, 0.18 * ctxRatio, 0.01, 0.014),
    [1, 1, 1],
    MAT.EMISSIVE,
    ctxEm,
    0.95,
    0,
    false,
  )

  // Soft monitor light-spill glow pool on desk
  renderer.add(
    'plane',
    localTRS(root, -0.04, 0.491, 0.04, 0, 0.8, 1, 0.44),
    [1, 1, 1],
    MAT.GLOW_POOL,
    statusColor,
    0.2 + on * 0.16,
    0,
    false,
  )

  // Seeded Desk Micro-Life Variation: Portrait Secondary Monitor vs Studio Over-Ear Headphones!
  const deskVar = Math.abs(Math.round(seed * 7 + x * 3 + z * 5)) % 2
  if (deskVar === 0) {
    // Angled slim portrait secondary code/docs monitor on left side of desk
    const smRoot = mat4Mul(root, mat4Mul(mat4Translate(-0.46, 0, -0.14), mat4RotateY(0.32)))
    renderer.add(
      'cyl',
      localTRS(smRoot, 0, 0.56, -0.02, 0, 0.026, 0.15, 0.026),
      aluCol,
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add('bevelBox', localTRS(smRoot, 0, 0.72, 0, 0, 0.2, 0.32, 0.02), aluCol, MAT.ALUMINUM)
    renderer.add(
      'sharpBox',
      localTRS(smRoot, 0, 0.72, 0.012, 0, 0.175, 0.29, 0.008),
      [1, 1, 1],
      MAT.CODE_SCREEN,
      statusColor,
      1,
      seed + 4.2,
      false,
    )
  } else {
    // Sculpted over-ear studio headphones resting on left oak surface + cute desk succulent behind
    const hpRoot = mat4Mul(root, mat4Mul(mat4Translate(-0.47, 0.498, 0.11), mat4RotateY(0.45)))
    renderer.add(
      'thinTorus',
      localTRS(hpRoot, 0, 0.018, 0, 0, 0.15, 0.15, 0.15),
      aluCol,
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'pillBox',
      localTRS(hpRoot, -0.06, 0.024, 0.04, 0.2, 0.055, 0.045, 0.072),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'pillBox',
      localTRS(hpRoot, 0.06, 0.024, 0.04, -0.2, 0.055, 0.045, 0.072),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )

    const plantOffX = -0.49
    const plantOffZ = -0.16
    const cR = Math.cos(rotY)
    const sR = Math.sin(rotY)
    drawDeskPlant(
      renderer,
      x + plantOffX * cR + plantOffZ * sR,
      liftY + 0.484,
      z - plantOffX * sR + plantOffZ * cR,
      0.88,
      time,
    )
  }

  // Articulated Matte-Aluminum Architectural Task Lamp on back-right corner (linked to lampOn)
  const lampBaseX = 0.48
  const lampBaseZ = -0.18
  const warmLampEm = on >= 0.05 ? [1.9 * on, 1.22 * on, 0.44 * on] : [0.16, 0.12, 0.06]
  renderer.add(
    'cyl',
    localTRS(root, lampBaseX, 0.494, lampBaseZ, 0, 0.13, 0.022, 0.13),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(root, lampBaseX + 0.02, 0.61, lampBaseZ - 0.02, 0, 0.018, 0.24, 0.018, -0.18, -0.16),
    aluCol,
    MAT.ALUMINUM,
  )
  renderer.add(
    'sphere',
    localTRS(root, lampBaseX + 0.04, 0.72, lampBaseZ - 0.04, 0, 0.036, 0.036, 0.036),
    PAL.brassWarm,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(root, lampBaseX - 0.04, 0.78, lampBaseZ + 0.04, 0, 0.016, 0.22, 0.016, 0.68, 0.56),
    aluCol,
    MAT.ALUMINUM,
  )
  const shadeX = lampBaseX - 0.12
  const shadeY = 0.81
  const shadeZ = lampBaseZ + 0.12
  renderer.add(
    'cone',
    localTRS(root, shadeX, shadeY, shadeZ, 0, 0.145, 0.095, 0.145, 0.24, 0.22),
    aluCol,
    MAT.ALUMINUM,
  )
  renderer.add(
    'sphere',
    localTRS(root, shadeX - 0.01, shadeY - 0.038, shadeZ + 0.01, 0, 0.072, 0.048, 0.072),
    on >= 0.05 ? [1.0, 0.92, 0.72] : [0.88, 0.86, 0.82],
    MAT.EMISSIVE,
    warmLampEm,
    0.98,
    0,
    false,
  )
  if (on >= 0.05) {
    const deskPoolEm = [1.25 * on, 0.78 * on, 0.29 * on]
    renderer.add(
      'plane',
      localTRS(root, shadeX - 0.02, 0.492, shadeZ + 0.04, 0, 0.68, 1, 0.56),
      [1, 1, 1],
      MAT.GLOW_POOL,
      deskPoolEm,
      0.34 * on,
      0,
      false,
    )
  }

  // Coffee cup + notebook
  renderer.add(
    'cyl',
    localTRS(root, 0.37, 0.525, 0.14, 0, 0.075, 0.082, 0.075),
    PAL.ceramicIvory,
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    localTRS(root, 0.37, 0.562, 0.14, 0, 0.058, 0.012, 0.058),
    [0.22, 0.12, 0.06],
    MAT.OBSIDIAN,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'bevelBox',
    localTRS(root, 0.4, 0.494, -0.01, 0.16, 0.15, 0.016, 0.19),
    [0.92, 0.9, 0.85],
    MAT.CERAMIC,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    localTRS(root, 0.4, 0.503, -0.01, 0.16, 0.018, 0.004, 0.195),
    PAL.pillowTerra,
    MAT.FABRIC_RUG,
    [0, 0, 0],
    1,
    0,
    false,
  )

  // Ergonomic Task Chair (`chairZ = 0.98` + deterministic ±0.16 rad natural swivel — zero clipping w/ bot at tz + 0.50!)
  const chairYaw = (seededNoise(seed * 2.3 + x * 0.71, z * 1.13 + 3.0) * 2 - 1) * 0.16
  const chairRoot = mat4Mul(root, mat4Mul(mat4Translate(0, 0, chairZ), mat4RotateY(chairYaw)))
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2
    renderer.add(
      'bevelBox',
      localTRS(chairRoot, Math.cos(a) * 0.12, 0.055, Math.sin(a) * 0.12, -a, 0.24, 0.022, 0.028),
      legCol,
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
  }
  renderer.add(
    'cyl',
    localTRS(chairRoot, 0, 0.13, 0, 0, 0.045, 0.15, 0.045),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'pillBox',
    localTRS(chairRoot, 0, 0.21, -0.04, 0, 0.44, 0.065, 0.4),
    PAL.charcoalSeat,
    MAT.FABRIC_RUG,
  )
  renderer.add(
    'bevelBox',
    localTRS(chairRoot, 0, 0.34, 0.18, 0, 0.055, 0.28, 0.032, -0.14, 0),
    legCol,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'pillBox',
    localTRS(chairRoot, 0, 0.46, 0.2, 0, 0.42, 0.32, 0.055, -0.1, 0),
    PAL.charcoalSeat,
    MAT.FABRIC_RUG,
  )
}
