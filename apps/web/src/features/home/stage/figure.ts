import { chestPaths, type FigureKind, LOOKS, type Look } from './looks'
import { drawWear } from './wear'

/*
 * The stage's characters, the IP 2.0 matte gumdrop (docs/brand/ip-v2): a body in the character's colour with its mark
 * on the chest, dot eyes and a small smile, stubby arms ending in white mitten gloves, two white oval feet, and what
 * it wears (`wear.ts`). Everything is vector, drawn around the body's bottom centre (y grows down), so it stays sharp
 * at any size and every part can move on its own.
 */

export type { FigureKind } from './looks'
export type Face = 'smile' | 'happy' | 'focus' | 'o' | 'sleep'

const INK = '#10203a'
const WHITE = '#fff'
const OFFLINE_BODY = '#8e9aab'

const marks = new Map<FigureKind, Path2D[]>()
function markOf(kind: FigureKind): Path2D[] {
  let m = marks.get(kind)
  if (!m) {
    m = chestPaths(kind).map((d) => new Path2D(d))
    marks.set(kind, m)
  }
  return m
}

/** The flat body colour, also the stage's tint for it. */
export const bodyColor = (kind: FigureKind) => LOOKS[kind].body

function gradient(ctx: CanvasRenderingContext2D, h: number, [from, to]: [string, string]) {
  const g = ctx.createLinearGradient(0, -h, 0, 0)
  g.addColorStop(0.3, from)
  g.addColorStop(1, to)
  return g
}

/** Gumdrop outline: a flat rounded base, sides swelling up into a soft dome. */
function body(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.beginPath()
  ctx.moveTo(-0.4 * w, 0)
  ctx.lineTo(0.4 * w, 0)
  ctx.quadraticCurveTo(0.5 * w, 0, 0.5 * w, -0.14 * h)
  ctx.bezierCurveTo(0.52 * w, -0.6 * h, 0.36 * w, -h, 0, -h)
  ctx.bezierCurveTo(-0.36 * w, -h, -0.52 * w, -0.6 * h, -0.5 * w, -0.14 * h)
  ctx.quadraticCurveTo(-0.5 * w, 0, -0.4 * w, 0)
  ctx.closePath()
}

const shades = new WeakMap<CanvasRenderingContext2D, Map<number, CanvasGradient>>()
/** A soft shade toward the right flank, cached per size (sizes are rounded to the pixel). */
function shade(ctx: CanvasRenderingContext2D, w: number, h: number) {
  let byCtx = shades.get(ctx)
  if (!byCtx) {
    byCtx = new Map()
    shades.set(ctx, byCtx)
  }
  const key = Math.round(w)
  let g = byCtx.get(key)
  if (!g) {
    g = ctx.createLinearGradient(-0.1 * w, -0.6 * h, 0.55 * w, -0.2 * h)
    g.addColorStop(0, 'rgba(16,32,58,0)')
    g.addColorStop(1, 'rgba(16,32,58,.12)')
    byCtx.set(key, g)
  }
  return g
}

function glove(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, side: number) {
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.arc(x - side * r * 0.72, y - r * 0.45, r * 0.42, 0, Math.PI * 2)
  ctx.fill()
  ctx.stroke()
}

export interface FigurePose {
  size: number
  kind: FigureKind
  offline: boolean
  face: Face
  /** 0..1: how shut the eyes are this frame (blinking). */
  blink: number
  /** Glove centres in body widths from the body's bottom centre: left x, y, right x, y. */
  hands: [number, number, number, number]
  /** Feet stepping while it works, in body widths. */
  step: number
  /** Where the eyes look, -1..1 on each axis. */
  look: [number, number]
  /** Outline that keeps a dark body apart from a dark stage. */
  rim: string
  /** Seconds, for the parts that float (0 under reduced motion). */
  time: number
  /** How far the whole figure leans, in radians: a compass needle stays pointing up. */
  tilt: number
}

/** A glove reaching in front of the body (to a cheek, say): its forearm is drawn over the body from the edge. */
const inFront = (x: number, y: number) => Math.abs(x) < 0.44 && y < -0.38

