import {
  type PersonalBootstrapDto,
  type PersonalProjectDto,
  type PersonalTaskDto,
  PROTOCOL_VERSION,
  type RunStart,
  type WebEvent,
} from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { groupBots, groups, messages, personalTasks, questionSets, runs } from '../src/db/schema.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'
import { client, events } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

async function daemon(token: string, features: string[] = []) {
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
      features,
    }),
  )
  expect(await box.next()).toMatchObject({ t: 'welcome' })
  return {
    ws,
    box,
    send: (m: unknown) => ws.send(JSON.stringify(m)),
    nextStart: async (): Promise<RunStart> => {
      while (true) {
        const msg = await box.next<Record<string, unknown>>()
        if (msg.t === 'run.start') return msg as RunStart
      }
    },
  }
}

async function setup() {
  const alice = await t.seed.user({ name: '爱丽丝' })
  const bob = await t.seed.user({ name: '鲍勃' })
  const { machine: mAlice, token: tokenAlice } = await t.seed.machine(alice.id, { name: 'alice-mac' })
  const { machine: mBob, token: tokenBob } = await t.seed.machine(bob.id, { name: 'bob-mac' })
  const botA = await t.seed.bot({
    ownerId: alice.id,
    name: 'ClaudeA',
    machineId: mAlice.id,
    binding: 'bound',
  })
  const botB = await t.seed.bot({
    ownerId: alice.id,
    name: 'CodexB',
    machineId: mAlice.id,
    binding: 'bound',
  })
  const bobBot = await t.seed.bot({
    ownerId: bob.id,
    name: 'BobBot',
    machineId: mBob.id,
    binding: 'bound',
    triggerScope: 'all',
  })
  const bobPrivateBot = await t.seed.bot({
    ownerId: bob.id,
    name: 'BobPrivate',
    machineId: mBob.id,
    binding: 'bound',
    triggerScope: 'self',
  })
  return {
    alice,
    bob,
    mAlice,
    tokenAlice,
    mBob,
    tokenBob,
    botA,
    botB,
    bobBot,
    bobPrivateBot,
    me: client(t, await t.seed.cookie(alice.id)),
    other: client(t, await t.seed.cookie(bob.id)),
  }
}

