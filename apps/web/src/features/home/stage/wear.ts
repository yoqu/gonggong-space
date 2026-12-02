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
  led(ctx, w, h) {
    circle(ctx, 0.24 * w, -0.62 * h, 0.03 * w)
    ctx.fillStyle = '#4ade80'
    ctx.fill()
  },
  statusDot(ctx, w, h) {
    circle(ctx, 0.36 * w, -1.0 * h, 0.04 * w)
    ctx.fillStyle = '#5eead4'
    ctx.fill()
  },
  tuft(ctx, w, h) {
    ctx.fillStyle = '#f7a23b'
    for (const [x, y, r] of [
      [-0.1, -0.98, 0.07],
      [0, -1.05, 0.08],
      [0.1, -0.98, 0.07],
    ] as const) {
      circle(ctx, x * w, y * h, r * w)
      ctx.fill()
    }
  },
  earPods(ctx, w, h) {
    for (const s of [-1, 1]) {
      round(ctx, s * 0.47 * w, -0.74 * h, 0.11 * w, 0.22 * w, 0.055 * w)
      fillEdge(ctx, '#cbc2ff', w)
      round(ctx, s * 0.47 * w, -0.74 * h, 0.04 * w, 0.11 * w, 0.02 * w)
      ctx.fillStyle = '#9b8cff'
      ctx.fill()
    }
  },
  sparkles(ctx, w, h, t) {
    const k = 0.85 + 0.15 * Math.sin(t * 3)
    ctx.fillStyle = '#8fb4ff'
    star(ctx, 0.5 * w, -1.06 * h, 0.1 * w * k)
    ctx.fill()
    star(ctx, 0.64 * w, -0.88 * h, 0.05 * w * (2 - k))
    ctx.fill()
  },
  hood(ctx, w, h) {
    // A thick matte hood round the head, the teal face showing through its opening.
    ctx.beginPath()
    ctx.moveTo(-0.52 * w, -0.42 * h)
    ctx.bezierCurveTo(-0.6 * w, -0.92 * h, -0.34 * w, -1.12 * h, 0, -1.12 * h)
    ctx.bezierCurveTo(0.34 * w, -1.12 * h, 0.6 * w, -0.92 * h, 0.52 * w, -0.42 * h)
    ctx.quadraticCurveTo(0, -0.54 * h, -0.52 * w, -0.42 * h)
    ctx.closePath()
    ctx.fillStyle = '#f6f7fa'
    ctx.fill()
    ctx.strokeStyle = '#cbd5e1'
    line(ctx, w, 0.03)
    ctx.stroke()
    ctx.beginPath()
    ctx.ellipse(0, -0.71 * h, 0.37 * w, 0.26 * h, 0, 0, Math.PI * 2)
    ctx.strokeStyle = '#dce3f0'
    line(ctx, w, 0.06)
    ctx.stroke()
    ctx.fillStyle = '#36b6a8'
    ctx.fill()
    // Drawstrings hang either side of the chest mark, never across it.
    for (const s of [-1, 1]) {
      ctx.beginPath()
      ctx.moveTo(s * 0.27 * w, -0.47 * h)
      ctx.lineTo(s * 0.28 * w, -0.37 * h)
      ctx.strokeStyle = WHITE
      line(ctx, w, 0.03)
      ctx.stroke()
      circle(ctx, s * 0.28 * w, -0.36 * h, 0.028 * w)
      ctx.fillStyle = '#6c4dff'
      ctx.fill()
    }
  },
  cube(ctx, w, h, t) {
    const up = Math.abs(Math.sin(t * Math.PI * 1.2)) * 0.1 * h
    const x = 0.62 * w
    const y = -0.86 * h - up
    round(ctx, x, y, 0.17 * w, 0.17 * w, 0.035 * w)
    ctx.fillStyle = WHITE
    ctx.fill()
    ctx.strokeStyle = '#7b8798'
    line(ctx, w, 0.022)
    ctx.stroke()
    ctx.fillStyle = '#10203a'
    for (const s of [-1, 1]) {
      circle(ctx, x + s * 0.03 * w, y - 0.005 * w, 0.014 * w)
      ctx.fill()
    }
  },
  wave(ctx, w, h, t) {
    ctx.beginPath()
    ctx.moveTo(-0.34 * w, -0.9 * h)
    ctx.quadraticCurveTo(-0.1 * w, -1.16 * h, 0.36 * w, -0.94 * h)
    ctx.quadraticCurveTo(0.22 * w, -0.9 * h, 0.12 * w, -0.97 * h)
    ctx.quadraticCurveTo(-0.06 * w, -0.86 * h, -0.34 * w, -0.9 * h)
    ctx.closePath()
    ctx.fillStyle = '#86c8ff'
    ctx.fill()
    ctx.strokeStyle = '#86c8ff'
    line(ctx, w, 0.02)
    const f = Math.sin(t * 2) * 0.02 * h
    circle(ctx, 0.46 * w, -1.06 * h + f, 0.035 * w)
    ctx.stroke()
    circle(ctx, 0.56 * w, -1.18 * h - f, 0.05 * w)
    ctx.stroke()
  },
  halo(ctx, w, h, t) {
    ctx.beginPath()
    ctx.ellipse(0, -1.13 * h + Math.sin(t * 2) * 0.025 * h, 0.26 * w, 0.07 * w, -0.24, 0, Math.PI * 2)
    ctx.strokeStyle = '#b9a8ff'
    line(ctx, w, 0.045)
    ctx.stroke()
  },
  crown(ctx, w, h) {
    ctx.beginPath()
    ctx.moveTo(-0.21 * w, -0.93 * h)
    ctx.lineTo(-0.17 * w, -1.15 * h)
    ctx.lineTo(-0.07 * w, -1.01 * h)
    ctx.lineTo(0, -1.2 * h)
    ctx.lineTo(0.07 * w, -1.01 * h)
    ctx.lineTo(0.17 * w, -1.15 * h)
    ctx.lineTo(0.21 * w, -0.93 * h)
    ctx.closePath()
    ctx.fillStyle = '#9cc8ff'
    ctx.strokeStyle = '#9cc8ff'
    line(ctx, w, 0.03)
    ctx.fill()
    ctx.stroke()
  },
  moon(ctx, w, h) {
    const x = 0.36 * w
    const y = -1.0 * h
    const r = 0.11 * w
    ctx.save()
    circle(ctx, x, y, r)
    ctx.clip()
    ctx.beginPath()
    ctx.rect(x - r, y - r, r * 2, r * 2)
    ctx.arc(x + r * 0.45, y - r * 0.35, r * 0.82, 0, Math.PI * 2)
    ctx.fillStyle = '#ffc93c'
    ctx.fill('evenodd')
    ctx.restore()
  },
  feathers(ctx, w, h) {
    ctx.fillStyle = WHITE
    ctx.strokeStyle = 'rgba(16,32,58,.28)'
    line(ctx, w, 0.016)
    for (const [x, y, a] of [
      [-0.07, -1.03, -0.45],
      [0, -1.07, 0],
      [0.07, -1.03, 0.45],
    ] as const) {
      ctx.beginPath()
      ctx.ellipse(x * w, y * h, 0.032 * w, 0.085 * w, a, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
    }
  },
  goggles(ctx, w, h) {
    ctx.strokeStyle = '#4ea8e0'
    line(ctx, w, 0.05)
    ctx.beginPath()
    ctx.moveTo(-0.4 * w, -0.88 * h)
    ctx.quadraticCurveTo(0, -0.98 * h, 0.4 * w, -0.88 * h)
    ctx.stroke()
    for (const s of [-1, 1]) {
      circle(ctx, s * 0.13 * w, -0.94 * h, 0.095 * w)
      ctx.fillStyle = '#c9ecff'
      ctx.fill()
      line(ctx, w, 0.035)
      ctx.stroke()
    }
  },
  scarf(ctx, w, h) {
    ctx.beginPath()
    ctx.moveTo(0.3 * w, -0.5 * h)
    ctx.quadraticCurveTo(0.5 * w, -0.48 * h, 0.62 * w, -0.4 * h)
    ctx.lineTo(0.52 * w, -0.34 * h)
    ctx.quadraticCurveTo(0.44 * w, -0.4 * h, 0.28 * w, -0.42 * h)
    ctx.closePath()
    fillEdge(ctx, '#6cbcec', w)
    band(ctx, w, h, '#7cc8f2')
  },
  orb(ctx, w, h, t) {
    const y = -1.17 * h + Math.sin(t * 2.5) * 0.025 * h
    circle(ctx, 0, y, 0.13 * w)
    ctx.fillStyle = 'rgba(255,178,36,.22)'
    ctx.fill()
    circle(ctx, 0, y, 0.075 * w)
    ctx.fillStyle = '#ffb224'
    ctx.fill()
  },
  cloudScarf(ctx, w, h) {
    ctx.beginPath()
    ctx.moveTo(-0.32 * w, -0.5 * h)
    ctx.quadraticCurveTo(-0.56 * w, -0.46 * h, -0.64 * w, -0.36 * h)
    ctx.lineTo(-0.5 * w, -0.34 * h)
    ctx.quadraticCurveTo(-0.44 * w, -0.42 * h, -0.28 * w, -0.43 * h)
    ctx.closePath()
    fillEdge(ctx, '#b4bcff', w)
    band(ctx, w, h, '#c3c9ff')
    ctx.fillStyle = WHITE
    for (const x of [-0.26, 0.04, 0.3]) {
      cloud(ctx, x * w, -0.5 * h, 0.04 * w)
      ctx.fill()
    }
  },
  thought(ctx, w, h, t) {
    const f = Math.sin(t * 1.4) * 0.02 * h
    ctx.fillStyle = WHITE
    ctx.strokeStyle = '#7a8bff'
    line(ctx, w, 0.026)
    for (const [x, y, r] of [
      [0.32, -1.02, 0.025],
      [0.4, -1.1, 0.035],
    ] as const) {
      circle(ctx, x * w, y * h + f, r * w)
      ctx.fill()
      ctx.stroke()
    }
    cloud(ctx, 0.52 * w, -1.24 * h + f, 0.075 * w)
    ctx.fill()
    ctx.stroke()
  },
  braces(ctx, w, h) {
    for (const s of [-1, 1]) {
      const x = s * 0.56 * w
      const k = -s * 0.07 * w
      ctx.beginPath()
      ctx.moveTo(x + k, -0.94 * h)
      ctx.quadraticCurveTo(x, -0.94 * h, x, -0.86 * h)
      ctx.lineTo(x, -0.8 * h)
      ctx.quadraticCurveTo(x, -0.76 * h, x - k * 0.7, -0.76 * h)
      ctx.quadraticCurveTo(x, -0.76 * h, x, -0.72 * h)
      ctx.lineTo(x, -0.66 * h)
      ctx.quadraticCurveTo(x, -0.58 * h, x + k, -0.58 * h)
      ctx.strokeStyle = '#5b6678'
      line(ctx, w, 0.085)
      ctx.stroke()
      ctx.strokeStyle = WHITE
      line(ctx, w, 0.05)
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
      round(ctx, s * 0.5 * w, -0.7 * h, 0.15 * w, 0.26 * w, 0.07 * w)
      ctx.fillStyle = WHITE
      ctx.fill()
      ctx.strokeStyle = OUTLINE
      line(ctx, w, 0.022)
      ctx.stroke()
      round(ctx, s * 0.52 * w, -0.7 * h, 0.05 * w, 0.16 * w, 0.025 * w)
      ctx.fillStyle = '#e3e7ef'
      ctx.fill()
    }
  },
  flame(ctx, w, h) {
    badge(ctx, w, h, (x, y, r) => {
      ctx.beginPath()
      ctx.moveTo(x, y - r * 0.7)
      ctx.quadraticCurveTo(x + r * 0.65, y - r * 0.05, x + r * 0.35, y + r * 0.5)
      ctx.quadraticCurveTo(x, y + r * 0.8, x - r * 0.35, y + r * 0.5)
      ctx.quadraticCurveTo(x - r * 0.6, y, x, y - r * 0.7)
      ctx.fillStyle = '#ff6a2a'
      ctx.fill()
    })
  },
  sprout(ctx, w, h) {
    ctx.strokeStyle = '#2f8a1f'
    line(ctx, w, 0.022)
    ctx.fillStyle = '#6be34a'
    for (const [a, len] of [
      [-0.9, 0.11],
      [0, 0.12],
      [0.9, 0.11],
    ] as const) {
      ctx.save()
      ctx.translate(0, -0.99 * h)
      ctx.rotate(a)
      ctx.beginPath()
      ctx.ellipse(0, -len * w, 0.05 * w, len * w, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
      ctx.restore()
    }
  },
  sakura(ctx, w, h) {
    const x = -0.24 * w
    const y = -0.97 * h
    ctx.fillStyle = '#7fd36a'
    for (const a of [-2.5, 2.6]) {
      ctx.beginPath()
      ctx.ellipse(
        x + Math.cos(a) * 0.09 * w,
        y + Math.sin(a) * 0.06 * w,
        0.045 * w,
        0.022 * w,
        a,
        0,
        Math.PI * 2,
      )
      ctx.fill()
    }
    circle(ctx, 0.3 * w, -0.6 * h, 0.012 * w)
    ctx.fillStyle = '#b8456f'
    ctx.fill()
    ctx.fillStyle = '#ffd3e2'
    ctx.strokeStyle = '#f39abd'
    line(ctx, w, 0.012)
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 - Math.PI / 2
      circle(ctx, x + Math.cos(a) * 0.05 * w, y + Math.sin(a) * 0.05 * w, 0.042 * w)
      ctx.fill()
      ctx.stroke()
    }
    circle(ctx, x, y, 0.022 * w)
    ctx.fillStyle = '#ffc93c'
    ctx.fill()
  },
  collar(ctx, w, h) {
    // Two rounded flaps meeting under the chin, well below the mouth.
    for (const s of [-1, 1]) {
      ctx.beginPath()
      ctx.ellipse(s * 0.1 * w, -0.42 * h, 0.11 * w, 0.045 * w, s * 0.25, 0, Math.PI * 2)
      fillEdge(ctx, WHITE, w)
    }
  },
  clipboard(ctx, w, h) {
    const x = 0.26 * w
    const y = -0.52 * h
    round(ctx, x, y, 0.18 * w, 0.22 * w, 0.03 * w)
    fillEdge(ctx, '#ffd27a', w)
    round(ctx, x, y + 0.01 * w, 0.13 * w, 0.16 * w, 0.015 * w)
    ctx.fillStyle = WHITE
    ctx.fill()
    round(ctx, x, y - 0.1 * w, 0.07 * w, 0.035 * w, 0.015 * w)
    ctx.fillStyle = '#e0861a'
    ctx.fill()
    ctx.strokeStyle = '#2bb673'
    line(ctx, w, 0.018)
    for (const dy of [-0.025, 0.04]) {
      ctx.beginPath()
      ctx.moveTo(x - 0.04 * w, y + dy * w)
      ctx.lineTo(x - 0.02 * w, y + (dy + 0.02) * w)
      ctx.lineTo(x + 0.04 * w, y + (dy - 0.02) * w)
      ctx.stroke()
    }
  },
  glasses(ctx, w, h) {
    for (const [c, k] of [
      ['#0b6475', 0.058],
      ['#62e2f5', 0.036],
    ] as const) {
      ctx.strokeStyle = c
      line(ctx, w, k)
      for (const s of [-1, 1]) {
        circle(ctx, s * 0.16 * w, -0.72 * h, 0.11 * w)
        ctx.stroke()
      }
    }
    ctx.beginPath()
    ctx.moveTo(-0.05 * w, -0.73 * h)
    ctx.quadraticCurveTo(0, -0.76 * h, 0.05 * w, -0.73 * h)
    ctx.stroke()
  },
  beads(ctx, w, h) {
    ctx.strokeStyle = '#b7713a'
    line(ctx, w, 0.025)
    ctx.beginPath()
    ctx.moveTo(-0.28 * w, -0.86 * h)
    ctx.lineTo(-0.28 * w, -1.1 * h)
    ctx.lineTo(0.28 * w, -1.1 * h)
    ctx.lineTo(0.28 * w, -0.86 * h)
    ctx.stroke()
    for (let i = 0; i < 5; i++) {
      circle(ctx, (-0.18 + i * 0.09) * w, -1.1 * h, 0.045 * w)
      fillEdge(ctx, i % 2 ? WHITE : '#3fd6ea', w)
    }
  },
  hourglass(ctx, w, h) {
    const x = 0.26 * w
    const y = -0.52 * h
    const a = 0.07 * w
    const b = 0.105 * w
    ctx.beginPath()
    ctx.moveTo(x - a, y - b)
    ctx.lineTo(x + a, y - b)
    ctx.lineTo(x, y)
    ctx.lineTo(x + a, y + b)
    ctx.lineTo(x - a, y + b)
    ctx.lineTo(x, y)
    ctx.closePath()
    fillEdge(ctx, '#e9fff8', w)
    ctx.beginPath()
    ctx.moveTo(x - a * 0.6, y + b)
    ctx.lineTo(x, y + b * 0.4)
    ctx.lineTo(x + a * 0.6, y + b)
    ctx.fillStyle = '#2bb673'
    ctx.fill()
    ctx.fillStyle = '#ffc24a'
    for (const dy of [-b, b]) {
      round(ctx, x, y + dy, a * 2.6, 0.03 * w, 0.015 * w)
      ctx.fill()
    }
  },
  helmet(ctx, w, h) {
    round(ctx, 0, -0.72 * h, 0.74 * w, 0.34 * h, 0.15 * w)
    fillEdge(ctx, '#e8edf5', w)
    for (const s of [-1, 1]) {
      circle(ctx, s * 0.48 * w, -0.72 * h, 0.1 * w)
      fillEdge(ctx, WHITE, w)
      circle(ctx, s * 0.48 * w, -0.72 * h, 0.045 * w)
      ctx.fillStyle = '#56688a'
      ctx.fill()
    }
  },
  antenna(ctx, w, h, t) {
    ctx.strokeStyle = '#9aa6b8'
    line(ctx, w, 0.03)
    ctx.beginPath()
    ctx.moveTo(0, -0.98 * h)
    ctx.lineTo(0, -1.18 * h)
    ctx.stroke()
    circle(ctx, 0, -1.2 * h, 0.055 * w)
    ctx.fillStyle = '#ff4d4d'
    ctx.save()
    ctx.globalAlpha *= 0.75 + 0.25 * Math.cos(t * 3)
    ctx.fill()
    ctx.restore()
  },
  bandage(ctx, w, h) {
    ctx.save()
    ctx.translate(0.14 * w, -0.93 * h)
    ctx.rotate(-0.4)
    round(ctx, 0, 0, 0.32 * w, 0.1 * w, 0.05 * w)
    fillEdge(ctx, '#ffc89a', w)
    round(ctx, 0, 0, 0.1 * w, 0.08 * w, 0.015 * w)
    ctx.fillStyle = '#f2a477'
    ctx.fill()
    ctx.restore()
  },
  coil(ctx, w, h) {
    ctx.strokeStyle = WHITE
    line(ctx, w, 0.04)
    for (const dy of [-0.44, -0.36, -0.28]) {
      ctx.beginPath()
      ctx.ellipse(0, dy * h, 0.14 * w, 0.035 * w, -0.12, 0, Math.PI * 2)
      ctx.stroke()
    }
  },
  compass(ctx, w, h, _t, tilt) {
    const x = 0.04 * w
    const y = -1.15 * h
    const r = 0.1 * w
    ctx.beginPath()
    ctx.moveTo(x - r * 0.5, y + r * 0.8)
    ctx.lineTo(x, y + r * 1.6)
    ctx.lineTo(x + r * 0.5, y + r * 0.8)
    ctx.fillStyle = '#f2a623'
    ctx.fill()
    circle(ctx, x, y, r)
    fillEdge(ctx, '#f2a623', w)
    circle(ctx, x, y, r * 0.72)
    ctx.fillStyle = WHITE
    ctx.fill()
    // The needle keeps pointing north however the body leans.
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(-tilt)
    for (const [s, c] of [
      [1, '#ff4d4d'],
      [-1, '#9aa6b8'],
    ] as const) {
      ctx.beginPath()
      ctx.moveTo(0, -s * r * 0.62)
      ctx.lineTo(r * 0.16, 0)
      ctx.lineTo(-r * 0.16, 0)
      ctx.fillStyle = c
      ctx.fill()
    }
    ctx.restore()
  },
  heart(ctx, w, h) {
    const x = 0.32 * w
    const y = -0.98 * h
    const s = 0.1 * w
    ctx.beginPath()
    ctx.moveTo(x, y + s * 0.8)
    ctx.bezierCurveTo(x - s * 1.3, y - s * 0.1, x - s * 0.6, y - s * 1.1, x, y - s * 0.35)
    ctx.bezierCurveTo(x + s * 0.6, y - s * 1.1, x + s * 1.3, y - s * 0.1, x, y + s * 0.8)
    ctx.closePath()
    ctx.fillStyle = WHITE
    ctx.fill()
    ctx.strokeStyle = '#e0392b'
    line(ctx, w, 0.03)
    ctx.stroke()
  },
  cycle(ctx, w, h) {
    badge(ctx, w, h, (x, y, r) => {
      ctx.strokeStyle = '#e0392b'
      line(ctx, w, 0.02)
      for (const a of [0, Math.PI]) {
        ctx.beginPath()
        ctx.arc(x, y, r * 0.5, a + 0.3, a + 2.6)
        ctx.stroke()
        const e = a + 2.6
        ctx.beginPath()
        ctx.moveTo(x + Math.cos(e) * r * 0.5, y + Math.sin(e) * r * 0.5)
        ctx.lineTo(x + Math.cos(e - 0.5) * r * 0.75, y + Math.sin(e - 0.5) * r * 0.75)
        ctx.stroke()
      }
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
