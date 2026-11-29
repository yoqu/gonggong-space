import type { BotDto, GroupBotStateDto, GroupDto, RunDto } from '@gonggong/protocol'
import { describe, expect, it } from 'vitest'
import {
  buildFactory,
  type FactoryInput,
  LOUNGE_SEATS,
  mergeRun,
  stationHref,
} from '../src/features/factory/adapter'

const group = (o: Partial<GroupDto>): GroupDto =>
  ({
    id: 'g1',
    teamId: 't1',
    name: '支付重构',
    kind: 'group',
    mode: 'partition',
    pinned: false,
    botIds: [],
    liveRunIds: [],
    liveRuns: [],
    ...o,
  }) as GroupDto

const bot = (o: Partial<BotDto>): BotDto =>
  ({
    id: 'b1',
    name: 'Claude',
    ownerId: 'u1',
    agentKind: 'claude',
    avatar: 'role-gong',
    followAgent: true,
    presence: 'online',
    ...o,
  }) as BotDto

const run = (o: Partial<RunDto>): RunDto =>
  ({
    id: 'r1',
    groupId: 'g1',
    botId: 'b1',
    threadRootId: null,
    status: 'running',
    step: '',
    delegation: { subagents: 0, subagentsRunning: 0, tasksRunning: 0 },
    ...o,
  }) as RunDto

const input = (o: Partial<FactoryInput>): FactoryInput => ({
  groups: [],
  bots: [],
  runs: [],
  threads: {},
  botStates: {},
  liveContexts: {},
  ...o,
})

describe('buildFactory', () => {
  it('turns groups with work into workshops and threads into stations', () => {
    const m = buildFactory(
      input({
        groups: [group({ id: 'g1' }), group({ id: 'g2', name: '静默群' })],
        bots: [bot({ id: 'b1' }), bot({ id: 'b2', name: 'Codex', agentKind: 'codex', ownerId: 'u2' })],
        runs: [
          run({ id: 'r1', botId: 'b1', threadRootId: 'm1' }),
          run({ id: 'r2', botId: 'b2', threadRootId: 'm1', status: 'awaiting_approval' }),
          run({ id: 'r3', botId: 'b1', threadRootId: null }),
        ],
        threads: { m1: { groupId: 'g1', title: '退款对账' } },
      }),
      'u1',
    )
    expect(m.workshops.map((w) => w.id)).toEqual(['g1'])
    expect(m.folded).toEqual([{ id: 'g2', name: '静默群' }])
    const [ws] = m.workshops
    expect(ws?.attention).toBe('approval')
    expect(ws?.stations.map((s) => [s.title, s.figures.map((f) => [f.botId, f.status])])).toEqual([
      [
        '退款对账',
        [
          ['b1', 'working'],
          ['b2', 'approval'],
        ],
      ],
      [null, [['b1', 'working']]],
    ])
    expect(ws?.stations[0]?.figures[0]).toMatchObject({ runId: 'r1', threadRootId: 'm1', mine: true })
  })

  it('copies a bot working in several groups into each of them and keeps it out of the lounge', () => {
    const m = buildFactory(
      input({
        groups: [group({ id: 'g1' }), group({ id: 'g2', name: '密钥管理' })],
        bots: [bot({ id: 'b1' })],
        runs: [run({ id: 'r1', groupId: 'g1' }), run({ id: 'r2', groupId: 'g2' })],
      }),
      'u1',
    )
    expect(
      m.workshops.flatMap((w) => w.stations.flatMap((s) => s.figures.map((f) => [w.id, f.botId]))),
    ).toEqual([
      ['g1', 'b1'],
      ['g2', 'b1'],
    ])
    expect(m.lounge).toEqual([])
  })

  it('falls back to the live runs of the group list while full runs are not loaded', () => {
    const m = buildFactory(
      input({
        groups: [
          group({
            liveRuns: [{ id: 'r9', botId: 'b1', status: 'awaiting_answer', needsMe: false }],
          }),
        ],
        bots: [bot({ id: 'b1' })],
      }),
      'u1',
    )
    expect(m.workshops[0]?.stations[0]?.figures[0]).toMatchObject({ runId: 'r9', status: 'question' })
    expect(m.workshops[0]?.attention).toBe('question')
  })

  it('maps run states to figure states and drops ended runs', () => {
    const m = buildFactory(
      input({
        groups: [group({})],
        bots: ['b1', 'b2', 'b3', 'b4', 'b5'].map((id) => bot({ id })),
        runs: [
          run({ id: 'r1', botId: 'b1', errorKind: 'auth' }),
          run({ id: 'r2', botId: 'b2', delegation: { subagents: 3, subagentsRunning: 2, tasksRunning: 0 } }),
          run({ id: 'r3', botId: 'b3', status: 'queued' }),
          run({ id: 'r4', botId: 'b4', status: 'completed' }),
          run({ id: 'r5', botId: 'b5', status: 'offline_wait' }),
        ],
      }),
      'u1',
    )
    const figures = m.workshops[0]?.stations.flatMap((s) => s.figures) ?? []
    expect(figures.map((f) => [f.botId, f.status, f.subagents])).toEqual([
      ['b1', 'auth', 0],
      ['b2', 'subagents', 2],
      ['b3', 'queued', 0],
      ['b5', 'offline_wait', 0],
    ])
    expect(m.workshops[0]?.attention).toBe('error')
    expect(m.lounge.map((b) => b.botId)).toEqual(['b4'])
  })

  it('seats idle bots in the 12-seat lounge, mine and online first, and counts the rest', () => {
    const bots = Array.from({ length: 15 }, (_, i) =>
      bot({
        id: `b${i}`,
        name: `Bot ${String(i).padStart(2, '0')}`,
        ownerId: i === 14 ? 'u1' : 'u2',
        presence: i === 0 ? 'offline' : 'online',
      }),
    )
    const m = buildFactory(input({ bots }), 'u1')
    expect(LOUNGE_SEATS).toBe(12)
    expect(m.lounge).toHaveLength(12)
    expect(m.lounge[0]?.botId).toBe('b14')
    expect(m.lounge.some((b) => b.botId === 'b0')).toBe(false)
    expect(m.idleOverflow).toBe(3)
  })

  it('wears the agent figure or the chosen role', () => {
    const m = buildFactory(
      input({
        bots: [
          bot({ id: 'b1', agentKind: 'codex', followAgent: true }),
          bot({ id: 'b2', agentKind: 'codex', followAgent: false, avatar: 'role-compass' }),
        ],
      }),
      'u1',
    )
    expect(m.lounge.map((b) => b.figurine)).toEqual(['codex', 'role-compass'])
  })

  it('keeps pinned groups open without work, skips idle DMs and 作品空间', () => {
    const m = buildFactory(
      input({
        groups: [
          group({ id: 'g1', pinned: true }),
          group({ id: 'd1', kind: 'dm' }),
          group({ id: 'w1', kind: 'works' }),
          group({ id: 'd2', kind: 'dm', name: 'Claude' }),
        ],
        bots: [bot({ id: 'b1' })],
        runs: [run({ id: 'r1', groupId: 'd2' })],
      }),
      'u1',
    )
    expect(m.workshops.map((w) => [w.id, w.stations.length])).toEqual([
      ['g1', 0],
      ['d2', 1],
    ])
    expect(m.folded).toEqual([])
  })

  it('reads context occupancy per group, the load-time live context when the group has none', () => {
    const state = (used: number) => ({ botId: 'b1', context: { used, size: 200_000 } }) as GroupBotStateDto
    const m = buildFactory(
      input({
        groups: [group({ id: 'g1' }), group({ id: 'g2', name: '二群' })],
        bots: [bot({ id: 'b1' })],
        runs: [run({ id: 'r1', groupId: 'g1' }), run({ id: 'r2', groupId: 'g2' })],
        botStates: { g1: [state(50_000)], g2: [{ botId: 'b1', context: null } as GroupBotStateDto] },
        liveContexts: { r1: { used: 10_000, size: 200_000 }, r2: { used: 150_000, size: 200_000 } },
      }),
      'u1',
    )
    const pct = (g: string) => m.workshops.find((w) => w.id === g)?.stations[0]?.figures[0]?.ctxPercent
    expect(pct('g1')).toBe(25)
    expect(pct('g2')).toBe(75)
  })
})

