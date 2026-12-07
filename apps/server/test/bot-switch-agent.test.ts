import type { BotDto, WebEvent } from '@gonggong/protocol'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DaemonConn } from '../src/daemon/hub.js'
import { bots, groupBots, messages, runs, threadSessions } from '../src/db/schema.js'
import { createTestApp, type TestApp } from './support/app.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const AGENTS = [
  {
    kind: 'claude',
    available: true,
    version: '2.1.4',
    path: '/bin/claude',
    minVersion: '2.0.0',
    catalog: {
      current: 'claude-sonnet-4-6',
      models: [
        {
          value: 'claude-sonnet-4-6',
          name: 'Sonnet 4.6',
          efforts: [{ value: 'high', name: 'High' }],
          effort: 'high',
        },
      ],
      efforts: [{ value: 'high', name: 'High' }],
      effort: 'high',
    },
  },
  {
    kind: 'codex',
    available: true,
    version: '0.114.0',
    path: '/bin/codex',
    minVersion: '0.110.0',
    catalog: {
      current: 'gpt-5.4',
      models: [
        {
          value: 'gpt-5.4',
          name: 'GPT-5.4',
          efforts: [{ value: 'medium', name: 'Medium' }],
          effort: 'medium',
        },
      ],
      efforts: [{ value: 'medium', name: 'Medium' }],
      effort: 'medium',
    },
  },
]

const fakeConn: DaemonConn = { send() {}, close() {} }

async function actor(o: Parameters<TestApp['seed']['user']>[0] = {}) {
  const user = await t.seed.user(o)
  const cookie = await t.seed.cookie(user.id)
  const req = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    t.app.inject({ method, url, payload, headers: { cookie } })
  return { user, req }
}

