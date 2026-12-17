import { PROTOCOL_VERSION, type RunStart, UI_BLOCKS_GUIDE, type WebEvent } from '@gonggong/protocol'
import { and, asc, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  groupBots,
  groups,
  messages,
  notifications,
  runEvents,
  runs,
  systemParams,
} from '../src/db/schema.js'
import { forgetSysParams } from '../src/modules/admin/params.js'
import { listRuns, publishRuns, runDtoLoader } from '../src/modules/runs/dto.js'
import { triggerRuns } from '../src/modules/runs/trigger.js'
import { listBotStates } from '../src/modules/workspaces/state.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

async function daemon(token: string, features: string[] = ['threadSessions']) {
  const ws = t.ws('/ws/daemon')
  const box = inbox(ws)
  await box.opened
  ws.send(
    JSON.stringify({
      t: 'hello',
      protocol: PROTOCOL_VERSION,
      token,
      daemonVersion: '0.1.0',
      machine: { name: 'mbp', os: 'macos', arch: 'aarch64' },
      agents: [],
      features,
    }),
  )
  expect(await box.next()).toMatchObject({ t: 'welcome' })
  return { send: (m: unknown) => ws.send(JSON.stringify(m)), next: () => box.next<RunStart>(), ws }
}

/** Collects WebEvents published to one user; `until` resolves with the first match (past or future). */
function watch(userId: string) {
  const seen: WebEvent[] = []
  const waiters: { pred: (e: WebEvent) => boolean; resolve: (e: WebEvent) => void }[] = []
  t.ctx.bus.attach(userId, (e) => {
    seen.push(e)
    for (const w of [...waiters])
      if (w.pred(e)) {
        waiters.splice(waiters.indexOf(w), 1)
        w.resolve(e)
      }
  })
  return {
    seen,
    until: <E extends WebEvent>(pred: (e: WebEvent) => boolean) =>
      new Promise<E>((resolve) => {
        const hit = seen.find(pred)
        if (hit) return resolve(hit as E)
        waiters.push({ pred, resolve: resolve as (e: WebEvent) => void })
      }),
  }
}

const runUpdated =
  (status: string, runId?: string) =>
  (e: WebEvent): boolean =>
    e.t === 'run.updated' && e.run.status === status && (!runId || e.run.id === runId)

async function world(o: { concurrency?: number; binding?: string } = {}) {
  const alice = await t.seed.user({ name: '王磊' })
  const bob = await t.seed.user({ name: '陈晨' })
  const { machine, token } = await t.seed.machine(alice.id)
  const bot = await t.seed.bot({
    ownerId: alice.id,
    name: '小王的 Claude',
    machineId: machine.id,
    systemPrompt: '只改 server/',
    concurrency: o.concurrency ?? 2,
    binding: o.binding ?? 'bound',
  })
  const other = await t.seed.bot({ ownerId: bob.id, name: '陈晨的 Codex', agentKind: 'codex' })
  const group = await t.seed.group({ createdBy: alice.id, memberIds: [bob.id], botIds: [bot.id, other.id] })
  const say = async (
    body: string,
    author: { userId?: string; botId?: string },
    mentions: string[] = [],
    groupId = group.id,
    threadRootId: string | null = null,
  ) => {
    const [m] = await t.db
      .insert(messages)
      .values({
        groupId,
        kind: author.botId ? 'bot' : 'user',
        authorUserId: author.userId ?? null,
        authorBotId: author.botId ?? null,
        body,
        meta: { mentions },
        threadRootId,
      })
      .returning()
    return m!
  }
  /** `inGroup` → mention from another group the bot is in (to exercise bot-level concurrency). */
  const mention = async (body: string, inGroup = group.id, thread: string | null = null) => {
    const m = await say(body, { userId: alice.id }, [bot.id], inGroup, thread)
    await triggerRuns(t.ctx, m)
    return m
  }
  const anotherGroup = async () => (await t.seed.group({ createdBy: alice.id, botIds: [bot.id] })).id
  const runsOf = () => t.db.select().from(runs).where(eq(runs.botId, bot.id)).orderBy(asc(runs.queuedAt))
  return { alice, bob, machine, token, bot, other, group, say, mention, anotherGroup, runsOf }
}

const done = (runId: string, o: Record<string, unknown> = {}) => ({
  t: 'run.done',
  runId,
  outcome: 'completed',
  reply: '已完成',
  filesChanged: 1,
  usage: { totalTokens: 1500 },
  sessionId: 'sess-1',
  newSessionReason: 'first',
  error: null,
  git: null,
  patch: null,
  appendsApplied: 0,
  ...o,
})

