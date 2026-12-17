import { mkdtempSync, readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type Attachment,
  MAX_ATTACHMENT_BYTES,
  type MessageDto,
  PROTOCOL_VERSION,
  type RunStart,
} from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { attachments, messages, runs } from '../src/db/schema.js'
import { FILE_OVERHEAD } from '../src/lib/seal.js'
import { MASK } from '../src/modules/runs/redact.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'
import { client, events } from './support/http.js'

type Upload = Omit<Attachment, 'messageId'>

let t: TestApp
beforeAll(() => {
  process.env.GONGGONG_DATA_DIR = mkdtempSync(join(tmpdir(), 'gonggong-data-'))
})
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

async function upload(
  cookie: string,
  groupId: string | null,
  name: string,
  data: Buffer,
  type = 'image/png',
) {
  const form = new FormData()
  if (groupId) form.set('groupId', groupId)
  form.set('file', new Blob([new Uint8Array(data)], { type }), name)
  const res = await fetch(t.url('/api/uploads'), { method: 'POST', headers: { cookie }, body: form })
  return { status: res.status, body: (await res.json()) as Upload & { error?: string } }
}

async function world() {
  const wang = await t.seed.user({ name: '王磊' })
  const li = await t.seed.user({ name: '李建国' })
  const outsider = await t.seed.user({ name: '赵敏' })
  const { machine, token } = await t.seed.machine(wang.id)
  const other = await t.seed.machine(outsider.id)
  const claude = await t.seed.bot({ ownerId: wang.id, name: '小王的 Claude', machineId: machine.id })
  const codex = await t.seed.bot({ ownerId: li.id, name: '老李的 Codex' })
  const g = await t.seed.group({ createdBy: wang.id, memberIds: [li.id], botIds: [claude.id, codex.id] })
  const g2 = await t.seed.group({ createdBy: outsider.id })
  const cookies = {
    wang: await t.seed.cookie(wang.id),
    li: await t.seed.cookie(li.id),
    outsider: await t.seed.cookie(outsider.id),
  }
  return { wang, li, outsider, claude, codex, g, g2, token, otherToken: other.token, cookies }
}

let n = 0
const send = (cookie: string, groupId: string, body: Record<string, unknown>) =>
  client(t, cookie).post<MessageDto & { error?: string }>(`/api/groups/${groupId}/messages`, {
    clientId: `client-${++n}-x`,
    ...body,
  })

