import { AGENT_KINDS, AGENT_META, type AgentKind } from '@gonggong/protocol'
import type { FaceKey } from '../../bots/avatars'

/*
 * IP 2.0 (docs/brand/ip-v2): one matte gumdrop body for all 25 characters, told apart by colour, the chest mark, what
 * they wear and how they hang on the composer. Everything here is data; `figure.ts` and `wear.ts` draw it.
 */

export const PERSONA_KINDS = [
  'hammock',
  'braces',
  'focus',
  'steps',
  'blank',
  'no',
  'abacus',
  'invert',
  'sentry',
  'spring',
  'compass',
  'loop',
] as const
export type PersonaKind = (typeof PERSONA_KINDS)[number]
export type FigureKind = AgentKind | 'gong' | PersonaKind
export const FIGURE_KINDS: FigureKind[] = [...AGENT_KINDS, 'gong', ...PERSONA_KINDS]

export type WearKey =
  | 'tuft'
  | 'earPods'
  | 'sparkles'
  | 'hood'
  | 'cube'
  | 'wave'
  | 'halo'
  | 'crown'
  | 'moon'
  | 'feathers'
  | 'goggles'
  | 'scarf'
  | 'orb'
  | 'cloudScarf'
  | 'thought'
  | 'braces'
  | 'headphones'
  | 'flame'
  | 'sprout'
  | 'sakura'
  | 'collar'
  | 'clipboard'
  | 'glasses'
  | 'beads'
  | 'hourglass'
  | 'helmet'
  | 'antenna'
  | 'bandage'
  | 'coil'
  | 'compass'
  | 'heart'
  | 'cycle'
  | 'led'
  | 'statusDot'

/** A glove's place in body widths from the body's bottom centre; the composer's edge is at y ≈ -0.34. */
type Point = [number, number]

export type IdleMotion = 'breathe' | 'tick' | 'float' | 'sway' | 'bounce' | 'scan' | 'nod'

/**
 * Character motion DNA shared across 2D avatars, 14-action rigs, home stage canvas, and 3D factory figurines so every
 * character moves in harmony with its visual identity.
 */
export interface Temperament {
  idle: IdleMotion
  /** Cycle tempo multiplier (< 1 brisk, 1 balanced, > 1 unhurried). */
  tempo: number
  /** Gumdrop squash-and-stretch factor (0.5 firm, 1.0 classic soft gummy, 1.45 springy). */
  elasticity: number
  /** Resting glove positions [lx, ly, rx, ry] in body widths from bottom centre. */
  restHands: [number, number, number, number]
  /** Subtle resting tilt in radians (negative leans left). */
  restTilt?: number
  /** Top crown clearance factor (0..1) used to center tall headpieces cleanly inside square avatars. */
  headroom?: number
}

/**
 * How it hangs on the composer: where the gloves rest, and its signature move played now and then (a beat of `dur`
 * seconds every `every` seconds) — `hz` 0 holds the offset, otherwise it swings at that rate.
 */
export interface Perch {
  l: Point
  r: Point
  /** Leaning over the composer, in radians (negative leans left). */
  tilt?: number
  move: { hand: 'l' | 'r' | 'lr' | 'alt'; dx: number; dy: number; hz: number; every: number; dur: number }
}

export interface Look {
  body: string
  /** Top to bottom, where the art shades the body (else flat `body`). */
  gradient?: [string, string]
  /** Light eyes on a dark body. */
  ink?: string
  /** A screen or visor behind the eyes. */
  plate?: { fill: string; ink: string }
  brow?: 'stern' | 'worry'
  mouth?: 'beak' | 'wavy'
  cheeks?: boolean
  wear: WearKey[]
  perch: Perch
  temperament: Temperament
}

const perch = (l: Point, r: Point, move: Perch['move']): Perch => ({ l, r, move })
const LIGHT = '#f4f6fb'

const agentBody = (k: AgentKind) => {
  const { from, to } = AGENT_META[k].color
  const n = (h: string, i: number) => Number.parseInt(h.slice(1 + i * 2, 3 + i * 2), 16)
  return `#${[0, 1, 2]
    .map((i) => Math.round(n(from, i) * 0.45 + n(to, i) * 0.55))
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('')}`
}

