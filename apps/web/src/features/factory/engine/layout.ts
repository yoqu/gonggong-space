import type { FactoryFigure, FactoryIdleBot, FactoryModel, FactoryStation, FactoryWorkshop } from '../model'
import type { Bounds2D } from './camera'

/** Where everything stands on the campus floor (metres; +X east, +Z south). Pure, so the same model lays out the same. */

export type LoungeAction = 'bench_swing' | 'chat_wave' | 'sip_coffee' | 'recharge_nap' | 'stroll_lounge'
export type SeatType = 'bench' | 'coffee' | 'recharge' | 'chat' | 'stroll'

const LOUNGE_CX = -8.6
const LOUNGE_CZ = 2.0

export const LOUNGE = {
  cx: LOUNGE_CX,
  cz: LOUNGE_CZ,
  w: 8.4,
  d: 7.4,
  /** Two sofas, the espresso bar, three recharge mats, a chatting pair and a stroller: 12 seats. */
  seats: [
    { dx: -1.98, dz: -0.74, facing: 0.04, action: 'bench_swing', type: 'bench' },
    { dx: -1.22, dz: -0.74, facing: -0.04, action: 'bench_swing', type: 'bench' },
    { dx: 1.02, dz: -0.74, facing: 0.12, action: 'chat_wave', type: 'bench' },
    { dx: 1.78, dz: -0.74, facing: -0.14, action: 'bench_swing', type: 'bench' },
    { dx: -1.48, dz: -2.12, facing: Math.PI, action: 'sip_coffee', type: 'coffee' },
    { dx: 0.08, dz: -2.12, facing: Math.PI - 0.14, action: 'sip_coffee', type: 'coffee' },
    { dx: -2.25, dz: 1.45, facing: 0.25, action: 'recharge_nap', type: 'recharge' },
    { dx: -0.55, dz: 1.55, facing: 0.0, action: 'recharge_nap', type: 'recharge' },
    { dx: 1.15, dz: 1.45, facing: -0.25, action: 'recharge_nap', type: 'recharge' },
    { dx: -0.15, dz: 0.15, facing: Math.PI * 0.42, action: 'chat_wave', type: 'chat' },
    { dx: 0.85, dz: 0.15, facing: -Math.PI * 0.42, action: 'chat_wave', type: 'chat' },
    { dx: 2.55, dz: 0.35, facing: -Math.PI * 0.5, action: 'stroll_lounge', type: 'stroll' },
  ] satisfies { dx: number; dz: number; facing: number; action: LoungeAction; type: SeatType }[],
} as const

export const LOUNGE_BOUNDS: Bounds2D = {
  minX: LOUNGE_CX - LOUNGE.w / 2,
  maxX: LOUNGE_CX + LOUNGE.w / 2,
  minZ: LOUNGE_CZ - LOUNGE.d / 2,
  maxZ: LOUNGE_CZ + LOUNGE.d / 2,
}

export interface PlacedFigure {
  figure: FactoryFigure
  x: number
  z: number
  facing: number
}

export interface PlacedDesk {
  station: FactoryStation
  x: number
  z: number
  round: boolean
  figures: PlacedFigure[]
}

export interface PlacedWorkshop {
  workshop: FactoryWorkshop
  cx: number
  cz: number
  w: number
  d: number
  repo: [number, number]
  desks: PlacedDesk[]
}

export interface PlacedLoungeBot {
  bot: FactoryIdleBot
  x: number
  z: number
  facing: number
  action: LoungeAction
  seat: SeatType
}

export interface PlacedFolded {
  id: string
  name: string
  x: number
  z: number
  w: number
  d: number
}

export interface CampusLayout {
  workshops: PlacedWorkshop[]
  lounge: PlacedLoungeBot[]
  folded: PlacedFolded[]
  bounds: Bounds2D
}

const snap = (v: number, step = 0.5) => Math.round(v / step) * step

interface Rect {
  cx: number
  cz: number
  w: number
  d: number
}

const overlaps = (a: Rect, b: Rect, pad: number) =>
  Math.abs(a.cx - b.cx) < (a.w + b.w) * 0.5 + pad && Math.abs(a.cz - b.cz) < (a.d + b.d) * 0.5 + pad

const LOUNGE_RECT: Rect = { cx: LOUNGE_CX, cz: LOUNGE_CZ, w: LOUNGE.w, d: LOUNGE.d }

/** First free slot scanning rows of columns (9.4 m stride leaves a walkway between them). */
function place(w: number, d: number, placed: Rect[]): [number, number] {
  const maxCols = placed.length < 6 ? 2 : Math.max(3, Math.ceil(Math.sqrt(placed.length + 2)))
  for (let ring = 0; ring < 100; ring++)
    for (let r = 0; r <= ring; r++)
      for (let c = 0; c < maxCols + Math.floor(ring / 4); c++) {
        const cand = { cx: snap(-1.5 + c * 9.4 + w * 0.5), cz: snap(-5.5 + r * 6.5 + d * 0.5), w, d }
        if (overlaps(cand, LOUNGE_RECT, 1.3)) continue
        if (placed.some((p) => overlaps(cand, p, 0.95))) continue
        return [cand.cx, cand.cz]
      }
  return [snap(-1.5 + placed.length * 9.4), -5.5]
}

