import { describe, expect, it } from 'vitest'
import type { FactoryFigure, FactoryModel, FactoryWorkshop } from '../src/features/factory/model'
import {
  campusStats,
  latestFigure,
  onlyMine,
  pendingFigures,
  plateLevel,
  tallyText,
  tallyWorkshop,
} from '../src/features/factory/summary'

const fig = (id: string, o: Partial<FactoryFigure> = {}): FactoryFigure => ({
  id,
  botId: id,
  name: id,
  figurine: 'claude',
  ownerId: 'u1',
  mine: true,
  status: 'working',
  runId: `r-${id}`,
  groupId: 'g1',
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

const ws = (id: string, figures: FactoryFigure[]): FactoryWorkshop => ({
  id,
  name: id,
  kind: 'group',
  force: false,
  attention: null,
  stations: figures.map((f) => ({
    id: `${id}:${f.id}`,
    groupId: id,
    threadRootId: null,
    title: null,
    figures: [f],
  })),
})

const model = (workshops: FactoryWorkshop[], o: Partial<FactoryModel> = {}): FactoryModel => ({
  workshops,
  folded: [],
  lounge: [],
  idleOverflow: 0,
  owners: ['u1'],
  ...o,
})

describe('workshop tally', () => {
  it('counts working, waiting and failing bots and sums their plans', () => {
    const tally = tallyWorkshop(
      ws('g1', [
        fig('a', { planDone: 1, planTotal: 4 }),
        fig('b', { status: 'subagents', planDone: 2, planTotal: 2 }),
        fig('c', { status: 'approval' }),
        fig('d', { status: 'question' }),
        fig('e', { status: 'auth' }),
      ]),
    )
    expect(tally).toEqual({ working: 2, waiting: 2, failing: 1, planDone: 3, planTotal: 6 })
    expect(tallyText(tally)).toBe('2 施工 · 2 待审 · 1 异常')
    expect(tallyText({ working: 1, waiting: 0, failing: 0, planDone: 0, planTotal: 0 })).toBe('1 施工')
  })
})

describe('campus helpers', () => {
  const m = model(
    [
      ws('g1', [
        fig('a', { lastActivityAt: '2026-11-29T01:00:00Z' }),
        fig('b', { mine: false, needsMe: true, status: 'approval', lastActivityAt: '2026-11-29T02:00:00Z' }),
      ]),
      ws('g2', [fig('c', { mine: false, groupId: 'g2' })]),
    ],
    {
      lounge: [
        { botId: 'x', name: 'x', figurine: 'claude', ownerId: 'u1', mine: true },
        { botId: 'y', name: 'y', figurine: 'claude', ownerId: 'u2', mine: false },
      ],
      idleOverflow: 3,
    },
  )

  it('counts bots at work, idle bots and active groups', () => {
    expect(campusStats(m)).toEqual({ working: 3, idle: 5, groups: 2 })
  })

  it('keeps only the viewer’s bots, folding groups left without them', () => {
    const mine = onlyMine(m)
    expect(mine.workshops.map((w) => w.id)).toEqual(['g1'])
    expect(mine.workshops[0]?.stations.flatMap((s) => s.figures).map((f) => f.id)).toEqual(['a'])
    expect(mine.folded).toEqual([{ id: 'g2', name: 'g2' }])
    expect(mine.lounge.map((b) => b.botId)).toEqual(['x'])
  })

  it('lists what waits on the viewer and finds the latest activity', () => {
    expect(pendingFigures(m).map((f) => f.id)).toEqual(['b'])
    expect(latestFigure(m)?.id).toBe('b')
    expect(latestFigure(model([]))).toBeNull()
  })

  it('picks the plate detail by distance; a selected bot always shows its bubble', () => {
    expect(plateLevel(30, false)).toBe('far')
    expect(plateLevel(16, false)).toBe('mid')
    expect(plateLevel(8, false)).toBe('near')
    expect(plateLevel(30, true)).toBe('near')
  })
})
