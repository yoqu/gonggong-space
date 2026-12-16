import {
  type MessageDto,
  type PersonalTaskDto,
  PROTOCOL_VERSION,
  type RunStart,
  type ShareTaskRes,
  type TrashWorkDto,
  type WorkDto,
} from '@gonggong/protocol'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  artifactMembers,
  artifacts,
  messages,
  personalTasks,
  workMemberPermissions,
} from '../src/db/schema.js'
import { sanitizeForShare } from '../src/modules/personal/sanitize.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'
import { client, events } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

async function daemon(token: string) {
  const ws = t.ws('/ws/daemon')
  const box = inbox(ws)
  await box.opened
  ws.send(
    JSON.stringify({
      t: 'hello',
      protocol: PROTOCOL_VERSION,
      token,
      daemonVersion: '0.9.0',
      machine: { name: 'mbp', os: 'macos', arch: 'aarch64' },
      agents: [],
    }),
  )
  expect(await box.next()).toMatchObject({ t: 'welcome' })
  return { ws, box, send: (m: unknown) => ws.send(JSON.stringify(m)) }
}

describe('sanitizeForShare', () => {
  it('strips macOS/Unix paths with Chinese characters and spaces, ~/, file://, Windows, and UNC paths', () => {
    expect(sanitizeForShare('修改了 /Users/alice/中文 目录/secret/app.ts 的权限')).toBe(
      '修改了 <path> 的权限',
    )
    expect(sanitizeForShare('配置在 ~/我的 文档/keys/id_rsa 里面')).toBe('配置在 <path> 里面')
    expect(sanitizeForShare('打开 file:///Users/alice/中文 目录/secret/app.ts 查看')).toBe('打开 <path> 查看')
    expect(sanitizeForShare('Windows 文件 C:\\Users\\Alice\\中文 目录\\secret.txt 已更新')).toBe(
      'Windows 文件 <path> 已更新',
    )
    expect(sanitizeForShare('共享目录 \\\\fileserver\\team share\\机密 报告\\q4.docx')).toBe(
      '共享目录 <path>',
    )
    expect(sanitizeForShare('Windows 正斜杠 C:/Work/Example/report.txt 和 D:/中文 目录/secret 2.csv')).toBe(
      'Windows 正斜杠 <path> 和 <path>',
    )
    expect(sanitizeForShare('混合斜杠 C:\\Work/mix\\notes.md 与 file://C:/Work/report.txt')).toBe(
      '混合斜杠 <path> 与 <path>',
    )
    expect(sanitizeForShare('[报告](/Users/test/项目(归档)/secret.txt)')).toBe('[报告](<path>)')
    expect(sanitizeForShare('[报告](C:/Work/项目(归档)/report (1).txt)')).toBe('[报告](<path>)')
    expect(sanitizeForShare('[报告](file:///Users/test/项目(归档)/secret.txt)')).toBe('[报告](<path>)')
    expect(sanitizeForShare('Windows C:\\Program Files (x86)\\MyApp (Beta)\\app (1).exe 已更新')).toBe(
      'Windows <path> 已更新',
    )
    expect(sanitizeForShare('见（/Users/test/项目（归档）/secret.txt）与 (/Users/test/项目(归档))')).toBe(
      '见（<path>）与 (<path>)',
    )
    expect(sanitizeForShare('打开 /Users/test/report(1).txt 然后看 notes.md')).toBe(
      '打开 <path> 然后看 notes.md',
    )
    expect(
      sanitizeForShare(
        'paths: /home/u/a b/c.ts, /var/log/x.log, /private/tmp/y, /tmp/my dir/z.txt, /Volumes/Disk A/f, /opt/bin/x, /etc/hosts',
      ),
    ).toBe('paths: <path>, <path>, <path>, <path>, <path>, <path>, <path>')
  })

  it('preserves https URLs, mailto, and custom schemes while stripping paths before truncation', () => {
    expect(
      sanitizeForShare(
        '文档见 https://example.com/Users/alice/docs 和 http://localhost:3000/c:/a 和 /api/tasks/123',
      ),
    ).toBe('文档见 https://example.com/Users/alice/docs 和 http://localhost:3000/c:/a 和 /api/tasks/123')
    expect(sanitizeForShare('联系 mailto:user@example.com 或 x://foo/bar')).toBe(
      '联系 mailto:user@example.com 或 x://foo/bar',
    )
    expect(
      sanitizeForShare(
        '[链接](https://example.com/Users/alice/项目(归档)/docs) 和 http://localhost:3000/c:/a(1)',
      ),
    ).toBe('[链接](https://example.com/Users/alice/项目(归档)/docs) 和 http://localhost:3000/c:/a(1)')
    const longPath = `/Users/alice/中文 目录/${'very_long_segment_'.repeat(5)}secret.ts`
    const sanitized = sanitizeForShare(`prefix ${longPath} suffix`)
    expect(sanitized).toBe('prefix <path> suffix')
    expect(sanitized.slice(0, 20)).not.toContain('/Users')
  })
})