export const LOOKS: Record<FigureKind, Look> = {
  claude: {
    body: agentBody('claude'),
    cheeks: true,
    wear: ['tuft'],
    perch: perch([-0.44, -0.33], [0.62, -0.84], { hand: 'r', dx: 0.1, dy: 0, hz: 3, every: 5, dur: 1.2 }),
    temperament: {
      idle: 'breathe',
      tempo: 1.05,
      elasticity: 1.0,
      restHands: [-0.6, -0.33, 0.64, -0.44],
      headroom: 0.25,
    },
  },
  codex: {
    body: agentBody('codex'),
    wear: ['earPods', 'statusDot'],
    perch: perch([-0.44, -0.34], [0.46, -0.36], {
      hand: 'alt',
      dx: 0,
      dy: -0.06,
      hz: 4,
      every: 4.5,
      dur: 1.2,
    }),
    temperament: {
      idle: 'tick',
      tempo: 0.9,
      elasticity: 0.72,
      restHands: [-0.59, -0.33, 0.59, -0.33],
      headroom: 0.35,
    },
  },
  gemini: {
    body: agentBody('gemini'),
    wear: ['sparkles'],
    perch: perch([-0.44, -0.33], [0.5, -0.6], {
      hand: 'r',
      dx: 0.03,
      dy: -0.04,
      hz: 0.8,
      every: 6,
      dur: 1.6,
    }),
    temperament: {
      idle: 'float',
      tempo: 1.05,
      elasticity: 0.92,
      restHands: [-0.65, -0.41, 0.65, -0.41],
      headroom: 0.45,
    },
  },
  codebuddy: {
    body: agentBody('codebuddy'),
    gradient: ['#2ea99d', '#6c4dff'],
    wear: ['hood'],
    perch: perch([-0.46, -0.34], [0.5, -0.52], { hand: 'r', dx: 0, dy: 0.06, hz: 0, every: 5.5, dur: 0.8 }),
    temperament: {
      idle: 'sway',
      tempo: 0.95,
      elasticity: 1.0,
      restHands: [-0.61, -0.33, 0.61, -0.33],
      headroom: 0.38,
    },
  },
  pi: {
    body: agentBody('pi'),
    plate: { fill: '#dfe4ec', ink: '#10203a' },
    wear: ['cube'],
    perch: perch([-0.44, -0.33], [0.56, -0.56], {
      hand: 'r',
      dx: 0,
      dy: -0.08,
      hz: 2.4,
      every: 4.5,
      dur: 1.4,
    }),
    temperament: {
      idle: 'bounce',
      tempo: 0.84,
      elasticity: 1.15,
      restHands: [-0.59, -0.33, 0.63, -0.44],
      headroom: 0.32,
    },
  },
  deepseek: {
    body: agentBody('deepseek'),
    wear: ['wave'],
    perch: perch([-0.44, -0.33], [0.6, -0.62], { hand: 'r', dx: 0, dy: -0.05, hz: 0, every: 5, dur: 0.9 }),
    temperament: {
      idle: 'float',
      tempo: 1.14,
      elasticity: 1.0,
      restHands: [-0.65, -0.38, 0.65, -0.38],
      headroom: 0.68,
    },
  },
  antigravity: {
    body: agentBody('antigravity'),
    wear: ['halo'],
    perch: perch([-0.62, -0.5], [0.62, -0.5], { hand: 'lr', dx: 0, dy: -0.28, hz: 0, every: 6, dur: 1.1 }),
    temperament: {
      idle: 'float',
      tempo: 1.12,
      elasticity: 0.95,
      restHands: [-0.67, -0.47, 0.67, -0.47],
      headroom: 0.68,
    },
  },
  opencode: {
    body: agentBody('opencode'),
    plate: { fill: '#444a55', ink: '#f4f6fb' },
    wear: ['led'],
    perch: perch([-0.38, -0.34], [0.38, -0.34], { hand: 'alt', dx: 0, dy: -0.05, hz: 5, every: 5, dur: 1 }),
    temperament: {
      idle: 'tick',
      tempo: 0.9,
      elasticity: 0.62,
      restHands: [-0.57, -0.31, 0.57, -0.31],
      headroom: 0.14,
    },
  },
  qwen: {
    body: agentBody('qwen'),
    wear: ['crown'],
    perch: perch([-0.44, -0.33], [0.54, -0.84], {
      hand: 'r',
      dx: 0.03,
      dy: -0.04,
      hz: 1.6,
      every: 6,
      dur: 1.2,
    }),
    temperament: {
      idle: 'sway',
      tempo: 1.0,
      elasticity: 0.95,
      restHands: [-0.61, -0.35, 0.64, -0.43],
      headroom: 0.72,
    },
  },
  kimi: {
    body: agentBody('kimi'),
    ink: LIGHT,
    wear: ['moon'],
    perch: perch([-0.3, -0.34], [0.46, -0.33], { hand: 'l', dx: -0.1, dy: 0, hz: 0, every: 6.5, dur: 1 }),
    temperament: {
      idle: 'scan',
      tempo: 1.1,
      elasticity: 0.8,
      restHands: [-0.55, -0.29, 0.63, -0.42],
      restTilt: -0.04,
      headroom: 0.46,
    },
  },
  goose: {
    body: agentBody('goose'),
    ink: LIGHT,
    mouth: 'beak',
    wear: ['feathers'],
    perch: perch([-0.7, -0.56], [0.7, -0.56], { hand: 'alt', dx: 0, dy: -0.12, hz: 3.5, every: 5, dur: 1.2 }),
    temperament: {
      idle: 'sway',
      tempo: 0.88,
      elasticity: 1.1,
      restHands: [-0.69, -0.46, 0.69, -0.46],
      headroom: 0.42,
    },
  },
  copilot: {
    body: agentBody('copilot'),
    ink: LIGHT,
    wear: ['goggles', 'scarf'],
    perch: perch([-0.44, -0.33], [0.54, -0.82], {
      hand: 'r',
      dx: 0.04,
      dy: -0.04,
      hz: 0,
      every: 5.5,
      dur: 1,
    }),
    temperament: {
      idle: 'float',
      tempo: 0.96,
      elasticity: 0.9,
      restHands: [-0.67, -0.44, 0.67, -0.44],
      headroom: 0.36,
    },
  },
  gong: {
    body: '#3b7bff',
    cheeks: true,
    wear: ['orb'],
    perch: perch([-0.5, -0.34], [0.66, -0.9], {
      hand: 'r',
      dx: 0.12,
      dy: 0.02,
      hz: 2.6,
      every: 4.5,
      dur: 1.4,
    }),
    temperament: {
      idle: 'breathe',
      tempo: 1.0,
      elasticity: 1.05,
      restHands: [-0.61, -0.34, 0.66, -0.47],
      headroom: 0.86,
    },
  },
  hammock: {
    body: '#8792f2',
    cheeks: true,
    wear: ['cloudScarf', 'thought'],
    perch: perch([-0.44, -0.33], [0.44, -0.33], { hand: 'lr', dx: 0, dy: -0.03, hz: 0.5, every: 7, dur: 2 }),
    temperament: {
      idle: 'sway',
      tempo: 1.45,
      elasticity: 1.12,
      restHands: [-0.57, -0.29, 0.57, -0.29],
      headroom: 0.82,
    },
  },
  braces: {
    body: '#7b818c',
    brow: 'stern',
    wear: ['braces'],
    perch: perch([-0.5, -0.33], [0.42, -0.36], { hand: 'r', dx: 0, dy: -0.07, hz: 6, every: 4, dur: 1.2 }),
    temperament: {
      idle: 'tick',
      tempo: 0.82,
      elasticity: 0.56,
      restHands: [-0.56, -0.31, 0.56, -0.31],
      headroom: 0.2,
    },
  },
  focus: {
    body: '#3d32b6',
    ink: LIGHT,
    wear: ['headphones', 'flame'],
    perch: perch([-0.44, -0.33], [0.5, -0.74], { hand: 'r', dx: 0, dy: 0.03, hz: 2, every: 5, dur: 2 }),
    temperament: {
      idle: 'nod',
      tempo: 0.92,
      elasticity: 0.86,
      restHands: [-0.6, -0.4, 0.6, -0.4],
      headroom: 0.42,
    },
  },
  steps: {
    body: '#55bf3c',
    wear: ['sprout'],
    perch: perch([-0.4, -0.34], [0.4, -0.34], { hand: 'lr', dx: 0, dy: -0.1, hz: 3, every: 4.5, dur: 1.2 }),
    temperament: {
      idle: 'bounce',
      tempo: 0.76,
      elasticity: 1.25,
      restHands: [-0.67, -0.45, 0.67, -0.45],
      headroom: 0.62,
    },
  },
  blank: {
    body: '#ef89b0',
    cheeks: true,
    wear: ['sakura', 'collar'],
    perch: perch([-0.42, -0.58], [0.42, -0.33], { hand: 'l', dx: 0, dy: -0.03, hz: 0.6, every: 7, dur: 2 }),
    temperament: {
      idle: 'breathe',
      tempo: 1.3,
      elasticity: 0.9,
      restHands: [-0.59, -0.33, 0.59, -0.33],
      headroom: 0.28,
    },
  },
  no: {
    body: '#f5900f',
    brow: 'stern',
    wear: ['clipboard'],
    perch: perch([-0.44, -0.33], [0.62, -0.82], { hand: 'r', dx: -0.08, dy: 0, hz: 0, every: 5, dur: 0.6 }),
    temperament: {
      idle: 'scan',
      tempo: 0.9,
      elasticity: 0.65,
      restHands: [-0.57, -0.31, 0.63, -0.43],
      headroom: 0.14,
    },
  },
  abacus: {
    body: '#16afc8',
    wear: ['glasses', 'beads'],
    perch: perch([-0.44, -0.33], [0.44, -0.34], {
      hand: 'r',
      dx: 0.1,
      dy: -0.68,
      hz: 0,
      every: 5.5,
      dur: 1.2,
    }),
    temperament: {
      idle: 'tick',
      tempo: 1.0,
      elasticity: 0.66,
      restHands: [-0.58, -0.33, 0.58, -0.33],
      headroom: 0.68,
    },
  },
  invert: {
    body: '#1fa588',
    brow: 'worry',
    mouth: 'wavy',
    wear: ['hourglass'],
    perch: perch([-0.42, -0.34], [0.42, -0.34], { hand: 'lr', dx: 0.03, dy: 0, hz: 9, every: 4.5, dur: 0.8 }),
    temperament: {
      idle: 'scan',
      tempo: 1.1,
      elasticity: 0.84,
      restHands: [-0.56, -0.35, 0.56, -0.35],
      headroom: 0.14,
    },
  },
  sentry: {
    body: '#1e2a45',
    plate: { fill: '#8ff0c8', ink: '#10203a' },
    wear: ['helmet', 'antenna'],
    perch: perch([-0.44, -0.33], [0.5, -0.86], { hand: 'r', dx: 0, dy: -0.04, hz: 0, every: 6, dur: 1.4 }),
    temperament: {
      idle: 'scan',
      tempo: 1.0,
      elasticity: 0.66,
      restHands: [-0.58, -0.32, 0.58, -0.32],
      headroom: 0.88,
    },
  },
  spring: {
    body: '#8d4fe0',
    wear: ['bandage', 'coil'],
    perch: perch([-0.36, -0.36], [0.5, -0.33], { hand: 'lr', dx: 0, dy: -0.16, hz: 2.2, every: 5, dur: 1.4 }),
    temperament: {
      idle: 'bounce',
      tempo: 0.86,
      elasticity: 1.45,
      restHands: [-0.66, -0.44, 0.66, -0.44],
      headroom: 0.24,
    },
  },
  compass: {
    body: '#b9773a',
    wear: ['compass'],
    perch: {
      ...perch([-0.44, -0.33], [0.44, -0.33], { hand: 'lr', dx: 0.04, dy: 0, hz: 0.7, every: 6, dur: 1.6 }),
      tilt: -0.16,
    },
    temperament: {
      idle: 'sway',
      tempo: 1.1,
      elasticity: 0.9,
      restHands: [-0.61, -0.34, 0.61, -0.34],
      restTilt: -0.05,
      headroom: 0.86,
    },
  },
  loop: {
    body: '#ec5642',
    cheeks: true,
    wear: ['heart', 'cycle'],
    perch: perch([-0.44, -0.33], [0.58, -0.94], { hand: 'r', dx: 0.08, dy: 0, hz: 2, every: 5, dur: 1.4 }),
    temperament: {
      idle: 'sway',
      tempo: 0.96,
      elasticity: 1.05,
      restHands: [-0.61, -0.35, 0.65, -0.47],
      headroom: 0.45,
    },
  },
}

