import type { GroupDto, TimelineDto } from '@gonggong/protocol'
import { and, asc, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  approvals,
  auditLogs,
  groupBots,
  groupRepos,
  groups,
  messages,
  questionSets,
  runs,
} from '../src/db/schema.js'
import { publishGroup, unreadByTeam } from '../src/modules/groups/service.js'
import { createTestApp, type TestApp } from './support/app.js'
import { client, events } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

async function people() {
  const wang = await t.seed.user({ name: '王磊' })
  const li = await t.seed.user({ name: '李建国' })
  const zhao = await t.seed.user({ name: '赵敏' })
  const { machine } = await t.seed.machine(wang.id)
  const { machine: liMachine } = await t.seed.machine(li.id)
  const wangBot = await t.seed.bot({ ownerId: wang.id, name: '小王的 Claude', machineId: machine.id })
  const liBot = await t.seed.bot({ ownerId: li.id, name: '老李的 Codex', machineId: liMachine.id })
  return {
    wang,
    li,
    zhao,
    wangBot,
    liBot,
    asWang: client(t, await t.seed.cookie(wang.id)),
    asLi: client(t, await t.seed.cookie(li.id)),
    asZhao: client(t, await t.seed.cookie(zhao.id)),
  }
}

const bodies = async (c: ReturnType<typeof client>, groupId: string) =>
  (await c.get<TimelineDto>(`/api/groups/${groupId}/timeline`)).body.messages.map((m) => m.body)

