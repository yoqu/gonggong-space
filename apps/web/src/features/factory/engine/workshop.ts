import type { Attention } from '../model'
import { drawLoungeFurniture } from './decorLounge'
import { LOUNGE } from './layout'
import { mat4Mul, mat4RotateX, mat4RotateY, mat4Scale, mat4Translate, mix3, TRS, type Vec3 } from './math'
import { type DrawSink, MAT } from './renderer'

/** Lounge deck and workshop enclosures, ported from the factory-workbench demo. */

const STATUS_EMISSIVE: Record<Attention | 'working' | 'idle', Vec3> = {
  error: [2.85, 0.28, 0.22],
  approval: [2.65, 1.38, 0.16],
  question: [2.5, 1.5, 0.22],
  working: [0.16, 1.2, 2.35],
  idle: [0.16, 1.4, 0.82],
}

/** Lounge: oak-trimmed deck, furniture, recharge mats and the sliding glass portal; it glows when bots wait outside. */
export function drawLounge(renderer: DrawSink, time: number, night: number, waiting: number) {
  const { cx, cz, w, d } = LOUNGE
  const aluCol: Vec3 = [0.82, 0.84, 0.87]
  const oakCol: Vec3 = [0.76, 0.58, 0.39]
  const ceramicCol: Vec3 = [0.93, 0.92, 0.89]
  const deckCol = mix3([0.84, 0.845, 0.855], [0.16, 0.175, 0.21], night)
  renderer.add(
    'slab',
    TRS(cx, 0.022, cz, 0, w, 0.044, d),
    deckCol,
    MAT.WORKSHOP_FLOOR,
    [0, 0, 0],
    1,
    0,
    false,
  )
  const curbY = 0.045
  const oak = (x: number, z: number, sx: number, sz: number) =>
    renderer.add('bevelBox', TRS(x, curbY, z, 0, sx, 0.055, sz), oakCol, MAT.OAK_WOOD, [0, 0, 0], 1, 0, false)
  oak(cx, cz - d * 0.5 + 0.04, w + 0.06, 0.09)
  oak(cx, cz + d * 0.5 - 0.04, w + 0.06, 0.09)
  oak(cx + w * 0.5 - 0.04, cz, 0.09, d)
  const trimEm = [0.35 + night * 0.55, 0.88 + night * 0.55, 0.58 + night * 0.35]
  renderer.add(
    'sharpBox',
    TRS(cx, 0.028, cz + d * 0.5 + 0.02, 0, w - 0.2, 0.016, 0.03),
    [1, 1, 1],
    MAT.EMISSIVE,
    trimEm,
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    TRS(cx + w * 0.5 + 0.02, 0.028, cz, 0, 0.03, 0.016, d - 0.2),
    [1, 1, 1],
    MAT.EMISSIVE,
    trimEm,
    1,
    0,
    false,
  )

  drawLoungeFurniture(renderer, [cx, cz], time, night)

  for (const [i, s] of LOUNGE.seats.entries()) {
    if (s.type !== 'recharge') continue
    const pulse = 0.65 + 0.35 * Math.sin(time * 2.2 + i * 1.3)
    const mx = cx + s.dx
    const mz = cz + s.dz
    renderer.add(
      'cyl',
      TRS(mx, 0.058, mz, 0, 0.98, 0.025, 0.98),
      ceramicCol,
      MAT.CERAMIC,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'thinTorus',
      TRS(mx, 0.078, mz, 0, 0.88, 0.45, 0.88),
      [0.4, 1.0, 0.78],
      MAT.EMISSIVE,
      [0.14 * pulse, 1.65 * pulse, 0.98 * pulse],
      0.95,
      0,
      false,
    )
  }

  const portalX = cx - w * 0.5 + 0.06
  const portalZ = cz + 0.1
  const frameH = 1.68
  const portalW = 2.05
  renderer.add(
    'bevelBox',
    TRS(portalX, frameH * 0.5, portalZ - portalW * 0.5, 0, 0.14, frameH, 0.12),
    aluCol,
    MAT.ALUMINUM,
  )
  renderer.add(
    'bevelBox',
    TRS(portalX, frameH * 0.5, portalZ + portalW * 0.5, 0, 0.14, frameH, 0.12),
    aluCol,
    MAT.ALUMINUM,
  )
  renderer.add('bevelBox', TRS(portalX, frameH, portalZ, 0, 0.18, 0.14, portalW + 0.18), aluCol, MAT.ALUMINUM)
  const portalGlow = waiting > 0 ? [0.14, 1.15, 1.75] : [0.15, 0.35, 0.45]
  renderer.add(
    'sharpBox',
    TRS(portalX + 0.08, frameH - 0.02, portalZ, 0, 0.03, 0.045, portalW - 0.24),
    [1, 1, 1],
    MAT.EMISSIVE,
    portalGlow,
    1,
    0,
    false,
  )
  const panelW = (portalW - 0.16) * 0.5
  const glassAlpha = 0.24 + night * 0.1
  for (const side of [-1, 1]) {
    renderer.add(
      'sharpBox',
      TRS(portalX, frameH * 0.48, portalZ + side * panelW * 0.5, 0, 0.04, frameH - 0.14, panelW - 0.04),
      [0.84, 0.94, 0.99],
      MAT.GLASS,
      [0.04, 0.14, 0.22],
      glassAlpha,
      0,
      false,
    )
  }
  renderer.add(
    'slab',
    TRS(portalX - 0.15, 0.025, portalZ, 0, 0.95, 0.03, portalW - 0.1),
    [0.18, 0.2, 0.24],
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
}

export interface EnclosureState {
  attention: Attention | null
  working: boolean
  force: boolean
}

/** Status LED color of a workshop: the strongest alert, else blue while working, else green. */
export const workshopStatusEmissive = (s: EnclosureState): Vec3 =>
  STATUS_EMISSIVE[s.attention ?? (s.working ? 'working' : 'idle')]

/** Workshop island: floor pad, curbs, status LED strip, corner posts with low glass, the repo core and an alert beacon. */
export function drawEnclosure(
  renderer: DrawSink,
  rect: { cx: number; cz: number; w: number; d: number; repo: [number, number] },
  state: EnclosureState,
  time: number,
  night: number,
) {
  const { cx, cz, w, d } = rect
  renderer.add(
    'slab',
    TRS(cx, 0.02, cz, 0, w, 0.04, d),
    mix3([0.84, 0.845, 0.855], [0.16, 0.175, 0.21], night),
    MAT.WORKSHOP_FLOOR,
    [0, 0, 0],
    1,
    0,
    false,
  )
  const curbCol = mix3([0.76, 0.78, 0.82], [0.28, 0.3, 0.35], night)
  const curb = (x: number, z: number, sx: number, sz: number) =>
    renderer.add(
      'bevelBox',
      TRS(x, 0.048, z, 0, sx, 0.055, sz),
      curbCol,
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
  curb(cx, cz - d * 0.5 + 0.03, w, 0.06)
  curb(cx, cz + d * 0.5 - 0.03, w, 0.06)
  curb(cx - w * 0.5 + 0.03, cz, 0.06, d)
  curb(cx + w * 0.5 - 0.03, cz, 0.06, d)

  const alert = state.attention !== null
  const pulse = 0.72 + 0.28 * Math.sin(time * (alert ? 4.8 : 2.4))
  const base = workshopStatusEmissive(state)
  const statusEm = state.attention || state.working ? (base.map((v) => v * pulse) as Vec3) : base
  renderer.add(
    'sharpBox',
    TRS(cx, 0.036, cz + d * 0.5 + 0.015, 0, w - 0.28, 0.022, 0.032),
    [1, 1, 1],
    MAT.EMISSIVE,
    statusEm,
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    TRS(cx, 0.036, cz - d * 0.5 - 0.015, 0, w - 0.28, 0.018, 0.026),
    [1, 1, 1],
    MAT.EMISSIVE,
    statusEm,
    0.85,
    0,
    false,
  )

  const h = 0.72
  const postCol = mix3([0.74, 0.77, 0.81], [0.32, 0.35, 0.42], night)
  for (const [px, pz] of [
    [cx - w * 0.5 + 0.04, cz - d * 0.5 + 0.04],
    [cx + w * 0.5 - 0.04, cz - d * 0.5 + 0.04],
    [cx - w * 0.5 + 0.04, cz + d * 0.5 - 0.04],
    [cx + w * 0.5 - 0.04, cz + d * 0.5 - 0.04],
  ] as const) {
    renderer.add('cyl', TRS(px, h * 0.5, pz, 0, 0.075, h, 0.075), postCol, MAT.ALUMINUM)
    renderer.add(
      'cyl',
      TRS(px, h + 0.015, pz, 0, 0.095, 0.03, 0.095),
      [0.22, 0.24, 0.28],
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
  }
  const gAlpha = (0.14 + night * 0.06) * 0.88
  for (const side of [-1, 1]) {
    const sx = cx + side * (w * 0.5 - 0.04)
    renderer.add('bevelBox', TRS(sx, h, cz, 0, 0.04, 0.032, d - 0.08), postCol, MAT.ALUMINUM)
    renderer.add(
      'sharpBox',
      TRS(sx, h * 0.5, cz, 0, 0.018, h - 0.08, d - 0.12),
      [0.86, 0.93, 0.98],
      MAT.GLASS,
      [0, 0, 0],
      gAlpha,
      1.0,
      false,
    )
  }

  const [rx, rz] = rect.repo
  const repoEm: Vec3 = alert ? statusEm : state.force ? [0.16, 1.95, 1.35] : [0.14, 1.35, 2.5]
  const walnut = 1 - night * 0.35
  renderer.add(
    'plane',
    TRS(rx, 0.044, rz, 0, 0.96, 1, 0.96),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    0.3,
    0,
    false,
  )
  renderer.add(
    'cyl',
    TRS(rx, 0.068, rz, 0, 0.7, 0.056, 0.7),
    [0.46 * walnut, 0.33 * walnut, 0.22 * walnut],
    MAT.OAK_WOOD,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'cyl',
    TRS(rx, 0.102, rz, 0, 0.62, 0.022, 0.62),
    [0.34, 0.37, 0.42],
    MAT.TITANIUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add('cyl', TRS(rx, 0.16, rz, 0, 0.54, 0.22, 0.54), [0.22, 0.24, 0.28], MAT.TITANIUM)
  renderer.add(
    'sphere',
    TRS(rx, 0.25, rz, 0, 0.52, 0.14, 0.52),
    [0.82, 0.84, 0.88],
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add('cyl', TRS(rx, 0.3, rz, 0, 0.38, 0.025, 0.38), [1, 1, 1], MAT.EMISSIVE, repoEm, 0.96, 0, false)
  const breath = 0.78 + 0.22 * Math.sin(time * 2.4 + rx * 0.7)
  const breathEm = repoEm.map((v) => v * breath)
  const hoverY = 0.56 + Math.sin(time * 2.2 + rx) * 0.035
  renderer.add(
    'thinTorus',
    TRS(rx, 0.32, rz, 0, 0.48 + 0.03 * breath, 0.48, 0.48 + 0.03 * breath),
    [1, 1, 1],
    MAT.EMISSIVE,
    breathEm,
    0.92,
    0,
    false,
  )
  renderer.add(
    'plane',
    TRS(rx, 0.048, rz, 0, 1.05, 1, 1.05),
    [1, 1, 1],
    MAT.GLOW_POOL,
    breathEm,
    0.26,
    0,
    false,
  )
  const core = mat4Translate(rx, hoverY, rz)
  renderer.add(
    'thinTorus',
    mat4Mul(core, mat4Mul(mat4RotateY(time * 0.9), mat4Mul(mat4RotateX(0.35), mat4Scale(0.32, 0.32, 0.32)))),
    [0.85, 0.96, 1.0],
    MAT.EMISSIVE,
    repoEm,
    0.78,
    0,
    false,
  )
  renderer.add(
    'octa',
    mat4Mul(core, mat4Mul(mat4RotateY(-time * 1.1), mat4Scale(0.18, 0.24, 0.18))),
    [0.85, 0.96, 1.0],
    MAT.EMISSIVE,
    repoEm,
    0.94,
    0,
    false,
  )

  if (alert) {
    const bx = cx + w * 0.5 - 0.04
    const bz = cz - d * 0.5 + 0.04
    renderer.add(
      'cyl',
      TRS(bx, h + 0.2, bz, 0, 0.046, 0.34, 0.046),
      [0.24, 0.26, 0.3],
      MAT.TITANIUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'octa',
      TRS(bx, h + 0.4, bz, time * 1.4, 0.13, 0.15, 0.13),
      [1, 0.92, 0.78],
      MAT.EMISSIVE,
      statusEm,
      0.94,
      0,
      false,
    )
    const r = 0.24 + 0.04 * pulse
    renderer.add(
      'thinTorus',
      TRS(bx, h + 0.4, bz, 0, r, 0.24, r),
      [1, 1, 1],
      MAT.EMISSIVE,
      statusEm,
      0.65,
      0,
      false,
    )
  }
}

/** A folded idle group: a low brick with a dim LED, clickable like a workshop. */
export function drawFoldedBrick(
  renderer: DrawSink,
  f: { x: number; z: number; w: number; d: number },
  hovered: boolean,
  night: number,
) {
  renderer.add(
    'slab',
    TRS(f.x, 0.09, f.z, 0, f.w, 0.18, f.d),
    mix3([0.8, 0.81, 0.83], [0.2, 0.22, 0.27], night),
    MAT.WORKSHOP_FLOOR,
  )
  const em: Vec3 = hovered ? [0.3, 1.6, 2.6] : [0.1, 0.45, 0.6]
  renderer.add(
    'sharpBox',
    TRS(f.x, 0.12, f.z + f.d * 0.5 + 0.01, 0, f.w - 0.2, 0.02, 0.02),
    [1, 1, 1],
    MAT.EMISSIVE,
    em,
    1,
    0,
    false,
  )
}
