import type { WearKey } from './looks'

/*
 * What the IP 2.0 characters wear, drawn around the body's bottom centre (y grows down) in body widths `w` and
 * heights `h`. Matte and flat like the master art: solid fills, a faint outline so white parts hold on a light stage,
 * no glossy highlights. `t` is seconds (0 under reduced motion) for the few parts that float.
 */

type Ctx = CanvasRenderingContext2D
type Draw = (ctx: Ctx, w: number, h: number, t: number, tilt: number) => void

const WHITE = '#fff'
const EDGE = 'rgba(16,32,58,.14)'

function line(ctx: Ctx, w: number, k = 0.022) {
  ctx.lineWidth = Math.max(0.6, w * k)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
}

function fillEdge(ctx: Ctx, fill: string, w: number) {
  ctx.fillStyle = fill
  ctx.fill()
  ctx.strokeStyle = EDGE
  line(ctx, w, 0.016)
  ctx.stroke()
}

const circle = (ctx: Ctx, x: number, y: number, r: number) => {
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
}

const round = (ctx: Ctx, x: number, y: number, rw: number, rh: number, r: number) => {
  ctx.beginPath()
  ctx.roundRect(x - rw / 2, y - rh / 2, rw, rh, r)
}

function star(ctx: Ctx, x: number, y: number, r: number) {
  const k = r * 0.28
  ctx.beginPath()
  ctx.moveTo(x, y - r)
  ctx.quadraticCurveTo(x + k, y - k, x + r, y)
  ctx.quadraticCurveTo(x + k, y + k, x, y + r)
  ctx.quadraticCurveTo(x - k, y + k, x - r, y)
  ctx.quadraticCurveTo(x - k, y - k, x, y - r)
  ctx.closePath()
}

/** A round white badge with a small picture on it, worn on the chest beside the mark. */
function badge(ctx: Ctx, w: number, h: number, picture: (x: number, y: number, r: number) => void) {
  const x = 0.25 * w
  const y = -0.52 * h
  const r = 0.09 * w
  circle(ctx, x, y, r)
  fillEdge(ctx, WHITE, w)
  picture(x, y, r)
}

function band(ctx: Ctx, w: number, h: number, fill: string, y = -0.5 * h) {
  round(ctx, 0, y, 0.98 * w, 0.13 * h, 0.065 * h)
  fillEdge(ctx, fill, w)
}

function cloud(ctx: Ctx, x: number, y: number, r: number) {
  ctx.beginPath()
  ctx.arc(x - r, y, r * 0.75, 0, Math.PI * 2)
  ctx.arc(x, y - r * 0.35, r, 0, Math.PI * 2)
  ctx.arc(x + r, y, r * 0.75, 0, Math.PI * 2)
}