describe('create group', () => {
  it('makes the creator admin, auto-joins bot owners and posts event messages', async () => {
    const p = await people()
    const wangEvents = events(t, p.wang.id)
    const liEvents = events(t, p.li.id)
    const res = await p.asWang.post<GroupDto>('/api/groups', {
      name: '退款 v2 迁移',
      kind: 'group',
      memberIds: [p.zhao.id],
      botIds: [p.wangBot.id, p.liBot.id],
      repo: { url: 'git@git.corp:team/refund.git', branch: 'main' },
    })
    expect(res.status).toBe(200)
    const g = res.body
    expect(g).toMatchObject({ name: '退款 v2 迁移', kind: 'group', mode: 'partition', unread: 0 })
    expect(g.repo).toEqual({ url: 'git@git.corp:team/refund.git', branch: 'main', workBranch: null })
    expect(new Set(g.botIds)).toEqual(new Set([p.wangBot.id, p.liBot.id]))
    expect(g.members).toEqual(
      expect.arrayContaining([
        { userId: p.wang.id, name: '王磊', avatar: null, isAdmin: true },
        { userId: p.zhao.id, name: '赵敏', avatar: null, isAdmin: false },
        { userId: p.li.id, name: '李建国', avatar: null, isAdmin: false },
      ]),
    )
    expect(g.members).toHaveLength(3)
    const [repo] = await t.db.select().from(groupRepos).where(eq(groupRepos.groupId, g.id))
    expect(repo).toMatchObject({ url: 'git@git.corp:team/refund.git', baseBranch: 'main' })

    expect(await bodies(p.asWang, g.id)).toEqual([
      '王磊 创建了群 · 成为群管理员 · 邀请 赵敏、李建国',
      '群绑定仓库 git@git.corp:team/refund.git · 基准分支 main · 分区模式',
      '小王的 Claude 加入 · 所在电脑离线，上线后克隆托管工作区',
      '老李的 Codex 加入 · 所在电脑离线，上线后克隆托管工作区',
    ])
    expect(wangEvents).toContainEqual({ t: 'group.updated', group: expect.objectContaining({ id: g.id }) })
    expect(liEvents).toContainEqual({ t: 'group.updated', group: expect.objectContaining({ id: g.id }) })
  })

  it('creates a repo-less DM with only the creator and their own bots', async () => {
    const p = await people()
    t.ctx.hub.register(p.wangBot.machineId!, { send() {}, close() {} })
    const res = await p.asWang.post<GroupDto>('/api/groups', {
      name: '脚本实验',
      kind: 'dm',
      botIds: [p.wangBot.id],
    })
    expect(res.status).toBe(200)
    expect(res.body.members).toEqual([{ userId: p.wang.id, name: '王磊', avatar: null, isAdmin: true }])
    expect(res.body.repo).toBeNull()
    // DMs notify everything by default, groups only @.
    expect(res.body.notifyLevel).toBe('all')
    expect(await bodies(p.asWang, res.body.id)).toEqual([
      '王磊 创建了私聊 · 仅你和你的 Bot',
      '未绑定仓库 · 各 Bot 使用主人绑定的目录，仅分区模式',
      '小王的 Claude 加入 · 使用托管工作区，主人可在聊天区更换',
    ])
  })

  it('rejects a DM with someone else’s bot or other members', async () => {
    const p = await people()
    const other = await p.asWang.post('/api/groups', { name: 'x', kind: 'dm', botIds: [p.liBot.id] })
    expect(other.status).toBe(403)
    const withMember = await p.asWang.post('/api/groups', { name: 'x', kind: 'dm', memberIds: [p.li.id] })
    expect(withMember.status).toBe(400)
  })

  it('rejects deleted or unknown bots, unknown users and malformed repos', async () => {
    const p = await people()
    const gone = await t.seed.bot({ ownerId: p.wang.id, deletedAt: new Date() })
    for (const body of [
      { name: 'x', kind: 'group', botIds: [gone.id] },
      { name: 'x', kind: 'group', botIds: ['00000000-0000-0000-0000-000000000000'] },
      { name: 'x', kind: 'group', memberIds: ['00000000-0000-0000-0000-000000000000'] },
      { name: 'x', kind: 'group', repo: { url: 'not a url', branch: 'main' } },
      { name: '', kind: 'group' },
    ])
      expect((await p.asWang.post('/api/groups', body)).status).toBe(400)
  })

  it('accepts a pending bot', async () => {
    const p = await people()
    const pending = await t.seed.bot({ ownerId: p.zhao.id, name: '待绑定 Bot' })
    const res = await p.asWang.post<GroupDto>('/api/groups', {
      name: 'x',
      kind: 'group',
      botIds: [pending.id],
    })
    expect(res.status).toBe(200)
    expect(res.body.members.map((m) => m.userId)).toContain(p.zhao.id)
  })

  it('requires login', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/groups',
      payload: { name: 'x', kind: 'group' },
    })
    expect(res.statusCode).toBe(401)
  })
})

