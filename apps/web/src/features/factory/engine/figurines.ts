import type { FigureStatus } from '../model'
import { airAt } from './decorPlants'
import { FIGURE_SLOTS, type GlbModel, type Slot } from './glbLoader'
import type { LoungeAction } from './layout'
import {
  type Mat4,
  mat4Identity,
  mat4Mul,
  mat4RotateX,
  mat4RotateY,
  mat4RotateZ,
  mat4Scale,
  mat4Translate,
  originOf,
  TRS,
  type Vec3,
} from './math'
import { type DrawSink, MAT } from './renderer'

const IDENTITY = mat4Identity()

/** Animated figurines: GLB parts posed per slot (Body / Arm_L / Arm_R / Leg_L / Leg_R / Accessory) plus status props. */

export type FigureAction =
  | 'typing'
  | 'thinking'
  | 'subagent_swarm'
  | 'approval_raise'
  | 'question_ask'
  | 'auth_expired'
  | 'context_compact'
  | 'workspace_confirm'
  | 'error_spark'
  | 'celebrate_done'
  | 'walk_to_work'
  | 'reading'
  | LoungeAction
  | 'idle'

/** Context this full makes a working bot squeeze its context tube. */
const COMPACT_AT = 85

export function actionOf(status: FigureStatus, ctxPercent: number | null): FigureAction {
  switch (status) {
    case 'approval':
      return 'approval_raise'
    case 'question':
      return 'question_ask'
    case 'auth':
      return 'auth_expired'
    case 'subagents':
      return 'subagent_swarm'
    case 'queued':
      return 'thinking'
    case 'offline_wait':
      return 'recharge_nap'
    default:
      return (ctxPercent ?? 0) >= COMPACT_AT ? 'context_compact' : 'typing'
  }
}

export interface FigureDraw {
  x: number
  baseY: number
  z: number
  ry: number
  scale: number
  /** Owner ring emissive color; null = no ring. */
  ringColor: Vec3 | null
  mine: boolean
  action: FigureAction
  subagents: number
  ctxPercent: number
  time: number
  phase: number
  hovered: boolean
  /** Far away: fewer shadow casters and props. */
  lod: 'low' | 'high'
}

interface Pose {
  bobY: number
  jitterX: number
  jitterZ: number
  torsoPitch: number
  torsoRoll: number
  torsoYaw: number
  armLX: number
  armLZ: number
  armRX: number
  armRZ: number
  legLX: number
  legRX: number
  accBob: number
  accSpin: number
  sittingOffset: number
}