describe('run engine', () => {
  it('notifies the members a reply @s outside code, without triggering bots', async () => {
    const w = await world()
    const d = await daemon(w.token)
    await w.mention('@小王的 Claude 看下')
    const { runId } = await d.next()
    d.send(done(runId, { reply: '@陈晨 改好了，`@王磊` 不算，@陈晨的 Codex 继续' }))
    await vi.waitFor(async () => {
      const [n] = await t.db.select().from(notifications).where(eq(notifications.userId, w.bob.id))
      expect(n).toMatchObject({ type: 'mention', payload: { byName: '小王的 Claude' } })
    })
    const [reply] = await t.db.select().from(messages).where(eq(messages.runId, runId))
    expect(reply?.meta).toMatchObject({ mentions: [], userMentions: [w.bob.id] })
    expect(await t.db.select().from(notifications).where(eq(notifications.userId, w.alice.id))).toEqual([])
  })

  it('dispatches a mention with context since the last @ and fallback context when resuming', async () => {
    const w = await world()
    const web = watch(w.bob.id)
    const d = await daemon(w.token)
    const early = await w.say('早', { userId: w.alice.id })
    await t.db
      .update(groupBots)
      .set({ contextSeq: early.seq, sessionId: 'sess-0' })
      .where(and(eq(groupBots.groupId, w.group.id), eq(groupBots.botId, w.bot.id)))
    await w.say('退款 v1 下周一下线', { userId: w.bob.id })
    await w.say('我上次的回复', { botId: w.bot.id })
    await w.say('接口已改好', { botId: w.other.id })
    const trigger = await w.mention('@小王的 Claude 写个脚本')

    const start = await d.next()
    expect(start).toMatchObject({
      t: 'run.start',
      groupId: w.group.id,
      bot: {
        id: w.bot.id,
        name: '小王的 Claude',
        agentKind: 'claude',
        systemPrompt: `${UI_BLOCKS_GUIDE}\n\n只改 server/`,
        tier: 'workspace',
      },
      workspace: { repo: null, cdPath: null },
      resumeSessionId: 'sess-0',
      prompt: { text: '@小王的 Claude 写个脚本', triggeredBy: '王磊' },
    })
    expect(start.prompt.context.map((c) => [c.author, c.kind, c.body])).toEqual([
      ['陈晨', 'user', '退款 v1 下周一下线'],
      ['陈晨的 Codex', 'bot', '接口已改好'],
    ])
    expect(start.prompt.fallbackContext.map((c) => c.body)).toEqual([
      '早',
      '退款 v1 下周一下线',
      '我上次的回复',
      '接口已改好',
    ])

    const [run] = await w.runsOf()
    expect(run).toMatchObject({ id: start.runId, status: 'running', originUserId: w.alice.id, hop: 1 })
    expect(run?.startedAt).toBeInstanceOf(Date)
    const [gb] = await t.db.select().from(groupBots).where(eq(groupBots.botId, w.bot.id))
    expect(gb?.contextSeq).toBe(trigger.seq)
    await web.until(runUpdated('running', start.runId))
  })

  it('sends no fallback context without a session to resume', async () => {
    const w = await world()
    const d = await daemon(w.token)
    await w.say('早', { userId: w.alice.id })
    await w.mention('@小王的 Claude hi')
    const start = await d.next()
    expect(start.resumeSessionId).toBeNull()
    expect(start.prompt.context.map((c) => c.body)).toEqual(['早'])
    expect(start.prompt.fallbackContext).toEqual([])
    expect(start.prompt.omitted).toBe(0)
  })

  it('inlines the latest messages within contextInlineTokens and counts the rest for the gonggong tools', async () => {
    const w = await world()
    const d = await daemon(w.token)
    await t.db.insert(systemParams).values([
      { key: 'contextInlineTokens', value: 1000 },
      { key: 'sessionReplayTokens', value: 1000 },
    ])
    forgetSysParams(t.db)
    await t.db.update(groupBots).set({ sessionId: 'sess-0' }).where(eq(groupBots.botId, w.bot.id))
    for (const c of ['一', '二', '三', '四']) await w.say(c.repeat(400), { userId: w.bob.id })
    const trigger = await w.mention('@小王的 Claude hi')
    const start = await d.next()
    expect(start.prompt.context.map((c) => c.body[0])).toEqual(['三', '四'])
    expect(start.prompt.omitted).toBe(2)
    expect(start.prompt.fallbackContext.map((c) => c.body[0])).toEqual(['三', '四'])
    const [gb] = await t.db.select().from(groupBots).where(eq(groupBots.botId, w.bot.id))
    expect(gb?.contextSeq).toBe(trigger.seq)
  })

  it('clips a newest message that alone exceeds the context budget', async () => {
    const w = await world()
    const d = await daemon(w.token)
    await t.db.insert(systemParams).values({ key: 'contextInlineTokens', value: 1000 })
    forgetSysParams(t.db)
    await w.say('早', { userId: w.bob.id })
    const long = await w.say('长'.repeat(3000), { userId: w.bob.id })
    await w.mention('@小王的 Claude hi')
    const start = await d.next()
    expect(start.prompt.context).toHaveLength(1)
    expect(start.prompt.context[0]?.body).toMatch(
      new RegExp(`^长+…（已截断，全文用 list_messages\\(around=${long.seq}\\) 查看）$`),
    )
    expect(start.prompt.omitted).toBe(1)
  })

  it('ignores a stored row of the retired contextInlineMax param', async () => {
    const w = await world()
    const d = await daemon(w.token)
    await t.db.insert(systemParams).values({ key: 'contextInlineMax', value: 1 })
    forgetSysParams(t.db)
    for (const body of ['一', '二', '三']) await w.say(body, { userId: w.bob.id })
    await w.mention('@小王的 Claude hi')
    const start = await d.next()
    expect(start.prompt.context.map((c) => c.body)).toEqual(['一', '二', '三'])
    expect(start.prompt.omitted).toBe(0)
  })

  it('waits while the machine is offline and dispatches when it connects', async () => {
    const w = await world()
    const web = watch(w.alice.id)
    await w.mention('@小王的 Claude hi')
    const waiting = await web.until<Extract<WebEvent, { t: 'run.updated' }>>(runUpdated('offline_wait'))
    expect(waiting.run.step).toBe('Bot 离线，等待上线')
    expect(waiting.run.stepI18n).toEqual({ key: 'Bot 离线，等待上线' })

    const d = await daemon(w.token)
    const start = await d.next()
    expect(start.runId).toBe(waiting.run.id)
    await web.until(runUpdated('running', start.runId))
  })

  it('pushes several run cards with as many queries as one', async () => {
    const w = await world()
    for (const body of ['一', '二', '三', '四']) await w.mention(`@bot ${body}`)
    const rows = await w.runsOf()
    expect(rows).toHaveLength(4)
    // Warm per-group caches once, then count only queries executed through the Proxy db passed to publishRuns.
    await publishRuns(t.ctx, rows.slice(0, 1))
    const count = async (batch: typeof rows) => {
      let n = 0
      const db = new Proxy(t.ctx.db, {
        get(target, prop, receiver) {
          const val = Reflect.get(target, prop, receiver)
          if (prop === 'select' && typeof val === 'function') {
            return (...args: unknown[]) => {
              n++
              return val.apply(target, args)
            }
          }
          return typeof val === 'function' ? val.bind(target) : val
        },
      })
      await Promise.all([publishRuns({ ...t.ctx, db }, batch), w.runsOf()])
      return n
    }
    const n4 = await count(rows)
    expect(n4).toBeGreaterThan(0)
    expect(n4).toBe(await count(rows.slice(0, 1)))
    const web = watch(w.bob.id)
    await publishRuns(t.ctx, rows)
    expect(
      web.seen.filter((e) => e.t === 'run.updated').map((e) => e.t === 'run.updated' && e.run.id),
    ).toEqual(rows.map((r) => r.id))
  })

  it('queues beyond the bot concurrency and dequeues in order', async () => {
    const w = await world({ concurrency: 1 })
    const web = watch(w.alice.id)
    const d = await daemon(w.token)
    await w.mention('one')
    await w.mention('two', await w.anotherGroup())
    await w.mention('three', await w.anotherGroup())
    const first = await d.next()
    expect(first.prompt.text).toBe('one')
    const [, r2, r3] = await w.runsOf()
    expect(r2).toMatchObject({ status: 'queued', step: '该 Bot 忙，排第 1' })
    expect(r3).toMatchObject({ status: 'queued', step: '该 Bot 忙，排第 2' })

    d.send(done(first.runId))
    const second = await d.next()
    expect(second.prompt.text).toBe('two')
    await web.until((e) => e.t === 'run.updated' && e.run.id === r3?.id && e.run.step === '该 Bot 忙，排第 1')
  })

  it('runs at most one turn per (group, bot) even with free concurrency slots', async () => {
    const w = await world({ concurrency: 2 })
    const d = await daemon(w.token)
    await w.mention('one')
    await w.mention('two')
    const first = await d.next()
    const [, r2] = await w.runsOf()
    expect(r2).toMatchObject({ status: 'queued', step: '本群上一轮未结束，排第 1' })
    d.send(done(first.runId))
    const second = await d.next()
    expect(second.prompt.text).toBe('two')
    expect(second.resumeSessionId).toBe('sess-1')
  })

  it('runs a thread turn alongside the main conversation and other threads, serial within a thread', async () => {
    const w = await world({ concurrency: 3 })
    const d = await daemon(w.token)
    const rootA = await w.say('话题 A', { userId: w.alice.id })
    const rootB = await w.say('话题 B', { userId: w.alice.id })
    await w.mention('main')
    await w.mention('a1', w.group.id, rootA.id)
    await w.mention('b1', w.group.id, rootB.id)
    await w.mention('a2', w.group.id, rootA.id)
    const started = [await d.next(), await d.next(), await d.next()]
    expect(started.map((m) => [m.prompt.text, m.threadRootId]).sort()).toEqual([
      ['a1', rootA.id],
      ['b1', rootB.id],
      ['main', null],
    ])
    const [, , , a2] = await w.runsOf()
    expect(a2).toMatchObject({ status: 'queued', step: '本话题上一轮未结束，排第 1' })
  })

  it('keeps main-timeline turns serial when bot replies go into threads', async () => {
    const w = await world({ concurrency: 2 })
    await t.db
      .update(groups)
      .set({ params: { botRepliesInThread: true } })
      .where(eq(groups.id, w.group.id))
    const d = await daemon(w.token)
    await w.mention('one')
    await w.mention('two')
    expect((await d.next()).threadRootId).toBeNull()
    const [, r2] = await w.runsOf()
    expect(r2).toMatchObject({ status: 'queued', step: '本群上一轮未结束，排第 1' })
  })

  it('keeps a force group to one turn at a time', async () => {
    const w = await world({ concurrency: 2 })
    await t.db.update(groups).set({ mode: 'force' }).where(eq(groups.id, w.group.id))
    const d = await daemon(w.token)
    const root = await w.say('话题', { userId: w.alice.id })
    await w.mention('main')
    await w.mention('t1', w.group.id, root.id)
    expect((await d.next()).prompt.text).toBe('main')
    const [, r2] = await w.runsOf()
    expect(r2).toMatchObject({ status: 'queued', step: '本群上一轮未结束，排第 1' })
  })

  it('keeps a daemon without thread sessions to one turn per group', async () => {
    const w = await world({ concurrency: 2 })
    const d = await daemon(w.token, [])
    const root = await w.say('话题', { userId: w.alice.id })
    await w.mention('main')
    await w.mention('t1', w.group.id, root.id)
    expect((await d.next()).prompt.text).toBe('main')
    const [, r2] = await w.runsOf()
    expect(r2).toMatchObject({ status: 'queued', step: '本群上一轮未结束，排第 1' })
  })

  it('queues a thread turn as bot busy when concurrency is exhausted', async () => {
    const w = await world({ concurrency: 1 })
    const d = await daemon(w.token)
    const root = await w.say('话题', { userId: w.alice.id })
    await w.mention('main')
    await w.mention('t1', w.group.id, root.id)
    const first = await d.next()
    expect(first.prompt.text).toBe('main')
    const [, r2] = await w.runsOf()
    expect(r2).toMatchObject({ status: 'queued', step: '该 Bot 忙，排第 1' })
  })

  it('persists run events and the final reply, and publishes them', async () => {
    const w = await world()
    const web = watch(w.bob.id)
    const d = await daemon(w.token)
    await w.mention('@小王的 Claude 写个文件')
    const { runId } = await d.next()
    d.send({ t: 'run.event', runId, event: { kind: 'text', delta: '好的' } })
    d.send({ t: 'run.event', runId, event: { kind: 'thought', delta: '想一想' } })
    d.send({
      t: 'run.event',
      runId,
      event: {
        kind: 'tool',
        toolCallId: 'c1',
        title: 'Write hello.txt',
        toolKind: 'edit',
        status: 'in_progress',
      },
    })
    d.send({ t: 'run.event', runId, event: { kind: 'usage', usage: { totalTokens: 900 } } })
    d.send(done(runId, { reply: '已完成。' }))

    const delta = await web.until((e) => e.t === 'run.delta')
    expect(delta).toEqual({ t: 'run.delta', runId, text: '好的', lastActivityAt: expect.any(String) })
    await web.until((e) => e.t === 'run.step' && e.step === 'Write hello.txt')
    const msg = await web.until<Extract<WebEvent, { t: 'message.new' }>>((e) => e.t === 'message.new')
    expect(msg.message).toMatchObject({
      kind: 'bot',
      authorId: w.bot.id,
      authorName: '小王的 Claude',
      body: '已完成。',
      runId,
    })
    const final = await web.until<Extract<WebEvent, { t: 'run.updated' }>>(runUpdated('completed', runId))
    expect(final.run).toMatchObject({
      filesChanged: 1,
      usage: { totalTokens: 1500 },
      newSessionReason: 'first',
    })
    expect(final.run.endedAt).not.toBeNull()

    const events = await t.db
      .select()
      .from(runEvents)
      .where(eq(runEvents.runId, runId))
      .orderBy(asc(runEvents.id))
    expect(events.map((e) => e.kind)).toEqual(['text', 'thought', 'tool', 'usage'])
    const [gb] = await t.db.select().from(groupBots).where(eq(groupBots.botId, w.bot.id))
    expect(gb?.sessionId).toBe('sess-1')
    const [ended] = await t.db.select().from(runs).where(eq(runs.id, runId))
    expect(ended?.sessionAfter).toBe('sess-1')
  })

  it('keeps the last usage breakdown cache read on runs.usage when run.done omits it', async () => {
    const w = await world()
    const web = watch(w.bob.id)
    const d = await daemon(w.token)
    await w.mention('@小王的 Claude 读缓存')
    const { runId } = await d.next()
    const usage = (read: number) =>
      ({
        t: 'run.event',
        runId,
        event: {
          kind: 'usage',
          usage: {},
          breakdown: { tools: [], turns: [], cache: { read, total: read * 2 } },
        },
      }) as const
    d.send(usage(100))
    d.send(usage(700))
    d.send(done(runId))
    await web.until(runUpdated('completed', runId))
    const [ended] = await t.db.select().from(runs).where(eq(runs.id, runId))
    expect(ended?.usage).toEqual({ totalTokens: 1500, cachedReadTokens: 700 })

    await w.mention('@小王的 Claude 再来')
    const next = await d.next()
    d.send({ ...usage(700), runId: next.runId })
    d.send(done(next.runId, { usage: { totalTokens: 10, cachedReadTokens: 5 } }))
    await web.until(runUpdated('completed', next.runId))
    const [reported] = await t.db.select().from(runs).where(eq(runs.id, next.runId))
    expect(reported?.usage).toEqual({ totalTokens: 10, cachedReadTokens: 5 })
  })

  it('stores and publishes the workspace git status reported with run.done', async () => {
    const w = await world()
    // Provisioned already, so connecting publishes no workspace state of its own.
    await t.db.update(groupBots).set({ workspaceState: 'ready' }).where(eq(groupBots.groupId, w.group.id))
    const web = watch(w.bob.id)
    const d = await daemon(w.token)
    await w.mention('hi')
    const first = await d.next()
    d.send(done(first.runId))
    await web.until(runUpdated('completed', first.runId))
    expect(web.seen.some((e) => e.t === 'group.botState')).toBe(false)

    await w.mention('again')
    const { runId } = await d.next()
    const git = {
      branch: 'feat/x',
      ahead: 1,
      behind: 0,
      dirty: true,
      workspace: 'managed' as const,
      repos: [
        { path: 'libs/core', kind: 'submodule' as const, branch: 'main', ahead: 0, behind: 2, dirty: true },
      ],
    }
    d.send(done(runId, { git }))
    const pushed = await web.until<Extract<WebEvent, { t: 'group.botState' }>>(
      (e) => e.t === 'group.botState',
    )
    expect(pushed).toEqual({
      t: 'group.botState',
      groupId: w.group.id,
      state: {
        botId: w.bot.id,
        workspace: 'managed',
        state: 'ready',
        path: null,
        git,
        error: null,
        reason: null,
        tier: null,
        model: null,
        effort: null,
        context: null,
        extraDirs: [],
        repoPaths: {},
      },
    })
    const [gb] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, w.group.id), eq(groupBots.botId, w.bot.id)))
    expect(gb?.gitStatus).toEqual(git)

    // A status stored before repos were tracked still reads with an empty list.
    const { repos: _, ...old } = git
    await t.db.update(groupBots).set({ gitStatus: old }).where(eq(groupBots.groupId, w.group.id))
    expect((await listBotStates(t.ctx, w.group.id))[0]?.git).toEqual({ ...old, repos: [] })
  })

  it('stores and publishes the context occupancy reported by usage events', async () => {
    const w = await world()
    const web = watch(w.bob.id)
    const d = await daemon(w.token)
    await w.mention('hi')
    const { runId } = await d.next()
    const context = { used: 124000, size: 200000 }
    d.send({ t: 'run.event', runId, event: { kind: 'usage', usage: { totalTokens: 124000 }, context } })
    const pushed = await web.until<Extract<WebEvent, { t: 'group.botState' }>>(
      (e) => e.t === 'group.botState' && e.state.context !== null,
    )
    expect(pushed.state).toMatchObject({ botId: w.bot.id, context })
    const [gb] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, w.group.id), eq(groupBots.botId, w.bot.id)))
    expect(gb?.contextUsage).toEqual(context)
  })

  it('writes and publishes the context occupancy only when it changed', async () => {
    const w = await world()
    const web = watch(w.bob.id)
    const d = await daemon(w.token)
    await w.mention('hi')
    const { runId } = await d.next()
    const usage = (context: { used: number; size: number }) =>
      d.send({ t: 'run.event', runId, event: { kind: 'usage', usage: { costUsd: 0.01 }, context } })
    usage({ used: 1000, size: 200000 })
    usage({ used: 1000, size: 200000 })
    usage({ used: 2000, size: 200000 })
    await web.until((e) => e.t === 'group.botState' && e.state.context?.used === 2000)
    const states = web.seen.flatMap((e) =>
      e.t === 'group.botState' && e.state.context ? [e.state.context.used] : [],
    )
    expect(states).toEqual([1000, 2000])
  })

  it('shows a compaction on the run card, in the group and on the context meter', async () => {
    const w = await world()
    const web = watch(w.bob.id)
    const d = await daemon(w.token)
    await w.mention('hi')
    const { runId } = await d.next()
    const compaction = (o: Record<string, unknown>) =>
      d.send({ t: 'run.event', runId, event: { kind: 'compaction', compactionId: 'c1', ...o } })
    d.send({
      t: 'run.event',
      runId,
      event: { kind: 'usage', usage: {}, context: { used: 167000, size: 200000, compactAt: 180000 } },
    })
    compaction({ status: 'running' })
    const step = await web.until<Extract<WebEvent, { t: 'run.step' }>>(
      (e) => e.t === 'run.step' && e.step === '正在压缩上下文',
    )
    expect(step.stepI18n).toEqual({ key: '正在压缩上下文' })

    compaction({
      status: 'completed',
      trigger: 'auto',
      preTokens: 167000,
      postTokens: 21000,
      summary: '保留了 password=hunter2 的配置',
    })
    const msg = await web.until<Extract<WebEvent, { t: 'message.new' }>>(
      (e) => e.t === 'message.new' && e.message.kind === 'event',
    )
    expect(msg.message.body).toBe('小王的 Claude 已自动压缩上下文：167k → 21k')
    expect(msg.message.i18n).toEqual({
      key: '{bot} 已自动压缩上下文：{pre} → {post}',
      params: { bot: '小王的 Claude', pre: '167k', post: '21k' },
    })
    await web.until((e) => e.t === 'run.step' && e.runId === runId && e.step === '')
    const meter = await web.until<Extract<WebEvent, { t: 'group.botState' }>>(
      (e) => e.t === 'group.botState' && e.state.context?.used === 21000,
    )
    expect(meter.state.context).toEqual({ used: 21000, size: 200000, compactAt: 180000 })

    compaction({ compactionId: 'c2', status: 'running' })
    compaction({ compactionId: 'c2', status: 'failed', trigger: 'manual', error: 'token=abc123 已过期' })
    const failed = await web.until<Extract<WebEvent, { t: 'message.new' }>>(
      (e) => e.t === 'message.new' && e.message.body.includes('压缩上下文失败'),
    )
    expect(failed.message.body).toBe('小王的 Claude 压缩上下文失败：token=[已脱敏] 已过期')

    const res = await t.app.inject({
      url: `/api/runs/${runId}`,
      headers: { cookie: await t.seed.cookie(w.alice.id) },
    })
    const stored = res
      .json()
      .events.map((e: { event: { kind: string } }) => e.event)
      .filter((e: { kind: string }) => e.kind === 'compaction')
    expect(stored).toHaveLength(4)
    expect(stored[1]).toMatchObject({ status: 'completed', summary: '保留了 password=[已脱敏] 的配置' })
    expect(stored[3]).toMatchObject({ status: 'failed', error: 'token=[已脱敏] 已过期' })
    const [sealed] = await t.db
      .select()
      .from(runEvents)
      .where(and(eq(runEvents.runId, runId), eq(runEvents.kind, 'compaction')))
      .orderBy(asc(runEvents.id))
      .offset(1)
    expect(JSON.stringify(sealed?.payload)).not.toContain('保留了')
  })

  it('marks a failed agent run as interrupted with the error', async () => {
    const w = await world()
    const web = watch(w.alice.id)
    const d = await daemon(w.token)
    await w.mention('hi')
    const { runId } = await d.next()
    d.send(
      done(runId, { outcome: 'failed', reply: '', error: 'adapter exited', usage: null, sessionId: null }),
    )
    const final = await web.until<Extract<WebEvent, { t: 'run.updated' }>>(runUpdated('interrupted', runId))
    expect(final.run.step).toBe('运行出错：adapter exited')
    const replies = await t.db.select().from(messages).where(eq(messages.runId, runId))
    expect(replies).toEqual([])
  })

  it('ignores a duplicate run.done and reports from other machines', async () => {
    const w = await world()
    const web = watch(w.alice.id)
    const d = await daemon(w.token)
    const stranger = await t.seed.machine(w.bob.id)
    const s = await daemon(stranger.token)
    await w.mention('hi')
    const { runId } = await d.next()
    s.send(done(runId, { reply: '冒充' }))
    d.send(done(runId))
    d.send(done(runId, { reply: '重复' }))
    await web.until(runUpdated('completed', runId))
    // A later run proves the queue behind the duplicate has drained.
    await w.mention('again')
    const next = await d.next()
    d.send(done(next.runId))
    await web.until(runUpdated('completed', next.runId))
    const replies = await t.db.select().from(messages).where(eq(messages.runId, runId))
    expect(replies.map((m) => m.body)).toEqual(['已完成'])
  })

  it('forbids unbound bots and ignores bots outside the group', async () => {
    const w = await world({ binding: 'pending_confirm' })
    const web = watch(w.alice.id)
    const stray = await t.seed.bot({ ownerId: w.alice.id, machineId: w.machine.id })
    const m = await w.say('@x', { userId: w.alice.id }, [w.bot.id, stray.id])
    await triggerRuns(t.ctx, m)
    const all = await t.db.select().from(runs)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({
      botId: w.bot.id,
      status: 'forbidden',
      step: 'Bot 未绑定或未确认，不能被触发',
    })
    await web.until(runUpdated('forbidden'))
  })

  it('serves run detail with events to group members only', async () => {
    const w = await world()
    const d = await daemon(w.token)
    const web = watch(w.alice.id)
    await w.mention('hi')
    const { runId } = await d.next()
    d.send({ t: 'run.event', runId, event: { kind: 'text', delta: '好' } })
    const patch = 'diff --git a/libs/core/a.txt b/libs/core/a.txt\n'
    const repos = [
      { path: '', kind: 'root', branch: 'main', base: null, truncated: false },
      { path: 'libs/core', kind: 'submodule', branch: 'feat/x', base: 'origin/main', truncated: false },
    ]
    d.send(done(runId, { patch, repos }))
    await web.until(runUpdated('completed', runId))

    const res = await t.app.inject({
      url: `/api/runs/${runId}`,
      headers: { cookie: await t.seed.cookie(w.bob.id) },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.run).toMatchObject({ id: runId, status: 'completed', triggerUserId: w.alice.id })
    expect(body.events).toMatchObject([{ event: { kind: 'text', delta: '好' } }])
    expect(body).toMatchObject({ patch, patchRepos: repos })

    const outsider = await t.seed.user()
    const denied = await t.app.inject({
      url: `/api/runs/${runId}`,
      headers: { cookie: await t.seed.cookie(outsider.id) },
    })
    expect(denied.statusCode).toBe(404)
  })
})

