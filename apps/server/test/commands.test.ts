import type { MessageDto, RunStart, ServerToDaemon, WebEvent } from '@gonggong/protocol'
import { and, asc, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { auditLogs, groupBots, groupRepos, groups, messages, runs } from '../src/db/schema.js'
import { onCdResult } from '../src/modules/commands/cd.js'
import { createTestApp, type TestApp } from './support/app.js'
import { client } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

async function world(o: { online?: boolean } = {}) {
  const wang = await t.seed.user({ name: '王磊' })
  const li = await t.seed.user({ name: '李建国' })
  const { machine } = await t.seed.machine(wang.id)
  const claude = await t.seed.bot({ ownerId: wang.id, name: '小王的 Claude', machineId: machine.id })
  const codex = await t.seed.bot({ ownerId: li.id, name: '老李的 Codex' })
  const g = await t.seed.group({ createdBy: wang.id, memberIds: [li.id], botIds: [claude.id] })
  // Joined later, so usage examples deterministically name the first bot.
  await t.db.insert(groupBots).values({ groupId: g.id, botId: codex.id })
  await t.db
    .insert(groupRepos)
    .values({ groupId: g.id, url: 'git@example.com:team/pay.git', baseBranch: 'main' })
  // Already cloned: runs dispatch and coming online asks for nothing.
  await t.db.update(groupBots).set({ workspaceState: 'ready' }).where(eq(groupBots.groupId, g.id))
  const sent: ServerToDaemon[] = []
  if (o.online !== false) t.ctx.hub.register(machine.id, { send: (m) => sent.push(m), close() {} })
  const asWang = client(t, await t.seed.cookie(wang.id))
  const asLi = client(t, await t.seed.cookie(li.id))
  let n = 0
  const say = (c: typeof asWang, body: string, clientId = `cmd-client-${++n}`) =>
    c.post<MessageDto>(`/api/groups/${g.id}/messages`, { body, clientId })
  const eventsText = async () =>
    (
      await t.db
        .select({ body: messages.body })
        .from(messages)
        .where(and(eq(messages.groupId, g.id), eq(messages.kind, 'event')))
        .orderBy(asc(messages.seq))
    ).map((m) => m.body)
  const gb = async (botId: string) =>
    (
      await t.db
        .select()
        .from(groupBots)
        .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, botId)))
    )[0]!
  const allRuns = () => t.db.select().from(runs).where(eq(runs.groupId, g.id))
  return { wang, li, machine, claude, codex, g, sent, asWang, asLi, say, eventsText, gb, allRuns }
}

describe('system commands', () => {
  it('/new: stores the message, triggers no run, resets the session and audits', async () => {
    const w = await world()
    await t.db.update(groupBots).set({ sessionId: 'sess-0' }).where(eq(groupBots.botId, w.claude.id))
    const res = await w.say(w.asLi, '/new @小王的 Claude')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ kind: 'user', body: '/new @小王的 Claude', mentions: [w.claude.id] })
    expect(await w.eventsText()).toEqual(['小王的 Claude 下一轮将开新会话'])
    expect(await w.allRuns()).toEqual([])
    expect(await w.gb(w.claude.id)).toMatchObject({ sessionId: null, newSessionReason: 'requested' })
    const [log] = await t.db.select().from(auditLogs)
    expect(log).toMatchObject({ actorUserId: w.li.id, action: 'command.new', groupId: w.g.id })
  })

  it('/new after a leading mention is still a command, not a run', async () => {
    const w = await world()
    await t.db.update(groupBots).set({ sessionId: 'sess-0' }).where(eq(groupBots.botId, w.claude.id))
    await w.say(w.asWang, '@小王的 Claude /new')
    expect(await w.eventsText()).toEqual(['小王的 Claude 下一轮将开新会话'])
    expect(await w.allRuns()).toEqual([])
    expect(await w.gb(w.claude.id)).toMatchObject({ sessionId: null, newSessionReason: 'requested' })
  })

  it('/new forgets the context occupancy and pushes it', async () => {
    const w = await world()
    await t.db
      .update(groupBots)
      .set({ sessionId: 'sess-0', contextUsage: { used: 9000, size: 200000 } })
      .where(eq(groupBots.botId, w.claude.id))
    const pushed: WebEvent[] = []
    t.ctx.bus.attach(w.li.id, (e) => pushed.push(e))
    await w.say(w.asWang, '/new @小王的 Claude')
    expect((await w.gb(w.claude.id)).contextUsage).toBeNull()
    expect(pushed).toContainEqual(
      expect.objectContaining({
        t: 'group.botState',
        state: expect.objectContaining({ botId: w.claude.id, context: null }),
      }),
    )
  })

  it('/new without a bot explains the usage', async () => {
    const w = await world()
    await w.say(w.asWang, '/new')
    expect(await w.eventsText()).toEqual(['/new 需要同时 @ 一个 Bot，如 /new @小王的 Claude'])
  })

  it('/new in a dm with a single bot targets it without an @', async () => {
    const w = await world()
    const dm = await t.seed.group({ createdBy: w.wang.id, kind: 'dm', botIds: [w.claude.id] })
    await t.db.update(groupBots).set({ sessionId: 'sess-0' }).where(eq(groupBots.groupId, dm.id))
    const res = await w.asWang.post<MessageDto>(`/api/groups/${dm.id}/messages`, {
      body: '/new',
      clientId: 'dm-new-client',
    })
    expect(res.body).toMatchObject({ body: '/new', mentions: [w.claude.id], runId: null })
    const [row] = await t.db.select().from(groupBots).where(eq(groupBots.groupId, dm.id))
    expect(row).toMatchObject({ sessionId: null, newSessionReason: 'requested' })
    expect(await t.db.select().from(runs).where(eq(runs.groupId, dm.id))).toEqual([])
  })

  it('the next dispatch opens a requested new session once, without the command in its context', async () => {
    const w = await world()
    await t.db.update(groupBots).set({ sessionId: 'sess-0' }).where(eq(groupBots.botId, w.claude.id))
    await w.say(w.asWang, '先聊点别的')
    await w.say(w.asWang, '/new @小王的 Claude')
    await w.say(w.asWang, '@小王的 Claude 开始')
    const start = w.sent.find((m): m is RunStart => m.t === 'run.start')!
    expect(start).toMatchObject({ resumeSessionId: null, newSessionReason: 'requested' })
    expect(start.prompt.context.map((c) => c.body)).toEqual(['先聊点别的'])
    expect((await w.gb(w.claude.id)).newSessionReason).toBeNull()
  })

  it('unknown or differently-cased commands are normal messages', async () => {
    const w = await world()
    await w.say(w.asWang, '/New @小王的 Claude')
    await w.say(w.asWang, '/review @小王的 Claude')
    expect(await w.eventsText()).toEqual([])
    expect(await w.allRuns()).toHaveLength(2)
  })

  it('runs a command once per clientId', async () => {
    const w = await world()
    await w.say(w.asWang, '/new @小王的 Claude', 'same-client-id')
    await w.say(w.asWang, '/new @小王的 Claude', 'same-client-id')
    expect(await w.eventsText()).toHaveLength(1)
  })

  it('/stop reports nothing running; there is no group lock to /hold or /release', async () => {
    const w = await world()
    await w.say(w.asWang, '/hold')
    await w.say(w.asWang, '/release')
    await w.say(w.asWang, '/stop')
    expect(await w.eventsText()).toEqual(['没有运行中的轮次'])
  })
})