describe('personal projects & bootstrap', () => {
  it('requires authentication and isolates bootstrap to owner + current team', async () => {
    const w = await setup()
    const unauth = await client(t, '').get('/api/personal/bootstrap')
    expect(unauth.status).toBe(401)

    const team2 = await t.seed.team({ ownerId: w.alice.id, name: '二队' })
    const botT2 = await t.seed.bot({
      ownerId: w.alice.id,
      teamId: team2.id,
      name: 'BotT2',
      machineId: w.mAlice.id,
      binding: 'bound',
    })
    const meT2 = client(t, await t.seed.cookie(w.alice.id), team2.id)

    await w.me.post('/api/personal-projects', { name: '团队1项目' })
    await meT2.post('/api/personal-projects', { name: '团队2项目', defaultBotId: botT2.id })
    await w.other.post('/api/personal-projects', { name: '鲍勃项目' })

    const b1 = await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap')
    expect(b1.status).toBe(200)
    expect(b1.body.projects.map((p) => p.name)).toEqual(['团队1项目'])
    expect(b1.body.tasks).toEqual([])
    expect(b1.body.archivedCount).toBe(0)

    const b2 = await meT2.get<PersonalBootstrapDto>('/api/personal/bootstrap')
    expect(b2.body.projects.map((p) => p.name)).toEqual(['团队2项目'])
  })

  it('supports project CRUD, reordering, bot/machine validation, and delete cascading to tasks', async () => {
    const w = await setup()
    const seen = events(t, w.alice.id)

    // Cannot pick an unshared bot owned by someone else
    const badBot = await w.me.post('/api/personal-projects', {
      name: '非法Bot',
      defaultBotId: w.bobBot.id,
    })
    expect(badBot.status).toBe(403)

    // Cannot pick someone else's machine for local workspace
    const badMachine = await w.me.post('/api/personal-projects', {
      name: '非法电脑',
      workspaceConfig: { kind: 'local', machineId: w.mBob.id, path: '/Users/bob/code' },
    })
    expect(badMachine.status).toBe(404)

    const p1 = await w.me.post<PersonalProjectDto>('/api/personal-projects', {
      name: '项目一',
      defaultBotId: w.botA.id,
      defaultModel: 'claude-sonnet-4-6',
      workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/app' },
    })
    expect(p1.status).toBe(200)
    expect(p1.body).toMatchObject({
      name: '项目一',
      defaultBotId: w.botA.id,
      defaultModel: 'claude-sonnet-4-6',
      workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/app' },
      sortOrder: 0,
      archivedAt: null,
    })
    expect(seen).toContainEqual({ t: 'personal.projectUpdated', project: p1.body })

    const p2 = await w.me.post<PersonalProjectDto>('/api/personal-projects', { name: '项目二' })
    expect(p2.body.sortOrder).toBe(1)

    // Other user cannot patch or delete Alice's project
    expect((await w.other.patch(`/api/personal-projects/${p1.body.id}`, { name: '偷改' })).status).toBe(404)
    expect((await w.other.del(`/api/personal-projects/${p1.body.id}`)).status).toBe(404)

    // Reorder p2 before p1
    const reorder = await w.me.put<PersonalProjectDto[]>('/api/personal-projects/order', {
      ids: [p2.body.id, p1.body.id],
    })
    expect(reorder.status).toBe(200)
    expect(reorder.body.map((p) => p.id)).toEqual([p2.body.id, p1.body.id])

    // Create a task inside p1, then delete p1 -> task stays with projectId: null
    const taskRes = await w.me.post<PersonalTaskDto>('/api/tasks', {
      projectId: p1.body.id,
      botId: w.botA.id,
      body: '整理日志',
      clientId: 'task-under-p1',
    })
    expect(taskRes.status).toBe(200)
    expect(taskRes.body.projectId).toBe(p1.body.id)
    expect(taskRes.body.workspaceMode).toBe('local')

    seen.length = 0
    const del = await w.me.del(`/api/personal-projects/${p1.body.id}`)
    expect(del.status).toBe(204)
    expect(seen).toContainEqual({ t: 'personal.projectRemoved', projectId: p1.body.id })
    const updatedTaskEv = seen.find(
      (e): e is Extract<WebEvent, { t: 'personal.taskUpdated' }> =>
        e.t === 'personal.taskUpdated' && e.task.id === taskRes.body.id,
    )
    expect(updatedTaskEv?.task.projectId).toBeNull()

    // Archive toggle hides project from bootstrap
    const arch = await w.me.patch<PersonalProjectDto>(`/api/personal-projects/${p2.body.id}`, {
      archived: true,
    })
    expect(arch.body.archivedAt).not.toBeNull()
    const boot = await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap')
    expect(boot.body.projects).toEqual([])
    expect(boot.body.archivedCount).toBe(1)
    expect(boot.body.tasks.map((x) => x.id)).toEqual([taskRes.body.id])
    expect(boot.body.tasks[0]?.projectId).toBeNull()
  })

  it('includes archived projects when includeArchived=1, counts both archived tasks and projects in archivedCount, and restores archived projects', async () => {
    const w = await setup()
    const pActive = await w.me.post<PersonalProjectDto>('/api/personal-projects', { name: '活跃项目' })
    const pArchived = await w.me.post<PersonalProjectDto>('/api/personal-projects', { name: '归档项目' })
    const tArchived = await w.me.post<PersonalTaskDto>('/api/tasks', {
      botId: w.botA.id,
      body: '待归档对话',
      clientId: 'arch-task-proj-1',
    })

    await w.me.patch(`/api/personal-projects/${pArchived.body.id}`, { archived: true })
    await w.me.patch(`/api/tasks/${tArchived.body.id}`, { archived: true })

    const defaultBoot = await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap')
    expect(defaultBoot.status).toBe(200)
    expect(defaultBoot.body.projects.map((p) => p.id)).toEqual([pActive.body.id])
    expect(defaultBoot.body.tasks).toEqual([])
    expect(defaultBoot.body.archivedCount).toBe(2)

    const fullBoot = await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap?includeArchived=1')
    expect(fullBoot.status).toBe(200)
    expect(fullBoot.body.projects.map((p) => p.id)).toEqual([pActive.body.id, pArchived.body.id])
    expect(fullBoot.body.projects.find((p) => p.id === pArchived.body.id)?.archivedAt).not.toBeNull()
    expect(fullBoot.body.tasks.map((x) => x.id)).toEqual([tArchived.body.id])
    expect(fullBoot.body.archivedCount).toBe(2)

    const restored = await w.me.patch<PersonalProjectDto>(`/api/personal-projects/${pArchived.body.id}`, {
      archived: false,
    })
    expect(restored.status).toBe(200)
    expect(restored.body.archivedAt).toBeNull()

    const afterRestore = await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap')
    expect(afterRestore.body.projects.map((p) => p.id)).toEqual([pActive.body.id, pArchived.body.id])
    expect(afterRestore.body.archivedCount).toBe(1)
  })
})