describe('mergeRun', () => {
  it('replaces a known run, adds a live one and drops one that ended', () => {
    const runs = [run({ id: 'r1', status: 'running' }), run({ id: 'r2' })]
    const updated = mergeRun(runs, run({ id: 'r1', status: 'awaiting_approval' }))
    expect(updated.map((r) => [r.id, r.status])).toEqual([
      ['r1', 'awaiting_approval'],
      ['r2', 'running'],
    ])
    expect(mergeRun(updated, run({ id: 'r3' })).map((r) => r.id)).toEqual(['r1', 'r2', 'r3'])
    expect(mergeRun(updated, run({ id: 'r2', status: 'completed' })).map((r) => r.id)).toEqual(['r1'])
    expect(mergeRun(updated, run({ id: 'r4', status: 'completed' }))).toBe(updated)
  })
})

describe('stationHref', () => {
  it('carries the live step, plan progress, last activity and whether the viewer must act', () => {
    const m = buildFactory(
      input({
        groups: [
          group({ id: 'g1' }),
          group({
            id: 'g2',
            liveRuns: [{ id: 'r9', botId: 'b2', status: 'awaiting_approval', needsMe: true }],
          }),
        ],
        bots: [bot({ id: 'b1', ownerId: 'u1' }), bot({ id: 'b2', ownerId: 'u2' })],
        runs: [
          run({
            id: 'r1',
            step: '读取 a.ts',
            stepI18n: { key: '读取 {path}', params: { path: 'a.ts' } },
            lastActivityAt: '2026-11-29T01:00:00.000Z',
            plan: [
              { content: 'a', status: 'completed' },
              { content: 'b', status: 'in_progress' },
              { content: 'c', status: 'pending' },
            ],
            status: 'awaiting_approval',
            originUserId: 'u3',
            approvals: [{ status: 'pending', title: 'Bash', detail: 'rm -rf' }],
            questions: [],
          } as unknown as Partial<RunDto>),
        ],
      }),
      'u1',
    )
    const [f] = m.workshops[0]?.stations[0]?.figures ?? []
    expect(f).toMatchObject({
      step: '读取 a.ts',
      stepI18n: { key: '读取 {path}', params: { path: 'a.ts' } },
      planDone: 1,
      planTotal: 3,
      needsMe: true,
      lastActivityAt: '2026-11-29T01:00:00.000Z',
    })
    const [other] = m.workshops[1]?.stations[0]?.figures ?? []
    expect(other).toMatchObject({ step: '', planDone: 0, planTotal: 0, needsMe: true, lastActivityAt: null })
  })

  it('links into the thread and run when known', () => {
    expect(stationHref('g1', 'm1', 'r1')).toBe('/g/g1?thread=m1&run=r1')
    expect(stationHref('g1', null, 'r1')).toBe('/g/g1?run=r1')
    expect(stationHref('g1', null, null)).toBe('/g/g1')
  })
})
