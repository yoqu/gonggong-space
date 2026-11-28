import {
  type MessageDto,
  PROTOCOL_VERSION,
  type Question,
  type QuestionSetDto,
  type RunDto,
  type ServerToDaemon,
  type WebEvent,
} from '@gonggong/protocol'
import { asc, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  attachments,
  auditLogs,
  groupMembers,
  groups,
  messages,
  notifications,
  questionSets,
  runs,
} from '../src/db/schema.js'
import { expireQuestions, voidQuestions } from '../src/modules/questions/service.js'
import { listRuns } from '../src/modules/runs/dto.js'
import { triggerRuns } from '../src/modules/runs/trigger.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'
import { client } from './support/http.js'

let t: TestApp
let clock: Date
beforeEach(async () => {
  clock = new Date('2026-09-23T10:00:00Z')
  t = await createTestApp({ now: () => clock })
})
afterEach(() => t.close())

async function daemon(token: string, activeRuns: string[] = []) {
  const ws = t.ws('/ws/daemon')
  const box = inbox(ws)
  await box.opened
  const send = (m: unknown) => ws.send(JSON.stringify(m))
  send({
    t: 'hello',
    protocol: PROTOCOL_VERSION,
    token,
    daemonVersion: '0.1.0',
    machine: { name: 'mbp', os: 'macos', arch: 'aarch64' },
    agents: [],
    activeRuns,
  })
  expect(await box.next()).toMatchObject({ t: 'welcome' })
  return { send, next: () => box.next<ServerToDaemon>(), close: () => ws.close() }
}

function watch(userId: string) {
  const seen: WebEvent[] = []
  const waiters: { pred: (e: WebEvent) => boolean; resolve: (e: WebEvent) => void }[] = []
  t.ctx.bus.attach(userId, (e) => {
    seen.push(e)
    for (const w of [...waiters])
      if (w.pred(e)) {
        waiters.splice(waiters.indexOf(w), 1)
        w.resolve(e)
      }
  })
  return {
    seen,
    run: (pred: (r: RunDto) => boolean) =>
      new Promise<RunDto>((resolve) => {
        const match = (e: WebEvent) => e.t === 'run.updated' && pred(e.run)
        const hit = seen.find(match)
        if (hit?.t === 'run.updated') return resolve(hit.run)
        waiters.push({ pred: match, resolve: (e) => e.t === 'run.updated' && resolve(e.run) })
      }),
  }
}

const QUESTIONS: Question[] = [
  { id: 'q1', type: 'single', title: '用哪种语言？', options: ['Python', 'Go'], recommended: 0 },
  {
    id: 'q2',
    type: 'multi',
    title: '覆盖哪些渠道？',
    options: ['微信', '支付宝', '银联'],
    recommended: null,
  },
  { id: 'q3', type: 'yesno', title: '允许改 fixture 吗？', options: ['是', '否'], recommended: 0 },
  { id: 'q4', type: 'text', title: '还有什么要注意？', options: [], recommended: null },
]
const ANSWERS = [
  { questionId: 'q1', choices: [1], text: null },
  { questionId: 'q2', choices: [0, 2], text: '云闪付' },
  { questionId: 'q3', choices: [1], text: null },
  { questionId: 'q4', choices: [], text: '注意幂等' },
]

const DONE = {
  t: 'run.done',
  outcome: 'completed',
  reply: '',
  filesChanged: 0,
  usage: null,
  sessionId: null,
  newSessionReason: null,
  error: null,
  git: null,
  patch: null,
  appendsApplied: 0,
}