describe('personal tasks creation, direct send, auto-title, and archive/delete', () => {
  it('creates task without @ mention, configures local workspace silently, and dispatches run immediately', async () => {
    const w = await setup()
    const d = await daemon(w.tokenAlice)
    const seen = events(t, w.alice.id)

    const proj = await w.me.post<PersonalProjectDto>('/api/personal-projects', {
      name: '代码库',
      workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/code/repo' },
    })

    const created = await w.me.post<PersonalTaskDto>('/api/tasks', {
      projectId: proj.body.id,
      botId: w.botA.id,
      body: '# 修复登录流在 /Users/alice/中文 目录/secret/app.ts 中的回调问题并且补充测试用例以防回归',
      clientId: 'create-task-1',
    })
    expect(created.status).toBe(200)
    expect(created.body.group.kind).toBe('task')
    expect(created.body.group.botIds).toEqual([w.botA.id])
    expect(created.body.workspaceMode).toBe('local')
    expect(created.body.titleLocked).toBe(false)
    // Stage-1 title: sanitized of markdown and local paths, <= 28 chars
    expect(created.body.group.name).not.toContain('/Users/alice')
    expect(created.body.group.name).not.toContain('secret')
    expect(created.body.group.name).not.toMatch(/^#/)
    expect([...created.body.group.name].length).toBeLessThanOrEqual(28)

    // Daemon receives workspace.cd silently (no noisy branch/event bubbles in timeline)
    const cdMsg = await d.box.next<{ t: string; requestId: string; path: string | null }>()
    expect(cdMsg).toMatchObject({ t: 'workspace.cd', path: '/Users/alice/code/repo' })
    const taskMsgs = await t.db.select().from(messages).where(eq(messages.groupId, created.body.id))
    expect(taskMsgs.map((m) => m.kind)).toEqual(['user'])

    // Once daemon answers workspace.state ready, run starts without @ in body
    d.send({
      t: 'workspace.state',
      requestId: cdMsg.requestId,
      groupId: created.body.id,
      botId: w.botA.id,
      state: 'ready',
      path: '/Users/alice/code/repo',
      git: null,
      remotes: [],
      error: null,
      reason: null,
    })
    const start = await d.box.next<RunStart>()
    expect(start.t).toBe('run.start')
    expect(start.groupId).toBe(created.body.id)
    expect(start.prompt.text).toContain('修复登录流')

    expect(seen.some((e) => e.t === 'personal.taskUpdated' && e.task.id === created.body.id)).toBe(true)
  })

  it('derives stage-1 fallback title, updates stage-2 title on first reply, and protects titleLocked', async () => {
    const w = await setup()
    const d = await daemon(w.tokenAlice)

    // Case 1: path-only body falls back to '新对话', then stage-2 updates title
    const t1 = await w.me.post<PersonalTaskDto>('/api/tasks', {
      botId: w.botA.id,
      body: '/Users/alice/secret/only-path.ts',
      clientId: 'stage-fallback-1',
    })
    expect(t1.status).toBe(200)
    expect(t1.body.group.name).toBe('新对话')
    expect(t1.body.titleLocked).toBe(false)
    expect(t1.body.status).toBe('running')

    const run1 = await d.box.next<RunStart>()
    d.send({
      t: 'run.done',
      runId: run1.runId,
      outcome: 'completed',
      reply: '已完成 /Users/alice/secret/only-path.ts 的依赖清理并修复构建脚本。',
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
        const b = await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap')
        return b.body.tasks.find((x) => x.id === t1.body.id)
      })
      .toMatchObject({
        status: 'completed',
        titleLocked: false,
        unreadCompleted: true,
      })

    const afterStage2 = (await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap')).body.tasks.find(
      (x) => x.id === t1.body.id,
    )!
    expect(afterStage2.group.name).not.toBe('新对话')
    expect(afterStage2.group.name).not.toContain('/Users/alice')
    expect([...afterStage2.group.name].length).toBeLessThanOrEqual(28)

    // Mark read clears unreadCompleted
    await w.me.post(`/api/groups/${t1.body.id}/read`, {})
    const afterRead = (await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap')).body.tasks.find(
      (x) => x.id === t1.body.id,
    )!
    expect(afterRead.unreadCompleted).toBe(false)

    // Follow-up reply must NOT overwrite stage-2 title
    const followUp = await w.me.post(`/api/groups/${t1.body.id}/messages`, {
      body: '继续优化一下',
      clientId: 'followup-1',
    })
    expect(followUp.status).toBe(200)
    const run2 = await d.box.next<RunStart>()
    d.send({
      t: 'run.done',
      runId: run2.runId,
      outcome: 'completed',
      reply: '第二个回复不应该覆盖标题',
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
        const b = await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap')
        return b.body.tasks.find((x) => x.id === t1.body.id)?.status
      })
      .toBe('completed')
    const afterSecond = (await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap')).body.tasks.find(
      (x) => x.id === t1.body.id,
    )!
    expect(afterSecond.group.name).toBe(afterStage2.group.name)

    // Case 2: explicit title locks titleLocked=true against stage-2 overwrite
    const t2 = await w.me.post<PersonalTaskDto>('/api/tasks', {
      botId: w.botA.id,
      title: '我的固定标题',
      body: '检查一下配置',
      clientId: 'locked-title-1',
    })
    expect(t2.body.group.name).toBe('我的固定标题')
    expect(t2.body.titleLocked).toBe(true)
    const run3 = await d.box.next<RunStart>()
    d.send({
      t: 'run.done',
      runId: run3.runId,
      outcome: 'completed',
      reply: '全新的总结内容不应该修改固定标题',
      filesChanged: 0,
      usage: null,
      sessionId: 's2',
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await expect
      .poll(async () => {
        const b = await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap')
        return b.body.tasks.find((x) => x.id === t2.body.id)?.status
      })
      .toBe('completed')
    const afterLocked = (await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap')).body.tasks.find(
      (x) => x.id === t2.body.id,
    )!
    expect(afterLocked.group.name).toBe('我的固定标题')
    expect(afterLocked.titleLocked).toBe(true)

    // Case 3: PATCH rename sets titleLocked=true
    const renamed = await w.me.patch<PersonalTaskDto>(`/api/tasks/${t1.body.id}`, {
      title: '手动重命名',
    })
    expect(renamed.status).toBe(200)
    expect(renamed.body.group.name).toBe('手动重命名')
    expect(renamed.body.titleLocked).toBe(true)
  })

  it('supports idle attachment-first creation, direct send bot switching, and shared bots', async () => {
    const w = await setup()
    await daemon(w.tokenAlice)
    const dBob = await daemon(w.tokenBob)

    // Rejects unshared bot on createTask
    const badCreate = await w.me.post('/api/tasks', {
      botId: w.bobPrivateBot.id,
      body: 'hi',
      clientId: 'unshared-create',
    })
    expect(badCreate.status).toBe(403)

    // Create idle task with empty body (for uploading attachments before first message)
    const idle = await w.me.post<PersonalTaskDto>('/api/tasks', {
      botId: w.botA.id,
      body: '',
      clientId: 'idle-task-1',
    })
    expect(idle.status).toBe(200)
    expect(idle.body.status).toBe('idle')
    expect(idle.body.group.name).toBe('新对话')

    // Rejects unshared bot & non-owner mutations on existing task
    const badSend = await w.me.post(`/api/groups/${idle.body.id}/messages`, {
      body: 'hi',
      clientId: 'unshared-send',
      botId: w.bobPrivateBot.id,
    })
    expect(badSend.status).toBe(403)
    const badPatch = await w.me.patch(`/api/tasks/${idle.body.id}`, {
      primaryBotId: w.bobPrivateBot.id,
    })
    expect(badPatch.status).toBe(403)
    expect((await w.other.patch(`/api/tasks/${idle.body.id}`, { title: '偷改' })).status).toBe(404)
    expect((await w.other.del(`/api/tasks/${idle.body.id}`)).status).toBe(404)
    expect(
      (
        await w.other.post(`/api/groups/${idle.body.id}/messages`, {
          body: '偷发',
          clientId: 'intruder-send',
        })
      ).status,
    ).toBe(404)

    // Share Bob's bot with Alice
    await w.other.put(`/api/bots/${w.bobBot.id}/shares`, { userIds: [w.alice.id] })

    // Send first message switching bot to Bob's shared bot WITHOUT @ in body
    const sent = await w.me.post(`/api/groups/${idle.body.id}/messages`, {
      body: '帮我分析这份数据',
      clientId: 'switch-bot-1',
      botId: w.bobBot.id,
    })
    expect(sent.status).toBe(200)

    // Silently attached shared bot to group_bots and updated primaryBotId + stage-1 title
    const gbs = await t.db.select().from(groupBots).where(eq(groupBots.groupId, idle.body.id))
    expect(gbs.map((x) => x.botId).sort()).toEqual([w.botA.id, w.bobBot.id].sort())
    const [pt] = await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, idle.body.id))
    expect(pt?.primaryBotId).toBe(w.bobBot.id)
    const [grp] = await t.db.select().from(groups).where(eq(groups.id, idle.body.id))
    expect(grp?.name).toBe('帮我分析这份数据')

    const bobStart = await dBob.box.next<RunStart>()
    expect(bobStart.bot.id).toBe(w.bobBot.id)
    expect(bobStart.groupId).toBe(idle.body.id)
  })

  it('syncs awaiting, running, failed, and stopped states, and distinguishes soft archive from hard delete', async () => {
    const w = await setup()
    const d = await daemon(w.tokenAlice)
    const seen = events(t, w.alice.id)

    const task = await w.me.post<PersonalTaskDto>('/api/tasks', {
      botId: w.botA.id,
      body: '执行危险命令前问我',
      clientId: 'sync-states-1',
    })
    const start = await d.box.next<RunStart>()
    expect(task.body.status).toBe('running')

    // Awaiting approval -> 'awaiting'
    d.send({
      t: 'approval.request',
      runId: start.runId,
      requestId: 'req-1',
      title: '运行脚本',
      toolKind: 'execute',
      detail: 'rm -rf /tmp/x',
      reason: 'not_allowed',
      options: [
        { optionId: 'allow', kind: 'allow_once', name: '允许' },
        { optionId: 'deny', kind: 'reject_once', name: '拒绝' },
      ],
      remember: [],
      rememberSession: [],
    })
    await expect
      .poll(() =>
        seen.some(
          (e) => e.t === 'personal.taskUpdated' && e.task.id === task.body.id && e.task.status === 'awaiting',
        ),
      )
      .toBe(true)

    // Decide approval -> back to 'running'
    const [runRow] = await t.db.select().from(runs).where(eq(runs.id, start.runId))
    const apprList = await t.app.inject({
      method: 'GET',
      url: `/api/runs/${runRow!.id}`,
      headers: { cookie: await t.seed.cookie(w.alice.id) },
    })
    const approvalId = apprList.json<{ run: { approvals: { id: string }[] } }>().run.approvals[0]!.id
    await w.me.post(`/api/runs/${runRow!.id}/approvals/${approvalId}`, { optionId: 'allow' })
    await expect
      .poll(async () => {
        const [pt] = await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, task.body.id))
        return pt?.status
      })
      .toBe('running')

    // Failed run -> 'failed'
    d.send({
      t: 'run.done',
      runId: start.runId,
      outcome: 'failed',
      reply: '',
      filesChanged: 0,
      usage: null,
      sessionId: null,
      newSessionReason: null,
      error: '模型调用超时',
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await expect
      .poll(async () => {
        const [pt] = await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, task.body.id))
        return pt?.status
      })
      .toBe('failed')

    // Question ask -> 'awaiting', answer -> 'running', user stop -> 'idle'
    await w.me.post(`/api/groups/${task.body.id}/messages`, {
      body: '需要确认一步',
      clientId: 'question-sync-1',
    })
    const qRun = await d.nextStart()
    d.send({
      t: 'question.ask',
      runId: qRun.runId,
      requestId: 'q-req-1',
      questions: [{ id: 'q1', type: 'yesno', title: '继续吗？', options: ['是', '否'], recommended: 0 }],
    })
    await expect
      .poll(async () => {
        const [pt] = await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, task.body.id))
        return pt?.status
      })
      .toBe('awaiting')

    const [qRow] = await t.db.select().from(questionSets).where(eq(questionSets.runId, qRun.runId))
    if (!qRow) throw new Error('missing questionSet')
    await w.me.post(`/api/runs/${qRun.runId}/questions/${qRow.id}/answers`, {
      answers: [{ questionId: 'q1', choices: [0], text: null }],
    })
    await expect
      .poll(async () => {
        const [pt] = await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, task.body.id))
        return pt?.status
      })
      .toBe('running')

    await w.me.post(`/api/runs/${qRun.runId}/stop`, {})
    d.send({
      t: 'run.done',
      runId: qRun.runId,
      outcome: 'interrupted',
      reply: '',
      filesChanged: 0,
      usage: null,
      sessionId: null,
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
      .toBe('idle')

    // Soft archive keeps groups.archivedAt null and increments archivedCount
    const arch = await w.me.patch<PersonalTaskDto>(`/api/tasks/${task.body.id}`, { archived: true })
    expect(arch.status).toBe(200)
    expect(arch.body.archivedAt).not.toBeNull()
    const [grpAfterArch] = await t.db.select().from(groups).where(eq(groups.id, task.body.id))
    expect(grpAfterArch?.archivedAt).toBeNull()

    const bootHidden = await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap')
    expect(bootHidden.body.tasks).toEqual([])
    expect(bootHidden.body.archivedCount).toBe(1)

    const bootWithArchived = await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap?includeArchived=1')
    expect(bootWithArchived.body.tasks.map((x) => x.id)).toEqual([task.body.id])
    expect(bootWithArchived.body.tasks[0]?.archivedAt).not.toBeNull()

    // Restore
    const restored = await w.me.patch<PersonalTaskDto>(`/api/tasks/${task.body.id}`, { archived: false })
    expect(restored.body.archivedAt).toBeNull()

    // Start another run, then permanently delete -> stops run, sets both archivedAt, emits taskRemoved
    await w.me.post(`/api/groups/${task.body.id}/messages`, { body: '再跑一次', clientId: 'before-del-1' })
    await d.nextStart()
    seen.length = 0
    const del = await w.me.del(`/api/tasks/${task.body.id}`)
    expect(del.status).toBe(204)

    const [grpDeleted] = await t.db.select().from(groups).where(eq(groups.id, task.body.id))
    const [ptDeleted] = await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, task.body.id))
    expect(grpDeleted?.archivedAt).not.toBeNull()
    expect(ptDeleted?.archivedAt).not.toBeNull()
    expect(seen).toContainEqual({ t: 'personal.taskRemoved', taskId: task.body.id })
    expect(seen.some((e) => e.t === 'personal.taskUpdated' && e.task.id === task.body.id)).toBe(false)

    const bootAfterDel = await w.me.get<PersonalBootstrapDto>('/api/personal/bootstrap?includeArchived=1')
    expect(bootAfterDel.body.tasks).toEqual([])
    expect(bootAfterDel.body.archivedCount).toBe(0)
  })
})

