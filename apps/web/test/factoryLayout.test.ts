import { describe, expect, it } from 'vitest'
import { LOUNGE, layoutCampus, pickGround } from '../src/features/factory/engine/layout'
import type {
  FactoryFigure,
  FactoryModel,
  FactoryStation,
  FactoryWorkshop,
} from '../src/features/factory/model'

const figure = (botId: string, o: Partial<FactoryFigure> = {}): FactoryFigure => ({
  id: botId,
  botId,
  name: botId,
  figurine: 'claude',
  ownerId: 'u1',
  mine: true,
  status: 'working',
  runId: `r-${botId}`,
  groupId: 'g',
  threadRootId: null,
  subagents: 0,
  ctxPercent: null,
  step: '',
  planDone: 0,
  planTotal: 0,
  needsMe: false,
  lastActivityAt: null,
  ...o,
})

const station = (id: string, figures: FactoryFigure[]): FactoryStation => ({
  id,
  groupId: 'g',
  threadRootId: null,
  title: null,
  figures,
})

const workshop = (id: string, stations: FactoryStation[]): FactoryWorkshop => ({
  id,
  name: id,
  kind: 'group',
  force: false,
  stations,
  attention: null,
})

const model = (o: Partial<FactoryModel>): FactoryModel => ({
  workshops: [],
  folded: [],
  lounge: [],
  idleOverflow: 0,
  owners: ['u1'],
  ...o,
})

const overlap = (
  a: { cx: number; cz: number; w: number; d: number },
  b: { cx: number; cz: number; w: number; d: number },
) => Math.abs(a.cx - b.cx) < (a.w + b.w) / 2 && Math.abs(a.cz - b.cz) < (a.d + b.d) / 2

describe('layoutCampus', () => {
  it('places workshops apart from each other and from the lounge', () => {
    const workshops = Array.from({ length: 9 }, (_, i) =>
      workshop(
        `g${i}`,
        Array.from({ length: (i % 4) + 1 }, (_, j) => station(`s${i}-${j}`, [figure(`b${i}${j}`)])),
      ),
    )
    const layout = layoutCampus(model({ workshops }))
    expect(layout.workshops).toHaveLength(9)
    const lounge = { cx: LOUNGE.cx, cz: LOUNGE.cz, w: LOUNGE.w, d: LOUNGE.d }
    layout.workshops.forEach((a, i) => {
      expect(overlap(a, lounge)).toBe(false)
      for (const b of layout.workshops.slice(i + 1)) expect(overlap(a, b)).toBe(false)
      for (const desk of a.desks) {
        expect(Math.abs(desk.x - a.cx)).toBeLessThan(a.w / 2)
        expect(Math.abs(desk.z - a.cz)).toBeLessThan(a.d / 2)
      }
    })
  })

  it('lays the same model out the same way', () => {
    const m = model({ workshops: [workshop('a', [station('s', [figure('b1')])]), workshop('b', [])] })
    expect(layoutCampus(m)).toEqual(layoutCampus(m))
  })

  it('seats several bots of one station around a round table, facing it', () => {
    const layout = layoutCampus(
      model({ workshops: [workshop('g', [station('s', [figure('b1'), figure('b2'), figure('b3')])])] }),
    )
    const desk = layout.workshops[0]?.desks[0]
    expect(desk?.round).toBe(true)
    expect(desk?.figures).toHaveLength(3)
    for (const f of desk?.figures ?? []) {
      const toDesk = Math.atan2(desk!.x - f.x, desk!.z - f.z)
      expect(Math.abs(Math.sin(toDesk - f.facing))).toBeLessThan(1e-6)
      expect(Math.cos(toDesk - f.facing)).toBeGreaterThan(0)
    }
  })

  it('fills lounge seats in order and folds idle groups at the edge', () => {
    const layout = layoutCampus(
      model({
        workshops: [workshop('g', [station('s', [figure('b1')])])],
        lounge: [
          { botId: 'i1', name: 'i1', figurine: 'codex', ownerId: 'u1', mine: true },
          { botId: 'i2', name: 'i2', figurine: 'kimi', ownerId: 'u2', mine: false },
        ],
        folded: [
          { id: 'f1', name: 'f1' },
          { id: 'f2', name: 'f2' },
        ],
      }),
    )
    expect(layout.lounge.map((s) => s.bot.botId)).toEqual(['i1', 'i2'])
    expect(new Set(layout.lounge.map((s) => `${s.x},${s.z}`)).size).toBe(2)
    expect(layout.folded).toHaveLength(2)
    const ws = layout.workshops[0]!
    for (const f of layout.folded) expect(overlap({ cx: f.x, cz: f.z, w: f.w, d: f.d }, ws)).toBe(false)
  })
})

describe('pickGround', () => {
  it('finds the desk, then the workshop, then a folded brick under a floor point', () => {
    const layout = layoutCampus(
      model({
        workshops: [workshop('g', [station('s', [figure('b1')])])],
        folded: [{ id: 'f1', name: 'f1' }],
      }),
    )
    const ws = layout.workshops[0]!
    const desk = ws.desks[0]!
    expect(pickGround(layout, desk.x, desk.z)).toMatchObject({ kind: 'desk', desk: { station: { id: 's' } } })
    expect(pickGround(layout, ws.cx - ws.w / 2 + 0.2, ws.cz + ws.d / 2 - 0.2)).toMatchObject({
      kind: 'workshop',
      workshop: { workshop: { id: 'g' } },
    })
    const brick = layout.folded[0]!
    expect(pickGround(layout, brick.x, brick.z)).toMatchObject({ kind: 'folded', folded: { id: 'f1' } })
    expect(pickGround(layout, 500, 500)).toBeNull()
  })
})
