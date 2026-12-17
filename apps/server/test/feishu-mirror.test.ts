import type { GroupFeishuView, MessageDto } from '@gonggong/protocol'
import { and, eq, isNull } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  approvals,
  auditLogs,
  bots,
  feishuChats,
  feishuIdentities,
  feishuMessageLinks,
  groupMembers,
  groups,
  messages,
  questionSets,
  runs,
  systemParams,
  teamSections,
  teams,
} from '../src/db/schema.js'
import { seal } from '../src/lib/seal.js'
import { forgetSysParams, saveSysParams } from '../src/modules/admin/params.js'
import { onApprovalRequest } from '../src/modules/approvals/service.js'
import { feishuIdle, mirrorDelta } from '../src/modules/feishu/mirror.js'
import { onQuestionAsk } from '../src/modules/questions/service.js'
import { publishRun } from '../src/modules/runs/dto.js'
import { archiveTeam } from '../src/modules/teams/members.js'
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
const BASE = 'https://gg.example.com'

/** Main app, a bound bot with its own app in a group bound to CHAT, and the owner linked to Feishu. */
async function setup(o: { bind?: boolean } = {}) {
  const admin = await t.seed.user({ role: 'sysadmin' })
  const owner = await t.seed.user({ name: '王磊' })
  const member = await t.seed.user({ name: '李娜' })
  const { machine } = await t.seed.machine(owner.id)
  const bot = await t.seed.bot({ ownerId: owner.id, machineId: machine.id, name: 'codex' })
  const group = await t.seed.group({ createdBy: owner.id, memberIds: [member.id], botIds: [bot.id] })
  const adminHttp = client(t, await t.seed.cookie(admin.id))
  const ownerHttp = client(t, await t.seed.cookie(owner.id))
  t.feishu.chats.set(MAIN, [{ chatId: CHAT, name: '研发群', avatar: null }])
  t.feishu.chats.set(BOT_APP, [{ chatId: CHAT, name: '研发群', avatar: null }])
  expect((await adminHttp.put('/api/admin/feishu', { appId: MAIN, appSecret: 's' })).status).toBe(200)
  expect((await ownerHttp.put(`/api/bots/${bot.id}/feishu`, { appId: BOT_APP, appSecret: 's' })).status).toBe(
    200,
  )
  await t.db.insert(systemParams).values({ key: 'publicUrl', value: BASE })
  forgetSysParams(t.db)
  const ownerFs = await link(owner.id)
  t.feishu.members.set(CHAT, [ownerFs.unionId])
  if (o.bind !== false)
    expect((await ownerHttp.put(`/api/groups/${group.id}/feishu`, { chatId: CHAT })).status).toBe(200)
  return { owner, member, bot, group, machine, ownerHttp, ownerFs }
}

/** Links a 共工 user to a fresh Feishu user with a valid main-app token. */
async function link(userId: string): Promise<FakeUser> {
  const fu = t.feishu.user()
  const tokens = await t.feishu.api.exchangeCode({ appId: MAIN, appSecret: 's' }, t.feishu.authorize(fu), '')
  await t.db.insert(feishuIdentities).values({
    userId,
    unionId: fu.unionId,
    openId: fu.openId,
    name: fu.name,
    accessToken: seal(tokens.accessToken),
    refreshToken: tokens.refreshToken && seal(tokens.refreshToken),
    expiresAt: tokens.expiresAt,
    refreshExpiresAt: tokens.refreshExpiresAt,
  })
  return fu
}

const lastSent = () => t.feishu.sent.at(-1)

async function setRun(runId: string, values: Partial<typeof runs.$inferInsert>) {
  const [run] = await t.db.update(runs).set(values).where(eq(runs.id, runId)).returning()
  await publishRun(t.ctx, run!)
  await feishuIdle(t.ctx)
}