describe('commands in a thread', () => {
  it('answer in the thread; /stop there stops only its runs', async () => {
    const w = await world()
    const root = (await w.say(w.asWang, '话题根')).body
    const inThread = (body: string) =>
      w.asWang.post<MessageDto>(`/api/groups/${w.g.id}/messages`, {
        body,
        clientId: crypto.randomUUID(),
        threadRootId: root.id,
      })
    await w.say(w.asWang, '@小王的 Claude 主会话这轮')
    await inThread('@小王的 Claude 话题这轮')
    const runsNow = await w.allRuns()
    const main = runsNow.find((r) => !r.threadRootId)!
    const thread = runsNow.find((r) => r.threadRootId === root.id)!
    await inThread('/new')
    await inThread('/cd /tmp/x')
    await inThread('/cd @小王的 Claude /tmp/x')
    await inThread('/stop')
    const events = await t.db
      .select({ body: messages.body, threadRootId: messages.threadRootId })
      .from(messages)
      .where(and(eq(messages.groupId, w.g.id), eq(messages.kind, 'event')))
      .orderBy(asc(messages.seq))
    expect(events).toEqual([
      { body: '/new 需要同时 @ 一个 Bot，如 /new @小王的 Claude', threadRootId: root.id },
      {
        body: '/cd 需要 @ 一个 Bot，如 /cd @小王的 Claude /本机/绝对路径，或 /cd @小王的 Claude --reset 回到托管',
        threadRootId: root.id,
      },
      { body: '已请求 小王的 Claude 绑定到 /tmp/x，等待所在电脑校验…', threadRootId: root.id },
      { body: '王磊 /stop · 停止 小王的 Claude 的 1 个轮次', threadRootId: root.id },
    ])
    const after = await w.allRuns()
    expect(after.find((r) => r.id === thread.id)?.stoppedBy).toBe(w.wang.id)
    expect(after.find((r) => r.id === main.id)?.stoppedBy).toBeNull()
  })
})

