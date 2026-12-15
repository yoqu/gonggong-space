import type { GroupFeishuView, MessageDto, NotificationDto } from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  feishuIdentities,
  feishuMessageLinks,
  groupMembers,
  messages,
  runs,
  systemParams,
} from '../src/db/schema.js'
import { seal } from '../src/lib/seal.js'
import { forgetSysParams } from '../src/modules/admin/params.js'
import { feishuIdle } from '../src/modules/feishu/mirror.js'
import { createTestApp, type TestApp } from './support/app.js'
import type { FakeUser } from './support/feishu.js'
import { client } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const MAIN = 'cli_main'
const BOT_APP = 'cli_bot1'
const CHAT = 'oc_chat1'

async function link(userId: string): Promise<FakeUser> {
  const fu = t.feishu.user()
  await t.db.insert(feishuIdentities).values({
    userId,
    unionId: fu.unionId,
    openId: fu.openId,
    name: fu.name,
    accessToken: seal('tok'),
  })
  return fu
}

/** A group with a bot bound to CHAT; the main app is in the chat and gets all of its user messages. */
async function setup() {
  const admin = await t.seed.user({ role: 'sysadmin' })
  const owner = await t.seed.user({ name: '王磊' })
  const { machine } = await t.seed.machine(owner.id)
  const bot = await t.seed.bot({ ownerId: owner.id, machineId: machine.id, name: 'codex' })
  const group = await t.seed.group({ createdBy: owner.id, botIds: [bot.id] })
  const adminHttp = client(t, await t.seed.cookie(admin.id))
  const ownerHttp = client(t, await t.seed.cookie(owner.id))
  t.feishu.chats.set(MAIN, [{ chatId: CHAT, name: '研发群', avatar: null }])
  t.feishu.chats.set(BOT_APP, [{ chatId: CHAT, name: '研发群', avatar: null }])
  expect((await adminHttp.put('/api/admin/feishu', { appId: MAIN, appSecret: 's' })).status).toBe(200)
  expect((await ownerHttp.put(`/api/bots/${bot.id}/feishu`, { appId: BOT_APP, appSecret: 's' })).status).toBe(
    200,
  )
  await t.db.insert(systemParams).values({ key: 'publicUrl', value: 'https://gg.example.com' })
  forgetSysParams(t.db)
  const ownerFs = await link(owner.id)
  const guest = t.feishu.user({ name: '外部同事' })
  t.feishu.members.set(CHAT, [ownerFs.unionId, guest.unionId])
  expect((await ownerHttp.put(`/api/groups/${group.id}/feishu`, { chatId: CHAT })).status).toBe(200)
  return { owner, bot, group, ownerHttp, ownerFs, guest }
}

const stored = (groupId: string) =>
  t.db.select().from(messages).where(eq(messages.groupId, groupId)).orderBy(messages.seq)

async function say(appId: string, o: Parameters<typeof t.feishu.message>[1]) {
  const sent = t.feishu.message(appId, o)
  await sent.done
  await feishuIdle(t.ctx)
  return sent.messageId
}