function seat(station: FactoryStation, tx: number, tz: number): PlacedFigure[] {
  const n = station.figures.length
  if (n === 1) return station.figures.map((figure) => ({ figure, x: tx, z: tz + 0.5, facing: Math.PI }))
  const r = 0.68 + Math.max(0, n - 2) * 0.14
  return station.figures.map((figure, i) => {
    const a = Math.PI + (2 * Math.PI * i) / n
    const ox = r * Math.cos(a)
    const oz = r * Math.sin(a)
    return { figure, x: tx + ox, z: tz + oz, facing: Math.atan2(-ox, -oz) }
  })
}

export function layoutCampus(model: FactoryModel): CampusLayout {
  const workshops: PlacedWorkshop[] = []
  for (const workshop of model.workshops) {
    const n = workshop.stations.length
    const w = snap(1.8 + Math.max(1, Math.min(2, n)) * 2.5)
    const d = snap(1.2 + Math.max(1, Math.ceil(n / 2)) * 2.2)
    const [cx, cz] = place(w, d, workshops)
    workshops.push({
      workshop,
      cx,
      cz,
      w,
      d,
      repo: [cx - w * 0.5 + 0.85, cz],
      desks: workshop.stations.map((station, i) => {
        const x = cx - w * 0.5 + 2.6 + (i % 2) * 2.5
        const z = cz - d * 0.5 + 1.4 + Math.floor(i / 2) * 2.2
        return { station, x, z, round: station.figures.length > 1, figures: seat(station, x, z) }
      }),
    })
  }

  const lounge: PlacedLoungeBot[] = model.lounge.slice(0, LOUNGE.seats.length).map((bot, i) => {
    const s = LOUNGE.seats[i] as (typeof LOUNGE.seats)[number]
    return { bot, x: LOUNGE_CX + s.dx, z: LOUNGE_CZ + s.dz, facing: s.facing, action: s.action, seat: s.type }
  })

  const right = Math.max(LOUNGE_BOUNDS.maxX, ...workshops.map((p) => p.cx + p.w / 2))
  const top = Math.min(-5.5, ...workshops.map((p) => p.cz - p.d / 2))
  const folded: PlacedFolded[] = model.folded.map((g, i) => ({
    id: g.id,
    name: g.name,
    x: right + 3 + (i % 4) * 1.7,
    z: top + 0.45 + Math.floor(i / 4) * 1.2,
    w: 1.4,
    d: 0.9,
  }))

  const rects: Rect[] = [
    LOUNGE_RECT,
    ...workshops,
    ...folded.map((f) => ({ cx: f.x, cz: f.z, w: f.w, d: f.d })),
  ]
  const bounds: Bounds2D = {
    minX: Math.min(...rects.map((r) => r.cx - r.w / 2)) - 1.5,
    maxX: Math.max(...rects.map((r) => r.cx + r.w / 2)) + 1.5,
    minZ: Math.min(...rects.map((r) => r.cz - r.d / 2)) - 1.5,
    maxZ: Math.max(...rects.map((r) => r.cz + r.d / 2)) + 1.5,
  }
  return { workshops, lounge, folded, bounds }
}

export type GroundPick =
  | { kind: 'desk'; desk: PlacedDesk; workshop: PlacedWorkshop }
  | { kind: 'workshop'; workshop: PlacedWorkshop }
  | { kind: 'folded'; folded: PlacedFolded }

/** What lies on the floor at (x, z): a desk beats the workshop around it. */
export function pickGround(layout: CampusLayout, x: number, z: number): GroundPick | null {
  for (const ws of layout.workshops) {
    if (Math.abs(x - ws.cx) > ws.w / 2 || Math.abs(z - ws.cz) > ws.d / 2) continue
    const desk = ws.desks.find((dk) => Math.hypot(x - dk.x, z - dk.z) < (dk.round ? 0.9 : 0.75))
    return desk ? { kind: 'desk', desk, workshop: ws } : { kind: 'workshop', workshop: ws }
  }
  const folded = layout.folded.find((f) => Math.abs(x - f.x) <= f.w / 2 && Math.abs(z - f.z) <= f.d / 2)
  return folded ? { kind: 'folded', folded } : null
}

/** Where a selection key (`run:` / `bot:` / `group:` + id, or `lounge`) stands, with a camera distance that shows it whole. */
export function placeOf(layout: CampusLayout, key: string): { x: number; z: number; dist: number } | null {
  if (key === 'lounge') return { x: LOUNGE.cx, z: LOUNGE.cz, dist: 13 }
  const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)]
  if (kind === 'run')
    for (const ws of layout.workshops)
      for (const d of ws.desks)
        for (const p of d.figures) if (p.figure.runId === id) return { x: p.x, z: p.z, dist: 9 }
  if (kind === 'bot') {
    const s = layout.lounge.find((b) => b.bot.botId === id)
    return s ? { x: s.x, z: s.z, dist: 9 } : null
  }
  if (kind === 'group') {
    const ws = layout.workshops.find((w) => w.workshop.id === id)
    if (ws) return { x: ws.cx, z: ws.cz, dist: Math.max(10, Math.max(ws.w, ws.d) * 1.5) }
    const f = layout.folded.find((b) => b.id === id)
    return f ? { x: f.x, z: f.z, dist: 10 } : null
  }
  return null
}