async function world() {
  const owner = await t.seed.user({ name: '王磊' })
  const viewer = await t.seed.user({ name: '陈晨' })
  const trigger = await t.seed.user({ name: '赵敏' })
  const { machine, token } = await t.seed.machine(owner.id)
  const bot = await t.seed.bot({ ownerId: owner.id, name: '小王的 Claude', machineId: machine.id })
  const group = await t.seed.group({
    createdBy: viewer.id,
    memberIds: [owner.id, trigger.id],
    botIds: [bot.id],
  })
  const d = await daemon(token)
  const viewerWeb = watch(viewer.id)
  /** Triggers a run by 赵敏; resolves once it is running. */
  const start = async (threadRootId?: string) => {
    const [m] = await t.db
      .insert(messages)
      .values({
        groupId: group.id,
        kind: 'user',
        authorUserId: trigger.id,
        body: '@小王的 Claude 写个脚本',
        meta: { mentions: [bot.id] },
        threadRootId,
      })
      .returning()
    await triggerRuns(t.ctx, m!)
    const msg = await d.next()
    if (msg.t !== 'run.start') throw new Error(`unexpected ${msg.t}`)
    return msg.runId
  }
  /** Has the daemon ask; resolves with the pending question card. */
  const ask = async (runId: string, requestId = 'r/q1', questions = QUESTIONS) => {
    const n = (await t.db.select().from(questionSets).where(eq(questionSets.runId, runId))).length + 1
    d.send({ t: 'question.ask', runId, requestId, questions })
    const run = await viewerWeb.run((r) => r.id === runId && r.questions.length === n)
    return run.questions.at(-1)!
  }
  const owners = client(t, await t.seed.cookie(owner.id))
  const viewers = client(t, await t.seed.cookie(viewer.id))
  const triggers = client(t, await t.seed.cookie(trigger.id))
  const answer = (
    c: typeof owners,
    q: QuestionSetDto,
    answers: unknown = ANSWERS,
    attachmentIds: string[] = [],
  ) =>
    c.post<QuestionSetDto & { error?: string }>(`/api/runs/${q.runId}/questions/${q.id}/answers`, {
      answers,
      attachmentIds,
    })
  const audit = () => t.db.select().from(auditLogs).orderBy(asc(auditLogs.id))
  const run = async (id: string) => (await t.db.select().from(runs).where(eq(runs.id, id)))[0]!
  return {
    owner,
    viewer,
    trigger,
    machine,
    token,
    bot,
    group,
    d,
    viewerWeb,
    start,
    ask,
    owners,
    viewers,
    triggers,
    answer,
    audit,
    run,
  }
}

