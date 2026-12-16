import type { SearchResultDto } from '@gonggong/protocol'
import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bots, groupRepos, messages, runEvents, runs } from '../src/db/schema.js'
import { seal } from '../src/lib/seal.js'
import { purgeExpiredRuns } from '../src/modules/runs/retention.js'
import { sealEvent } from '../src/modules/runs/sealed.js'
import { fillRunSearchText, startRunSearchText } from '../src/modules/runs/search-text.js'
import { createTestApp, type TestApp } from './support/app.js'
import { bareRepo } from './support/git.js'
import { client } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const DAY = 86_400_000
const searchTextOf = async (runId: string) =>
  (await t.db.select({ s: runs.searchText }).from(runs).where(eq(runs.id, runId)))[0]!.s

const PATCH = `diff --git a/server/refund/v2/handler.go b/server/refund/v2/handler.go
--- a/server/refund/v2/handler.go
+++ b/server/refund/v2/handler.go
@@ -1 +1 @@
-a
+b
diff --git a/docs/api.md b/docs/api.md
`

async function world() {
  const me = await t.seed.user({ name: '王磊' })
  const stranger = await t.seed.user({ name: '外人' })
  const bot = await t.seed.bot({ ownerId: me.id, name: '小王的 Claude' })
  const mine = await t.seed.group({ createdBy: me.id, name: '支付服务重构', botIds: [bot.id] })
  const theirs = await t.seed.group({ createdBy: stranger.id, name: '别人的群', botIds: [bot.id] })
  let at = Date.parse('2026-09-23T10:00:00Z')
  const tick = () => {
    at += 1000
    return new Date(at)
  }
  const say = async (groupId: string, body: string, o: { botId?: string; runId?: string } = {}) => {
    const [m] = await t.db
      .insert(messages)
      .values({
        groupId,
        kind: o.botId ? 'bot' : 'user',
        authorUserId: o.botId ? null : me.id,
        authorBotId: o.botId ?? null,
        body,
        runId: o.runId ?? null,
        createdAt: tick(),
      })
      .returning()
    return m!
  }
  const run = async (groupId: string, o: Partial<typeof runs.$inferInsert> = {}) => {
    const trigger = await say(groupId, '@小王的 Claude 迁移退款接口')
    const [r] = await t.db
      .insert(runs)
      .values({
        groupId,
        botId: bot.id,
        triggerMessageId: trigger.id,
        triggerUserId: me.id,
        originUserId: me.id,
        status: 'completed',
        queuedAt: tick(),
        ...o,
      })
      .returning()
    return r!
  }
  const api = client(t, await t.seed.cookie(me.id))
  const search = async (q: string, tab: string) =>
    (await api.get<SearchResultDto[]>(`/api/search?q=${encodeURIComponent(q)}&tab=${tab}`)).body
  return { me, bot, mine, theirs, say, run, api, search }
}