function computePose(action: FigureAction, t: number): Pose {
  const p: Pose = {
    bobY: 0,
    jitterX: 0,
    jitterZ: 0,
    torsoPitch: 0,
    torsoRoll: 0,
    torsoYaw: 0,
    armLX: 0,
    armLZ: 0,
    armRX: 0,
    armRZ: 0,
    legLX: 0,
    legRX: 0,
    accBob: 0,
    accSpin: 0,
    sittingOffset: 0,
  }
  switch (action) {
    case 'typing': {
      p.bobY = Math.sin(t * 7.5) * 0.012
      p.torsoPitch = 0.08
      p.armLX = -0.72 + Math.sin(t * 18.0) * 0.22
      p.armRX = -0.72 + Math.cos(t * 18.0) * 0.22
      break
    }
    case 'thinking': {
      p.bobY = Math.sin(t * 2.1) * 0.018
      p.torsoRoll = Math.sin(t * 1.1) * 0.07
      p.torsoYaw = Math.sin(t * 0.85) * 0.14
      p.armRX = -1.25 + Math.sin(t * 1.8) * 0.06
      p.armRZ = -0.22
      p.armLX = -0.32 + Math.sin(t * 1.3) * 0.05
      p.accBob = Math.sin(t * 2.5) * 0.025
      break
    }
    case 'reading': {
      p.bobY = Math.sin(t * 2.4) * 0.01
      p.torsoPitch = 0.06
      p.torsoYaw = Math.sin(t * 2.2) * 0.12
      p.armLX = -0.88
      p.armLZ = 0.16
      p.armRX = -0.88
      p.armRZ = -0.16
      break
    }
    case 'subagent_swarm': {
      p.bobY = Math.sin(t * 5.2) * 0.015
      p.torsoPitch = 0.04
      p.armLX = -0.82 + Math.sin(t * 14.0) * 0.18
      p.armRX = -1.05 + Math.cos(t * 9.0) * 0.2
      p.accSpin = t * 1.2
      break
    }
    case 'approval_raise': {
      p.bobY = Math.sin(t * 3.8) * 0.022
      p.torsoRoll = -0.05
      p.armRX = -2.25 + Math.sin(t * 5.5) * 0.14
      p.armRZ = 0.14
      p.armLX = -0.18
      break
    }
    case 'question_ask': {
      p.bobY = Math.sin(t * 3.0) * 0.018
      p.torsoRoll = 0.14 + Math.sin(t * 2.0) * 0.04
      p.armRX = -1.42 + Math.sin(t * 3.5) * 0.16
      p.armRZ = 0.24
      p.armLX = -0.28
      break
    }
    case 'auth_expired': {
      p.bobY = -0.03 + Math.sin(t * 1.8) * 0.008
      p.torsoPitch = 0.2
      p.armLX = 0.15
      p.armRX = 0.15
      break
    }
    case 'context_compact': {
      const comp = 0.5 + 0.5 * Math.sin(t * 3.4)
      p.bobY = -0.02 * comp
      p.armLX = -0.95
      p.armLZ = 0.24 + comp * 0.16
      p.armRX = -0.95
      p.armRZ = -(0.24 + comp * 0.16)
      break
    }
    case 'workspace_confirm': {
      p.bobY = Math.sin(t * 2.6) * 0.012
      p.torsoPitch = 0.04
      p.armLX = -0.92
      p.armLZ = 0.18
      p.armRX = -0.92
      p.armRZ = -0.18
      break
    }
    case 'error_spark': {
      p.jitterX = Math.sin(t * 48.0) * 0.02
      p.jitterZ = Math.cos(t * 53.0) * 0.02
      p.torsoRoll = Math.sin(t * 24.0) * 0.08
      p.armLX = -1.25 + Math.sin(t * 16.0) * 0.24
      p.armLZ = -0.38
      p.armRX = -1.25 + Math.cos(t * 16.0) * 0.24
      p.armRZ = 0.38
      break
    }
    case 'celebrate_done': {
      p.bobY = Math.abs(Math.sin(t * 6.8)) * 0.14
      p.torsoRoll = Math.sin(t * 6.8) * 0.08
      p.armLX = -2.35 + Math.sin(t * 10.0) * 0.18
      p.armLZ = -0.2
      p.armRX = -2.35 - Math.sin(t * 10.0) * 0.18
      p.armRZ = 0.2
      p.accBob = Math.abs(Math.sin(t * 6.8)) * 0.04
      break
    }
    case 'walk_to_work': {
      const s = Math.sin(t * 10.5)
      p.bobY = Math.abs(s) * 0.042
      p.torsoPitch = 0.12
      p.legLX = s * 0.46
      p.legRX = -s * 0.46
      p.armLX = -s * 0.42
      p.armRX = s * 0.42
      break
    }
    case 'sip_coffee': {
      const sipCycle = Math.max(0, Math.sin(t * 1.35))
      p.bobY = Math.sin(t * 2.0) * 0.012
      p.torsoPitch = -sipCycle * 0.08
      p.armRX = -0.62 - sipCycle * 0.56
      p.armRZ = -0.16
      p.armLX = -0.12 + Math.sin(t * 1.6) * 0.05
      break
    }
    case 'chat_wave': {
      p.bobY = Math.sin(t * 3.2) * 0.016
      p.torsoPitch = Math.sin(t * 2.8) * 0.07
      p.armRX = -2.05 + Math.sin(t * 6.2) * 0.24
      p.armRZ = 0.22 + Math.sin(t * 6.2) * 0.14
      p.armLX = -0.22 + Math.sin(t * 2.5) * 0.08
      break
    }
    case 'bench_swing': {
      p.sittingOffset = 0.0
      p.bobY = Math.sin(t * 2.4) * 0.008
      const sw = Math.sin(t * 4.2) * 0.34
      p.legLX = -0.82 + sw
      p.legRX = -0.82 - sw
      p.armLX = -0.26 + Math.sin(t * 2.1) * 0.06
      p.armRX = -0.26 - Math.sin(t * 2.1) * 0.06
      break
    }
    case 'recharge_nap': {
      p.bobY = -0.018 + Math.sin(t * 1.4) * 0.014
      p.torsoPitch = 0.1 + Math.sin(t * 1.4) * 0.03
      p.armLX = 0.08
      p.armRX = 0.08
      break
    }
    case 'stroll_lounge': {
      const s = Math.sin(t * 4.8)
      p.bobY = Math.abs(s) * 0.022
      p.torsoPitch = 0.04
      p.legLX = s * 0.28
      p.legRX = -s * 0.28
      p.armLX = -s * 0.24
      p.armRX = s * 0.24
      break
    }
    default: {
      p.bobY = Math.sin(t * 2.2) * 0.014
      p.armLX = Math.sin(t * 2.2) * 0.06
      p.armRX = -Math.sin(t * 2.2) * 0.06
      p.accBob = Math.sin(t * 2.2 + 0.6) * 0.01
      break
    }
  }
  return p
}

