import { AgentState, PROTOCOL_VERSION } from '@gonggong/protocol'
import { and, asc, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { groupBots, machines, messages, runs, threadSessions } from '../src/db/schema.js'
import { stopRuns } from '../src/modules/runs/stop.js'
import { triggerRuns } from '../src/modules/runs/trigger.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'
import { client } from './support/http.js'

let t: TestApp

const hello = (token: string, protocol = PROTOCOL_VERSION) => ({
  t: 'hello',
  protocol,
  token,
  daemonVersion: '0.1.0',
  machine: { name: 'wanglei-mbp', os: 'macos', arch: 'aarch64' },
  agents: [
    {
      kind: 'claude',
      available: true,
      version: '2.1.280',
      path: '/bin/claude',
      minVersion: '2.0.0',
      catalog: null,
    },
  ],
})

async function connect(msg: unknown) {
  const ws = t.ws('/ws/daemon')
  const box = inbox(ws)
  await box.opened
  ws.send(JSON.stringify(msg))
  return { ws, box }
}

describe('daemon gateway', () => {
  beforeEach(async () => {
    t = await createTestApp({ heartbeatSec: 0.1 })
  })
  afterEach(() => t.close())

  it('health endpoint reports protocol version', async () => {
    const res = await t.app.inject('/api/health')
    expect(res.json()).toEqual({ ok: true, protocol: PROTOCOL_VERSION })
  })

  it('welcomes a known machine, persists its report and marks it online', async () => {
    const u = await t.seed.user()
    const { machine, token } = await t.seed.machine(u.id)
    const { box } = await connect(hello(token))
    expect(await box.next()).toMatchObject({ t: 'welcome', machineId: machine.id })
    expect(t.ctx.hub.isOnline(machine.id)).toBe(true)
    const [row] = await t.db.select().from(machines).where(eq(machines.id, machine.id))
    // Stored as AgentState: fields an older daemon leaves out at their defaults.
    expect(row?.agents).toEqual(hello(token).agents.map((a) => AgentState.parse(a)))
    expect(row?.daemonVersion).toBe('0.1.0')
  })

  it('rejects an outdated protocol', async () => {
    const { box } = await connect(hello('x', PROTOCOL_VERSION - 1))
    const reject = await box.next()
    expect(reject).toMatchObject({ t: 'reject', reason: 'protocol', minProtocol: PROTOCOL_VERSION })
    // The desktop app shows this message to the user as is.
    expect(reject.message).toBe(`${PROTOCOL_VERSION - 1} < ${PROTOCOL_VERSION}`)
    expect(await box.closed).toBe(4001)
  })

  it('rejects unknown tokens and malformed hellos', async () => {
    const a = await connect(hello('mt_nope'))
    expect(await a.box.next()).toMatchObject({ t: 'reject', reason: 'unauthorized' })
    const b = await connect({ t: 'nope' })
    expect(await b.box.next()).toMatchObject({ t: 'reject', reason: 'unauthorized' })
    expect(await b.box.closed).toBe(4000)
  })

  it('rejects revoked machines and machines of disabled owners', async () => {
    const u = await t.seed.user()
    const revoked = await t.seed.machine(u.id, { revokedAt: new Date() })
    const a = await connect(hello(revoked.token))
    expect(await a.box.next()).toMatchObject({ t: 'reject', reason: 'revoked' })
    expect(await a.box.closed).toBe(4003)

    const gone = await t.seed.user({ disabledAt: new Date() })
    const m = await t.seed.machine(gone.id)
    const b = await connect(hello(m.token))
    expect(await b.box.next()).toMatchObject({ t: 'reject', reason: 'revoked' })
  })

  it('drops the machine after 3 missed heartbeats', async () => {
    const u = await t.seed.user()
    const { machine, token } = await t.seed.machine(u.id)
    const offline = new Promise((r) => t.ctx.hub.once('offline', r))
    const { box } = await connect(hello(token))
    await box.next()
    expect(await box.closed).toBe(4004)
    expect(await offline).toBe(machine.id)
    expect(t.ctx.hub.isOnline(machine.id)).toBe(false)
  })

  it('stays online while heartbeats keep coming', async () => {
    const u = await t.seed.user()
    const { machine, token } = await t.seed.machine(u.id)
    const { ws, box } = await connect(hello(token))
    await box.next()
    for (let i = 0; i < 6; i++) {
      ws.send(JSON.stringify({ t: 'heartbeat' }))
      await new Promise((r) => setTimeout(r, 100))
    }
    expect(t.ctx.hub.isOnline(machine.id)).toBe(true)
  })

  it('a newer connection replaces the older one', async () => {
    const u = await t.seed.user()
    const { machine, token } = await t.seed.machine(u.id)
    const first = await connect(hello(token))
    await first.box.next()
    const second = await connect(hello(token))
    await second.box.next()
    expect(await first.box.closed).toBe(4002)
    expect(t.ctx.hub.isOnline(machine.id)).toBe(true)
  })

  it('forwards run messages to hub listeners', async () => {
    const u = await t.seed.user()
    const { machine, token } = await t.seed.machine(u.id)
    const { ws, box } = await connect(hello(token))
    await box.next()
    const got = new Promise((r) => t.ctx.hub.once('message', (id, msg) => r({ id, msg })))
    ws.send(JSON.stringify({ t: 'run.event', runId: 'r1', event: { kind: 'text', delta: 'hi' } }))
    expect(await got).toEqual({
      id: machine.id,
      msg: { t: 'run.event', runId: 'r1', event: { kind: 'text', delta: 'hi' } },
    })
  })
  it('ignores messages of retired features from older daemons and keeps the connection', async () => {
    const u = await t.seed.user()
    const { machine, token } = await t.seed.machine(u.id)
    const { ws, box } = await connect(hello(token))
    await box.next()
    const got = new Promise((r) => t.ctx.hub.once('message', (_id, msg) => r(msg)))
    ws.send(JSON.stringify({ t: 'cast.state', previewId: 'p1', state: 'live', error: null, missing: [] }))
    ws.send(JSON.stringify({ t: 'run.event', runId: 'r1', event: { kind: 'text', delta: 'hi' } }))
    expect(await got).toMatchObject({ t: 'run.event', runId: 'r1' })
    expect(t.ctx.hub.isOnline(machine.id)).toBe(true)
  })
})

describe('daemon gateway requeue', () => {
  beforeEach(async () => {
    t = await createTestApp({ heartbeatSec: 15 })
  })
  afterEach(() => t.close())

  it('requeues unstarted deferred runs from Hello.requeueRuns once on the upgraded daemon with context, thread session, newSessionReason, and appends preserved', async () => {
    const u = await t.seed.user({ name: '王磊' })
    const { machine, token } = await t.seed.machine(u.id)
    const bot = await t.seed.bot({
      ownerId: u.id,
      name: '小王的 Claude',
      machineId: machine.id,
      concurrency: 2,
    })
    const group = await t.seed.group({ createdBy: u.id, botIds: [bot.id] })
    const web = client(t, await t.seed.cookie(u.id))

    const v1 = await connect({ ...hello(token), features: ['threadSessions'] })
    expect(await v1.box.next()).toMatchObject({ t: 'welcome' })

    const [bgMsg] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'user',
        authorUserId: u.id,
        body: '先记住背景 X',
        meta: { mentions: [] },
      })
      .returning()
    expect(bgMsg).toBeTruthy()
    await t.db
      .update(groupBots)
      .set({ newSessionReason: 'requested', knowledgeAt: new Date(), memoryAt: new Date() })
      .where(and(eq(groupBots.groupId, group.id), eq(groupBots.botId, bot.id)))

    const [mainTrigger] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'user',
        authorUserId: u.id,
        body: '@小王的 Claude 执行任务',
        meta: { mentions: [bot.id] },
      })
      .returning()
    await triggerRuns(t.ctx, mainTrigger!)

    const v1MainStart = await v1.box.next<{ t: string; runId: string; newSessionReason: string | null }>()
    expect(v1MainStart).toMatchObject({ t: 'run.start', newSessionReason: 'requested' })
    const mainRunId = v1MainStart.runId

    // Send an appendTo message while mainRun is still running (unstarted on v1 due to pause).
    const appendRes = await web.post(`/api/groups/${group.id}/messages`, {
      body: '追加要求 Y',
      clientId: 'append-1',
      appendTo: mainRunId,
    })
    expect(appendRes.status).toBe(200)
    expect(await v1.box.next()).toMatchObject({ t: 'run.append', runId: mainRunId, text: '追加要求 Y' })

    // Also trigger a thread turn so threadSessions cursor & memory restoration are covered.
    const [threadRoot] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'user',
        authorUserId: u.id,
        body: '话题背景 T',
        meta: { mentions: [] },
      })
      .returning()
    const [threadTrigger] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'user',
        authorUserId: u.id,
        body: '@小王的 Claude 在话题执行',
        threadRootId: threadRoot!.id,
        meta: { mentions: [bot.id] },
      })
      .returning()
    await triggerRuns(t.ctx, threadTrigger!)
    const v1ThreadStart = await v1.box.next<{ t: string; runId: string }>()
    expect(v1ThreadStart).toMatchObject({ t: 'run.start' })
    const threadRunId = v1ThreadStart.runId

    // Record status transitions to ensure neither unstarted run ever enters 'interrupted'.
    const seenStatuses: Record<string, string[]> = { [mainRunId]: [], [threadRunId]: [] }
    const unsub = t.ctx.bus.attach(u.id, (ev) => {
      if (ev.t === 'run.updated' && ev.run.id in seenStatuses) {
        seenStatuses[ev.run.id]!.push(ev.run.status)
      }
    })

    // Connect v2 while v1 is still open (exercising 4002 eviction + reconcileRuns requeue).
    const v2 = await connect({
      ...hello(token),
      daemonVersion: '0.2.0',
      features: ['threadSessions'],
      requeueRuns: [mainRunId, threadRunId],
    })
    expect(await v1.box.closed).toBe(4002)
    expect(await v2.box.next()).toMatchObject({ t: 'welcome' })

    const v2Starts: Record<string, unknown>[] = []
    v2Starts.push(await v2.box.next())
    v2Starts.push(await v2.box.next())
    const mainV2 = v2Starts.find((m) => m.runId === mainRunId) as
      | { newSessionReason: string | null; prompt: { context: { body: string }[] } }
      | undefined
    const threadV2 = v2Starts.find((m) => m.runId === threadRunId) as
      | { prompt: { context: { body: string }[] } }
      | undefined
    expect(mainV2).toBeDefined()
    expect(mainV2!.newSessionReason).toBe('requested')
    expect(mainV2!.prompt.context.map((c) => c.body)).toContain('先记住背景 X')
    expect(threadV2).toBeDefined()
    expect(threadV2!.prompt.context.map((c) => c.body)).toContain('话题背景 T')
    expect(seenStatuses[mainRunId]).not.toContain('interrupted')
    expect(seenStatuses[threadRunId]).not.toContain('interrupted')

    // Ensure the appendTo message became a queued follow-up run behind mainRunId rather than dispatching prematurely or being lost.
    const allRunsBeforeDone = await t.db
      .select()
      .from(runs)
      .where(eq(runs.botId, bot.id))
      .orderBy(asc(runs.queuedAt))
    expect(allRunsBeforeDone).toHaveLength(3)
    const followUpRun = allRunsBeforeDone.find((r) => r.id !== mainRunId && r.id !== threadRunId)!
    expect(followUpRun.status).toBe('queued')

    // Complete mainRunId on v2 -> follow-up append run dispatches; complete all runs.
    const mkDone = (runId: string) => ({
      t: 'run.done',
      runId,
      outcome: 'completed',
      reply: `done:${runId}`,
      filesChanged: 0,
      usage: null,
      sessionId: `sess-${runId}`,
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    v2.ws.send(JSON.stringify(mkDone(mainRunId)))
    const followUpStart = await v2.box.next<{ t: string; runId: string; prompt: { text: string } }>()
    expect(followUpStart).toMatchObject({ t: 'run.start', runId: followUpRun.id })
    expect(followUpStart.prompt.text).toContain('追加要求 Y')
    v2.ws.send(JSON.stringify(mkDone(followUpRun.id)))
    v2.ws.send(JSON.stringify(mkDone(threadRunId)))

    await vi.waitFor(async () => {
      const doneRows = await t.db.select().from(runs).where(eq(runs.botId, bot.id))
      expect(doneRows.every((r) => r.status === 'completed')).toBe(true)
    })
    const [ts] = await t.db
      .select()
      .from(threadSessions)
      .where(and(eq(threadSessions.rootMessageId, threadRoot!.id), eq(threadSessions.botId, bot.id)))
    expect(ts?.sessionId).toBe(`sess-${threadRunId}`)
    unsub()
  })

  it('preserves cancellation semantics and machine isolation when Hello.requeueRuns contains stopped or foreign runs', async () => {
    const u = await t.seed.user({ name: '王磊' })
    const stopper = await t.seed.user({ name: '赵敏' })
    const { machine, token } = await t.seed.machine(u.id)
    const { machine: otherMachine } = await t.seed.machine(u.id, { name: 'other-mac' })
    const bot = await t.seed.bot({
      ownerId: u.id,
      name: '小王的 Claude',
      machineId: machine.id,
      concurrency: 3,
    })
    const otherBot = await t.seed.bot({ ownerId: u.id, name: '其他机 Claude', machineId: otherMachine.id })
    const group = await t.seed.group({
      createdBy: u.id,
      memberIds: [stopper.id],
      botIds: [bot.id, otherBot.id],
    })
    const group2 = await t.seed.group({ createdBy: u.id, memberIds: [stopper.id], botIds: [bot.id] })

    const v1 = await connect(hello(token))
    expect(await v1.box.next()).toMatchObject({ t: 'welcome' })

    const [m1] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'user',
        authorUserId: u.id,
        body: '@小王的 Claude R1',
        meta: { mentions: [bot.id] },
      })
      .returning()
    const [m2] = await t.db
      .insert(messages)
      .values({
        groupId: group2.id,
        kind: 'user',
        authorUserId: u.id,
        body: '@小王的 Claude R2',
        meta: { mentions: [bot.id] },
      })
      .returning()
    await triggerRuns(t.ctx, m1!)
    const start1 = await v1.box.next<{ runId: string }>()
    await triggerRuns(t.ctx, m2!)
    const start2 = await v1.box.next<{ runId: string }>()

    const [foreignMsg] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'user',
        authorUserId: u.id,
        body: '@其他机 Claude F',
        meta: { mentions: [otherBot.id] },
      })
      .returning()
    const [foreignRun] = await t.db
      .insert(runs)
      .values({
        groupId: group.id,
        botId: otherBot.id,
        triggerMessageId: foreignMsg!.id,
        triggerUserId: u.id,
        originUserId: u.id,
        status: 'running',
        startedAt: new Date(),
      })
      .returning()

    // Stop R1 while v1 is online (stoppedBy set, status still 'running' while waiting run.done).
    await stopRuns(t.ctx, { groupId: group.id, runId: start1.runId }, { id: stopper.id, name: stopper.name })
    expect(await v1.box.next()).toMatchObject({ t: 'run.cancel', runId: start1.runId })

    // Disconnect v1 cleanly, then stop R2 while machine is offline.
    const offline = new Promise((r) => t.ctx.hub.once('offline', r))
    v1.ws.close()
    await offline
    await stopRuns(t.ctx, { groupId: group2.id, runId: start2.runId }, { id: stopper.id, name: stopper.name })

    // Upgraded v2 claims [R1, R2, foreignRun, invalidUuid] in requeueRuns -> none may run.
    const v2 = await connect({
      ...hello(token),
      daemonVersion: '0.2.0',
      requeueRuns: [start1.runId, start2.runId, foreignRun!.id, 'not-a-uuid'],
    })
    expect(await v2.box.next()).toMatchObject({ t: 'welcome' })
    const unexpectedStart = await Promise.race([
      v2.box.next().then((m) => m),
      new Promise<null>((r) => setTimeout(() => r(null), 150)),
    ])
    expect(unexpectedStart).toBeNull()

    const [r1Row] = await t.db.select().from(runs).where(eq(runs.id, start1.runId))
    const [r2Row] = await t.db.select().from(runs).where(eq(runs.id, start2.runId))
    const [fRow] = await t.db.select().from(runs).where(eq(runs.id, foreignRun!.id))
    expect(r1Row).toMatchObject({ status: 'interrupted', stoppedBy: stopper.id })
    expect(r1Row?.step).toContain('停止了运行')
    expect(r2Row).toMatchObject({ status: 'interrupted', stoppedBy: stopper.id })
    expect(r2Row?.step).toContain('停止了运行')
    expect(fRow?.status).toBe('running')
  })
})
