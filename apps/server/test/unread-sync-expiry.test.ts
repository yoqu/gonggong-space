import type {
  GroupDto,
  MessageDto,
  NotificationDto,
  NotificationUnreadDto,
  TeamDto,
  ThreadInboxDto,
  ThreadStateDto,
  ThreadUnreadDto,
} from '@gonggong/protocol'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  feishuIdentities,
  groupMembers,
  messages,
  notifications,
  systemParams,
  threadFollows,
} from '../src/db/schema.js'
import { seal } from '../src/lib/seal.js'
import { forgetSysParams } from '../src/modules/admin/params.js'
import { feishuIdle } from '../src/modules/feishu/mirror.js'
import { createTestApp, type TestApp } from './support/app.js'
import type { FakeUser } from './support/feishu.js'
import { client, events } from './support/http.js'

const DAY_MS = 86_400_000
const MAIN = 'cli_main'
const BOT_APP = 'cli_bot1'
const CHAT = 'oc_chat1'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

async function link(userId: string, notify = false): Promise<FakeUser> {
  const fu = t.feishu.user()
  await t.db.insert(feishuIdentities).values({
    userId,
    unionId: fu.unionId,
    openId: fu.openId,
    name: fu.name,
    accessToken: seal('tok'),
    notify,
  })
  return fu
}

async function setupFeishuWorld() {
  const admin = await t.seed.user({ role: 'sysadmin', name: '管理员' })
  const wang = await t.seed.user({ name: '王磊' })
  const li = await t.seed.user({ name: '李建国' })
  const { machine } = await t.seed.machine(wang.id)
  const bot = await t.seed.bot({ ownerId: wang.id, machineId: machine.id, name: 'codex' })
  const group = await t.seed.group({ createdBy: wang.id, memberIds: [li.id], botIds: [bot.id] })
  const adminHttp = client(t, await t.seed.cookie(admin.id))
  const wangHttp = client(t, await t.seed.cookie(wang.id))
  const liHttp = client(t, await t.seed.cookie(li.id))
  t.feishu.chats.set(MAIN, [{ chatId: CHAT, name: '研发群', avatar: null }])
  t.feishu.chats.set(BOT_APP, [{ chatId: CHAT, name: '研发群', avatar: null }])
  expect((await adminHttp.put('/api/admin/feishu', { appId: MAIN, appSecret: 's' })).status).toBe(200)
  expect((await wangHttp.put(`/api/bots/${bot.id}/feishu`, { appId: BOT_APP, appSecret: 's' })).status).toBe(
    200,
  )
  await t.db.insert(systemParams).values({ key: 'publicUrl', value: 'https://gg.example.com' })
  forgetSysParams(t.db)
  const wangFs = await link(wang.id, true)
  const liFs = await link(li.id, true)
  t.feishu.members.set(CHAT, [wangFs.unionId, liFs.unionId])
  expect((await wangHttp.put(`/api/groups/${group.id}/feishu`, { chatId: CHAT })).status).toBe(200)
  return { wang, li, bot, group, wangHttp, liHttp, wangFs, liFs }
}

async function say(appId: string, o: Parameters<typeof t.feishu.message>[1]) {
  const sent = t.feishu.message(appId, o)
  await sent.done
  await feishuIdle(t.ctx)
  return sent.messageId
}

let seqN = 0
const sendWeb = async (c: ReturnType<typeof client>, groupId: string, body: string, extra = {}) => {
  const res = await c.post<MessageDto>(`/api/groups/${groupId}/messages`, {
    body,
    clientId: `sync-msg-${String(++seqN).padStart(4, '0')}`,
    ...extra,
  })
  expect(res.status).toBe(200)
  return res.body
}

const badgeOf = async (c: ReturnType<typeof client>) =>
  (await c.get<NotificationUnreadDto>('/api/notifications/unread')).body.n

const groupOf = async (c: ReturnType<typeof client>, id: string) =>
  (await c.get<GroupDto>(`/api/groups/${id}`)).body