describe('questions', () => {
  it('stores the card, awaits the answer and notifies the trigger user and the bot owner', async () => {
    const w = await world()
    const runId = await w.start()
    const q = await w.ask(runId)
    expect(q).toMatchObject({
      runId,
      questions: QUESTIONS,
      status: 'pending',
      answers: null,
      answeredBy: null,
      expiresAt: new Date(clock.getTime() + 30 * 60_000).toISOString(),
    })
    expect(await w.run(runId)).toMatchObject({ status: 'awaiting_answer', step: '等待回答：4 个问题' })
    // Notified right after the card is stored and pushed.
    const notes = await vi.waitFor(async () => {
      const rows = await t.db.select().from(notifications).orderBy(asc(notifications.createdAt))
      if (rows.length < 2) throw new Error('not yet')
      return rows
    })
    expect(notes.map((n) => [n.userId, n.type]).sort()).toEqual(
      [
        [w.owner.id, 'question'],
        [w.trigger.id, 'question'],
      ].sort(),
    )
    expect(notes[0]?.payload).toMatchObject({
      groupId: w.group.id,
      runId,
      questionSetId: q.id,
      botName: '小王的 Claude',
      count: 4,
      title: '用哪种语言？',
    })
    const [listed] = await listRuns(t.ctx, w.group.id)
    expect(listed?.questions.map((x) => x.id)).toEqual([q.id])
  })

  it('lets only the trigger user or the bot owner answer, once, with valid answers', async () => {
    const w = await world()
    const runId = await w.start()
    const q = await w.ask(runId)
    expect((await w.answer(w.viewers, q)).status).toBe(403)
    // Invalid answers: unknown question, two choices for a single, out of range, missing, text on yes/no.
    const bad = [
      [...ANSWERS, { questionId: 'q9', choices: [0], text: null }],
      [{ ...ANSWERS[0], choices: [0, 1] }, ...ANSWERS.slice(1)],
      [{ ...ANSWERS[0], choices: [2] }, ...ANSWERS.slice(1)],
      ANSWERS.slice(1),
      [...ANSWERS.slice(0, 2), { ...ANSWERS[2], text: '都行' }, ANSWERS[3]],
    ]
    for (const answers of bad) expect((await w.answer(w.triggers, q, answers)).status).toBe(400)

    const ok = await w.answer(w.triggers, q)
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({
      status: 'answered',
      answers: ANSWERS,
      answeredBy: w.trigger.id,
      answeredByName: '赵敏',
    })
    expect(await w.d.next()).toEqual({
      t: 'question.answer',
      runId,
      requestId: 'r/q1',
      answers: ANSWERS,
      attachments: [],
      answeredBy: '赵敏',
    })
    const back = await w.viewerWeb.run((r) => r.id === runId && r.questions[0]?.status === 'answered')
    expect(back.status).toBe('running')
    expect((await w.answer(w.owners, q)).status).toBe(409)

    // The bot owner may answer too.
    const second = await w.ask(runId, 'r/q2')
    expect((await w.answer(w.owners, second)).body).toMatchObject({ answeredByName: '王磊' })
    expect(await w.audit()).toMatchObject([
      {
        category: 'question',
        action: 'answered',
        actorUserId: w.trigger.id,
        groupId: w.group.id,
        detail: { runId, questionSetId: q.id, answers: ANSWERS },
      },
      { category: 'question', action: 'answered', actorUserId: w.owner.id },
    ])
  })

  it('a confirmation without 「其他」 takes one listed option only, never the free text it would drop', async () => {
    const w = await world()
    const runId = await w.start()
    const confirm = {
      id: 'q1',
      type: 'single' as const,
      title: '现在就改吗？',
      options: ['现在就改', '等运行结束再改'],
      recommended: 1,
      noOther: true,
    }
    const q = await w.ask(runId, 'r/c1', [confirm])
    expect(q.questions).toEqual([confirm])
    const textOnly = [{ questionId: 'q1', choices: [], text: '先等等' }]
    expect((await w.answer(w.triggers, q, textOnly)).status).toBe(400)
    const withText = [{ questionId: 'q1', choices: [1], text: '先等等' }]
    expect((await w.answer(w.triggers, q, withText)).status).toBe(400)
    const choice = [{ questionId: 'q1', choices: [1], text: null }]
    const [file] = await t.db
      .insert(attachments)
      .values({
        uploaderId: w.trigger.id,
        groupId: w.group.id,
        name: 'a.png',
        size: 1,
        mime: 'image/png',
        storageKey: 'x',
      })
      .returning()
    expect((await w.answer(w.triggers, q, choice, [file!.id])).status).toBe(400)
    const ok = await w.answer(w.triggers, q, [{ questionId: 'q1', choices: [1], text: null }])
    expect(ok.status).toBe(200)
  })

  it('lets the group members a question @s answer too and notifies them; others still may not', async () => {
    const w = await world()
    await t.seed.user({ name: '韩梅梅' })
    const other = await t.seed.user({ name: '李雷' })
    await t.db.insert(groupMembers).values({ groupId: w.group.id, userId: other.id })
    const runId = await w.start()
    const asked: Question[] = [
      { ...QUESTIONS[0]!, title: '@陈晨 用哪种语言？@韩梅梅 也看看' },
      ...QUESTIONS.slice(1),
    ]
    const q = await w.ask(runId, 'r/q1', asked)
    expect(q.assigneeIds).toEqual([w.viewer.id])
    const notes = await vi.waitFor(async () => {
      const rows = await t.db.select().from(notifications)
      if (rows.length < 3) throw new Error('not yet')
      return rows
    })
    expect(notes.map((n) => n.userId).sort()).toEqual([w.owner.id, w.trigger.id, w.viewer.id].sort())

    expect((await w.answer(client(t, await t.seed.cookie(other.id)), q)).status).toBe(403)
    expect((await w.answer(w.viewers, q)).body).toMatchObject({ status: 'answered', answeredByName: '陈晨' })
    expect((await w.answer(w.triggers, q)).status).toBe(409)
    const rows = await t.db.select().from(notifications)
    expect(rows.every((n) => n.resolvedAt)).toBe(true)

    // Without an @, the card has no assignees.
    expect((await w.ask(runId, 'r/q2')).assigneeIds).toEqual([])
  })

  it('lets the chain initiator answer a relay hop', async () => {
    const w = await world()
    const runId = await w.start()
    await t.db.update(runs).set({ triggerUserId: null, hop: 2 }).where(eq(runs.id, runId))
    const q = await w.ask(runId)
    expect((await w.answer(w.triggers, q)).status).toBe(200)
  })

  it("binds the answerer's own uploads to the answer and forwards them", async () => {
    const w = await world()
    const runId = await w.start()
    const q = await w.ask(runId)
    const upload = async (uploaderId: string, groupId = w.group.id) =>
      (
        await t.db
          .insert(attachments)
          .values({ uploaderId, groupId, name: 'shot.png', size: 3, mime: 'image/png', storageKey: 'k' })
          .returning()
      )[0]!
    const others = await upload(w.owner.id)
    expect((await w.answer(w.triggers, q, ANSWERS, [others.id])).status).toBe(400)
    const mine = await upload(w.trigger.id)
    const res = await w.answer(w.triggers, q, ANSWERS, [mine.id])
    expect(res.body.attachments).toEqual([
      { id: mine.id, name: 'shot.png', size: 3, mime: 'image/png', messageId: q.id },
    ])
    expect(await w.d.next()).toMatchObject({ t: 'question.answer', attachments: res.body.attachments })
    const [bound] = await t.db.select().from(attachments).where(eq(attachments.id, mine.id))
    expect(bound?.messageId).toBe(q.id)
  })

  it('times out after the group approval timeout and tells the agent to go on', async () => {
    const w = await world()
    await t.db
      .update(groups)
      .set({ params: { approvalTimeoutMin: 1 } })
      .where(eq(groups.id, w.group.id))
    const runId = await w.start()
    const q = await w.ask(runId)
    expect(q.expiresAt).toBe(new Date(clock.getTime() + 60_000).toISOString())
    clock = new Date(clock.getTime() + 30_000)
    await expireQuestions(t.ctx)
    expect((await w.run(runId)).status).toBe('awaiting_answer')

    clock = new Date(clock.getTime() + 31_000)
    await expireQuestions(t.ctx)
    expect(await w.d.next()).toEqual({
      t: 'question.answer',
      runId,
      requestId: 'r/q1',
      answers: null,
      attachments: [],
      answeredBy: null,
    })
    const back = await w.viewerWeb.run((r) => r.id === runId && r.questions[0]?.status === 'expired')
    expect(back.status).toBe('running')
    expect(back.step).toBe('无人回答，Agent 按推荐项继续')
    expect((await w.answer(w.triggers, q)).status).toBe(409)
    expect(await w.audit()).toMatchObject([{ category: 'question', action: 'expired', actorUserId: null }])
  })

  it('voids pending cards when the run ends or is stopped', async () => {
    const w = await world()
    const runId = await w.start()
    await w.ask(runId)
    w.d.send({ ...DONE, runId })
    const ended = await w.viewerWeb.run((r) => r.id === runId && r.status === 'completed')
    expect(ended.questions[0]).toMatchObject({ status: 'void' })

    const second = await w.start()
    const q = await w.ask(second, 'r/q2')
    await voidQuestions(t.ctx, second)
    const stopped = await w.viewerWeb.run((r) => r.id === second && r.questions[0]?.status === 'void')
    expect(stopped.status).toBe('running')
    expect((await w.answer(w.triggers, q)).status).toBe(409)
    expect((await w.audit()).map((a) => [a.category, a.action])).toEqual([
      ['question', 'void'],
      ['question', 'void'],
    ])
  })

  it('voids only the card the daemon withdraws, and only for its own live runs', async () => {
    const w = await world()
    const runId = await w.start()
    await w.ask(runId, 'r/q1')
    await w.ask(runId, 'r/dir1')
    const byRequest = async (requestId: string) =>
      (await t.db.select().from(questionSets).where(eq(questionSets.requestId, requestId)))[0]!
    const [kept, gone] = [await byRequest('r/q1'), await byRequest('r/dir1')]
    w.d.send({ t: 'question.withdraw', runId, requestId: 'r/dir1' })
    const statusOf = (r: RunDto, id: string) => r.questions.find((q) => q.id === id)?.status
    const back = await w.viewerWeb.run((r) => r.id === runId && statusOf(r, gone.id) === 'void')
    expect(statusOf(back, kept.id)).toBe('pending')
    expect(back.status).toBe('awaiting_answer')
    expect((await w.answer(w.triggers, { ...back.questions[0]!, id: gone.id })).status).toBe(409)

    w.d.send({ t: 'question.withdraw', runId, requestId: 'r/q1' })
    await w.viewerWeb.run((r) => r.id === runId && statusOf(r, kept.id) === 'void' && r.status === 'running')
  })

  it('marks the question notifications of both recipients handled once answered or voided', async () => {
    const w = await world()
    const notesOf = (id: string) =>
      vi.waitFor(async () => {
        const rows = (await t.db.select().from(notifications)).filter(
          (r) => (r.payload as { questionSetId: string }).questionSetId === id,
        )
        if (rows.length < 2) throw new Error('not yet')
        return rows
      })
    const runId = await w.start()
    const q = await w.ask(runId)
    await notesOf(q.id)
    await w.answer(w.triggers, q)
    expect((await notesOf(q.id)).map((n) => [n.resolvedAt, n.readAt])).toEqual([
      [clock, clock],
      [clock, clock],
    ])

    const second = await w.ask(runId, 'r/q2')
    await notesOf(second.id)
    await voidQuestions(t.ctx, runId)
    expect((await notesOf(second.id)).every((n) => n.resolvedAt)).toBe(true)
  })

  it('ignores asks for runs that are not live on the reporting machine', async () => {
    const w = await world()
    const runId = await w.start()
    await t.db.update(runs).set({ status: 'completed' }).where(eq(runs.id, runId))
    w.d.send({ t: 'question.ask', runId, requestId: 'late', questions: QUESTIONS })
    w.d.send({ t: 'heartbeat' })
    await new Promise((r) => setTimeout(r, 100))
    const [listed] = await listRuns(t.ctx, w.group.id)
    expect(listed?.questions).toEqual([])
  })
})