/** 共 in a 24-unit box: two posts, two bars and two legs. */
const GONG_GLYPH = [
  'M7 3h3v13H7zM14 3h3v13h-3z',
  'M3 6.4h18v3H3zM2 13.6h20v3H2z',
  'M7.6 18h2.8l-3.1 4.8H4.5zM13.6 18h2.8l3.1 4.8h-2.8z',
]

/** What goes on the chest: an agent's official mark, 共 for 共字君, nothing for a personality (its badge is worn). */
export function chestPaths(kind: FigureKind): readonly string[] {
  if (kind === 'gong') return GONG_GLYPH
  return (AGENT_KINDS as string[]).includes(kind) ? AGENT_META[kind as AgentKind].mark : []
}

/** The figure a bot wears on the stage, from its face (see `faceOf`). */
export const figureOfFace = (face: FaceKey): FigureKind => face.replace(/^(agent|role)-/, '') as FigureKind

/** 0 → 1 → 0 over a beat of `dur` seconds every `every` seconds, eased in and out. */
const beat = (t: number, every: number, dur: number) => {
  const p = t % every
  return p < dur ? Math.sin((p / dur) * Math.PI) : 0
}

/** Glove targets while perched, at time `t` in seconds; null (reduced motion) is the rest pose. */
export function perchHands(kind: FigureKind, t: number | null): [number, number, number, number] {
  const { l, r, move } = LOOKS[kind].perch
  if (t === null) return [l[0], l[1], r[0], r[1]]
  const e = beat(t, move.every, move.dur)
  // One-sided swing, so a glove on the edge lifts off it and back instead of sinking behind it.
  const swing = move.hz ? (1 - Math.cos(t * move.hz * Math.PI * 2)) / 2 : 1
  const k = e * swing
  const ml = move.hand === 'l' || move.hand === 'lr' ? k : move.hand === 'alt' ? -k : 0
  const mr = move.hand === 'r' || move.hand === 'lr' || move.hand === 'alt' ? k : 0
  return [l[0] - move.dx * ml, l[1] + move.dy * ml, r[0] + move.dx * mr, r[1] + move.dy * mr]
}