describe('reading groups', () => {
  it('shows a rich UI block of the last message as its summary', async () => {
    const p = await people()
    const g = await t.seed.group({ createdBy: p.wang.id, name: 'A' })
    const body = '```actions\n{"prompt":"发布吗？","options":[{"label":"发布"}]}\n```\n后续'
    await p.asWang.post(`/api/groups/${g.id}/messages`, { body, clientId: 'client-0001' })
    expect((await p.asWang.get<GroupDto[]>('/api/groups')).body[0]?.last).toBe('王磊：发布吗？：发布')
  })

  it('lists only my groups with unread, lastSeq and last line', async () => {
    const p = await people()
    const mine = await t.seed.group({ createdBy: p.wang.id, memberIds: [p.li.id], name: 'A' })
    await t.seed.group({ createdBy: p.zhao.id, name: 'B' })
    await p.asWang.post(`/api/groups/${mine.id}/messages`, { body: '我自己的', clientId: 'client-0001' })
    expect((await p.asLi.get<GroupDto[]>('/api/groups')).body[0]).toMatchObject({
      unread: 1,
      last: '王磊：我自己的',
    })
    await p.asLi.post(`/api/groups/${mine.id}/messages`, { body: '第一条', clientId: 'client-0002' })
    await p.asLi.post(`/api/groups/${mine.id}/messages`, { body: '第二条\n换行', clientId: 'client-0003' })

    const wangList = (await p.asWang.get<GroupDto[]>('/api/groups')).body
    expect(wangList.map((g) => g.name)).toEqual(['A'])
    expect(wangList[0]).toMatchObject({ unread: 2, last: '李建国：第二条' })
    expect((await p.asLi.get<GroupDto[]>('/api/groups')).body[0]).toMatchObject({ unread: 0 })

    const tl = (await p.asWang.get<TimelineDto>(`/api/groups/${mine.id}/timeline`)).body
    const lastSeq = tl.messages.at(-1)!.seq
    expect(wangList[0]!.lastSeq).toBe(lastSeq)

    const wangEvents = events(t, p.wang.id)
    expect((await p.asWang.post(`/api/groups/${mine.id}/read`, { seq: lastSeq })).status).toBe(200)
    expect((await p.asWang.get<GroupDto[]>('/api/groups')).body[0]!.unread).toBe(0)
    expect(wangEvents).toEqual([{ t: 'group.updated', group: expect.objectContaining({ unread: 0 }) }])
  })

  it('counts unread up to 100 and still sees a mention older than that', async () => {
    const p = await people()
    const g = await t.seed.group({ createdBy: p.wang.id, memberIds: [p.li.id], name: 'A' })
    await t.db.insert(messages).values(
      Array.from({ length: 150 }, (_, i) => ({
        groupId: g.id,
        kind: 'user',
        authorUserId: p.li.id,
        body: `第${i}条`,
        meta: i === 0 ? { userMentions: [p.wang.id] } : {},
      })),
    )

    const [mine] = (await p.asWang.get<GroupDto[]>('/api/groups')).body
    expect(mine).toMatchObject({ unread: 100, mentionCount: 1 })
    expect((await p.asLi.get<GroupDto[]>('/api/groups')).body[0]).toMatchObject({ mentionCount: 0 })
    // The 消息 badge counts DMs only: a group's @ is in 动态.
    expect((await unreadByTeam(t.ctx, p.wang.id)).get(g.teamId)).toBeUndefined()
  })

  it('lists the group with the latest message first, an empty one by when it was created', async () => {
    const p = await people()
    const a = await t.seed.group({ createdBy: p.wang.id, name: 'A' })
    const b = await t.seed.group({ createdBy: p.wang.id, name: 'B' })
    await t.db
      .update(groups)
      .set({ createdAt: new Date('2026-01-01T00:00:00Z') })
      .where(eq(groups.id, a.id))
    await t.db
      .update(groups)
      .set({ createdAt: new Date('2026-01-02T00:00:00Z') })
      .where(eq(groups.id, b.id))
    await t.db.update(messages).set({ createdAt: new Date('2026-01-01T00:00:00Z') })
    const empty = await t.seed.group({ createdBy: p.wang.id, name: 'C' })
    await t.db.delete(messages).where(eq(messages.groupId, empty.id))
    await t.db
      .update(groups)
      .set({ createdAt: new Date('2026-01-03T00:00:00Z') })
      .where(eq(groups.id, empty.id))
    const list = async () => (await p.asWang.get<GroupDto[]>('/api/groups')).body
    expect((await list()).map((g) => g.name)).toEqual(['C', 'B', 'A'])

    await p.asWang.post(`/api/groups/${a.id}/messages`, { body: '新消息', clientId: 'client-0001' })
    const after = await list()
    expect(after.map((g) => g.name)).toEqual(['A', 'C', 'B'])
    const sent = (await p.asWang.get<TimelineDto>(`/api/groups/${a.id}/timeline`)).body.messages.at(-1)!
    expect(after[0]!.lastAt).toBe(sent.createdAt)
    expect(after[1]!.lastAt).toBe('2026-01-03T00:00:00.000Z')
  })

  it('pushes each member their own view of a group, in as many queries however many members', async () => {
    const p = await people()
    const more = await Promise.all([1, 2, 3, 4].map((i) => t.seed.user({ name: `成员${i}` })))
    const big = await t.seed.group({ createdBy: p.wang.id, memberIds: [p.li.id, ...more.map((u) => u.id)] })
    const small = await t.seed.group({ createdBy: p.wang.id, memberIds: [p.li.id] })
    await p.asLi.post(`/api/groups/${big.id}/messages`, { body: '在吗', clientId: 'client-0001' })
    await p.asLi.post(`/api/groups/${small.id}/messages`, { body: '在吗', clientId: 'client-0002' })
    const count = async (groupId: string) => {
      const spies = (['select', 'selectDistinct', 'selectDistinctOn'] as const).map((m) =>
        vi.spyOn(t.ctx.db, m),
      )
      await publishGroup(t.ctx, groupId)
      const n = spies.reduce((sum, s) => sum + s.mock.calls.length, 0)
      for (const s of spies) s.mockRestore()
      return n
    }
    // The app's background engines share ctx.db and can only add to a count: the quietest run is publishGroup's own.
    const queries = async (groupId: string) => {
      const runs: number[] = []
      for (let i = 0; i < 3; i++) runs.push(await count(groupId))
      return Math.min(...runs)
    }
    expect(await queries(big.id)).toBe(await queries(small.id))

    const [wang, li] = [events(t, p.wang.id), events(t, p.li.id)]
    await publishGroup(t.ctx, big.id)
    expect(wang).toEqual([
      { t: 'group.updated', group: expect.objectContaining({ unread: 1, last: '李建国：在吗' }) },
    ])
    expect(li).toEqual([
      { t: 'group.updated', group: expect.objectContaining({ unread: 0, last: '李建国：在吗' }) },
    ])
  })

  it('flags groups where a bot is running, waiting for approval or for an answer', async () => {
    const p = await people()
    const seedRun = async (name: string, status: string) => {
      const g = await t.seed.group({
        createdBy: p.wang.id,
        name,
        memberIds: [p.li.id],
        botIds: [p.wangBot.id],
      })
      const [m] = await t.db
        .insert(messages)
        .values({ groupId: g.id, kind: 'user', authorUserId: p.wang.id, body: '@Bot 干活' })
        .returning()
      const [r] = await t.db
        .insert(runs)
        .values({
          groupId: g.id,
          botId: p.wangBot.id,
          triggerMessageId: m!.id,
          triggerUserId: p.wang.id,
          originUserId: p.wang.id,
          status,
        })
        .returning()
      return r!.id
    }
    const running = await seedRun('跑', 'running')
    const approval = await seedRun('批', 'awaiting_approval')
    const answer = await seedRun('问', 'awaiting_answer')
    await seedRun('排', 'queued')
    await seedRun('完', 'completed')
    await t.seed.group({ createdBy: p.wang.id, name: '空' })

    const list = (await p.asWang.get<GroupDto[]>('/api/groups')).body
    expect(Object.fromEntries(list.map((g) => [g.name, g.liveRunIds]))).toEqual({
      跑: [running],
      批: [approval],
      问: [answer],
      排: [],
      完: [],
      空: [],
    })

    const expiresAt = new Date(Date.now() + 600_000)
    await t.db.insert(approvals).values({
      runId: approval,
      requestId: 'r1',
      title: '执行命令',
      toolKind: 'execute',
      detail: 'rm -rf build',
      options: [],
      expiresAt,
    })
    await t.db.insert(questionSets).values({
      runId: answer,
      requestId: 'q1',
      questions: [{ id: 'a', type: 'text', title: '用哪个库？', options: [], recommended: null }],
      expiresAt,
    })
    const views = async (c: ReturnType<typeof client>) =>
      Object.fromEntries((await c.get<GroupDto[]>('/api/groups')).body.map((g) => [g.name, g.liveRuns]))
    const wang = await views(p.asWang)
    expect(wang.批).toEqual([
      {
        id: approval,
        botId: p.wangBot.id,
        status: 'awaiting_approval',
        needsMe: true,
        title: 'rm -rf build',
      },
    ])
    expect(wang.问).toEqual([
      { id: answer, botId: p.wangBot.id, status: 'awaiting_answer', needsMe: true, title: '用哪个库？' },
    ])
    expect(wang.排).toEqual([expect.objectContaining({ status: 'queued', needsMe: false })])
    expect([wang.跑?.length, wang.完, wang.空]).toEqual([1, [], []])
    // Only the bot owner decides; the question is the trigger user's (also wang's) to answer.
    const li = await views(p.asLi)
    expect([li.批?.[0]?.needsMe, li.问?.[0]?.needsMe]).toEqual([false, false])
  })

  it('never moves the read cursor backwards', async () => {
    const p = await people()
    const g = await t.seed.group({ createdBy: p.wang.id, memberIds: [p.li.id] })
    await p.asLi.post(`/api/groups/${g.id}/messages`, { body: 'a', clientId: 'client-0001' })
    await p.asWang.post(`/api/groups/${g.id}/read`, {})
    await p.asWang.post(`/api/groups/${g.id}/read`, { seq: 0 })
    expect((await p.asWang.get<GroupDto>(`/api/groups/${g.id}`)).body.unread).toBe(0)
  })

  it('hides groups from non-members', async () => {
    const p = await people()
    const g = await t.seed.group({ createdBy: p.wang.id })
    expect((await p.asZhao.get(`/api/groups/${g.id}`)).status).toBe(404)
    expect((await p.asZhao.get(`/api/groups/${g.id}/timeline`)).status).toBe(404)
    expect((await p.asZhao.post(`/api/groups/${g.id}/read`, {})).status).toBe(404)
    expect((await p.asZhao.get('/api/groups/not-a-uuid')).status).toBe(404)
  })
})

