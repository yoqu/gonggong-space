import {
  type PersonalProjectDto,
  type PersonalTaskDto,
  PROTOCOL_VERSION,
  type RunStart,
} from '@gonggong/protocol'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { groupBots, messages, personalProjects, personalTasks, runs } from '../src/db/schema.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'
import { client } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

async function waitRunSettled(runId: string) {
  await expect
    .poll(async () => {
      const [r] = await t.db.select().from(runs).where(eq(runs.id, runId))
      return r?.status === 'completed' && !r.finalizing
    })
    .toBe(true)
}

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
    nextCd: async (): Promise<{
      t: 'workspace.cd'
      requestId: string
      groupId: string
      botId: string
      path: string | null
    }> => {
      while (true) {
        const msg = await box.next<Record<string, unknown>>()
        if (msg.t === 'workspace.cd')
          return msg as {
            t: 'workspace.cd'
            requestId: string
            groupId: string
            botId: string
            path: string | null
          }
      }
    },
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
  const { machine: mLinux, token: tokenLinux } = await t.seed.machine(alice.id, { name: 'alice-linux' })
  const { machine: mBob } = await t.seed.machine(bob.id, { name: 'bob-mac' })
  const botA = await t.seed.bot({
    ownerId: alice.id,
    name: 'ClaudeMac',
    machineId: mAlice.id,
    binding: 'bound',
  })
  const botB = await t.seed.bot({
    ownerId: alice.id,
    name: 'CodexMac',
    machineId: mAlice.id,
    binding: 'bound',
  })
  const botLinux = await t.seed.bot({
    ownerId: alice.id,
    name: 'LinuxBot',
    machineId: mLinux.id,
    binding: 'bound',
  })
  const bobBot = await t.seed.bot({
    ownerId: bob.id,
    name: 'BobSharedBot',
    machineId: mBob.id,
    binding: 'bound',
    triggerScope: 'all',
  })
  const other = client(t, await t.seed.cookie(bob.id))
  await other.put(`/api/bots/${bobBot.id}/shares`, { userIds: [alice.id] })
  return {
    alice,
    bob,
    mAlice,
    tokenAlice,
    mLinux,
    tokenLinux,
    botA,
    botB,
    botLinux,
    bobBot,
    me: client(t, await t.seed.cookie(alice.id)),
  }
}

