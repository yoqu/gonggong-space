import type { MessageDto } from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { feishuIdentities, feishuMessageLinks, messages, runs, systemParams } from '../src/db/schema.js'
import { seal } from '../src/lib/seal.js'
import { forgetSysParams } from '../src/modules/admin/params.js'
import { feishuIdle } from '../src/modules/feishu/mirror.js'
import { mirrorRecall, mirrorUserMessage } from '../src/modules/feishu/outbound.js'
import { createTestApp, type TestApp } from './support/app.js'
import { client } from './support/http.js'

type Upload = { id: string }

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const MAIN = 'cli_main'
const BOT_APP = 'cli_bot1'
const CHAT = 'oc_chat1'
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

async function setup() {
  const admin = await t.seed.user({ role: 'sysadmin' })
  const owner = await t.seed.user({ name: '王磊' })
  const member = await t.seed.user({ name: '李娜' })
  const { machine, token } = await t.seed.machine(owner.id)
  const bot = await t.seed.bot({ ownerId: owner.id, machineId: machine.id, name: 'codex' })
  const group = await t.seed.group({ createdBy: owner.id, memberIds: [member.id], botIds: [bot.id] })
  const ownerCookie = await t.seed.cookie(owner.id)
  const adminHttp = client(t, await t.seed.cookie(admin.id))
  const ownerHttp = client(t, ownerCookie)
  t.feishu.chats.set(MAIN, [{ chatId: CHAT, name: '研发群', avatar: null }])
  t.feishu.chats.set(BOT_APP, [{ chatId: CHAT, name: '研发群', avatar: null }])
  expect((await adminHttp.put('/api/admin/feishu', { appId: MAIN, appSecret: 's' })).status).toBe(200)
  expect((await ownerHttp.put(`/api/bots/${bot.id}/feishu`, { appId: BOT_APP, appSecret: 's' })).status).toBe(
    200,
  )
  await t.db.insert(systemParams).values({ key: 'publicUrl', value: 'https://gg.example.com' })
  forgetSysParams(t.db)
  const fu = t.feishu.user()
  const tokens = await t.feishu.api.exchangeCode({ appId: MAIN, appSecret: 's' }, t.feishu.authorize(fu), '')
  await t.db.insert(feishuIdentities).values({
    userId: owner.id,
    unionId: fu.unionId,
    openId: fu.openId,
    name: fu.name,
    accessToken: seal(tokens.accessToken),
    refreshToken: tokens.refreshToken && seal(tokens.refreshToken),
    expiresAt: tokens.expiresAt,
    refreshExpiresAt: tokens.refreshExpiresAt,
  })
  t.feishu.members.set(CHAT, [fu.unionId])
  expect((await ownerHttp.put(`/api/groups/${group.id}/feishu`, { chatId: CHAT })).status).toBe(200)
  return { owner, member, group, token, ownerHttp, ownerCookie, fu }
}

async function upload(cookie: string, groupId: string, name: string, data: Buffer, type: string) {
  const form = new FormData()
  form.set('groupId', groupId)
  form.set('file', new Blob([new Uint8Array(data)], { type }), name)
  const res = await fetch(t.url('/api/uploads'), { method: 'POST', headers: { cookie }, body: form })
  expect(res.status).toBe(200)
  return (await res.json()) as Upload
}