function pivotRot(pivot: Vec3, rx: number, ry: number, rz: number, tx = 0, ty = 0, tz = 0): Mat4 {
  let m = mat4Translate(pivot[0] + tx, pivot[1] + ty, pivot[2] + tz)
  if (ry) m = mat4Mul(m, mat4RotateY(ry))
  if (rz) m = mat4Mul(m, mat4RotateZ(rz))
  if (rx) m = mat4Mul(m, mat4RotateX(rx))
  return mat4Mul(m, mat4Translate(-pivot[0], -pivot[1], -pivot[2]))
}

const effortRings = (ctxPercent: number) => (ctxPercent > 60 ? 3 : 2)

function drawGround(renderer: DrawSink, o: FigureDraw) {
  const { x, z, baseY, scale, ringColor, mine, hovered, time, action } = o
  const sofa = !!ringColor && (action === 'bench_swing' || (baseY > 0.13 && baseY < 0.34))
  // Sized to the robots' stance (feet ~0.3 apart), not the old vinyl figures' wide bases.
  const sh = (sofa ? 0.6 : 0.62) * scale
  const shY = sofa ? Math.max(baseY + 0.011, 0.303) : baseY + 0.011
  renderer.add(
    'plane',
    TRS(x, shY, z, 0, sh, 1, sh * 0.92),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    sofa ? 0.26 : 0.34,
    0,
    false,
  )
  if (ringColor) {
    const r = (sofa ? (mine ? 0.4 : 0.35) : mine ? 0.5 : 0.44) * scale
    const y = sofa ? Math.max(baseY, 0.285) + 0.02 : baseY + 0.018
    const h = (sofa ? 0.32 : 0.55) * scale
    renderer.add(
      'thinTorus',
      TRS(x, y, sofa ? z - 0.04 : z, 0, r, h, r),
      [0.95, 0.95, 0.95],
      MAT.EMISSIVE,
      ringColor,
      1,
      0,
      false,
    )
  }
  if (hovered) {
    const r = 0.58 * scale * (1.0 + Math.sin(time * 4.6) * 0.055)
    renderer.add(
      'thinTorus',
      TRS(x, baseY + 0.028, z, 0, r, 0.5 * scale, r),
      [1, 1, 1],
      MAT.EMISSIVE,
      [0.9, 1.35, 1.9],
      0.65,
      0,
      false,
    )
  }
}