describe('⌘K search', () => {
  it('finds messages only in my groups, newest first, treating LIKE wildcards literally', async () => {
    const w = await world()
    const old = await w.say(w.mine.id, '退款 v1 下周一下线')
    const r = await w.run(w.mine.id)
    const reply = await w.say(w.mine.id, '退款字段变化如下', { botId: w.bot.id, runId: r.id })
    await w.say(w.theirs.id, '退款 秘密')
    await w.say(w.mine.id, '100% 完成')

    const hits = await w.search('退款', 'msg')
    expect(hits.map((h) => h.messageId)).toEqual([reply.id, expect.any(String), old.id])
    expect(hits[0]).toEqual({
      kind: 'msg',
      title: '退款字段变化如下',
      sub: '小王的 Claude 最终回复 · 支付服务重构',
      groupId: w.mine.id,
      groupKind: 'group',
      messageId: reply.id,
      runId: r.id,
      at: expect.any(String),
    })
    expect(hits[2]!.sub).toBe('王磊 · 支付服务重构')
    expect((await w.search('%', 'msg')).map((h) => h.title)).toEqual(['100% 完成'])
    expect((await w.api.get('/api/search?q=&tab=msg')).status).toBe(400)
  })

  it('finds files touched by runs from their patch headers, once per group and path', async () => {
    const w = await world()
    const a = await w.run(w.mine.id, { patch: PATCH })
    await w.run(w.mine.id, { patch: PATCH })
    await w.run(w.theirs.id, { patch: PATCH })
    const hits = await w.search('HANDLER', 'file')
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({
      kind: 'file',
      title: 'server/refund/v2/handler.go',
      sub: '小王的 Claude 工作区 · 支付服务重构',
      groupId: w.mine.id,
      runId: expect.any(String),
    })
    expect(hits[0]!.runId).not.toBe(a.id)
    expect((await w.search('api.md', 'file')).map((h) => h.title)).toEqual(['docs/api.md'])
  })

  it('reads file paths from sealed patches', async () => {
    const w = await world()
    const r = await w.run(w.mine.id, { patch: seal(PATCH) })
    expect((await w.search('handler', 'file')).map((h) => [h.title, h.runId])).toEqual([
      ['server/refund/v2/handler.go', r.id],
    ])
  })

  it('reads a run’s patch once, not on every search', async () => {
    const w = await world()
    const a = await w.run(w.mine.id, { patch: seal(PATCH) })
    expect((await w.search('handler', 'file')).map((h) => h.runId)).toEqual([a.id])
    const b = await w.run(w.mine.id, { patch: PATCH.replaceAll('server/refund/v2', 'web/refund') })
    const sent: [string, unknown[]][] = []
    t.db.$client.options.debug = (_conn, query, params) => sent.push([query, params])
    // Parameters of the queries that load patches.
    const patchReads = () =>
      sent
        .filter(([q]) => /^select\b/.test(q) && q.slice(0, q.indexOf(' from ')).includes('"patch"'))
        .map(([, params]) => params)
    expect((await w.search('handler', 'file')).map((h) => [h.title, h.runId])).toEqual([
      ['web/refund/handler.go', b.id],
      ['server/refund/v2/handler.go', a.id],
    ])
    expect(patchReads()).toEqual([[b.id]])
    expect((await w.search('handler', 'file')).map((h) => h.runId)).toEqual([b.id, a.id])
    expect(patchReads()).toEqual([[b.id]])
  })

  it('also finds base-branch files from the mirror of my groups, after workspace changes', async () => {
    const w = await world()
    const remote = bareRepo()
    remote.commit('server/refund/v1/handler.go', 'package v1\n')
    remote.commit('server/refund/v2/handler.go', 'package v2\n')
    for (const groupId of [w.mine.id, w.theirs.id])
      await t.db.insert(groupRepos).values({ groupId, url: remote.url, baseBranch: 'main' })
    const run = await w.run(w.mine.id, { patch: PATCH })
    const workspace = ['server/refund/v2/handler.go', '小王的 Claude 工作区 · 支付服务重构', run.id]
    // A mirror never synced is cloned in the background: search doesn't wait for it.
    const first = await w.search('handler', 'file')
    expect(first.map((h) => [h.title, h.sub, h.runId])).toEqual([workspace])
    await expect
      .poll(async () => (await w.search('handler', 'file')).map((h) => [h.title, h.sub, h.runId]))
      .toEqual([workspace, ['server/refund/v1/handler.go', 'main 镜像 · 支付服务重构', null]])
  })

  it('finds runs by bot, step, reply or process; expired processes only by their card summary', async () => {
    const w = await world()
    const live = await w.run(w.mine.id, { status: 'running', step: '正在编译', filesChanged: 4 })
    await t.db
      .insert(runEvents)
      .values({ runId: live.id, kind: 'tool', payload: { title: 'go build ./refund/...' } })
    const expired = await w.run(w.mine.id, { step: '首页埋点改造', purgedAt: new Date() })
    await t.db
      .insert(runEvents)
      .values({ runId: expired.id, kind: 'tool', payload: { title: 'go build ./legacy/...' } })
    await w.say(w.mine.id, '埋点已改完', { botId: w.bot.id, runId: expired.id })
    await w.run(w.theirs.id, { step: '正在编译' })

    const sealed = await w.run(w.mine.id, { step: '' })
    await t.db.insert(runEvents).values({
      runId: sealed.id,
      kind: 'text',
      payload: sealEvent({ kind: 'text', delta: '私密输出 go build' }),
    })
    expect((await w.search('go build', 'run')).map((h) => h.runId)).toEqual([live.id])
    expect((await w.search('编译', 'run'))[0]).toEqual({
      kind: 'run',
      title: '小王的 Claude · 迁移退款接口',
      sub: '支付服务重构 · 正在编译 · 改动 4 文件',
      groupId: w.mine.id,
      groupKind: 'group',
      messageId: null,
      runId: live.id,
      purged: false,
      at: expect.any(String),
    })
    const exp = await w.search('埋点', 'run')
    expect(exp.map((h) => h.runId)).toEqual([expired.id])
    expect(exp[0]!.sub).toBe('支付服务重构 · 首页埋点改造 · 运行过程已过期，仅保留卡片摘要')
    expect(exp[0]!.purged).toBe(true)
    expect((await w.search('小王', 'run')).map((h) => h.runId)).toEqual([sealed.id, expired.id, live.id])
    // Ciphertext never matches: sealed output is not searchable.
    expect(await w.search('v1:', 'run')).toEqual([])
  })

  it('finds an ended run through its search text: reply and tool titles, the bot’s current name, the card after purge', async () => {
    const w = await world()
    const ended = await w.run(w.mine.id, { step: '退款接口迁移', endedAt: new Date(Date.now() - 40 * DAY) })
    await t.db.insert(runEvents).values([
      { runId: ended.id, kind: 'tool', payload: { kind: 'tool', title: 'go vet ./refund/...' } },
      { runId: ended.id, kind: 'status', payload: { kind: 'status', step: '核对对账单' } },
    ])
    await w.say(w.mine.id, '退款字段已对齐', { botId: w.bot.id, runId: ended.id })
    expect(await fillRunSearchText(t.ctx)).toBe(1)
    const text = await searchTextOf(ended.id)
    for (const part of ['退款接口迁移', '退款字段已对齐', 'go vet ./refund/...', '核对对账单'])
      expect(text).toContain(part)
    expect(text).not.toContain('小王')
    for (const q of ['go vet', '对账单', '字段已对齐', '小王的 Claude'])
      expect((await w.search(q, 'run')).map((h) => h.runId)).toEqual([ended.id])

    await t.db.update(bots).set({ name: '退款助手' }).where(eq(bots.id, w.bot.id))
    expect((await w.search('退款助手', 'run')).map((h) => h.runId)).toEqual([ended.id])
    expect(await w.search('小王的 Claude', 'run')).toEqual([])

    expect(await purgeExpiredRuns(t.ctx)).toBe(1)
    expect(await searchTextOf(ended.id)).not.toContain('go vet')
    expect(await w.search('go vet', 'run')).toEqual([])
    expect(await w.search('对账单', 'run')).toEqual([])
    for (const q of ['接口迁移', '字段已对齐'])
      expect((await w.search(q, 'run')).map((h) => h.runId)).toEqual([ended.id])
  })

  it('fills the search text of ended runs in batches; live runs are found without it', async () => {
    const w = await world()
    const ended = await Promise.all(['一', '二', '三'].map((n) => w.run(w.mine.id, { step: `第${n}轮` })))
    const live = await w.run(w.mine.id, { status: 'running', step: '' })
    await t.db
      .insert(runEvents)
      .values({ runId: live.id, kind: 'tool', payload: { kind: 'tool', title: 'cargo clippy' } })
    expect(await fillRunSearchText(t.ctx, 2)).toBe(3)
    for (const r of ended) expect(await searchTextOf(r.id)).toContain('轮')
    expect(await searchTextOf(live.id)).toBeNull()
    expect(await fillRunSearchText(t.ctx)).toBe(0)
    expect((await w.search('clippy', 'run')).map((h) => h.runId)).toEqual([live.id])
    expect((await w.search('第二轮', 'run')).map((h) => h.runId)).toEqual([ended[1]!.id])
  })

  it('finds runs older than the newest ones it reads first, and pages common terms from those', async () => {
    const w = await world()
    const old = await w.run(w.mine.id, { step: '远古回滚' })
    const trigger = old.triggerMessageId
    await t.db.execute(sql`insert into runs
      (group_id, bot_id, trigger_message_id, trigger_user_id, origin_user_id, status, step, created_at)
      select ${w.mine.id}, ${w.bot.id}, ${trigger}, ${w.me.id}, ${w.me.id}, 'completed', '第 ' || i || ' 轮',
        now() + i * interval '1 second'
      from generate_series(1, 1000) i`)
    await fillRunSearchText(t.ctx)
    expect((await w.search('远古回滚', 'run')).map((h) => h.runId)).toEqual([old.id])
    const common = await w.search('轮', 'run')
    expect(common.map((h) => h.sub)).toEqual(
      Array.from({ length: 20 }, (_, i) => `支付服务重构 · 第 ${1000 - i} 轮`),
    )
  })

  it('fills the search text in the background as runs end', async () => {
    const w = await world()
    const stop = startRunSearchText(t.ctx, 10)
    try {
      const r = await w.run(w.mine.id, { step: '后台回填' })
      await expect.poll(() => searchTextOf(r.id)).toContain('后台回填')
    } finally {
      await stop()
    }
  })
})
