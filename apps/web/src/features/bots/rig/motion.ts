import type { MascotAction, MascotMove } from '../../../ui/mascot'
import type { FigureKind } from '../../home/stage/looks'
import { type Spring, snap, spring, step, TUNE } from '../../home/stage/spring'

export type RigKind = FigureKind
export type Action = MascotAction | MascotMove | 'perch' | 'inspect' | 'build' | 'coordinate'
export type Side = -1 | 1
export const sides = [-1, 1] as const
export type Point = { x: number; y: number }
export const mix = (a: number, b: number, t: number) => a + (b - a) * t
const clamp = (v: number) => Math.max(0, Math.min(1, v))
function smooth(t: number) {
  const x = clamp(t)
  return x * x * (3 - 2 * x)
}
function beat(t: number, start: number, hold: number, duration: number) {
  return smooth((t - start) / duration) * (1 - smooth((t - start - duration - hold) / duration))
}

// Equal upper and lower bones. The bend direction is mirrored so the elbows stay outside the paper.
export function solveArm(x: number, y: number, tx: number, ty: number, side: Side, length: number) {
  const dx = tx - x,
    dy = ty - y
  const distance = Math.hypot(dx, dy)
  const reach = Math.min(2 * length, distance)
  const nx = distance ? dx / distance : 0,
    ny = distance ? dy / distance : 1
  const bend = Math.sqrt(Math.max(0, length * length - (reach * reach) / 4)) * side
  const elbow = { x: x + (nx * reach) / 2 + ny * bend, y: y + (ny * reach) / 2 - nx * bend }
  const hand = { x: x + nx * reach, y: y + ny * reach }
  return { shoulder: { x, y }, elbow, hand, angle: Math.atan2(hand.y - elbow.y, hand.x - elbow.x) }
}
export type Arm = ReturnType<typeof solveArm>

type Anatomy = { tempo: number; shoulder: number; height: number; eyeY: number; span: number; hover: boolean }
function anatomy(
  tempo: number,
  shoulder: number,
  height: number,
  eyeY: number,
  span: number,
  hover = false,
): Anatomy {
  return { tempo, shoulder, height, eyeY, span, hover }
}
export const skeleton: Record<RigKind, Anatomy> = {
  gong: anatomy(0.98, 24, 14, -7, 12),
  hammock: anatomy(0.74, 25, 12, -1, 11, true),
  steps: anatomy(1.18, 25, 13, -2, 12),
  claude: anatomy(1.05, 29, 9, -6, 12),
  codex: anatomy(0.87, 30, 10, -5, 14, true),
  gemini: anatomy(0.97, 23, 7, -6, 11, true),
  codebuddy: anatomy(1.16, 26, 11, -4, 12),
  deepseek: anatomy(0.82, 26, 9, -7, 11, true),
  qwen: anatomy(0.68, 24, 16, -20, 14),
  copilot: anatomy(1, 30, 14, 3, 12, true),
  goose: anatomy(0.84, 19, 17, -23, 10),
  antigravity: anatomy(0.93, 24, 10, -18, 10, true),
  opencode: anatomy(0.91, 28, 6, -28, 10),
  kimi: anatomy(1.11, 22, 9, -15, 8),
  pi: anatomy(0.79, 29, 5, -25, 11),
}

