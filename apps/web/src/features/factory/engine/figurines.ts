import { type FigureKind, LOOKS, type Temperament } from '../../home/stage/looks'
import type { FigureStatus } from '../model'
import { airAt } from './decorPlants'
import { FIGURE_SLOTS, type FigurineKey, type GlbModel, type Slot } from './glbLoader'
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
const DEFAULT_TEMPERAMENT: Temperament = {
  idle: 'breathe',
  tempo: 1,
  elasticity: 1,
  restHands: [-0.66, 0.36, 0.66, 0.36],
}

function temperamentOf(figurine?: FigurineKey): Temperament {
  if (!figurine) return DEFAULT_TEMPERAMENT
  const kind = figurine.replace(/^role-/, '') as FigureKind
  return LOOKS[kind]?.temperament ?? DEFAULT_TEMPERAMENT
}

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
  /** Which IP 2.0 figurine is drawn — drives temperament-matched cadence, squash-and-stretch and headpiece follow-through. */
  figurine?: FigurineKey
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
  scaleY: number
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
  accPitch: number
  accRoll: number
  sittingOffset: number
}

function applyCharacterAccent(p: Pose, t: number, rate: number, el: number, figurine?: FigurineKey) {
  if (!figurine) return
  if (figurine === 'role-compass') {
    // True-north compass dial counter-rotates against body sway, matching 2D.
    p.accRoll -= p.torsoRoll * 0.85
  } else if (figurine === 'role-loop') {
    p.accSpin += t * 0.85 * rate
  } else if (figurine === 'role-sentry') {
    p.accSpin += Math.sin(t * 2.1 * rate) * 0.32
  } else if (figurine === 'role-spring') {
    p.accBob += Math.sin(t * 5.2 * rate - 0.5) * 0.016 * el
  } else if (figurine === 'role-invert') {
    p.accRoll += Math.sin(t * 1.45 * rate) * 0.08
  } else if (
    figurine === 'antigravity' ||
    figurine === 'role-gong' ||
    figurine === 'gemini' ||
    figurine === 'pi'
  ) {
    p.accBob += Math.sin(t * 2.4 * rate - 0.75) * 0.02
    p.accSpin += Math.sin(t * 1.1 * rate) * 0.18
  }
}