describe('interrupt and append', () => {
  const send = (c: ReturnType<typeof client>, groupId: string, body: string, appendTo: string | null) =>
    c.post<MessageDto & { error?: string }>(`/api/groups/${groupId}/messages`, {
      body,
      clientId: crypto.randomUUID(),
      appendTo,
    })

  it('sends the message into the running run instead of starting a new one', async () => {
    const w = await world()
    const runId = await w.start()
    await t.db.update(runs).set({ status: 'running' }).where(eq(runs.id, runId))
    expect((await send(w.viewers, w.group.id, '别等了', runId)).status).toBe(403)

    const q = await w.ask(runId)
    const res = await send(w.triggers, w.group.id, '@小王的 Claude 不要等了，直接回复 appended', runId)
    expect(res.status).toBe(200)
    expect(res.body.body).toBe('@小王的 Claude 不要等了，直接回复 appended')
    expect(await w.d.next()).toEqual({
      t: 'run.append',
      runId,
      text: '@小王的 Claude 不要等了，直接回复 appended',
      from: '赵敏',
      attachments: [],
    })
    // Still one run; the question it was waiting on is withdrawn.
    const back = await w.viewerWeb.run((r) => r.id === runId && r.questions[0]?.status === 'void')
    expect(back.status).toBe('running')
    expect(await t.db.select().from(runs)).toHaveLength(1)
    expect((await w.answer(w.triggers, q)).status).toBe(409)

    // The owner may append as well; a finished run cannot be appended to.
    expect((await send(w.owners, w.group.id, '再补一句', runId)).status).toBe(200)
    w.d.send({ ...DONE, runId, appendsApplied: 2 })
    await w.viewerWeb.run((r) => r.id === runId && r.status === 'completed')
    expect((await send(w.triggers, w.group.id, '太晚了', runId)).status).toBe(409)
    expect((await send(w.triggers, w.group.id, '不存在', crypto.randomUUID())).status).toBe(404)
    expect(await t.db.select().from(runs)).toHaveLength(1)
  })

  it('queues an append the agent never received as a new run of the same bot (spec §8.9 fallback)', async () => {
    const w = await world()
    const runId = await w.start()
    await t.db.update(runs).set({ status: 'running' }).where(eq(runs.id, runId))
    expect((await send(w.triggers, w.group.id, '顺便补个单测', runId)).status).toBe(200)
    await w.d.next()
    w.d.send({ ...DONE, runId, appendsApplied: 0 })
    await w.viewerWeb.run((r) => r.id !== runId)
    const all = await t.db.select().from(runs)
    expect(all).toHaveLength(2)
    const next = all.find((r) => r.id !== runId)!
    expect(next).toMatchObject({ botId: all[0]!.botId, triggerUserId: all[0]!.triggerUserId })
  })

  it('keeps an append to a thread run in that thread, its fallback run too', async () => {
    const w = await world()
    const [root] = await t.db
      .insert(messages)
      .values({ groupId: w.group.id, kind: 'user', authorUserId: w.trigger.id, body: '话题根', meta: {} })
      .returning()
    const runId = await w.start(root!.id)
    await t.db.update(runs).set({ status: 'running' }).where(eq(runs.id, runId))
    const other = crypto.randomUUID()
    const wrong = await w.triggers.post<{ error?: string }>(`/api/groups/${w.group.id}/messages`, {
      body: '发错地方',
      clientId: crypto.randomUUID(),
      appendTo: runId,
      threadRootId: other,
    })
    expect(wrong.status).toBe(400)

    const res = await send(w.triggers, w.group.id, '顺便补个单测', runId)
    expect(res.status).toBe(200)
    expect(res.body.threadRootId).toBe(root!.id)
    const thread = w.viewerWeb.seen.find((e) => e.t === 'thread.updated' && e.rootId === root!.id)
    expect(thread).toMatchObject({ thread: { replyCount: 2 } })
    await w.d.next()
    w.d.send({ ...DONE, runId, appendsApplied: 0 })
    const next = await w.viewerWeb.run((r) => r.id !== runId)
    expect((await w.run(next.id)).threadRootId).toBe(root!.id)
  })

  it('does not requeue appends of a stopped run', async () => {
    const w = await world()
    const runId = await w.start()
    await t.db.update(runs).set({ status: 'running' }).where(eq(runs.id, runId))
    expect((await send(w.triggers, w.group.id, '顺便补个单测', runId)).status).toBe(200)
    await w.d.next()
    await t.db.update(runs).set({ stoppedBy: w.owner.id }).where(eq(runs.id, runId))
    w.d.send({ ...DONE, runId, outcome: 'interrupted', appendsApplied: 0 })
    await w.viewerWeb.run((r) => r.id === runId && r.status === 'interrupted')
    expect(await t.db.select().from(runs)).toHaveLength(1)
  })

  it('updates step when answered online and replays missed answers on daemon reconnect', async () => {
    const w = await world()
    const runId = await w.start()
    const q1 = await w.ask(runId, 'r/q1')
    expect((await w.answer(w.triggers, q1)).status).toBe(200)
    expect(await w.d.next()).toMatchObject({ t: 'question.answer', runId, requestId: 'r/q1' })
    expect(await w.run(runId)).toMatchObject({ status: 'running', step: '赵敏 已回答' })

    // Second question card answered with an attachment while the daemon is disconnected.
    const q2 = await w.ask(runId, 'r/q2')
    const [file] = await t.db
      .insert(attachments)
      .values({
        uploaderId: w.trigger.id,
        groupId: w.group.id,
        name: 'spec.md',
        size: 42,
        mime: 'text/markdown',
        storageKey: 'spec.md',
      })
      .returning()
    w.d.close()
    await vi.waitFor(() => expect(t.ctx.hub.isOnline(w.machine.id)).toBe(false))

    expect((await w.answer(w.triggers, q2, ANSWERS, [file!.id])).status).toBe(200)
    expect(await w.run(runId)).toMatchObject({
      status: 'running',
      step: '已回答，等待 Bot 电脑重连后继续…',
    })

    const d2 = await daemon(w.token, [runId])
    expect(await d2.next()).toEqual({
      t: 'question.answer',
      runId,
      requestId: 'r/q1',
      answers: ANSWERS,
      attachments: [],
      answeredBy: '赵敏',
    })
    expect(await d2.next()).toEqual({
      t: 'question.answer',
      runId,
      requestId: 'r/q2',
      answers: ANSWERS,
      attachments: [{ id: file!.id, name: 'spec.md', size: 42, mime: 'text/markdown', messageId: q2.id }],
      answeredBy: '赵敏',
    })

    // A question card that expires while the daemon is offline also updates step and replays on reconnect.
    d2.send({ t: 'question.ask', runId, requestId: 'r/q3', questions: QUESTIONS })
    await w.viewerWeb.run((r) => r.id === runId && r.questions.length === 3)
    d2.close()
    await vi.waitFor(() => expect(t.ctx.hub.isOnline(w.machine.id)).toBe(false))
    clock = new Date(clock.getTime() + 31 * 60_000)
    await expireQuestions(t.ctx)
    expect(await w.run(runId)).toMatchObject({
      status: 'running',
      step: '提问超时，等待 Bot 电脑重连后继续…',
    })
    const d3 = await daemon(w.token, [runId])
    const replayed = [await d3.next(), await d3.next(), await d3.next()]
    expect(replayed).toContainEqual({
      t: 'question.answer',
      runId,
      requestId: 'r/q3',
      answers: null,
      attachments: [],
      answeredBy: null,
    })
  })
})