// State is local to the character. Angles are radians, time is in seconds, coordinates live in a 120-unit frame.
export class Rig {
  private travel = 0
  private velocity = 0
  private clock = 0
  private age = 0
  private action?: Action
  private book = spring(0)
  private lens = spring(0)
  private keyboard = spring(0)
  private blocks = spring(0)
  private hourglass = spring(0)
  private sign = spring(0)
  private relay = spring(0)
  private joy = spring(0)
  private sleep = spring(0, TUNE.soft)
  private ask = spring(0)
  private worry = spring(0)
  private eyeX = spring(0, TUNE.interactive)
  private eyeY = spring(0, TUNE.interactive)
  private turn = spring(0, TUNE.smooth)
  private tip = spring(0, TUNE.bouncy)
  private habit = spring(0, TUNE.smooth)
  private armLift = spring(0, TUNE.bouncy)
  constructor(
    readonly kind: RigKind,
    private phase = 0,
  ) {}
  step(action: Action, dt: number, still: boolean, gazeX?: number, gazeY?: number) {
    const { kind } = this
    const model = skeleton[kind]
    const changed = action !== this.action
    const initial = this.action === undefined
    if (changed) {
      this.age = 0
      this.action = action
    }
    const elapsed = still ? 0 : Math.min(0.12, Math.max(0, dt))
    const perched = action === 'perch'
    const direction = perched ? 1 : -1
    if (still || this.travel < 0.15 || this.travel > 0.84) this.velocity = direction
    // Integrate the deceleration in seconds so reversing feels identical at 60 and 120 Hz.
    const brake = Math.min(elapsed, Math.abs(direction - this.velocity) / 24)
    const next = this.velocity + Math.sign(direction - this.velocity) * brake * 24
    const distance = (this.velocity + next) * 0.5 * brake + direction * (elapsed - brake)
    this.velocity = next
    this.travel = still ? Number(perched) : clamp(this.travel + distance / 0.76)
    const travel = this.travel
    const grip = smooth((travel - 0.68) / 0.11)
    const crouch = beat(travel, 0, 0, 0.115)
    const launch = beat(travel, 0.14, 0.02, 0.11)
    const glide = beat(travel, 0.18, 0.18, 0.17)
    const dive = beat(travel, 0.45, 0.03, 0.14)
    const catchRim = beat(travel, 0.765, 0.005, 0.065)
    const rebound = beat(travel, 0.895, 0, 0.052)
    const bank = -0.18 * crouch + 0.47 * launch - 0.28 * glide + 0.4 * dive - 0.12 * catchRim
    this.clock += elapsed
    this.age += elapsed
    const t = still ? 0 : (this.clock + this.phase) * model.tempo
    const age = still ? 1.2 : this.age
    const drive = (s: Spring, to: number) => {
      s.to = to
      if (still || initial) snap(s)
      else {
        const n = Math.ceil(elapsed * 120)
        for (let i = 0; i < n; i++) step(s, elapsed / n)
      }
      return s.x
    }
    const sleep = clamp(drive(this.sleep, Number(action === 'sleep')))
    const book = clamp(drive(this.book, Number(action === 'carry')))
    const scan = clamp(drive(this.lens, Number(action === 'inspect')))
    const typing = clamp(drive(this.keyboard, Number(action === 'type')))
    const build = clamp(drive(this.blocks, Number(action === 'build')))
    const relay = clamp(drive(this.relay, Number(action === 'coordinate')))
    const work = clamp(book + scan + typing + build + relay)
    const sweep = still ? 0 : Math.sin(t * 2.8)
    const tap = still ? 0 : Math.sin(t * 15.8) * (1 - beat(t % 3.3, 2.42, 0.24, 0.18))
    const press = still ? 0 : beat(t % 1.8, 0.64, 0.12, 0.29)
    const glance =
      scan * sweep * 0.92 +
      relay * Math.sin(t * 3.2) * 0.88 +
      build * (0.6 - press * 0.9) +
      typing * sweep * 0.4
    const joy = clamp(drive(this.joy, Number(action === 'done' || action === 'hop')))
    const worry = clamp(drive(this.worry, Number(action === 'error')))
    const ask = clamp(drive(this.ask, Number(['ask', 'wait', 'think'].includes(action))))
    const pondering = action === 'think'
    const waiting = clamp(drive(this.hourglass, Number(action === 'wait')))
    const approval = clamp(drive(this.sign, Number(action === 'raise')))
    const idle = clamp(1 - sleep - work - joy - worry - ask)
    const moving = action === 'run' || action === 'walk'
    const stride = moving && !still ? Math.sin(t * (action === 'run' ? 15 : 9)) : 0
    const breath = still ? 0 : Math.sin(t * 2.18 + 0.32 * Math.sin(t * 1.36))
    const drift = still ? 0 : Math.sin(t * 1.64)
    const blinkT = (t + 1.3) % 4.77
    const blink = still
      ? 0
      : beat(blinkT, 2.2, 0.025, 0.092) +
        beat(blinkT, 2.52, 0.01, 0.074) * 0.64 +
        beat(blinkT, 4.32, 0.025, 0.095)
    const habit = drive(this.habit, action === 'idle' && !still ? beat(t % 8.4, 3.1, 0.74, 0.43) : 0)
    const peek = beat(t % 7.8, 2.5, 1.15, 0.48) - beat(t % 7.8, 5.5, 0.75, 0.38)
    const fold = still ? 0 : Math.sin(t * 5.7) * work
    const beatY = still ? 0 : beat(t % 3.6, 1.54, 0.18, 0.33) * work
    const attention = action === 'wait' ? -0.38 : pondering ? -0.86 : 0.45
    const reaches = kind === 'copilot' || kind === 'goose'
    const inspect = kind === 'gong' || kind === 'hammock' || kind === 'kimi' || kind === 'gemini' || reaches
    const lookX = drive(
      this.eyeX,
      (1 - sleep) *
        (1 - joy) *
        mix(
          gazeX ?? (kind === 'gong' ? habit : kind === 'claude' ? -habit : peek * 0.68),
          fold * 0.52 * book + glance,
          work,
        ),
    )
    const lookY = drive(
      this.eyeY,
      (1 - sleep) *
        mix(
          gazeY ?? attention * ask + 0.6 * worry - (inspect ? 0.9 : kind === 'claude' ? 0.45 : 0) * habit,
          0.91 - relay * 0.82 - scan * 0.27,
          work,
        ),
    )
    const turn =
      bank +
      drive(
        this.turn,
        lookX * 0.1 + drift * 0.034 - work * 0.045 - ask * 0.17 + joy * 0.113 + worry * 0.08 - sleep * 0.16,
      )
    const tick = still ? 0 : Math.sin(t * 4.2) * beat(t % 6.5, 0.6, 0.48, 0.28)
    const tip = drive(this.tip, turn * 0.92 + tick * 0.3 + drift * 0.15 + fold * 0.11)
    const waveTime = (t + 0.65) % 7.1
    const salute = action === 'wave' || action === 'raise'
    const greeting = still ? 0 : Math.max(beat(waveTime, 0, 1.12, 0.4), beat(age, -0.3, 0.78, 0.3))
    const wave = (1 - smooth(travel * 2)) * (salute ? 1 : idle * (moving ? 0 : greeting))
    const raise = drive(this.armLift, joy + wave + 0.45 * ask)
    const flick = still ? 0 : Math.max(wave, approval) * Math.sin((action === 'wave' ? age : t) * 9.3)
    const jump = still
      ? 0
      : joy * (beat(age, 0.12, 0.03, 0.24) * 6 - beat(age, 0, 0.015, 0.08) * 3 - beat(age, 0.57, 0, 0.09) * 2)
    const bounce = kind === 'steps' ? habit * Math.abs(Math.sin(t * 6)) * 6 : 0
    const lift =
      bounce + jump + Math.abs(stride) * 4 + (model.hover ? drift * 2.25 : breath * 1.05) * (1 - sleep)
    const bodyY =
      mix(
        1 - lift + sleep * 8 + work * (1.5 + beatY * 1.75) + worry * 4,
        -model.eyeY - (kind === 'copilot' ? 8 : 11) + breath * 1.1 + drift * 0.65,
        grip,
      ) +
      6 * catchRim -
      2 * rebound
    const pitch = lookY * 2.2 + fold * 0.55 + sleep * 4 + beatY * 2
    const stretch =
      1 +
      0.015 * breath +
      0.007 * jump -
      0.19 * sleep -
      0.045 * worry -
      0.17 * crouch +
      0.11 * launch -
      0.06 * glide +
      0.09 * dive -
      0.12 * catchRim +
      0.04 * rebound
    const paperX = fold * 2.8
    const paperY = 24 + fold * 1.1 - beatY * 3
    function arm(side: Side) {
      const right = side === 1
      const sx = model.shoulder * side,
        sy = model.height
      const reach = right ? raise : 0
      const tuck = clamp(worry + sleep)
      let x = side * (model.shoulder + 5 + 2 * drift) + stride * side * 7
      let y = sy + 10 + breath * 1.6 + side * drift * 1.8 + side * stride * 11
      if (right) {
        x = mix(x, 40 + 4 * flick, reach)
        y = mix(y, -12 + flick * 3 + breath * 2, reach)
        x = mix(x, model.shoulder + 3, ask)
        y = mix(y, model.height - 5 + drift * 2, ask)
        x = mix(x, 36, waiting)
        y = mix(y, 20 + drift * 2, waiting)
      }
      if (right && reaches) {
        x = mix(x, kind === 'goose' ? 25 : 34, habit)
        y = mix(y, kind === 'goose' ? -14 : -15, habit)
      }
      if (kind === 'gong' && right) {
        x = mix(x, 39, habit)
        y = mix(y, 5 + 3 * Math.sin(t * 6), habit)
      }
      if (kind === 'hammock' && right) {
        x = mix(x, 13, habit)
        y = mix(y, 14, habit)
      }
      if (kind === 'steps') {
        x = mix(x, side * (31 + bounce), habit)
        y = mix(y, 11 - bounce * 2.5, habit)
      }
      if (kind === 'qwen') {
        x = mix(x, side * 15, habit)
        y = mix(y, 12 + side * 3 * Math.sin(t * 8), habit)
      }
      x = mix(x, side * (10 + sleep * 5), tuck)
      y = mix(y, 23 + sleep * 6, tuck)
      x = mix(x, paperX + side * (21 - 3 * beatY), work)
      y = mix(y, paperY + side * fold * 3.2, work)
      // Blend wrist targets before IK so tools stay attached through a change of task.
      x +=
        side * (typing * (-6 + side * 4 * sweep) + build * 6 + relay * 8) +
        scan * (right ? 4 + 10 * sweep : 0)
      y +=
        typing * (side * 5.8 * tap - 2) -
        build * (right ? 10 * (1 - press) : 1) -
        relay * (16 + side * Math.sin(t * 3.2) * 12) -
        scan * (right ? 10 + 3 * sweep : 0)
      // Invert the torso transform so breathing and head tilts never pull the hands off the rim.
      const palmX = side * 24
      const palmY = 10 - bodyY
      const cos = Math.cos(turn),
        sin = Math.sin(turn)
      x = mix(
        x + side * (6 * glide - 5 * crouch) - 4 * launch,
        (cos * palmX + sin * palmY) * Math.sqrt(stretch),
        grip,
      )
      y = mix(
        y + 6 * launch - 14 * glide - side * 9 * glide - 9 * dive,
        (cos * palmY - sin * palmX) / stretch,
        grip,
      )
      return solveArm(sx, sy, x, y, side, 18)
    }
    return {
      t,
      travel,
      grip,
      habit,
      age,
      work,
      book,
      scan,
      typing,
      build,
      relay,
      waiting,
      approval,
      tap,
      sweep,
      press,
      action,
      joy,
      worry,
      sleep,
      ask,
      lookX,
      lookY,
      turn,
      tip,
      breath,
      drift,
      fold,
      stride,
      wave,
      flick,
      bodyY,
      pitch,
      stretch,
      paperX,
      paperY,
      beatY,
      pondering,
      lid: (1 - sleep) * (1 - blink) * (1 - 0.9 * crouch - 0.72 * catchRim) * (1 - 0.15 * work),
      left: arm(-1),
      right: arm(1),
    }
  }
}
export type Frame = ReturnType<Rig['step']>