describe('membership management', () => {
  it('any member adds a member unless the group lets only admins invite', async () => {
    const p = await people()
    const g = await t.seed.group({ createdBy: p.wang.id, memberIds: [p.li.id] })
    await t.db.update(groups).set({ adminOnlyInvite: true }).where(eq(groups.id, g.id))
    expect((await p.asLi.post(`/api/groups/${g.id}/members`, { userIds: [p.zhao.id] })).status).toBe(403)
    await t.db.update(groups).set({ adminOnlyInvite: false }).where(eq(groups.id, g.id))
    const res = await p.asLi.post<GroupDto>(`/api/groups/${g.id}/members`, { userIds: [p.zhao.id] })
    expect(res.status).toBe(200)
    expect(res.body.members.map((m) => m.userId)).toContain(p.zhao.id)
    expect((await bodies(p.asZhao, g.id)).at(-1)).toBe('李建国 邀请 赵敏 加入群')
  })

  it('admin adds a member', async () => {
    const p = await people()
    const g = await t.seed.group({ createdBy: p.wang.id, memberIds: [p.li.id] })
    await t.db.update(groups).set({ adminOnlyInvite: true }).where(eq(groups.id, g.id))
    const zhaoEvents = events(t, p.zhao.id)
    const res = await p.asWang.post<GroupDto>(`/api/groups/${g.id}/members`, { userIds: [p.zhao.id] })
    expect(res.status).toBe(200)
    expect(res.body.members.map((m) => m.userId)).toContain(p.zhao.id)
    expect(zhaoEvents).toContainEqual({ t: 'group.updated', group: expect.objectContaining({ id: g.id }) })
    expect((await bodies(p.asZhao, g.id)).at(-1)).toBe('王磊 邀请 赵敏 加入群')
    expect((await p.asWang.post(`/api/groups/${g.id}/members`, { userIds: [p.zhao.id] })).status).toBe(200)
  })

  it('admin adds several members at once, announced in one event; one unknown id adds nobody', async () => {
    const p = await people()
    const zhou = await t.seed.user({ name: '周芳' })
    const g = await t.seed.group({ createdBy: p.wang.id, memberIds: [p.li.id] })
    const url = `/api/groups/${g.id}/members`
    expect((await p.asWang.post(url, { userIds: [p.zhao.id, crypto.randomUUID()] })).status).toBe(400)
    expect((await p.asWang.post(url, { userIds: [] })).status).toBe(400)
    const res = await p.asWang.post<GroupDto>(url, { userIds: [p.li.id, p.zhao.id, zhou.id, p.zhao.id] })
    expect(res.status).toBe(200)
    expect(res.body.members.map((m) => m.userId)).toEqual(
      expect.arrayContaining([p.wang.id, p.li.id, p.zhao.id, zhou.id]),
    )
    expect(res.body.members).toHaveLength(4)
    expect((await bodies(p.asWang, g.id)).filter((b) => b?.includes('邀请'))).toEqual([
      '王磊 邀请 赵敏、周芳 加入群',
    ])
  })

  it('removing a member also removes their bots and tells them', async () => {
    const p = await people()
    const g = await t.seed.group({
      createdBy: p.wang.id,
      memberIds: [p.li.id],
      botIds: [p.wangBot.id, p.liBot.id],
    })
    const liEvents = events(t, p.li.id)
    const res = await p.asWang.del<GroupDto>(`/api/groups/${g.id}/members/${p.li.id}`)
    expect(res.status).toBe(200)
    expect(res.body.members.map((m) => m.userId)).toEqual([p.wang.id])
    expect(res.body.botIds).toEqual([p.wangBot.id])
    const [row] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, p.liBot.id)))
    expect(row?.removedAt).not.toBeNull()
    expect(liEvents).toEqual([{ t: 'group.removed', groupId: g.id }])
    expect((await p.asLi.get(`/api/groups/${g.id}`)).status).toBe(404)
    expect((await bodies(p.asWang, g.id)).slice(-2)).toEqual([
      '老李的 Codex 被移出 · 工作区保留',
      '王磊 将 李建国 移出群',
    ])
  })

  it('pushes to the members as they are now, however recently the group was pushed to', async () => {
    const p = await people()
    const g = await t.seed.group({ createdBy: p.wang.id, memberIds: [p.li.id] })
    const zhao = events(t, p.zhao.id)
    const li = events(t, p.li.id)
    const pushed = async () => {
      zhao.length = 0
      li.length = 0
      await publishGroup(t.ctx, g.id)
      return { zhao: zhao.some((e) => e.t === 'group.updated'), li: li.some((e) => e.t === 'group.updated') }
    }
    expect(await pushed()).toEqual({ zhao: false, li: true })
    await p.asWang.post(`/api/groups/${g.id}/members`, { userIds: [p.zhao.id] })
    await p.asWang.del(`/api/groups/${g.id}/members/${p.li.id}`)
    expect(await pushed()).toEqual({ zhao: true, li: false })
    await p.asWang.post(`/api/groups/${g.id}/bots`, { botId: p.liBot.id })
    expect(await pushed()).toEqual({ zhao: true, li: true })
  })

  it('the last admin cannot be removed', async () => {
    const p = await people()
    const g = await t.seed.group({ createdBy: p.wang.id, memberIds: [p.li.id] })
    expect((await p.asWang.del(`/api/groups/${g.id}/members/${p.wang.id}`)).status).toBe(409)
  })

  it('adding a bot auto-joins its owner; removing keeps the workspace row', async () => {
    const p = await people()
    const g = await t.seed.group({ createdBy: p.wang.id })
    const liEvents = events(t, p.li.id)
    const added = await p.asWang.post<GroupDto>(`/api/groups/${g.id}/bots`, { botId: p.liBot.id })
    expect(added.status).toBe(200)
    expect(added.body.botIds).toEqual([p.liBot.id])
    expect(added.body.members.map((m) => m.userId)).toContain(p.li.id)
    expect(liEvents).toContainEqual({ t: 'group.updated', group: expect.objectContaining({ id: g.id }) })

    const removed = await p.asWang.del<GroupDto>(`/api/groups/${g.id}/bots/${p.liBot.id}`)
    expect(removed.body.botIds).toEqual([])
    expect(removed.body.members.map((m) => m.userId)).toContain(p.li.id)
    const rows = await t.db.select().from(groupBots).where(eq(groupBots.groupId, g.id))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.removedAt).not.toBeNull()

    const again = await p.asWang.post<GroupDto>(`/api/groups/${g.id}/bots`, { botId: p.liBot.id })
    expect(again.body.botIds).toEqual([p.liBot.id])
  })

  it('a member pulls in only their own bots; admins pull in anyone’s', async () => {
    const p = await people()
    const g = await t.seed.group({ createdBy: p.wang.id, memberIds: [p.li.id] })
    expect((await p.asLi.post(`/api/groups/${g.id}/bots`, { botId: p.wangBot.id })).status).toBe(403)
    const res = await p.asLi.post<GroupDto>(`/api/groups/${g.id}/bots`, { botId: p.liBot.id })
    expect(res.status).toBe(200)
    expect(res.body.botIds).toEqual([p.liBot.id])
    expect((await p.asLi.del(`/api/groups/${g.id}/bots/${p.liBot.id}`)).status).toBe(403)
    expect((await p.asWang.post(`/api/groups/${g.id}/bots`, { botId: p.wangBot.id })).status).toBe(200)
  })

  it('a DM only accepts the creator’s own bots and no other members', async () => {
    const p = await people()
    const dm = await t.seed.group({ createdBy: p.wang.id, kind: 'dm' })
    expect((await p.asWang.post(`/api/groups/${dm.id}/bots`, { botId: p.liBot.id })).status).toBe(403)
    expect((await p.asWang.post(`/api/groups/${dm.id}/members`, { userIds: [p.li.id] })).status).toBe(400)
    expect((await p.asWang.post(`/api/groups/${dm.id}/bots`, { botId: p.wangBot.id })).status).toBe(200)
  })

  it('audits every admin action', async () => {
    const p = await people()
    const g = (
      await p.asWang.post<GroupDto>('/api/groups', { name: 'g', kind: 'group', memberIds: [], botIds: [] })
    ).body
    await p.asWang.post(`/api/groups/${g.id}/members`, { userIds: [p.zhao.id] })
    await p.asWang.post(`/api/groups/${g.id}/bots`, { botId: p.liBot.id })
    await p.asWang.del(`/api/groups/${g.id}/bots/${p.liBot.id}`)
    await p.asWang.del(`/api/groups/${g.id}/members/${p.zhao.id}`)
    await p.asWang.patch(`/api/groups/${g.id}/repo`, { url: 'git@git.corp:team/refund.git', branch: 'main' })
    const rows = await t.db.select().from(auditLogs).orderBy(asc(auditLogs.id))
    expect(rows.map((r) => [r.category, r.action, r.actorUserId, r.groupId])).toEqual(
      [
        'group.member.add',
        'group.bot.add',
        'group.bot.remove',
        'group.member.remove',
        'group.repo.change',
      ].map((a) => ['admin', a, p.wang.id, g.id]),
    )
    expect(rows.map((r) => r.detail)).toEqual([
      { userId: p.zhao.id, name: '赵敏' },
      { botId: p.liBot.id, name: '老李的 Codex' },
      { botId: p.liBot.id, name: '老李的 Codex' },
      { userId: p.zhao.id, name: '赵敏' },
      { url: 'git@git.corp:team/refund.git', branch: 'main', previous: null },
    ])
  })

  it('non-members get not_found on management routes', async () => {
    const p = await people()
    const g = await t.seed.group({ createdBy: p.wang.id })
    expect((await p.asZhao.post(`/api/groups/${g.id}/bots`, { botId: p.liBot.id })).status).toBe(404)
    expect((await p.asZhao.del(`/api/groups/${g.id}/members/${p.wang.id}`)).status).toBe(404)
  })
})