describe('群设置 · 飞书 binding', () => {
  it('a group admin picks one of the main app chats; bots show whether their app is in it', async () => {
    const { ownerHttp, group, bot } = await setup({ bind: false })
    // A chat the admin is not in stays hidden (another team's chat names must not leak).
    t.feishu.chats.set(MAIN, [
      ...(t.feishu.chats.get(MAIN) ?? []),
      { chatId: 'oc_x', name: '别的群', avatar: null },
    ])
    const before = await ownerHttp.get<GroupFeishuView>(`/api/groups/${group.id}/feishu`)
    expect(before.body).toMatchObject({
      available: true,
      chat: null,
      chats: [{ chatId: CHAT, name: '研发群' }],
    })

    const bound = await ownerHttp.put<GroupFeishuView>(`/api/groups/${group.id}/feishu`, { chatId: CHAT })
    expect(bound.body.chat).toMatchObject({ chatId: CHAT, name: '研发群' })
    expect(bound.body.bots).toEqual([
      { botId: bot.id, name: 'codex', appId: BOT_APP, inChat: true, issue: null },
    ])

    expect((await ownerHttp.put(`/api/groups/${group.id}/feishu`, { chatId: CHAT })).status).toBe(409)
    expect((await ownerHttp.del(`/api/groups/${group.id}/feishu`)).status).toBe(204)
    expect((await ownerHttp.get<GroupFeishuView>(`/api/groups/${group.id}/feishu`)).body.chat).toBeNull()
  })

  it('refuses non-admins, chats the main app is not in, and a chat bound to another group', async () => {
    const { ownerHttp, member, owner, group } = await setup({ bind: false })
    const memberHttp = client(t, await t.seed.cookie(member.id))
    expect((await memberHttp.put(`/api/groups/${group.id}/feishu`, { chatId: CHAT })).status).toBe(403)
    expect((await ownerHttp.put(`/api/groups/${group.id}/feishu`, { chatId: 'oc_other' })).status).toBe(400)

    const other = await t.seed.group({ createdBy: owner.id })
    await ownerHttp.put(`/api/groups/${other.id}/feishu`, { chatId: CHAT })
    const view = await ownerHttp.get<GroupFeishuView>(`/api/groups/${group.id}/feishu`)
    expect(view.body.chats).toEqual([])
    expect((await ownerHttp.put(`/api/groups/${group.id}/feishu`, { chatId: CHAT })).status).toBe(409)
  })

  it('refuses a binder without Feishu or outside the chat', async () => {
    const { group, member } = await setup({ bind: false })
    await t.db.update(groupMembers).set({ isAdmin: true }).where(eq(groupMembers.userId, member.id))
    const memberHttp = client(t, await t.seed.cookie(member.id))
    const unlinked = await memberHttp.put<{ message: string }>(`/api/groups/${group.id}/feishu`, {
      chatId: CHAT,
    })
    expect(unlinked.status).toBe(400)
    expect(unlinked.body.message).toContain('请先在个人设置中绑定飞书账号')
    await link(member.id)
    const outside = await memberHttp.put<{ message: string }>(`/api/groups/${group.id}/feishu`, {
      chatId: CHAT,
    })
    expect(outside.status).toBe(400)
    expect(outside.body.message).toContain('你不在该飞书群中')
  })

  it('dissolving the group frees the chat; a Feishu @ no longer runs anything', async () => {
    const { ownerHttp, group, ownerFs, owner } = await setup()
    expect((await ownerHttp.post(`/api/groups/${group.id}/dissolve`)).status).toBe(200)
    await t.feishu.message(BOT_APP, { chatId: CHAT, from: ownerFs, text: 'hi' }).done
    expect(await t.db.select().from(messages).where(eq(messages.groupId, group.id))).toEqual([])
    expect(JSON.stringify(lastSent()?.content)).toContain('还没有关联共工群')
    const other = await t.seed.group({ createdBy: owner.id })
    expect((await ownerHttp.put(`/api/groups/${other.id}/feishu`, { chatId: CHAT })).status).toBe(200)
  })

  it('archiving the team unbinds its groups', async () => {
    const { group, owner } = await setup()
    const [team] = await t.db.select().from(teams).where(eq(teams.id, group.teamId))
    await saveSysParams(t.ctx, { singleTeamMode: false }, owner.id)
    await archiveTeam(t.ctx, team!, owner)
    expect(await t.db.select().from(feishuChats).where(isNull(feishuChats.unboundAt))).toEqual([])
  })

  it('adds a bot app missing from the chat through the main app', async () => {
    const { ownerHttp, group, bot } = await setup()
    t.feishu.chats.set(BOT_APP, [])
    const view = await ownerHttp.get<GroupFeishuView>(`/api/groups/${group.id}/feishu`)
    expect(view.body.bots[0]?.inChat).toBe(false)
    // Feishu's chat list lags behind the add: the response must not wait for it.
    const added = await ownerHttp.post<GroupFeishuView>(`/api/groups/${group.id}/feishu/bots/${bot.id}`)
    expect(added.status).toBe(200)
    expect(added.body.bots[0]?.inChat).toBe(true)
    expect(t.feishu.botsAdded).toEqual([{ appId: MAIN, chatId: CHAT, botAppId: BOT_APP }])
  })

  it('a bound group stays editable when the main app cannot reach Feishu, saying why', async () => {
    const { ownerHttp, group, bot } = await setup()
    t.feishu.invalid.add(MAIN)
    const view = await ownerHttp.get<GroupFeishuView>(`/api/groups/${group.id}/feishu`)
    expect(view.status).toBe(200)
    expect(view.body).toMatchObject({
      chat: { chatId: CHAT, name: '研发群' },
      feishuError: { code: 10014, message: 'app secret invalid' },
      bots: [{ botId: bot.id, inChat: true }],
    })
    const patched = await ownerHttp.patch<GroupFeishuView>(`/api/groups/${group.id}/feishu`, {
      syncAll: true,
    })
    expect(patched.status).toBe(200)
    expect(patched.body.chat?.syncAll).toBe(true)
    expect((await ownerHttp.del(`/api/groups/${group.id}/feishu`)).status).toBe(204)
    // Unbound, there is nothing to show without Feishu: the error stands.
    expect((await ownerHttp.get(`/api/groups/${group.id}/feishu`)).status).toBe(400)
  })

  it('binding an existing chat adds the bot apps missing from it, a refused one left to 拉入飞书群', async () => {
    const { ownerHttp, group, bot } = await setup({ bind: false })
    t.feishu.chats.set(BOT_APP, [])
    const bound = await ownerHttp.put<GroupFeishuView>(`/api/groups/${group.id}/feishu`, { chatId: CHAT })
    expect(bound.status).toBe(200)
    expect(t.feishu.botsAdded).toEqual([{ appId: MAIN, chatId: CHAT, botAppId: BOT_APP }])
    expect(bound.body.bots).toEqual([
      { botId: bot.id, name: 'codex', appId: BOT_APP, inChat: true, issue: null },
    ])

    // Already in the chat: nothing to add. Refused: the binding stands and the bot shows as outside.
    await ownerHttp.del(`/api/groups/${group.id}/feishu`)
    t.feishu.botsAdded.length = 0
    t.feishu.chats.set(BOT_APP, [{ chatId: CHAT, name: '研发群', avatar: null }])
    await ownerHttp.put(`/api/groups/${group.id}/feishu`, { chatId: CHAT })
    expect(t.feishu.botsAdded).toEqual([])
    await ownerHttp.del(`/api/groups/${group.id}/feishu`)
    t.feishu.chats.set(BOT_APP, [])
    t.feishu.addBotError = '群设置不允许添加机器人'
    const refused = await ownerHttp.put<GroupFeishuView>(`/api/groups/${group.id}/feishu`, { chatId: CHAT })
    expect(refused.status).toBe(200)
    expect(refused.body.chat).toMatchObject({ chatId: CHAT })
    expect(refused.body.bots[0]).toMatchObject({
      inChat: false,
      issue: { code: 232024, message: '群设置不允许添加机器人' },
    })
    // The reason stays on the page until a retry gets the bot in.
    const later = await ownerHttp.get<GroupFeishuView>(`/api/groups/${group.id}/feishu`)
    expect(later.body.bots[0]?.issue?.code).toBe(232024)
    const retry = await ownerHttp.post<{ message: string }>(`/api/groups/${group.id}/feishu/bots/${bot.id}`)
    expect(retry.status).toBe(400)
    expect(retry.body.message).toBe(
      '拉入飞书群失败：飞书应用还没发布，或相关成员不在它的可用范围内。请应用管理员在飞书开放平台发布应用版本，并在飞书管理后台把可用范围设为需要的成员。（飞书错误码 232024：群设置不允许添加机器人）',
    )
    t.feishu.addBotError = null
    const fixed = await ownerHttp.post<GroupFeishuView>(`/api/groups/${group.id}/feishu/bots/${bot.id}`)
    expect(fixed.body.bots[0]).toMatchObject({ inChat: true, issue: null })
  })

  it('lists chats where the main app is, naming it so a missing chat can be fixed', async () => {
    const { ownerHttp, group } = await setup({ bind: false })
    t.feishu.appNames.set(MAIN, '共工助手')
    const view = await ownerHttp.get<GroupFeishuView>(`/api/groups/${group.id}/feishu`)
    expect(view.body.mainAppName).toBe('共工助手')
    expect((await ownerHttp.get<{ mainAppName: string }>('/api/feishu/chats')).body.mainAppName).toBe(
      '共工助手',
    )
  })

  it('pulls a bot newly added to a bound group into the Feishu chat, telling the group when it cannot', async () => {
    const { ownerHttp, group, owner, machine } = await setup()
    const addBot = async (name: string, appId: string) => {
      const bot = await t.seed.bot({ ownerId: owner.id, machineId: machine.id, name })
      expect((await ownerHttp.put(`/api/bots/${bot.id}/feishu`, { appId, appSecret: 's' })).status).toBe(200)
      expect((await ownerHttp.post(`/api/groups/${group.id}/bots`, { botId: bot.id })).status).toBe(200)
      return bot
    }
    t.feishu.botsAdded.length = 0
    await addBot('claude', 'cli_bot2')
    expect(t.feishu.botsAdded).toEqual([{ appId: MAIN, chatId: CHAT, botAppId: 'cli_bot2' }])

    // Already in the chat: left alone.
    t.feishu.chats.set('cli_bot3', [{ chatId: CHAT, name: '研发群', avatar: null }])
    await addBot('gemini', 'cli_bot3')
    expect(t.feishu.botsAdded).toHaveLength(1)

    t.feishu.addBotError = 'bot not visible'
    t.feishu.addBotErrorCode = 232025
    const kimi = await addBot('kimi', 'cli_bot4')
    const [event] = (await t.db.select().from(messages).where(eq(messages.groupId, group.id))).filter((m) =>
      m.body.startsWith('kimi 没能自动拉入飞书群'),
    )
    expect(event?.body).toBe(
      'kimi 没能自动拉入飞书群：飞书应用没有开启机器人能力。请应用管理员在飞书开放平台的「应用能力」里添加机器人，并发布新版本。',
    )
    expect(event?.meta).toMatchObject({
      feishuIssue: { botId: kimi.id, code: 232025, message: 'bot not visible' },
    })
    const view = await ownerHttp.get<GroupFeishuView>(`/api/groups/${group.id}/feishu`)
    expect(view.body.bots.find((b) => b.botId === kimi.id)?.issue?.code).toBe(232025)
  })

  it("tells the group once when a bot's replies cannot reach Feishu because its app is not in the chat", async () => {
    const { ownerHttp, group, bot } = await setup()
    t.feishu.chats.set(BOT_APP, [])
    t.feishu.strictChats = true
    const say = (clientId: string) =>
      ownerHttp.post(`/api/groups/${group.id}/messages`, { body: '@codex 你好', clientId })
    const notices = async () =>
      (await t.db.select().from(messages).where(eq(messages.groupId, group.id)))
        .filter((m) => m.kind === 'event')
        .map((m) => m.body)
        .filter((b) => b.startsWith('codex 的回复没有同步到飞书群'))
    await say('client-1')
    await feishuIdle(t.ctx)
    expect(await notices()).toEqual([
      'codex 的回复没有同步到飞书群：机器人不在飞书群里。请群管理员把它拉入飞书群，或在飞书群设置里添加该机器人。',
    ])
    const all = await t.db.select().from(messages).where(eq(messages.groupId, group.id))
    expect(all.find((m) => m.body.startsWith('codex 的回复'))?.meta).toMatchObject({
      feishuIssue: { botId: bot.id, code: 230002 },
    })
    await say('client-2')
    await feishuIdle(t.ctx)
    expect(await notices()).toHaveLength(1)
  })

  it('syncs the run card even when the trigger is still being sent to Feishu as the run starts', async () => {
    const { ownerHttp, group } = await setup()
    t.feishu.sendDelayMs = 50
    await ownerHttp.post(`/api/groups/${group.id}/messages`, { body: '@codex 你好', clientId: 'client-1' })
    await feishuIdle(t.ctx)
    t.feishu.sendDelayMs = 0
    expect(t.feishu.sent.filter((m) => m.appId === BOT_APP && m.msgType === 'interactive')).toHaveLength(1)
  })

  it('tells the group in plain words when Feishu refuses a reply for another reason', async () => {
    const { ownerHttp, group } = await setup()
    t.feishu.sendErrors.set(BOT_APP, { code: 230035, message: 'Bot has no permission to send' })
    await ownerHttp.post(`/api/groups/${group.id}/messages`, { body: '@codex 你好', clientId: 'client-1' })
    await feishuIdle(t.ctx)
    const events = (await t.db.select().from(messages).where(eq(messages.groupId, group.id))).filter((m) =>
      m.body.startsWith('codex 的回复没有同步到飞书群'),
    )
    expect(events.map((m) => m.body)).toEqual([
      'codex 的回复没有同步到飞书群：飞书群开启了禁言或仅部分成员可发言，机器人发不了消息。请飞书群主在群设置里允许机器人发言。',
    ])
    expect(events[0]?.meta).toMatchObject({
      feishuIssue: { code: 230035, message: 'Bot has no permission to send' },
    })
  })

  it('only logs a refused reply whose cause it cannot explain (network, unknown codes)', async () => {
    const { ownerHttp, group } = await setup()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    t.feishu.sendErrors.set(BOT_APP, { code: 0, message: 'timeout of 10000ms exceeded' })
    await ownerHttp.post(`/api/groups/${group.id}/messages`, { body: '@codex 你好', clientId: 'client-1' })
    await feishuIdle(t.ctx)
    t.feishu.sendErrors.set(BOT_APP, { code: 99991400, message: 'request trigger frequency limit' })
    await ownerHttp.post(`/api/groups/${group.id}/messages`, { body: '@codex 再来', clientId: 'client-2' })
    await feishuIdle(t.ctx)
    const events = (await t.db.select().from(messages).where(eq(messages.groupId, group.id))).filter((m) =>
      m.body.startsWith('codex 的回复没有同步到飞书群'),
    )
    expect(events).toEqual([])
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })

  it('is unavailable until the main app is configured', async () => {
    const owner = await t.seed.user()
    const group = await t.seed.group({ createdBy: owner.id })
    const http = client(t, await t.seed.cookie(owner.id))
    expect((await http.get<GroupFeishuView>(`/api/groups/${group.id}/feishu`)).body).toEqual({
      available: false,
      mainAppName: null,
      chat: null,
      feishuError: null,
      chats: [],
      bots: [],
      members: [],
    })
  })
})

