import type { FactoryFigure, FactoryStation } from '../model'
import type { SpringCamera } from './camera'
import { drawErgonomicDesk } from './decorDesk'
import { drawPathBollard, drawPocketGardenIsland, drawWayfindingStele } from './decorPaths'
import { drawFicusTree, drawMonsteraPlanter, drawOliveTree, drawPlanterTrough } from './decorPlants'
import { drawWorkshopArchitecture } from './decorWorkshop'
import { actionOf, drawFigure, type FigureDraw } from './figurines'
import type { FigurineKey, GlbModel } from './glbLoader'
import { type CampusLayout, LOUNGE, type PlacedWorkshop } from './layout'
import { mix3, projectWorldToScreen, TRS, type Vec3 } from './math'
import { type DrawSink, MAT } from './renderer'
import { drawEnclosure, drawFoldedBrick, drawLounge } from './workshop'

/** Draws the whole campus for one frame, and answers what sits under the pointer. */

interface Rect {
  cx: number
  cz: number
  w: number
  d: number
}

interface Spot {
  x: number
  z: number
  hw: number
  hd: number
  isWalkway?: boolean
}

const LB = {
  cx: LOUNGE.cx,
  cz: LOUNGE.cz,
  w: LOUNGE.w,
  d: LOUNGE.d,
  minX: LOUNGE.cx - LOUNGE.w / 2,
  maxX: LOUNGE.cx + LOUNGE.w / 2,
  minZ: LOUNGE.cz - LOUNGE.d / 2,
  maxZ: LOUNGE.cz + LOUNGE.d / 2,
}

function extOf(groups: Rect[]) {
  let minX = LB.minX - 1.5
  let maxX = LB.maxX + 1.5
  for (const g of groups) {
    minX = Math.min(minX, g.cx - g.w * 0.5 - 1.5)
    maxX = Math.max(maxX, g.cx + g.w * 0.5 + 1.5)
  }
  return { maxX, cx: (minX + maxX) * 0.5 }
}

function isCourtyardSpotClear(
  groups: Rect[],
  wx: number,
  wz: number,
  halfW: number,
  halfD: number,
  placed: Spot[],
) {
  const loungePad = 0.65
  if (
    Math.abs(wx - LB.cx) < LB.w * 0.5 + halfW + loungePad &&
    Math.abs(wz - LB.cz) < LB.d * 0.5 + halfD + loungePad
  ) {
    return false
  }
  const grpPad = 0.62
  for (const g of groups) {
    if (
      Math.abs(wx - g.cx) < g.w * 0.5 + halfW + grpPad &&
      Math.abs(wz - g.cz) < g.d * 0.5 + halfD + grpPad
    ) {
      return false
    }
  }
  for (const p of placed) {
    if (Math.abs(wx - p.x) < p.hw + halfW + 0.55 && Math.abs(wz - p.z) < p.hd + halfD + 0.55) {
      return false
    }
  }
  return true
}