describe('personal workspace binding failure & reconnect recovery (R2 finding 2)', () => {
  it('surfaces online cd failure on groupBots and allows recheck recovery without phantom run execution', async () => {
    const w = await setup()
    const d = await daemon(w.tokenAlice)

    const proj = await w.me.post<PersonalProjectDto>('/api/personal-projects', {
      name: '缺失目录项目',
      defaultBotId: w.botA.id,
      workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/missing' },
    })

    const created = await w.me.post<PersonalTaskDto>('/api/tasks', {
      projectId: proj.body.id,
      botId: w.botA.id,
      body: '分析这个项目',
      clientId: 'r2-online-fail-1',
    })
    expect(created.status).toBe(200)

    const cd1 = await d.nextCd()
    expect(cd1.path).toBe('/Users/alice/missing')

    // Daemon rejects directory on initial personal bind
    d.send({
      t: 'workspace.state',
      requestId: cd1.requestId,
      groupId: created.body.id,
      botId: w.botA.id,
      state: 'failed',
      path: null,
      git: null,
      remotes: [],
      error: '目录不存在',
      reason: null,
    })

    await expect
      .poll(async () => {
        const [gb] = await t.db
          .select()
          .from(groupBots)
          .where(and(eq(groupBots.groupId, created.body.id), eq(groupBots.botId, w.botA.id)))
        return {
          state: gb?.workspaceState,
          error: gb?.workspaceError,
          kind: gb?.workspaceKind,
          path: gb?.cdPath,
        }
      })
      .toEqual({
        state: 'failed',
        error: '目录不存在',
        kind: 'cd',
        path: '/Users/alice/missing',
      })

    // Run MUST remain queued and NOT execute before directory is ready
    const [queuedRun] = await t.db.select().from(runs).where(eq(runs.groupId, created.body.id))
    expect(queuedRun?.status).toBe('queued')
    const msgs = await t.db.select().from(messages).where(eq(messages.groupId, created.body.id))
    expect(msgs.some((m) => m.body.includes('绑定工作区失败：目录不存在'))).toBe(true)

    // User fixes directory and triggers recheck -> workspace.cd sent again -> ready -> run starts in cdPath
    const recheck = await w.me.post(`/api/groups/${created.body.id}/bots/${w.botA.id}/recheck`, {})
    expect(recheck.status).toBe(204)
    const cd2 = await d.nextCd()
    expect(cd2.path).toBe('/Users/alice/missing')
    d.send({
      t: 'workspace.state',
      requestId: cd2.requestId,
      groupId: created.body.id,
      botId: w.botA.id,
      state: 'ready',
      path: '/Users/alice/missing',
      git: null,
      remotes: [],
      error: null,
      reason: null,
    })

    const start = await d.nextStart()
    expect(start.groupId).toBe(created.body.id)
    expect(start.workspace.cdPath).toBe('/Users/alice/missing')
  })

  it('keeps local cd binding and blocks execution across reconnect failure instead of falling back to managed', async () => {
    const w = await setup()
    const proj = await w.me.post<PersonalProjectDto>('/api/personal-projects', {
      name: '离线项目',
      defaultBotId: w.botA.id,
      workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/offline-dir' },
    })

    const created = await w.me.post<PersonalTaskDto>('/api/tasks', {
      projectId: proj.body.id,
      botId: w.botA.id,
      body: '等电脑上线执行',
      clientId: 'r2-reconnect-fail-1',
    })
    expect(created.status).toBe(200)
    await new Promise((r) => setTimeout(r, 15))

    // Daemon connects -> onOnline sends workspace.cd; daemon answers failed -> MUST NOT downgrade to managed!
    const d1 = await daemon(w.tokenAlice)
    const cd1 = await d1.nextCd()
    expect(cd1.path).toBe('/Users/alice/offline-dir')
    d1.send({
      t: 'workspace.state',
      requestId: cd1.requestId,
      groupId: created.body.id,
      botId: w.botA.id,
      state: 'failed',
      path: null,
      git: null,
      remotes: [],
      error: '目录无权限',
      reason: null,
    })

    await expect
      .poll(async () => {
        const [gb] = await t.db
          .select()
          .from(groupBots)
          .where(and(eq(groupBots.groupId, created.body.id), eq(groupBots.botId, w.botA.id)))
        return {
          kind: gb?.workspaceKind,
          state: gb?.workspaceState,
          error: gb?.workspaceError,
          cd: gb?.cdPath,
        }
      })
      .toEqual({
        kind: 'cd',
        state: 'failed',
        error: '目录无权限',
        cd: '/Users/alice/offline-dir',
      })

    // Confirm no run was dispatched into managed workspace
    const [afterFailRun] = await t.db.select().from(runs).where(eq(runs.groupId, created.body.id))
    expect(afterFailRun?.status).toBe('queued')

    d1.ws.close()
    await new Promise((r) => setTimeout(r, 30))

    // Reconnect again -> failed cd is retried via requestCd and recovers when daemon succeeds
    const d2 = await daemon(w.tokenAlice)
    const cd2 = await d2.nextCd()
    expect(cd2.path).toBe('/Users/alice/offline-dir')
    d2.send({
      t: 'workspace.state',
      requestId: cd2.requestId,
      groupId: created.body.id,
      botId: w.botA.id,
      state: 'ready',
      path: '/Users/alice/offline-dir',
      git: null,
      remotes: [],
      error: null,
      reason: null,
    })

    const start = await d2.nextStart()
    expect(start.groupId).toBe(created.body.id)
    expect(start.workspace.cdPath).toBe('/Users/alice/offline-dir')
  })
})