describe('飞书 → 共工', () => {
  it('an @ from a linked member is stored as theirs and runs the bot; the run card replies to it', async () => {
    const { owner, bot, ownerFs, group } = await setup()
    const at = [{ key: '@_user_1', name: 'codex', openId: 'ou_bot' }]
    const { messageId, done } = t.feishu.message(BOT_APP, {
      chatId: CHAT,
      from: ownerFs,
      text: '@_user_1 修一下登录',
      mentions: at,
    })
    await done
    await feishuIdle(t.ctx)

    const [m] = await t.db.select().from(messages).where(eq(messages.groupId, group.id))
    expect(m).toMatchObject({ authorUserId: owner.id, body: '@codex 修一下登录' })
    expect(m!.meta).toMatchObject({ mentions: [bot.id] })
    const [run] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, m!.id))
    expect(run?.botId).toBe(bot.id)
    expect(lastSent()).toMatchObject({
      appId: BOT_APP,
      chatId: CHAT,
      msgType: 'interactive',
      replyTo: messageId,
      replyInThread: true,
    })
  })

  it('a group bound after its runs were already pushed mirrors the next run card', async () => {
    const { ownerHttp, ownerFs, group, bot, owner } = await setup({ bind: false })
    const [m] = await t.db
      .insert(messages)
      .values({ groupId: group.id, kind: 'user', body: 'x', meta: { mentions: [] } })
      .returning()
    const [early] = await t.db
      .insert(runs)
      .values({
        groupId: group.id,
        botId: bot.id,
        triggerMessageId: m!.id,
        originUserId: owner.id,
        status: 'queued',
      })
      .returning()
    await publishRun(t.ctx, early!)
    expect((await ownerHttp.put(`/api/groups/${group.id}/feishu`, { chatId: CHAT })).status).toBe(200)
    const at = [{ key: '@_user_1', name: 'codex', openId: 'ou_bot' }]
    const { messageId, done } = t.feishu.message(BOT_APP, {
      chatId: CHAT,
      from: ownerFs,
      text: '@_user_1 hi',
      mentions: at,
    })
    await done
    await feishuIdle(t.ctx)
    expect(lastSent()).toMatchObject({
      appId: BOT_APP,
      msgType: 'interactive',
      replyTo: messageId,
      replyInThread: true,
    })
  })

  it('an @ replying to a run card or a mirrored message quotes it', async () => {
    const { ownerHttp, group, ownerFs } = await setup()
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 跑',
      clientId: 'client-1',
    })
    await feishuIdle(t.ctx)
    const [run] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, sent.body.id))
    const mirrored = t.feishu.sent.find((s) => s.msgType === 'text')!.messageId
    const card = t.feishu.sent.find((s) => s.msgType === 'interactive')!.messageId
    const at = [{ key: '@_user_1', name: 'codex', openId: 'ou_bot' }]
    const reply = (parentId: string) =>
      t.feishu.message(BOT_APP, {
        chatId: CHAT,
        from: ownerFs,
        text: '@_user_1 继续',
        mentions: at,
        parentId,
      }).done
    await reply(card)
    await reply(mirrored)
    const quotes = (await t.db.select().from(messages).where(eq(messages.groupId, group.id)))
      .filter((m) => m.id !== sent.body.id)
      .map((m) => (m.meta as { quote?: { kind: string; id: string } }).quote)
    expect(quotes).toEqual([
      expect.objectContaining({ kind: 'run', id: run!.id }),
      expect.objectContaining({ kind: 'message', id: sent.body.id }),
    ])
  })

  it('reminds an unlinked Feishu user to verify, without storing or running anything', async () => {
    const { group } = await setup()
    const stranger = t.feishu.user()
    const { messageId, done } = t.feishu.message(BOT_APP, { chatId: CHAT, from: stranger, text: 'hi' })
    await done
    expect(await t.db.select().from(messages).where(eq(messages.groupId, group.id))).toEqual([])
    expect(lastSent()).toMatchObject({ replyTo: messageId })
    expect(lastSent()?.replyInThread).toBeUndefined()
    const card = JSON.stringify(lastSent()?.content)
    expect(card).toContain('绑定飞书账号')
    expect(card).toContain(`${BASE}/api/auth/feishu/start?next=${encodeURIComponent(`/g/${group.id}`)}`)
  })

  it('tells a linked user who is not in the group that they are not a member', async () => {
    const { group } = await setup()
    const outsider = await t.seed.user()
    const fu = await link(outsider.id)
    await t.feishu.message(BOT_APP, { chatId: CHAT, from: fu, text: 'hi' }).done
    expect(await t.db.select().from(messages).where(eq(messages.groupId, group.id))).toEqual([])
    expect(JSON.stringify(lastSent()?.content)).toContain('不是对应共工群的成员')
  })

  it('offers 申请加入 to a teammate outside a group filed under a 团队分区', async () => {
    const { owner, group } = await setup()
    const [section] = await t.db
      .insert(teamSections)
      .values({ teamId: group.teamId, name: '研发', position: 0, createdBy: owner.id })
      .returning()
    await t.db.update(groups).set({ teamSectionId: section!.id }).where(eq(groups.id, group.id))
    const teammate = await t.seed.user({ teamId: group.teamId })
    await t.feishu.message(BOT_APP, { chatId: CHAT, from: await link(teammate.id), text: 'hi' }).done
    const card = JSON.stringify(lastSent()?.content)
    expect(card).toContain('申请加入')
    expect(card).toContain(`${BASE}/api/auth/feishu/start?next=${encodeURIComponent(`/g/${group.id}`)}`)

    // Someone outside the team cannot ask: the plain note stays.
    const outsider = await t.seed.user({ teamId: null })
    await t.feishu.message(BOT_APP, { chatId: CHAT, from: await link(outsider.id), text: 'hi' }).done
    const plain = JSON.stringify(lastSent()?.content)
    expect(plain).toContain('不是对应共工群的成员')
    expect(plain).not.toContain('申请加入')
  })

  it('one message @-ing two bots, delivered by both apps, is stored once and runs both', async () => {
    const { owner, bot, machine, group, ownerHttp, ownerFs } = await setup()
    const bot2 = await t.seed.bot({ ownerId: owner.id, machineId: machine.id, name: 'claude' })
    await t.db
      .insert((await import('../src/db/schema.js')).groupBots)
      .values({ groupId: group.id, botId: bot2.id })
    await ownerHttp.put(`/api/bots/${bot2.id}/feishu`, { appId: 'cli_bot2', appSecret: 's' })
    const first = t.feishu.message(BOT_APP, { chatId: CHAT, from: ownerFs, text: 'both' })
    const second = t.feishu.message('cli_bot2', {
      chatId: CHAT,
      from: ownerFs,
      text: 'both',
      messageId: first.messageId,
    })
    await Promise.all([first.done, second.done])
    await t.feishu.message('cli_bot2', {
      chatId: CHAT,
      from: ownerFs,
      text: 'both',
      messageId: first.messageId,
    }).done

    const stored = await t.db.select().from(messages).where(eq(messages.groupId, group.id))
    expect(stored).toHaveLength(1)
    expect(new Set((stored[0]!.meta as { mentions: string[] }).mentions)).toEqual(new Set([bot.id, bot2.id]))
    const started = await t.db.select().from(runs).where(eq(runs.triggerMessageId, stored[0]!.id))
    expect(started.map((r) => r.botId).sort()).toEqual([bot.id, bot2.id].sort())
  })

  it('stores images of the message as attachments', async () => {
    const { ownerFs, group } = await setup()
    t.feishu.files.set('img_1', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
    await t.feishu.emit(BOT_APP, 'im.message.receive_v1', {
      sender: { sender_id: { union_id: ownerFs.unionId, open_id: ownerFs.openId }, sender_type: 'user' },
      message: {
        message_id: 'om_post',
        create_time: '0',
        chat_id: CHAT,
        chat_type: 'group',
        message_type: 'post',
        content: JSON.stringify({
          title: '',
          content: [
            [
              { tag: 'text', text: '看图' },
              { tag: 'img', image_key: 'img_1' },
            ],
          ],
        }),
      },
    } as never)
    const [m] = await t.db.select().from(messages).where(eq(messages.groupId, group.id))
    expect(m?.body).toBe('看图')
    expect((m!.meta as { attachments: unknown[] }).attachments).toMatchObject([
      { name: 'image.png', mime: 'image/png', size: 7 },
    ])
  })

  it('deduplicates multiple images in a single inbound Feishu post message', async () => {
    const { ownerFs, group } = await setup()
    const b1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 1, 1])
    const b2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 2, 2, 2])
    const b3 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 3, 3, 3, 3])
    const b4 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 4, 4, 4])
    t.feishu.files.set('img_1', b1)
    t.feishu.files.set('img_2', b2)
    t.feishu.files.set('img_3', b3)
    t.feishu.files.set('img_4', b4)
    await t.feishu.emit(BOT_APP, 'im.message.receive_v1', {
      sender: { sender_id: { union_id: ownerFs.unionId, open_id: ownerFs.openId }, sender_type: 'user' },
      message: {
        message_id: 'om_post_multi',
        create_time: '0',
        chat_id: CHAT,
        chat_type: 'group',
        message_type: 'post',
        content: JSON.stringify({
          title: '',
          content: [
            [{ tag: 'text', text: '四张截图' }],
            [{ tag: 'img', image_key: 'img_1' }],
            [{ tag: 'img', image_key: 'img_2' }],
            [{ tag: 'img', image_key: 'img_3' }],
            [{ tag: 'img', image_key: 'img_4' }],
          ],
        }),
      },
    } as never)
    const [m] = await t.db.select().from(messages).where(eq(messages.groupId, group.id))
    const atts = (m!.meta as { attachments: { id: string; name: string; size: number }[] }).attachments
    expect(atts.map((a) => a.name)).toEqual(['image.png', 'image-2.png', 'image-3.png', 'image-4.png'])
    expect(atts.map((a) => a.size)).toEqual([b1.length, b2.length, b3.length, b4.length])
  })

  it('ignores messages from apps and messages 共工 itself sent', async () => {
    const { group, ownerFs } = await setup()
    await t.db
      .insert(feishuMessageLinks)
      .values({ feishuMessageId: 'om_out', chatId: CHAT, appId: MAIN, direction: 'out', kind: 'message' })
    await t.feishu.message(BOT_APP, { chatId: CHAT, from: ownerFs, text: 'echo', messageId: 'om_out' }).done
    await t.feishu.emit(BOT_APP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_x' }, sender_type: 'app' },
      message: {
        message_id: 'om_app',
        create_time: '0',
        chat_id: CHAT,
        chat_type: 'group',
        message_type: 'text',
        content: '{"text":"x"}',
      },
    } as never)
    expect(await t.db.select().from(messages).where(eq(messages.groupId, group.id))).toEqual([])
  })

  it('a Feishu recall recalls the 共工 copy and voids its queued run', async () => {
    const { ownerFs, group } = await setup()
    const { messageId, done } = t.feishu.message(BOT_APP, { chatId: CHAT, from: ownerFs, text: 'oops' })
    await done
    const [m] = await t.db.select().from(messages).where(eq(messages.groupId, group.id))
    await t.db.update(runs).set({ status: 'queued' }).where(eq(runs.triggerMessageId, m!.id))
    await t.feishu.recalled(BOT_APP, { messageId, chatId: CHAT })
    const [after] = await t.db.select().from(messages).where(eq(messages.id, m!.id))
    expect(after?.recalledAt).not.toBeNull()
    const [run] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, m!.id))
    expect(run?.status).toBe('expired')
  })
})