function computePose(action: FigureAction, t: number, temp: Temperament, figurine?: FigurineKey): Pose {
  const rate = 1 / Math.max(0.7, Math.min(1.45, temp.tempo))
  const el = Math.max(0.5, Math.min(1.45, temp.elasticity))
  const restTilt = (temp.restTilt ?? 0) * 0.55
  const p: Pose = {
    bobY: 0,
    scaleY: 1,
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
    accPitch: 0,
    accRoll: 0,
    sittingOffset: 0,
  }
  switch (action) {
    case 'typing': {
      const b = Math.sin(t * 7.5 * rate)
      p.bobY = b * 0.012
      p.scaleY = 1 - b * 0.018 * el
      p.torsoPitch = 0.085
      p.torsoRoll = restTilt * 0.35 + Math.sin(t * 3.75 * rate) * 0.025
      p.armLX = -0.74 + Math.sin(t * 18.0 * rate) * 0.22
      p.armRX = -0.74 + Math.cos(t * 18.0 * rate) * 0.22
      p.accPitch = Math.sin(t * 7.5 * rate - 0.65) * 0.045
      break
    }
    case 'thinking': {
      const b = Math.sin(t * 2.1 * rate)
      p.bobY = b * 0.018
      p.scaleY = 1 + b * 0.02 * el
      p.torsoRoll = restTilt * 0.5 + Math.sin(t * 1.1 * rate) * 0.075
      p.torsoYaw = Math.sin(t * 0.85 * rate) * 0.14
      p.armRX = -1.25 + Math.sin(t * 1.8 * rate) * 0.06
      p.armRZ = -0.22
      p.armLX = -0.32 + Math.sin(t * 1.3 * rate) * 0.05
      p.accBob = Math.sin(t * 2.5 * rate - 0.5) * 0.026
      p.accRoll = Math.sin(t * 1.1 * rate - 0.55) * 0.06
      break
    }
    case 'reading': {
      p.bobY = Math.sin(t * 2.4 * rate) * 0.01
      p.scaleY = 1 + Math.sin(t * 2.4 * rate) * 0.014 * el
      p.torsoPitch = 0.065
      p.torsoYaw = Math.sin(t * 2.2 * rate) * 0.12
      p.armLX = -0.88
      p.armLZ = 0.16
      p.armRX = -0.88
      p.armRZ = -0.16
      break
    }
    case 'subagent_swarm': {
      const b = Math.sin(t * 5.2 * rate)
      p.bobY = b * 0.016
      p.scaleY = 1 + b * 0.022 * el
      p.torsoPitch = 0.04
      p.armLX = -0.82 + Math.sin(t * 14.0 * rate) * 0.18
      p.armRX = -1.05 + Math.cos(t * 9.0 * rate) * 0.2
      p.accSpin = t * 1.2 * rate
      break
    }
    case 'approval_raise': {
      const b = Math.sin(t * 3.8 * rate)
      p.bobY = b * 0.022
      p.scaleY = 1 + b * 0.028 * el
      p.torsoRoll = -0.06
      p.armRX = -2.25 + Math.sin(t * 5.5 * rate) * 0.15
      p.armRZ = 0.14
      p.armLX = -0.18
      p.accRoll = -0.05 + Math.sin(t * 3.8 * rate - 0.6) * 0.04
      break
    }
    case 'question_ask': {
      const b = Math.sin(t * 3.0 * rate)
      p.bobY = b * 0.018
      p.scaleY = 1 + b * 0.022 * el
      p.torsoRoll = 0.14 + Math.sin(t * 2.0 * rate) * 0.045
      p.armRX = -1.42 + Math.sin(t * 3.5 * rate) * 0.16
      p.armRZ = 0.24
      p.armLX = -0.28
      p.accRoll = 0.08 + Math.sin(t * 2.0 * rate - 0.5) * 0.05
      break
    }
    case 'auth_expired': {
      const b = Math.sin(t * 1.8 * rate)
      p.bobY = -0.03 + b * 0.008
      p.scaleY = 0.965 + b * 0.014 * el
      p.torsoPitch = 0.2
      p.armLX = 0.15
      p.armRX = 0.15
      break
    }
    case 'context_compact': {
      const comp = 0.5 + 0.5 * Math.sin(t * 3.4 * rate)
      p.bobY = -0.022 * comp
      p.scaleY = 1 - comp * 0.065 * el
      p.armLX = -0.95
      p.armLZ = 0.24 + comp * 0.16
      p.armRX = -0.95
      p.armRZ = -(0.24 + comp * 0.16)
      break
    }
    case 'workspace_confirm': {
      const b = Math.sin(t * 2.6 * rate)
      p.bobY = b * 0.012
      p.scaleY = 1 + b * 0.016 * el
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
      p.torsoRoll = Math.sin(t * 24.0) * 0.085
      p.scaleY = 1 - Math.abs(Math.sin(t * 24.0)) * 0.045 * el
      p.armLX = -1.25 + Math.sin(t * 16.0) * 0.24
      p.armLZ = -0.38
      p.armRX = -1.25 + Math.cos(t * 16.0) * 0.24
      p.armRZ = 0.38
      break
    }
    case 'celebrate_done': {
      const ph = Math.sin(t * 6.8 * rate)
      const air = Math.max(0, ph)
      p.bobY = air * 0.15 * Math.min(1.2, 0.86 + 0.22 * el)
      p.scaleY = ph >= 0 ? 1 + air * 0.062 * el : 1 + ph * 0.056 * el
      p.torsoRoll = Math.sin(t * 3.4 * rate) * 0.085
      p.armLX = -2.35 + Math.sin(t * 10.0 * rate) * 0.18
      p.armLZ = -0.2
      p.armRX = -2.35 - Math.sin(t * 10.0 * rate) * 0.18
      p.armRZ = 0.2
      p.accBob = Math.max(0, Math.sin(t * 6.8 * rate - 0.55)) * 0.048
      p.accPitch = -air * 0.08
      break
    }
    case 'walk_to_work': {
      const s = Math.sin(t * 10.5 * rate)
      p.bobY = Math.abs(s) * 0.044
      p.scaleY = 1 + (Math.abs(s) - 0.5) * 0.042 * el
      p.torsoPitch = 0.12
      p.torsoRoll = s * 0.055
      p.legLX = s * 0.46
      p.legRX = -s * 0.46
      p.armLX = -s * 0.42
      p.armRX = s * 0.42
      p.accPitch = -0.05 + Math.cos(t * 10.5 * rate) * 0.045
      break
    }
    case 'sip_coffee': {
      const sipCycle = Math.max(0, Math.sin(t * 1.35 * rate))
      const b = Math.sin(t * 2.0 * rate)
      p.bobY = b * 0.012
      p.scaleY = 1 + b * 0.016 * el
      p.torsoPitch = -sipCycle * 0.08
      p.torsoRoll = restTilt * 0.4
      p.armRX = -0.62 - sipCycle * 0.56
      p.armRZ = -0.16
      p.armLX = -0.12 + Math.sin(t * 1.6 * rate) * 0.05
      break
    }
    case 'chat_wave': {
      const w = Math.sin(t * 6.2 * rate)
      p.bobY = Math.sin(t * 3.2 * rate) * 0.018
      p.scaleY = 1 + Math.sin(t * 3.2 * rate) * 0.024 * el
      p.torsoPitch = Math.sin(t * 2.8 * rate) * 0.06
      p.torsoRoll = -0.075 - w * 0.032
      p.armRX = -2.05 + w * 0.24
      p.armRZ = 0.22 + w * 0.14
      p.armLX = -0.22 + Math.sin(t * 2.5 * rate) * 0.08
      p.accRoll = -0.04 - Math.sin(t * 6.2 * rate - 0.6) * 0.045
      break
    }
    case 'bench_swing': {
      p.sittingOffset = 0.0
      const b = Math.sin(t * 2.4 * rate)
      p.bobY = b * 0.009
      p.scaleY = 1 + b * 0.016 * el
      p.torsoRoll = restTilt * 0.5
      const sw = Math.sin(t * 4.2 * rate) * 0.34
      p.legLX = -0.82 + sw
      p.legRX = -0.82 - sw
      p.armLX = -0.26 + Math.sin(t * 2.1 * rate) * 0.06
      p.armRX = -0.26 - Math.sin(t * 2.1 * rate) * 0.06
      break
    }
    case 'recharge_nap': {
      const b = Math.sin(t * 1.4 * rate)
      p.bobY = -0.018 + b * 0.014
      p.scaleY = 0.975 + b * 0.032 * el
      p.torsoPitch = 0.1 + b * 0.03
      p.armLX = 0.08
      p.armRX = 0.08
      break
    }
    case 'stroll_lounge': {
      const s = Math.sin(t * 4.8 * rate)
      p.bobY = Math.abs(s) * 0.024
      p.scaleY = 1 + (Math.abs(s) - 0.5) * 0.03 * el
      p.torsoPitch = 0.04
      p.torsoRoll = restTilt * 0.35 + s * 0.04
      p.legLX = s * 0.28
      p.legRX = -s * 0.28
      p.armLX = -s * 0.24
      p.armRX = s * 0.24
      break
    }
    default: {
      // Temperament-driven idle rhythm matching 2D avatars and homepage stage
      switch (temp.idle) {
        case 'float': {
          const fl = Math.sin(t * 2.1 * rate)
          p.bobY = 0.022 + fl * 0.024
          p.scaleY = 1 + Math.sin(t * 2.1 * rate - 0.5) * 0.018 * el
          p.torsoRoll = restTilt + Math.sin(t * 1.4 * rate) * 0.048
          p.armLX = -0.14 + fl * 0.08
          p.armRX = -0.14 - fl * 0.08
          p.accBob = Math.sin(t * 2.1 * rate - 0.7) * 0.024
          break
        }
        case 'bounce': {
          const b = Math.sin(t * 3.8 * rate)
          p.bobY = Math.max(0, b) * 0.044 * el
          p.scaleY = 1 + (b > 0 ? 0.042 : -0.036) * Math.abs(b) * el
          p.torsoRoll = restTilt + Math.sin(t * 1.9 * rate) * 0.045
          p.armLX = -0.12 + b * 0.14
          p.armRX = -0.12 - b * 0.14
          p.accBob = Math.max(0, Math.sin(t * 3.8 * rate - 0.55)) * 0.026
          p.accPitch = -Math.max(0, b) * 0.05
          break
        }
        case 'sway': {
          const sw = Math.sin(t * 2.1 * rate)
          p.torsoRoll = restTilt + sw * 0.085
          p.bobY = (1 - Math.abs(sw)) * 0.016
          p.scaleY = 1 + Math.cos(t * 4.2 * rate) * 0.018 * el
          p.armLX = sw * 0.1
          p.armRX = -sw * 0.1
          p.accRoll = Math.sin(t * 2.1 * rate - 0.6) * 0.06
          break
        }
        case 'tick': {
          const s = Math.sin(t * 3.2 * rate)
          const snap = Math.sign(s) * Math.abs(s) ** 0.55
          p.torsoYaw = snap * 0.075
          p.bobY = Math.sin(t * 6.4 * rate) * 0.008
          p.scaleY = 1 + Math.sin(t * 6.4 * rate) * 0.012 * el
          p.armLX = -0.08 + snap * 0.05
          p.armRX = -0.08 - snap * 0.05
          break
        }
        case 'scan': {
          p.torsoYaw = Math.sin(t * 1.7 * rate) * 0.16
          p.torsoPitch = -0.02 + Math.sin(t * 3.4 * rate) * 0.025
          p.bobY = Math.sin(t * 2.4 * rate) * 0.01
          p.scaleY = 1 + Math.sin(t * 2.4 * rate) * 0.012 * el
          p.armLX = -0.08
          p.armRX = -0.08
          break
        }
        case 'nod': {
          const n = Math.sin(t * 2.8 * rate)
          p.torsoPitch = 0.02 + Math.max(0, n) * 0.065
          p.torsoRoll = restTilt
          p.bobY = n * 0.014
          p.scaleY = 1 - Math.max(0, n) * 0.02 * el
          p.armLX = -0.1 + n * 0.06
          p.armRX = -0.1 - n * 0.06
          p.accPitch = Math.max(0, Math.sin(t * 2.8 * rate - 0.5)) * 0.05
          break
        }
        default: {
          const b = Math.sin(t * 2.2 * rate)
          p.bobY = b * 0.015
          p.scaleY = 1 + b * 0.024 * el
          p.torsoRoll = restTilt
          p.armLX = b * 0.06
          p.armRX = -b * 0.06
          p.accBob = Math.sin(t * 2.2 * rate - 0.6) * 0.012
          break
        }
      }
      break
    }
  }
  applyCharacterAccent(p, t, rate, el, figurine)
  return p
}

