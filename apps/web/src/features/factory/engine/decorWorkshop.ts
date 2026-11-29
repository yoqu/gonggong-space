import { airAt, drawFicusTree, drawMonsteraPlanter, drawOliveTree, localTRS, PAL } from './decorPlants'
import { mat4Translate, mix3, TRS, type Vec3 } from './math'
import { type DrawSink, MAT } from './renderer'

export interface WorkshopRect {
  cx: number
  cz: number
  w: number
  d: number
}

export interface ArchOpts {
  statusColor?: Vec3
  time?: number
  nightBlend?: number
  liftY?: number
  isDragging?: boolean
}

/**
 * Draws a distinct corner studio prop per workshop (coat/bag stand, water cooler cart, or studio speaker tower).
 */
function drawWorkshopCornerProp(
  renderer: DrawSink,
  x: number,
  z: number,
  liftY: number,
  variant: number,
  nightBlend: number,
  time = 0,
) {
  const root = mat4Translate(x, 0.044 + liftY, z)
  const oakCol = mix3(PAL.oakWarm, [0.54, 0.4, 0.27], nightBlend * 0.4)
  const aluCol = mix3(PAL.aluBright, [0.42, 0.45, 0.52], nightBlend)

  renderer.add(
    'plane',
    localTRS(root, 0, 0.008, 0, 0, 0.58, 1, 0.58),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.28,
    0,
    false,
  )

  if (variant === 0) {
    // Matte-black architectural coat & canvas tote-bag stand (tote sways gently with north breeze)
    renderer.add(
      'cyl',
      localTRS(root, 0, 0.02, 0, 0, 0.34, 0.03, 0.34),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add('cyl', localTRS(root, 0, 0.58, 0, 0, 0.032, 1.12, 0.032), PAL.titaniumDark, MAT.TITANIUM)
    for (let i = 0; i < 3; i++) {
      const a = i * 2.1 + 0.4
      renderer.add(
        'cyl',
        localTRS(root, Math.cos(a) * 0.08, 1.04, Math.sin(a) * 0.08, -a, 0.018, 0.18, 0.018, 0, -0.75),
        PAL.brassWarm,
        MAT.ALUMINUM,
        [0, 0, 0],
        1,
        0,
        false,
      )
    }
    const bagAir = airAt(x, z, time, 0.18)
    const bagRx =
      bagAir.z * 1.9 + bagAir.gust * 0.045 + Math.sin(time * 1.8 + x) * 0.012 * (0.35 + bagAir.gust)
    const bagRz = -bagAir.x * 2.2
    renderer.add(
      'bevelBox',
      localTRS(root, -0.1 + bagAir.x * 0.5, 0.78, 0.06 + bagRx * 0.1, 0.3, 0.16, 0.24, 0.07, bagRx, bagRz),
      PAL.sofaBoucle,
      MAT.FABRIC_RUG,
    )
  } else if (variant === 1) {
    // Cleanroom filtered water dispenser / mini hydration pedestal
    renderer.add('bevelBox', localTRS(root, 0, 0.34, 0, 0, 0.34, 0.68, 0.34), PAL.ceramicIvory, MAT.CERAMIC)
    renderer.add('bevelBox', localTRS(root, 0, 0.69, 0, 0, 0.36, 0.032, 0.36), oakCol, MAT.OAK_WOOD)
    renderer.add(
      'cyl',
      localTRS(root, 0, 0.84, -0.02, 0, 0.2, 0.26, 0.2),
      [0.8, 0.93, 0.99],
      MAT.GLASS,
      [0.05, 0.14, 0.2],
      0.36,
      0,
      false,
    )
    renderer.add(
      'sharpBox',
      localTRS(root, 0, 0.56, 0.175, 0, 0.16, 0.12, 0.02),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'cyl',
      localTRS(root, 0.1, 0.75, 0.1, 0, 0.06, 0.08, 0.06),
      PAL.ceramicTerra,
      MAT.CERAMIC,
      [0, 0, 0],
      1,
      0,
      false,
    )
  } else {
    // Teenage-Engineering-style studio acoustic speaker tower on oak plinth
    renderer.add('bevelBox', localTRS(root, 0, 0.06, 0, 0, 0.34, 0.08, 0.3), oakCol, MAT.OAK_WOOD)
    renderer.add('bevelBox', localTRS(root, 0, 0.44, 0, -0.22, 0.26, 0.68, 0.22), aluCol, MAT.ALUMINUM)
    renderer.add(
      'cyl',
      localTRS(root, -0.02, 0.54, 0.112, -0.22, 0.15, 0.014, 0.15, Math.PI * 0.5, 0),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'cyl',
      localTRS(root, -0.02, 0.32, 0.112, -0.22, 0.11, 0.014, 0.11, Math.PI * 0.5, 0),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'cyl',
      localTRS(root, 0.06, 0.69, 0.112, -0.22, 0.036, 0.014, 0.036, Math.PI * 0.5, 0),
      PAL.pillowTerra,
      MAT.CERAMIC,
      [0, 0, 0],
      1,
      0,
      false,
    )
  }
}

/**
 * Draws flagship studio architectural finishes for a Group Workshop (Env R3 upgrade):
 * - Low-pile woven acoustic floor rug + warm 3000K Night jewel-box pavilion bounce
 * - Acoustic vertical oak-slat back wall + warm cove LED
 * - Warm oak floating wall shelf (books + trailing pothos) beside Kanban whiteboard
 * - Distinct corner studio prop per workshop + varied botanical corner species (Ficus / Monstera / Olive)
 * - Apple-Park frosted manifestation privacy band on side glass partitions
 */
export function drawWorkshopArchitecture(renderer: DrawSink, grp: WorkshopRect, opts: ArchOpts = {}) {
  if (!grp) return
  const { statusColor = [0.14, 1.35, 2.5], time = 0, nightBlend = 0, liftY = 0, isDragging = false } = opts

  const { cx, cz, w, d } = grp
  const on = nightBlend
  const backZ = cz - d * 0.5 + 0.065
  const wallH = 1.16
  const slatW = Math.max(1.8, w - 0.42)
  const oakCol = mix3(PAL.oakWarm, [0.58, 0.43, 0.29], nightBlend * 0.42)
  const frameCol = isDragging ? [0.24, 0.6, 0.98] : mix3(PAL.aluMid, [0.34, 0.37, 0.44], nightBlend)
  const variant = Math.abs(Math.round(cx * 3 + cz * 7)) % 3

  // 1. Subtle Woven Low-Pile Acoustic Floor Rug + Warm 3000K Dusk/Night Interior Bounce
  const rugW = Math.max(1.8, w - 1.65)
  const rugD = Math.max(1.5, d - 0.92)
  const rugCol = mix3(PAL.rugWorkshop, [0.24, 0.25, 0.29], nightBlend * 0.8)
  renderer.add(
    'slab',
    TRS(cx + 0.42, 0.043 + liftY, cz + 0.1, 0, rugW, 0.01, rugD),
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
      TRS(cx + 0.35, 0.052 + liftY, cz + 0.05, 0, rugW * 1.12, 1, rugD * 1.1),
      [1, 1, 1],
      MAT.GLOW_POOL,
      [1.18 * on, 0.74 * on, 0.28 * on],
      0.22 * on,
      0,
      false,
    )
  }

  // 2. Acoustic Vertical Wood-Slat Accent Back Wall + Brushed Aluminum Cap Trim + 3000K Cove Glow (linked to lampOn)
  renderer.add(
    'bevelBox',
    TRS(cx, wallH * 0.5 + 0.04 + liftY, backZ, 0, slatW, wallH, 0.055),
    oakCol,
    MAT.WOOD_SLAT,
  )
  renderer.add(
    'bevelBox',
    TRS(cx, wallH + 0.055 + liftY, backZ, 0, slatW + 0.04, 0.032, 0.075),
    frameCol,
    MAT.ALUMINUM,
  )

  const coveEm = on >= 0.05 ? [1.85 * on, 1.18 * on, 0.44 * on] : [0.12, 0.09, 0.04]
  renderer.add(
    'sharpBox',
    TRS(cx, wallH + 0.025 + liftY, backZ + 0.036, 0, slatW - 0.14, 0.02, 0.018),
    on >= 0.05 ? [1, 0.92, 0.76] : [0.76, 0.74, 0.7],
    MAT.EMISSIVE,
    coveEm,
    1,
    0,
    false,
  )
  // Slim floating brushed-aluminum linear architectural wash-bar casting warm 3000K wash down oak slats
  const barW = slatW * 0.84
  const washY = wallH + 0.052 + liftY
  const washZ = backZ + 0.145
  renderer.add('bevelBox', TRS(cx, washY, washZ, 0, barW, 0.022, 0.036), frameCol, MAT.ALUMINUM)
  renderer.add(
    'sharpBox',
    TRS(cx - barW * 0.36, washY, backZ + 0.075, 0, 0.018, 0.016, 0.12),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    TRS(cx + barW * 0.36, washY, backZ + 0.075, 0, 0.018, 0.016, 0.12),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    TRS(cx, washY - 0.013, washZ, 0, barW - 0.08, 0.008, 0.018),
    on >= 0.05 ? [1, 0.94, 0.78] : [0.76, 0.74, 0.7],
    MAT.EMISSIVE,
    coveEm,
    0.96,
    0,
    false,
  )
  if (on >= 0.05) {
    const washPoolEm = [1.32 * on, 0.81 * on, 0.3 * on]
    renderer.add(
      'plane',
      TRS(cx, 0.05 + liftY, backZ + 0.54, 0, slatW * 0.92, 1, 1.16),
      [1, 1, 1],
      MAT.GLOW_POOL,
      washPoolEm,
      0.38 * on,
      0,
      false,
    )
  }
  renderer.add(
    'sharpBox',
    TRS(cx, 0.062 + liftY, backZ + 0.035, 0, slatW - 0.24, 0.014, 0.012),
    [1, 1, 1],
    MAT.EMISSIVE,
    [statusColor[0] * 0.65, statusColor[1] * 0.65, statusColor[2] * 0.65],
    0.88,
    0,
    false,
  )

  // 3. Glass-Backed Kanban Whiteboard with Colorful Sticky Notes (compact spacing on narrow workshops w < 5.5)
  const isCompact = w < 5.5
  const kbW = isCompact
    ? Math.min(1.18, Math.max(0.92, slatW * 0.29))
    : Math.min(1.42, Math.max(0.95, slatW * 0.32))
  const kbH = 0.56
  const kbX = cx + (isCompact ? Math.min(0.76, w * 0.17) : Math.min(0.68, w * 0.14))
  const kbY = 0.72 + liftY
  const kbZ = backZ + 0.045
  renderer.add(
    'bevelBox',
    TRS(kbX, kbY, kbZ - 0.006, 0, kbW + 0.045, kbH + 0.045, 0.016),
    frameCol,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    TRS(kbX, kbY, kbZ + 0.004, 0, kbW, kbH, 0.012),
    [0.95, 0.96, 0.98],
    MAT.CERAMIC,
    [0.05, 0.06, 0.08],
    1,
    0,
    false,
  )
  renderer.add(
    'bevelBox',
    TRS(kbX, kbY - kbH * 0.5 - 0.02, kbZ + 0.022, 0, kbW * 0.72, 0.018, 0.042),
    frameCol,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  // 3 colored dry-erase markers + matte-black felt whiteboard eraser resting on marker tray
  const trayY = kbY - kbH * 0.5 - 0.004
  const trayZ = kbZ + 0.026
  const markers: [number, Vec3][] = [
    [-0.2, [0.14, 0.15, 0.18]], // black
    [-0.04, [0.18, 0.48, 0.88]], // blue
    [0.12, [0.88, 0.28, 0.24]], // coral-red
  ]
  for (const [mxOff, mCol] of markers) {
    renderer.add(
      'cyl',
      localTRS(
        mat4Translate(kbX + kbW * mxOff, trayY, trayZ),
        0,
        0,
        0,
        0,
        0.016,
        0.11,
        0.016,
        0,
        Math.PI * 0.5,
      ),
      mCol,
      MAT.CERAMIC,
      [0, 0, 0],
      1,
      0,
      false,
    )
  }
  renderer.add(
    'bevelBox',
    TRS(kbX + kbW * 0.28, trayY + 0.008, trayZ, 0, 0.085, 0.026, 0.034),
    PAL.titaniumDark,
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )

  // Minimalist Braun-Style Circular Matte-White Wall Clock (dark 10:10 hands + sweeping orange second hand)
  const clkX = kbX - kbW * 0.5 - (isCompact ? 0.24 : 0.26)
  const clkY = 0.94 + liftY
  const clkZ = backZ + 0.042
  if (clkX > cx - slatW * 0.44) {
    const clkRoot = mat4Translate(clkX, clkY, clkZ)
    renderer.add(
      'cyl',
      localTRS(clkRoot, 0, 0, 0, 0, 0.24, 0.024, 0.24, Math.PI * 0.5, 0),
      [0.96, 0.95, 0.92],
      MAT.CERAMIC,
      [0.03, 0.03, 0.03],
      1,
      0,
      false,
    )
    renderer.add(
      'thinTorus',
      localTRS(clkRoot, 0, 0, 0.008, 0, 0.245, 0.245, 0.245, Math.PI * 0.5, 0),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    // Hour hand (10 o'clock) + Minute hand (2 o'clock) + sweeping Braun orange second hand
    renderer.add(
      'sharpBox',
      localTRS(clkRoot, -0.026, 0.018, 0.016, 0, 0.062, 0.01, 0.005, 0, -0.58),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'sharpBox',
      localTRS(clkRoot, 0.034, 0.024, 0.017, 0, 0.084, 0.008, 0.005, 0, 0.52),
      PAL.titaniumDark,
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    const secAng = -(time * 0.35) % (Math.PI * 2)
    renderer.add(
      'sharpBox',
      localTRS(
        clkRoot,
        Math.sin(-secAng) * 0.035,
        Math.cos(-secAng) * 0.035,
        0.019,
        0,
        0.005,
        0.088,
        0.004,
        0,
        secAng,
      ),
      [0.92, 0.36, 0.14],
      MAT.CERAMIC,
      [0.15, 0.05, 0.02],
      1,
      0,
      false,
    )
  }
  for (const colFrac of [-0.16, 0.16]) {
    renderer.add(
      'sharpBox',
      TRS(kbX + kbW * colFrac, kbY, kbZ + 0.012, 0, 0.008, kbH - 0.08, 0.004),
      [0.76, 0.79, 0.83],
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
  }
  const stickyColors = [
    [0.99, 0.86, 0.32],
    [0.98, 0.55, 0.48],
    [0.45, 0.86, 0.65],
    [0.46, 0.76, 0.98],
  ]
  const notes: [number, number, number][] = [
    [-0.34, 0.15, 0],
    [-0.34, 0.01, 1],
    [-0.34, -0.13, 0],
    [0.0, 0.15, 3],
    [0.0, 0.01, 0],
    [0.0, -0.13, 1],
    [0.34, 0.15, 2],
    [0.34, 0.01, 2],
    [0.34, -0.13, 3],
  ]
  const kbAir = airAt(kbX, kbZ, time)
  notes.forEach(([nx, ny, cIdx], nIdx) => {
    const flutter = -(
      0.01 +
      kbAir.gust * 0.055 +
      Math.abs(kbAir.flutter) * 0.45 * (0.5 + 0.5 * Math.sin(time * 4.4 + nIdx * 1.9))
    )
    const noteRoot = mat4Translate(kbX + kbW * nx, kbY + ny, kbZ + 0.014 + Math.abs(flutter) * 0.025)
    renderer.add(
      'sharpBox',
      localTRS(noteRoot, 0, 0, 0, 0, kbW * 0.18, 0.085, 0.006, flutter, 0),
      stickyColors[cIdx] ?? PAL.ceramicIvory,
      MAT.CERAMIC,
      [0, 0, 0],
      1,
      0,
      false,
    )
  })

  // 4. Warm Oak Floating Wall Shelf beside Kanban Board (guaranteed >= 0.26m gap from wall clock!)
  if (w >= 4.2) {
    const shW = isCompact ? Math.min(0.74, w * 0.165) : Math.min(0.95, w * 0.2)
    let shX = cx - (isCompact ? w * 0.245 : w * 0.19)
    const maxShRight = clkX - 0.12 - 0.26
    if (shX + shW * 0.5 > maxShRight) {
      shX = maxShRight - shW * 0.5
    }
    const shY = 0.84 + liftY
    const shZ = backZ + 0.095
    renderer.add('bevelBox', TRS(shX, shY, shZ, 0, shW, 0.028, 0.14), oakCol, MAT.OAK_WOOD)
    // 4 tiny vertical hardcover books on left of shelf
    const sBooks = [
      [0.78, 0.38, 0.28],
      [0.24, 0.46, 0.62],
      [0.88, 0.74, 0.34],
      [0.32, 0.54, 0.42],
    ]
    sBooks.forEach((col, i) => {
      renderer.add(
        'bevelBox',
        TRS(shX - shW * 0.32 + i * 0.055, shY + 0.095, shZ, 0, 0.036, 0.16 + (i % 2) * 0.025, 0.11),
        col,
        MAT.CERAMIC,
        [0, 0, 0],
        1,
        0,
        false,
      )
    })
    // Small ceramic pot + trailing pothos leaves cascading over front edge (linked to airAt!)
    const potX = shX + shW * 0.24
    renderer.add(
      'ribbedPot',
      TRS(potX, shY + 0.065, shZ, 0.2, 0.1, 0.1, 0.1),
      PAL.ceramicIvory,
      MAT.CERAMIC,
      [0, 0, 0],
      1,
      0,
      false,
    )
    const pAir = airAt(potX, shZ, time, 0.12)
    const pSway1 = pAir.z * 2.1 + pAir.flutter * 0.85
    const pSway2 = pAir.z * 2.5 + pAir.flutter * 1.05
    const pSway3 = pAir.z * 1.4 + pAir.flutter * 0.65
    renderer.add(
      'leafBlade',
      localTRS(
        mat4Translate(potX, shY + 0.1, shZ + 0.03),
        0,
        0,
        0,
        0.25,
        0.24,
        0.24,
        0.3,
        0.82 - pSway1,
        pAir.x * 2.0,
      ),
      PAL.leafIvy,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      0.4,
      false,
    )
    renderer.add(
      'leafBlade',
      localTRS(
        mat4Translate(potX + 0.03, shY + 0.09, shZ + 0.04),
        0,
        0,
        0,
        -0.35,
        0.22,
        0.22,
        0.28,
        0.96 - pSway2,
        pAir.x * 2.4,
      ),
      PAL.leafOlive,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      0.9,
      false,
    )
    renderer.add(
      'leafBlade',
      localTRS(
        mat4Translate(potX - 0.02, shY + 0.11, shZ),
        0,
        0,
        0,
        0.8,
        0.18,
        0.18,
        0.2,
        -0.35 + pSway3,
        -pAir.x * 1.8,
      ),
      PAL.leafShoot,
      MAT.LEAF_RICH,
      [0, 0, 0],
      1,
      1.3,
      false,
    )
  }

  // 5. Brushed Aluminum Glass Mullions (side glass partitions in animations.js already render the frosted band!)
  const hGlass = 0.72
  const mulCount = Math.max(1, Math.floor(d / 1.8) - 1)
  for (let m = 1; m <= mulCount; m++) {
    const mz = cz - d * 0.5 + (d * m) / (mulCount + 1)
    renderer.add(
      'bevelBox',
      TRS(cx - w * 0.5 + 0.04, hGlass * 0.5 + liftY, mz, 0, 0.032, hGlass, 0.032),
      frameCol,
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'bevelBox',
      TRS(cx + w * 0.5 - 0.04, hGlass * 0.5 + liftY, mz, 0, 0.032, hGlass, 0.032),
      frameCol,
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
  }

  // 6. Varied Botanical Corner Planter (Back-Left) + Distinct Corner Studio Prop (Back-Right)
  const plantX = cx - w * 0.5 + 0.48
  const plantZ = cz - d * 0.5 + 0.48
  const seed = Math.abs(cx * 1.7 + cz * 0.9)
  if (variant === 1) {
    drawMonsteraPlanter(renderer, plantX, plantZ, 0.72, time, seed, 0.04 + liftY, nightBlend)
  } else if (variant === 2) {
    drawOliveTree(renderer, plantX, plantZ, 0.68, time, seed, 0.04 + liftY, nightBlend)
  } else {
    drawFicusTree(renderer, plantX, plantZ, 0.66, time, seed, 0.04 + liftY, nightBlend)
  }

  // Distinct studio prop in back-right corner (safely tucked inside back-right behind desk row)
  if (w >= 4.5) {
    drawWorkshopCornerProp(
      renderer,
      cx + w * 0.5 - 0.46,
      cz - d * 0.5 + 0.48,
      liftY,
      variant,
      nightBlend,
      time,
    )
  }
}