describe('同步全部飞书消息', () => {
  it('is on for a newly bound chat and turned off by a group admin', async () => {
    const { group, ownerHttp } = await setup()
    const view = (await ownerHttp.get<GroupFeishuView>(`/api/groups/${group.id}/feishu`)).body
    expect(view.chat).toMatchObject({ syncAll: true, syncOutbound: true })
    const off = await ownerHttp.patch<GroupFeishuView>(`/api/groups/${group.id}/feishu`, { syncAll: false })
    expect(off.body.chat).toMatchObject({ syncAll: false, syncOutbound: true })
  })

  it('stores a plain message from a member as theirs, marked from Feishu, without running any bot', async () => {
    const { owner, group, ownerFs, ownerHttp } = await setup()
    await say(MAIN, { chatId: CHAT, from: ownerFs, text: '今天先看登录页' })
    const m = (await stored(group.id)).at(-1)
    expect(m).toMatchObject({ kind: 'user', authorUserId: owner.id, body: '今天先看登录页' })
    expect(await t.db.select().from(runs)).toEqual([])
    const list = (await ownerHttp.get<{ messages: MessageDto[] }>(`/api/groups/${group.id}/timeline`)).body
      .messages
    expect(list.at(-1)).toMatchObject({
      authorId: owner.id,
      authorName: '王磊',
      fromFeishu: true,
      mentions: [],
    })
  })

  it('@s a linked 共工 member like a message sent here: notified, and following the thread it is in', async () => {
    const { group, ownerFs, guest } = await setup()
    const li = await t.seed.user({ name: '李建国' })
    await t.db.insert(groupMembers).values({ groupId: group.id, userId: li.id })
    const liFs = await link(li.id)
    const root = await say(MAIN, { chatId: CHAT, from: ownerFs, text: '登录页改版' })
    await say(MAIN, {
      chatId: CHAT,
      from: guest,
      text: '@_user_1 帮忙看下',
      rootId: root,
      threadId: 'omt_1',
      mentions: [{ key: '@_user_1', name: '小李', openId: liFs.openId, unionId: liFs.unionId }],
    })
    const reply = (await stored(group.id)).at(-1)!
    expect(reply.meta).toMatchObject({ userMentions: [li.id] })
    const liHttp = client(t, await t.seed.cookie(li.id))
    const [n] = (await liHttp.get<NotificationDto[]>('/api/notifications')).body
    expect(n).toMatchObject({
      type: 'mention',
      payload: { messageId: reply.id, threadRootId: reply.threadRootId },
    })
    const state = (
      await liHttp.get<{ state: { following: boolean } }>(`/api/messages/${reply.threadRootId}/thread`)
    ).body.state
    expect(state.following).toBe(true)
  })

  it('tells the group once, before the first synced message, that Feishu messages now come in', async () => {
    const { group, ownerFs } = await setup()
    await say(MAIN, { chatId: CHAT, from: ownerFs, text: '一' })
    await say(MAIN, { chatId: CHAT, from: ownerFs, text: '二' })
    const all = await stored(group.id)
    expect(all.map((m) => [m.kind, m.kind === 'event' ? 'notice' : m.body])).toEqual([
      ['event', 'notice'],
      ['user', '一'],
      ['user', '二'],
    ])
    expect(all[0]!.body).toContain('飞书群里的消息现在会全部同步到本群')
  })

  it('stores a sender without a 共工 account under their Feishu name', async () => {
    const { group, guest, ownerHttp } = await setup()
    await say(MAIN, { chatId: CHAT, from: guest, text: '我这边接口好了' })
    const m = (await stored(group.id)).at(-1)
    expect(m).toMatchObject({ kind: 'user', authorUserId: null, body: '我这边接口好了' })
    const list = (await ownerHttp.get<{ messages: MessageDto[] }>(`/api/groups/${group.id}/timeline`)).body
      .messages
    expect(list.at(-1)).toMatchObject({ authorId: null, authorName: '外部同事', fromFeishu: true })
  })

  it('keeps a Feishu topic reply under its mirrored root, including a web message mirrored to Feishu', async () => {
    const { group, ownerFs, ownerHttp } = await setup()
    const rootFeishuId = await say(MAIN, { chatId: CHAT, from: ownerFs, text: '话题根' })
    const replyFeishuId = await say(MAIN, {
      chatId: CHAT,
      from: ownerFs,
      text: '第一条回复',
      parentId: rootFeishuId,
      rootId: rootFeishuId,
      threadId: 'omt_topic',
    })
    await say(MAIN, {
      chatId: CHAT,
      from: ownerFs,
      text: '第二条回复',
      parentId: replyFeishuId,
      rootId: rootFeishuId,
      threadId: 'omt_topic',
    })

    const storedFromFeishu = (await stored(group.id)).filter((m) => m.kind === 'user')
    const [root, first] = storedFromFeishu
    expect(storedFromFeishu.at(-1)).toMatchObject({
      body: '第二条回复',
      threadRootId: root!.id,
      meta: { quote: { kind: 'message', id: first!.id } },
    })

    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 从共工发起',
      clientId: 'topic-out-root',
    })
    await feishuIdle(t.ctx)
    const mirrored = t.feishu.sent.find((m) => m.msgType === 'text')
    await say(MAIN, {
      chatId: CHAT,
      from: ownerFs,
      text: '回复共工发起的话题',
      parentId: mirrored!.messageId,
      rootId: mirrored!.messageId,
      threadId: 'omt_topic_out',
    })
    expect((await stored(group.id)).at(-1)).toMatchObject({
      body: '回复共工发起的话题',
      threadRootId: sent.body.id,
    })
  })

  it('maps a Feishu topic rooted on a mirrored thread reply or run card back to the true Gonggong root', async () => {
    const { group, owner, ownerFs, bot } = await setup()
    const [root] = await t.db
      .insert(messages)
      .values({ groupId: group.id, kind: 'bot', authorBotId: bot.id, body: '旧话题根', meta: {} })
      .returning()
    const [reply] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'user',
        authorUserId: owner.id,
        body: '历史孤立回复',
        meta: {},
        threadRootId: root!.id,
      })
      .returning()
    await t.db.insert(feishuMessageLinks).values({
      feishuMessageId: 'om_orphan_reply',
      chatId: CHAT,
      appId: MAIN,
      direction: 'out',
      kind: 'message',
      messageId: reply!.id,
    })

    await say(MAIN, {
      chatId: CHAT,
      from: ownerFs,
      text: '在旧飞书话题里继续回复',
      rootId: 'om_orphan_reply',
      parentId: 'om_orphan_reply',
      threadId: 'omt_orphan',
    })
    expect((await stored(group.id)).at(-1)).toMatchObject({
      body: '在旧飞书话题里继续回复',
      threadRootId: root!.id,
    })

    const [run] = await t.db
      .insert(runs)
      .values({
        groupId: group.id,
        botId: bot.id,
        triggerMessageId: reply!.id,
        originUserId: owner.id,
        status: 'completed',
      })
      .returning()
    const [botReply] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'bot',
        authorBotId: bot.id,
        runId: run!.id,
        body: 'Bot 结论',
        meta: {},
      })
      .returning()
    await t.db.insert(feishuMessageLinks).values({
      feishuMessageId: 'om_bot_card_root',
      chatId: CHAT,
      appId: BOT_APP,
      direction: 'out',
      kind: 'run_card',
      runId: run!.id,
    })
    await say(MAIN, {
      chatId: CHAT,
      from: ownerFs,
      text: '在卡片话题里回复',
      rootId: 'om_bot_card_root',
      parentId: 'om_bot_card_root',
      threadId: 'omt_card_root',
    })
    expect((await stored(group.id)).at(-1)).toMatchObject({
      body: '在卡片话题里回复',
      threadRootId: botReply!.id,
    })
  })

  it('keeps a plain Feishu quote reply in the main timeline, quoting its parent', async () => {
    const { group, ownerFs, ownerHttp } = await setup()
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 不要活动时间',
      clientId: 'quote-out',
    })
    await feishuIdle(t.ctx)
    const mirrored = t.feishu.sent.find((m) => m.msgType === 'text')
    await say(MAIN, { chatId: CHAT, from: ownerFs, text: '嗯好', parentId: mirrored!.messageId })
    expect((await stored(group.id)).at(-1)).toMatchObject({
      body: '嗯好',
      threadRootId: null,
      meta: { quote: { kind: 'message', id: sent.body.id } },
    })
    expect(mirrored?.replyInThread).toBeUndefined()
  })

  it('stores nothing when turned off', async () => {
    const { group, ownerFs, ownerHttp } = await setup()
    await ownerHttp.patch(`/api/groups/${group.id}/feishu`, { syncAll: false })
    await say(MAIN, { chatId: CHAT, from: ownerFs, text: '闲聊' })
    expect(await stored(group.id)).toEqual([])
  })

  it('skips what 共工 itself sent to the chat', async () => {
    const { group, ownerFs } = await setup()
    await t.db
      .insert(feishuMessageLinks)
      .values({ feishuMessageId: 'om_out', chatId: CHAT, appId: MAIN, direction: 'out', kind: 'message' })
    await say(MAIN, { chatId: CHAT, from: ownerFs, text: 'echo', messageId: 'om_out' })
    expect(await stored(group.id)).toEqual([])
  })

  it('an @ delivered by the main app first is stored once and still runs the bot', async () => {
    const { group, ownerFs, bot } = await setup()
    const at = [{ key: '@_user_1', name: 'codex', openId: 'ou_bot' }]
    const o = { chatId: CHAT, from: ownerFs, text: '@_user_1 修一下', mentions: at, messageId: 'om_at' }
    await say(MAIN, o)
    await say(BOT_APP, o)
    await say(MAIN, o)
    const all = (await stored(group.id)).filter((m) => m.kind === 'user')
    expect(all).toHaveLength(1)
    expect(all[0]!.meta).toMatchObject({ mentions: [bot.id] })
    const started = await t.db.select().from(runs).where(eq(runs.triggerMessageId, all[0]!.id))
    expect(started.map((r) => r.botId)).toEqual([bot.id])
  })

  it('a Feishu recall recalls a synced message, also one without a 共工 author', async () => {
    const { group, guest } = await setup()
    const messageId = await say(MAIN, { chatId: CHAT, from: guest, text: '发错了' })
    await t.feishu.recalled(MAIN, { messageId, chatId: CHAT })
    const m = (await stored(group.id)).at(-1)
    expect(m?.recalledAt).not.toBeNull()
    expect(m?.body).toBe('')
  })
})
