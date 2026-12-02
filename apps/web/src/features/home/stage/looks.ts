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
}

const GRIP: [Point, Point] = [
  [-0.44, -0.33],
  [0.44, -0.33],
]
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
  },
  codebuddy: {
    body: agentBody('codebuddy'),
    gradient: ['#2ea99d', '#6c4dff'],
    wear: ['hood'],
    perch: perch([-0.46, -0.34], [0.5, -0.52], { hand: 'r', dx: 0, dy: 0.06, hz: 0, every: 5.5, dur: 0.8 }),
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
  },
  deepseek: {
    body: agentBody('deepseek'),
    wear: ['wave'],
    perch: perch([-0.44, -0.33], [0.6, -0.62], { hand: 'r', dx: 0, dy: -0.05, hz: 0, every: 5, dur: 0.9 }),
  },
  antigravity: {
    body: agentBody('antigravity'),
    wear: ['halo'],
    perch: perch([-0.62, -0.5], [0.62, -0.5], { hand: 'lr', dx: 0, dy: -0.28, hz: 0, every: 6, dur: 1.1 }),
  },
  opencode: {
    body: agentBody('opencode'),
    plate: { fill: '#444a55', ink: '#f4f6fb' },
    wear: ['led'],
    perch: perch([-0.38, -0.34], [0.38, -0.34], { hand: 'alt', dx: 0, dy: -0.05, hz: 5, every: 5, dur: 1 }),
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
  },
  kimi: {
    body: agentBody('kimi'),
    ink: LIGHT,
    wear: ['moon'],
    perch: perch([-0.3, -0.34], [0.46, -0.33], { hand: 'l', dx: -0.1, dy: 0, hz: 0, every: 6.5, dur: 1 }),
  },
  goose: {
    body: agentBody('goose'),
    ink: LIGHT,
    mouth: 'beak',
    wear: ['feathers'],
    perch: perch([-0.7, -0.56], [0.7, -0.56], { hand: 'alt', dx: 0, dy: -0.12, hz: 3.5, every: 5, dur: 1.2 }),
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
  },
  hammock: {
    body: '#8792f2',
    cheeks: true,
    wear: ['cloudScarf', 'thought'],
    perch: perch([-0.44, -0.33], [0.44, -0.33], { hand: 'lr', dx: 0, dy: -0.03, hz: 0.5, every: 7, dur: 2 }),
  },
  braces: {
    body: '#7b818c',
    brow: 'stern',
    wear: ['braces'],
    perch: perch([-0.5, -0.33], [0.42, -0.36], { hand: 'r', dx: 0, dy: -0.07, hz: 6, every: 4, dur: 1.2 }),
  },
  focus: {
    body: '#3d32b6',
    ink: LIGHT,
    wear: ['headphones', 'flame'],
    perch: perch([-0.44, -0.33], [0.5, -0.74], { hand: 'r', dx: 0, dy: 0.03, hz: 2, every: 5, dur: 2 }),
  },
  steps: {
    body: '#55bf3c',
    wear: ['sprout'],
    perch: perch([-0.4, -0.34], [0.4, -0.34], { hand: 'lr', dx: 0, dy: -0.1, hz: 3, every: 4.5, dur: 1.2 }),
  },
  blank: {
    body: '#ef89b0',
    cheeks: true,
    wear: ['sakura', 'collar'],
    perch: perch([-0.42, -0.58], [0.42, -0.33], { hand: 'l', dx: 0, dy: -0.03, hz: 0.6, every: 7, dur: 2 }),
  },
  no: {
    body: '#f5900f',
    brow: 'stern',
    wear: ['clipboard'],
    perch: perch([-0.44, -0.33], [0.62, -0.82], { hand: 'r', dx: -0.08, dy: 0, hz: 0, every: 5, dur: 0.6 }),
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
  },
  invert: {
    body: '#1fa588',
    brow: 'worry',
    mouth: 'wavy',
    wear: ['hourglass'],
    perch: perch([-0.42, -0.34], [0.42, -0.34], { hand: 'lr', dx: 0.03, dy: 0, hz: 9, every: 4.5, dur: 0.8 }),
  },
  sentry: {
    body: '#1e2a45',
    plate: { fill: '#8ff0c8', ink: '#10203a' },
    wear: ['helmet', 'antenna'],
    perch: perch([-0.44, -0.33], [0.5, -0.86], { hand: 'r', dx: 0, dy: -0.04, hz: 0, every: 6, dur: 1.4 }),
  },
  spring: {
    body: '#8d4fe0',
    wear: ['bandage', 'coil'],
    perch: perch([-0.36, -0.36], [0.5, -0.33], { hand: 'lr', dx: 0, dy: -0.16, hz: 2.2, every: 5, dur: 1.4 }),
  },
  compass: {
    body: '#b9773a',
    wear: ['compass'],
    perch: {
      ...perch([-0.44, -0.33], [0.44, -0.33], { hand: 'lr', dx: 0.04, dy: 0, hz: 0.7, every: 6, dur: 1.6 }),
      tilt: -0.16,
    },
  },
  loop: {
    body: '#ec5642',
    cheeks: true,
    wear: ['heart', 'cycle'],
    perch: perch([-0.44, -0.33], [0.58, -0.94], { hand: 'r', dx: 0.08, dy: 0, hz: 2, every: 5, dur: 1.4 }),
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

/** The rest of the 25 characters, as decoration around the bots already on the stage: each kind once. */
export function castOf(onStage: readonly FigureKind[]) {
  return FIGURE_KINDS.filter((k) => !onStage.includes(k)).map((kind) => ({
    id: `cast:${kind}`,
    kind,
    tint: LOOKS[kind].body,
    state: 'online' as const,
    pickable: false,
  }))
}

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
