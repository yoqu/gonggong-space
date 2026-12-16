import { dragon, tail } from './dragon'
import { face } from './expression'
import {
  bead,
  box,
  type Clay,
  cobalt,
  cream,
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
import type { RigKind } from './motion'
import { type Frame, sides } from './motion'

export const coats: Record<RigKind, Clay> = {
  gong: ['#75c9ff', '#398bff', '#2160e6', '#153aa8'],
  hammock: ['#c9d6ff', '#8e9eff', '#6562de', '#443ba0'],
  steps: ['#afffe1', '#56e8b3', '#20bc97', '#087d7c'],
  claude: ['#ffb18b', '#fb8356', '#e35d34', '#b03a24'],
  codex: ['#a9a1ff', '#7e70ff', '#5847e4', '#3931ae'],
  gemini: ['#d5ddff', '#97baff', '#648fff', '#3551db'],
  codebuddy: ['#bb97ff', '#9263ff', '#6439d7', '#3e1b94'],
  deepseek: ['#728dff', '#446eff', '#2452ed', '#163497'],
  qwen: ['#ffd4a0', '#e7a569', '#c57a49', '#9b4d26'],
  copilot: ['#605f76', '#434152', '#302f3c', '#171827'],
  goose: ['#b8a69f', '#897d79', '#5c5150', '#3f3539'],
  antigravity: ['#84f6f5', '#43dfeb', '#169efc', '#1b65f8'],
  opencode: ['#64636e', '#3f3d48', '#302e38', '#181721'],
  kimi: ['#485994', '#273970', '#162450', '#0f1435'],
  pi: ['#4c6193', '#334776', '#1d315a', '#111d43'],
}
const nose: Clay = ['#d39369', '#af704d', '#904e36', '#703421']
const glass: Clay = ['#cbf3ff', '#84cdff', '#5397ec', '#3168c4']
const ear: Clay = ['#e4bfff', '#b583f2', '#9160d1', '#74309f']
const cloud =
  'M-42 7 C-47 -6 -38 -18 -27 -19 C-26 -33 -12 -41 2 -36 C14 -42 29 -32 30 -19 C44 -16 49 0 41 11 C45 25 30 36 16 32 C8 42 -9 41 -17 32 C-33 37 -47 23 -42 7Z'
const gem =
  'M-7 -43 Q0 -57 7 -43 Q18 -17 43 -7 Q56 0 43 7 Q17 18 7 43 Q0 57 -7 43 Q-18 17 -43 7 Q-57 0 -43 -7 Q-17 -18 -7 -43Z'
const arch =
  'M-45 28 C-33 7 -27 -44 0 -44 C25 -44 33 -1 46 26 C54 45 31 50 24 32 C16 12 11 3 0 3 C-10 3 -17 16 -24 33 C-32 50 -55 44 -45 28Z'
const cat =
  'M-37 -14 Q-41 -48 -31 -45 Q-23 -44 -12 -34 Q0 -37 12 -34 Q23 -45 31 -45 Q41 -46 37 -14 C52 28 21 36 0 36 C-22 36 -52 26 -37 -14Z'
const FOOTED: readonly RigKind[] = ['gong', 'steps', 'claude', 'codebuddy', 'qwen', 'opencode', 'goose']

export const hasFeet = (kind: RigKind) => FOOTED.includes(kind)

/** Closed body silhouette in the 120-unit rig frame for unlit ghost placeholders on the stage. */
export function ghostOutline(kind: RigKind): Path2D {
  switch (kind) {
    case 'claude':
      return box(-39, -33, 77, 65, 21)
    case 'codex':
      return path(cloud)
    case 'gemini':
      return path(gem)
    case 'antigravity':
      return path(arch)
    case 'codebuddy':
      return path(cat)
    case 'deepseek':
      return path('M-36 -4 C-33 -42 17 -45 32 -11 C38 3 47 11 43 18 C30 44 -43 41 -36 -4Z')
    case 'qwen':
      return box(-35, -40, 70, 77, 23)
    case 'copilot':
      return oval(0, 3, 43, 35)
    case 'opencode':
      return box(-35, -42, 70, 79, 15)
    case 'kimi':
      return box(-37, -37, 72, 77, 14)
    case 'pi':
      return path(
        'M-39 28 V-30 Q-39 -39 -29 -39 H29 Q39 -39 39 -30 V-4 H14 V-9 H-12 V27 Q-12 37 -22 37 H-29 Q-39 37 -39 28Z',
      )
    case 'hammock':
      return path(
        'M-37 4 C-37 -21 -18 -24 -5 -36 Q2 -44 10 -43 Q9 -32 22 -24 C44 -9 44 20 24 30 Q-1 44 -26 29 Q-39 21 -37 4Z',
      )
    case 'steps':
      return path('M-36 7 C-35 -19 -19 -27 0 -27 C24 -27 35 -12 37 9 Q40 36 0 37 Q-39 37 -36 7Z')
    default:
      return box(-36, -34, 72, 68, 24)
  }
}

export function hind(c: Pen, kind: RigKind, f: Frame) {
  const m = coats[kind]
  if (kind === 'gong') tail(c, f, m)
  if (kind === 'codebuddy') {
    c.save()
    c.translate(-27 + f.sleep * 3, 18)
    c.rotate(f.tip * 0.72)
    const p = path('M0 0 Q-26 7 -21 -13')
    line(c, p, ramp(c, -24, -18, -20, 8, ...m), 10)
    bead(c, sky, -21, -14, 5.5, 7, 0.42)
    c.restore()
  }
  if (kind === 'deepseek') {
    c.save()
    c.translate(16, 10)
    c.rotate(f.tip * 0.45 - 0.12 - 0.12 * f.habit)
    const p = path('M-3 5 Q15 -4 15 -26 Q18 -31 22 -25 C23 -8 24 9 7 18Z')
    sculpt(c, p, m, 12, -5, 22)
    c.translate(18, -24)
    c.rotate(-f.tip * 0.55)
    c.scale(0.87, 0.94)
    sculpt(
      c,
      path(
        'M0 3 C-15 4 -20 -11 -17 -18 Q-16 -20 -12 -18 Q-4 -13 0 -9 Q4 -14 14 -18 Q20 -21 18 -11 Q16 4 0 3Z',
      ),
      m,
      0,
      -9,
      16,
    )
    c.restore()
  }
  if (kind === 'goose') {
    c.save()
    c.translate(-15, 26)
    c.rotate(f.tip)
    sculpt(c, path('M0 0 Q-15 -16 -26 -16 Q-30 3 -7 7Z'), m, -13, -7, 15)
    c.restore()
  }
  if (hasFeet(kind)) {
    for (const side of sides) {
      const x = side * (kind === 'opencode' ? 20 : 16)
      const y = (kind === 'claude' ? 33 : 39) - Math.max(0, side * f.stride) * 6
      const foot = kind === 'goose' ? ink : m
      c.save()
      c.translate(x + f.stride * side * 6, y)
      c.rotate(side * 0.23 + f.stride * 0.45 - f.turn)
      bead(c, foot, 0, 0, kind === 'goose' ? 11 : 8, kind === 'goose' ? 5 : 9)
      c.restore()
    }
  }
}

export function body(c: Pen, kind: RigKind, f: Frame, tiny: boolean) {
  const m = coats[kind]
  const { turn, pitch, tip, lookX, breath, drift } = f
  c.save()
  c.translate(lookX * 1.25, pitch * 0.45)
  c.rotate(turn * 0.3)
  switch (kind) {
    case 'gong':
      dragon(c, f, m, tiny)
      break
    case 'hammock': {
      const drop = path(
        'M-37 4 C-37 -21 -18 -24 -5 -36 Q2 -44 10 -43 Q9 -32 22 -24 C44 -9 44 20 24 30 Q-1 44 -26 29 Q-39 21 -37 4Z',
      )
      sculpt(c, drop, m, 0, -2, 39)
      c.save()
      c.translate(5, -34)
      c.rotate(tip * 0.75 - 0.24 * f.habit)
      const moon = path('M2 -17 C-5 -6 3 4 16 1 C9 14 -11 12 -14 -2 Q-16 -14 2 -17Z')
      sculpt(c, moon, honey, 0, -4, 16)
      star(c, 10, -9, 4 + f.habit * 2, '#ffbd3d')
      c.restore()
      for (const side of sides) {
        c.save()
        c.translate(side * 33, -1)
        c.scale(side, 1)
        c.rotate(tip * side * 0.6 + 0.12 * breath)
        sculpt(c, path('M-2 0 Q7 -1 10 -10 Q16 -1 8 6 L12 5 Q11 12 2 12Z'), m, 6, 0, 14)
        c.restore()
      }
      if (!tiny) {
        star(c, -23, -12, 4, '#fff8cb')
        star(c, -19, -18, 2, 'white')
        haze(c, 0, 24, 21, 11, '#bdefffaa')
      }
      break
    }
    case 'steps': {
      for (const side of sides) {
        c.save()
        c.translate(side * 12, -18)
        c.rotate(
          side * (0.44 + 0.08 * breath + 0.24 * f.sleep + 0.18 * f.habit * Math.sin(f.t * 6 + side)) +
            tip * 0.68,
        )
        sculpt(c, path('M0 4 Q-16 -9 -5 -30 Q-2 -36 4 -32 Q20 -22 9 -4Z'), m, 0, -15, 18)
        bead(c, cream, 2, -16, 4, 10, -0.06)
        c.restore()
      }
      sculpt(
        c,
        path('M-36 7 C-35 -19 -19 -27 0 -27 C24 -27 35 -12 37 9 Q40 36 0 37 Q-39 37 -36 7Z'),
        m,
        0,
        5,
        37,
      )
      bead(c, cream, 0, 3, 27, 21)
      c.save()
      c.translate(-21, 22)
      c.rotate(-0.2 + tip + 0.13 * drift)
      sculpt(c, path('M0 0 Q-11 1 -23 14 L-12 13 L-12 18 Q-3 14 4 5Z'), honey, -8, 9, 15)
      c.restore()
      line(c, path('M-23 21 Q0 31 23 21'), ramp(c, 0, 17, 0, 30, ...honey), 7)
      bead(c, honey, -18, 24, 6)
      if (!tiny) star(c, -18, 23, 3, 'white')
      break
    }
    case 'claude': {
      sculpt(c, box(-39, -33, 77, 65, 21), m, 0, -1, 39)
      c.save()
      c.translate(-25 + lookX * 2, -17 + pitch * 0.18)
      c.rotate(tip * 0.85 + f.wave * 0.45 + f.habit * 1.34)
      c.scale(1 + 0.23 * f.habit, 1 + 0.23 * f.habit)
      for (let i = 0; i < 12; i++) {
        c.rotate(Math.PI / 6)
        line(c, path('M0 0 L0 -8.6'), '#fff6dc', 2.5)
      }
      c.restore()
      break
    }
    case 'codex': {
      sculpt(c, path(cloud), m, 0, 0, 42)
      c.save()
      c.clip(path(cloud))
      haze(c, -23, -19, 19, 18, '#ffffff46')
      haze(c, 5, -27, 16, 12, '#f7eaff3b')
      haze(c, 35, 3, 16, 25, '#a19cff75')
      c.restore()
      break
    }
    case 'gemini': {
      const p = path(gem)
      fill(c, p, ramp(c, 11, -49, -7, 49, '#ff83c3', '#b79cf7', '#90b5ff', '#6d9cff', '#526ee8'))
      c.save()
      c.clip(p)
      haze(c, -15 + 29 * f.habit, -13, 42, 33, '#cceeffce')
      haze(c, 32, 14, 40, 27, '#6a52fb7a')
      line(c, p, ramp(c, -18, -40, 18, 47, '#ffe5fa85', '#feffff55', '#4931ca4f'), 3.7)
      c.restore()
      break
    }
    case 'codebuddy': {
      for (const side of sides) {
        c.save()
        c.translate(side * 26, -31 - (side === 1 ? 6 : 2) * f.habit)
        c.rotate(side * (0.37 + tip * 0.41) + f.worry * side * 0.55)
        bead(c, m, 0, 0, 11, 16)
        bead(c, ear, 0, 0, 6, 10)
        c.restore()
      }
      sculpt(c, path(cat), m, 0, 0, 41)
      sculpt(c, box(-32, -21, 64, 47, 21), cream, 0, 2, 32)
      break
    }
    case 'deepseek': {
      c.save()
      c.translate(-6, 1)
      const p = path('M-36 -4 C-33 -42 17 -45 32 -11 C38 3 47 11 43 18 C30 44 -43 41 -36 -4Z')
      sculpt(c, p, m, 0, 0, 39)
      c.save()
      c.clip(p)
      sculpt(c, path('M-38 29 Q-28 2 -3 13 T49 18 L42 42 H-38Z'), cream, 0, 24, 36)
      c.restore()
      c.translate(1, -34)
      c.rotate(tip)
      c.scale(1 + 0.09 * drift, 1 + 0.12 * breath + 0.14 * f.habit)
      sculpt(c, path('M0 0 Q-2 -18 10 -17 Q17 -17 16 -11 Q16 -7 10 -7 Q4 -7 0 0Z'), sky, 6, -9, 10)
      c.restore()
      break
    }
    case 'qwen': {
      bead(c, m, 0, 22, 31, 23)
      sculpt(c, box(-29, 3, 58, 34, 13), white, 0, 20, 32)
      c.save()
      c.translate(0, 24)
      for (let i = 0; i < 3; i++) {
        c.rotate((Math.PI * 2) / 3)
        fill(c, path('M-9 -4 L-5 -11 H4 L1 -6 H-3 L1 1 H-6Z'), '#6243ec')
      }
      c.restore()
      c.save()
      c.translate(0, -11)
      c.rotate(turn * 0.48)
      for (const side of sides) {
        bead(c, m, side * 22, -24 + side * tip * 5, 9, 9)
        bead(c, nose, side * 22, -24 + side * tip * 5, 5, 5)
      }
      sculpt(c, box(-35, -29, 70, 50, 23), m, 0, -5, 36)
      bead(c, nose, 0, 5, 16, 13)
      c.restore()
      break
    }
    case 'copilot': {
      bead(c, m, 0, 3, 43, 35)
      for (const side of sides) bead(c, m, side * 40, 6, 9, 16, side * 0.15)
      sculpt(c, box(-34, -14, 68, 44, 19), white, 0, 8, 34)
      c.save()
      c.translate(0, -25 + tip * 2)
      c.rotate(tip * 0.22 - 0.19 * f.habit)
      line(c, path('M-18 0 H18'), '#242333', 8)
      for (const side of sides) {
        c.save()
        c.translate(side * 17, 0)
        c.rotate(side * 0.17)
        sculpt(c, box(-16, -14, 32, 28, 10), m, 0, 0, 17)
        sculpt(c, box(-13, -11, 26, 22, 8), glass, 0, 0, 14)
        line(c, path('M-9 -4 Q-8 -8 -3 -8'), '#ecfaffb0', 1.55)
        c.restore()
      }
      c.restore()
      break
    }
    case 'goose': {
      bead(c, cream, -3, 20, 30, 21, -0.12)
      const neck = path('M-3 20 Q11 17 2 -17')
      line(c, neck, ramp(c, -9, 0, 18, 0, ...ink), 22)
      c.translate(lookX * 3, -22 + pitch * 0.32)
      c.rotate(turn * 0.52)
      bead(c, ink, 0, 0, 22, 19)
      fill(c, path('M-21 1 Q-16 12 -6 11 Q9 9 19 1 Q15 20 0 20 Q-17 21 -21 1Z'), '#fff6e6')
      c.save()
      c.translate(-3, -14)
      c.rotate(-0.28 + tip * 0.25 + 0.26 * f.habit)
      bead(c, ink, 0, -6, 4, 3)
      bead(c, ink, 0, 0, 23, 7)
      c.restore()
      c.save()
      c.translate(0, 23)
      face(c, kind, { ...f, lookX: 0 }, tiny)
      c.restore()
      c.translate(lookX * 3 + 3, 6 + f.lookY * 2)
      c.rotate(-0.13)
      bead(c, ink, 0, 1 + f.joy * 3, 9, 3)
      bead(c, ['#989eaf', '#626779', '#4b4856', '#262334'], 1, 0, 11, 4.7)
      c.restore()
      return
    }
    case 'antigravity': {
      const p = path(arch)
      fill(c, p, ramp(c, 0, -44, 3, 44 - 33 * f.habit, '#ffbf78', '#ffc48d', '#54e0e6', '#13bafb', '#1766ff'))
      c.save()
      c.clip(p)
      haze(c, -11 + 20 * f.habit, -29, 21, 28, '#fff7b17a')
      line(c, p, ramp(c, -16, -31, 28, 24, '#ffffffa3', '#ffffff2e', '#2a4fbd38'), 2)
      c.restore()
      break
    }
    case 'opencode': {
      const p = box(-35, -42, 70, 79, 15)
      p.addPath(box(-14, -12 + 6 * f.habit, 28, 32 - 12 * f.habit, 4))
      c.fillStyle = ramp(c, -25, -42, 10, 38, ...m)
      c.fill(p, 'evenodd')
      line(c, p, ramp(c, 0, -42, 0, 37, '#aba7b9', '#6b6778', '#3a3745'), 1.25)
      break
    }
    case 'kimi': {
      sculpt(c, box(-37, -37, 32, 77, 12), m, -21, 0, 36)
      const p = path(
        'M-19 -11 L12 -37 Q22 -45 31 -35 Q39 -26 29 -17 L8 0 L34 22 Q43 31 34 40 Q26 47 15 39 L-21 9Z',
      )
      sculpt(c, p, m, 3, 0, 38)
      c.save()
      c.translate(27 + tip * 9 - 8 * f.habit, -40 + drift * 2 - 6 * f.habit)
      bead(c, cobalt, 0, 0, 10)
      c.restore()
      break
    }
    case 'pi': {
      const p = path(
        'M-39 28 V-30 Q-39 -39 -29 -39 H29 Q39 -39 39 -30 V-4 H14 V-9 H-12 V27 Q-12 37 -22 37 H-29 Q-39 37 -39 28Z',
      )
      sculpt(c, p, m, 0, 0, 42)
      sculpt(c, box(13, -4 + tip * 6 - 7 * f.habit, 26, 41, 6), m, 26, 16, 23)
      break
    }
  }
  face(c, kind, f, tiny)
  c.restore()
}