describe('POST /api/tasks/:id/share', () => {
  it('shares follow-up replies with neutral heading, sanitized paths, and no leakage of first prompt', async () => {
    const alice = await t.seed.user({ name: '爱丽丝' })
    const bob = await t.seed.user({ name: '鲍勃' })
    const { machine, token } = await t.seed.machine(alice.id)
    const bot = await t.seed.bot({ ownerId: alice.id, name: 'BotA', machineId: machine.id, binding: 'bound' })
    const collabGroup = await t.seed.group({ createdBy: alice.id, name: '研发群', memberIds: [bob.id] })
    const d = await daemon(token)
    const me = client(t, await t.seed.cookie(alice.id))
    const other = client(t, await t.seed.cookie(bob.id))
    const seen = events(t, alice.id)

    const task = await me.post<PersonalTaskDto>('/api/tasks', {
      botId: bot.id,
      body: '机密初始问题：排查老板薪资表 /Users/alice/中文 目录/salary/data.csv',
      clientId: 'share-task-1',
    })
    const run1 = await d.box.next<RunStart>()
    d.send({
      t: 'run.done',
      runId: run1.runId,
      outcome: 'completed',
      reply: '第一轮答复：/Users/alice/中文 目录/salary/data.csv 有重复行。',
      filesChanged: 0,
      usage: null,
      sessionId: 's1',
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await expect
      .poll(async () => {
        const [pt] = await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, task.body.id))
        return pt?.status
      })
      .toBe('completed')

    // Send follow-up prompt and get second bot reply
    await me.post(`/api/groups/${task.body.id}/messages`, {
      body: '给一个通用结论',
      clientId: 'share-followup-1',
    })
    const run2 = await d.box.next<RunStart>()
    d.send({
      t: 'run.done',
      runId: run2.runId,
      outcome: 'completed',
      reply: '已清理 ~/中文 目录/report.csv 和 C:\\Users\\Alice\\out.txt 的异常记录。',
      filesChanged: 0,
      usage: null,
      sessionId: 's1',
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await expect
      .poll(async () => {
        const rows = await t.db
          .select()
          .from(messages)
          .where(and(eq(messages.groupId, task.body.id), eq(messages.kind, 'bot')))
        return rows.length
      })
      .toBe(2)

    const botReplies = await t.db
      .select()
      .from(messages)
      .where(and(eq(messages.groupId, task.body.id), eq(messages.kind, 'bot')))
    const firstReply = botReplies[0]!
    const secondReply = botReplies[1]!

    // First reply of an untitled (titleLocked: false) task must also use neutral heading and not leak prompt
    const sharedFirstUnlocked = await me.post<ShareTaskRes>(`/api/tasks/${task.body.id}/share`, {
      targetGroupId: collabGroup.id,
      mode: 'reply',
      messageId: firstReply.id,
    })
    expect(sharedFirstUnlocked.status).toBe(200)
    const [postedFirst] = await t.db
      .select()
      .from(messages)
      .where(eq(messages.id, sharedFirstUnlocked.body.messageId))
    expect(postedFirst?.body).toContain('「对话回复摘要」')
    expect(postedFirst?.body).not.toContain('**')
    expect(postedFirst?.body).not.toContain('机密初始问题')
    expect(postedFirst?.body).not.toContain('/Users/alice')

    // Non-owner cannot share Alice's task
    const forbidden = await other.post(`/api/tasks/${task.body.id}/share`, {
      targetGroupId: collabGroup.id,
      mode: 'reply',
      messageId: secondReply.id,
    })
    expect(forbidden.status).toBe(404)

    // Cannot share into another personal task
    const task2 = await me.post<PersonalTaskDto>('/api/tasks', {
      botId: bot.id,
      body: '',
      clientId: 'share-task-2',
    })
    const badTarget = await me.post(`/api/tasks/${task.body.id}/share`, {
      targetGroupId: task2.body.id,
      mode: 'reply',
      messageId: secondReply.id,
    })
    expect(badTarget.status).toBe(400)

    seen.length = 0
    const shared = await me.post<ShareTaskRes>(`/api/tasks/${task.body.id}/share`, {
      targetGroupId: collabGroup.id,
      mode: 'reply',
      messageId: secondReply.id,
      note: '参考文件在 file:///Users/alice/中文 目录/notes.md',
    })
    expect(shared.status).toBe(200)
    expect(shared.body.targetGroupId).toBe(collabGroup.id)

    const [posted] = await t.db.select().from(messages).where(eq(messages.id, shared.body.messageId))
    expect(posted?.groupId).toBe(collabGroup.id)
    expect(posted?.body).toContain('「对话回复摘要」')
    expect(posted?.body).not.toContain('**')
    expect(posted?.body).not.toContain('机密初始问题')
    expect(posted?.body).not.toContain('老板薪资表')
    expect(posted?.body).not.toContain('/Users/alice')
    expect(posted?.body).not.toContain('~/中文 目录')
    expect(posted?.body).not.toContain('C:\\Users\\Alice')
    expect(posted?.body).toContain('<path>')

    // Updated lastSharedAt and pushed personal.taskUpdated
    const [ptAfter] = await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, task.body.id))
    expect(ptAfter?.lastSharedAt).not.toBeNull()
    expect(
      seen.some(
        (e) => e.t === 'personal.taskUpdated' && e.task.id === task.body.id && e.task.lastSharedAt !== null,
      ),
    ).toBe(true)
  })

  it('shares a task artifact by granting view access to target group members without exposing private chat', async () => {
    const alice = await t.seed.user({ name: '爱丽丝' })
    const bob = await t.seed.user({ name: '鲍勃' })
    const { machine } = await t.seed.machine(alice.id)
    const bot = await t.seed.bot({ ownerId: alice.id, name: 'BotA', machineId: machine.id, binding: 'bound' })
    const collabGroup = await t.seed.group({ createdBy: alice.id, name: '评审群', memberIds: [bob.id] })
    const me = client(t, await t.seed.cookie(alice.id))
    const other = client(t, await t.seed.cookie(bob.id))

    const task = await me.post<PersonalTaskDto>('/api/tasks', {
      botId: bot.id,
      title: '私有任务标题：/Users/alice/中文 目录/secret',
      body: '私有对话内容不应泄漏给评审群',
      clientId: 'share-art-1',
    })
    const [art] = await t.db
      .insert(artifacts)
      .values({
        groupId: task.body.id,
        botId: bot.id,
        title: '登录原型 /Users/alice/中文 目录/spec.md C:/Work/Example/report.txt',
        dir: 'design/login-proto',
        kind: 'prototype',
        visibility: 'private',
        createdBy: alice.id,
      })
      .returning()

    const shared = await me.post<ShareTaskRes>(`/api/tasks/${task.body.id}/share`, {
      targetGroupId: collabGroup.id,
      mode: 'artifact',
      artifactId: art!.id,
      note: '请评审 /Users/alice/中文 目录/spec.md 对应原型',
    })
    expect(shared.status).toBe(200)
    expect(shared.body.targetGroupId).toBe(collabGroup.id)

    // Bob now has explicit 'view' access on the artifact, while artifact stays private (not team-wide)
    const [aAfter] = await t.db.select().from(artifacts).where(eq(artifacts.id, art!.id))
    expect(aAfter?.visibility).toBe('private')
    const [grant] = await t.db
      .select()
      .from(artifactMembers)
      .where(and(eq(artifactMembers.artifactId, art!.id), eq(artifactMembers.userId, bob.id)))
    expect(grant?.role).toBe('view')

    // Bob can view the artifact (with masked groupTitle and sanitized title!), CANNOT view the private task timeline or open artifact AI chat
    const rawArtTitle = '登录原型 /Users/alice/中文 目录/spec.md C:/Work/Example/report.txt'
    const sanitizedArtTitle = '登录原型 <path> <path>'
    const bobView = await other.get<{ title: string; groupTitle: string }>(`/api/artifacts/${art!.id}`)
    expect(bobView.status).toBe(200)
    expect(bobView.body.groupTitle).toBe('')
    expect(bobView.body.title).toBe(sanitizedArtTitle)
    const aliceView = await me.get<{ title: string; groupTitle: string }>(`/api/artifacts/${art!.id}`)
    expect(aliceView.status).toBe(200)
    expect(aliceView.body.groupTitle).toContain('私有任务标题')
    expect(aliceView.body.title).toBe(rawArtTitle)

    // /api/works keeps owner's raw title while sanitizing title for non-member viewer
    const bobWorks = await other.get<WorkDto[]>('/api/works')
    expect(bobWorks.status).toBe(200)
    expect(bobWorks.body.find((w) => w.id === art!.id)).toMatchObject({
      groupTitle: '',
      title: sanitizedArtTitle,
    })
    const aliceWorks = await me.get<WorkDto[]>('/api/works')
    expect(aliceWorks.body.find((w) => w.id === art!.id)?.title).toBe(rawArtTitle)

    expect((await other.post(`/api/artifacts/${art!.id}/chat`, {})).status).toBe(403)

    // /api/works/trash also masks groupTitle and sanitizes title for non-member work admin
    await t.db
      .insert(workMemberPermissions)
      .values({ userId: bob.id, role: 'admin', allowedTypes: ['prototype', 'slides', 'site', 'other'] })
    const [archivedArt] = await t.db
      .insert(artifacts)
      .values({
        groupId: task.body.id,
        botId: bot.id,
        title: '归档原型 /Users/alice/secret/v1',
        dir: 'design/archived-proto',
        kind: 'prototype',
        visibility: 'private',
        createdBy: alice.id,
        archivedAt: new Date(),
        archivedBy: alice.id,
      })
      .returning()
    const bobTrash = await other.get<TrashWorkDto[]>('/api/works/trash')
    expect(bobTrash.status).toBe(200)
    expect(bobTrash.body.find((w) => w.id === archivedArt!.id)).toMatchObject({
      groupTitle: '',
      title: '归档原型 <path>',
    })

    expect((await other.get(`/api/groups/${task.body.id}/timeline`)).status).toBe(404)
    expect((await other.post(`/api/artifacts/${art!.id}/chat`, {})).status).toBe(403)
    expect((await other.post(`/api/artifacts/${art!.id}/agent-send`, { text: '外部越权指令' })).status).toBe(
      403,
    )

    // Target group received the artifact card message and sanitized card.title/note without leaking private paths or task chat
    const targetMsgs = await other.get<{ messages: MessageDto[] }>(`/api/groups/${collabGroup.id}/timeline`)
    const combined = targetMsgs.body.messages.map((m) => m.body).join('\n')
    expect(combined).toContain('登录原型 <path> <path>')
    expect(combined).not.toContain('私有对话内容')
    expect(combined).not.toContain('/Users/alice')
    expect(combined).not.toContain('C:/Work/Example/report.txt')
    const sharedEvent = targetMsgs.body.messages.find((m) => m.id === shared.body.messageId)
    expect(sharedEvent?.card?.type).toBe('artifact')
    if (sharedEvent?.card?.type === 'artifact') {
      expect(sharedEvent.card.title).toBe('登录原型 <path> <path>')
      expect(sharedEvent.card.title).not.toContain('/Users/alice')
      expect(sharedEvent.card.title).not.toContain('C:/Work/Example/report.txt')
    }
  })
})