/** Paths, wayfinding, a pocket garden and plants in the free floor between the lounge and the workshops. */
function drawCourtyard(renderer: DrawSink, groups: Rect[], time: number, nb: number) {
  const placed: Spot[] = []
  const paverCol = [0.86 * (1 - nb) + 0.21 * nb, 0.83 * (1 - nb) + 0.22 * nb, 0.78 * (1 - nb) + 0.25 * nb]
  const brassCol = [0.78 * (1 - nb) + 0.62 * nb, 0.64 * (1 - nb) + 0.48 * nb, 0.38 * (1 - nb) + 0.26 * nb]
  const trimCol = [0.76 * (1 - nb) + 0.28 * nb, 0.77 * (1 - nb) + 0.3 * nb, 0.8 * (1 - nb) + 0.34 * nb]

  // 0. Corridor-Aligned Pedestrian Promenade (strictly in open corridor between Lounge & Workshop Col 1 — zero planters on pavers!)
  const promX = LB.maxX + 1.65
  const promLen = LB.d + 2.4
  const promCz = LB.cz + 0.35
  // Reserve walkway corridor so no courtyard prop ever lands on it
  placed.push({ x: promX, z: promCz, hw: 0.72, hd: promLen * 0.5, isWalkway: true })
  renderer.add(
    'slab',
    TRS(promX, 0.005, promCz, 0, 1.16, 0.008, promLen),
    paverCol,
    MAT.TRAVERTINE,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    TRS(promX - 0.59, 0.007, promCz, 0, 0.026, 0.006, promLen),
    trimCol,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )
  renderer.add(
    'sharpBox',
    TRS(promX + 0.59, 0.007, promCz, 0, 0.026, 0.006, promLen),
    trimCol,
    MAT.ALUMINUM,
    [0, 0, 0],
    1,
    0,
    false,
  )

  // Horizontal Avenue Spine connecting Lounge Promenade across to Right Workshop Column (strictly inside open corridor!)
  const ext = extOf(groups)
  const aveZ = LB.maxZ + 0.25
  const aveStartX = promX + 0.6
  const aveEndX = Math.max(aveStartX + 4.0, ext.maxX - 1.2)
  const segLen = 2.0
  for (let sx = aveStartX + segLen * 0.5; sx < aveEndX; sx += segLen) {
    const clearOfGroups = groups.every(
      (g) =>
        Math.abs(sx - g.cx) > g.w * 0.5 + segLen * 0.52 + 0.28 || Math.abs(aveZ - g.cz) > g.d * 0.5 + 0.86,
    )
    if (!clearOfGroups) continue
    placed.push({ x: sx, z: aveZ, hw: segLen * 0.5, hd: 0.56, isWalkway: true })
    renderer.add(
      'slab',
      TRS(sx, 0.005, aveZ, 0, segLen - 0.04, 0.008, 0.96),
      paverCol,
      MAT.TRAVERTINE,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'sharpBox',
      TRS(sx, 0.007, aveZ - 0.49, 0, segLen - 0.04, 0.006, 0.024),
      trimCol,
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'sharpBox',
      TRS(sx, 0.007, aveZ + 0.49, 0, segLen - 0.04, 0.006, 0.024),
      trimCol,
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
  }

  // Minimalist Apple-Park Campus Wayfinding Monolith at Lounge Promenade × Horizontal Avenue intersection
  const steleX = promX + 0.96
  const steleZ = aveZ - 0.82
  const steleClearLounge =
    Math.abs(steleX - LB.cx) > LB.w * 0.5 + 0.4 || Math.abs(steleZ - LB.cz) > LB.d * 0.5 + 0.4
  const steleClearGroups = groups.every(
    (g) => Math.abs(steleX - g.cx) > g.w * 0.5 + 0.48 || Math.abs(steleZ - g.cz) > g.d * 0.5 + 0.48,
  )
  if (steleClearLounge && steleClearGroups) {
    placed.push({ x: steleX, z: steleZ, hw: 0.36, hd: 0.36 })
    drawWayfindingStele(renderer, steleX, steleZ, nb, -0.35)
  }

  // Brushed-brass entrance threshold strips + clean travertine welcome pads at every Workshop's open front (+Z) entry
  for (const grp of groups) {
    const entryW = Math.min(2.1, grp.w * 0.44)
    const entryZ = grp.cz + grp.d * 0.5
    // Reserve entry pad area so courtyard troughs never block workshop doorways
    placed.push({ x: grp.cx, z: entryZ + 0.52, hw: entryW * 0.55, hd: 0.42 })
    renderer.add(
      'sharpBox',
      TRS(grp.cx, 0.012, entryZ + 0.07, 0, entryW, 0.012, 0.075),
      brassCol,
      MAT.ALUMINUM,
      [0, 0, 0],
      1,
      0,
      false,
    )
    renderer.add(
      'slab',
      TRS(grp.cx, 0.005, entryZ + 0.48, 0, entryW, 0.008, 0.68),
      paverCol,
      MAT.TRAVERTINE,
      [0, 0, 0],
      1,
      0,
      false,
    )
  }

  // Signature Apple-Park Pocket Garden Island in the open Central Courtyard Plaza (dynamically yields if workshops move!)
  const pocketCandidates: [number, number][] = [
    [7.6, aveZ + 2.35],
    [9.2, aveZ + 2.45],
    [ext.cx + 1.8, aveZ + 2.45],
    [LB.cx, LB.minZ - 2.35],
  ]
  for (const [px, pz] of pocketCandidates) {
    if (isCourtyardSpotClear(groups, px, pz, 1.48, 1.28, placed)) {
      placed.push({ x: px, z: pz, hw: 1.52, hd: 1.32 })
      drawPocketGardenIsland(renderer, px, pz, time, nb)
      break
    }
  }

  // Minimalist Architectural Path Bollards along Lounge Promenade & Central Avenue edges (deduplicated >= 1.0m from stele & fixtures!)
  const bollardSpots: [number, number][] = [
    [promX + 0.72, LB.cz - 2.6],
    [promX + 0.72, LB.cz + 0.4],
    [promX - 0.72, LB.cz + 3.2],
    [1.2, aveZ - 0.66],
    [5.6, aveZ - 0.66],
    [10.2, aveZ - 0.66],
  ]
  for (const [bx, bz] of bollardSpots) {
    // Check against Lounge, Workshops, and >= 1.0m clearance from any placed non-walkway fixture (stele, pads, garden, other bollards)
    const clearLounge = Math.abs(bx - LB.cx) > LB.w * 0.5 + 0.32 || Math.abs(bz - LB.cz) > LB.d * 0.5 + 0.32
    const clearGroups = groups.every(
      (g) => Math.abs(bx - g.cx) > g.w * 0.5 + 0.34 || Math.abs(bz - g.cz) > g.d * 0.5 + 0.34,
    )
    const clearPlaced = placed.every((p) => {
      if (p.isWalkway) return true
      const distOk = Math.hypot(bx - p.x, bz - p.z) >= 1.0
      const boxOk = Math.abs(bx - p.x) > p.hw + 0.28 || Math.abs(bz - p.z) > p.hd + 0.28
      return distOk && boxOk
    })
    if (clearLounge && clearGroups && clearPlaced) {
      placed.push({ x: bx, z: bz, hw: 0.2, hd: 0.2 })
      drawPathBollard(renderer, bx, bz, nb)
    }
  }

  const tryPlacePlant = (species: string, x: number, z: number, scale: number, seed: number) => {
    const r = 0.54 * scale
    if (!isCourtyardSpotClear(groups, x, z, r, r, placed)) return
    placed.push({ x, z, hw: r, hd: r })
    if (species === 'olive') drawOliveTree(renderer, x, z, scale, time, seed, 0, nb)
    else if (species === 'monstera') drawMonsteraPlanter(renderer, x, z, scale, time, seed, 0, nb)
    else drawFicusTree(renderer, x, z, scale, time, seed, 0, nb)
  }
  const tryPlaceTrough = (x: number, z: number, len: number, rotY: number) => {
    const isVert = Math.abs(Math.sin(rotY)) > 0.5
    const hw = isVert ? 0.3 : len * 0.52
    const hd = isVert ? len * 0.52 : 0.3
    if (!isCourtyardSpotClear(groups, x, z, hw, hd, placed)) return
    placed.push({ x, z, hw, hd })
    drawPlanterTrough(renderer, x, z, len, rotY, time, 0)
  }

  // 1. Lounge Promenade Botanicals (troughs tucked cleanly beside Lounge curb, NEVER on walkway!)
  tryPlacePlant('olive', LB.maxX + 0.72, LB.minZ - 0.95, 1.15, 11.2)
  tryPlacePlant('monstera', LB.maxX + 0.72, LB.maxZ + 0.95, 1.1, 15.7)
  // Soft botanical accents outside Lounge West/North/South corners
  tryPlacePlant('olive', LB.minX - 1.1, LB.minZ - 0.85, 1.08, 19.4)
  tryPlacePlant('monstera', LB.minX - 1.1, LB.maxZ + 0.85, 1.06, 23.1)

  // 2. Dynamic Multi-Species Courtyard Trees & Walkway Planter Troughs around Workshop Rows
  const speciesCycle = ['olive', 'monstera', 'ficus']
  groups.forEach((grp, idx) => {
    const seed = 31.0 + idx * 7.3
    const sp = speciesCycle[idx % speciesCycle.length] ?? 'olive'
    // North-East walkway accent botanical (alternating Olive / Monstera / Ficus!)
    tryPlacePlant(sp, grp.cx + grp.w * 0.5 + 1.25, grp.cz - grp.d * 0.5 - 0.42, 1.02 + (idx % 3) * 0.06, seed)
    // Walkway divider planter trough tucked safely in corridor away from front entrance pad
    tryPlaceTrough(grp.cx + grp.w * 0.22, grp.cz + grp.d * 0.5 + 1.48, Math.min(2.2, grp.w * 0.4), 0)
    // Occasional north corridor planter trough
    if (idx % 2 === 0) {
      tryPlaceTrough(grp.cx - grp.w * 0.22, grp.cz - grp.d * 0.5 - 1.25, 2.0, 0)
    }
  })
}

const OWNER_RINGS: Vec3[] = [
  [1.55, 0.98, 0.12],
  [0.12, 1.25, 0.92],
  [0.35, 0.68, 1.65],
  [0.85, 0.52, 1.55],
  [1.45, 0.42, 0.62],
  [0.32, 1.32, 0.48],
  [1.35, 0.65, 0.25],
  [0.22, 0.95, 1.45],
]

/** Owner ring color: the viewer (owners[0]) wears gold, colleagues the following hues. */
export const ringColor = (owners: string[], ownerId: string): Vec3 =>
  OWNER_RINGS[Math.max(0, owners.indexOf(ownerId)) % OWNER_RINGS.length] as Vec3

const DESK_COLOR: Record<'error' | 'approval' | 'question' | 'working', Vec3> = {
  error: [2.35, 0.25, 0.2],
  approval: [1.85, 1.05, 0.12],
  question: [1.25, 0.58, 2.35],
  working: [0.14, 1.22, 2.25],
}

function stationColor(station: FactoryStation): Vec3 {
  const has = (s: FactoryFigure['status']) => station.figures.some((f) => f.status === s)
  return DESK_COLOR[
    has('auth') ? 'error' : has('question') ? 'question' : has('approval') ? 'approval' : 'working'
  ]
}

const WORKER_SCALE = 0.66
const LOUNGE_SCALE = 0.6
/** Beyond this camera distance figures drop detail and name plates. */
export const FAR = 22

export interface FrameView {
  time: number
  night: number
  /** Hovered figure: a station figure id or `lounge:<botId>`. */
  hovered: string | null
  hoveredFolded: string | null
  /** Selection key (`run:` / `bot:` / `group:` + id), drawn like a hover. */
  selected: string | null
  owners: string[]
  model: (key: FigurineKey) => GlbModel | null
}

function drawFloor(renderer: DrawSink, camera: SpringCamera, night: number) {
  const size = Math.max(320, camera.dist * 14)
  const col = mix3([0.8, 0.795, 0.775], [0.105, 0.122, 0.158], night)
  renderer.add(
    'plane',
    TRS(camera.target[0], -0.002, camera.target[2], 0, size, 1, size),
    col,
    MAT.TERRAZZO,
    [0, 0, 0],
    1,
    0,
    false,
  )
}

function drawWorkshop(renderer: DrawSink, ws: PlacedWorkshop, v: FrameView, lod: FigureDraw['lod']) {
  ws.desks.forEach((desk, i) => {
    const ctx = Math.max(0, ...desk.station.figures.map((f) => f.ctxPercent ?? 0))
    drawErgonomicDesk(renderer, desk.x, desk.z, 0, {
      statusColor: stationColor(desk.station),
      ctxPercent: ctx,
      time: v.time,
      nightBlend: v.night,
      roundTable: desk.round,
      seed: i * 1.37 + 0.5,
    })
    desk.figures.forEach((p, j) => {
      const f = p.figure
      drawFigure(renderer, v.model(f.figurine), {
        x: p.x,
        baseY: 0.04,
        z: p.z,
        ry: p.facing,
        scale: WORKER_SCALE,
        ringColor: ringColor(v.owners, f.ownerId),
        mine: f.mine,
        action: actionOf(f.status, f.ctxPercent),
        subagents: f.subagents,
        ctxPercent: f.ctxPercent ?? 0,
        time: v.time,
        phase: (i * 3 + j) * 0.72,
        hovered: v.hovered === f.id || v.selected === `run:${f.runId}`,
        lod,
      })
    })
  })
  const state = { attention: ws.workshop.attention, working: ws.desks.length > 0, force: ws.workshop.force }
  drawEnclosure(renderer, ws, state, v.time, v.night)
  const statusColor = state.attention
    ? DESK_COLOR[state.attention]
    : state.force
      ? ([0.15, 1.75, 1.25] as Vec3)
      : ([0.14, 1.35, 2.5] as Vec3)
  drawWorkshopArchitecture(renderer, ws, { statusColor, time: v.time, nightBlend: v.night })
}

export function drawCampus(renderer: DrawSink, layout: CampusLayout, camera: SpringCamera, v: FrameView) {
  const lod = camera.dist > FAR ? 'low' : 'high'
  drawFloor(renderer, camera, v.night)
  const rects: Rect[] = [
    ...layout.workshops,
    ...layout.folded.map((f) => ({ cx: f.x, cz: f.z, w: f.w, d: f.d })),
  ]
  drawCourtyard(renderer, rects, v.time, v.night)
  drawLounge(renderer, v.time, v.night, layout.lounge.length)
  layout.lounge.forEach((s, i) => {
    let { x, z, facing } = s
    if (s.action === 'stroll_lounge') {
      const a = v.time * 0.72 + i
      x += Math.sin(a) * 0.28
      z += Math.cos(a) * 0.2
      facing = Math.atan2(Math.cos(a), -Math.sin(a))
    }
    const baseY =
      s.seat === 'bench' ? 0.285 : s.seat === 'recharge' ? 0.072 : s.seat === 'chat' ? 0.058 : 0.044
    drawFigure(renderer, v.model(s.bot.figurine), {
      x,
      baseY,
      z,
      ry: facing,
      scale: LOUNGE_SCALE,
      ringColor: ringColor(v.owners, s.bot.ownerId),
      mine: s.bot.mine,
      action: s.action,
      subagents: 0,
      ctxPercent: 0,
      time: v.time,
      phase: i * 1.15,
      hovered: v.hovered === `lounge:${s.bot.botId}` || v.selected === `bot:${s.bot.botId}`,
      lod,
    })
  })
  for (const ws of layout.workshops) drawWorkshop(renderer, ws, v, lod)
  for (const f of layout.folded)
    drawFoldedBrick(renderer, f, v.hoveredFolded === f.id || v.selected === `group:${f.id}`, v.night)
}

export type FigurePick =
  | { kind: 'figure'; figure: FactoryFigure; x: number; z: number }
  | { kind: 'lounge'; botId: string; name: string; x: number; z: number }

export const pickId = (p: FigurePick) => (p.kind === 'figure' ? p.figure.id : `lounge:${p.botId}`)

/** The figure nearest to viewport point (px, py) within 36 px of its chest. */
export function pickFigure(
  layout: CampusLayout,
  camera: SpringCamera,
  px: number,
  py: number,
): FigurePick | null {
  let best: FigurePick | null = null
  let bestD = 36
  const consider = (pick: FigurePick, y: number) => {
    const s = projectWorldToScreen([pick.x, y, pick.z], camera.vp, camera.width, camera.height)
    if (!s) return
    const d = Math.hypot(s.x - px, s.y - py)
    if (d < bestD) {
      bestD = d
      best = pick
    }
  }
  for (const ws of layout.workshops)
    for (const desk of ws.desks)
      for (const p of desk.figures) consider({ kind: 'figure', figure: p.figure, x: p.x, z: p.z }, 0.58)
  for (const s of layout.lounge)
    consider({ kind: 'lounge', botId: s.bot.botId, name: s.bot.name, x: s.x, z: s.z }, 0.54)
  return best
}