describe('uploads', () => {
  it('stores a member upload unbound and serves it inline to members only', async () => {
    const w = await world()
    const res = await upload(w.cookies.li, w.g.id, 'shot.png', PNG)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      id: expect.any(String),
      name: 'shot.png',
      size: PNG.length,
      mime: 'image/png',
    })
    const [row] = await t.db.select().from(attachments).where(eq(attachments.id, res.body.id))
    expect(row).toMatchObject({ messageId: null, groupId: w.g.id, uploaderId: w.li.id })

    const got = await fetch(t.url(`/api/attachments/${res.body.id}`), { headers: { cookie: w.cookies.wang } })
    expect(got.status).toBe(200)
    expect(got.headers.get('content-type')).toBe('image/png')
    expect(got.headers.get('content-disposition')).toBe(`inline; filename*=UTF-8''shot.png`)
    expect(Buffer.from(await got.arrayBuffer())).toEqual(PNG)
    const denied = await fetch(t.url(`/api/attachments/${res.body.id}`), {
      headers: { cookie: w.cookies.outsider },
    })
    expect(denied.status).toBe(404)
  })

  it('answers 404 with a readable message when the stored file is gone', async () => {
    const w = await world()
    const res = await upload(w.cookies.li, w.g.id, 'shot.png', PNG)
    const [row] = await t.db.select().from(attachments).where(eq(attachments.id, res.body.id))
    unlinkSync(join(process.env.GONGGONG_DATA_DIR as string, row!.storageKey))
    const got = await fetch(t.url(`/api/attachments/${res.body.id}`), { headers: { cookie: w.cookies.wang } })
    expect(got.status).toBe(404)
    expect(got.headers.get('content-type')).toMatch(/^application\/json/)
    expect(await got.json()).toEqual({ error: 'not_found', message: '文件已不存在' })
  })

  it('downloads anything that could run as a page, and strips paths from names', async () => {
    const w = await world()
    const html = await upload(
      w.cookies.wang,
      w.g.id,
      '../../etc/报告.html',
      Buffer.from('<script>'),
      'text/html',
    )
    expect(html.body.name).toBe('报告.html')
    const got = await fetch(t.url(`/api/attachments/${html.body.id}`), {
      headers: { cookie: w.cookies.wang },
    })
    expect(got.headers.get('content-disposition')).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent('报告.html')}`,
    )
    expect(got.headers.get('x-content-type-options')).toBe('nosniff')
    await got.arrayBuffer()
    const log = await upload(w.cookies.wang, w.g.id, 'ci.log', Buffer.from('ERROR x'), 'text/plain')
    const text = await fetch(t.url(`/api/attachments/${log.body.id}`), {
      headers: { cookie: w.cookies.wang },
    })
    expect(text.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(text.headers.get('content-disposition')).toMatch(/^inline;/)
    expect(await text.text()).toBe('ERROR x')
  })

  it('stores files encrypted at rest and masks secrets in their names', async () => {
    const w = await world()
    const secret = Buffer.from('CONFIDENTIAL payroll table')
    const res = await upload(
      w.cookies.wang,
      w.g.id,
      'dump-ghp_abcdefghijklmnopqrstuvwxyz0123456789.txt',
      secret,
      'text/plain',
    )
    expect(res.body).toMatchObject({ name: `dump-${MASK}.txt`, size: secret.length })
    const [row] = await t.db.select().from(attachments).where(eq(attachments.id, res.body.id))
    const disk = readFileSync(join(process.env.GONGGONG_DATA_DIR as string, row!.storageKey))
    expect(disk.length).toBe(secret.length + FILE_OVERHEAD)
    expect(disk.includes('CONFIDENTIAL')).toBe(false)
    const got = await fetch(t.url(`/api/attachments/${res.body.id}`), { headers: { cookie: w.cookies.li } })
    expect(await got.text()).toBe(secret.toString())
  })

  it('rejects non-members, a missing group and files over the size limit', async () => {
    const w = await world()
    expect((await upload(w.cookies.outsider, w.g.id, 'a.png', PNG)).status).toBe(404)
    expect((await upload(w.cookies.wang, null, 'a.png', PNG)).status).toBe(400)
    const big = await upload(w.cookies.wang, w.g.id, 'big.bin', Buffer.alloc(MAX_ATTACHMENT_BYTES + 1), 'x/y')
    expect(big).toMatchObject({ status: 400, body: { error: 'invalid', message: '单个附件不能超过 50 MB' } })
    expect(await t.db.select().from(attachments)).toHaveLength(0)
  })

  it('serves daemons only for machines hosting a bot of that group', async () => {
    const w = await world()
    const { body } = await upload(w.cookies.li, w.g.id, 'shot.png', PNG)
    const get = (token?: string) =>
      fetch(t.url(`/api/daemon/attachments/${body.id}`), {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      })
    const ok = await get(w.token)
    expect(ok.status).toBe(200)
    expect(Buffer.from(await ok.arrayBuffer())).toEqual(PNG)
    expect((await get(w.otherToken)).status).toBe(403)
    expect((await get()).status).toBe(401)
  })

  it('serves audio inline, typed by its extension when the upload had no type', async () => {
    const w = await world()
    const got = async (name: string, mime: string) => {
      const { body } = await upload(w.cookies.wang, w.g.id, name, Buffer.from('ID3'), mime)
      const res = await fetch(t.url(`/api/attachments/${body.id}`), { headers: { cookie: w.cookies.wang } })
      await res.arrayBuffer()
      return [res.headers.get('content-type'), res.headers.get('content-disposition')?.split(';')[0]]
    }
    expect(await got('song.mp3', 'audio/mpeg')).toEqual(['audio/mpeg', 'inline'])
    expect(await got('voice.m4a', 'application/octet-stream')).toEqual(['audio/mp4', 'inline'])
    expect(await got('blob.bin', 'application/octet-stream')).toEqual([
      'application/octet-stream',
      'attachment',
    ])
  })

  it('serves PDFs inline for preview, every attachment sandboxed and never sniffed', async () => {
    const w = await world()
    const got = async (name: string, mime: string) => {
      const { body } = await upload(w.cookies.wang, w.g.id, name, Buffer.from('%PDF-1.4'), mime)
      const res = await fetch(t.url(`/api/attachments/${body.id}`), { headers: { cookie: w.cookies.wang } })
      await res.arrayBuffer()
      return {
        type: res.headers.get('content-type'),
        disposition: res.headers.get('content-disposition')?.split(';')[0],
        csp: res.headers.get('content-security-policy'),
        nosniff: res.headers.get('x-content-type-options'),
      }
    }
    const sandboxed = { csp: 'sandbox', nosniff: 'nosniff' }
    expect(await got('spec.pdf', 'application/pdf')).toEqual({
      type: 'application/pdf',
      disposition: 'inline',
      ...sandboxed,
    })
    expect(await got('spec.pdf', 'application/octet-stream')).toEqual({
      type: 'application/pdf',
      disposition: 'inline',
      ...sandboxed,
    })
    expect(await got('page.html', 'text/html')).toEqual({
      type: 'application/octet-stream',
      disposition: 'attachment',
      ...sandboxed,
    })
    expect(await got('shot.png', 'image/png')).toMatchObject(sandboxed)
  })

  it('supports byte ranges for inline video playback', async () => {
    const w = await world()
    const video = Buffer.from('0123456789')
    const { body } = await upload(w.cookies.wang, w.g.id, 'demo.mp4', video, 'video/mp4')
    const get = (range?: string) =>
      fetch(t.url(`/api/attachments/${body.id}`), {
        headers: { cookie: w.cookies.wang, ...(range && { range }) },
      })

    const full = await get()
    expect(full.headers.get('accept-ranges')).toBe('bytes')
    expect(full.headers.get('content-length')).toBe(String(video.length))
    expect(Buffer.from(await full.arrayBuffer())).toEqual(video)

    const part = await get('bytes=2-5')
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe(`bytes 2-5/${video.length}`)
    expect(part.headers.get('content-length')).toBe('4')
    expect(Buffer.from(await part.arrayBuffer())).toEqual(video.subarray(2, 6))

    const suffix = await get('bytes=-3')
    expect(suffix.status).toBe(206)
    expect(suffix.headers.get('content-range')).toBe(`bytes 7-9/${video.length}`)
    expect(Buffer.from(await suffix.arrayBuffer())).toEqual(video.subarray(7))

    const invalid = await get('bytes=20-30')
    expect(invalid.status).toBe(416)
    expect(invalid.headers.get('content-range')).toBe(`bytes */${video.length}`)
    await invalid.arrayBuffer()
    expect((await get('bytes=-0')).status).toBe(416)
  })
})

describe('agent attachments', () => {
  async function liveRun(w: Awaited<ReturnType<typeof world>>, status = 'running') {
    const [trigger] = await t.db
      .insert(messages)
      .values({ groupId: w.g.id, kind: 'user', authorUserId: w.wang.id, body: '@小王的 Claude 发图' })
      .returning()
    return (
      await t.db
        .insert(runs)
        .values({
          groupId: w.g.id,
          botId: w.claude.id,
          triggerMessageId: trigger!.id,
          originUserId: w.wang.id,
          status,
        })
        .returning()
    )[0]!
  }

  async function sendAgentFiles(
    runId: string,
    token: string,
    files: { name: string; data: Buffer; type?: string }[],
    text?: string,
  ) {
    const form = new FormData()
    if (text !== undefined) form.set('text', text)
    for (const file of files)
      form.append('files', new Blob([new Uint8Array(file.data)], { type: file.type }), file.name)
    const res = await fetch(t.url(`/api/daemon/runs/${runId}/attachments`), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: form,
    })
    return { status: res.status, body: (await res.json()) as MessageDto & { message?: string } }
  }

  it('posts a bot message with encrypted media attachments and broadcasts it', async () => {
    const w = await world()
    const run = await liveRun(w)
    const seen = events(t, w.li.id)
    const res = await sendAgentFiles(
      run.id,
      w.token,
      [
        { name: 'shot.png', data: PNG, type: 'image/png' },
        { name: 'demo.mp4', data: Buffer.from('movie'), type: 'video/mp4' },
      ],
      '生成的预览',
    )
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      kind: 'bot',
      authorId: w.claude.id,
      authorName: '小王的 Claude',
      body: '生成的预览',
      runId: run.id,
      attachments: [
        { name: 'shot.png', size: PNG.length, mime: 'image/png', messageId: res.body.id },
        { name: 'demo.mp4', size: 5, mime: 'video/mp4', messageId: res.body.id },
      ],
    })
    expect(seen).toEqual([{ t: 'message.new', message: res.body }])
    const stored = await t.db.select().from(attachments).where(eq(attachments.messageId, res.body.id))
    expect(stored).toHaveLength(2)
    expect(stored.every((a) => a.uploaderId === w.wang.id && a.groupId === w.g.id)).toBe(true)
    const raw = readFileSync(join(process.env.GONGGONG_DATA_DIR as string, stored[0]!.storageKey))
    expect(raw.includes('PNG')).toBe(false)

    const media = await fetch(t.url(`/api/attachments/${res.body.attachments[1]!.id}`), {
      headers: { cookie: w.cookies.li, range: 'bytes=1-3' },
    })
    expect(media.status).toBe(206)
    expect(await media.text()).toBe('ovi')
  })

  it('deduplicates same-name files sent by a bot in one message', async () => {
    const w = await world()
    const run = await liveRun(w)
    const img1 = Buffer.concat([PNG, Buffer.from('-one')])
    const img2 = Buffer.concat([PNG, Buffer.from('-two')])
    const res = await sendAgentFiles(
      run.id,
      w.token,
      [
        { name: 'shot.png', data: img1, type: 'image/png' },
        { name: 'shot.png', data: img2, type: 'image/png' },
      ],
      '两张同名图',
    )
    expect(res.status).toBe(200)
    expect(res.body.attachments.map((a) => a.name)).toEqual(['shot.png', 'shot-2.png'])
    const contents = await Promise.all(
      res.body.attachments.map(async (a) => {
        const r = await fetch(t.url(`/api/attachments/${a.id}`), { headers: { cookie: w.cookies.li } })
        return Buffer.from(await r.arrayBuffer())
      }),
    )
    expect(contents).toEqual([img1, img2])
  })

  it('refuses another machine, an ended run, empty text-only and oversized uploads', async () => {
    const w = await world()
    const run = await liveRun(w)
    const file = { name: 'shot.png', data: PNG, type: 'image/png' }
    const gone = { status: 404, body: { message: '运行不存在或已结束' } }
    expect(await sendAgentFiles(run.id, w.otherToken, [file])).toMatchObject(gone)
    expect(await sendAgentFiles((await liveRun(w, 'completed')).id, w.token, [file])).toMatchObject(gone)
    expect((await sendAgentFiles(run.id, w.token, [], '')).status).toBe(400)
    const big = await sendAgentFiles(run.id, w.token, [
      { name: 'big.mp4', data: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1), type: 'video/mp4' },
    ])
    expect(big).toMatchObject({ status: 400, body: { message: '单个附件不能超过 50 MB' } })
    expect(await t.db.select().from(attachments)).toHaveLength(0)
    expect(await t.db.select().from(messages).where(eq(messages.kind, 'bot'))).toHaveLength(0)
  })
})

describe('sending attachments', () => {
  it('binds my unbound uploads to the message, once', async () => {
    const w = await world()
    const a = (await upload(w.cookies.wang, w.g.id, 'shot.png', PNG)).body
    const b = (await upload(w.cookies.wang, w.g.id, 'spec.md', Buffer.from('# hi'), 'text/markdown')).body
    const res = await send(w.cookies.wang, w.g.id, { body: '', attachmentIds: [a.id, b.id] })
    expect(res.status).toBe(200)
    expect(res.body.attachments).toEqual([
      { ...a, messageId: res.body.id },
      { ...b, messageId: res.body.id },
    ])
    const [row] = await t.db.select().from(attachments).where(eq(attachments.id, a.id))
    expect(row?.messageId).toBe(res.body.id)
    const timeline = await client(t, w.cookies.li).get<{ messages: MessageDto[] }>(
      `/api/groups/${w.g.id}/timeline`,
    )
    expect(timeline.body.messages.at(-1)?.attachments).toHaveLength(2)

    expect((await send(w.cookies.wang, w.g.id, { body: 'again', attachmentIds: [a.id] })).status).toBe(400)
  })

  it('rejects uploads of someone else, of another group, unknown ids and more than 10', async () => {
    const w = await world()
    const lis = (await upload(w.cookies.li, w.g.id, 'a.png', PNG)).body
    expect((await send(w.cookies.wang, w.g.id, { body: 'x', attachmentIds: [lis.id] })).status).toBe(400)
    const mine = await t.seed.group({ createdBy: w.wang.id })
    const other = (await upload(w.cookies.wang, mine.id, 'b.png', PNG)).body
    expect((await send(w.cookies.wang, w.g.id, { body: 'x', attachmentIds: [other.id] })).status).toBe(400)
    expect((await send(w.cookies.wang, w.g.id, { body: 'x', attachmentIds: ['nope'] })).status).toBe(400)
    const ids = Array.from({ length: 11 }, () => lis.id)
    expect((await send(w.cookies.li, w.g.id, { body: 'x', attachmentIds: ids })).status).toBe(400)
    expect((await send(w.cookies.wang, w.g.id, { body: ' ' })).status).toBe(400)
    expect(await t.db.select().from(messages)).toHaveLength(0)
  })

  it('deduplicates same-name attachments within one message without overwriting', async () => {
    const w = await world()
    const png1 = Buffer.concat([PNG, Buffer.from('-111')])
    const png2 = Buffer.concat([PNG, Buffer.from('-222')])
    const png3 = Buffer.concat([PNG, Buffer.from('-33333')])
    const png4 = Buffer.concat([PNG, Buffer.from('-444')])
    const uploads = await Promise.all([
      upload(w.cookies.wang, w.g.id, 'image.png', png1),
      upload(w.cookies.wang, w.g.id, 'image.png', png2),
      upload(w.cookies.wang, w.g.id, 'image.png', png3),
      upload(w.cookies.wang, w.g.id, 'image.png', png4),
    ])
    const res = await send(w.cookies.wang, w.g.id, {
      body: '',
      attachmentIds: uploads.map((u) => u.body.id),
    })
    expect(res.status).toBe(200)
    expect(res.body.attachments.map((a) => a.name)).toEqual([
      'image.png',
      'image-2.png',
      'image-3.png',
      'image-4.png',
    ])

    const rows = await t.db.select().from(attachments).where(eq(attachments.messageId, res.body.id))
    expect(rows.map((r) => r.name).sort()).toEqual(['image-2.png', 'image-3.png', 'image-4.png', 'image.png'])

    const fetched = await Promise.all(
      res.body.attachments.map(async (a) => {
        const r = await fetch(t.url(`/api/attachments/${a.id}`), { headers: { cookie: w.cookies.li } })
        return {
          disposition: r.headers.get('content-disposition'),
          body: Buffer.from(await r.arrayBuffer()),
        }
      }),
    )
    expect(fetched).toEqual([
      { disposition: `inline; filename*=UTF-8''image.png`, body: png1 },
      { disposition: `inline; filename*=UTF-8''image-2.png`, body: png2 },
      { disposition: `inline; filename*=UTF-8''image-3.png`, body: png3 },
      { disposition: `inline; filename*=UTF-8''image-4.png`, body: png4 },
    ])

    // A separate message still keeps the base filename without carrying counters across messages.
    const nextMsgUpload = (await upload(w.cookies.wang, w.g.id, 'image.png', png1)).body
    const nextRes = await send(w.cookies.wang, w.g.id, { body: '', attachmentIds: [nextMsgUpload.id] })
    expect(nextRes.body.attachments.map((a) => a.name)).toEqual(['image.png'])

    // Pre-existing -2 name and case collisions are both avoided within one message.
    const mixed = await Promise.all([
      upload(w.cookies.wang, w.g.id, 'image-2.png', png1),
      upload(w.cookies.wang, w.g.id, 'Image.png', png2),
      upload(w.cookies.wang, w.g.id, 'image.png', png3),
    ])
    const mixedRes = await send(w.cookies.wang, w.g.id, {
      body: '',
      attachmentIds: mixed.map((u) => u.body.id),
    })
    expect(mixedRes.body.attachments.map((a) => a.name)).toEqual(['image-2.png', 'Image.png', 'image-3.png'])
  })
})

async function botReply(w: Awaited<ReturnType<typeof world>>, botId: string, body: string) {
  const [m] = await t.db
    .insert(messages)
    .values({ groupId: w.g.id, kind: 'bot', authorBotId: botId, body, meta: {} })
    .returning()
  return m!
}

describe('quotes', () => {
  it('quoting a bot reply only adds context; an @ triggers, and the quote rides along', async () => {
    const w = await world()
    const reply = await botReply(w, w.codex.id, '接口已改好\n细节见 diff')
    const quote = { kind: 'message' as const, id: reply.id }
    const plain = await send(w.cookies.li, w.g.id, { body: '帮看下', quote })
    expect(plain.body.mentions).toEqual([])
    expect(plain.body.quote).toEqual({
      kind: 'message',
      id: reply.id,
      who: '老李的 Codex',
      text: '接口已改好\n细节见 diff',
    })
    expect(await t.db.select().from(runs).where(eq(runs.triggerMessageId, plain.body.id))).toHaveLength(0)

    const at = await send(w.cookies.li, w.g.id, { body: '@小王的 Claude 帮看下', quote })
    expect(at.body.mentions).toEqual([w.claude.id])
    expect(at.body.quote).toEqual(plain.body.quote)
    expect(await t.db.select().from(runs).where(eq(runs.triggerMessageId, at.body.id))).toHaveLength(1)
  })

  it('quoting a run card only adds context; an @ triggers its bot once; quoting a human only adds context', async () => {
    const w = await world()
    const trigger = (await send(w.cookies.li, w.g.id, { body: '@老李的 Codex 改接口' })).body
    const [run] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, trigger.id))
    const plain = await send(w.cookies.li, w.g.id, { body: '继续', quote: { kind: 'run', id: run!.id } })
    expect(plain.body.mentions).toEqual([])
    expect(await t.db.select().from(runs).where(eq(runs.triggerMessageId, plain.body.id))).toHaveLength(0)
    const res = await send(w.cookies.li, w.g.id, {
      body: '@老李的 Codex 继续',
      quote: { kind: 'run', id: run!.id },
    })
    expect(res.body.mentions).toEqual([w.codex.id])
    expect(res.body.quote).toMatchObject({ kind: 'run', who: '老李的 Codex 的运行卡片' })

    const human = await send(w.cookies.wang, w.g.id, {
      body: '好的',
      quote: { kind: 'message', id: trigger.id },
    })
    expect(human.body.mentions).toEqual([])
    expect(human.body.quote).toMatchObject({ who: '李建国', text: '@老李的 Codex 改接口' })
    expect(await t.db.select().from(runs).where(eq(runs.triggerMessageId, human.body.id))).toHaveLength(0)
  })

  it('in a dm with a single bot a plain message still triggers it, quoted or not', async () => {
    const w = await world()
    const dm = await t.seed.group({ createdBy: w.wang.id, kind: 'dm', botIds: [w.codex.id] })
    const [reply] = await t.db
      .insert(messages)
      .values({ groupId: dm.id, kind: 'bot', authorBotId: w.codex.id, body: '已定位', meta: {} })
      .returning()
    const res = await send(w.cookies.wang, dm.id, {
      body: '怎么修',
      quote: { kind: 'message', id: reply!.id },
    })
    expect(res.body.mentions).toEqual([w.codex.id])
    expect(res.body.quote).toMatchObject({ who: '老李的 Codex', text: '已定位' })
  })

  it('refuses quotes from another group', async () => {
    const w = await world()
    const [foreign] = await t.db
      .insert(messages)
      .values({ groupId: w.g2.id, kind: 'user', authorUserId: w.outsider.id, body: '秘密', meta: {} })
      .returning()
    const res = await send(w.cookies.wang, w.g.id, { body: 'x', quote: { kind: 'message', id: foreign!.id } })
    expect(res.status).toBe(404)
  })
})

describe('run.start', () => {
  async function daemon(token: string) {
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
      }),
    )
    expect(await box.next()).toMatchObject({ t: 'welcome' })
    return { next: () => box.next<RunStart>(), ws }
  }

  it('carries the trigger attachments, the quote and the attachments of unmentioned context', async () => {
    const w = await world()
    const d = await daemon(w.token)
    const log = (await upload(w.cookies.li, w.g.id, 'ci.log', Buffer.from('ERROR'), 'text/plain')).body
    const ctx = (await send(w.cookies.li, w.g.id, { body: 'CI 挂了', attachmentIds: [log.id] })).body
    const reply = await botReply(w, w.codex.id, '已定位')
    const shot = (await upload(w.cookies.wang, w.g.id, 'shot.png', PNG)).body
    const trigger = (
      await send(w.cookies.wang, w.g.id, {
        body: '@小王的 Claude 看图',
        attachmentIds: [shot.id],
        quote: { kind: 'message', id: reply.id },
      })
    ).body
    const start = await d.next()
    expect(start.prompt.attachments).toEqual([{ ...shot, messageId: trigger.id }])
    expect(start.prompt.quote).toEqual({ author: '老李的 Codex', body: '已定位' })
    expect(start.prompt.context.find((c) => c.body === 'CI 挂了')?.attachments).toEqual([
      { ...log, messageId: ctx.id },
    ])
    d.ws.close()
  })
})