describe('timeline runs', () => {
  it('uses the latest persisted activity, falling back to queue, start or end facts', async () => {
    const alice = await t.seed.user({ name: '王磊' })
    const bot = await t.seed.bot({ ownerId: alice.id, name: 'A' })
    const group = await t.seed.group({ createdBy: alice.id, botIds: [bot.id] })
    const say = async () =>
      (
        await t.db
          .insert(messages)
          .values({ groupId: group.id, kind: 'user', authorUserId: alice.id, body: 'x' })
          .returning()
      )[0]!
    const queuedAt = new Date(Date.UTC(2026, 0, 1, 0, 0, 0))
    const startedAt = new Date(Date.UTC(2026, 0, 1, 0, 1, 0))
    const eventAt = new Date(Date.UTC(2026, 0, 1, 0, 3, 0))
    const endedAt = new Date(Date.UTC(2026, 0, 1, 0, 5, 0))
    const queued = await t.db
      .insert(runs)
      .values({
        groupId: group.id,
        botId: bot.id,
        triggerMessageId: (await say()).id,
        originUserId: alice.id,
        status: 'queued',
        queuedAt,
      })
      .returning()
    const running = await t.db
      .insert(runs)
      .values({
        groupId: group.id,
        botId: bot.id,
        triggerMessageId: (await say()).id,
        originUserId: alice.id,
        status: 'running',
        queuedAt,
        startedAt,
      })
      .returning()
    const completed = await t.db
      .insert(runs)
      .values({
        groupId: group.id,
        botId: bot.id,
        triggerMessageId: (await say()).id,
        originUserId: alice.id,
        status: 'completed',
        queuedAt,
        startedAt,
        endedAt,
      })
      .returning()
    await t.db.insert(runEvents).values({
      runId: running[0]!.id,
      kind: 'status',
      payload: { kind: 'status', status: 'running', step: '读取' },
      createdAt: eventAt,
    })
    await t.db.insert(runEvents).values({
      runId: completed[0]!.id,
      kind: 'status',
      payload: { kind: 'status', status: 'running', step: '读取' },
      createdAt: eventAt,
    })

    expect(
      Object.fromEntries((await listRuns(t.ctx, group.id)).map((r) => [r.id, r.lastActivityAt])),
    ).toEqual({
      [queued[0]!.id]: queuedAt.toISOString(),
      [running[0]!.id]: eventAt.toISOString(),
      [completed[0]!.id]: endedAt.toISOString(),
    })
    const detail = await t.app.inject({
      url: `/api/runs/${running[0]!.id}`,
      headers: { cookie: await t.seed.cookie(alice.id) },
    })
    expect(detail.statusCode).toBe(200)
    expect(detail.json()).toMatchObject({ run: { lastActivityAt: eventAt.toISOString() } })
    await t.db.update(runs).set({ purgedAt: endedAt }).where(eq(runs.id, running[0]!.id))
    await t.db.delete(runEvents).where(eq(runEvents.runId, running[0]!.id))
    expect((await listRuns(t.ctx, group.id)).find((r) => r.id === running[0]!.id)?.lastActivityAt).toBe(
      startedAt.toISOString(),
    )
    expect(queued[0]!.id).not.toBe(completed[0]!.id)
  })

  it('lists the page’s runs and, on request, the group’s live ones: once each, in queue order', async () => {
    const alice = await t.seed.user({ name: '王磊' })
    const bot = await t.seed.bot({ ownerId: alice.id, name: 'A' })
    const group = await t.seed.group({ createdBy: alice.id, botIds: [bot.id] })
    const other = await t.seed.group({ createdBy: alice.id, botIds: [bot.id] })
    const say = async (groupId: string) =>
      (
        await t.db
          .insert(messages)
          .values({ groupId, kind: 'user', authorUserId: alice.id, body: 'x' })
          .returning()
      )[0]!
    const old = await say(group.id)
    const page = [await say(group.id), await say(group.id)]
    const elsewhere = await say(other.id)
    const run = async (
      m: typeof old,
      status: string,
      second: number,
      extra: Partial<typeof runs.$inferInsert> = {},
    ) =>
      (
        await t.db
          .insert(runs)
          .values({
            groupId: m.groupId,
            botId: bot.id,
            triggerMessageId: m.id,
            originUserId: alice.id,
            status,
            queuedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, second)),
            patch: 'diff --git a/x b/x',
            ...extra,
          })
          .returning()
      )[0]!
    const oldLive = await run(old, 'running', 4, { startedAt: new Date(), model: 'opus', effort: 'high' })
    await run(old, 'completed', 1)
    await run(old, 'queued', 2)
    const done = await run(page[0]!, 'completed', 3, {
      usage: { input: 1, output: 2 },
      delegation: { subagents: { a: 'running' }, tasks: { b: 'paused' } },
      step: '王磊 执行了 /stop',
      stepI18n: { key: '{user} 执行了 /stop', params: { user: '王磊' } },
      interrupt: 'pending',
      stoppedBy: alice.id,
      endedAt: new Date(),
      filesChanged: 3,
    })
    const waiting = await run(page[1]!, 'awaiting_approval', 0)
    await run(elsewhere, 'running', 5)

    const rows = await t.db.select().from(runs)
    const toDto = await runDtoLoader(t.ctx, rows)
    const cards = (...want: (typeof old)['id'][]) => want.map((id) => toDto(rows.find((r) => r.id === id)!))
    const ids = page.map((m) => m.id)
    expect(await listRuns(t.ctx, group.id, ids, true)).toEqual(cards(waiting.id, done.id, oldLive.id))
    expect(await listRuns(t.ctx, group.id, ids)).toEqual(cards(waiting.id, done.id))
    expect(await listRuns(t.ctx, group.id, [], true)).toEqual(cards(waiting.id, oldLive.id))
    expect(await listRuns(t.ctx, group.id, [])).toEqual([])
  })
})