const DRAW: Record<WearKey, Draw> = {
  led(ctx, w, h, t) {
    const p = 0.72 + 0.28 * Math.sin(t * 3.4)
    ctx.save()
    ctx.globalAlpha *= p
    circle(ctx, 0.24 * w, -0.62 * h, 0.056 * w)
    ctx.fillStyle = 'rgba(74,222,128,.28)'
    ctx.fill()
    circle(ctx, 0.24 * w, -0.62 * h, 0.032 * w)
    ctx.fillStyle = '#4ade80'
    ctx.fill()
    ctx.restore()
  },
  statusDot(ctx, w, h, t) {
    const p = 0.72 + 0.28 * Math.sin(t * 3.1)
    const y = -1.0 * h + Math.sin(t * 2.2) * 0.015 * h
    ctx.save()
    ctx.globalAlpha *= p
    circle(ctx, 0.35 * w, y, 0.075 * w)
    ctx.fillStyle = 'rgba(94,234,212,.25)'
    ctx.fill()
    circle(ctx, 0.35 * w, y, 0.044 * w)
    ctx.fillStyle = '#5eead4'
    ctx.fill()
    circle(ctx, 0.338 * w, y - 0.015 * h, 0.015 * w)
    ctx.fillStyle = '#d8fff9'
    ctx.fill()
    ctx.restore()
  },
  tuft(ctx, w, h, t) {
    ctx.save()
    ctx.translate(0, -0.94 * h)
    ctx.rotate(Math.sin(t * 2.6) * 0.06)
    ctx.translate(0, 0.94 * h)
    ctx.beginPath()
    ctx.moveTo(-0.15 * w, -0.94 * h)
    ctx.quadraticCurveTo(-0.18 * w, -1.08 * h, -0.07 * w, -1.06 * h)
    ctx.quadraticCurveTo(0, -1.17 * h, 0.08 * w, -1.06 * h)
    ctx.quadraticCurveTo(0.18 * w, -1.08 * h, 0.15 * w, -0.94 * h)
    ctx.closePath()
    ctx.fillStyle = '#f59a32'
    ctx.fill()
    ctx.strokeStyle = 'rgba(16,32,58,.1)'
    line(ctx, w, 0.014)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(-0.06 * w, -0.97 * h)
    ctx.quadraticCurveTo(0, -1.11 * h, 0.06 * w, -0.97 * h)
    ctx.closePath()
    ctx.fillStyle = 'rgba(255,190,98,.75)'
    ctx.fill()
    ctx.restore()
  },
  earPods(ctx, w, h) {
    for (const s of [-1, 1]) {
      round(ctx, s * 0.47 * w, -0.73 * h, 0.12 * w, 0.23 * w, 0.06 * w)
      fillEdge(ctx, '#cbc2ff', w)
      round(ctx, s * 0.47 * w, -0.73 * h, 0.048 * w, 0.125 * w, 0.024 * w)
      ctx.fillStyle = '#8f7eff'
      ctx.fill()
      circle(ctx, s * 0.47 * w, -0.77 * h, 0.016 * w)
      ctx.fillStyle = '#5eead4'
      ctx.fill()
    }
  },
  sparkles(ctx, w, h, t) {
    const k = 0.84 + 0.16 * Math.sin(t * 3.1)
    const f = Math.sin(t * 2.0) * 0.018 * h
    ctx.fillStyle = '#7ea9ff'
    star(ctx, 0.47 * w, -1.04 * h + f, 0.11 * w * k)
    ctx.fill()
    ctx.fillStyle = '#dce9ff'
    star(ctx, 0.47 * w, -1.04 * h + f, 0.055 * w * k)
    ctx.fill()
    ctx.fillStyle = '#9bbdff'
    star(ctx, 0.6 * w, -0.87 * h - f * 0.7, 0.058 * w * (2 - k))
    ctx.fill()
  },
  hood(ctx, w, h) {
    // A thick matte hood round the head, the teal face nestled inside its soft inner shadow.
    ctx.beginPath()
    ctx.moveTo(-0.52 * w, -0.42 * h)
    ctx.bezierCurveTo(-0.6 * w, -0.92 * h, -0.34 * w, -1.12 * h, 0, -1.12 * h)
    ctx.bezierCurveTo(0.34 * w, -1.12 * h, 0.6 * w, -0.92 * h, 0.52 * w, -0.42 * h)
    ctx.quadraticCurveTo(0, -0.52 * h, -0.52 * w, -0.42 * h)
    ctx.closePath()
    ctx.fillStyle = '#f5f7fb'
    ctx.fill()
    ctx.strokeStyle = '#c7d2e2'
    line(ctx, w, 0.026)
    ctx.stroke()
    ctx.beginPath()
    ctx.ellipse(0, -0.71 * h, 0.37 * w, 0.255 * h, 0, 0, Math.PI * 2)
    ctx.strokeStyle = '#dce4f0'
    line(ctx, w, 0.052)
    ctx.stroke()
    ctx.fillStyle = '#33b4a6'
    ctx.fill()
    // Inner top cast shadow inside hood opening
    ctx.save()
    ctx.beginPath()
    ctx.ellipse(0, -0.71 * h, 0.37 * w, 0.255 * h, 0, 0, Math.PI * 2)
    ctx.clip()
    ctx.beginPath()
    ctx.ellipse(0, -0.87 * h, 0.39 * w, 0.14 * h, 0, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(16,32,58,.14)'
    ctx.fill()
    ctx.restore()
    // Drawstrings hang either side of the chest mark, never across it.
    for (const s of [-1, 1]) {
      ctx.beginPath()
      ctx.moveTo(s * 0.25 * w, -0.47 * h)
      ctx.quadraticCurveTo(s * 0.27 * w, -0.42 * h, s * 0.27 * w, -0.36 * h)
      ctx.strokeStyle = WHITE
      line(ctx, w, 0.028)
      ctx.stroke()
      ctx.beginPath()
      ctx.ellipse(s * 0.27 * w, -0.35 * h, 0.028 * w, 0.034 * w, 0, 0, Math.PI * 2)
      ctx.fillStyle = '#6c4dff'
      ctx.fill()
    }
  },
  cube(ctx, w, h, t) {
    const up = Math.abs(Math.sin(t * Math.PI * 1.1)) * 0.09 * h
    const x = 0.58 * w
    const y = -0.88 * h - up
    const sz = 0.19 * w
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(Math.sin(t * 2.2) * 0.08)
    round(ctx, 0.012 * w, 0.016 * w, sz, sz, 0.04 * w)
    ctx.fillStyle = 'rgba(16,32,58,.12)'
    ctx.fill()
    round(ctx, 0, 0, sz, sz, 0.04 * w)
    ctx.fillStyle = WHITE
    ctx.fill()
    ctx.strokeStyle = '#7b8798'
    line(ctx, w, 0.022)
    ctx.stroke()
    ctx.fillStyle = '#10203a'
    for (const s of [-1, 1]) {
      circle(ctx, s * 0.034 * w, -0.01 * w, 0.015 * w)
      ctx.fill()
    }
    ctx.beginPath()
    ctx.moveTo(-0.022 * w, 0.025 * w)
    ctx.quadraticCurveTo(0, 0.045 * w, 0.022 * w, 0.025 * w)
    ctx.strokeStyle = '#10203a'
    line(ctx, w, 0.013)
    ctx.stroke()
    ctx.restore()
  },
  wave(ctx, w, h, t) {
    ctx.beginPath()
    ctx.moveTo(-0.34 * w, -0.89 * h)
    ctx.quadraticCurveTo(-0.08 * w, -1.17 * h, 0.35 * w, -0.94 * h)
    ctx.quadraticCurveTo(0.22 * w, -0.9 * h, 0.11 * w, -0.97 * h)
    ctx.quadraticCurveTo(-0.06 * w, -0.86 * h, -0.34 * w, -0.89 * h)
    ctx.closePath()
    ctx.fillStyle = '#7fc3ff'
    ctx.fill()
    ctx.beginPath()
    ctx.moveTo(-0.22 * w, -0.94 * h)
    ctx.quadraticCurveTo(-0.02 * w, -1.08 * h, 0.22 * w, -0.98 * h)
    ctx.strokeStyle = '#d5eeff'
    line(ctx, w, 0.022)
    ctx.stroke()
    const f = Math.sin(t * 2.2) * 0.024 * h
    ctx.fillStyle = 'rgba(186,225,255,.35)'
    ctx.strokeStyle = '#7fc3ff'
    line(ctx, w, 0.02)
    circle(ctx, 0.43 * w, -1.03 * h + f, 0.036 * w)
    ctx.fill()
    ctx.stroke()
    circle(ctx, 0.51 * w, -1.14 * h - f, 0.05 * w)
    ctx.fill()
    ctx.stroke()
  },
  halo(ctx, w, h, t) {
    const y = -1.12 * h + Math.sin(t * 2.2) * 0.025 * h
    const a = -0.22 + Math.sin(t * 1.4) * 0.05
    ctx.beginPath()
    ctx.ellipse(0, y, 0.27 * w, 0.075 * w, a, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(185,168,255,.32)'
    line(ctx, w, 0.082)
    ctx.stroke()
    ctx.strokeStyle = '#b9a8ff'
    line(ctx, w, 0.044)
    ctx.stroke()
    ctx.strokeStyle = '#e5dcff'
    line(ctx, w, 0.016)
    ctx.stroke()
  },
  crown(ctx, w, h, t) {
    ctx.save()
    ctx.translate(0, -0.94 * h)
    ctx.rotate(Math.sin(t * 2.0) * 0.04)
    ctx.translate(0, 0.94 * h)
    ctx.beginPath()
    ctx.moveTo(-0.22 * w, -0.93 * h)
    ctx.lineTo(-0.2 * w, -1.12 * h)
    ctx.quadraticCurveTo(-0.18 * w, -1.14 * h, -0.14 * w, -1.1 * h)
    ctx.lineTo(-0.07 * w, -1.01 * h)
    ctx.lineTo(0, -1.17 * h)
    ctx.lineTo(0.07 * w, -1.01 * h)
    ctx.lineTo(0.14 * w, -1.1 * h)
    ctx.quadraticCurveTo(0.18 * w, -1.14 * h, 0.2 * w, -1.12 * h)
    ctx.lineTo(0.22 * w, -0.93 * h)
    ctx.closePath()
    ctx.fillStyle = '#95c4ff'
    ctx.strokeStyle = '#6aa5f5'
    line(ctx, w, 0.018)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#dcebff'
    for (const [px, py, pr] of [
      [-0.19, -1.13, 0.022],
      [0, -1.18, 0.026],
      [0.19, -1.13, 0.022],
    ] as const) {
      circle(ctx, px * w, py * h, pr * w)
      ctx.fill()
    }
    ctx.restore()
  },
  moon(ctx, w, h, t) {
    const x = 0.35 * w
    const y = -1.01 * h + Math.sin(t * 1.9) * 0.02 * h
    const r = 0.115 * w
    circle(ctx, x - 0.01 * w, y, r * 1.28)
    ctx.fillStyle = 'rgba(255,201,60,.16)'
    ctx.fill()
    ctx.save()
    circle(ctx, x, y, r)
    ctx.clip()
    ctx.beginPath()
    ctx.rect(x - r, y - r, r * 2, r * 2)
    ctx.arc(x + r * 0.45, y - r * 0.35, r * 0.82, 0, Math.PI * 2)
    ctx.fillStyle = '#ffc93c'
    ctx.fill('evenodd')
    ctx.restore()
    ctx.fillStyle = '#ffe89e'
    star(ctx, x + 0.08 * w, y - 0.06 * w, 0.036 * w * (0.85 + 0.15 * Math.sin(t * 3.4)))
    ctx.fill()
  },
  feathers(ctx, w, h, t) {
    const wag = Math.sin(t * 3.2) * 0.06
    ctx.fillStyle = WHITE
    ctx.strokeStyle = 'rgba(16,32,58,.24)'
    line(ctx, w, 0.015)
    for (const [x, y, a] of [
      [-0.075, -1.02, -0.48 - wag],
      [0, -1.07, wag * 0.5],
      [0.075, -1.02, 0.48 + wag],
    ] as const) {
      ctx.beginPath()
      ctx.ellipse(x * w, y * h, 0.036 * w, 0.092 * w, a, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
    }
  },
  goggles(ctx, w, h) {
    ctx.strokeStyle = '#3c95cc'
    line(ctx, w, 0.052)
    ctx.beginPath()
    ctx.moveTo(-0.42 * w, -0.88 * h)
    ctx.quadraticCurveTo(0, -0.99 * h, 0.42 * w, -0.88 * h)
    ctx.stroke()
    for (const s of [-1, 1]) {
      circle(ctx, s * 0.14 * w, -0.93 * h, 0.102 * w)
      ctx.fillStyle = '#b9e6ff'
      ctx.fill()
      ctx.strokeStyle = '#469fd6'
      line(ctx, w, 0.036)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(s * 0.14 * w - 0.045 * w, -0.96 * h)
      ctx.lineTo(s * 0.14 * w + 0.025 * w, -0.905 * h)
      ctx.strokeStyle = 'rgba(255,255,255,.72)'
      line(ctx, w, 0.02)
      ctx.stroke()
    }
  },
  scarf(ctx, w, h, t) {
    const fl = Math.sin(t * 3.5) * 0.03 * h
    ctx.beginPath()
    ctx.moveTo(0.3 * w, -0.49 * h)
    ctx.quadraticCurveTo(0.5 * w, -0.47 * h + fl * 0.5, 0.62 * w, -0.39 * h + fl)
    ctx.lineTo(0.54 * w, -0.37 * h + fl * 0.8)
    ctx.lineTo(0.56 * w, -0.32 * h + fl)
    ctx.quadraticCurveTo(0.44 * w, -0.39 * h + fl * 0.4, 0.28 * w, -0.41 * h)
    ctx.closePath()
    fillEdge(ctx, '#5eb2e6', w)
    band(ctx, w, h, '#7cc8f2', -0.49 * h)
    round(ctx, 0.28 * w, -0.49 * h, 0.11 * w, 0.135 * h, 0.045 * w)
    fillEdge(ctx, '#65b8ea', w)
  },
  orb(ctx, w, h, t) {
    const y = -1.14 * h + Math.sin(t * 2.5) * 0.025 * h
    const pulse = 0.92 + 0.08 * Math.sin(t * 2.5)
    circle(ctx, 0, y, 0.155 * w * pulse)
    ctx.fillStyle = 'rgba(255,178,36,.16)'
    ctx.fill()
    circle(ctx, 0, y, 0.115 * w)
    ctx.fillStyle = 'rgba(255,178,36,.28)'
    ctx.fill()
    circle(ctx, 0, y, 0.08 * w)
    ctx.fillStyle = '#ffb224'
    ctx.fill()
    circle(ctx, -0.024 * w, y - 0.024 * w, 0.026 * w)
    ctx.fillStyle = 'rgba(255,228,156,.82)'
    ctx.fill()
  },
  cloudScarf(ctx, w, h, t) {
    const fl = Math.sin(t * 1.8) * 0.022 * h
    ctx.beginPath()
    ctx.moveTo(-0.31 * w, -0.49 * h)
    ctx.quadraticCurveTo(-0.54 * w, -0.46 * h + fl * 0.5, -0.62 * w, -0.36 * h + fl)
    ctx.lineTo(-0.48 * w, -0.34 * h + fl * 0.8)
    ctx.quadraticCurveTo(-0.43 * w, -0.41 * h + fl * 0.3, -0.27 * w, -0.42 * h)
    ctx.closePath()
    fillEdge(ctx, '#9fa9ff', w)
    band(ctx, w, h, '#b5beff', -0.49 * h)
    ctx.fillStyle = WHITE
    for (const x of [-0.25, 0.03, 0.28]) {
      cloud(ctx, x * w, -0.49 * h, 0.044 * w)
      ctx.fill()
    }
  },
  thought(ctx, w, h, t) {
    const f = Math.sin(t * 1.4) * 0.02 * h
    ctx.fillStyle = WHITE
    ctx.strokeStyle = '#7a8bff'
    line(ctx, w, 0.024)
    for (const [x, y, r] of [
      [0.28, -1.01, 0.026],
      [0.35, -1.08, 0.036],
    ] as const) {
      circle(ctx, x * w, y * h + f, r * w)
      ctx.fill()
      ctx.stroke()
    }
    cloud(ctx, 0.45 * w, -1.17 * h + f, 0.068 * w)
    ctx.fill()
    ctx.stroke()
  },
  braces(ctx, w, h, t) {
    const spread = Math.sin(t * 2.8) * 0.014 * w
    for (const s of [-1, 1]) {
      const x = s * (0.54 * w + spread)
      const k = -s * 0.072 * w
      ctx.beginPath()
      ctx.moveTo(x + k, -0.92 * h)
      ctx.quadraticCurveTo(x, -0.92 * h, x, -0.85 * h)
      ctx.lineTo(x, -0.79 * h)
      ctx.quadraticCurveTo(x, -0.75 * h, x - k * 0.72, -0.75 * h)
      ctx.quadraticCurveTo(x, -0.75 * h, x, -0.71 * h)
      ctx.lineTo(x, -0.65 * h)
      ctx.quadraticCurveTo(x, -0.58 * h, x + k, -0.58 * h)
      ctx.strokeStyle = '#4d5768'
      line(ctx, w, 0.082)
      ctx.stroke()
      ctx.strokeStyle = WHITE
      line(ctx, w, 0.048)
      ctx.stroke()
    }
  },
  headphones(ctx, w, h) {
    const OUTLINE = 'rgba(16,32,58,.24)'
    ctx.beginPath()
    ctx.ellipse(0, -0.72 * h, 0.5 * w, 0.4 * h, 0, Math.PI, Math.PI * 2)
    ctx.strokeStyle = OUTLINE
    line(ctx, w, 0.095)
    ctx.stroke()
    ctx.strokeStyle = WHITE
    line(ctx, w, 0.065)
    ctx.stroke()
    for (const s of [-1, 1]) {
      round(ctx, s * 0.5 * w, -0.7 * h, 0.155 * w, 0.265 * w, 0.072 * w)
      ctx.fillStyle = WHITE
      ctx.fill()
      ctx.strokeStyle = OUTLINE
      line(ctx, w, 0.02)
      ctx.stroke()
      round(ctx, s * 0.45 * w, -0.7 * h, 0.055 * w, 0.19 * w, 0.028 * w)
      ctx.fillStyle = '#d8dfe9'
      ctx.fill()
    }
  },
  flame(ctx, w, h, t) {
    const flick = 0.94 + 0.06 * Math.sin(t * 5.2)
    badge(ctx, w, h, (x, y, r) => {
      ctx.save()
      ctx.translate(x, y + r * 0.2)
      ctx.scale(1, flick)
      ctx.translate(-x, -(y + r * 0.2))
      ctx.beginPath()
      ctx.moveTo(x, y - r * 0.72)
      ctx.quadraticCurveTo(x + r * 0.65, y - r * 0.05, x + r * 0.36, y + r * 0.52)
      ctx.quadraticCurveTo(x, y + r * 0.8, x - r * 0.36, y + r * 0.52)
      ctx.quadraticCurveTo(x - r * 0.62, y, x, y - r * 0.72)
      ctx.fillStyle = '#ff6a2a'
      ctx.fill()
      ctx.beginPath()
      ctx.moveTo(x, y - r * 0.24)
      ctx.quadraticCurveTo(x + r * 0.3, y + r * 0.15, x, y + r * 0.52)
      ctx.quadraticCurveTo(x - r * 0.3, y + r * 0.15, x, y - r * 0.24)
      ctx.fillStyle = '#ffd25a'
      ctx.fill()
      ctx.restore()
    })
  },
  sprout(ctx, w, h, t) {
    const sway = Math.sin(t * 3.0) * 0.08
    ctx.strokeStyle = '#2f8a1f'
    line(ctx, w, 0.03)
    ctx.beginPath()
    ctx.moveTo(0, -0.96 * h)
    ctx.lineTo(0, -1.04 * h)
    ctx.stroke()
    line(ctx, w, 0.02)
    for (const [a, len] of [
      [-0.84 + sway * 0.6, 0.125],
      [sway, 0.138],
      [0.84 + sway * 0.6, 0.125],
    ] as const) {
      ctx.save()
      ctx.translate(0, -1.01 * h)
      ctx.rotate(a)
      const tipY = -len * 1.9 * w
      const midY = -len * 0.95 * w
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.bezierCurveTo(-0.08 * w, midY, -0.045 * w, tipY + 0.04 * w, 0, tipY)
      ctx.bezierCurveTo(0.045 * w, tipY + 0.04 * w, 0.08 * w, midY, 0, 0)
      ctx.closePath()
      ctx.fillStyle = '#6be34a'
      ctx.fill()
      ctx.stroke()
      ctx.restore()
    }
  },
  sakura(ctx, w, h, t) {
    const x = -0.24 * w
    const y = -0.96 * h
    circle(ctx, 0.29 * w, -0.6 * h, 0.014 * w)
    ctx.fillStyle = '#b8456f'
    ctx.fill()
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(Math.sin(t * 1.8) * 0.08)
    ctx.translate(-x, -y)
    ctx.fillStyle = '#77cf62'
    for (const a of [-2.5, 2.55]) {
      ctx.beginPath()
      ctx.ellipse(
        x + Math.cos(a) * 0.095 * w,
        y + Math.sin(a) * 0.065 * w,
        0.048 * w,
        0.024 * w,
        a,
        0,
        Math.PI * 2,
      )
      ctx.fill()
    }
    ctx.fillStyle = '#ffd6e5'
    ctx.strokeStyle = '#f092b8'
    line(ctx, w, 0.012)
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 - Math.PI / 2
      ctx.beginPath()
      ctx.ellipse(
        x + Math.cos(a) * 0.052 * w,
        y + Math.sin(a) * 0.052 * w,
        0.045 * w,
        0.036 * w,
        a,
        0,
        Math.PI * 2,
      )
      ctx.fill()
      ctx.stroke()
    }
    circle(ctx, x, y, 0.026 * w)
    ctx.fillStyle = '#ffc93c'
    ctx.fill()
    circle(ctx, x, y, 0.011 * w)
    ctx.fillStyle = '#fff2b2'
    ctx.fill()
    ctx.restore()
  },
  collar(ctx, w, h) {
    // Delicate Peter Pan scalloped neckline collar hugging beneath the chin with a tiny pastel ribbon knot.
    for (const s of [-1, 1]) {
      ctx.beginPath()
      ctx.moveTo(0, -0.5 * h)
      ctx.bezierCurveTo(s * 0.07 * w, -0.39 * h, s * 0.27 * w, -0.39 * h, s * 0.35 * w, -0.48 * h)
      ctx.quadraticCurveTo(s * 0.18 * w, -0.52 * h, 0, -0.5 * h)
      ctx.closePath()
      fillEdge(ctx, WHITE, w)
    }
    ctx.beginPath()
    ctx.moveTo(-0.06 * w, -0.47 * h)
    ctx.lineTo(0, -0.49 * h)
    ctx.lineTo(0.06 * w, -0.47 * h)
    ctx.strokeStyle = '#f08cb6'
    line(ctx, w, 0.022)
    ctx.stroke()
    circle(ctx, 0, -0.49 * h, 0.03 * w)
    fillEdge(ctx, '#f6a8c6', w)
  },
  clipboard(ctx, w, h) {
    const x = 0.25 * w
    const y = -0.5 * h
    round(ctx, x, y + 0.01 * w, 0.19 * w, 0.23 * w, 0.032 * w)
    ctx.fillStyle = 'rgba(16,32,58,.12)'
    ctx.fill()
    round(ctx, x, y, 0.19 * w, 0.23 * w, 0.032 * w)
    fillEdge(ctx, '#ffd27a', w)
    round(ctx, x, y + 0.012 * w, 0.14 * w, 0.168 * w, 0.018 * w)
    ctx.fillStyle = WHITE
    ctx.fill()
    round(ctx, x, y - 0.098 * w, 0.08 * w, 0.038 * w, 0.016 * w)
    ctx.fillStyle = '#d97b14'
    ctx.fill()
    ctx.strokeStyle = '#2bb673'
    line(ctx, w, 0.02)
    for (const dy of [-0.024, 0.042]) {
      ctx.beginPath()
      ctx.moveTo(x - 0.042 * w, y + dy * w)
      ctx.lineTo(x - 0.02 * w, y + (dy + 0.02) * w)
      ctx.lineTo(x + 0.042 * w, y + (dy - 0.022) * w)
      ctx.stroke()
    }
  },
  glasses(ctx, w, h) {
    ctx.fillStyle = 'rgba(220,250,255,.22)'
    for (const s of [-1, 1]) {
      circle(ctx, s * 0.16 * w, -0.72 * h, 0.112 * w)
      ctx.fill()
    }
    for (const [c, k] of [
      ['#0b6475', 0.056],
      ['#62e2f5', 0.034],
    ] as const) {
      ctx.strokeStyle = c
      line(ctx, w, k)
      for (const s of [-1, 1]) {
        circle(ctx, s * 0.16 * w, -0.72 * h, 0.112 * w)
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.moveTo(-0.048 * w, -0.73 * h)
      ctx.quadraticCurveTo(0, -0.76 * h, 0.048 * w, -0.73 * h)
      ctx.stroke()
    }
  },
  beads(ctx, w, h, t) {
    ctx.strokeStyle = '#9e5f2e'
    line(ctx, w, 0.032)
    ctx.beginPath()
    ctx.moveTo(-0.27 * w, -0.87 * h)
    ctx.lineTo(-0.27 * w, -1.11 * h)
    ctx.lineTo(0.27 * w, -1.11 * h)
    ctx.lineTo(0.27 * w, -0.87 * h)
    ctx.stroke()
    ctx.strokeStyle = '#c9864c'
    line(ctx, w, 0.018)
    ctx.beginPath()
    ctx.moveTo(-0.27 * w, -1.05 * h)
    ctx.lineTo(0.27 * w, -1.05 * h)
    ctx.stroke()
    const shift = Math.sin(t * 2.2) * 0.014 * w
    for (let i = 0; i < 5; i++) {
      const bx = (-0.18 + i * 0.09) * w + (i === 2 ? shift : 0)
      circle(ctx, bx, -1.11 * h, 0.046 * w)
      fillEdge(ctx, i % 2 ? WHITE : '#3fd6ea', w)
    }
  },
  hourglass(ctx, w, h) {
    const x = 0.25 * w
    const y = -0.5 * h
    const a = 0.074 * w
    const b = 0.108 * w
    ctx.beginPath()
    ctx.moveTo(x - a, y - b)
    ctx.lineTo(x + a, y - b)
    ctx.lineTo(x, y)
    ctx.lineTo(x + a, y + b)
    ctx.lineTo(x - a, y + b)
    ctx.lineTo(x, y)
    ctx.closePath()
    fillEdge(ctx, '#e6fff7', w)
    ctx.beginPath()
    ctx.moveTo(x - a * 0.48, y - b * 0.72)
    ctx.lineTo(x + a * 0.48, y - b * 0.72)
    ctx.lineTo(x, y - b * 0.18)
    ctx.fillStyle = '#7be0b2'
    ctx.fill()
    ctx.beginPath()
    ctx.moveTo(x - a * 0.65, y + b)
    ctx.lineTo(x, y + b * 0.36)
    ctx.lineTo(x + a * 0.65, y + b)
    ctx.fillStyle = '#2bb673'
    ctx.fill()
    ctx.fillStyle = '#f7b93e'
    for (const dy of [-b, b]) {
      round(ctx, x, y + dy, a * 2.65, 0.032 * w, 0.015 * w)
      ctx.fill()
    }
  },
  helmet(ctx, w, h) {
    round(ctx, 0, -0.715 * h, 0.75 * w, 0.35 * h, 0.155 * w)
    fillEdge(ctx, '#e8edf5', w)
    for (const s of [-1, 1]) {
      circle(ctx, s * 0.48 * w, -0.715 * h, 0.105 * w)
      fillEdge(ctx, WHITE, w)
      circle(ctx, s * 0.48 * w, -0.715 * h, 0.048 * w)
      ctx.fillStyle = '#56688a'
      ctx.fill()
    }
  },
  antenna(ctx, w, h, t) {
    ctx.strokeStyle = '#9aa6b8'
    line(ctx, w, 0.032)
    ctx.beginPath()
    ctx.moveTo(0, -0.97 * h)
    ctx.lineTo(0, -1.16 * h)
    ctx.stroke()
    const pulse = 0.72 + 0.28 * Math.cos(t * 3.4)
    ctx.save()
    ctx.globalAlpha *= pulse
    circle(ctx, 0, -1.19 * h, 0.102 * w)
    ctx.fillStyle = 'rgba(255,77,77,.24)'
    ctx.fill()
    circle(ctx, 0, -1.19 * h, 0.058 * w)
    ctx.fillStyle = '#ff4d4d'
    ctx.fill()
    circle(ctx, -0.016 * w, -1.208 * h, 0.018 * w)
    ctx.fillStyle = '#ffb5b5'
    ctx.fill()
    ctx.restore()
  },
  bandage(ctx, w, h) {
    ctx.save()
    ctx.translate(0.14 * w, -0.92 * h)
    ctx.rotate(-0.4)
    round(ctx, 0, 0, 0.32 * w, 0.104 * w, 0.052 * w)
    fillEdge(ctx, '#ffc89a', w)
    round(ctx, 0, 0, 0.105 * w, 0.08 * w, 0.016 * w)
    ctx.fillStyle = '#f0a070'
    ctx.fill()
    ctx.restore()
  },
  coil(ctx, w, h) {
    for (const dy of [-0.43, -0.35, -0.27]) {
      ctx.beginPath()
      ctx.ellipse(0, (dy + 0.012) * h, 0.145 * w, 0.036 * w, -0.12, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(16,32,58,.14)'
      line(ctx, w, 0.048)
      ctx.stroke()
      ctx.beginPath()
      ctx.ellipse(0, dy * h, 0.145 * w, 0.036 * w, -0.12, 0, Math.PI * 2)
      ctx.strokeStyle = WHITE
      line(ctx, w, 0.038)
      ctx.stroke()
    }
  },
  compass(ctx, w, h, _t, tilt) {
    const x = 0.02 * w
    const y = -1.14 * h
    const r = 0.108 * w
    ctx.beginPath()
    ctx.moveTo(x - r * 0.48, y + r * 0.78)
    ctx.lineTo(x, y + r * 1.55)
    ctx.lineTo(x + r * 0.48, y + r * 0.78)
    ctx.fillStyle = '#e59a1c'
    ctx.fill()
    circle(ctx, x, y, r)
    fillEdge(ctx, '#f2a623', w)
    circle(ctx, x, y, r * 0.74)
    ctx.fillStyle = WHITE
    ctx.fill()
    // The needle keeps pointing north however the body leans.
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(-tilt)
    for (const [s, c] of [
      [1, '#ef4444'],
      [-1, '#94a3b8'],
    ] as const) {
      ctx.beginPath()
      ctx.moveTo(0, -s * r * 0.62)
      ctx.lineTo(r * 0.19, 0)
      ctx.lineTo(-r * 0.19, 0)
      ctx.fillStyle = c
      ctx.fill()
    }
    circle(ctx, 0, 0, r * 0.14)
    ctx.fillStyle = '#e59a1c'
    ctx.fill()
    ctx.restore()
  },
  heart(ctx, w, h, t) {
    const x = 0.31 * w
    const y = -0.98 * h + Math.sin(t * 2.2) * 0.02 * h
    const s = 0.105 * w * (0.95 + 0.07 * Math.sin(t * 3.6))
    ctx.beginPath()
    ctx.moveTo(x, y + s * 0.8)
    ctx.bezierCurveTo(x - s * 1.3, y - s * 0.1, x - s * 0.6, y - s * 1.1, x, y - s * 0.35)
    ctx.bezierCurveTo(x + s * 0.6, y - s * 1.1, x + s * 1.3, y - s * 0.1, x, y + s * 0.8)
    ctx.closePath()
    ctx.fillStyle = '#fff3f2'
    ctx.fill()
    ctx.strokeStyle = '#e0392b'
    line(ctx, w, 0.032)
    ctx.stroke()
  },
  cycle(ctx, w, h, t) {
    badge(ctx, w, h, (x, y, r) => {
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(t * 0.7)
      ctx.translate(-x, -y)
      ctx.strokeStyle = '#e0392b'
      line(ctx, w, 0.022)
      for (const a of [0, Math.PI]) {
        ctx.beginPath()
        ctx.arc(x, y, r * 0.48, a + 0.3, a + 2.55)
        ctx.stroke()
        const e = a + 2.55
        ctx.beginPath()
        ctx.moveTo(x + Math.cos(e) * r * 0.48, y + Math.sin(e) * r * 0.48)
        ctx.lineTo(x + Math.cos(e - 0.5) * r * 0.74, y + Math.sin(e - 0.5) * r * 0.74)
        ctx.stroke()
      }
      ctx.restore()
    })
  },
}

/** Behind the body (tucked into the head), over the body under the face, or in front of everything but the gloves. */
const LAYER: Partial<Record<WearKey, 'back' | 'over'>> = {
  tuft: 'back',
  crown: 'back',
  feathers: 'back',
  sprout: 'back',
  beads: 'back',
  antenna: 'back',
  compass: 'back',
  hood: 'over',
  helmet: 'over',
  earPods: 'over',
  goggles: 'over',
  scarf: 'over',
  cloudScarf: 'over',
  collar: 'over',
  coil: 'over',
  headphones: 'over',
}

export function drawWear(
  ctx: Ctx,
  wear: readonly WearKey[],
  layer: 'back' | 'over' | 'front',
  w: number,
  h: number,
  t: number,
  tilt = 0,
) {
  for (const k of wear) if ((LAYER[k] ?? 'front') === layer) DRAW[k](ctx, w, h, t, tilt)
}