describe('共工 → 飞书', () => {
  it('a web @ is sent by the main app as its author, a run card replies to it', async () => {
    const { ownerHttp, group } = await setup()
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 你好',
      clientId: 'client-1',
    })
    await feishuIdle(t.ctx)
    const mirrored = t.feishu.sent.find((s) => s.msgType === 'text')
    expect(mirrored).toMatchObject({ appId: MAIN, chatId: CHAT, content: { text: '@codex 你好' } })
    expect(mirrored?.userToken).toBeTruthy()
    const [l] = await t.db
      .select()
      .from(feishuMessageLinks)
      .where(eq(feishuMessageLinks.messageId, sent.body.id))
    expect(l).toMatchObject({ direction: 'out', feishuMessageId: mirrored?.messageId })
    expect(t.feishu.sent.find((s) => s.msgType === 'interactive')).toMatchObject({
      appId: BOT_APP,
      replyTo: mirrored?.messageId,
      replyInThread: true,
    })
  })

  it('an @ of a member linked to Feishu becomes a real Feishu @, also in a message for members only', async () => {
    const { ownerHttp, group, member } = await setup()
    const memberFs = await link(member.id)
    const other = await t.seed.user({ name: '陈晨' })
    await t.db.insert(groupMembers).values({ groupId: group.id, userId: other.id })
    await ownerHttp.post(`/api/groups/${group.id}/messages`, {
      body: '@codex @李娜 看看',
      clientId: 'client-1',
    })
    await ownerHttp.post(`/api/groups/${group.id}/messages`, {
      body: '@李娜 @陈晨 开会',
      clientId: 'client-2',
    })
    await feishuIdle(t.ctx)
    const at = `<at user_id="${memberFs.unionId}">李娜</at>`
    expect(t.feishu.sent.filter((s) => s.msgType === 'text').map((s) => s.content)).toEqual([
      { text: `@codex ${at} 看看` },
      { text: `${at} @陈晨 开会` },
    ])
    expect(await t.db.select().from(runs)).toHaveLength(1)
  })

  it('an owner’s @所有人 becomes Feishu’s @all', async () => {
    const { ownerHttp, group } = await setup()
    await ownerHttp.post(`/api/groups/${group.id}/messages`, { body: '@所有人 发版', clientId: 'client-1' })
    await feishuIdle(t.ctx)
    expect(t.feishu.sent.filter((s) => s.msgType === 'text').map((s) => s.content)).toEqual([
      { text: '<at user_id="all">所有人</at> 发版' },
    ])
  })

  it('a thread reply replies to its mirrored root in Feishu (plan 话题)', async () => {
    const { ownerHttp, group } = await setup()
    const root = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 你好',
      clientId: 'client-1',
    })
    await ownerHttp.post(`/api/groups/${group.id}/messages`, {
      body: '@codex 再看看',
      clientId: 'client-2',
      threadRootId: root.body.id,
    })
    await feishuIdle(t.ctx)
    const [first, second] = t.feishu.sent.filter((s) => s.msgType === 'text')
    expect(first?.replyTo).toBeUndefined()
    expect(first?.replyInThread).toBeUndefined()
    expect(second).toMatchObject({
      content: { text: '@codex 再看看' },
      replyTo: first?.messageId,
      replyInThread: true,
    })
  })

  it('lazily mirrors a bot-created thread root once so every reply stays in one Feishu topic', async () => {
    const { ownerHttp, ownerFs, group, bot } = await setup()
    const [root] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'bot',
        authorBotId: bot.id,
        body: '【话题◎·管理端开发】菜单目录',
        meta: {},
      })
      .returning()

    await ownerHttp.post(`/api/groups/${group.id}/messages`, {
      body: '@codex 第一轮',
      clientId: 'thread-bot-1',
      threadRootId: root!.id,
    })
    await ownerHttp.post(`/api/groups/${group.id}/messages`, {
      body: '@codex 第二轮',
      clientId: 'thread-bot-2',
      threadRootId: root!.id,
    })
    await feishuIdle(t.ctx)

    const texts = t.feishu.sent.filter((s) => s.msgType === 'text')
    expect(texts).toHaveLength(3)
    const [anchor, first, second] = texts
    expect(anchor).toMatchObject({
      appId: BOT_APP,
      content: { text: '【话题◎·管理端开发】菜单目录' },
    })
    expect(anchor?.replyTo).toBeUndefined()
    expect(first).toMatchObject({
      content: { text: '@codex 第一轮' },
      replyTo: anchor?.messageId,
      replyInThread: true,
    })
    expect(second).toMatchObject({
      content: { text: '@codex 第二轮' },
      replyTo: anchor?.messageId,
      replyInThread: true,
    })
    const cards = t.feishu.sent.filter((s) => s.msgType === 'interactive')
    expect(cards.map((c) => ({ replyTo: c.replyTo, replyInThread: c.replyInThread }))).toEqual([
      { replyTo: first?.messageId, replyInThread: true },
      { replyTo: second?.messageId, replyInThread: true },
    ])

    // A Feishu reply inside that topic maps back to the same Gonggong thread root.
    await t.feishu.message(MAIN, {
      chatId: CHAT,
      from: ownerFs,
      text: '飞书跟进',
      rootId: anchor!.messageId,
      parentId: anchor!.messageId,
      threadId: 'omt_bot_root',
    }).done
    await feishuIdle(t.ctx)
    const stored = (await t.db.select().from(messages).where(eq(messages.groupId, group.id))).find(
      (m) => m.body === '飞书跟进',
    )
    expect(stored?.threadRootId).toBe(root!.id)
  })

  it('lazily mirrors a plain unmirrored user root once and falls back to main app if bot root app refuses', async () => {
    const { ownerHttp, group, bot } = await setup()
    const plain = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '讨论一下登录方案',
      clientId: 'plain-root',
    })
    await feishuIdle(t.ctx)
    expect(t.feishu.sent).toEqual([])

    await ownerHttp.post(`/api/groups/${group.id}/messages`, {
      body: '@codex 先查一下',
      clientId: 'plain-reply-1',
      threadRootId: plain.body.id,
    })
    await ownerHttp.post(`/api/groups/${group.id}/messages`, {
      body: '@codex 再改一下',
      clientId: 'plain-reply-2',
      threadRootId: plain.body.id,
    })
    await feishuIdle(t.ctx)
    const texts = t.feishu.sent.filter((s) => s.msgType === 'text')
    expect(texts).toHaveLength(3)
    expect(texts[0]).toMatchObject({ appId: MAIN, content: { text: '讨论一下登录方案' } })
    expect(texts[0]?.replyTo).toBeUndefined()
    expect(texts[0]?.userToken).toBeTruthy()
    expect(texts[1]).toMatchObject({ replyTo: texts[0]?.messageId, replyInThread: true })
    expect(texts[2]).toMatchObject({ replyTo: texts[0]?.messageId, replyInThread: true })

    // Bot-created root falls back to main app when the bot's own app refuses sending.
    t.feishu.sent.length = 0
    t.feishu.sendErrors.set(BOT_APP, { code: 230002, message: 'Bot/User can NOT be out of the chat.' })
    const [botRoot] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'bot',
        authorBotId: bot.id,
        body: '【话题】回退测试',
        meta: {},
      })
      .returning()
    await ownerHttp.post(`/api/groups/${group.id}/messages`, {
      body: '@codex 看看',
      clientId: 'fallback-reply',
      threadRootId: botRoot!.id,
    })
    await feishuIdle(t.ctx)
    const fallbackTexts = t.feishu.sent.filter((s) => s.msgType === 'text')
    expect(fallbackTexts).toHaveLength(2)
    expect(fallbackTexts[0]).toMatchObject({ appId: MAIN, content: { text: 'codex：【话题】回退测试' } })
    expect(fallbackTexts[1]).toMatchObject({ replyTo: fallbackTexts[0]?.messageId, replyInThread: true })
  })

  it('reuses the existing run_card when replying under a bot message root in the main timeline', async () => {
    const { ownerHttp, group, bot } = await setup()
    const trigger = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 先查一下',
      clientId: 'bot-root-trigger',
    })
    await feishuIdle(t.ctx)
    const [run] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, trigger.body.id))
    const card = t.feishu.sent.find((s) => s.msgType === 'interactive')!
    const [botReply] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'bot',
        authorBotId: bot.id,
        runId: run!.id,
        body: '这是排查结论',
        meta: {},
      })
      .returning()

    t.feishu.sent.length = 0
    await ownerHttp.post(`/api/groups/${group.id}/messages`, {
      body: '@codex 按这个结论改',
      clientId: 'bot-root-reply',
      threadRootId: botReply!.id,
    })
    await feishuIdle(t.ctx)

    const texts = t.feishu.sent.filter((s) => s.msgType === 'text')
    expect(texts).toHaveLength(1)
    expect(texts[0]).toMatchObject({
      content: { text: '@codex 按这个结论改' },
      replyTo: card.messageId,
      replyInThread: true,
    })
  })

  it('an author without Feishu is sent as 「名字：…」; plain messages are not mirrored', async () => {
    const { member, group } = await setup()
    const http = client(t, await t.seed.cookie(member.id))
    await http.post(`/api/groups/${group.id}/messages`, { body: '闲聊', clientId: 'client-0' })
    await http.post(`/api/groups/${group.id}/messages`, { body: '@codex 看看', clientId: 'client-1' })
    await feishuIdle(t.ctx)
    const texts = t.feishu.sent.filter((s) => s.msgType === 'text')
    expect(texts).toEqual([expect.objectContaining({ content: { text: '李娜：@codex 看看' } })])
    expect(texts[0]?.userToken).toBeUndefined()
  })

  it('a group admin turns off web → Feishu sync; Feishu @s still run with their card; rebinding turns it on', async () => {
    const { ownerHttp, member, ownerFs, group } = await setup()
    const url = `/api/groups/${group.id}/feishu`
    expect((await ownerHttp.get<GroupFeishuView>(url)).body.chat?.syncOutbound).toBe(true)
    const memberHttp = client(t, await t.seed.cookie(member.id))
    expect((await memberHttp.patch(url, { syncOutbound: false })).status).toBe(403)

    const off = await ownerHttp.patch<GroupFeishuView>(url, { syncOutbound: false })
    expect(off.body.chat?.syncOutbound).toBe(false)
    const [log] = await t.db.select().from(auditLogs).where(eq(auditLogs.action, 'feishu.chat.sync'))
    expect(log?.detail).toMatchObject({ syncOutbound: false })

    await ownerHttp.post(`/api/groups/${group.id}/messages`, { body: '@codex 你好', clientId: 'client-1' })
    await feishuIdle(t.ctx)
    expect(t.feishu.sent).toEqual([])

    const { messageId, done } = t.feishu.message(BOT_APP, {
      chatId: CHAT,
      from: ownerFs,
      text: '@_user_1 修一下登录',
      mentions: [{ key: '@_user_1', name: 'codex', openId: 'ou_bot' }],
    })
    await done
    await feishuIdle(t.ctx)
    expect(lastSent()).toMatchObject({
      appId: BOT_APP,
      msgType: 'interactive',
      replyTo: messageId,
      replyInThread: true,
    })

    expect((await ownerHttp.del(url)).status).toBe(204)
    expect((await ownerHttp.patch(url, { syncOutbound: true })).status).toBe(400)
    const rebound = await ownerHttp.put<GroupFeishuView>(url, { chatId: CHAT })
    expect(rebound.body.chat?.syncOutbound).toBe(true)
  })

  it('recalling a mirrored message recalls it on Feishu with the author token', async () => {
    const { ownerHttp, group } = await setup()
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 撤回我',
      clientId: 'client-1',
    })
    await feishuIdle(t.ctx)
    await ownerHttp.post(`/api/messages/${sent.body.id}/recall`)
    await feishuIdle(t.ctx)
    const mirrored = t.feishu.sent.find((s) => s.msgType === 'text')
    expect(t.feishu.recalls).toEqual([
      { appId: MAIN, messageId: mirrored?.messageId, userToken: expect.any(String) },
    ])
  })

  it('editing a mirrored message edits it on Feishu; a proxied one keeps its 「名字：」', async () => {
    const { member, group } = await setup()
    const http = client(t, await t.seed.cookie(member.id))
    const sent = await http.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 旧',
      clientId: 'client-1',
    })
    await feishuIdle(t.ctx)
    expect((await http.patch(`/api/messages/${sent.body.id}`, { body: '@codex 新' })).status).toBe(200)
    await feishuIdle(t.ctx)
    const mirrored = t.feishu.sent.find((s) => s.msgType === 'text')
    expect(t.feishu.edits).toEqual([
      {
        appId: MAIN,
        messageId: mirrored?.messageId,
        body: { msgType: 'text', content: JSON.stringify({ text: '李娜：@codex 新' }) },
      },
    ])
  })

  it('the run card streams the agent text and steps, then ends with the reply and a link to its process', async () => {
    const { ownerHttp, group, bot } = await setup()
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 跑',
      clientId: 'client-1',
    })
    await feishuIdle(t.ctx)
    const [run] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, sent.body.id))
    const msg = t.feishu.sent.find((s) => s.msgType === 'interactive')!
    expect(msg.content).toMatchObject({ type: 'card', data: { card_id: expect.any(String) } })
    const cardId = (msg.content.data as { card_id: string }).card_id
    expect(t.feishu.cards.get(cardId)).toMatchObject({ appId: BOT_APP, streaming: true })

    await setRun(run!.id, { status: 'running', step: '读取文件' })
    mirrorDelta(t.ctx, run!.id, '正在')
    mirrorDelta(t.ctx, run!.id, '修复')
    await feishuIdle(t.ctx)
    mirrorDelta(t.ctx, run!.id, '登录')
    await feishuIdle(t.ctx)
    const texts = t.feishu.cardOps.filter((o) => o.op === 'text').map((o) => o.text)
    expect(texts).toEqual(['正在修复', '正在修复登录'])
    expect(t.feishu.cardText(cardId, 'reply')).toBe('正在修复登录')
    expect(JSON.stringify(t.feishu.cards.get(cardId)!.card)).toContain('读取文件')

    await t.db
      .insert(messages)
      .values({ groupId: group.id, kind: 'bot', authorBotId: bot.id, body: '已修复登录', runId: run!.id })
    await setRun(run!.id, { status: 'completed', step: '' })
    const json = JSON.stringify(t.feishu.cards.get(cardId)!.card)
    expect(json).toContain('已修复登录')
    expect(json).toContain(`${BASE}/g/${group.id}?run=${run!.id}`)
    expect(t.feishu.cards.get(cardId)!.streaming).toBe(false)
    const seqs = t.feishu.cardOps.map((o) => o.sequence)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    expect(t.feishu.cardUpdates).toEqual([])
  })

  it('the final reply shows rich UI blocks as one-line summaries with a link to the message', async () => {
    const { ownerHttp, group, bot } = await setup()
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 跑',
      clientId: 'client-1',
    })
    await feishuIdle(t.ctx)
    const [run] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, sent.body.id))
    const msg = t.feishu.sent.find((s) => s.msgType === 'interactive')!
    const cardId = (msg.content.data as { card_id: string }).card_id
    const chart = '```mermaid\ngraph TD\nA-->B\n```'
    const actions = '```actions\n{"prompt":"发布吗？","options":[{"label":"发布"},{"label":"取消"}]}\n```'
    const [reply] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'bot',
        authorBotId: bot.id,
        body: `趋势如下：\n\n${chart}\n\n${actions}\n\n\`\`\`ts\nconst a = 1\n\`\`\``,
        runId: run!.id,
      })
      .returning()
    await setRun(run!.id, { status: 'completed', step: '' })
    const json = JSON.stringify(t.feishu.cards.get(cardId)!.card)
    expect(json).toContain('🔀 流程图')
    expect(json).toContain('**发布吗？**')
    expect(json).toContain('"content":"取消"')
    expect(json).not.toContain('```mermaid')
    expect(json).not.toContain('```actions')
    expect(json).toContain('const a = 1')
    expect(json).toContain(`${BASE}/g/${group.id}?msg=${reply!.id}`)
  })

  it('the message a bot works on shows Typing until the run ends; a completed run leaves DONE', async () => {
    const { ownerHttp, group } = await setup()
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 跑',
      clientId: 'client-1',
    })
    await feishuIdle(t.ctx)
    const target = t.feishu.sent.find((s) => s.msgType === 'text')!.messageId
    expect(t.feishu.reactions).toEqual([
      expect.objectContaining({ appId: BOT_APP, messageId: target, emoji: 'Typing' }),
    ])
    const [run] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, sent.body.id))
    await setRun(run!.id, { status: 'running' })
    expect(t.feishu.reactions).toHaveLength(1)
    await setRun(run!.id, { status: 'completed' })
    expect(t.feishu.reactions.map((r) => [r.emoji, r.removed])).toEqual([
      ['Typing', true],
      ['DONE', false],
    ])
  })

  it('an interrupted run only takes its Typing reaction back', async () => {
    const { ownerHttp, group } = await setup()
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 跑',
      clientId: 'client-1',
    })
    await feishuIdle(t.ctx)
    const [run] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, sent.body.id))
    await setRun(run!.id, { status: 'interrupted' })
    expect(t.feishu.reactions.map((r) => [r.emoji, r.removed])).toEqual([['Typing', true]])
  })

  it('an app without CardKit falls back to a patched run card', async () => {
    const { ownerHttp, group } = await setup()
    t.feishu.cardkitError = 'cardkit:card:write required'
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 跑',
      clientId: 'client-1',
    })
    await feishuIdle(t.ctx)
    const [run] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, sent.body.id))
    const card = t.feishu.sent.find((s) => s.msgType === 'interactive')!
    expect(card.content).toHaveProperty('schema', '2.0')
    mirrorDelta(t.ctx, run!.id, '不会流式')
    await setRun(run!.id, { status: 'completed', step: '' })
    expect(t.feishu.cardUpdates.at(-1)?.messageId).toBe(card.messageId)
    expect(t.feishu.cardOps).toEqual([])
  })

  it('turns streaming back on before Feishu ends it after 10 minutes', async () => {
    const { ownerHttp, group } = await setup()
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 跑',
      clientId: 'client-1',
    })
    await feishuIdle(t.ctx)
    const [run] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, sent.body.id))
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 9.5 * 60_000)
      mirrorDelta(t.ctx, run!.id, '还在跑')
      await feishuIdle(t.ctx)
    } finally {
      vi.useRealTimers()
    }
    expect(t.feishu.cardOps.map((o) => o.op)).toEqual(['settings', 'text'])
    expect(t.feishu.cardOps[0]?.data).toEqual({ config: { streaming_mode: true } })
  })
})

