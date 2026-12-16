import { body, coats, ghostOutline, hasFeet, hind } from './bodies'
import {
  bead,
  type Clay,
  cream,
  fill,
  haze,
  line,
  oval,
  type Pen,
  path,
  ramp,
  sky,
  star,
  white,
} from './material'
import type { RigKind } from './motion'
import { type Frame, mix, type Side, sides, skeleton } from './motion'
import { workbench } from './workbench'

const graphite: Clay = ['#aaa9b7', '#818090', '#585766', '#343342']

function limb(c: Pen, f: Frame, side: Side, m: Clay) {
  const { shoulder, elbow, hand } = side < 0 ? f.left : f.right
  const p = new Path2D()
  p.moveTo(shoulder.x, shoulder.y)
  p.quadraticCurveTo(
    0.7 * elbow.x + 0.15 * (shoulder.x + hand.x),
    0.7 * elbow.y + 0.15 * (shoulder.y + hand.y),
    hand.x,
    hand.y,
  )
  line(c, p, ramp(c, hand.x - 6, hand.y - 6, elbow.x + 3, elbow.y + 7, ...m), 11)
}

function palm(c: Pen, kind: RigKind, f: Frame, side: Side, m: Clay, tiny: boolean) {
  const { hand, angle } = side < 0 ? f.left : f.right
  const open = side === 1 ? f.wave : 0
  const grip = Math.max(f.work, f.sleep, f.worry)
  const flipper = kind === 'deepseek' || kind === 'goose'
  const angleOffset =
    side * (0.55 - 0.7 * grip - 0.77 * open) + 0.18 * Math.sin(angle * 2) + open * f.flick * 0.42
  c.save()
  c.translate(hand.x, hand.y)
  c.rotate(mix(angleOffset, -f.turn, f.grip))
  c.scale(side, 1)
  const w = flipper ? 11 : 8.8
  if (!tiny) haze(c, -2, 3, w * 1.48, 10, '#26143463')
  if (open > 0.08 && !tiny) {
    for (let i = -1; i <= 1; i++) {
      c.save()
      c.rotate(i * (0.44 + 0.1 * f.flick) + 0.11 * f.flick)
      bead(c, m, 0, -4 - open * (4 - Math.abs(i)), 3.1, 4.1)
      c.restore()
    }
  }
  bead(c, m, 0, 0, w + grip * 0.8, 7.15 + open * 0.86, 0)
  if (flipper) {
    bead(c, m, 3, 3, 7, 3.9, 0.25)
  } else if (!tiny) {
    bead(c, m, -4.6, -2.45 - 3.1 * open + 1.6 * f.beatY, 4.3, 3.65, 0.44 + open * 0.3)
  }
  if (f.grip > 0.01) {
    c.save()
    c.globalAlpha *= f.grip
    for (let i = -1; i <= 1; i++) {
      const curl = 5.5 + Math.cos(f.t * 3 + i * 1.3 + side) * 0.48 - Math.abs(i) * 1.25
      bead(c, m, i * 5, 3.6, 3.35, curl, -i * 0.12)
    }
    c.restore()
  }
  c.restore()
}

function paper(c: Pen, f: Frame) {
  const { left, right, book, beatY, fold } = f
  c.save()
  c.translate((left.hand.x + right.hand.x) / 2, (left.hand.y + right.hand.y) / 2)
  c.rotate(0.1 * fold)
  c.scale(book, book)
  const w = 20 - 3 * beatY
  haze(c, 0, 4, 29, 17)
  for (const side of sides) {
    c.save()
    c.scale((side * w) / 20, 1)
    c.transform(1, 0.065 * fold * side, 0, 1, 0, 0)
    const sheet = path('M0 -5 L20 -12 V7 L0 14Z')
    fill(
      c,
      sheet,
      ramp(
        c,
        0,
        -4,
        18,
        4,
        ...(side > 0 ? ['#fbeddf', '#fff9ed', '#eedacc'] : ['#e7d5c8', '#f9ebde', '#fffdf6']),
      ),
    )
    line(c, path('M0 -5 L20 -12 V7'), '#c7957140', 0.9)
    c.restore()
  }
  c.restore()
}
function boat(c: Pen, f: Frame) {
  const { right, joy, drift } = f
  c.save()
  c.translate(right.hand.x - 3, right.hand.y - 7)
  c.rotate(-0.12 + drift * 0.09 + Math.sin(right.angle) * 0.1)
  c.scale(joy, joy)
  fill(c, path('M-15 -11 L0 -5 L15 -11 L0 -1Z'), '#cab6ac')
  fill(c, path('M-8 -5 L0 -18 L9 -5Z'), ramp(c, -4, -11, 6, -8, '#fbefe2', '#f6ede5', '#d4c2b7'))
  fill(c, path('M-15 -11 L14 -10 L7 0 H-7Z'), ramp(c, 0, -11, 0, 0, ...cream))
  fill(c, path('M-15 -11 L3 -5 L-7 0Z'), '#ead7c8')
  fill(c, path('M-6 0 L15 -11 L7 0Z'), '#fff9ef')
  line(c, path('M-15 -11 L-7 0 H7 L15 -11'), '#895f4c44', 0.85)
  c.restore()
}