describe('project/task workspace reconciliation & validation (R2 finding 3)', () => {
  it('rejects stale or conflicting workspaceConfig when creating a task under an existing project', async () => {
    const w = await setup()
    const proj = await w.me.post<PersonalProjectDto>('/api/personal-projects', {
      name: '当前目录项目',
      workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/v2' },
    })

    expect(
      (
        await w.me.post('/api/tasks', {
          projectId: proj.body.id,
          botId: w.botA.id,
          body: '过时本地路径',
          clientId: 'stale-ws-1',
          workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/v1' },
        })
      ).status,
    ).toBe(409)

    expect(
      (
        await w.me.post('/api/tasks', {
          projectId: proj.body.id,
          botId: w.botA.id,
          body: '过时无目录配置',
          clientId: 'stale-ws-2',
          workspaceConfig: { kind: 'none' },
        })
      ).status,
    ).toBe(409)
  })

  it('guards live runs on project directory switch and propagates A->B & local->none to existing tasks', async () => {
    const w = await setup()
    const d = await daemon(w.tokenAlice)

    const proj = await w.me.post<PersonalProjectDto>('/api/personal-projects', {
      name: '项目A',
      defaultBotId: w.botA.id,
      workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/dir-a' },
    })

    const task = await w.me.post<PersonalTaskDto>('/api/tasks', {
      projectId: proj.body.id,
      botId: w.botA.id,
      body: '在目录 A 运行',
      clientId: 'proj-switch-1',
    })
    const cdA = await d.nextCd()
    expect(cdA.path).toBe('/Users/alice/dir-a')
    d.send({
      t: 'workspace.state',
      requestId: cdA.requestId,
      groupId: task.body.id,
      botId: w.botA.id,
      state: 'ready',
      path: '/Users/alice/dir-a',
      git: null,
      remotes: [],
      error: null,
      reason: null,
    })
    const startA = await d.nextStart()
    expect(startA.workspace.cdPath).toBe('/Users/alice/dir-a')

    // While run is active, changing project workspace directory MUST be refused (409)
    expect(
      (
        await w.me.patch(`/api/personal-projects/${proj.body.id}`, {
          workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/dir-b' },
        })
      ).status,
    ).toBe(409)

    d.send({
      t: 'run.done',
      runId: startA.runId,
      outcome: 'completed',
      reply: '完成 A',
      filesChanged: 0,
      usage: null,
      sessionId: 'sess-a',
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await waitRunSettled(startA.runId)

    // Switch project workspace A -> B on same machine: existing task groupBots rebinds & resets session
    const toB = await w.me.patch<PersonalProjectDto>(`/api/personal-projects/${proj.body.id}`, {
      workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/dir-b' },
    })
    expect(toB.status).toBe(200)
    const cdB = await d.nextCd()
    expect(cdB.path).toBe('/Users/alice/dir-b')
    d.send({
      t: 'workspace.state',
      requestId: cdB.requestId,
      groupId: task.body.id,
      botId: w.botA.id,
      state: 'ready',
      path: '/Users/alice/dir-b',
      git: null,
      remotes: [],
      error: null,
      reason: null,
    })
    await expect
      .poll(async () => {
        const [gb] = await t.db
          .select()
          .from(groupBots)
          .where(and(eq(groupBots.groupId, task.body.id), eq(groupBots.botId, w.botA.id)))
        return { path: gb?.cdPath, state: gb?.workspaceState, sessionId: gb?.sessionId }
      })
      .toEqual({ path: '/Users/alice/dir-b', state: 'ready', sessionId: null })

    // Next message in existing task dispatches into dir-b (not stale dir-a or sess-a)
    await w.me.post(`/api/groups/${task.body.id}/messages`, {
      body: '现在在 B 工作',
      clientId: 'proj-switch-b-1',
    })
    const startB = await d.nextStart()
    expect(startB.workspace.cdPath).toBe('/Users/alice/dir-b')
    expect(startB.resumeSessionId).toBeNull()

    d.send({
      t: 'run.done',
      runId: startB.runId,
      outcome: 'completed',
      reply: '完成 B',
      filesChanged: 0,
      usage: null,
      sessionId: 'sess-b',
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await waitRunSettled(startB.runId)

    // Switch project local -> none: task workspaceMode becomes 'none' and groupBots returns to managed (cdPath=null)
    const toNone = await w.me.patch<PersonalProjectDto>(`/api/personal-projects/${proj.body.id}`, {
      workspaceConfig: { kind: 'none' },
    })
    expect(toNone.status).toBe(200)
    const [ptNone] = await t.db.select().from(personalTasks).where(eq(personalTasks.groupId, task.body.id))
    expect(ptNone?.workspaceMode).toBe('none')
    const [gbNone] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, task.body.id), eq(groupBots.botId, w.botA.id)))
    expect(gbNone).toMatchObject({
      workspaceKind: 'managed',
      cdPath: null,
      workspacePath: null,
      workspaceState: 'ready',
      sessionId: null,
    })

    await w.me.post(`/api/groups/${task.body.id}/messages`, {
      body: '现在切回无目录',
      clientId: 'proj-switch-none-1',
    })
    const startNone = await d.nextStart()
    expect(startNone.workspace.cdPath).toBeNull()
  })

  it('reconciles already-in-group bots on updateTask + validates already-in-group & explicit @ mentions on send', async () => {
    const w = await setup()
    const dMac = await daemon(w.tokenAlice)
    const dLinux = await daemon(w.tokenLinux)

    // 1. Start in no-project mode; use botA, botB, and botLinux so all 3 are already in group_bots
    const task = await w.me.post<PersonalTaskDto>('/api/tasks', {
      botId: w.botA.id,
      body: '用 BotA 开局',
      clientId: 'multi-bot-1',
    })
    const s1 = await dMac.nextStart()
    dMac.send({
      t: 'run.done',
      runId: s1.runId,
      outcome: 'completed',
      reply: 'A done',
      filesChanged: 0,
      usage: null,
      sessionId: 'sa1',
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await waitRunSettled(s1.runId)

    await w.me.post(`/api/groups/${task.body.id}/messages`, {
      body: '再用 BotB',
      clientId: 'multi-bot-2',
      botId: w.botB.id,
    })
    const s2 = await dMac.nextStart()
    dMac.send({
      t: 'run.done',
      runId: s2.runId,
      outcome: 'completed',
      reply: 'B done',
      filesChanged: 0,
      usage: null,
      sessionId: 'sb1',
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await waitRunSettled(s2.runId)

    await w.me.post(`/api/groups/${task.body.id}/messages`, {
      body: '也用 LinuxBot',
      clientId: 'multi-bot-3',
      botId: w.botLinux.id,
    })
    const s3 = await dLinux.nextStart()
    dLinux.send({
      t: 'run.done',
      runId: s3.runId,
      outcome: 'completed',
      reply: 'Linux done',
      filesChanged: 0,
      usage: null,
      sessionId: 'sl1',
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await waitRunSettled(s3.runId)

    // 2. Simultaneously bind local project (on mAlice) AND switch primaryBotId back to already-in-group botB
    const localProj = await w.me.post<PersonalProjectDto>('/api/personal-projects', {
      name: 'Mac本地工程',
      workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/mac-proj' },
    })
    const moved = await w.me.patch<PersonalTaskDto>(`/api/tasks/${task.body.id}`, {
      projectId: localProj.body.id,
      primaryBotId: w.botB.id,
    })
    expect(moved.status).toBe(200)
    expect(moved.body.workspaceMode).toBe('local')

    // Both Mac bots in group receive workspace.cd('/Users/alice/mac-proj'), while botLinux is removed
    const cds = [await dMac.nextCd(), await dMac.nextCd()]
    expect(cds.map((c) => c.botId).sort()).toEqual([w.botA.id, w.botB.id].sort())
    for (const cdReq of cds) {
      expect(cdReq.path).toBe('/Users/alice/mac-proj')
      dMac.send({
        t: 'workspace.state',
        requestId: cdReq.requestId,
        groupId: task.body.id,
        botId: cdReq.botId,
        state: 'ready',
        path: '/Users/alice/mac-proj',
        git: null,
        remotes: [],
        error: null,
        reason: null,
      })
    }
    await expect
      .poll(async () => {
        const [gbB] = await t.db
          .select()
          .from(groupBots)
          .where(and(eq(groupBots.groupId, task.body.id), eq(groupBots.botId, w.botB.id)))
        const [gbL] = await t.db
          .select()
          .from(groupBots)
          .where(and(eq(groupBots.groupId, task.body.id), eq(groupBots.botId, w.botLinux.id)))
        return { bPath: gbB?.cdPath, bState: gbB?.workspaceState, linuxRemoved: gbL?.removedAt !== null }
      })
      .toEqual({ bPath: '/Users/alice/mac-proj', bState: 'ready', linuxRemoved: true })

    // Explicitly @-mentioning cross-machine LinuxBot or shared BobSharedBot inside local task MUST fail (409/403)
    expect(
      (
        await w.me.post(`/api/groups/${task.body.id}/messages`, {
          body: '@LinuxBot 帮我跑一下',
          clientId: 'cross-mention-1',
        })
      ).status,
    ).toBe(409)
    expect(
      (
        await w.me.post(`/api/groups/${task.body.id}/messages`, {
          body: '@BobSharedBot 帮我跑一下',
          clientId: 'shared-mention-1',
        })
      ).status,
    ).toBe(403)

    // Direct message now runs on botB inside /Users/alice/mac-proj
    await w.me.post(`/api/groups/${task.body.id}/messages`, {
      body: '用 BotB 开始干活',
      clientId: 'local-botb-go',
    })
    const sBLocal = await dMac.nextStart()
    expect(sBLocal.workspace.cdPath).toBe('/Users/alice/mac-proj')
    dMac.send({
      t: 'run.done',
      runId: sBLocal.runId,
      outcome: 'completed',
      reply: 'done',
      filesChanged: 0,
      usage: null,
      sessionId: 'sb2',
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await waitRunSettled(sBLocal.runId)

    // 3. Move task out of local project -> workspaceMode='none' & clears old cdPath on all remaining groupBots
    const detached = await w.me.patch<PersonalTaskDto>(`/api/tasks/${task.body.id}`, { projectId: null })
    expect(detached.status).toBe(200)
    expect(detached.body.workspaceMode).toBe('none')
    const [gbBAfter] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, task.body.id), eq(groupBots.botId, w.botB.id)))
    expect(gbBAfter).toMatchObject({
      workspaceKind: 'managed',
      cdPath: null,
      workspaceState: 'ready',
    })

    // 4. Direct project deletion (where task still exists in DB) clears projectId; also verify groupBots on updated project path if changed via DB
    await t.db
      .update(personalProjects)
      .set({ workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/v99' } })
      .where(eq(personalProjects.id, localProj.body.id))
    const reattached = await w.me.patch<PersonalTaskDto>(`/api/tasks/${task.body.id}`, {
      projectId: localProj.body.id,
    })
    expect(reattached.status).toBe(200)
    const cdRe = await dMac.nextCd()
    expect(cdRe.path).toBe('/Users/alice/v99')
  })

  it('ignores late workspace.state ready/failed from an in-flight cd after switching to none', async () => {
    const w = await setup()
    const d = await daemon(w.tokenAlice)

    const task = await w.me.post<PersonalTaskDto>('/api/tasks', {
      botId: w.botA.id,
      body: '无目录开局',
      clientId: 'late-cd-1',
    })
    expect(task.status).toBe(200)
    const s1 = await d.nextStart()
    d.send({
      t: 'run.done',
      runId: s1.runId,
      outcome: 'completed',
      reply: 'done 1',
      filesChanged: 0,
      usage: null,
      sessionId: 's-late-1',
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await waitRunSettled(s1.runId)

    const localProj = await w.me.post<PersonalProjectDto>('/api/personal-projects', {
      name: '慢响应项目',
      defaultBotId: w.botA.id,
      workspaceConfig: { kind: 'local', machineId: w.mAlice.id, path: '/Users/alice/slow-dir' },
    })
    expect(localProj.status).toBe(200)

    const attach = await w.me.patch<PersonalTaskDto>(`/api/tasks/${task.body.id}`, {
      projectId: localProj.body.id,
    })
    expect(attach.status).toBe(200)

    const cd1 = await d.nextCd()
    expect(cd1.path).toBe('/Users/alice/slow-dir')

    const toNoneTask = await w.me.patch<PersonalTaskDto>(`/api/tasks/${task.body.id}`, {
      projectId: null,
    })
    expect(toNoneTask.status).toBe(200)

    const [gbCleared] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, task.body.id), eq(groupBots.botId, w.botA.id)))
    expect(gbCleared).toMatchObject({
      workspaceKind: 'managed',
      cdPath: null,
      workspaceState: 'ready',
    })

    // Late ready reply from in-flight cd arrives after task switched to none
    d.send({
      t: 'workspace.state',
      requestId: cd1.requestId,
      groupId: task.body.id,
      botId: w.botA.id,
      state: 'ready',
      path: '/Users/alice/slow-dir',
      git: null,
      remotes: [],
      error: null,
      reason: null,
    })
    await new Promise((r) => setTimeout(r, 30))

    const [gbAfterReady] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, task.body.id), eq(groupBots.botId, w.botA.id)))
    expect(gbAfterReady).toMatchObject({
      workspaceKind: 'managed',
      cdPath: null,
      workspacePath: null,
      workspaceState: 'ready',
    })
    const msgsAfterReady = await t.db.select().from(messages).where(eq(messages.groupId, task.body.id))
    expect(msgsAfterReady.some((m) => m.body.includes('已绑定到 /Users/alice/slow-dir'))).toBe(false)

    await w.me.post(`/api/groups/${task.body.id}/messages`, {
      body: '切回无目录后执行',
      clientId: 'late-cd-2',
    })
    const s2 = await d.nextStart()
    expect(s2.workspace.cdPath).toBeNull()
    d.send({
      t: 'run.done',
      runId: s2.runId,
      outcome: 'completed',
      reply: 'done 2',
      filesChanged: 0,
      usage: null,
      sessionId: 's-late-2',
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await waitRunSettled(s2.runId)

    // Project-level switch to none + late failed reply
    const reattach = await w.me.patch<PersonalTaskDto>(`/api/tasks/${task.body.id}`, {
      projectId: localProj.body.id,
    })
    expect(reattach.status).toBe(200)
    const cd2 = await d.nextCd()
    expect(cd2.path).toBe('/Users/alice/slow-dir')

    const toNoneProj = await w.me.patch<PersonalProjectDto>(`/api/personal-projects/${localProj.body.id}`, {
      workspaceConfig: { kind: 'none' },
    })
    expect(toNoneProj.status).toBe(200)

    d.send({
      t: 'workspace.state',
      requestId: cd2.requestId,
      groupId: task.body.id,
      botId: w.botA.id,
      state: 'failed',
      path: null,
      git: null,
      remotes: [],
      error: '迟到失败',
      reason: null,
    })
    await new Promise((r) => setTimeout(r, 30))

    const [gbAfterFail] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, task.body.id), eq(groupBots.botId, w.botA.id)))
    expect(gbAfterFail).toMatchObject({
      workspaceKind: 'managed',
      cdPath: null,
      workspaceState: 'ready',
      workspaceError: null,
    })
    const msgsAfterFail = await t.db.select().from(messages).where(eq(messages.groupId, task.body.id))
    expect(msgsAfterFail.some((m) => m.body.includes('迟到失败'))).toBe(false)
  })
})