describe('question and approval cards', () => {
  async function liveRun() {
    const s = await setup()
    const { done } = t.feishu.message(BOT_APP, { chatId: CHAT, from: s.ownerFs, text: '帮我' })
    await done
    const [run] = await t.db.select().from(runs).where(eq(runs.botId, s.bot.id))
    await t.db.update(runs).set({ status: 'running' }).where(eq(runs.id, run!.id))
    await feishuIdle(t.ctx)
    return { ...s, run: run! }
  }

  it('a run live when the chat is unbound still gets its final card and reactions', async () => {
    const { run, ownerHttp, group } = await liveRun()
    expect((await ownerHttp.del(`/api/groups/${group.id}/feishu`)).status).toBe(204)
    await setRun(run.id, { status: 'completed' })
    const cardId = t.feishu.sent
      .map((s) => (s.content.data as { card_id?: string } | undefined)?.card_id)
      .find(Boolean)!
    expect(t.feishu.cards.get(cardId)!.streaming).toBe(false)
    expect(t.feishu.reactions.map((r) => [r.emoji, r.removed])).toEqual([
      ['Typing', true],
      ['DONE', false],
    ])
  })

  /** The run's one CardKit card: its message, card_id and current JSON. */
  function runCard() {
    const msg = t.feishu.sent.find((s) => (s.content.data as { card_id?: string } | undefined)?.card_id)!
    const cardId = (msg.content.data as { card_id: string }).card_id
    const entity = t.feishu.cards.get(cardId)!
    return { messageId: msg.messageId, cardId, entity, json: JSON.stringify(entity.card) }
  }

  const askApproval = (
    machineId: string,
    runId: string,
    requestId: string,
    o: { detail?: string; remember?: string[]; rememberSession?: string[] } = {},
  ) =>
    onApprovalRequest(t.ctx, machineId, {
      t: 'approval.request',
      runId,
      requestId,
      title: '执行命令',
      toolKind: 'execute',
      detail: o.detail ?? 'rm -rf build',
      reason: 'not_allowed',
      options: [
        { optionId: 'no', name: '拒绝', kind: 'reject_once' },
        { optionId: 'always', name: '始终允许', kind: 'allow_always' },
        { optionId: 'ok', name: '允许一次', kind: 'allow_once' },
      ],
      remember: o.remember ?? [],
      rememberSession: o.rememberSession ?? [],
      review: null,
      mcp: null,
    })

  it('questions show as a form in the run card, streaming paused; answering folds them into a summary', async () => {
    const { machine, run, ownerFs } = await liveRun()
    const before = t.feishu.sent.length
    await onQuestionAsk(t.ctx, machine.id, {
      t: 'question.ask',
      runId: run.id,
      requestId: 'r1',
      questions: [
        { id: 'a', type: 'single', title: '用哪个库？', options: ['zod', 'yup'], recommended: 0 },
        { id: 'b', type: 'text', title: '备注', options: [], recommended: null },
      ],
    })
    await feishuIdle(t.ctx)
    expect(t.feishu.sent).toHaveLength(before)
    const pending = runCard()
    expect(pending.entity.streaming).toBe(false)
    expect(pending.json).toContain('**1. 用哪个库？**')
    expect(pending.json.match(/提交回答/g)).toHaveLength(1)

    const [q] = await t.db.select().from(questionSets).where(eq(questionSets.runId, run.id))
    const res = (await t.feishu.cardAction(BOT_APP, {
      messageId: pending.messageId,
      chatId: CHAT,
      operator: ownerFs,
      value: { k: 'answer', q: q!.id },
      formValue: { q0: '1', q1: '尽快' },
    })) as { toast: { type: string }; card?: unknown }
    expect(res.toast.type).toBe('success')
    expect(res.card).toBeUndefined()
    await feishuIdle(t.ctx)
    const after = runCard()
    expect(after.json).toContain('✓ 王磊 已回答')
    expect(after.json).toContain('**用哪个库？** → yup')
    expect(after.json).toContain('**备注** → 尽快')
    expect(after.json).not.toContain('提交回答')
    expect(after.entity.streaming).toBe(true)
    const [row] = await t.db.select().from(questionSets).where(eq(questionSets.id, q!.id))
    expect(row).toMatchObject({
      status: 'answered',
      answers: [
        { questionId: 'a', choices: [1], text: null },
        { questionId: 'b', choices: [], text: '尽快' },
      ],
    })
    expect(t.feishu.sent).toHaveLength(before)
  })

  it('refuses an operator without the right to answer', async () => {
    const { machine, run, member } = await liveRun()
    const memberFs = await link(member.id)
    await onQuestionAsk(t.ctx, machine.id, {
      t: 'question.ask',
      runId: run.id,
      requestId: 'r1',
      questions: [{ id: 'a', type: 'yesno', title: '继续？', options: ['是', '否'], recommended: 0 }],
    })
    await feishuIdle(t.ctx)
    const [q] = await t.db.select().from(questionSets).where(eq(questionSets.runId, run.id))
    const res = (await t.feishu.cardAction(BOT_APP, {
      messageId: runCard().messageId,
      chatId: CHAT,
      operator: memberFs,
      value: { k: 'answer', q: q!.id },
      formValue: { q0: '0' },
    })) as { toast: { type: string; content: string } }
    expect(res.toast).toEqual({ type: 'error', content: '仅触发人、Bot 主人或被 @ 的成员可以回答' })
  })

  it('approving several times only updates the run card, never sends a new message', async () => {
    const { machine, run, ownerFs, ownerHttp, member } = await liveRun()
    const memberFs = await link(member.id)
    const before = t.feishu.sent.length
    await askApproval(machine.id, run.id, 'r1')
    await feishuIdle(t.ctx)
    const pending = runCard()
    expect(pending.entity.streaming).toBe(false)
    expect(pending.json).toContain('待审批：执行命令')
    expect(pending.json).toContain('```\\nrm -rf build\\n```')
    expect(pending.json).toContain('仅 Bot 主人 王磊 可以审批')
    const [a] = await t.db
      .select()
      .from(approvals)
      .where(and(eq(approvals.runId, run.id), eq(approvals.requestId, 'r1')))
    const click = (operator: FakeUser, approvalId: string, o: string) =>
      t.feishu.cardAction(BOT_APP, {
        messageId: pending.messageId,
        chatId: CHAT,
        operator,
        value: { k: 'approve', a: approvalId, o },
      }) as Promise<{ toast: { type: string; content: string } }>
    expect((await click(memberFs, a!.id, 'ok')).toast).toEqual({
      type: 'error',
      content: '仅 Bot 主人可以审批',
    })
    expect((await click(ownerFs, a!.id, 'ok')).toast.type).toBe('success')
    await feishuIdle(t.ctx)
    expect((await t.db.select().from(approvals).where(eq(approvals.id, a!.id)))[0]?.status).toBe('approved')
    expect(runCard().json).toContain('✓ 王磊 已允许：执行命令 `rm -rf build`')
    expect(runCard().entity.streaming).toBe(true)

    await askApproval(machine.id, run.id, 'r2', { detail: 'git push' })
    await feishuIdle(t.ctx)
    const [b] = await t.db.select().from(approvals).where(eq(approvals.requestId, 'r2'))
    await ownerHttp.post(`/api/runs/${run.id}/approvals/${b!.id}`, { optionId: 'no' })
    await feishuIdle(t.ctx)
    const json = runCard().json
    expect(json).toContain('✓ 王磊 已允许：执行命令 `rm -rf build`')
    expect(json).toContain('✕ 王磊 已拒绝：执行命令 `git push`')
    expect(json).not.toContain('"callback"')
    expect(t.feishu.sent).toHaveLength(before)
    expect(t.feishu.cardUpdates).toEqual([])
    const seqs = t.feishu.cardOps.map((o) => o.sequence)
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y))
  })

  it('本次会话不再问 on the card approves once and has the daemon trust the session rules', async () => {
    const { machine, run, ownerFs } = await liveRun()
    await askApproval(machine.id, run.id, 'r1', { detail: 'node a.js', rememberSession: ['node'] })
    await feishuIdle(t.ctx)
    expect(runCard().json).toContain('"content":"本次会话不再问"')
    const [a] = await t.db.select().from(approvals).where(eq(approvals.requestId, 'r1'))
    const sent: unknown[] = []
    const send = t.ctx.hub.send.bind(t.ctx.hub)
    t.ctx.hub.send = (id, m) => {
      sent.push(m)
      return send(id, m)
    }
    await t.feishu.cardAction(BOT_APP, {
      messageId: runCard().messageId,
      chatId: CHAT,
      operator: ownerFs,
      value: { k: 'approve', a: a!.id, o: 'ok', s: 1 },
    })
    expect(sent).toContainEqual({
      t: 'approval.decision',
      runId: run.id,
      requestId: 'r1',
      optionId: 'ok',
      session: true,
    })
  })

  it('本次运行免审批 on the card approves the pending requests and lifts this run to full', async () => {
    const { machine, run, ownerFs } = await liveRun()
    await askApproval(machine.id, run.id, 'r1')
    await askApproval(machine.id, run.id, 'r2')
    await feishuIdle(t.ctx)
    expect(runCard().json).toContain('"content":"本次运行免审批"')
    const [a] = await t.db.select().from(approvals).where(eq(approvals.requestId, 'r1'))
    const sent: unknown[] = []
    const send = t.ctx.hub.send.bind(t.ctx.hub)
    t.ctx.hub.send = (id, m) => {
      sent.push(m)
      return send(id, m)
    }
    const res = (await t.feishu.cardAction(BOT_APP, {
      messageId: runCard().messageId,
      chatId: CHAT,
      operator: ownerFs,
      value: { k: 'full', a: a!.id },
    })) as { toast: { type: string } }
    expect(res.toast.type).toBe('success')
    expect(sent).toContainEqual({ t: 'run.tier', runId: run.id, tier: 'full' })
    const rows = await t.db.select().from(approvals).where(eq(approvals.runId, run.id))
    expect(rows.map((r) => r.status)).toEqual(['approved', 'approved'])
  })

  it('a card busy with a click is updated once Feishu lets it (200810)', async () => {
    const { machine, run, ownerHttp } = await liveRun()
    await askApproval(machine.id, run.id, 'r1')
    await feishuIdle(t.ctx)
    const { cardId } = runCard()
    const [a] = await t.db.select().from(approvals).where(eq(approvals.requestId, 'r1'))
    t.feishu.interacting.add(cardId)
    await ownerHttp.post(`/api/runs/${run.id}/approvals/${a!.id}`, { optionId: 'ok' })
    await new Promise((r) => setTimeout(r, 50))
    expect(runCard().json).toContain('"callback"')
    t.feishu.interacting.delete(cardId)
    await feishuIdle(t.ctx)
    expect(runCard().json).toContain('✓ 王磊 已允许')
    expect(runCard().entity.streaming).toBe(true)
  })

  it('folds a long history and keeps it on the final card', async () => {
    const { machine, run, ownerHttp } = await liveRun()
    for (const r of ['r1', 'r2', 'r3', 'r4']) {
      await askApproval(machine.id, run.id, r, { detail: `echo ${r}` })
      const [a] = await t.db.select().from(approvals).where(eq(approvals.requestId, r))
      await ownerHttp.post(`/api/runs/${run.id}/approvals/${a!.id}`, { optionId: 'ok' })
    }
    await feishuIdle(t.ctx)
    expect(runCard().json).toContain('已处理 4 项审批与提问')
    expect(runCard().entity.card).toMatchObject({
      body: { elements: expect.arrayContaining([expect.objectContaining({ tag: 'collapsible_panel' })]) },
    })
    await setRun(run.id, { status: 'completed' })
    expect(runCard().json).toContain('✓ 王磊 已允许：执行命令 `echo r4`')
    expect(runCard().entity.streaming).toBe(false)
  })

  it('buttons read 允许一次 / 始终允许 / 拒绝, its rules folded; 始终允许 is hidden without rules and adds them to the bot', async () => {
    const { machine, run, bot, ownerFs } = await liveRun()
    await askApproval(machine.id, run.id, 'r0')
    await feishuIdle(t.ctx)
    expect(runCard().json).not.toContain('始终允许')
    const [r0] = await t.db.select().from(approvals).where(eq(approvals.requestId, 'r0'))
    await t.feishu.cardAction(BOT_APP, {
      messageId: runCard().messageId,
      chatId: CHAT,
      operator: ownerFs,
      value: { k: 'approve', a: r0!.id, o: 'ok' },
    })
    await feishuIdle(t.ctx)

    await askApproval(machine.id, run.id, 'r1', { remember: ['npm run build', 'tail'] })
    await feishuIdle(t.ctx)
    const json = runCard().json
    const order = ['允许一次', '始终允许', '拒绝'].map((label) => json.indexOf(`"content":"${label}"`))
    expect(order.every((i) => i > 0)).toBe(true)
    expect(order).toEqual([...order].sort((x, y) => x - y))
    expect(json).toContain('「始终允许」将添加的规则')
    expect(json).toContain('- `npm run build`\\n- `tail`')
    const [a] = await t.db.select().from(approvals).where(eq(approvals.requestId, 'r1'))
    await t.feishu.cardAction(BOT_APP, {
      messageId: runCard().messageId,
      chatId: CHAT,
      operator: ownerFs,
      value: { k: 'approve', a: a!.id, o: 'always' },
    })
    const [row] = await t.db.select({ v: bots.alwaysAllow }).from(bots).where(eq(bots.id, bot.id))
    expect(row?.v).toEqual(['npm run build', 'tail'])
  })

  it('an approval card sent on its own before keeps being updated, and answers its click itself', async () => {
    const { machine, run, ownerFs } = await liveRun()
    await askApproval(machine.id, run.id, 'r1')
    await askApproval(machine.id, run.id, 'r2')
    const rows = await t.db.select().from(approvals).where(eq(approvals.runId, run.id))
    const [a, b] = ['r1', 'r2'].map((r) => rows.find((x) => x.requestId === r)!)
    for (const [x, id] of [
      [a!, 'om_old_a'],
      [b!, 'om_old_b'],
    ] as const)
      await t.db.insert(feishuMessageLinks).values({
        feishuMessageId: id,
        chatId: CHAT,
        appId: BOT_APP,
        direction: 'out',
        kind: 'approval',
        runId: run.id,
        refId: x.id,
      })
    const res = (await t.feishu.cardAction(BOT_APP, {
      messageId: 'om_old_a',
      chatId: CHAT,
      operator: ownerFs,
      value: { k: 'approve', a: a!.id, o: 'ok' },
    })) as { card: { data: unknown } }
    expect(JSON.stringify(res.card.data)).toContain('已由 王磊 允许')
    await setRun(run.id, { status: 'running' })
    const update = t.feishu.cardUpdates.find((u) => u.messageId === 'om_old_b')
    expect(JSON.stringify(update?.card)).toContain('rm -rf build')
    expect(runCard().json).not.toContain('"callback"')
  })
})
