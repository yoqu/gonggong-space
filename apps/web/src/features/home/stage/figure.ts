import { brightenHex, deepenHex } from '../../bots/ip2Svg'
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

const shades = new WeakMap<CanvasRenderingContext2D, Map<string, CanvasGradient>>()
/** Cached Velvet Gumdrop 2.0 matte volume gradients (crown skylight + hue-matched flank shade + lower bounce). */
function matteShades(ctx: CanvasRenderingContext2D, w: number, h: number, dark: boolean, baseHex: string) {
  let byCtx = shades.get(ctx)
  if (!byCtx) {
    byCtx = new Map()
    shades.set(ctx, byCtx)
  }
  const key = `${Math.round(w)}:${dark ? 1 : 0}:${baseHex}`
  let flank = byCtx.get(`f:${key}`)
  if (!flank) {
    const shadeColor = dark ? '#0b1426' : deepenHex(baseHex, 0.44)
    flank = ctx.createLinearGradient(-0.36 * w, -0.78 * h, 0.52 * w, -0.04 * h)
    flank.addColorStop(0, `${shadeColor}00`)
    flank.addColorStop(0.6, `${shadeColor}1f`)
    flank.addColorStop(1, `${shadeColor}42`)
    byCtx.set(`f:${key}`, flank)
  }
  let crown = byCtx.get(`c:${key}`)
  if (!crown) {
    crown = ctx.createRadialGradient(-0.18 * w, -0.8 * h, 0, -0.18 * w, -0.8 * h, 0.68 * w)
    crown.addColorStop(0, dark ? 'rgba(210,226,255,.18)' : 'rgba(255,250,245,.28)')
    crown.addColorStop(1, 'rgba(255,255,255,0)')
    byCtx.set(`c:${key}`, crown)
  }
  let bounce = byCtx.get(`b:${key}`)
  if (!bounce) {
    const bounceColor = dark ? '#9fb8ff' : brightenHex(baseHex, 0.42)
    bounce = ctx.createLinearGradient(0, 0, 0, -0.45 * h)
    bounce.addColorStop(0, dark ? `${bounceColor}2e` : `${bounceColor}47`)
    bounce.addColorStop(1, `${bounceColor}00`)
    byCtx.set(`b:${key}`, bounce)
  }
  return { flank, crown, bounce }
}

function isDarkHex(hex: string) {
  const h = hex.replace('#', '')
  if (h.length !== 6) return false
  return (
    0.299 * Number.parseInt(h.slice(0, 2), 16) +
      0.587 * Number.parseInt(h.slice(2, 4), 16) +
      0.114 * Number.parseInt(h.slice(4, 6), 16) <
    88
  )
}