export function drawAgent(c: Pen, kind: RigKind, f: Frame, size: number) {
  const tiny = size < 38
  const m = kind === 'pi' ? graphite : kind === 'copilot' ? white : coats[kind]
  const scale = size / 120
  c.save()
  c.lineJoin = 'round'
  c.lineCap = 'round'
  c.scale(scale, scale)
  if (!tiny && f.travel < 1) {
    c.save()
    c.globalAlpha *= 1 - f.travel
    haze(c, 0, 46, 35 + f.bodyY * 0.48, 5, '#2517342d')
    c.restore()
  }
  c.save()
  if (f.grip > 0) {
    c.beginPath()
    c.rect(-60, -60, 120, 120 - 50 * f.grip)
    c.clip()
  }
  c.translate(0, f.bodyY)
  c.rotate(f.turn)
  c.scale(1 / Math.sqrt(f.stretch), f.stretch)
  hind(c, kind, f)
  for (const side of sides) limb(c, f, side, m)
  body(c, kind, f, tiny)
  if (f.book > 0.01) paper(c, f)
  workbench(c, f, tiny)
  c.restore()
  if (f.grip > 0) {
    c.save()
    c.globalAlpha *= f.grip
    haze(c, 0, 10, 39, 3, '#24183748')
    c.restore()
  }
  c.translate(0, f.bodyY)
  c.rotate(f.turn)
  c.scale(1 / Math.sqrt(f.stretch), f.stretch)
  for (const side of sides) palm(c, kind, f, side, m, tiny)
  if (kind === 'gong' && f.habit > 0.01 && !tiny) {
    const { x, y } = f.right.hand
    c.save()
    c.translate(x, y - 12 - f.habit * (10 + 6 * Math.sin(f.t * 6 - 1)))
    c.scale(f.habit, f.habit)
    bead(c, sky, 0, 0, 7)
    star(c, -2, -2, 3.2, 'white')
    bead(c, sky, 7, -9, 2.3)
    c.restore()
  }
  if (f.joy > 0.01) {
    boat(c, f)
    if (!tiny) {
      star(c, -41, -29 + f.drift * 2, (4 + 2 * f.breath) * f.joy, '#ffb039')
      star(c, 28, -40 - f.drift, (3 - f.breath) * f.joy, '#ffbc55')
    }
  }
  if (!tiny && f.worry > 0.05) {
    c.save()
    c.translate(-32, -27 + f.drift * 3)
    c.scale(f.worry, f.worry)
    fill(c, path('M0 -9 Q-10 0 -3 4 Q6 7 4 -2Z'), ramp(c, 0, -8, 0, 6, '#c5ffff', '#45aafa'))
    c.restore()
  }
  if (!tiny && f.ask > 0.05 && f.action !== 'wait') {
    c.save()
    c.translate(37, Math.min(-21, skeleton[kind].eyeY - 3) + f.drift)
    c.scale(f.ask, f.ask)
    if (f.pondering) {
      bead(c, m, 0, 0, 2.3)
      bead(c, m, 6, -9, 4)
    } else {
      line(c, path('M-1 -4 L1 -10 M6 0 L11 -4 M7 7 H13'), '#f5ad38', 3)
    }
    c.restore()
  }
  c.restore()
}

/** Dashed silhouette of the rig character in the same 120-unit frame so unlit and lit ghosts match cleanly. */
export function drawGhostAgent(c: Pen, kind: RigKind, f: Frame, size: number, stroke: string) {
  const scale = size / 120
  const u = 120 / Math.max(1, size)
  c.save()
  c.lineJoin = 'round'
  c.lineCap = 'round'
  c.scale(scale, scale)
  c.translate(0, f.bodyY)
  c.rotate(f.turn)
  c.scale(1 / Math.sqrt(f.stretch), f.stretch)
  const outline = ghostOutline(kind)
  const clipOutside = () => {
    if (typeof Path2D === 'undefined') return
    const mask = new Path2D()
    if (typeof mask.rect !== 'function' || typeof mask.addPath !== 'function') return
    mask.rect(-95, -95, 190, 190)
    mask.addPath(outline)
    c.clip(mask, 'evenodd')
  }
  if (hasFeet(kind)) {
    c.save()
    clipOutside()
    c.strokeStyle = stroke
    c.lineWidth = 1.3 * u
    c.setLineDash?.([3 * u, 3 * u])
    for (const side of sides) {
      const x = side * (kind === 'opencode' ? 20 : 16)
      const y = kind === 'claude' ? 33 : 39
      c.save()
      c.translate(x, y)
      c.rotate(side * 0.23 - f.turn)
      c.stroke(oval(0, 0, kind === 'goose' ? 11 : 8, kind === 'goose' ? 5 : 9))
      c.restore()
    }
    c.restore()
  }
  c.save()
  if (f.sleep > 0.5) clipOutside()
  c.strokeStyle = stroke
  c.lineWidth = 1.3 * u
  c.setLineDash?.([3 * u, 3 * u])
  for (const side of sides) {
    const { hand } = side < 0 ? f.left : f.right
    const px = mix(side * (skeleton[kind].shoulder + 15), hand.x, 1 - f.sleep)
    const py = mix(skeleton[kind].height + 6, hand.y, 1 - f.sleep)
    c.save()
    c.translate(px, py)
    c.stroke(oval(0, 0, 8.4, 6.8))
    c.restore()
  }
  c.restore()
  c.save()
  c.translate(f.lookX * 1.25, f.pitch * 0.45)
  c.rotate(f.turn * 0.3)
  c.strokeStyle = stroke
  c.lineWidth = 1.35 * u
  c.setLineDash?.([3.2 * u, 3.2 * u])
  c.stroke(outline)
  c.setLineDash?.([])
  c.lineWidth = 1.45 * u
  const ox = kind === 'kimi' ? -20 : kind === 'deepseek' ? -6 : kind === 'claude' ? 4 : 0
  const { eyeY, span } = skeleton[kind]
  for (const side of sides) {
    c.beginPath()
    c.moveTo(ox + side * span - 4.8, eyeY + 1)
    c.quadraticCurveTo(ox + side * span, eyeY + 5.5, ox + side * span + 4.8, eyeY + 1)
    c.stroke()
  }
  c.restore()
  c.restore()
}
