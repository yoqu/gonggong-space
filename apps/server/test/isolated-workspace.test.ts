import { randomUUID } from 'node:crypto'
import {
  type BotWorkspacesDto,
  type GitOperationDto,
  type GroupBotStateDto,
  type GroupDto,
  PROTOCOL_VERSION,
  type RepoCandidatesDto,
  type RunStart,
  repoKey,
  type WorkspaceInstanceDto,
} from '@gonggong/protocol'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  groupBots,
  groupRepos,
  machineRepos,
  messages,
  runs,
  threadSessions,
  workspaceInstances,
} from '../src/db/schema.js'
import { rerunFor } from '../src/modules/runs/trigger.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'
import { bareRepo } from './support/git.js'
import { client, events } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

type Msg = Record<string, unknown> & { t: string; requestId?: string }

const FULL_FEATURES = [
  'worktree',
  'worktreeSubmoduleGuard',
  'isolatedWorkspace',
  'localWorktree',
  'gitWorktrees',
  'threadSessions',
  'gitOps',
  'gitOps2',
  'gitOps3',
  'gitOps4',
]

async function daemon(token: string, machineId: string, features: string[] = FULL_FEATURES) {
  const ws = t.ws('/ws/daemon')
  const box = inbox(ws)
  await box.opened
  ws.send(
    JSON.stringify({
      t: 'hello',
      protocol: PROTOCOL_VERSION,
      token,
      daemonVersion: '0.3.0',
      machine: { name: 'mbp', os: 'macos', arch: 'aarch64' },
      agents: [],
      features,
    }),
  )
  expect(await box.next()).toMatchObject({ t: 'welcome' })
  const seen: Msg[] = []
  return {
    seen,
    send: (m: unknown) => ws.send(JSON.stringify(m)),
    next: async <T extends Msg = Msg>(type?: string): Promise<T> => {
      while (true) {
        const m = await box.next<Msg>()
        seen.push(m)
        if (!type || m.t === type) return m as T
      }
    },
    close: async () => {
      ws.close()
      await box.closed
      await until(() => !t.ctx.hub.isOnline(machineId))
    },
  }
}

async function until(check: () => Promise<boolean> | boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('condition not met in time')
    await new Promise((r) => setTimeout(r, 20))
  }
}

async function world() {
  const alice = await t.seed.user({ name: '王磊' })
  const bob = await t.seed.user({ name: '陈晨' })
  const a = await t.seed.machine(alice.id)
  const b = await t.seed.machine(bob.id)
  const aliceBot = await t.seed.bot({ ownerId: alice.id, name: '小王的 Claude', machineId: a.machine.id })
  const asAlice = client(t, await t.seed.cookie(alice.id))
  const asBob = client(t, await t.seed.cookie(bob.id))
  return { alice, bob, a, b, aliceBot, asAlice, asBob }
}

function instanceRecord(
  o: Partial<{
    workspaceId: string
    groupId: string
    botId: string
    repoKey: string | null
    sourceKind: 'group_repo' | 'local_path'
    sourcePath: string | null
    path: string | null
    branch: string
    baseRef: string
    targetCommit: string | null
    backing: 'worktree' | 'clone' | null
    state: 'preparing' | 'verifying' | 'ready' | 'attention' | 'removed'
    attempt: number
    revision: number
    verifiedTop: number
    totalTop: number
    failures: { path: string; expectedOid: string; actualOid: string | null; reason: string }[]
    git: {
      branch: string
      ahead: number
      behind: number
      dirty: boolean
      workspace: 'managed' | 'cd'
      backing?: 'worktree' | 'clone'
      repos: []
    } | null
    error: string | null
    errorCode: string | null
    allowNetwork: boolean
  }> & { workspaceId: string; groupId: string; botId: string },
) {
  return {
    repoKey: null,
    sourceKind: 'group_repo' as const,
    sourcePath: null,
    path: `/home/alice/.gonggong/isolated/${o.workspaceId}`,
    branch: 'feat/w1',
    baseRef: 'main',
    targetCommit: '1111111111111111111111111111111111111111',
    backing: 'clone' as const,
    state: 'ready' as const,
    attempt: 1,
    revision: 1,
    verifiedTop: 11,
    totalTop: 11,
    failures: [],
    git: {
      branch: o.branch ?? 'feat/w1',
      ahead: 0,
      behind: 0,
      dirty: false,
      workspace: 'managed' as const,
      backing: 'clone' as const,
      repos: [],
    },
    error: null,
    errorCode: null,
    allowNetwork: false,
    ...o,
  }
}