/** Seamless pillowed white mitten glove (stroke both contours first, then fill cleanly with zero seam). */
function glove(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, side: number) {
  const tx = x - side * r * 0.66
  const ty = y - r * 0.42
  const tr = r * 0.45
  ctx.lineWidth = Math.max(1.0, r * 0.32)
  ctx.beginPath()
  ctx.arc(tx, ty, tr, 0, Math.PI * 2)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.stroke()
  ctx.fillStyle = WHITE
  ctx.beginPath()
  ctx.arc(tx, ty, tr, 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = 'rgba(16,32,58,.07)'
  ctx.beginPath()
  ctx.ellipse(x, y + r * 0.38, r * 0.64, r * 0.28, 0, 0, Math.PI * 2)
  ctx.fill()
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
  const armFill = p.offline ? OFFLINE_BODY : look.gradient ? look.gradient[1] : look.body
  const dark = !p.offline && isDarkHex(look.body)
  const [lx, ly, rx, ry] = p.hands

  const hands = [
    [lx, ly, -1],
    [rx, ry, 1],
  ] as const
  // Arms: body-coloured stubs from the shoulders to the gloves, behind the body.
  ctx.strokeStyle = armFill
  ctx.lineCap = 'round'
  ctx.lineWidth = w * 0.17
  for (const [hx, hy, side] of hands) {
    if (inFront(hx, hy)) continue
    ctx.beginPath()
    ctx.moveTo(side * 0.37 * w, -0.46 * h)
    ctx.lineTo(hx * w, hy * w)
    ctx.stroke()
  }

  drawWear(ctx, look.wear, 'back', w, h, p.time, p.tilt)
  body(ctx, w, h)
  ctx.fillStyle = look.gradient && !p.offline ? gradient(ctx, h, look.gradient) : fill
  ctx.fill()
  // Soft 3-layer Velvet Gumdrop volume inside the silhouette: crown skylight, hue-matched flank shade, lower bounce, base AO.
  ctx.save()
  ctx.clip()
  const baseHex = p.offline ? OFFLINE_BODY : look.gradient ? look.gradient[1] : look.body
  const { flank, crown, bounce } = matteShades(ctx, w, h, dark, baseHex)
  ctx.fillStyle = crown
  ctx.fillRect(-w, -h * 1.1, w * 2, h * 1.2)
  ctx.fillStyle = flank
  ctx.fillRect(-w, -h * 1.1, w * 2, h * 1.2)
  ctx.fillStyle = bounce
  ctx.fillRect(-w, -h * 0.45, w * 2, h * 0.5)
  ctx.fillStyle = 'rgba(16,32,58,.08)'
  ctx.beginPath()
  ctx.ellipse(0, 0.02 * h, 0.48 * w, 0.08 * h, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
  body(ctx, w, h)
  ctx.strokeStyle = dark ? 'rgba(255,255,255,.22)' : p.rim
  ctx.lineWidth = 1
  ctx.stroke()

  drawWear(ctx, look.wear, 'over', w, h, p.time, p.tilt)
  // The agent's mark on the chest.
  const m = (0.37 * w) / 24
  const markY = p.kind === 'codebuddy' ? -0.3 * h : p.kind === 'copilot' ? -0.28 * h : -0.34 * h
  ctx.save()
  ctx.translate(-12 * m, markY - 12 * m)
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
    ctx.strokeStyle = armFill
    ctx.stroke()
  }

  // Pillowed feet in front of the body's base, with subtle underside contact shading.
  ctx.strokeStyle = 'rgba(16,32,58,.13)'
  ctx.lineWidth = Math.max(0.6, w * 0.015)
  for (const [fx, fy] of [
    [-0.2, p.step],
    [0.2, -p.step],
  ] as const) {
    const cx = fx * w
    const cy = w * (0.025 + fy)
    ctx.fillStyle = WHITE
    ctx.beginPath()
    ctx.ellipse(cx, cy, w * 0.175, w * 0.088, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = 'rgba(16,32,58,.08)'
    ctx.beginPath()
    ctx.ellipse(cx, cy + w * 0.03, w * 0.125, w * 0.03, 0, 0, Math.PI * 2)
    ctx.fill()
  }

  ctx.strokeStyle = 'rgba(16,32,58,.14)'
  glove(ctx, lx * w, ly * w, w * 0.112, -1)
  glove(ctx, rx * w, ry * w, w * 0.112, 1)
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
    const plateGlow = isDarkHex(who.plate.fill) ? 'rgba(255,255,255,.12)' : 'rgba(255,255,255,.32)'
    ctx.beginPath()
    ctx.roundRect(-0.335 * w, -0.865 * h, 0.67 * w, 0.305 * h, 0.135 * w)
    ctx.fillStyle = who.plate.fill
    ctx.fill()
    ctx.strokeStyle = 'rgba(16,32,58,.15)'
    ctx.lineWidth = Math.max(0.5, w * 0.016)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(-0.18 * w, -0.835 * h)
    ctx.lineTo(0.18 * w, -0.835 * h)
    ctx.strokeStyle = plateGlow
    ctx.lineCap = 'round'
    ctx.stroke()
  }
  // The whole face turns a little toward what it looks at; the eyes travel further than the mouth.
  ctx.save()
  ctx.translate(look[0] * 0.04 * w, look[1] * 0.035 * h)
  const ey = -0.72 * h
  const ex = 0.15 * w
  const r = 0.044 * w
  const ry = 0.05 * w
  const ink = who.plate?.ink ?? who.ink ?? INK
  const darkInk = ink === INK
  if (who.cheeks && face !== 'sleep') {
    for (const s of [-1, 1]) {
      ctx.fillStyle = 'rgba(255,122,148,.24)'
      ctx.beginPath()
      ctx.ellipse(s * 0.265 * w, -0.65 * h, 0.072 * w, 0.048 * w, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = 'rgba(255,122,148,.42)'
      ctx.beginPath()
      ctx.ellipse(s * 0.265 * w, -0.65 * h, 0.048 * w, 0.032 * w, 0, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.fillStyle = ink
  ctx.strokeStyle = ink
  ctx.lineCap = 'round'
  ctx.lineWidth = Math.max(1, w * 0.032)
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
      const openK = Math.max(0.12, 1 - blink)
      ctx.fillStyle = ink
      ctx.beginPath()
      ctx.ellipse(s * ex, ey, r, ry * openK, 0, 0, Math.PI * 2)
      ctx.fill()
      if (darkInk && openK > 0.55) {
        ctx.fillStyle = 'rgba(255,255,255,.78)'
        ctx.beginPath()
        ctx.arc(s * ex - r * 0.28, ey - ry * 0.32, r * 0.27, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  ctx.fillStyle = ink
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