describe('agent commands', () => {
  const reported = (w: Awaited<ReturnType<typeof world>>, botId: string, names: string[]) =>
    t.db
      .update(groupBots)
      .set({ agentCommands: names.map((name) => ({ name, description: '' })) })
      .where(and(eq(groupBots.groupId, w.g.id), eq(groupBots.botId, botId)))

  it('is sent verbatim, without the group context, which stays for the next turn', async () => {
    const w = await world()
    await reported(w, w.claude.id, ['compact'])
    await w.say(w.asWang, '先聊点别的')
    await w.say(w.asWang, '/compact @小王的 Claude 保留接口约定')
    const first = w.sent.find((m): m is RunStart => m.t === 'run.start')!
    expect(first).toMatchObject({ command: '/compact 保留接口约定', prompt: { context: [], omitted: 0 } })
    expect(first.bot.systemPrompt).not.toContain('```actions')
    expect(await w.eventsText()).toEqual([])
    await t.db.update(runs).set({ status: 'completed' }).where(eq(runs.id, first.runId))
    await w.say(w.asWang, '@小王的 Claude 继续')
    const second = w.sent.filter((m): m is RunStart => m.t === 'run.start')[1]!
    expect(second.command).toBeNull()
    expect(second.bot.systemPrompt).toContain('```actions')
    expect(second.prompt.context.map((c) => c.body)).toEqual(['先聊点别的'])
  })

  it('needs every addressed bot to have reported it, otherwise it is a normal message', async () => {
    const w = await world()
    await reported(w, w.claude.id, ['compact'])
    await w.say(w.asWang, '/compact @小王的 Claude @老李的 Codex')
    await w.say(w.asWang, '/path/to/file @小王的 Claude 看下')
    const starts = w.sent.filter((m): m is RunStart => m.t === 'run.start')
    expect(starts.map((s) => s.command)).toEqual([null])
    expect(await w.allRuns()).toHaveLength(3)
  })

  it('/bot名:命令 addresses a command whose name a system command took', async () => {
    const w = await world()
    await reported(w, w.claude.id, ['new'])
    const res = await w.say(w.asWang, '/小王的Claude:new 参数')
    expect(res.body).toMatchObject({ mentions: [w.claude.id] })
    const start = w.sent.find((m): m is RunStart => m.t === 'run.start')!
    expect(start.command).toBe('/new 参数')
    expect(await w.eventsText()).toEqual([])
  })
})

describe('/cd', () => {
  it('asks the owner machine to bind a local dir (paths with spaces) and to reset', async () => {
    const w = await world()
    await w.say(w.asWang, '/cd @小王的 Claude /Users/wang/code/pay api')
    await w.say(w.asWang, '/cd @小王的 Claude --reset')
    const repo = {
      id: expect.any(String),
      url: 'git@example.com:team/pay.git',
      branch: 'main',
      protocol: 'auto',
    }
    expect(w.sent).toEqual([
      expect.objectContaining({
        t: 'workspace.cd',
        groupId: w.g.id,
        botId: w.claude.id,
        repo,
        path: '/Users/wang/code/pay api',
      }),
      expect.objectContaining({ t: 'workspace.cd', path: null }),
    ])
    expect(await w.eventsText()).toEqual([
      '已请求 小王的 Claude 绑定到 /Users/wang/code/pay api，等待所在电脑校验…',
      '已请求 小王的 Claude 使用托管工作区，等待所在电脑确认…',
    ])
    expect(await t.db.select().from(auditLogs)).toHaveLength(2)
  })

  it('rejects non-owners, bad targets, relative paths and force-sync groups', async () => {
    const w = await world()
    await w.say(w.asLi, '/cd @小王的 Claude /tmp/x')
    await w.say(w.asWang, '/cd /tmp/x')
    await w.say(w.asWang, '/cd @小王的 Claude @老李的 Codex /tmp/x')
    await w.say(w.asWang, '/cd @小王的 Claude code/x')
    await w.say(w.asWang, '/cd @小王的 Claude')
    await t.db.update(groups).set({ mode: 'force' }).where(eq(groups.id, w.g.id))
    await w.say(w.asWang, '/cd @小王的 Claude /tmp/x')
    const usage =
      '/cd 需要 @ 一个 Bot，如 /cd @小王的 Claude /本机/绝对路径，或 /cd @小王的 Claude --reset 回到托管'
    expect(await w.eventsText()).toEqual([
      '只有 Bot 主人可以使用 /cd',
      usage,
      usage,
      '/cd 需要本机绝对路径，如 /Users/me/code/repo',
      usage,
      '/cd 仅分区模式可用；强制同步群里非托管工作区的 Bot 为「不参与」',
    ])
    expect(w.sent).toEqual([])
  })

  it('reports an offline machine', async () => {
    const w = await world({ online: false })
    await w.say(w.asWang, '/cd @小王的 Claude /tmp/x')
    expect(await w.eventsText()).toEqual(['小王的 Claude 离线，无法执行 /cd'])
  })

  it('onCdResult posts the outcome', async () => {
    const w = await world()
    const base = {
      t: 'workspace.state',
      groupId: w.g.id,
      botId: w.claude.id,
      requestId: 'r',
      git: null,
      reason: null,
      remotes: [] as string[],
    } as const
    await onCdResult(t.ctx, { ...base, state: 'ready', path: '/tmp/x', error: null }, false)
    await onCdResult(t.ctx, { ...base, state: 'ready', path: '/managed/p', error: null }, true)
    await onCdResult(t.ctx, { ...base, state: 'failed', path: null, error: 'remote 与群仓库不一致' }, false)
    expect(await w.eventsText()).toEqual([
      '✓ 小王的 Claude 已绑定到 /tmp/x（本机目录）',
      '✓ 小王的 Claude 已使用托管工作区',
      '小王的 Claude 绑定工作区失败：remote 与群仓库不一致',
    ])
  })
})