describe('PATCH /api/bots/:id (agentKind switch)', () => {
  it('allows the owner to switch agentKind and resets sessions, overrides, and agentSettings', async () => {
    const owner = await actor({ name: '王磊' })
    const { machine } = await t.seed.machine(owner.user.id, { agents: AGENTS })
    const bot = await t.seed.bot({
      ownerId: owner.user.id,
      machineId: machine.id,
      agentKind: 'claude',
      model: 'claude-sonnet-4-6',
      effort: 'high',
      agentSettings: { thinking: 'true' },
    })
    const group = await t.seed.group({
      createdBy: owner.user.id,
      memberIds: [owner.user.id],
      botIds: [bot.id],
    })
    const [root] = await t.db
      .insert(messages)
      .values({ groupId: group.id, kind: 'user', authorUserId: owner.user.id, body: 'hi' })
      .returning()
    await t.db
      .update(groupBots)
      .set({
        sessionId: 'claude-sess-1',
        contextUsage: { used: 1000, size: 200000 },
        agentCommands: [{ name: 'compact', description: 'Compact' }],
        model: 'claude-sonnet-4-6',
        effort: 'high',
      })
      .where(and(eq(groupBots.groupId, group.id), eq(groupBots.botId, bot.id)))
    await t.db.insert(threadSessions).values({
      rootMessageId: root!.id,
      botId: bot.id,
      sessionId: 'claude-thread-1',
    })

    const seen: WebEvent[] = []
    t.ctx.bus.attach(owner.user.id, (e) => seen.push(e))

    const res = await owner.req('PATCH', `/api/bots/${bot.id}`, { agentKind: 'codex' })
    expect(res.statusCode, res.body).toBe(200)
    const updated = res.json<BotDto>()
    expect(updated).toMatchObject({
      agentKind: 'codex',
      model: null,
      effort: null,
      agentSettings: {},
      agentVersion: '0.114.0',
    })

    const [gb] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, group.id), eq(groupBots.botId, bot.id)))
    expect(gb).toMatchObject({
      sessionId: null,
      contextUsage: null,
      newSessionReason: 'config_changed',
      agentCommands: [],
      model: null,
      effort: null,
    })

    const [ts] = await t.db
      .select()
      .from(threadSessions)
      .where(and(eq(threadSessions.rootMessageId, root!.id), eq(threadSessions.botId, bot.id)))
    expect(ts).toMatchObject({
      sessionId: null,
      newSessionReason: 'config_changed',
    })

    expect(seen.some((e) => e.t === 'group.botState' && e.groupId === group.id)).toBe(true)
  })

  it('forbids sysadmins from switching another member bot agentKind', async () => {
    const admin = await actor({ role: 'sysadmin' })
    const owner = await t.seed.user()
    const { machine } = await t.seed.machine(owner.id, { agents: AGENTS })
    const bot = await t.seed.bot({ ownerId: owner.id, machineId: machine.id, agentKind: 'claude' })

    const res = await admin.req('PATCH', `/api/bots/${bot.id}`, { agentKind: 'codex' })
    expect(res.statusCode).toBe(403)
  })

  it('rejects switching to an agent unsupported by the connected daemon', async () => {
    const owner = await actor()
    const { machine } = await t.seed.machine(owner.user.id, { agents: AGENTS })
    const bot = await t.seed.bot({ ownerId: owner.user.id, machineId: machine.id, agentKind: 'claude' })
    // Online daemon without 'kimi' feature (kimi requires client feature 'kimi').
    t.ctx.hub.register(machine.id, fakeConn, ['providers'])

    const res = await owner.req('PATCH', `/api/bots/${bot.id}`, { agentKind: 'kimi' })
    expect(res.statusCode).toBe(409)
  })

  it('allows switching while a run is live and prevents stale sessionId writeback on run.done', async () => {
    const owner = await actor()
    const { machine } = await t.seed.machine(owner.user.id, { agents: AGENTS })
    const bot = await t.seed.bot({ ownerId: owner.user.id, machineId: machine.id, agentKind: 'claude' })
    const group = await t.seed.group({
      createdBy: owner.user.id,
      memberIds: [owner.user.id],
      botIds: [bot.id],
    })
    const [msg] = await t.db
      .insert(messages)
      .values({ groupId: group.id, kind: 'user', authorUserId: owner.user.id, body: 'hello' })
      .returning()
    const [run] = await t.db
      .insert(runs)
      .values({
        groupId: group.id,
        botId: bot.id,
        agentKind: 'claude',
        triggerMessageId: msg!.id,
        triggerUserId: owner.user.id,
        originUserId: owner.user.id,
        status: 'running',
        startedAt: new Date(),
      })
      .returning()

    const res = await owner.req('PATCH', `/api/bots/${bot.id}`, { agentKind: 'codex' })
    expect(res.statusCode, res.body).toBe(200)

    // Old Claude turn finishes after the switch.
    await t.ctx.hub.emit('message', machine.id, {
      t: 'run.done',
      runId: run!.id,
      outcome: 'completed',
      reply: 'done on claude',
      sessionId: 'claude-stale-session',
      filesChanged: 0,
      usage: null,
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      repos: [],
      appendsApplied: 0,
      sync: null,
    })

    const [gb] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, group.id), eq(groupBots.botId, bot.id)))
    expect(gb?.sessionId).toBeNull()
    expect(gb?.newSessionReason).toBe('config_changed')
  })

  it('preserves historical agentKind in usage analytics and runs after switching', async () => {
    const owner = await actor({ role: 'sysadmin' })
    const { machine } = await t.seed.machine(owner.user.id, { agents: AGENTS })
    const bot = await t.seed.bot({ ownerId: owner.user.id, machineId: machine.id, agentKind: 'claude' })
    const group = await t.seed.group({
      createdBy: owner.user.id,
      memberIds: [owner.user.id],
      botIds: [bot.id],
    })
    const [m1] = await t.db
      .insert(messages)
      .values({ groupId: group.id, kind: 'user', authorUserId: owner.user.id, body: 'q1' })
      .returning()
    const [m2] = await t.db
      .insert(messages)
      .values({ groupId: group.id, kind: 'user', authorUserId: owner.user.id, body: 'q2' })
      .returning()

    const now = new Date()
    await t.db.insert(runs).values({
      groupId: group.id,
      botId: bot.id,
      agentKind: 'claude',
      triggerMessageId: m1!.id,
      originUserId: owner.user.id,
      status: 'completed',
      usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
      startedAt: now,
      endedAt: now,
    })

    expect((await owner.req('PATCH', `/api/bots/${bot.id}`, { agentKind: 'codex' })).statusCode).toBe(200)

    await t.db.insert(runs).values({
      groupId: group.id,
      botId: bot.id,
      agentKind: 'codex',
      triggerMessageId: m2!.id,
      originUserId: owner.user.id,
      status: 'completed',
      usage: { inputTokens: 200, outputTokens: 100, totalTokens: 300 },
      startedAt: now,
      endedAt: now,
    })

    const analytics = (await owner.req('GET', '/api/admin/usage/breakdown?preset=7d&by=agentKind')).json<{
      items: { key: string; runs: number; totalTokens: number }[]
    }>()
    const byKey = Object.fromEntries(analytics.items.map((r) => [r.key, r]))
    expect(byKey.claude).toMatchObject({ runs: 1, totalTokens: 150 })
    expect(byKey.codex).toMatchObject({ runs: 1, totalTokens: 300 })

    const runList = (await owner.req('GET', '/api/admin/usage/runs?preset=7d')).json<{
      items: { agentKind: string }[]
    }>()
    expect(runList.items.map((r) => r.agentKind).sort()).toEqual(['claude', 'codex'])

    // Verify bots table now reflects codex.
    const [botRow] = await t.db.select().from(bots).where(eq(bots.id, bot.id))
    expect(botRow?.agentKind).toBe('codex')
  })

  it('rejects branching a reply produced before switching agentKind', async () => {
    const owner = await actor()
    const { machine } = await t.seed.machine(owner.user.id, { agents: AGENTS })
    const bot = await t.seed.bot({ ownerId: owner.user.id, machineId: machine.id, agentKind: 'claude' })
    const group = await t.seed.group({
      createdBy: owner.user.id,
      memberIds: [owner.user.id],
      botIds: [bot.id],
    })
    const [trigger] = await t.db
      .insert(messages)
      .values({ groupId: group.id, kind: 'user', authorUserId: owner.user.id, body: 'q' })
      .returning()
    const [run] = await t.db
      .insert(runs)
      .values({
        groupId: group.id,
        botId: bot.id,
        agentKind: 'claude',
        triggerMessageId: trigger!.id,
        originUserId: owner.user.id,
        status: 'completed',
        sessionAfter: 'claude-sess-old',
        startedAt: new Date(),
        endedAt: new Date(),
      })
      .returning()
    const [reply] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'bot',
        authorBotId: bot.id,
        body: 'answer',
        runId: run!.id,
      })
      .returning()

    expect((await owner.req('PATCH', `/api/bots/${bot.id}`, { agentKind: 'codex' })).statusCode).toBe(200)

    const branchRes = await owner.req('POST', `/api/messages/${reply!.id}/branch`)
    expect(branchRes.statusCode).toBe(409)
  })
})
