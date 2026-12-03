import type { Spring } from './spring'

/** What the entrances move: the springs toward a figure's place and its ballistic hop. */
interface Body {
  x: Spring
  y: Spring
  size: Spring
  alpha: Spring
  jy: number
  jv: number
  enterAt: number
}

/** A summon's light: a ring opening on the ground, a beam above it, both gone by `SUMMON_MS`. */
export interface Summon {
  x: number
  y: number
  tint: string
  at: number
}

export const SUMMON_MS = 900
/** The summoned figure appears in the beam once the ring has opened. */
const SUMMON_DELAY = 160
/** Successive figures running in from far away set off this far apart. */
const APPROACH_STAGGER = 80
const FAR = 0.3
const FALL = 120

const start = (s: Spring, x: number) => {
  s.x = x
  s.v = 0
}

/** Far away, behind the mark: up at the horizon, nearer the middle, small. */
const far = (a: Body, cx: number, horizon: number) => ({
  x: cx + (a.x.to - cx) * 0.45,
  y: horizon,
  size: a.size.to * FAR,
})

/**
 * Set off from the horizon (the `nth` arrival a little after the one before): the springs bring it to its place,
 * growing as it comes, with a hop on the way.
 */
export function approach(a: Body, cx: number, horizon: number, t: number, nth: number) {
  const f = far(a, cx, horizon)
  start(a.x, f.x)
  start(a.y, f.y)
  start(a.size, f.size)
  start(a.alpha, 0)
  a.jy = 0
  a.jv = 300
  a.enterAt = t + APPROACH_STAGGER * nth
}

/** Leaving the stage: it hops away toward the horizon, shrinking and fading. */
export function retreat(a: Body, cx: number, horizon: number) {
  const f = far(a, cx, horizon)
  a.x.to = f.x
  a.y.to = f.y
  a.size.to = f.size
  a.alpha.to = 0
  if (a.jy === 0) a.jv = 260
}

/**
 * Summoned: once the ring has opened it drops into its place from above, small at first, and squashes on landing.
 * Returns when it lands.
 */
export function descend(a: Body, t: number) {
  start(a.x, a.x.to)
  start(a.y, a.y.to)
  start(a.size, a.size.to * 0.4)
  start(a.alpha, 1)
  a.jy = FALL
  a.jv = 0
  a.enterAt = t + SUMMON_DELAY
  return SUMMON_DELAY + 340
}

export function drawSummon(ctx: CanvasRenderingContext2D, s: Summon, size: number, t: number) {
  const p = (t - s.at) / SUMMON_MS
  if (p < 0 || p > 1) return
  const open = Math.min(1, p / 0.18)
  const fade = p < 0.55 ? 1 : 1 - (p - 0.55) / 0.45
  const r = size * (0.5 + 0.5 * open + (p > 0.55 ? (p - 0.55) * 0.9 : 0))
  ctx.save()
  ctx.globalAlpha = fade * 0.9
  ctx.strokeStyle = s.tint
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.ellipse(s.x, s.y, r, r * 0.22, 0, 0, Math.PI * 2)
  ctx.stroke()
  ctx.fillStyle = `${s.tint}1a`
  ctx.fill()
  // A cone of light, narrow up high and widening onto the ring, its edges blurred.
  const h = (FALL + size * 1.4) * open
  const beam = ctx.createLinearGradient(0, s.y, 0, s.y - h)
  beam.addColorStop(0, `${s.tint}59`)
  beam.addColorStop(1, `${s.tint}00`)
  ctx.globalAlpha = fade * (p < 0.5 ? 1 : 0.7)
  ctx.filter = 'blur(5px)'
  ctx.fillStyle = beam
  ctx.beginPath()
  ctx.moveTo(s.x - r * 0.85, s.y)
  ctx.lineTo(s.x - size * 0.18, s.y - h)
  ctx.lineTo(s.x + size * 0.18, s.y - h)
  ctx.lineTo(s.x + r * 0.85, s.y)
  ctx.fill()
  ctx.restore()
}
