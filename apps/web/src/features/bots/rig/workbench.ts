import {
  bead,
  box,
  cobalt,
  fill,
  haze,
  honey,
  ink,
  line,
  oval,
  type Pen,
  path,
  ramp,
  sculpt,
  sky,
  star,
  white,
} from './material'
import type { Frame } from './motion'

function keyboard(c: Pen, f: Frame, tiny: boolean) {
  c.save()
  c.translate(0, 32)
  c.scale(f.typing, f.typing)
  haze(c, 0, 10, 38, 8)
  sculpt(c, box(-34, -7, 68, 19, 6), ink, 0, 5, 24)
  fill(c, box(-34, -9, 68, 17, 6), ramp(c, 0, -9, 0, 8, '#b6caff', '#7776bd', '#4a4388'))
  for (let row = 0; row < 2; row++) {
    for (let i = 0; i < 7; i++) {
      const x = i * 9 - 27
      const hit = Math.abs((f.tap > 0 ? f.right : f.left).hand.x - x) < 5 && Math.abs(f.tap) > 0.6
      fill(c, box(x - 3.5, -6 + row * 6 + (hit ? 1 : 0), 7, 4.6, 1.5), hit ? '#5bffff' : '#f7f6ff')
    }
  }
  if (!tiny) {
    for (let i = 0; i < 3; i++) {
      const u = (f.t * 0.92 + i / 3) % 1
      c.save()
      c.globalAlpha *= Math.sin(Math.PI * u)
      c.translate((i === 1 ? -1 : 1) * (30 + 12 * u), -16 - 22 * u)
      fill(c, box(-7, -5, 14, 10, 4), i === 1 ? '#9183f7' : '#36b8f7')
      line(c, path('M-3 0H3'), 'white', 1.8)
      c.restore()
    }
  }
  c.restore()
}

function inspect(c: Pen, f: Frame) {
  c.save()
  c.translate(-7, 27)
  c.rotate(-0.09)
  c.scale(f.scan, f.scan)
  sculpt(c, box(-22, -14, 44, 30, 4), white, 0, 0, 21)
  for (let i = 0; i < 3; i++) fill(c, box(-16, -7 + i * 6, i === 2 ? 18 : 31, 3, 1.5), '#8898cb')
  c.restore()
  c.save()
  c.translate(f.right.hand.x, f.right.hand.y)
  c.scale(f.scan, f.scan)
  c.rotate(-0.14 + f.sweep * 0.23)
  line(c, path('M0 0 L-8 -8'), '#272450', 7)
  fill(c, oval(-15, -15, 12, 12), ramp(c, -21, -28, -6, -4, '#f2ffffce', '#83efff99', '#43acffcb'))
  line(c, oval(-15, -15, 12, 12), '#27365d', 4)
  line(c, path('M-22 -16 Q-21 -21 -16 -22'), '#fff', 2.8)
  c.restore()
}

function cube(c: Pen, x: number, y: number, a: number, warm: boolean) {
  c.save()
  c.translate(x, y)
  c.scale(a, a)
  const m = warm ? honey : sky
  fill(c, path('M-1 -12 L13 -5 L13 8 L0 15 L-13 8 V-5Z'), m[3])
  fill(c, path('M-13 -5 L0 1 V15 L-13 8Z'), ramp(c, -13, -5, 0, 15, m[1], m[2]))
  fill(c, path('M-13 -5 L0 -12 L13 -5 L0 2Z'), m[0])
  line(c, path('M-12 -5 L0 2 L12 -5 M0 2 V13'), '#ffffffaf', 1.4)
  c.restore()
}

function assemble(c: Pen, f: Frame, tiny: boolean) {
  c.save()
  c.translate(0, 30)
  c.scale(f.build, f.build)
  haze(c, 0, 10, 40, 7)
  fill(c, oval(0, 7, 32, 8), '#494a8f')
  fill(c, oval(0, 4, 32, 8), '#aebeff')
  line(c, oval(0, 4, 27, 6), '#d8ffff', 2)
  cube(c, -11, -3, 0.86, false)
  cube(c, 11, -3, 0.86, true)
  cube(c, 17 * (1 - f.press), f.right.hand.y - 35, 0.73, false)
  if (!tiny) {
    const u = (f.t % 1.8) / 1.8
    const flash = Math.max(0, 1 - Math.abs(u - 0.3) * 7)
    star(c, -21, -19, flash * 7, '#ffe092')
    star(c, 31, -24, flash * 6, '#41e8ff')
  }
  c.restore()
}

function network(c: Pen, f: Frame) {
  c.save()
  c.scale(f.relay, f.relay)
  for (const { hand } of [f.left, f.right]) {
    const x = hand.x,
      y = hand.y - 12
    const p = new Path2D()
    p.moveTo(x, y)
    p.quadraticCurveTo(x, 29, 0, 29)
    line(c, p, '#354ba5', 4)
    line(c, p, '#8eeeff', 2)
    const u = f.t % 1
    bead(c, white, x * (1 - u * u), 29 + (y - 29) * (1 - u) ** 2, 3)
    bead(c, sky, x, y, 7)
  }
  bead(c, cobalt, 0, 29, 12)
  star(c, 0, 29, 8, 'white')
  c.restore()
}

export function workbench(c: Pen, f: Frame, tiny: boolean) {
  if (f.build > 0.01) assemble(c, f, tiny)
  if (f.scan > 0.01) inspect(c, f)
  if (f.typing > 0.01) keyboard(c, f, tiny)
  if (f.relay > 0.01) network(c, f)
  if (tiny) return
  if (f.waiting > 0.01) {
    c.save()
    c.translate(f.right.hand.x, f.right.hand.y - 16 * f.waiting)
    c.scale(f.waiting, f.waiting)
    const sand = (f.t % 3) / 3
    const flip = Math.max(0, (sand - 0.84) / 0.16)
    c.rotate(Math.PI * flip * flip * (3 - 2 * flip))
    fill(c, path('M-8 -10 L8 -10 L1 0 L8 10 H-8 L-1 0Z'), '#a5dcff')
    fill(c, box(-5, -9, 10, 6 * (1 - sand), 2), '#ffb640')
    fill(c, box(-5, 9 - 6 * sand, 10, 6 * sand, 2), '#ffb640')
    line(c, path('M-9 -10 H9 M-9 10 H9'), '#55487b', 4)
    line(c, path('M0 -5 V6'), '#f6972e', 2)
    c.restore()
  }
  if (f.approval > 0.01) {
    c.save()
    c.translate(f.right.hand.x - 5 * f.approval, f.right.hand.y - 14 * f.approval)
    c.scale(f.approval, f.approval)
    sculpt(c, box(-10, -9, 20, 20, 6), honey, 0, 0, 12)
    line(c, path('M0 -4 V1 M0 6 V6.2'), 'white', 3.3)
    c.restore()
  }
}