describe('共工 → 飞书 attachments', () => {
  it('a mirrored web message inlines its images into a post message and sends remaining files after, as its author', async () => {
    const { ownerHttp, ownerCookie, group } = await setup()
    const img = await upload(ownerCookie, group.id, 'shot.png', PNG, 'image/png')
    const doc = await upload(ownerCookie, group.id, '方案.pdf', Buffer.from('%PDF'), 'application/pdf')
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 看图',
      clientId: 'client-1',
      attachmentIds: [img.id, doc.id],
    })
    expect(sent.status).toBe(200)
    await feishuIdle(t.ctx)
    const out = t.feishu.sent.filter((s) => s.msgType !== 'interactive')
    expect(out.map((s) => [s.appId, s.msgType, s.content])).toEqual([
      [
        MAIN,
        'post',
        {
          zh_cn: {
            title: '',
            content: [[{ tag: 'text', text: '@codex 看图' }], [{ tag: 'img', image_key: 'img_1' }]],
          },
        },
      ],
      [MAIN, 'file', { file_key: 'file_1' }],
    ])
    expect(out.every((s) => s.userToken)).toBe(true)
    expect(t.feishu.images[0]?.data).toEqual(PNG)
    expect(t.feishu.uploads).toEqual([
      { appId: MAIN, key: 'file_1', name: '方案.pdf', type: 'pdf', data: Buffer.from('%PDF') },
    ])
    // The run card replies to the post message; recalling the message recalls every copy.
    expect(t.feishu.sent.find((s) => s.msgType === 'interactive')).toMatchObject({
      replyTo: out[0]?.messageId,
      replyInThread: true,
    })
    await ownerHttp.post(`/api/messages/${sent.body.id}/recall`)
    await feishuIdle(t.ctx)
    expect(t.feishu.recalls.map((r) => r.messageId).sort()).toEqual(out.map((s) => s.messageId).sort())
  })

  it('a member without Feishu has images inlined after 「名字：…」 in one post message', async () => {
    const { member, group } = await setup()
    const cookie = await t.seed.cookie(member.id)
    const memberHttp = client(t, cookie)
    const img = await upload(cookie, group.id, 'a.png', PNG, 'image/png')
    await memberHttp.post(`/api/groups/${group.id}/messages`, {
      body: '@codex 看',
      clientId: 'client-1',
      attachmentIds: [img.id],
    })
    await feishuIdle(t.ctx)
    const out = t.feishu.sent.filter((s) => s.msgType !== 'interactive')
    expect(out.map((s) => [s.msgType, s.content, s.userToken])).toEqual([
      [
        'post',
        {
          zh_cn: {
            title: '',
            content: [[{ tag: 'text', text: '李娜：@codex 看' }], [{ tag: 'img', image_key: 'img_1' }]],
          },
        },
        undefined,
      ],
    ])

    t.feishu.sent.length = 0
    const img2 = await upload(cookie, group.id, 'b.png', PNG, 'image/png')
    const empty = await memberHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '',
      clientId: 'client-2',
      attachmentIds: [img2.id],
    })
    const [row] = await t.db.select().from(messages).where(eq(messages.id, empty.body.id))
    await mirrorUserMessage(t.ctx, row!, member)
    await feishuIdle(t.ctx)
    expect(t.feishu.sent.map((s) => [s.msgType, s.content, s.userToken])).toEqual([
      [
        'post',
        {
          zh_cn: {
            title: '',
            content: [[{ tag: 'text', text: '李娜：' }], [{ tag: 'img', image_key: 'img_2' }]],
          },
        },
        undefined,
      ],
    ])
  })

  it('multi-line text, blank lines, Feishu @ mentions and multiple images combine into one post message', async () => {
    const { ownerHttp, ownerCookie, member, group } = await setup()
    const memberFs = t.feishu.user({ name: '李娜' })
    const memberTokens = await t.feishu.api.exchangeCode(
      { appId: MAIN, appSecret: 's' },
      t.feishu.authorize(memberFs),
      '',
    )
    await t.db.insert(feishuIdentities).values({
      userId: member.id,
      unionId: memberFs.unionId,
      openId: memberFs.openId,
      name: memberFs.name,
      accessToken: seal(memberTokens.accessToken),
      expiresAt: memberTokens.expiresAt,
    })

    const img1 = await upload(ownerCookie, group.id, '1.png', PNG, 'image/png')
    const img2 = await upload(ownerCookie, group.id, '2.png', PNG, 'image/png')
    await ownerHttp.post(`/api/groups/${group.id}/messages`, {
      body: '@codex @李娜 看这几张\n\n@所有人 请确认',
      clientId: 'client-multi',
      attachmentIds: [img1.id, img2.id],
    })
    await feishuIdle(t.ctx)
    const out = t.feishu.sent.filter((s) => s.msgType !== 'interactive')
    expect(out).toHaveLength(1)
    expect(out[0]?.msgType).toBe('post')
    const post = out[0]?.content.zh_cn as { title: string; content: Record<string, unknown>[][] }
    expect(post).toEqual({
      title: '',
      content: [
        [
          { tag: 'text', text: '@codex ' },
          { tag: 'at', user_id: memberFs.unionId, user_name: '李娜' },
          { tag: 'text', text: ' 看这几张' },
        ],
        [
          { tag: 'at', user_id: 'all', user_name: '所有人' },
          { tag: 'text', text: ' 请确认' },
        ],
        [{ tag: 'img', image_key: 'img_1' }],
        [{ tag: 'img', image_key: 'img_2' }],
      ],
    })
    expect(post.content.every((p) => p.length > 0)).toBe(true)
    expect(post.content.flat().every((el) => el.tag !== 'text' || el.text !== '')).toBe(true)
  })

  it('image-only messages from a linked user send image for 1 image and post for 2 images', async () => {
    const { owner, ownerHttp, ownerCookie, group } = await setup()
    const img1 = await upload(ownerCookie, group.id, 'one.png', PNG, 'image/png')
    const one = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '',
      clientId: 'img-only-1',
      attachmentIds: [img1.id],
    })
    const [row1] = await t.db.select().from(messages).where(eq(messages.id, one.body.id))
    await mirrorUserMessage(t.ctx, row1!, owner)
    await feishuIdle(t.ctx)
    expect(t.feishu.sent.map((s) => [s.msgType, s.content])).toEqual([['image', { image_key: 'img_1' }]])

    t.feishu.sent.length = 0
    const img2 = await upload(ownerCookie, group.id, 'two.png', PNG, 'image/png')
    const img3 = await upload(ownerCookie, group.id, 'three.png', PNG, 'image/png')
    const two = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '',
      clientId: 'img-only-2',
      attachmentIds: [img2.id, img3.id],
    })
    const [row2] = await t.db.select().from(messages).where(eq(messages.id, two.body.id))
    await mirrorUserMessage(t.ctx, row2!, owner)
    await feishuIdle(t.ctx)
    expect(t.feishu.sent.map((s) => [s.msgType, s.content])).toEqual([
      [
        'post',
        {
          zh_cn: {
            title: '',
            content: [[{ tag: 'img', image_key: 'img_2' }], [{ tag: 'img', image_key: 'img_3' }]],
          },
        },
      ],
    ])
  })

  it('editing a mirrored post message with images preserves its images', async () => {
    const { ownerHttp, ownerCookie, group } = await setup()
    const img = await upload(ownerCookie, group.id, 'shot.png', PNG, 'image/png')
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 原文',
      clientId: 'edit-post-1',
      attachmentIds: [img.id],
    })
    await feishuIdle(t.ctx)
    const mirrored = t.feishu.sent.find((s) => s.msgType === 'post')
    expect(mirrored).toBeDefined()

    const edited = await ownerHttp.patch(`/api/messages/${sent.body.id}`, { body: '@codex 改后' })
    expect(edited.status).toBe(200)
    await feishuIdle(t.ctx)
    expect(t.feishu.edits).toEqual([
      {
        appId: MAIN,
        messageId: mirrored?.messageId,
        body: {
          msgType: 'post',
          content: JSON.stringify({
            zh_cn: {
              title: '',
              content: [[{ tag: 'text', text: '@codex 改后' }], [{ tag: 'img', image_key: 'img_1' }]],
            },
          }),
        },
        userToken: expect.any(String),
      },
    ])
  })

  it('lazily mirroring an unmirrored thread root with images sends one combined post anchor', async () => {
    const { ownerHttp, ownerCookie, group } = await setup()
    const img = await upload(ownerCookie, group.id, 'err.png', PNG, 'image/png')
    const plain = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '这里报错了',
      clientId: 'plain-img-root',
      attachmentIds: [img.id],
    })
    await feishuIdle(t.ctx)
    expect(t.feishu.sent).toEqual([])

    await ownerHttp.post(`/api/groups/${group.id}/messages`, {
      body: '@codex 修一下',
      clientId: 'plain-img-reply',
      threadRootId: plain.body.id,
    })
    await feishuIdle(t.ctx)
    const out = t.feishu.sent.filter((s) => s.msgType !== 'interactive')
    expect(out.map((s) => [s.msgType, s.content, s.replyTo, s.replyInThread])).toEqual([
      [
        'post',
        {
          zh_cn: {
            title: '',
            content: [[{ tag: 'text', text: '这里报错了' }], [{ tag: 'img', image_key: 'img_1' }]],
          },
        },
        undefined,
        undefined,
      ],
      ['text', { text: '@codex 修一下' }, out[0]?.messageId, true],
    ])
  })

  it('a file over Feishu’s limit is named with a link instead', async () => {
    const { ownerHttp, ownerCookie, group } = await setup()
    const big = await upload(
      ownerCookie,
      group.id,
      'big.zip',
      Buffer.alloc(31 * 1024 * 1024),
      'application/zip',
    )
    const sent = await ownerHttp.post<MessageDto>(`/api/groups/${group.id}/messages`, {
      body: '@codex 大文件',
      clientId: 'client-1',
      attachmentIds: [big.id],
    })
    await feishuIdle(t.ctx)
    const texts = t.feishu.sent.filter((s) => s.msgType === 'text').map((s) => s.content.text)
    expect(texts).toEqual([
      '@codex 大文件',
      `big.zip（31 MB，超过飞书上限，请在共工查看） https://gg.example.com/g/${group.id}?msg=${sent.body.id}`,
    ])
    expect(t.feishu.uploads).toEqual([])
  })

  it('files a bot sends in a run mirrored to Feishu go to the chat through its app', async () => {
    const { ownerHttp, group, token } = await setup()
    await ownerHttp.post(`/api/groups/${group.id}/messages`, { body: '@codex 截图', clientId: 'client-1' })
    await feishuIdle(t.ctx)
    const trigger = t.feishu.sent.find((s) => s.msgType === 'text')
    const [run] = await t.db.update(runs).set({ status: 'running' }).returning()
    const form = new FormData()
    form.set('text', '截图如下')
    form.append('files', new Blob([new Uint8Array(PNG)], { type: 'image/png' }), 'shot.png')
    const res = await fetch(t.url(`/api/daemon/runs/${run!.id}/attachments`), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: form,
    })
    expect(res.status).toBe(200)
    const message = (await res.json()) as MessageDto
    await feishuIdle(t.ctx)
    const out = t.feishu.sent.filter((s) => s.msgType !== 'interactive' && s !== trigger)
    expect(out.map((s) => [s.appId, s.msgType, s.content, s.replyTo, s.replyInThread])).toEqual([
      [
        BOT_APP,
        'post',
        {
          zh_cn: {
            title: '',
            content: [[{ tag: 'text', text: '截图如下' }], [{ tag: 'img', image_key: 'img_1' }]],
          },
        },
        trigger?.messageId,
        true,
      ],
    ])
    const links = await t.db
      .select()
      .from(feishuMessageLinks)
      .where(eq(feishuMessageLinks.messageId, message.id))
    expect(links.map((l) => [l.direction, l.kind])).toEqual([['out', 'attachment']])
  })

  it('proxies bot attachments via the main app in a bound group when the bot app lacks im:resource', async () => {
    const { ownerHttp, group, token } = await setup()
    await ownerHttp.post(`/api/groups/${group.id}/messages`, { body: '@codex 截图', clientId: 'client-1' })
    await feishuIdle(t.ctx)
    const trigger = t.feishu.sent.find((s) => s.msgType === 'text')
    const [run] = await t.db.update(runs).set({ status: 'running' }).returning()
    t.feishu.uploadErrors.set(BOT_APP, { code: 99991672, message: 'Access denied: im:resource' })

    const form = new FormData()
    form.set('text', '截图如下')
    form.append('files', new Blob([new Uint8Array(PNG)], { type: 'image/png' }), 'shot.png')
    form.append('files', new Blob([Buffer.from('%PDF')], { type: 'application/pdf' }), '方案.pdf')
    const res = await fetch(t.url(`/api/daemon/runs/${run!.id}/attachments`), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: form,
    })
    expect(res.status).toBe(200)
    const message = (await res.json()) as MessageDto
    await feishuIdle(t.ctx)

    const out = t.feishu.sent.filter((s) => s.msgType !== 'interactive' && s !== trigger)
    expect(out.map((s) => [s.appId, s.msgType, s.content, s.replyTo, s.replyInThread])).toEqual([
      [BOT_APP, 'text', { text: '截图如下' }, trigger?.messageId, true],
      [MAIN, 'image', { image_key: 'img_1' }, trigger?.messageId, true],
      [MAIN, 'file', { file_key: 'file_1' }, trigger?.messageId, true],
    ])
    expect(t.feishu.images).toEqual([{ appId: MAIN, key: 'img_1', data: PNG }])
    expect(t.feishu.uploads).toEqual([
      { appId: MAIN, key: 'file_1', name: '方案.pdf', type: 'pdf', data: Buffer.from('%PDF') },
    ])
    const links = await t.db
      .select()
      .from(feishuMessageLinks)
      .where(eq(feishuMessageLinks.messageId, message.id))
    expect(links.map((l) => [l.appId, l.kind])).toEqual([
      [BOT_APP, 'attachment'],
      [MAIN, 'attachment'],
      [MAIN, 'attachment'],
    ])

    await mirrorRecall(t.ctx, message.id, group.id)
    await feishuIdle(t.ctx)
    expect(t.feishu.recalls.map((r) => [r.appId, r.messageId])).toEqual(
      out.map((s) => [s.appId, s.messageId]),
    )
  })

  it('falls back to a link text message in a p2p DM when the bot app lacks im:resource', async () => {
    const { token, fu } = await setup()
    const inbound = t.feishu.message(BOT_APP, { chatId: 'oc_p2p1', from: fu, text: '截图', chatType: 'p2p' })
    await inbound.done
    await feishuIdle(t.ctx)
    const [dmRun] = await t.db.update(runs).set({ status: 'running' }).returning()
    expect(dmRun).toBeDefined()
    t.feishu.uploadErrors.set(BOT_APP, { code: 99991672, message: 'Access denied: im:resource' })

    const form = new FormData()
    form.set('text', '')
    form.append('files', new Blob([new Uint8Array(PNG)], { type: 'image/png' }), 'shot.png')
    const res = await fetch(t.url(`/api/daemon/runs/${dmRun!.id}/attachments`), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: form,
    })
    expect(res.status).toBe(200)
    const message = (await res.json()) as MessageDto
    await feishuIdle(t.ctx)

    expect(t.feishu.images).toEqual([])
    const p2pOut = t.feishu.sent.filter((s) => s.chatId === 'oc_p2p1' && s.msgType === 'text')
    expect(p2pOut).toMatchObject([
      {
        appId: BOT_APP,
        chatId: 'oc_p2p1',
        msgType: 'text',
        content: {
          text: `shot.png（未开通飞书传文件权限，请在应用管理中点「更新权限」或在共工查看） https://gg.example.com/g/${dmRun!.groupId}?msg=${message.id}`,
        },
        replyTo: inbound.messageId,
        replyInThread: true,
      },
    ])
  })
})