describe('飞书与共工双向回复视为已查看', () => {
  it('replying in Feishu main chat (plain or @bot) settles Gonggong unread, @ notifications and pushes updates', async () => {
    const { li, group, wangHttp, liHttp, liFs } = await setupFeishuWorld()
    const liEvents = events(t, li.id)

    await sendWeb(wangHttp, group.id, '@李建国 看下这个问题')
    expect(await groupOf(liHttp, group.id)).toMatchObject({ unread: 1, mentionCount: 1 })
    expect(await badgeOf(liHttp)).toBe(1)

    // Li replies in Feishu (plain message synced via MAIN app).
    await say(MAIN, { chatId: CHAT, from: liFs, text: '收到了，我看下' })
    expect(await groupOf(liHttp, group.id)).toMatchObject({ unread: 0, mentionCount: 0 })
    expect(await badgeOf(liHttp)).toBe(0)
    expect(liEvents).toContainEqual(
      expect.objectContaining({
        t: 'group.updated',
        group: expect.objectContaining({ id: group.id, unread: 0 }),
      }),
    )
    expect(liEvents).toContainEqual(expect.objectContaining({ t: 'notification.resolved', unread: 0 }))

    // Another @ in main timeline, then Li replies by @-ing the bot in Feishu (via BOT_APP).
    await sendWeb(wangHttp, group.id, '@李建国 再跑一次')
    expect(await badgeOf(liHttp)).toBe(1)
    await say(BOT_APP, {
      chatId: CHAT,
      from: liFs,
      text: '@_user_1 帮我跑一下',
      mentions: [{ key: '@_user_1', name: 'codex', openId: 'ou_bot' }],
    })
    expect(await groupOf(liHttp, group.id)).toMatchObject({ unread: 0, mentionCount: 0 })
    expect(await badgeOf(liHttp)).toBe(0)
  })

  it('replying inside a Feishu topic settles the thread unread, @ mentions, and root mention', async () => {
    const { li, group, wangHttp, liHttp, liFs } = await setupFeishuWorld()
    const root = await sendWeb(wangHttp, group.id, '@李建国 来这个话题讨论')
    await feishuIdle(t.ctx)
    const rootLink = t.feishu.sent.find((m) => m.msgType === 'text')!
    await sendWeb(wangHttp, group.id, '@李建国 补充一下背景', { threadRootId: root.id })
    expect(await badgeOf(liHttp)).toBe(2)

    await say(MAIN, {
      chatId: CHAT,
      from: liFs,
      text: '我在话题里回复了',
      parentId: rootLink.messageId,
      rootId: rootLink.messageId,
      threadId: 'omt_reply',
    })

    expect(await badgeOf(liHttp)).toBe(0)
    const state = (await liHttp.get<{ state: ThreadStateDto }>(`/api/messages/${root.id}/thread`)).body.state
    expect(state).toMatchObject({ unread: 0, mentioned: false })
    const unreadNotes = await t.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, li.id)))
    expect(unreadNotes.every((n) => n.readAt !== null)).toBe(true)
  })

  it('replying in Feishu P2P bot DM settles unread messages in that DM', async () => {
    const { wang, bot, wangHttp, wangFs } = await setupFeishuWorld()
    const p2pChat = 'oc_p2p_wang'
    await say(BOT_APP, { chatId: p2pChat, chatType: 'p2p', from: wangFs, text: '你好' })
    const dms = (await wangHttp.get<GroupDto[]>('/api/groups')).body.filter((g) => g.kind === 'dm')
    expect(dms).toHaveLength(1)
    const dm = dms[0]!

    // Bot replies in the DM -> Wang has 1 unread in Gonggong.
    await t.db.insert(messages).values({
      groupId: dm.id,
      kind: 'bot',
      authorBotId: bot.id,
      body: '我在',
      meta: {},
    })
    expect(await groupOf(wangHttp, dm.id)).toMatchObject({ unread: 1 })

    // Wang sends another message in Feishu P2P -> DM unread settles to 0.
    await say(BOT_APP, { chatId: p2pChat, chatType: 'p2p', from: wangFs, text: '收到' })
    expect(await groupOf(wangHttp, dm.id)).toMatchObject({ unread: 0 })
    const [member] = await t.db
      .select()
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, dm.id), eq(groupMembers.userId, wang.id)))
    expect(member?.lastReadSeq).toBeGreaterThan(0)
  })

  it('replying in Gonggong settles unread and updates the Feishu DM notification card to read', async () => {
    const { group, wangHttp, liHttp } = await setupFeishuWorld()
    await sendWeb(wangHttp, group.id, '@李建国 请处理')
    await vi.waitFor(() =>
      expect(t.feishu.sent.some((m) => m.receiveIdType === 'open_id' && m.msgType === 'interactive')).toBe(
        true,
      ),
    )
    expect(await badgeOf(liHttp)).toBe(1)

    await sendWeb(liHttp, group.id, '已在共工处理')
    expect(await groupOf(liHttp, group.id)).toMatchObject({ unread: 0, mentionCount: 0 })
    expect(await badgeOf(liHttp)).toBe(0)
    await vi.waitFor(() => expect(t.feishu.cardUpdates.length).toBeGreaterThanOrEqual(1))
    const update = t.feishu.cardUpdates.at(-1)!
    expect(JSON.stringify(update.card)).toContain('已查看')
  })
})

