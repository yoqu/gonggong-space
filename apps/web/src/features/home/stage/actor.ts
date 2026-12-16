import { hasRig, moodAction } from '../../bots/agentFigures'
import type { IpMood } from '../../bots/ip2Svg'
import { drawAgent, drawGhostAgent } from '../../bots/rig/draw'
import type { Frame, RigKind } from '../../bots/rig/motion'
import { type Action, Rig } from '../../bots/rig/motion'
import type { FigureKind } from './looks'
import type { Spring } from './spring'

export type ActorState = IpMood

/** A bot or an empty spot in the zero-bot introduction. */
export interface ActorSpec {
  id: string
  /** The selected agent or explicit role. */
  kind: FigureKind
  /** Its brand colour, for the glow and the running ring. */
  tint: string
  state: ActorState
  pickable: boolean
  /** An empty place waiting for a first bot (零 Bot 引导): a dashed outline that lights up when pointed at. */
  ghost?: boolean
}

export type Pose = 'rest' | 'wave' | 'carry' | 'dash' | 'sleep' | 'lean'

export interface Actor {
  spec: ActorSpec
  rig?: Rig
  rigAt?: number
  doneUntil: number
  slot: number
  x: Spring
  y: Spring
  size: Spring
  alpha: Spring
  tilt: Spring
  squash: Spring
  hx: [Spring, Spring]
  hy: [Spring, Spring]
  /** Height above the ground and its velocity: hops are ballistic, landings squash. */
  jy: number
  jv: number
  pose: Pose
  poseUntil: number
  phase: number
  hover: boolean
  /** Sitting on the composer's top edge, above the bot's name, instead of on the stage. */
  perched: boolean
  /** Where its eyes look, -1..1. */
  lookX: Spring
  lookY: Spring
  leaving: boolean
  /** Not drawn before this time (the entrance is staggered). */
  enterAt: number
  dashAt: number
  lit: Spring
}

const paintSize = (a: Actor) => a.size.x * (a.perched ? 1.28 : 1.39)

export function actorBox(a: Actor, t: number) {
  const painted = hasRig(a.spec.kind)
  const size = painted ? paintSize(a) : a.size.x
  const offset = a.perched ? (painted ? 0.13 : 0.34) : painted ? 0 : -0.1
  return {
    id: a.spec.id,
    x: a.x.x,
    y: a.y.x + a.size.x * offset - size * 0.51 - a.jy,
    size,
    shown: t >= a.enterAt && a.alpha.to > 0.05,
  }
}

function actorAction(a: Actor, t: number, focused: boolean, reduced: boolean): Action {
  if (a.spec.ghost) return a.lit.to > 0.5 || a.lit.x > 0.35 ? 'wave' : 'sleep'
  if (a.spec.state !== 'online') return moodAction[a.spec.state]
  if (a.pose === 'carry') return 'carry'
  if (a.pose === 'dash') return 'run'
  if (t < a.doneUntil && !reduced) return 'done'
  if (a.pose === 'wave' || a.hover) return 'wave'
  if (a.perched && focused) return 'ask'
  return 'idle'
}

export function stepRig(
  a: Actor,
  kind: RigKind,
  t: number,
  focused: boolean,
  reduced: boolean,
): { size: number; pose: Frame } {
  const size = paintSize(a)
  a.rig ??= new Rig(kind, a.phase)
  const pose = a.rig.step(
    actorAction(a, t, focused, reduced),
    (t - (a.rigAt ?? t)) / 1000,
    reduced,
    a.lookX.x,
    a.lookY.x,
  )
  a.rigAt = t
  return { size, pose }
}

export function paintRig(ctx: CanvasRenderingContext2D, kind: RigKind, pose: Frame, size: number) {
  ctx.save()
  ctx.translate(0, -size * 0.4)
  drawAgent(ctx, kind, pose, size)
  ctx.restore()
  return size * 0.84
}

export function paintGhostRig(
  ctx: CanvasRenderingContext2D,
  kind: RigKind,
  pose: Frame,
  size: number,
  stroke: string,
) {
  ctx.save()
  ctx.translate(0, -size * 0.4)
  drawGhostAgent(ctx, kind, pose, size, stroke)
  ctx.restore()
}

export function drawRig(
  ctx: CanvasRenderingContext2D,
  a: Actor,
  kind: RigKind,
  t: number,
  focused: boolean,
  reduced: boolean,
) {
  const { size, pose } = stepRig(a, kind, t, focused, reduced)
  return paintRig(ctx, kind, pose, size)
}
