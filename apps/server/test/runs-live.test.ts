import type { LiveBoardDto } from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { groupMembers, messages, runs } from '../src/db/schema.js'
import { setLiveContext } from '../src/modules/runs/streams.js'
import { createTestApp, type TestApp } from './support/app.js'
import { client } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const MIN = 60_000

async function world() {
  const wang = await t.seed.user({ name: '王磊' })
  const li = await t.seed.user({ name: '李建国' })
  const bot = await t.seed.bot({ ownerId: wang.id, name: '小王的 Claude' })
  const mine = await t.seed.group({ createdBy: wang.id, name: '研发群', botIds: [bot.id] })
  const others = await t.seed.group({ createdBy: li.id, visibility: 'private', botIds: [bot.id] })
  const away = await t.seed.team({ ownerId: wang.id, name: '另一团队' })
  const awayGroup = await t.seed.group({ createdBy: wang.id, teamId: away.id, botIds: [bot.id] })
  const msg = async (groupId: string, body: string, meta: Record<string, unknown> = {}) => {
    const [m] = await t.db.insert(messages).values({ groupId, kind: 'user', body, meta }).returning()
    await t.db.update(messages).set({ threadRootId: m!.id }).where(eq(messages.id, m!.id))
    return m!
  }
  const now = Date.now()
  const run = async (
    groupId: string,
    status: string,
    o: { endedAgo?: number; root?: string; trigger?: string } = {},
  ) => {
    const trigger = o.trigger ?? (await msg(groupId, '跑一下')).id
    const [r] = await t.db
      .insert(runs)
      .values({
        groupId,
        botId: bot.id,
        triggerMessageId: trigger,
        threadRootId: o.root ?? null,
        originUserId: wang.id,
        status,
        queuedAt: new Date(now - 30 * MIN),
        startedAt: new Date(now - 30 * MIN),
        endedAt: o.endedAgo === undefined ? null : new Date(now - o.endedAgo),
      })
      .returning()
    return r!
  }
  const board = async () => {
    const res = await client(t, await t.seed.cookie(wang.id)).get<LiveBoardDto>('/api/runs/live')
    expect(res.status).toBe(200)
    return res.body
  }
  return { wang, bot, mine, others, awayGroup, msg, run, board }
}

describe('GET /api/runs/live', () => {
  it("returns the current team's unfinished and recently ended runs of the caller's groups", async () => {
    const w = await world()
    const running = await w.run(w.mine.id, 'running')
    const approving = await w.run(w.mine.id, 'awaiting_approval')
    const waiting = await w.run(w.mine.id, 'offline_wait')
    const queued = await w.run(w.mine.id, 'queued')
    const recent = await w.run(w.mine.id, 'completed', { endedAgo: 2 * MIN })
    const older = await w.run(w.mine.id, 'failed', { endedAgo: 5 * MIN })
    await w.run(w.mine.id, 'completed', { endedAgo: 11 * MIN })
    await w.run(w.others.id, 'running')
    await w.run(w.awayGroup.id, 'running')

    const b = await w.board()
    const ids = b.runs.map((r) => r.id)
    expect(new Set(ids.slice(0, 4))).toEqual(new Set([running.id, approving.id, waiting.id, queued.id]))
    expect(ids.slice(4)).toEqual([recent.id, older.id])
    expect(b.runs.find((r) => r.id === approving.id)).toMatchObject({
      status: 'awaiting_approval',
      approvals: [],
    })
  })

  it('names threads by title or the first line of their root, and gives only the touched groups bot states', async () => {
    const w = await world()
    const titled = await w.msg(w.mine.id, '发版前要不要冻结主干？', { threadTitle: '冻结主干' })
    const plain = await w.msg(w.mine.id, '修一下登录页\n顺便看看样式')
    const a = await w.run(w.mine.id, 'running', { root: titled.id })
    await w.run(w.mine.id, 'awaiting_answer', { root: plain.id })
    await w.run(w.mine.id, 'running')
    const quiet = await t.seed.group({ createdBy: w.wang.id, botIds: [w.bot.id] })
    setLiveContext(a.id, { context: { used: 1200, size: 200_000 }, breakdown: { tools: [], turns: [] } })

    const b = await w.board()
    expect(b.threads).toEqual({
      [titled.id]: { groupId: w.mine.id, title: '冻结主干' },
      [plain.id]: { groupId: w.mine.id, title: '修一下登录页' },
    })
    expect(Object.keys(b.botStates)).toEqual([w.mine.id])
    expect(b.botStates[w.mine.id]?.map((s) => s.botId)).toEqual([w.bot.id])
    expect(b.botStates[quiet.id]).toBeUndefined()
    expect(b.liveContexts).toEqual({ [a.id]: { used: 1200, size: 200_000 } })
  })

  it('keeps the newest 50 recently ended runs', async () => {
    const w = await world()
    const ended = []
    for (let i = 0; i < 52; i++) ended.push(await w.run(w.mine.id, 'completed', { endedAgo: (i + 1) * 1000 }))
    const b = await w.board()
    expect(b.runs.map((r) => r.id)).toEqual(ended.slice(0, 50).map((r) => r.id))
  })

  it('leaves out groups the caller has left', async () => {
    const w = await world()
    await w.run(w.mine.id, 'running')
    await t.db.delete(groupMembers).where(eq(groupMembers.userId, w.wang.id))
    expect((await w.board()).runs).toEqual([])
  })
})