describe('历史未读自动过期与新成员入群游标', () => {
  it('expires unread messages, @ mentions, notifications, and threads past unreadExpireDays (default 7)', async () => {
    const wang = await t.seed.user({ name: '王磊' })
    const li = await t.seed.user({ name: '李建国' })
    const asWang = client(t, await t.seed.cookie(wang.id))
    const asLi = client(t, await t.seed.cookie(li.id))
    const g = await t.seed.group({ createdBy: wang.id, memberIds: [li.id] })
    const dm = await t.seed.group({ createdBy: wang.id, memberIds: [li.id], kind: 'dm' })

    const oldAt = new Date(Date.now() - 8 * DAY_MS)
    const midAt = new Date(Date.now() - 4 * DAY_MS)
    const newAt = new Date(Date.now() - 1 * DAY_MS)

    // 1. Ancient message + @ in group (8 days old) + ancient DM (8 days old) + ancient thread reply (8 days old)
    const oldMsg = await sendWeb(asWang, g.id, '@李建国 8天前')
    const oldDm = await sendWeb(asWang, dm.id, '8天前私聊')
    const root = await sendWeb(asWang, g.id, '老话题')
    const oldReply = await sendWeb(asWang, g.id, '@李建国 话题8天前', { threadRootId: root.id })

    // 2. 4-day-old message + @ (within 7d default, outside 3d setting)
    const midMsg = await sendWeb(asWang, g.id, '@李建国 4天前')

    // 3. 1-day-old message + @
    const freshMsg = await sendWeb(asWang, g.id, '@李建国 1天前')

    await t.db.update(messages).set({ createdAt: oldAt }).where(eq(messages.id, oldMsg.id))
    await t.db.update(messages).set({ createdAt: oldAt }).where(eq(messages.id, oldDm.id))
    await t.db.update(messages).set({ createdAt: oldAt }).where(eq(messages.id, oldReply.id))
    await t.db.update(messages).set({ createdAt: midAt }).where(eq(messages.id, midMsg.id))
    await t.db.update(messages).set({ createdAt: newAt }).where(eq(messages.id, freshMsg.id))

    const allNotes = await t.db.select().from(notifications).where(eq(notifications.userId, li.id))
    for (const n of allNotes) {
      const msgId = String((n.payload as Record<string, unknown>).messageId ?? '')
      const at = msgId === oldMsg.id || msgId === oldReply.id ? oldAt : msgId === midMsg.id ? midAt : newAt
      await t.db.update(notifications).set({ createdAt: at }).where(eq(notifications.id, n.id))
    }

    // Default 7 days: 8-day-old items expired; 4-day & 1-day items active.
    expect(await groupOf(asLi, g.id)).toMatchObject({ unread: 3, mentionCount: 2 }) // root + midMsg + freshMsg unread; midMsg + freshMsg mentions
    expect(await groupOf(asLi, dm.id)).toMatchObject({ unread: 0 })
    expect(await badgeOf(asLi)).toBe(2)
    expect((await asLi.get<TeamDto[]>('/api/teams')).body[0]?.unread).toBe(2)
    expect((await asLi.get<ThreadUnreadDto>('/api/threads/unread')).body.unread).toBe(0)
    expect((await asLi.get<ThreadInboxDto>('/api/threads?unread=true')).body.threads).toHaveLength(0)

    const listedNotes = (await asLi.get<NotificationDto[]>('/api/notifications')).body
    expect(listedNotes.filter((n) => n.readAt === null)).toHaveLength(2)

    // Lowering to 3 days expires the 4-day-old item too.
    await asLi.patch('/api/me', { notifyPrefs: { unreadExpireDays: 3 } })
    expect(await groupOf(asLi, g.id)).toMatchObject({ unread: 2, mentionCount: 1 })
    expect(await badgeOf(asLi)).toBe(1)

    // Setting 0 disables expiry so all 8-day-old items return.
    await asLi.patch('/api/me', { notifyPrefs: { unreadExpireDays: 0 } })
    expect(await groupOf(asLi, g.id)).toMatchObject({ unread: 4, mentionCount: 3 })
    expect(await groupOf(asLi, dm.id)).toMatchObject({ unread: 1 })
    expect(await badgeOf(asLi)).toBe(4)
    expect((await asLi.get<ThreadUnreadDto>('/api/threads/unread')).body.unread).toBe(1)
  })

  it('starts newly added or joined members at the group’s current seq so old history is not unread', async () => {
    const wang = await t.seed.user({ name: '王磊' })
    const li = await t.seed.user({ name: '李建国' })
    const zhao = await t.seed.user({ name: '赵敏' })
    const asWang = client(t, await t.seed.cookie(wang.id))
    const asLi = client(t, await t.seed.cookie(li.id))
    const asZhao = client(t, await t.seed.cookie(zhao.id))

    const g = await t.seed.group({ createdBy: wang.id, visibility: 'public' })
    await sendWeb(asWang, g.id, '历史消息 1')
    await sendWeb(asWang, g.id, '历史消息 2')

    await asWang.post(`/api/groups/${g.id}/members`, { userIds: [li.id] })
    await asZhao.post(`/api/groups/${g.id}/join`)

    expect((await groupOf(asLi, g.id)).unread).toBe(0)
    expect((await groupOf(asZhao, g.id)).unread).toBe(0)
  })

  it('read-all endpoints also clear unread followed threads in the current team', async () => {
    const wang = await t.seed.user({ name: '王磊' })
    const li = await t.seed.user({ name: '李建国' })
    const asWang = client(t, await t.seed.cookie(wang.id))
    const asLi = client(t, await t.seed.cookie(li.id))
    const g = await t.seed.group({ createdBy: wang.id, memberIds: [li.id] })

    const r1 = await sendWeb(asWang, g.id, '话题1')
    const r2 = await sendWeb(asWang, g.id, '话题2')
    await sendWeb(asWang, g.id, '@李建国 回复1', { threadRootId: r1.id })
    await sendWeb(asWang, g.id, '回复2', { threadRootId: r2.id })
    await t.db
      .insert(threadFollows)
      .values({ rootMessageId: r2.id, userId: li.id, groupId: g.id, following: true, lastReadSeq: 0 })
      .onConflictDoNothing()

    expect((await asLi.get<ThreadUnreadDto>('/api/threads/unread')).body.unread).toBe(2)
    await asLi.post('/api/notifications/read-all')
    expect((await asLi.get<ThreadUnreadDto>('/api/threads/unread')).body.unread).toBe(0)
    expect(await badgeOf(asLi)).toBe(0)

    await sendWeb(asWang, g.id, '新回复2', { threadRootId: r2.id })
    expect((await asLi.get<ThreadUnreadDto>('/api/threads/unread')).body.unread).toBe(1)
    await asLi.post('/api/groups/read-all', {})
    expect((await asLi.get<ThreadUnreadDto>('/api/threads/unread')).body.unread).toBe(0)
  })
})