describe('round-1 review regressions: local workspace bot matching & atomic message bot switching', () => {
  it('enforces single-machine matching between local workspace directory and bot (never silent managed downgrade)', async () => {
    const w = await setup()
    const { machine: mAlice2 } = await t.seed.machine(w.alice.id, { name: 'alice-linux' })
    const botOtherMachine = await t.seed.bot({
      ownerId: w.alice.id,
      name: 'LinuxBot',
      machineId: mAlice2.id,
      binding: 'bound',
    })
    await w.other.put(`/api/bots/${w.bobBot.id}/shares`, { userIds: [w.alice.id] })

    // Cannot create project pairing a local dir on mAlice with a bot on mAlice2 or a shared bot
    expect(
      (
        await w.me.post('/api/personal-projects', {
          name: '错机项目',
          defaultBotId: botOtherMachine.id,
          workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/code/app' },
        })
      ).status,
    ).toBe(409)
    expect(
      (
        await w.me.post('/api/personal-projects', {
          name: '共享Bot本地项目',
          defaultBotId: w.bobBot.id,
          workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/code/app' },
        })
      ).status,
    ).toBe(403)

    const proj = await w.me.post<PersonalProjectDto>('/api/personal-projects', {
      name: 'Mac本地项目',
      defaultBotId: w.botA.id,
      workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/code/mac-app' },
    })
    expect(proj.status).toBe(200)

    // Updating project directory to mAlice2 while defaultBotId stays on mAlice fails 409
    expect(
      (
        await w.me.patch(`/api/personal-projects/${proj.body.id}`, {
          workspaceConfig: { kind: 'local', machineId: mAlice2.id, path: '/home/alice/repo' },
        })
      ).status,
    ).toBe(409)

    // Creating a task under local proj with botOtherMachine fails 409 (no silent downgrade to managed/none)
    expect(
      (
        await w.me.post('/api/tasks', {
          projectId: proj.body.id,
          botId: botOtherMachine.id,
          body: '尝试异机执行',
          clientId: 'cross-machine-task-1',
        })
      ).status,
    ).toBe(409)
    expect(
      (
        await w.me.post('/api/tasks', {
          projectId: proj.body.id,
          botId: w.bobBot.id,
          body: '尝试共享Bot执行本地项目',
          clientId: 'shared-bot-local-task-1',
        })
      ).status,
    ).toBe(403)

    // Task bound to local project rejects updateTask switching primaryBotId onto mAlice2
    const localTask = await w.me.post<PersonalTaskDto>('/api/tasks', {
      projectId: proj.body.id,
      botId: w.botA.id,
      body: '同机执行',
      clientId: 'same-machine-task-1',
    })
    expect(localTask.status).toBe(200)
    expect(
      (
        await w.me.patch(`/api/tasks/${localTask.body.id}`, {
          primaryBotId: botOtherMachine.id,
        })
      ).status,
    ).toBe(409)

    // Message post inside local task switching to botOtherMachine also rejects 409 without mutating task
    expect(
      (
        await w.me.post(`/api/groups/${localTask.body.id}/messages`, {
          body: '异机切Bot',
          clientId: 'cross-machine-msg-1',
          botId: botOtherMachine.id,
        })
      ).status,
    ).toBe(409)
    const [ptAfter] = await t.db
      .select()
      .from(personalTasks)
      .where(eq(personalTasks.groupId, localTask.body.id))
    expect(ptAfter?.primaryBotId).toBe(w.botA.id)

    // Unscoped task using LinuxBot cannot move into Mac本地项目 (409)
    const linuxTask = await w.me.post<PersonalTaskDto>('/api/tasks', {
      botId: botOtherMachine.id,
      body: 'Linux任务',
      clientId: 'linux-task-1',
    })
    expect(
      (
        await w.me.patch(`/api/tasks/${linuxTask.body.id}`, {
          projectId: proj.body.id,
        })
      ).status,
    ).toBe(409)
  })

  it('keeps group_bots and primary_bot_id untouched when validation fails or clientId replays', async () => {
    const w = await setup()
    await daemon(w.tokenAlice)

    const task = await w.me.post<PersonalTaskDto>('/api/tasks', {
      botId: w.botA.id,
      body: '',
      clientId: 'atomic-idle-1',
    })
    expect(task.status).toBe(200)

    // Invalid runOptions when switching to botB MUST fail BEFORE attaching botB or updating primaryBotId
    const badOpts = await w.me.post(`/api/groups/${task.body.id}/messages`, {
      body: '带非法模型切换',
      clientId: 'bad-opts-1',
      botId: w.botB.id,
      runOptions: { [w.botB.id]: { model: 'non-existent-model-xyz' } },
    })
    expect(badOpts.status).toBeGreaterThanOrEqual(400)
    expect(
      (await t.db.select().from(groupBots).where(eq(groupBots.groupId, task.body.id))).map((x) => x.botId),
    ).toEqual([w.botA.id])
    expect(
      (await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, task.body.id)))[0]
        ?.primaryBotId,
    ).toBe(w.botA.id)

    // Missing attachmentIds MUST roll back without leaving botB attached or changing primaryBotId
    const badAttach = await w.me.post(`/api/groups/${task.body.id}/messages`, {
      body: '带无效附件切换',
      clientId: 'bad-att-1',
      botId: w.botB.id,
      attachmentIds: ['00000000-0000-4000-8000-000000000999'],
    })
    expect(badAttach.status).toBeGreaterThanOrEqual(400)
    expect(
      (await t.db.select().from(groupBots).where(eq(groupBots.groupId, task.body.id))).map((x) => x.botId),
    ).toEqual([w.botA.id])
    expect(
      (await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, task.body.id)))[0]
        ?.primaryBotId,
    ).toBe(w.botA.id)

    // Valid send switches primaryBotId to botB
    const ok = await w.me.post<{ id: string }>(`/api/groups/${task.body.id}/messages`, {
      body: '正式切换到 BotB',
      clientId: 'atomic-dedup-key',
      botId: w.botB.id,
    })
    expect(ok.status).toBe(200)
    expect(
      (await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, task.body.id)))[0]
        ?.primaryBotId,
    ).toBe(w.botB.id)

    // Switch back to botA, then replay the exact clientId with botB -> dedup replay MUST NOT revert primaryBotId to botB
    await w.me.patch(`/api/tasks/${task.body.id}`, { primaryBotId: w.botA.id })
    const replay = await w.me.post<{ id: string }>(`/api/groups/${task.body.id}/messages`, {
      body: '正式切换到 BotB',
      clientId: 'atomic-dedup-key',
      botId: w.botB.id,
    })
    expect(replay.status).toBe(200)
    expect(replay.body.id).toBe(ok.body.id)
    expect(
      (await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, task.body.id)))[0]
        ?.primaryBotId,
    ).toBe(w.botA.id)
  })
})