function pivotScaleY(pivot: Vec3, scaleY: number): Mat4 {
  const sy = Math.max(0.92, Math.min(1.08, scaleY))
  if (Math.abs(sy - 1) < 0.0005) return IDENTITY
  const sxz = 1 / Math.sqrt(sy)
  return mat4Mul(
    mat4Translate(pivot[0], pivot[1], pivot[2]),
    mat4Mul(mat4Scale(sxz, sy, sxz), mat4Translate(-pivot[0], -pivot[1], -pivot[2])),
  )
}

function pivotRot(pivot: Vec3, rx: number, ry: number, rz: number, tx = 0, ty = 0, tz = 0): Mat4 {
  let m = mat4Translate(pivot[0] + tx, pivot[1] + ty, pivot[2] + tz)
  if (ry) m = mat4Mul(m, mat4RotateY(ry))
  if (rz) m = mat4Mul(m, mat4RotateZ(rz))
  if (rx) m = mat4Mul(m, mat4RotateX(rx))
  return mat4Mul(m, mat4Translate(-pivot[0], -pivot[1], -pivot[2]))
}

const effortRings = (ctxPercent: number) => (ctxPercent > 60 ? 3 : 2)

function drawGround(renderer: DrawSink, o: FigureDraw, lift = 0) {
  const { x, z, baseY, scale, ringColor, mine, hovered, time, action } = o
  const sofa = !!ringColor && (action === 'bench_swing' || (baseY > 0.13 && baseY < 0.34))
  const liftScale = 1 / Math.sqrt(1 + Math.max(0, lift) * 2.2)
  const sh = (sofa ? 0.78 : 1.12) * scale * liftScale
  const shY = sofa ? Math.max(baseY + 0.011, 0.303) : baseY + 0.011
  renderer.add(
    'plane',
    TRS(x, shY, z, 0, sh, 1, sh * 0.92),
    [0, 0, 0],
    MAT.SHADOW_BLOB,
    [0, 0, 0],
    (sofa ? 0.26 : 0.34) * liftScale,
    0,
    false,
  )
  if (ringColor) {
    const r = (sofa ? (mine ? 0.44 : 0.39) : mine ? 0.84 : 0.74) * scale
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
    const r = 0.96 * scale * (1.0 + Math.sin(time * 4.6) * 0.055)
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
  if (!model) {
    drawGround(renderer, o)
    drawPlaceholder(renderer, o)
    return
  }
  const { x, baseY, z, ry, scale, action, subagents, ctxPercent, time, lod, figurine } = o
  const t = time + o.phase
  const ceramicCol: Vec3 = [0.94, 0.93, 0.9]
  const p = computePose(action, t, temperamentOf(figurine), figurine)
  drawGround(renderer, o, p.bobY)

  const groundLift = -model.bounds.minY
  const root = mat4Mul(
    mat4Translate(x + p.jitterX, baseY + p.sittingOffset + groundLift * scale, z + p.jitterZ),
    mat4Mul(mat4RotateY(ry), mat4Scale(scale, scale, scale)),
  )
  const pivots = model.slotPivots
  const bodyAnim = mat4Mul(
    pivotRot(pivots.Body ?? [0, 0.42, 0], p.torsoPitch, p.torsoYaw, p.torsoRoll, 0, p.bobY, 0),
    pivotScaleY([0, 0.14, 0], p.scaleY),
  )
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
      mat4Mul(
        bodyAnim,
        pivotRot(pivots.Accessory ?? [0, 0.92, 0], p.accPitch, p.accSpin, p.accRoll, 0, p.accBob, 0),
      ),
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