export function drawFigure(ctx: CanvasRenderingContext2D, p: FigurePose) {
  const w = p.size
  const h = w * 1.02
  const look = LOOKS[p.kind]
  const fill = p.offline ? OFFLINE_BODY : look.body
  const [lx, ly, rx, ry] = p.hands

  const hands = [
    [lx, ly, -1],
    [rx, ry, 1],
  ] as const
  // Arms: body-coloured stubs from the shoulders to the gloves, behind the body.
  ctx.strokeStyle = fill
  ctx.lineCap = 'round'
  ctx.lineWidth = w * 0.17
  for (const [hx, hy, side] of hands) {
    if (inFront(hx, hy)) continue
    ctx.beginPath()
    ctx.moveTo(side * 0.38 * w, -0.46 * h)
    ctx.lineTo(hx * w, hy * w)
    ctx.stroke()
  }

  drawWear(ctx, look.wear, 'back', w, h, p.time, p.tilt)
  body(ctx, w, h)
  ctx.fillStyle = look.gradient && !p.offline ? gradient(ctx, h, look.gradient) : fill
  ctx.fill()
  ctx.strokeStyle = p.rim
  ctx.lineWidth = 1
  ctx.stroke()
  // Soft volume: a shade on the right flank and a highlight on the crown, kept inside the outline.
  ctx.save()
  ctx.clip()
  ctx.fillStyle = shade(ctx, w, h)
  ctx.fillRect(-w, -h * 1.1, w * 2, h * 1.2)
  ctx.restore()

  drawWear(ctx, look.wear, 'over', w, h, p.time, p.tilt)
  // The agent's mark on the chest.
  const m = (0.38 * w) / 24
  ctx.save()
  ctx.translate(-12 * m, -0.34 * h - 12 * m)
  ctx.scale(m, m)
  ctx.fillStyle = WHITE
  for (const path of markOf(p.kind)) ctx.fill(path, 'evenodd')
  ctx.restore()

  drawFace(ctx, w, h, p.face, p.blink, p.look, look)
  drawWear(ctx, look.wear, 'front', w, h, p.time, p.tilt)

  // A forearm reaching in front, from the body's edge, outlined so it reads against the body.
  for (const [hx, hy, side] of hands) {
    if (!inFront(hx, hy)) continue
    ctx.beginPath()
    ctx.moveTo(side * 0.46 * w, -0.36 * w)
    ctx.lineTo(hx * w, hy * w)
    ctx.lineWidth = w * 0.17
    ctx.strokeStyle = 'rgba(16,32,58,.18)'
    ctx.stroke()
    ctx.lineWidth = w * 0.14
    ctx.strokeStyle = fill
    ctx.stroke()
  }

  // Feet in front of the body's base, as in the concept art.
  ctx.fillStyle = WHITE
  ctx.strokeStyle = 'rgba(16,32,58,.1)'
  ctx.lineWidth = Math.max(0.6, w * 0.015)
  for (const [fx, fy] of [
    [-0.2, p.step],
    [0.2, -p.step],
  ] as const) {
    ctx.beginPath()
    ctx.ellipse(fx * w, w * (0.02 + fy), w * 0.17, w * 0.085, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
  }

  ctx.fillStyle = WHITE
  ctx.strokeStyle = 'rgba(16,32,58,.12)'
  ctx.lineWidth = Math.max(0.6, w * 0.015)
  glove(ctx, lx * w, ly * w, w * 0.11, -1)
  glove(ctx, rx * w, ry * w, w * 0.11, 1)
}

function drawFace(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  face: Face,
  blink: number,
  look: [number, number],
  who: Look,
) {
  if (who.plate) {
    ctx.beginPath()
    ctx.roundRect(-0.33 * w, -0.86 * h, 0.66 * w, 0.3 * h, 0.13 * w)
    ctx.fillStyle = who.plate.fill
    ctx.fill()
  }
  // The whole face turns a little toward what it looks at; the eyes travel further than the mouth.
  ctx.save()
  ctx.translate(look[0] * 0.04 * w, look[1] * 0.035 * h)
  const ey = -0.72 * h
  const ex = 0.15 * w
  const r = 0.042 * w
  const ink = who.plate?.ink ?? who.ink ?? INK
  if (who.cheeks && face !== 'sleep') {
    ctx.fillStyle = 'rgba(255,128,150,.55)'
    for (const s of [-1, 1]) {
      ctx.beginPath()
      ctx.ellipse(s * 0.27 * w, -0.66 * h, 0.06 * w, 0.04 * w, 0, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.fillStyle = ink
  ctx.strokeStyle = ink
  ctx.lineCap = 'round'
  ctx.lineWidth = Math.max(1, w * 0.03)
  const arcEyes = (down: boolean) => {
    for (const s of [-1, 1]) {
      ctx.beginPath()
      if (down) ctx.arc(s * ex, ey - r * 0.6, r * 1.2, 0.15 * Math.PI, 0.85 * Math.PI)
      else ctx.arc(s * ex, ey + r * 0.8, r * 1.2, 1.15 * Math.PI, 1.85 * Math.PI)
      ctx.stroke()
    }
  }
  if (face === 'sleep') arcEyes(true)
  else if (face === 'happy') arcEyes(false)
  else
    for (const s of [-1, 1]) {
      ctx.beginPath()
      ctx.ellipse(s * ex, ey, r, r * Math.max(0.12, 1 - blink), 0, 0, Math.PI * 2)
      ctx.fill()
    }
  const brow = face === 'focus' ? 'stern' : who.brow
  if (brow)
    for (const s of [-1, 1]) {
      // Stern brows slope down to the nose; worried ones up.
      const k = brow === 'stern' ? 1 : -1
      ctx.beginPath()
      ctx.moveTo(s * (ex + r * 1.6), ey - r * (2.15 + 0.45 * k))
      ctx.lineTo(s * (ex - r * 0.8), ey - r * (2.15 - 0.45 * k))
      ctx.stroke()
    }
  const my = -0.63 * h
  ctx.beginPath()
  if (who.mouth === 'beak') {
    ctx.moveTo(-0.06 * w, my - r * 1.2)
    ctx.lineTo(0.06 * w, my - r * 1.2)
    ctx.lineTo(0, my + r * 0.4)
    ctx.closePath()
    ctx.fillStyle = '#f5a524'
    ctx.fill()
  } else if (who.mouth === 'wavy' && face === 'smile') {
    ctx.moveTo(-0.06 * w, my - r * 0.5)
    ctx.quadraticCurveTo(-0.03 * w, my - r * 1.4, 0, my - r * 0.5)
    ctx.quadraticCurveTo(0.03 * w, my + r * 0.4, 0.06 * w, my - r * 0.5)
    ctx.stroke()
  } else if (face === 'o' || face === 'sleep') {
    ctx.ellipse(0, my + r * 0.3, r * 0.55, r * 0.7, 0, 0, Math.PI * 2)
    ctx.fill()
  } else if (face === 'happy') {
    ctx.moveTo(-0.06 * w, my - r * 0.3)
    ctx.quadraticCurveTo(0, my + r * 2.2, 0.06 * w, my - r * 0.3)
    ctx.closePath()
    ctx.fill()
  } else {
    ctx.arc(0, my - r * 0.9, 0.055 * w, 0.2 * Math.PI, 0.8 * Math.PI)
    ctx.stroke()
  }
  ctx.restore()
}

/** An empty place waiting for a first bot: the same figure in a dashed outline, asleep. */
export function drawGhostFigure(ctx: CanvasRenderingContext2D, size: number, line: string) {
  const w = size
  const h = w * 1.02
  ctx.lineWidth = 1.2
  ctx.setLineDash([3, 3])
  ctx.strokeStyle = line
  ctx.lineCap = 'round'
  for (const s of [-1, 1]) {
    ctx.beginPath()
    ctx.ellipse(s * 0.2 * w, w * 0.02, w * 0.17, w * 0.085, 0, 0, Math.PI * 2)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(s * 0.7 * w, -0.32 * w, w * 0.11, 0, Math.PI * 2)
    ctx.stroke()
  }
  body(ctx, w, h)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.lineWidth = 1.3
  for (const s of [-1, 1]) {
    ctx.beginPath()
    ctx.arc(s * 0.15 * w, -0.74 * h, 0.05 * w, 0.15 * Math.PI, 0.85 * Math.PI)
    ctx.stroke()
  }
}