/** Stand-in while the figurine's GLB downloads: a neutral capsule with a face plate. */
function drawPlaceholder(renderer: DrawSink, o: FigureDraw) {
  const { x, z, baseY, ry, scale, time, phase } = o
  const bob = Math.sin((time + phase) * 2.2) * 0.012
  const root = mat4Mul(
    mat4Translate(x, baseY + bob, z),
    mat4Mul(mat4RotateY(ry), mat4Scale(scale, scale, scale)),
  )
  const at = (tx: number, ty: number, tz: number, sx: number, sy: number, sz: number) =>
    mat4Mul(root, mat4Mul(mat4Translate(tx, ty, tz), mat4Scale(sx, sy, sz)))
  renderer.add('pillBox', at(0, 0.5, 0, 0.62, 0.78, 0.5), [0.86, 0.86, 0.88], MAT.VINYL_MATTE)
  renderer.add(
    'softBox',
    at(0, 0.6, 0.24, 0.42, 0.22, 0.04),
    [0.08, 0.09, 0.11],
    MAT.OBSIDIAN,
    [0, 0, 0],
    1,
    0,
    false,
  )
}

export function drawFigure(renderer: DrawSink, model: GlbModel | null, o: FigureDraw) {
  drawGround(renderer, o)
  if (!model) {
    drawPlaceholder(renderer, o)
    return
  }
  const { x, baseY, z, ry, scale, action, subagents, ctxPercent, time, lod } = o
  const t = time + o.phase
  const ceramicCol: Vec3 = [0.94, 0.93, 0.9]
  const p = computePose(action, t)

  const groundLift = -model.bounds.minY
  const root = mat4Mul(
    mat4Translate(x + p.jitterX, baseY + p.sittingOffset + groundLift * scale, z + p.jitterZ),
    mat4Mul(mat4RotateY(ry), mat4Scale(scale, scale, scale)),
  )
  const pivots = model.slotPivots
  const bodyAnim = pivotRot(pivots.Body ?? [0, 0.42, 0], p.torsoPitch, p.torsoYaw, p.torsoRoll, 0, p.bobY, 0)
  const armRPivot = pivots.Arm_R ?? [0.36, 0.56, 0]
  const bothLegs = !!(pivots.Leg_L && pivots.Leg_R)
  const slotMatrices: Record<Slot, Mat4> = {
    Body: mat4Mul(root, bodyAnim),
    Arm_L: mat4Mul(root, mat4Mul(bodyAnim, pivotRot(pivots.Arm_L ?? [-0.36, 0.56, 0], p.armLX, 0, p.armLZ))),
    Arm_R: mat4Mul(root, mat4Mul(bodyAnim, pivotRot(armRPivot, p.armRX, 0, p.armRZ))),
    Leg_L: mat4Mul(
      root,
      pivotRot(
        pivots.Leg_L ?? [-0.14, 0.26, 0],
        bothLegs ? p.legLX : 0,
        0,
        0,
        0,
        bothLegs ? p.bobY * 0.25 : 0,
        0,
      ),
    ),
    Leg_R: mat4Mul(root, pivotRot(pivots.Leg_R ?? [0.14, 0.26, 0], p.legRX, 0, 0, 0, p.bobY * 0.25, 0)),
    Accessory: mat4Mul(
      root,
      mat4Mul(bodyAnim, pivotRot(pivots.Accessory ?? [0, 0.92, 0], 0, p.accSpin, 0, 0, p.accBob, 0)),
    ),
  }
  const row = renderer.figureRow(FIGURE_SLOTS.map((slot) => slotMatrices[slot]))
  for (const body of model.bodies) {
    const castShadow = body.cast === 'always' || (body.cast === 'high' && lod !== 'low')
    renderer.add(body.mesh, IDENTITY, [1, 1, 1], MAT.FIGURINE, [0, 0, 0], 1, row, castShadow)
  }
  for (const part of model.parts) {
    const m = part.mat
    const shadow = m.alpha >= 0.98 && m.matType !== MAT.EMISSIVE
    const castShadow = lod === 'low' ? shadow && part.slot === 'Body' && !m.isEyeOrGlow : shadow
    renderer.add(part.mesh, slotMatrices[part.slot], m.color, m.matType, m.emissive, m.alpha, 0, castShadow)
  }

  const topY = Math.max(0.88, model.bounds.maxY + groundLift)
  const upper = mat4Mul(slotMatrices.Body, mat4Translate(0, topY - 0.34, 0))

  if (lod === 'low') {
    if (action === 'approval_raise' || action === 'question_ask' || action === 'workspace_confirm') {
      const bp = 0.72 + 0.28 * Math.sin(t * 5.2)
      const em = action === 'approval_raise' ? [2.35 * bp, 1.25 * bp, 0.16] : [2.25 * bp, 1.48 * bp, 0.24]
      renderer.add(
        'thinTorus',
        mat4Mul(upper, mat4Mul(mat4Translate(0, 0.44, 0), mat4Scale(0.32, 0.32, 0.32))),
        [1, 0.88, 0.45],
        MAT.EMISSIVE,
        em,
        0.72,
        0,
        false,
      )
      renderer.add(
        'octa',
        mat4Mul(upper, mat4Mul(mat4Translate(0, 0.46, 0), mat4Scale(0.11, 0.11, 0.11))),
        [1, 0.86, 0.36],
        MAT.EMISSIVE,
        em,
        0.9,
        0,
        false,
      )
    } else if (action === 'error_spark' || action === 'auth_expired') {
      renderer.add(
        'octa',
        mat4Mul(upper, mat4Mul(mat4Translate(0, 0.48, 0), mat4Scale(0.2, 0.2, 0.2))),
        [1, 0.28, 0.22],
        MAT.EMISSIVE,
        [2.85, 0.25, 0.2],
        0.95,
        0,
        false,
      )
    }
    return
  }

  if (action === 'approval_raise') {
    const bp = 0.72 + 0.28 * Math.sin(t * 5.8)
    const wave = (t * 0.65) % 1.0
    const badgeY = 0.44 + Math.sin(t * 3.6) * 0.025
    const ambEm = [2.35 * bp, 1.25 * bp, 0.16]
    renderer.add(
      'octa',
      mat4Mul(
        upper,
        mat4Mul(mat4Translate(0, badgeY, 0), mat4Mul(mat4RotateY(t * 1.6), mat4Scale(0.095, 0.115, 0.095))),
      ),
      [1, 0.85, 0.32],
      MAT.EMISSIVE,
      ambEm,
      0.92,
      0,
      false,
    )
    const haloR = 0.26 + wave * 0.16
    renderer.add(
      'thinTorus',
      mat4Mul(upper, mat4Mul(mat4Translate(0, badgeY - 0.01, 0), mat4Scale(haloR, haloR, haloR))),
      [1, 0.86, 0.36],
      MAT.EMISSIVE,
      ambEm,
      (1.0 - wave) * 0.64,
      0,
      false,
    )
  } else if (action === 'thinking') {
    const ringN = effortRings(ctxPercent)
    for (let r = 0; r < ringN; r++) {
      const rr = 0.22 + r * 0.11
      const yOff = 0.4 + r * 0.08 + Math.sin(t * 2.5 + r) * 0.02
      const tilt = r % 2 === 0 ? 0.2 : -0.2
      const spin = t * (1.4 + r * 0.55) * (r % 2 === 0 ? 1 : -1)
      const m = mat4Mul(
        upper,
        mat4Mul(
          mat4Translate(0, yOff, 0),
          mat4Mul(mat4RotateY(spin), mat4Mul(mat4RotateX(tilt), mat4Scale(rr, rr, rr))),
        ),
      )
      renderer.add(
        'thinTorus',
        m,
        [0.75, 0.78, 1.0],
        MAT.EMISSIVE,
        [0.55, 0.72, 2.3],
        0.66 - r * 0.1,
        0,
        false,
      )
    }
  } else if (action === 'question_ask' || action === 'workspace_confirm') {
    const bp = 0.75 + 0.25 * Math.sin(t * 4.2)
    const wave = (t * 0.55) % 1.0
    const qY = 0.44 + Math.sin(t * 3.0) * 0.025
    const qEm = [2.25 * bp, 1.48 * bp, 0.24]
    renderer.add(
      'thinTorus',
      mat4Mul(upper, mat4Mul(mat4Translate(0, qY, 0), mat4Scale(0.26, 0.26, 0.26))),
      [1.0, 0.9, 0.48],
      MAT.EMISSIVE,
      qEm,
      0.62,
      0,
      false,
    )
    renderer.add(
      'thinTorus',
      mat4Mul(
        upper,
        mat4Mul(
          mat4Translate(0, qY, 0),
          mat4Scale(0.28 + wave * 0.14, 0.28 + wave * 0.14, 0.28 + wave * 0.14),
        ),
      ),
      [1.0, 0.9, 0.48],
      MAT.EMISSIVE,
      qEm,
      (1.0 - wave) * 0.5,
      0,
      false,
    )
    renderer.add(
      'sphere',
      mat4Mul(upper, mat4Mul(mat4Translate(0, qY + 0.02, 0), mat4Scale(0.075, 0.075, 0.075))),
      [1.0, 0.92, 0.54],
      MAT.EMISSIVE,
      qEm,
      0.92,
      0,
      false,
    )
  } else if (action === 'error_spark') {
    for (let s = 0; s < 5; s++) {
      const life = (t * 2.8 + s * 0.2) % 1.0
      const ang = s * 1.256 + t * 3.2
      const rad = 0.25 + life * 0.36
      const sy = 0.38 + life * 0.42
      const sz = (1.0 - life) * 0.11
      renderer.add(
        'octa',
        mat4Mul(
          upper,
          mat4Mul(mat4Translate(Math.cos(ang) * rad, sy, Math.sin(ang) * rad), mat4Scale(sz, sz, sz)),
        ),
        [1.0, 0.45, 0.15],
        MAT.EMISSIVE,
        [3.2, 1.05 - life * 0.7, 0.15],
        1.0 - life * 0.6,
        0,
        false,
      )
    }
  } else if (action === 'celebrate_done') {
    for (let s = 0; s < 4; s++) {
      const life = (t * 1.6 + s * 0.25) % 1.0
      const ang = s * 1.57 + t * 2.0
      const rad = 0.32 + Math.sin(life * Math.PI) * 0.18
      const sy = 0.32 + life * 0.62
      const sz = (1.0 - life * 0.7) * 0.095
      renderer.add(
        'octa',
        mat4Mul(
          upper,
          mat4Mul(
            mat4Translate(Math.cos(ang) * rad, sy, Math.sin(ang) * rad),
            mat4Mul(mat4RotateY(t * 4.0), mat4Scale(sz, sz, sz)),
          ),
        ),
        [0.3, 1.0, 0.6],
        MAT.EMISSIVE,
        [0.2, 2.5, 1.0],
        1.0 - life * 0.7,
        0,
        false,
      )
    }
  } else if (action === 'sip_coffee') {
    const mugAnchor = mat4Mul(
      slotMatrices.Arm_R,
      mat4Translate(armRPivot[0] + 0.08, armRPivot[1] - 0.18, armRPivot[2] + 0.24),
    )
    renderer.add(
      'cyl',
      mat4Mul(mugAnchor, mat4Scale(0.17, 0.18, 0.17)),
      ceramicCol,
      MAT.CERAMIC_GLAZE,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'cyl',
      mat4Mul(mugAnchor, mat4Mul(mat4Translate(0, 0.088, 0), mat4Scale(0.13, 0.015, 0.13))),
      [0.22, 0.11, 0.05],
      MAT.OBSIDIAN,
      [0, 0, 0],
      1,
      0,
      false,
    )
    const [mx, my, mz] = originOf(mugAnchor)
    const sAir = airAt(mx, mz, time)
    for (let st = 0; st < 2; st++) {
      const sLife = (t * 0.75 + st * 0.5) % 1.0
      const sScale = (0.048 + sLife * 0.062) * scale
      const driftZ = (0.03 + sAir.z * 4.4) * sLife * sLife * scale
      const driftX = (Math.sin(t * 2.8 + st * 1.6) * 0.02 + sAir.x * 3.5 * sLife) * scale
      const sy = my + (0.09 + sLife * 0.24) * scale
      renderer.add(
        'sphere',
        TRS(mx + driftX, sy, mz + driftZ, 0, sScale, sScale * 0.85, sScale),
        [1.0, 0.99, 0.97],
        MAT.GLASS,
        [0.22, 0.2, 0.18],
        Math.sin(sLife * Math.PI) * 0.5,
        0,
        false,
      )
    }
  } else if (action === 'recharge_nap') {
    for (let zIdx = 0; zIdx < 2; zIdx++) {
      const life = (t * 0.55 + zIdx * 0.5) % 1.0
      const sz = 0.055 + life * 0.04
      renderer.add(
        'bevelBox',
        mat4Mul(
          upper,
          mat4Mul(
            mat4Translate(0.22 + life * 0.18, 0.36 + life * 0.4, 0.12),
            mat4Mul(mat4RotateZ(0.25), mat4Scale(sz * 1.4, sz * 0.65, sz * 0.4)),
          ),
        ),
        [0.5, 1.0, 0.85],
        MAT.EMISSIVE,
        [0.25, 1.75, 1.15],
        (1.0 - life) * 0.78,
        0,
        false,
      )
    }
  } else if (action === 'context_compact') {
    const comp = 0.5 + 0.5 * Math.sin(t * 3.4)
    const tubeH = 0.66 - comp * 0.32
    const fillRatio = Math.max(0.2, Math.min(1, ctxPercent / 100))
    const tubeEm = ctxPercent > 75 ? [2.2, 1.15, 0.18] : [0.18, 1.55, 2.55]
    renderer.add(
      'cyl',
      mat4Mul(upper, mat4Mul(mat4Translate(0, 0.05, 0.46), mat4Scale(0.3, tubeH, 0.3))),
      [0.75, 0.92, 1.0],
      MAT.GLASS,
      [0.12, 0.65, 1.1],
      0.34,
      0,
      false,
    )
    renderer.add(
      'cyl',
      mat4Mul(
        upper,
        mat4Mul(
          mat4Translate(0, 0.05 - tubeH * (1 - fillRatio) * 0.5, 0.46),
          mat4Scale(0.22, tubeH * fillRatio, 0.22),
        ),
      ),
      [1, 1, 1],
      MAT.EMISSIVE,
      tubeEm,
      0.85,
      0,
      false,
    )
  }

  // Orbiting quad-drones for subagent_swarm (lowered to topY + 0.08 with soft ring opacity to stay clear of 2D chips & screens)
  const droneCount = action === 'subagent_swarm' ? Math.max(2, subagents) : subagents
  if (droneCount > 0) {
    const count = Math.min(4, droneCount)
    renderer.add(
      'thinTorus',
      TRS(x, baseY + (topY + 0.08) * scale, z, 0, 1.26 * scale, 0.32 * scale, 1.14 * scale),
      [0.45, 0.92, 1.0],
      MAT.EMISSIVE,
      [0.14, 1.05, 1.85],
      0.22,
      0,
      false,
    )
    for (let d = 0; d < count; d++) {
      const ang = time * 2.4 + (d * Math.PI * 2) / count
      const rx = 0.64 + (d % 2) * 0.1
      const rz = 0.56 + (d % 2) * 0.09
      const dy = topY + 0.08 + Math.sin(time * 3.5 + d * 1.7) * 0.05
      const dx = x + Math.cos(ang) * rx * scale
      const dz = z + Math.sin(ang) * rz * scale
      renderer.add(
        'bevelBox',
        TRS(dx, baseY + dy * scale, dz, -ang, 0.18 * scale, 0.055 * scale, 0.18 * scale),
        [0.85, 0.92, 1.0],
        MAT.ALUMINUM,
        [0.16, 1.1, 1.95],
        1,
        0,
        false,
      )
    }
  }
}
