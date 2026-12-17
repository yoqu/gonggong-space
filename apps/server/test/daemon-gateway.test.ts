import { AgentState, PROTOCOL_VERSION } from '@gonggong/protocol'
import { and, asc, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { groupBots, machines, messages, runs, threadSessions } from '../src/db/schema.js'
import { scheduleHook } from '../src/modules/runs/scheduler.js'
import { stopGrace, stopRuns } from '../src/modules/runs/stop.js'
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
  afterEach(async () => {
    scheduleHook.afterReadWaiting = null
    scheduleHook.beforeSend = null
    scheduleHook.afterFreshCheck = null
    stopGrace.ms = 10_000
    await t.close()
  })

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

  it('does not dispatch a requeued run when stopRuns races between scheduler read and dispatch commit or before WS send', async () => {
    const u = await t.seed.user({ name: '王磊' })
    const stopper = await t.seed.user({ name: '赵敏' })
    const { machine, token } = await t.seed.machine(u.id)
    const bot = await t.seed.bot({
      ownerId: u.id,
      name: '小王的 Claude',
      machineId: machine.id,
      concurrency: 3,
    })
    const group1 = await t.seed.group({ createdBy: u.id, memberIds: [stopper.id], botIds: [bot.id] })
    const group2 = await t.seed.group({ createdBy: u.id, memberIds: [stopper.id], botIds: [bot.id] })

    const v1 = await connect(hello(token))
    expect(await v1.box.next()).toMatchObject({ t: 'welcome' })

    const [m1] = await t.db
      .insert(messages)
      .values({
        groupId: group1.id,
        kind: 'user',
        authorUserId: u.id,
        body: '@小王的 Claude 竞争停止',
        meta: { mentions: [bot.id] },
      })
      .returning()
    const [m2] = await t.db
      .insert(messages)
      .values({
        groupId: group2.id,
        kind: 'user',
        authorUserId: u.id,
        body: '@小王的 Claude 正常保留',
        meta: { mentions: [bot.id] },
      })
      .returning()
    await triggerRuns(t.ctx, m1!)
    const s1 = await v1.box.next<{ runId: string }>()
    const [r2RowInitial] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, m2!.id))
    // Keep m2 queued behind trigger or dispatch via triggerRuns on group2 after closing v1?
    // Even simpler: trigger m2 right after triggering m1, let both reach v1 so both requeue onto v2!
    await triggerRuns(t.ctx, m2!)
    const s2 = await v1.box.next<{ runId: string }>()
    void r2RowInitial

    const offline = new Promise((r) => t.ctx.hub.once('offline', r))
    v1.ws.close()
    await offline

    // Install deterministic barrier inside schedule(bot.id) right after reading WAITING rows `[s1.runId, s2.runId]`.
    let stopRacePromise: Promise<unknown> | null = null
    scheduleHook.afterReadWaiting = async (_bId, runIds) => {
      if (!runIds.includes(s1.runId)) return
      scheduleHook.afterReadWaiting = null
      stopRacePromise = stopRuns(
        t.ctx,
        { groupId: group1.id, runId: s1.runId },
        { id: stopper.id, name: stopper.name },
      )
      await vi.waitFor(async () => {
        const [row] = await t.db.select().from(runs).where(eq(runs.id, s1.runId))
        expect(row?.status).toBe('interrupted')
      })
    }

    const v2 = await connect({ ...hello(token), daemonVersion: '0.2.0', requeueRuns: [s1.runId, s2.runId] })
    expect(await v2.box.next()).toMatchObject({ t: 'welcome' })
    const s2StartOnV2 = await v2.box.next<{ t: string; runId: string }>()
    expect(s2StartOnV2).toMatchObject({ t: 'run.start', runId: s2.runId })
    if (stopRacePromise) await stopRacePromise

    const extraStart = await Promise.race([
      v2.box.next().then((m) => m),
      new Promise<null>((r) => setTimeout(() => r(null), 150)),
    ])
    expect(extraStart).toBeNull()

    const [r1After] = await t.db.select().from(runs).where(eq(runs.id, s1.runId))
    expect(r1After).toMatchObject({ status: 'interrupted', stoppedBy: stopper.id })
    expect(r1After?.step).toContain('停止了运行')

    // Complete s2 and also verify beforeSend stop race (stopRuns right after tx commits 'running', before hub.send).
    v2.ws.send(
      JSON.stringify({
        t: 'run.done',
        runId: s2.runId,
        outcome: 'completed',
        reply: 'ok',
        filesChanged: 0,
        usage: null,
        sessionId: 's2',
        newSessionReason: null,
        error: null,
        git: null,
        patch: null,
        appendsApplied: 0,
      }),
    )
    await vi.waitFor(async () => {
      const [row] = await t.db.select().from(runs).where(eq(runs.id, s2.runId))
      expect(row?.status).toBe('completed')
    })

    const [m3] = await t.db
      .insert(messages)
      .values({
        groupId: group1.id,
        kind: 'user',
        authorUserId: u.id,
        body: '@小王的 Claude 发送前停止',
        meta: { mentions: [bot.id] },
      })
      .returning()
    scheduleHook.beforeSend = async (runId) => {
      scheduleHook.beforeSend = null
      await stopRuns(t.ctx, { groupId: group1.id, runId }, { id: stopper.id, name: stopper.name })
    }
    await triggerRuns(t.ctx, m3!)
    const s3Outbound = await Promise.race([
      v2.box.next().then((m) => m),
      new Promise<null>((r) => setTimeout(() => r(null), 150)),
    ])
    expect(s3Outbound).toBeNull()
    const [r3Row] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, m3!.id))
    expect(r3Row).toMatchObject({ status: 'interrupted', stoppedBy: stopper.id })
    expect(r3Row?.step).toContain('停止了运行')
  })

  it('handles duplicate Hello.requeueRuns idempotently and refuses to requeue runs that already emitted run_events', async () => {
    const u = await t.seed.user({ name: '王磊' })
    const { machine, token } = await t.seed.machine(u.id)
    const bot = await t.seed.bot({
      ownerId: u.id,
      name: '小王的 Claude',
      machineId: machine.id,
      concurrency: 3,
    })
    const group1 = await t.seed.group({ createdBy: u.id, botIds: [bot.id] })
    const group2 = await t.seed.group({ createdBy: u.id, botIds: [bot.id] })

    const v1 = await connect(hello(token))
    expect(await v1.box.next()).toMatchObject({ t: 'welcome' })

    const [mUnstarted] = await t.db
      .insert(messages)
      .values({
        groupId: group1.id,
        kind: 'user',
        authorUserId: u.id,
        body: '@小王的 Claude 未启动',
        meta: { mentions: [bot.id] },
      })
      .returning()
    const [mStarted] = await t.db
      .insert(messages)
      .values({
        groupId: group2.id,
        kind: 'user',
        authorUserId: u.id,
        body: '@小王的 Claude 已产生事件',
        meta: { mentions: [bot.id] },
      })
      .returning()
    await triggerRuns(t.ctx, mUnstarted!)
    const startUnstarted = await v1.box.next<{ runId: string }>()
    await triggerRuns(t.ctx, mStarted!)
    const startStarted = await v1.box.next<{ runId: string }>()

    // Emit one run.event on mStarted -> persists into run_events; leave mUnstarted untouched.
    v1.ws.send(
      JSON.stringify({
        t: 'run.event',
        runId: startStarted.runId,
        event: { kind: 'tool', toolCallId: 'tc-1', title: 'read', toolKind: 'read', status: 'completed' },
      }),
    )
    await vi.waitFor(async () => {
      const [ev] = await t.db.select().from(runs).where(eq(runs.id, startStarted.runId))
      expect(ev?.step).toContain('read')
    })

    // First upgraded worker connects with [unstarted, started], receives them after welcome, then disconnects cleanly before running.
    const v2a = await connect({
      ...hello(token),
      daemonVersion: '0.2.0',
      requeueRuns: [startUnstarted.runId, startStarted.runId],
    })
    expect(await v1.box.closed).toBe(4002)
    expect(await v2a.box.next()).toMatchObject({ t: 'welcome' })
    expect(await v2a.box.next()).toMatchObject({ t: 'run.start', runId: startUnstarted.runId })
    // mStarted must have been interrupted by reconcile (never redispatched to v2a).
    const noStarted = await Promise.race([
      v2a.box.next().then((m) => m),
      new Promise<null>((r) => setTimeout(() => r(null), 120)),
    ])
    expect(noStarted).toBeNull()
    const [startedAfterV2a] = await t.db.select().from(runs).where(eq(runs.id, startStarted.runId))
    expect(startedAfterV2a?.status).toBe('interrupted')

    // Simulated cleanup failure before v2a opened intake: v2b connects again with stale duplicate requeueRuns.
    const off2a = new Promise((r) => t.ctx.hub.once('offline', r))
    v2a.ws.close()
    await off2a

    const v2b = await connect({
      ...hello(token),
      daemonVersion: '0.2.0',
      requeueRuns: [startUnstarted.runId, startStarted.runId],
    })
    expect(await v2b.box.next()).toMatchObject({ t: 'welcome' })
    expect(await v2b.box.next()).toMatchObject({ t: 'run.start', runId: startUnstarted.runId })

    // Reconnecting while v2b ALREADY executes mUnstarted (`activeRuns: [unstarted]`, stale `requeueRuns: [unstarted]`)
    // must NOT requeue or duplicate mUnstarted!
    const v2c = await connect({
      ...hello(token),
      daemonVersion: '0.2.0',
      activeRuns: [startUnstarted.runId],
      requeueRuns: [startUnstarted.runId, startStarted.runId],
    })
    expect(await v2b.box.closed).toBe(4002)
    expect(await v2c.box.next()).toMatchObject({ t: 'welcome' })
    const dupStart = await Promise.race([
      v2c.box.next().then((m) => m),
      new Promise<null>((r) => setTimeout(() => r(null), 120)),
    ])
    expect(dupStart).toBeNull()
  })

  it('serializes final RunStart WS send against concurrent stopRuns occurring after the fresh status query', async () => {
    const u = await t.seed.user({ name: '王磊' })
    const stopper = await t.seed.user({ name: '赵敏' })
    const { machine, token } = await t.seed.machine(u.id)
    const bot = await t.seed.bot({
      ownerId: u.id,
      name: '小王的 Claude',
      machineId: machine.id,
      concurrency: 2,
    })
    const group = await t.seed.group({ createdBy: u.id, memberIds: [stopper.id], botIds: [bot.id] })

    const v1 = await connect(hello(token))
    expect(await v1.box.next()).toMatchObject({ t: 'welcome' })

    const [m] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'user',
        authorUserId: u.id,
        body: '@小王的 Claude 最终发送竞争',
        meta: { mentions: [bot.id] },
      })
      .returning()

    let concurrentStop: Promise<unknown> | null = null
    scheduleHook.afterFreshCheck = async (runId) => {
      scheduleHook.afterFreshCheck = null
      concurrentStop = stopRuns(t.ctx, { groupId: group.id, runId }, { id: stopper.id, name: stopper.name })
      await new Promise((r) => setTimeout(r, 60))
    }

    await triggerRuns(t.ctx, m!)
    expect(concurrentStop).not.toBeNull()
    await concurrentStop

    const frame1 = await v1.box.next<{ t: string; runId: string }>()
    const frame2 = await v1.box.next<{ t: string; runId: string }>()
    expect([frame1.t, frame2.t]).toEqual(['run.start', 'run.cancel'])
    expect(frame1.runId).toBe(frame2.runId)

    v1.ws.send(
      JSON.stringify({
        t: 'run.done',
        runId: frame1.runId,
        outcome: 'interrupted',
        reply: '',
        filesChanged: 0,
        usage: null,
        sessionId: null,
        newSessionReason: null,
        error: null,
        git: null,
        patch: null,
        appendsApplied: 0,
      }),
    )
    await vi.waitFor(async () => {
      const [row] = await t.db.select().from(runs).where(eq(runs.id, frame1.runId))
      expect(row).toMatchObject({ status: 'interrupted', stoppedBy: stopper.id })
      expect(row?.step).toContain('停止了运行')
    })
  })
})
