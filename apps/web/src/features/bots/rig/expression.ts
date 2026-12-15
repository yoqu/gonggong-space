import { fill, haze, line, oval, type Pen, path, ramp } from './material'
import type { RigKind } from './motion'
import { type Frame, sides, skeleton } from './motion'

export function face(c: Pen, kind: RigKind, f: Frame, tiny: boolean) {
  const { eyeY, span } = skeleton[kind]
  const { lid, joy, ask, worry, lookX, lookY, work, sleep } = f
  const bright = ['goose', 'codex', 'opencode', 'kimi', 'pi'].includes(kind)
  const ink = bright ? '#fffdfb' : kind === 'codebuddy' ? '#44238d' : kind === 'qwen' ? '#472319' : '#211933'
  const small = kind === 'goose' || kind === 'opencode' || kind === 'pi' || kind === 'kimi'
  const size = (small ? 0.8 : 1) * (tiny ? 1.12 : 1)
  c.save()
  c.translate(
    (kind === 'kimi' ? -20 : kind === 'deepseek' ? -6 : kind === 'claude' ? 4 : 0) + lookX * 3.9,
    eyeY + lookY * 2.5,
  )
  for (const side of sides) {
    c.save()
    c.translate(side * span, side * lookX * -0.65)
    c.scale(size * (1 - 0.09 * side * lookX), size)
    c.rotate(-side * (0.035 + 0.12 * worry) + lookX * 0.05)
    if (!small && !tiny && kind !== 'qwen') {
      haze(c, 5.5 * side, 7.7, 6.5, 2.9, bright ? '#ffacae88' : '#ff797170')
    }
    const dot = kind === 'codex' && ask + sleep + worry + joy + f.grip < 0.05
    const curve = new Path2D()
    const squint = Math.max(joy, sleep, 1 - lid)
    const height = (tiny ? 7.6 : 6.9) * (1 + 0.13 * ask)
    const radius = 5.4 - 0.5 * work
    const h = height * (1 - squint)
    if (h > 0.18) {
      c.save()
      const eye = oval(0, 0, radius, h)
      c.clip(eye)
      if (!dot) {
        c.fillStyle = ramp(c, 0, -height, 0, height, bright ? '#ffffff' : ink, bright ? '#ececff' : '#393044')
        c.fillRect(-6, -9, 12, 18)
        if (!tiny && h > 3) {
          fill(c, oval(lookX * 1.45, lookY * 1.6, 3.95, 4.9), bright ? '#ffffff' : ink)
          fill(c, oval(-1.65 + lookX * 1.2, -3 + lookY * 1.15, 1.43, 1.6), bright ? '#ffffff' : '#fff8ef')
          fill(c, oval(1.65 + lookX, 1.35 + lookY, 0.7, 0.7), '#ffffff99')
        }
      }
      c.restore()
    }
    if (dot) {
      c.save()
      if (side > 0) c.translate(0, -4 * f.habit)
      c.scale(1, Math.max(0.04, lid))
      line(c, side < 0 ? path('M-5 -6 L5 0 L-5 6') : path('M-7 5 H6'), ink, 4.2)
      c.restore()
    }
    if (squint > 0.32) {
      c.save()
      c.globalAlpha *= Math.min(1, (squint - 0.32) * 1.75)
      curve.moveTo(-5.3, 1.5)
      curve.quadraticCurveTo(0, 2 + 5 * sleep - 10 * joy, 5.3, 1.5)
      line(c, curve, ink, 2.6 + joy * 1.6)
      c.restore()
    }
    const tension = Math.max(work, worry, ask)
    if (!dot && tension > 0.02 && kind !== 'opencode' && kind !== 'pi') {
      c.save()
      c.globalAlpha *= tension * (1 - sleep)
      c.translate(0.3, -9 - ask * (side === 1 ? 5 : 1) + work * 3)
      c.rotate(side * (worry * 0.58 - work * 0.48 - ask * 0.11))
      line(c, path('M-4 0 Q0 -1.9 4 0'), ink, 2.5)
      c.restore()
    }
    c.restore()
  }
  c.translate(0, (small ? 8 : 10) + (kind === 'qwen' ? 2 : 0))
  c.scale(size, size)
  if (kind === 'qwen' || kind === 'steps' || kind === 'goose') {
    if (kind === 'qwen' || kind === 'steps') {
      line(c, path('M-4 -2 L0 0 L4 -2 M0 0 V4'), ink, 2.6)
      if (joy > 0.2) fill(c, oval(0, 5, 4 * joy, 4 * joy), ink)
    }
  } else {
    const open = Math.max(0, ask * 0.55 + joy)
    const smile = new Path2D()
    const w = 4.1 + 2.4 * joy + 0.5 * sleep
    smile.moveTo(-w, 0)
    smile.quadraticCurveTo(0, 5.5 - 10 * worry - 4 * work - 6 * open, w, 0)
    if (open > 0.01) {
      smile.quadraticCurveTo(0, 5 + 12 * open, -w, 0)
      fill(c, smile, ink)
    }
    line(c, smile, ink, 2.65)
    if (joy > 0.6 && !bright) fill(c, oval(0, 6, 2.9, 1.75), '#f78780')
  }
  c.restore()
}