describe('Isolated workspace lifecycle, atomic switch, and safety guards', () => {
  it('manages multi-instance creation, cancel/attempt isolation, autoSwitch bindCheck, reconnect reconciliation, and machine_repos exclusion', async () => {
    const w = await world()
    const repo = bareRepo()
    const rKey = repoKey(repo.url)
    const d = await daemon(w.a.token, w.a.machine.id)
    const g = (
      await w.asAlice.post<GroupDto>('/api/groups', {
        name: '多实例研发群',
        kind: 'group',
        memberIds: [w.bob.id],
        botIds: [w.aliceBot.id],
        repo: { url: repo.url, branch: 'main' },
      })
    ).body

    await t.db
      .update(groupBots)
      .set({ workspaceState: 'ready', workspacePath: '/home/alice/.gonggong/workspaces/g/b/app' })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))

    // Non-owner cannot create
    const forbid = await w.asBob.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces`, {
      sourceKind: 'group_repo',
      baseRef: 'main',
      branch: 'feat/w1',
      newBranch: true,
      requestId: 'req-forbid',
    })
    expect(forbid.status).toBe(403)

    // Initial GET lists managed workspace & capabilities
    const list0 = await w.asAlice.get<BotWorkspacesDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces`,
    )
    expect(list0.status).toBe(200)
    expect(list0.body).toMatchObject({
      activeKind: 'managed',
      activeWorkspaceId: null,
      bindingVersion: 1,
      capabilities: { worktreeSubmoduleGuard: true, isolatedWorkspace: true },
      instances: [],
    })

    // Create instance #1 with autoSwitch: true
    const createP1 = w.asAlice.post<WorkspaceInstanceDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces`,
      {
        sourceKind: 'group_repo',
        baseRef: 'main',
        branch: 'feat/w1',
        newBranch: true,
        autoSwitch: true,
        requestId: 'req-create-1',
      },
    )
    const cReq1 = await d.next('workspace.instance.create')
    const w1Id = String(cReq1.workspaceId)
    expect(cReq1).toMatchObject({
      groupId: g.id,
      botId: w.aliceBot.id,
      sourceKind: 'group_repo',
      baseRef: 'main',
      branch: 'feat/w1',
      newBranch: true,
      attempt: 1,
    })
    const cRes1 = await createP1
    expect(cRes1.status).toBe(200)
    expect(cRes1.body).toMatchObject({ id: w1Id, state: 'preparing', attempt: 1, revision: 0 })

    // Second creation while #1 is preparing fails with 409 (single active preparation per group/bot)
    const dupActive = await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces`, {
      sourceKind: 'group_repo',
      baseRef: 'main',
      branch: 'feat/w2',
      newBranch: true,
      requestId: 'req-create-dup',
    })
    expect(dupActive.status).toBe(409)

    // Cancel #1, retry increments attempt, stale (attempt: 1) event is ignored, attempt 2 becomes ready and auto-switches
    const cancelP = w.asAlice.post<WorkspaceInstanceDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/${w1Id}/cancel`,
    )
    const cancelMsg = await d.next('workspace.instance.cancel')
    expect(cancelMsg).toMatchObject({ workspaceId: w1Id })
    d.send({
      t: 'workspace.instance.state',
      requestId: null,
      instance: instanceRecord({
        workspaceId: w1Id,
        groupId: g.id,
        botId: w.aliceBot.id,
        repoKey: rKey,
        state: 'attention',
        attempt: 1,
        revision: 2,
        error: '已取消准备工作区',
        errorCode: 'cancelled',
      }),
    })
    const cancelRes = await cancelP
    expect(cancelRes.status).toBe(200)
    expect(cancelRes.body.state).toBe('attention')

    const retryRes = await w.asAlice.post<WorkspaceInstanceDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/${w1Id}/retry`,
      { autoSwitch: true, allowNetwork: true, requestId: 'req-retry-1' },
    )
    expect(retryRes.status).toBe(200)
    expect(retryRes.body).toMatchObject({ attempt: 2, state: 'preparing', allowNetwork: true })
    const rReq = await d.next('workspace.instance.retry')
    expect(rReq).toMatchObject({ workspaceId: w1Id, attempt: 2, allowNetwork: true })

    // Stale state from attempt 1 must be ignored
    d.send({
      t: 'workspace.instance.state',
      requestId: null,
      instance: instanceRecord({
        workspaceId: w1Id,
        groupId: g.id,
        botId: w.aliceBot.id,
        repoKey: rKey,
        state: 'ready',
        attempt: 1,
        revision: 99,
      }),
    })
    await new Promise((r) => setTimeout(r, 40))
    const [rowAfterStale] = await t.db
      .select({ state: workspaceInstances.state, attempt: workspaceInstances.attempt })
      .from(workspaceInstances)
      .where(eq(workspaceInstances.id, w1Id))
    expect(rowAfterStale).toEqual({ state: 'preparing', attempt: 2 })

    // Attempt 2 becomes ready -> server runs bindCheck and switches automatically
    d.send({
      t: 'workspace.instance.state',
      requestId: null,
      instance: instanceRecord({
        workspaceId: w1Id,
        groupId: g.id,
        botId: w.aliceBot.id,
        repoKey: rKey,
        state: 'ready',
        attempt: 2,
        revision: 1,
      }),
    })
    const bindChk = await d.next('workspace.instance.bindCheck')
    expect(bindChk).toMatchObject({ workspaceId: w1Id })
    d.send({
      t: 'workspace.instance.bindCheck.result',
      requestId: bindChk.requestId,
      leaseId: String(bindChk.leaseId),
      ok: true,
      instance: instanceRecord({
        workspaceId: w1Id,
        groupId: g.id,
        botId: w.aliceBot.id,
        repoKey: rKey,
        state: 'ready',
        attempt: 2,
        revision: 1,
      }),
      error: null,
    })

    await until(async () => {
      const [gb] = await t.db
        .select({ active: groupBots.activeWorkspaceId, ver: groupBots.bindingVersion })
        .from(groupBots)
        .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))
      return gb?.active === w1Id && gb.ver === 2
    })

    // Create second ready instance on the same group + bot without switching
    const c2P = w.asAlice.post<WorkspaceInstanceDto>(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces`, {
      sourceKind: 'group_repo',
      baseRef: 'main',
      branch: 'feat/w2',
      newBranch: true,
      autoSwitch: false,
      requestId: 'req-create-2',
    })
    const cReq2 = await d.next('workspace.instance.create')
    const w2Id = String(cReq2.workspaceId)
    await c2P
    d.send({
      t: 'workspace.instance.state',
      requestId: null,
      instance: instanceRecord({
        workspaceId: w2Id,
        groupId: g.id,
        botId: w.aliceBot.id,
        repoKey: rKey,
        branch: 'feat/w2',
        state: 'ready',
        attempt: 1,
        revision: 1,
      }),
    })
    await until(async () => {
      const [row] = await t.db
        .select({ state: workspaceInstances.state })
        .from(workspaceInstances)
        .where(eq(workspaceInstances.id, w2Id))
      return row?.state === 'ready'
    })

    // Same-key instance conflict when creating duplicate (same branch) unless force: true
    const sameConflict = await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces`, {
      sourceKind: 'group_repo',
      baseRef: 'main',
      branch: 'feat/w2',
      newBranch: true,
      requestId: 'req-create-same-conflict',
    })
    expect(sameConflict.status).toBe(409)

    // Reconnect reconciles via workspace.instance.list without polluting machine_repos
    await d.close()
    const d2 = await daemon(w.a.token, w.a.machine.id)
    const listReq = await d2.next('workspace.instance.list')
    d2.send({
      t: 'workspace.instance.list.result',
      requestId: listReq.requestId,
      instances: [
        instanceRecord({
          workspaceId: w1Id,
          groupId: g.id,
          botId: w.aliceBot.id,
          repoKey: rKey,
          branch: 'feat/w1',
          state: 'ready',
          attempt: 2,
          revision: 1,
        }),
        instanceRecord({
          workspaceId: w2Id,
          groupId: g.id,
          botId: w.aliceBot.id,
          repoKey: rKey,
          branch: 'feat/w2',
          state: 'ready',
          attempt: 1,
          revision: 1,
        }),
      ],
      error: null,
    })
    await new Promise((r) => setTimeout(r, 50))
    const mRepos = await t.db.select().from(machineRepos).where(eq(machineRepos.machineId, w.a.machine.id))
    expect(mRepos).toEqual([])

    // repo.found returns mixed paths -> server drops managed/isolated/local-wt/worktrees & instance paths
    const candP = w.asAlice.get<RepoCandidatesDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/repo-candidates`,
    )
    const findReq = await d2.next('repo.find')
    d2.send({
      t: 'repo.found',
      requestId: findReq.requestId,
      managedPath: '/home/alice/.gonggong/workspaces/g/b/app',
      paths: [
        `/home/alice/.gonggong/isolated/${w1Id}`,
        '/home/alice/.gonggong/local-wt/app/wt1',
        '/home/alice/.gonggong/worktrees/k/b1',
        '/Users/alice/code/real-clone',
      ],
      hasSubmodules: true,
    })
    const cand = await candP
    expect(cand.body.paths).toEqual(['/Users/alice/code/real-clone'])
    expect(cand.body.hasSubmodules).toBe(true)

    await d2.close()
  })

  it('rejects switching into attention (10/11 verified) instances and redacts paths/failures for non-owners', async () => {
    const w = await world()
    const repo = bareRepo()
    const rKey = repoKey(repo.url)
    const d = await daemon(w.a.token, w.a.machine.id)
    const bobGot = events(t, w.bob.id)
    const aliceGot = events(t, w.alice.id)

    const g = (
      await w.asAlice.post<GroupDto>('/api/groups', {
        name: '子模块失败测试群',
        kind: 'group',
        memberIds: [w.bob.id],
        botIds: [w.aliceBot.id],
        repo: { url: repo.url, branch: 'main' },
      })
    ).body

    const cP = w.asAlice.post<WorkspaceInstanceDto>(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces`, {
      sourceKind: 'group_repo',
      baseRef: 'main',
      branch: 'feat/broken-sub',
      newBranch: true,
      requestId: 'req-sub-broken',
    })
    const cReq = await d.next('workspace.instance.create')
    const wId = String(cReq.workspaceId)
    await cP

    d.send({
      t: 'workspace.instance.state',
      requestId: null,
      instance: instanceRecord({
        workspaceId: wId,
        groupId: g.id,
        botId: w.aliceBot.id,
        repoKey: rKey,
        branch: 'feat/broken-sub',
        state: 'attention',
        attempt: 1,
        revision: 3,
        verifiedTop: 10,
        totalTop: 11,
        failures: [
          {
            path: '/Users/alice/secret/apps/sub-broken',
            expectedOid: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
            actualOid: null,
            reason: 'missing',
          },
        ],
        git: null,
        error: '子模块 /Users/alice/secret/apps/sub-broken 拉取失败：/home/alice/.gonggong/isolated/secret',
        errorCode: 'submodule_incomplete',
      }),
    })

    await until(async () => {
      const [row] = await t.db
        .select({ state: workspaceInstances.state })
        .from(workspaceInstances)
        .where(eq(workspaceInstances.id, wId))
      return row?.state === 'attention'
    })

    // Switching into attention instance -> 409
    const switchBad = await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/switch`, {
      targetKind: 'isolated',
      workspaceId: wId,
      expectedBindingVersion: 1,
      confirmSharedExtraRepos: true,
    })
    expect(switchBad.status).toBe(409)

    // Owner sees full paths and failures
    const ownerView = await w.asAlice.get<BotWorkspacesDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces`,
    )
    expect(ownerView.status).toBe(200)
    expect(ownerView.body.instances[0]).toMatchObject({
      state: 'attention',
      verifiedTop: 10,
      totalTop: 11,
      failureCount: 1,
      redacted: false,
      path: `/home/alice/.gonggong/isolated/${wId}`,
    })
    expect(ownerView.body.instances[0]?.failures).toHaveLength(1)

    // Non-owner sees redacted view over REST and WS
    const bobView = await w.asBob.get<BotWorkspacesDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces`,
    )
    expect(bobView.status).toBe(200)
    expect(bobView.body.instances[0]).toMatchObject({
      state: 'attention',
      verifiedTop: 10,
      totalTop: 11,
      failureCount: 1,
      failures: [],
      path: null,
      sourcePath: null,
      redacted: true,
    })
    expect(JSON.stringify(bobView.body)).not.toContain('/Users/alice/')
    expect(JSON.stringify(bobView.body)).not.toContain('/home/alice/')

    await until(() => bobGot.some((e) => e.t === 'group.workspaceInstance'))
    const bobWsEvt = bobGot.findLast((e) => e.t === 'group.workspaceInstance')
    expect(JSON.stringify(bobWsEvt)).not.toContain('/Users/alice/')
    expect(JSON.stringify(bobWsEvt)).not.toContain('/home/alice/')
    expect(aliceGot.some((e) => e.t === 'group.workspaceInstance' && JSON.stringify(e).includes(wId))).toBe(
      true,
    )

    await d.close()
  })

  it('rejects switch during live/finalizing/waiting runs and stale expectedBindingVersion, and ignores stale RunDone sessionId/gitStatus', async () => {
    const w = await world()
    const repo = bareRepo()
    const rKey = repoKey(repo.url)
    const d = await daemon(w.a.token, w.a.machine.id)
    const g = (
      await w.asAlice.post<GroupDto>('/api/groups', {
        name: '并发与迟到保护群',
        kind: 'group',
        botIds: [w.aliceBot.id],
        repo: { url: repo.url, branch: 'main' },
      })
    ).body

    const w1Id = randomUUID()
    const w2Id = randomUUID()
    const [w1, w2] = await t.db
      .insert(workspaceInstances)
      .values([
        {
          id: w1Id,
          machineId: w.a.machine.id,
          groupId: g.id,
          botId: w.aliceBot.id,
          repoKey: rKey,
          sourceKind: 'group_repo',
          path: `/home/alice/.gonggong/isolated/${w1Id}`,
          baseRef: 'main',
          branch: 'feat/live-1',
          newBranch: true,
          backing: 'clone',
          state: 'ready',
          requestId: 'seed-live-1',
          attempt: 1,
          revision: 1,
        },
        {
          id: w2Id,
          machineId: w.a.machine.id,
          groupId: g.id,
          botId: w.aliceBot.id,
          repoKey: rKey,
          sourceKind: 'group_repo',
          path: `/home/alice/.gonggong/isolated/${w2Id}`,
          baseRef: 'main',
          branch: 'feat/live-2',
          newBranch: true,
          backing: 'clone',
          state: 'ready',
          requestId: 'seed-live-2',
          attempt: 1,
          revision: 1,
        },
      ])
      .returning()

    await t.db
      .update(groupBots)
      .set({ workspaceState: 'ready', activeWorkspaceId: w1!.id, bindingVersion: 2 })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))

    // Trigger a live run and inspect RunStart payload (cdPath: null + workspaceId + bindingVersion)
    const [m1] = await t.db
      .insert(messages)
      .values({ groupId: g.id, kind: 'user', authorUserId: w.alice.id, body: '@bot run' })
      .returning()
    await rerunFor(t.ctx, m1!, [w.aliceBot.id])
    const start1 = await d.next<RunStart>('run.start')
    expect(start1.workspace).toMatchObject({
      cdPath: null,
      workspaceId: w1!.id,
      bindingVersion: 2,
    })
    const [snapRun] = await t.db
      .select({ wsId: runs.workspaceInstanceId, ver: runs.bindingVersion })
      .from(runs)
      .where(eq(runs.id, start1.runId))
    expect(snapRun).toEqual({ wsId: w1!.id, ver: 2 })

    // Switching while run is running -> 409
    const busySwitch = await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/switch`, {
      targetKind: 'isolated',
      workspaceId: w2!.id,
      expectedBindingVersion: 2,
    })
    expect(busySwitch.status).toBe(409)

    // Suppose run entered 'awaiting_approval' -> still 409
    await t.db.update(runs).set({ status: 'awaiting_approval' }).where(eq(runs.id, start1.runId))
    const waitingSwitch = await w.asAlice.post(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/switch`,
      {
        targetKind: 'isolated',
        workspaceId: w2!.id,
        expectedBindingVersion: 2,
      },
    )
    expect(waitingSwitch.status).toBe(409)

    // Suppose run is finalizing -> still 409
    await t.db.update(runs).set({ status: 'completed', finalizing: true }).where(eq(runs.id, start1.runId))
    const finalizingSwitch = await w.asAlice.post(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/switch`,
      {
        targetKind: 'isolated',
        workspaceId: w2!.id,
        expectedBindingVersion: 2,
      },
    )
    expect(finalizingSwitch.status).toBe(409)

    // Move run back to running (finalizing: false), simulate a binding advancement in DB to test stale RunDone writeback guard
    await t.db.update(runs).set({ status: 'running', finalizing: false }).where(eq(runs.id, start1.runId))
    await t.db
      .update(groupBots)
      .set({ activeWorkspaceId: w2!.id, bindingVersion: 3, sessionId: 'fresh-w2-session' })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))

    // Stale expectedBindingVersion (2 vs 3) -> 409
    const staleVersion = await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/switch`, {
      targetKind: 'isolated',
      workspaceId: w1!.id,
      expectedBindingVersion: 2,
    })
    expect(staleVersion.status).toBe(409)

    // Late run.done from bindingVersion 2 completes run reply, but does NOT overwrite bindingVersion 3 sessionId/gitStatus
    d.send({
      t: 'run.done',
      runId: start1.runId,
      outcome: 'completed',
      reply: 'late reply',
      filesChanged: 0,
      usage: null,
      sessionId: 'stale-w1-session',
      newSessionReason: null,
      error: null,
      git: {
        branch: 'feat/live-1',
        ahead: 0,
        behind: 0,
        dirty: true,
        workspace: 'managed',
        backing: 'clone',
        repos: [],
      },
      patch: null,
      appendsApplied: 0,
    })
    await until(async () => {
      const [r] = await t.db.select({ status: runs.status }).from(runs).where(eq(runs.id, start1.runId))
      return r?.status === 'completed'
    })
    const [gbAfterLate] = await t.db
      .select({
        sessionId: groupBots.sessionId,
        gitStatus: groupBots.gitStatus,
        ver: groupBots.bindingVersion,
      })
      .from(groupBots)
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))
    expect(gbAfterLate?.ver).toBe(3)
    expect(gbAfterLate?.sessionId).toBe('fresh-w2-session')
    expect(gbAfterLate?.gitStatus).toBeNull()

    await d.close()
  })

  it('scopes thread_sessions reset to current group when switching workspace while sparing other groups', async () => {
    const w = await world()
    const repo = bareRepo()
    const rKey = repoKey(repo.url)
    const d = await daemon(w.a.token, w.a.machine.id)
    const gA = (
      await w.asAlice.post<GroupDto>('/api/groups', {
        name: '群 A',
        kind: 'group',
        botIds: [w.aliceBot.id],
        repo: { url: repo.url, branch: 'main' },
      })
    ).body
    const gB = (
      await w.asAlice.post<GroupDto>('/api/groups', {
        name: '群 B',
        kind: 'group',
        botIds: [w.aliceBot.id],
        repo: { url: repo.url, branch: 'main' },
      })
    ).body

    const [rootA, rootB] = await t.db
      .insert(messages)
      .values([
        { groupId: gA.id, kind: 'user', authorUserId: w.alice.id, body: 'A thread' },
        { groupId: gB.id, kind: 'user', authorUserId: w.alice.id, body: 'B thread' },
      ])
      .returning()
    await t.db.insert(threadSessions).values([
      { rootMessageId: rootA!.id, botId: w.aliceBot.id, sessionId: 'thread-sess-a', contextSeq: 1 },
      { rootMessageId: rootB!.id, botId: w.aliceBot.id, sessionId: 'thread-sess-b', contextSeq: 1 },
    ])
    await t.db
      .update(groupBots)
      .set({ workspaceState: 'ready', sessionId: 'main-sess-a' })
      .where(and(eq(groupBots.groupId, gA.id), eq(groupBots.botId, w.aliceBot.id)))
    await t.db
      .update(groupBots)
      .set({ workspaceState: 'ready', sessionId: 'main-sess-b' })
      .where(and(eq(groupBots.groupId, gB.id), eq(groupBots.botId, w.aliceBot.id)))

    const wScopeId = randomUUID()
    const [wA] = await t.db
      .insert(workspaceInstances)
      .values({
        id: wScopeId,
        machineId: w.a.machine.id,
        groupId: gA.id,
        botId: w.aliceBot.id,
        repoKey: rKey,
        sourceKind: 'group_repo',
        path: `/home/alice/.gonggong/isolated/${wScopeId}`,
        baseRef: 'main',
        branch: 'feat/scope-a',
        newBranch: true,
        backing: 'clone',
        state: 'ready',
        requestId: 'seed-scope-a',
        attempt: 1,
        revision: 1,
      })
      .returning()

    const swP = w.asAlice.post<BotWorkspacesDto>(
      `/api/groups/${gA.id}/bots/${w.aliceBot.id}/workspaces/switch`,
      {
        targetKind: 'isolated',
        workspaceId: wA!.id,
        expectedBindingVersion: 1,
      },
    )
    const chk = await d.next('workspace.instance.bindCheck')
    d.send({
      t: 'workspace.instance.bindCheck.result',
      requestId: chk.requestId,
      leaseId: String(chk.leaseId),
      ok: true,
      instance: instanceRecord({
        workspaceId: wA!.id,
        groupId: gA.id,
        botId: w.aliceBot.id,
        repoKey: rKey,
        path: `/home/alice/.gonggong/isolated/${wScopeId}`,
        branch: 'feat/scope-a',
      }),
      error: null,
    })
    const swRes = await swP
    expect(swRes.status).toBe(200)
    expect(swRes.body.activeKind).toBe('isolated')

    const [gbA] = await t.db
      .select({ sessionId: groupBots.sessionId })
      .from(groupBots)
      .where(and(eq(groupBots.groupId, gA.id), eq(groupBots.botId, w.aliceBot.id)))
    const [gbB] = await t.db
      .select({ sessionId: groupBots.sessionId })
      .from(groupBots)
      .where(and(eq(groupBots.groupId, gB.id), eq(groupBots.botId, w.aliceBot.id)))
    const [tsA] = await t.db
      .select({ sessionId: threadSessions.sessionId })
      .from(threadSessions)
      .where(eq(threadSessions.rootMessageId, rootA!.id))
    const [tsB] = await t.db
      .select({ sessionId: threadSessions.sessionId })
      .from(threadSessions)
      .where(eq(threadSessions.rootMessageId, rootB!.id))

    expect(gbA?.sessionId).toBeNull()
    expect(tsA?.sessionId).toBeNull()
    expect(gbB?.sessionId).toBe('main-sess-b')
    expect(tsB?.sessionId).toBe('thread-sess-b')

    await d.close()
  })

  it('suspends personal extraDirs while preserving shared repoPaths, blocks overlap, handles remove/restore, and exempts active isolated workspaces from workBranch rewrite', async () => {
    const w = await world()
    const repo = bareRepo()
    const extra = bareRepo()
    const rKey = repoKey(repo.url)
    const d = await daemon(w.a.token, w.a.machine.id)
    const g = (
      await w.asAlice.post<GroupDto>('/api/groups', {
        name: '隔离额外目录群',
        kind: 'group',
        botIds: [w.aliceBot.id],
        repo: { url: repo.url, branch: 'main' },
      })
    ).body
    const [extraRow] = await t.db
      .insert(groupRepos)
      .values({ groupId: g.id, url: extra.url, baseBranch: 'main', isPrimary: false })
      .returning()

    const wExtraId = randomUUID()
    const isolatedPath = `/home/alice/.gonggong/isolated/${wExtraId}`
    await t.db.insert(workspaceInstances).values({
      id: wExtraId,
      machineId: w.a.machine.id,
      groupId: g.id,
      botId: w.aliceBot.id,
      repoKey: rKey,
      sourceKind: 'group_repo',
      path: isolatedPath,
      baseRef: 'main',
      branch: 'feat/iso-extra',
      newBranch: true,
      backing: 'clone',
      state: 'ready',
      requestId: 'seed-extra-1',
      attempt: 1,
      revision: 1,
    })

    // Case 1: repoPaths overlap rejects switch with 409
    await t.db
      .update(groupBots)
      .set({
        workspaceState: 'ready',
        workspacePath: '/home/alice/.gonggong/workspaces/g/b/app',
        extraDirs: ['/Users/alice/personal-notes'],
        repoPaths: { [extraRow!.id]: isolatedPath },
      })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))

    const overlapSw = await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/switch`, {
      targetKind: 'isolated',
      workspaceId: wExtraId,
      expectedBindingVersion: 1,
      confirmSharedExtraRepos: true,
    })
    expect(overlapSw.status).toBe(409)

    // Fix repoPaths to non-overlapping local clone; confirmSharedExtraRepos omitted -> 409; true -> 200
    await t.db
      .update(groupBots)
      .set({ repoPaths: { [extraRow!.id]: '/Users/alice/code/extra-clone' } })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))

    const unconfirmedSw = await w.asAlice.post(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/switch`,
      {
        targetKind: 'isolated',
        workspaceId: wExtraId,
        expectedBindingVersion: 1,
      },
    )
    expect(unconfirmedSw.status).toBe(409)

    const swIsoP = w.asAlice.post<BotWorkspacesDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/switch`,
      {
        targetKind: 'isolated',
        workspaceId: wExtraId,
        expectedBindingVersion: 1,
        confirmSharedExtraRepos: true,
      },
    )
    const chk = await d.next('workspace.instance.bindCheck')
    d.send({
      t: 'workspace.instance.bindCheck.result',
      requestId: chk.requestId,
      leaseId: String(chk.leaseId),
      ok: true,
      instance: instanceRecord({
        workspaceId: wExtraId,
        groupId: g.id,
        botId: w.aliceBot.id,
        repoKey: rKey,
        path: isolatedPath,
        branch: 'feat/iso-extra',
        git: null,
      }),
      error: null,
    })
    const swIsoRes = await swIsoP
    expect(swIsoRes.status).toBe(200)
    expect(swIsoRes.body.extraDirsSuspended).toBe(true)

    // Removing the active workspace fails with 409
    const rmActive = await w.asAlice.post(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/${wExtraId}/remove`,
      {},
    )
    expect(rmActive.status).toBe(409)

    // Updating group_repos.workBranch does NOT dispatch workspace.ensure to overwrite active isolated workspace
    const wbRes = await w.asAlice.patch(`/api/groups/${g.id}/repo`, {
      url: repo.url,
      branch: 'main',
      workBranch: 'feat/group-new',
    })
    expect(wbRes.status).toBe(200)
    await new Promise((r) => setTimeout(r, 80))
    expect(d.seen.some((m) => m.t === 'workspace.ensure')).toBe(false)

    // Triggering a run drops personal extraDirs while preserving shared extra repo mapping
    const [m1] = await t.db
      .insert(messages)
      .values({ groupId: g.id, kind: 'user', authorUserId: w.alice.id, body: '@bot check dirs' })
      .returning()
    await rerunFor(t.ctx, m1!, [w.aliceBot.id])
    const rsIso = await d.next<RunStart>('run.start')
    expect(rsIso.workspace).toMatchObject({
      cdPath: null,
      workspaceId: wExtraId,
      extraDirs: ['/Users/alice/code/extra-clone'],
      extraRepos: [],
    })
    expect(rsIso.workspace.extraDirs).not.toContain('/Users/alice/personal-notes')
    d.send({
      t: 'run.done',
      runId: rsIso.runId,
      outcome: 'completed',
      reply: 'ok',
      filesChanged: 0,
      usage: null,
      sessionId: null,
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await until(async () => {
      const [r] = await t.db
        .select({ status: runs.status, finalizing: runs.finalizing })
        .from(runs)
        .where(eq(runs.id, rsIso.runId))
      return r?.status === 'completed' && !r.finalizing
    })

    // Switch back to managed -> personal extraDirs restored in botWorkspaces and RunStart
    const swManagedP = w.asAlice.post<BotWorkspacesDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/switch`,
      { targetKind: 'managed', expectedBindingVersion: 2 },
    )
    const ensManaged = await d.next('workspace.ensure')
    d.send({
      t: 'workspace.state',
      groupId: g.id,
      botId: w.aliceBot.id,
      requestId: ensManaged.requestId,
      state: 'ready',
      path: '/home/alice/.gonggong/workspaces/g/b/app',
      git: null,
      error: null,
      reason: null,
      remotes: [],
    })
    const swManaged = await swManagedP
    expect(swManaged.status).toBe(200)
    expect(swManaged.body.extraDirsSuspended).toBe(false)
    await until(async () => {
      const [gb] = await t.db
        .select({ state: groupBots.workspaceState })
        .from(groupBots)
        .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))
      return gb?.state === 'ready'
    })

    // Remove inactive instance -> hidden from list, does not resurrect on reconnect, can restore explicitly
    const rmP = w.asAlice.post<WorkspaceInstanceDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/${wExtraId}/remove`,
      {},
    )
    const rmReq = await d.next('workspace.instance.remove')
    expect(rmReq).toMatchObject({ workspaceId: wExtraId, restore: false })
    d.send({
      t: 'workspace.instance.remove.result',
      requestId: rmReq.requestId,
      instance: instanceRecord({
        workspaceId: wExtraId,
        groupId: g.id,
        botId: w.aliceBot.id,
        repoKey: rKey,
        path: isolatedPath,
        branch: 'feat/iso-extra',
        state: 'removed',
      }),
      error: null,
    })
    const rmRes = await rmP
    expect(rmRes.status).toBe(200)
    expect(rmRes.body.state).toBe('removed')

    const afterRm = await w.asAlice.get<BotWorkspacesDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces`,
    )
    expect(afterRm.body.instances.some((i) => i.id === wExtraId)).toBe(false)

    // Reconnect reconciliation must not resurrect removed row
    await d.close()
    const d2 = await daemon(w.a.token, w.a.machine.id)
    const listReq = await d2.next('workspace.instance.list')
    d2.send({
      t: 'workspace.instance.list.result',
      requestId: listReq.requestId,
      instances: [
        instanceRecord({
          workspaceId: wExtraId,
          groupId: g.id,
          botId: w.aliceBot.id,
          repoKey: rKey,
          path: isolatedPath,
          state: 'ready',
        }),
      ],
      error: null,
    })
    await new Promise((r) => setTimeout(r, 50))
    const [stillRemoved] = await t.db
      .select({ state: workspaceInstances.state })
      .from(workspaceInstances)
      .where(eq(workspaceInstances.id, wExtraId))
    expect(stillRemoved?.state).toBe('removed')

    // Explicit restore succeeds
    const restoreP = w.asAlice.post<WorkspaceInstanceDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/${wExtraId}/remove`,
      { restore: true },
    )
    const restoreReq = await d2.next('workspace.instance.remove')
    expect(restoreReq).toMatchObject({ workspaceId: wExtraId, restore: true })
    d2.send({
      t: 'workspace.instance.remove.result',
      requestId: restoreReq.requestId,
      instance: instanceRecord({
        workspaceId: wExtraId,
        groupId: g.id,
        botId: w.aliceBot.id,
        repoKey: rKey,
        path: isolatedPath,
        branch: 'feat/iso-extra',
        state: 'ready',
      }),
      error: null,
    })
    const restoreRes = await restoreP
    expect(restoreRes.status).toBe(200)
    expect(restoreRes.body.state).toBe('ready')

    await d2.close()
  })

  it('guards downgraded daemons, legacy /cd into isolated dirs, and redacts branch_in_use_by_worktree & bot-states errors', async () => {
    const w = await world()
    const repo = bareRepo()
    const rKey = repoKey(repo.url)
    const g = (
      await w.asAlice.post<GroupDto>('/api/groups', {
        name: '兼容与脱敏群',
        kind: 'group',
        memberIds: [w.bob.id],
        botIds: [w.aliceBot.id],
        repo: { url: repo.url, branch: 'main' },
      })
    ).body

    const wCompatId = randomUUID()
    const wCompatPath = `/home/alice/.gonggong/isolated/${wCompatId}`
    await t.db.insert(workspaceInstances).values({
      id: wCompatId,
      machineId: w.a.machine.id,
      groupId: g.id,
      botId: w.aliceBot.id,
      repoKey: rKey,
      sourceKind: 'group_repo',
      path: wCompatPath,
      baseRef: 'main',
      branch: 'feat/compat',
      newBranch: true,
      backing: 'clone',
      state: 'ready',
      requestId: 'seed-compat-1',
      attempt: 1,
      revision: 1,
    })
    await t.db
      .update(groupBots)
      .set({
        workspaceState: 'ready',
        activeWorkspaceId: wCompatId,
        bindingVersion: 2,
        workspacePath: '/Users/alice/secret/cd-dir',
        cdPath: '/Users/alice/secret/cd-dir',
        workspaceError: '目录不存在：/Users/alice/secret/cd-dir',
      })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))

    // Non-owner bot-states hides local path & raw workspaceError; owner sees them
    const bobStates = await w.asBob.get<GroupBotStateDto[]>(`/api/groups/${g.id}/bot-states`)
    expect(JSON.stringify(bobStates.body)).not.toContain('/Users/alice/secret/cd-dir')
    const aliceStates = await w.asAlice.get<GroupBotStateDto[]>(`/api/groups/${g.id}/bot-states`)
    expect(aliceStates.body[0]?.path).toBe('/Users/alice/secret/cd-dir')

    // Downgraded daemon (without 'isolatedWorkspace') holds runs and returns 409 on isolated routes & git actions
    const dOld = await daemon(w.a.token, w.a.machine.id, [
      'worktree',
      'gitOps',
      'gitOps2',
      'gitOps3',
      'gitOps4',
    ])
    const [mOld] = await t.db
      .insert(messages)
      .values({ groupId: g.id, kind: 'user', authorUserId: w.alice.id, body: '@bot downgraded' })
      .returning()
    await rerunFor(t.ctx, mOld!, [w.aliceBot.id])
    await new Promise((r) => setTimeout(r, 60))
    expect(dOld.seen.some((m) => m.t === 'run.start')).toBe(false)
    expect(
      await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces`, {
        sourceKind: 'group_repo',
        baseRef: 'main',
        branch: 'feat/new',
        newBranch: true,
        requestId: 'req-old-create',
      }),
    ).toMatchObject({ status: 409 })
    expect(
      await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/git/actions`, {
        action: 'checkout',
        branch: 'main',
      }),
    ).toMatchObject({ status: 409 })
    expect(await w.asAlice.get(`/api/groups/${g.id}/bots/${w.aliceBot.id}/git/refs`)).toMatchObject({
      status: 409,
    })
    await dOld.close()

    // Full daemon: PUT /workspace rejects managed/isolated dirs, and branch_in_use_by_worktree sanitizes paths for non-owners
    const d = await daemon(w.a.token, w.a.machine.id)
    const cdIso = await w.asAlice.put(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspace`, {
      path: wCompatPath,
    })
    expect(cdIso.status).toBe(409)

    const actP = w.asAlice.post<GitOperationDto>(`/api/groups/${g.id}/bots/${w.aliceBot.id}/git/actions`, {
      action: 'checkout',
      branch: 'feat/occupied',
    })
    const actReq = await d.next('git.action')
    d.send({
      t: 'git.action.result',
      requestId: actReq.requestId,
      ok: false,
      busy: false,
      output: '',
      error: '分支 feat/occupied 已被其他工作树占用：/Users/alice/secret/other-wt',
      detail: {
        code: 'branch_in_use_by_worktree',
        paths: ['/Users/alice/secret/other-wt'],
        ahead: null,
        behind: null,
        updated: null,
        commands: [],
      },
    })
    const actRes = await actP
    expect(actRes.body.detail?.paths).toEqual(['/Users/alice/secret/other-wt'])

    const bobOps = await w.asBob.get<{ operations: GitOperationDto[] }>(`/api/groups/${g.id}/git/operations`)
    expect(bobOps.status).toBe(200)
    expect(JSON.stringify(bobOps.body)).not.toContain('/Users/alice/secret/other-wt')
    expect(bobOps.body.operations[0]?.detail?.paths).toEqual([])

    await d.close()
  })

  it('localizes workspace fallbacks, unified copy, and known daemon errors under Accept-Language: en', async () => {
    const w = await world()
    const repo = bareRepo()
    const g = (
      await w.asAlice.post<GroupDto>('/api/groups', {
        name: '英文报错测试群',
        kind: 'group',
        memberIds: [w.bob.id],
        botIds: [w.aliceBot.id],
        repo: { url: repo.url, branch: 'main' },
      })
    ).body
    const aliceCookie = await t.seed.cookie(w.alice.id)
    const d = await daemon(w.a.token, w.a.machine.id)
    const enPost = (url: string, payload?: object) =>
      t.app.inject({
        method: 'POST',
        url,
        headers: { cookie: aliceCookie, 'accept-language': 'en' },
        payload,
      })

    // 1. Unified DM/group cache copy on migrateWorkspaceToWorktree + migrate-worktree daemon error translation
    const { migrateWorkspaceToWorktree } = await import('../src/modules/workspaces/provision.js')
    const dmGroup = await t.seed.group({ createdBy: w.bob.id, kind: 'dm', botIds: [w.aliceBot.id] })
    await t.db
      .insert(groupRepos)
      .values({ groupId: dmGroup.id, url: repo.url, baseBranch: 'main', isPrimary: true })
    await expect(migrateWorkspaceToWorktree(t.ctx, dmGroup.id, w.aliceBot.id)).rejects.toThrow(
      '当前群或私聊不支持共享工作树缓存',
    )

    await t.db
      .update(groupBots)
      .set({ workspaceState: 'ready', workspacePath: '/home/alice/.gonggong/workspaces/g/b/app' })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))
    const migErrP = enPost(`/api/groups/${g.id}/bots/${w.aliceBot.id}/migrate-worktree`, {})
    const migReq = await d.next('workspace.migrate')
    d.send({
      t: 'workspace.migrate.result',
      requestId: migReq.requestId,
      path: null,
      error: '工作区不是 Git 仓库',
    })
    const migErr = await migErrP
    expect(migErr.statusCode).toBe(409)
    expect((migErr.json() as { message?: string }).message).toBe('Workspace is not a Git repository')

    // 2. Unified isolated dir guard error
    const instId = randomUUID()
    const instPath = `/home/alice/.gonggong/isolated/${instId}`
    await t.db.insert(workspaceInstances).values({
      id: instId,
      machineId: w.a.machine.id,
      groupId: g.id,
      botId: w.aliceBot.id,
      repoKey: repoKey(repo.url),
      sourceKind: 'group_repo',
      path: instPath,
      baseRef: 'main',
      branch: 'feat/en-err',
      newBranch: true,
      backing: 'clone',
      state: 'ready',
      requestId: 'seed-en-1',
      attempt: 1,
      revision: 1,
    })
    const localFromIso = await enPost(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces`, {
      sourceKind: 'local_path',
      localPath: instPath,
      baseRef: 'main',
      branch: 'feat/from-iso',
      newBranch: true,
      requestId: 'req-en-iso',
    })
    expect(localFromIso.statusCode).toBe(409)
    expect((localFromIso.json() as { message?: string }).message).toBe(
      'Cannot derive an isolated workspace from a managed or isolated workspace directory',
    )

    // 3. bindCheck fallback & daemon known error translation + raw error passthrough
    const swFallbackP = enPost(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/switch`, {
      targetKind: 'isolated',
      workspaceId: instId,
      expectedBindingVersion: 1,
    })
    const chkReq1 = await d.next('workspace.instance.bindCheck')
    d.send({
      t: 'workspace.instance.bindCheck.result',
      requestId: chkReq1.requestId,
      leaseId: String(chkReq1.leaseId),
      ok: false,
      instance: null,
      error: null,
    })
    const swFallback = await swFallbackP
    expect(swFallback.statusCode).toBe(409)
    expect((swFallback.json() as { message?: string }).message).toBe(
      'Workspace is not ready or failed validation; cannot switch',
    )

    const swKnownP = enPost(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/switch`, {
      targetKind: 'isolated',
      workspaceId: instId,
      expectedBindingVersion: 1,
    })
    const chkReq2 = await d.next('workspace.instance.bindCheck')
    d.send({
      t: 'workspace.instance.bindCheck.result',
      requestId: chkReq2.requestId,
      leaseId: String(chkReq2.leaseId),
      ok: false,
      instance: null,
      error: '独立工作区尚未就绪',
    })
    const swKnown = await swKnownP
    expect(swKnown.statusCode).toBe(409)
    expect((swKnown.json() as { message?: string }).message).toBe('Isolated workspace is not ready')

    // 4. remove fallback localized in English
    const rmFailP = enPost(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/${instId}/remove`, {
      restore: false,
    })
    const rmReq = await d.next('workspace.instance.remove')
    d.send({
      t: 'workspace.instance.remove.result',
      requestId: rmReq.requestId,
      instance: null,
      error: null,
    })
    const rmFail = await rmFailP
    expect(rmFail.statusCode).toBe(409)
    expect((rmFail.json() as { message?: string }).message).toBe('Failed to remove workspace')

    // 5. git.routes translateKnown vs raw stderr passthrough
    const dirBadP = enPost(`/api/machines/${w.a.machine.id}/dirs`, { parent: '/tmp', name: 'x' })
    const dirReq = await d.next('dir.create')
    d.send({ t: 'dir.create.result', requestId: dirReq.requestId, path: null, error: '目标目录不存在' })
    const dirBad = await dirBadP
    expect(dirBad.statusCode).toBe(400)
    expect((dirBad.json() as { message?: string }).message).toBe('Target directory does not exist')

    // 6. Unified busy run error
    const [mBusy] = await t.db
      .insert(messages)
      .values({ groupId: g.id, kind: 'user', authorUserId: w.alice.id, body: '@bot busy' })
      .returning()
    await rerunFor(t.ctx, mBusy!, [w.aliceBot.id])
    const busyStart = await d.next<RunStart>('run.start')
    const busySw = await enPost(`/api/groups/${g.id}/bots/${w.aliceBot.id}/workspaces/switch`, {
      targetKind: 'isolated',
      workspaceId: instId,
      expectedBindingVersion: 1,
    })
    expect(busySw.statusCode).toBe(409)
    expect((busySw.json() as { message?: string }).message).toBe(
      '小王的 Claude is running or finalizing; wait for it to finish before switching workspaces',
    )
    d.send({
      t: 'run.done',
      runId: busyStart.runId,
      outcome: 'completed',
      reply: 'done',
      filesChanged: 0,
      usage: null,
      sessionId: null,
      newSessionReason: null,
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })

    await d.close()
  })
})