/** Temperament-matched idle bob, volume-preserving squash, arm swing and sway tilt for the home stage canvas. */
export function stageIdleMotion(kind: FigureKind, tMs: number | null, phase: number, running = false) {
  const temp = LOOKS[kind].temperament
  if (tMs === null) return { bob: 0, squash: 1, arm: 0, tilt: temp.restTilt ?? 0 }
  const sec = tMs / 1000
  const period = running ? 0.55 : 2.5 * temp.tempo
  const wave = Math.sin(sec * ((Math.PI * 2) / period) + phase)
  const bob =
    temp.idle === 'float'
      ? -2.2 + wave * 1.9
      : temp.idle === 'bounce'
        ? -Math.abs(wave) * 2.5 * Math.min(1.3, temp.elasticity)
        : wave * 1.5
  const squash = 1 + (temp.idle === 'bounce' ? Math.abs(wave) * 0.04 : -wave * 0.022) * temp.elasticity
  const arm = Math.sin(sec * ((Math.PI * 2) / (2.4 * temp.tempo)) + phase) * 0.025 * temp.elasticity
  const swayTilt =
    temp.idle === 'sway'
      ? Math.sin(sec * ((Math.PI * 2) / (2.7 * temp.tempo)) + phase) * 0.055
      : temp.idle === 'scan'
        ? Math.sin(sec * ((Math.PI * 2) / (3.2 * temp.tempo)) + phase) * 0.04
        : temp.idle === 'nod'
          ? Math.sin(sec * ((Math.PI * 2) / (0.85 * temp.tempo)) + phase) * 0.035
          : 0
  return { bob, squash, arm, tilt: (temp.restTilt ?? 0) + swayTilt }
}
