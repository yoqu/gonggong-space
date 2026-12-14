import {
  type GitOperationDto,
  type GitRefsDto,
  type GitWorktreesDto,
  type GroupBotStateDto,
  type GroupDto,
  PROTOCOL_VERSION,
  type RepoCandidatesDto,
  type RunStart,
  type ServerToDaemon,
  type ToolCallRes,
  type WorkspaceRepair,
} from '@gonggong/protocol'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { botShares, groupBots, groupMembers, groupRepos, groups, messages, runs } from '../src/db/schema.js'
import { rerunFor } from '../src/modules/runs/trigger.js'
import { canUseWorktree, ensureWorkspace } from '../src/modules/workspaces/provision.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'
import { bareRepo } from './support/git.js'
import { client, events } from './support/http.js'

type WorkspaceEnsureMsg = Extract<ServerToDaemon, { t: 'workspace.ensure' }>

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

type Msg = Record<string, unknown> & { t: string; requestId?: string }

async function daemon(
  token: string,
  machineId: string,
  features: string[] = ['worktree', 'worktreeSubmoduleGuard', 'gitOps', 'gitOps2', 'gitOps3', 'gitOps4'],
) {
  const ws = t.ws('/ws/daemon')
  const box = inbox(ws)
  await box.opened
  ws.send(
    JSON.stringify({
      t: 'hello',
      protocol: PROTOCOL_VERSION,
      token,
      daemonVersion: '0.2.0',
      machine: { name: 'mbp', os: 'macos', arch: 'aarch64' },
      agents: [],
      features,
    }),
  )
  expect(await box.next()).toMatchObject({ t: 'welcome' })
  return {
    send: (m: unknown) => ws.send(JSON.stringify(m)),
    next: async <T extends Msg = Msg>(type?: string): Promise<T> => {
      while (true) {
        const m = await box.next<Msg>()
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
  const charlie = await t.seed.user({ name: '赵敏' })
  const a = await t.seed.machine(alice.id)
  const b = await t.seed.machine(bob.id)
  const aliceBot = await t.seed.bot({ ownerId: alice.id, name: '小王的 Claude', machineId: a.machine.id })
  const bobBot = await t.seed.bot({ ownerId: bob.id, name: '陈晨的 Codex', machineId: b.machine.id })
  const asAlice = client(t, await t.seed.cookie(alice.id))
  const asBob = client(t, await t.seed.cookie(bob.id))
  const asCharlie = client(t, await t.seed.cookie(charlie.id))
  return { alice, bob, charlie, a, b, aliceBot, bobBot, asAlice, asBob, asCharlie }
}

describe('D1 Option C allowWorktree predicate', () => {
  it('allows worktree for regular groups and owner DMs, denies non-owner DMs even without bot_shares, and denies daemons lacking the feature', async () => {
    const w = await world()
    const repo = bareRepo()

    // Regular group containing aliceBot
    const regular = await t.seed.group({
      createdBy: w.alice.id,
      name: '研发群',
      memberIds: [w.bob.id],
      botIds: [w.aliceBot.id],
    })
    await t.db.insert(groupRepos).values({ groupId: regular.id, url: repo.url, baseBranch: 'main' })

    // Owner DM (alice is member and owner of aliceBot)
    const ownerDm = await t.seed.group({
      createdBy: w.alice.id,
      kind: 'dm',
      name: '小王的 Claude',
      botIds: [w.aliceBot.id],
    })
    await t.db.insert(groupRepos).values({ groupId: ownerDm.id, url: repo.url, baseBranch: 'main' })

    // Non-owner DM (bob opened DM with aliceBot; alice is NOT a member of this DM, and bot_shares is absent/revoked)
    const sharedDm = await t.seed.group({
      createdBy: w.bob.id,
      kind: 'dm',
      name: '小王的 Claude',
      botIds: [w.aliceBot.id],
    })
    await t.db.insert(groupRepos).values({ groupId: sharedDm.id, url: repo.url, baseBranch: 'main' })
    // Verify alice is not in group_members and bot_shares is empty
    const shareRows = await t.db.select().from(botShares)
    expect(shareRows).toHaveLength(0)
    const ownerInSharedDm = await t.db
      .select()
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, sharedDm.id), eq(groupMembers.userId, w.alice.id)))
    expect(ownerInSharedDm).toHaveLength(0)

    // Mark workspaces ready before connecting daemons so reconnect catch-up doesn't enqueue extra workspace.ensure frames
    await t.db.update(groupBots).set({ workspaceState: 'ready' }).where(eq(groupBots.botId, w.aliceBot.id))

    // 1) Daemon WITHOUT 'worktree' feature -> false everywhere
    const dOld = await daemon(w.a.token, w.a.machine.id, ['gitOps'])
    expect(await canUseWorktree(t.ctx, regular.id, w.aliceBot.id)).toBe(false)
    expect(await canUseWorktree(t.ctx, ownerDm.id, w.aliceBot.id)).toBe(false)
    expect(await canUseWorktree(t.ctx, sharedDm.id, w.aliceBot.id)).toBe(false)
    await dOld.close()

    // 2) Daemon WITH 'worktree' feature -> true for regular & ownerDm, false for sharedDm
    const d = await daemon(w.a.token, w.a.machine.id, ['worktree', 'gitOps'])
    expect(await canUseWorktree(t.ctx, regular.id, w.aliceBot.id)).toBe(true)
    expect(await canUseWorktree(t.ctx, ownerDm.id, w.aliceBot.id)).toBe(true)
    expect(await canUseWorktree(t.ctx, sharedDm.id, w.aliceBot.id)).toBe(false)

    // Verify allowWorktree flows into workspace.ensure for regular group vs shared DM
    await ensureWorkspace(t.ctx, regular.id, w.aliceBot)
    const ensureRegular = await d.next<WorkspaceEnsureMsg>('workspace.ensure')
    expect(ensureRegular.allowWorktree).toBe(true)

    await ensureWorkspace(t.ctx, sharedDm.id, w.aliceBot)
    const ensureShared = await d.next<WorkspaceEnsureMsg>('workspace.ensure')
    expect(ensureShared.allowWorktree).toBe(false)

    // Verify allowWorktree flows into run.start for regular group vs shared DM
    await t.db.update(groupBots).set({ workspaceState: 'ready' }).where(eq(groupBots.botId, w.aliceBot.id))

    const [m1] = await t.db
      .insert(messages)
      .values({ groupId: regular.id, kind: 'user', authorUserId: w.alice.id, body: '@bot hi' })
      .returning()
    await rerunFor(t.ctx, m1!, [w.aliceBot.id])
    const startRegular = await d.next<RunStart>('run.start')
    expect(startRegular.workspace.allowWorktree).toBe(true)

    // Complete first run so next run can dispatch
    d.send({
      t: 'run.done',
      runId: startRegular.runId,
      outcome: 'completed',
      reply: 'ok',
      filesChanged: 0,
      usage: null,
      sessionId: 's-1',
      newSessionReason: 'first',
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await until(async () => {
      const [r] = await t.db.select({ status: runs.status }).from(runs).where(eq(runs.id, startRegular.runId))
      return r?.status === 'completed'
    })

    const [m2] = await t.db
      .insert(messages)
      .values({ groupId: sharedDm.id, kind: 'user', authorUserId: w.bob.id, body: 'hi' })
      .returning()
    await rerunFor(t.ctx, m2!, [w.aliceBot.id])
    const startShared = await d.next<RunStart>('run.start')
    expect(startShared.workspace.allowWorktree).toBe(false)
    await d.close()
  })
})

describe('D4 group_repos.work_branch lifecycle & conflicts', () => {
  it('validates workBranch on createGroup and reports cross-group conflicts for active groups only', async () => {
    const w = await world()
    const url = 'https://git.corp/team/pay.git'

    // Invalid workBranch cases -> HTTP 400
    const sameAsBase = await w.asAlice.post('/api/groups', {
      name: '坏分支1',
      kind: 'group',
      repo: { url, branch: 'main', workBranch: 'main' },
    })
    expect(sameAsBase.status).toBe(400)

    const ggPrefix = await w.asAlice.post('/api/groups', {
      name: '坏分支2',
      kind: 'group',
      repo: { url, branch: 'main', workBranch: 'gg/custom' },
    })
    expect(ggPrefix.status).toBe(400)

    const badRef = await w.asAlice.post('/api/groups', {
      name: '坏分支3',
      kind: 'group',
      repo: { url, branch: 'main', workBranch: 'feat..bad' },
    })
    expect(badRef.status).toBe(400)

    // Valid workBranch on first group -> no conflicts
    const g1 = await w.asAlice.post<GroupDto>('/api/groups', {
      name: '需求 A',
      kind: 'group',
      repo: { url, branch: 'main', workBranch: '  feat/login  ' },
    })
    expect(g1.status).toBe(200)
    expect(g1.body.repo).toEqual({ url, branch: 'main', workBranch: 'feat/login' })
    expect(g1.body.workBranchConflicts).toBeUndefined()

    // Second group using same repo (different protocol -> same repoKey) & same workBranch -> conflict warning
    const g2 = await w.asAlice.post<GroupDto>('/api/groups', {
      name: '需求 B',
      kind: 'group',
      repo: { url: 'git@git.corp:team/pay.git', branch: 'main', workBranch: 'feat/login' },
    })
    expect(g2.status).toBe(200)
    expect(g2.body.repo).toEqual({
      url: 'git@git.corp:team/pay.git',
      branch: 'main',
      workBranch: 'feat/login',
    })
    expect(g2.body.workBranchConflicts).toEqual([{ groupId: g1.body.id, groupName: '需求 A' }])

    // Archived groups are ignored for conflicts
    await t.db.update(groups).set({ archivedAt: new Date() }).where(eq(groups.id, g1.body.id))
    await t.db.update(groups).set({ archivedAt: new Date() }).where(eq(groups.id, g2.body.id))

    const g3 = await w.asAlice.post<GroupDto>('/api/groups', {
      name: '需求 C',
      kind: 'group',
      repo: { url, branch: 'main', workBranch: 'feat/login' },
    })
    expect(g3.status).toBe(200)
    expect(g3.body.workBranchConflicts).toBeUndefined()
  })

  it('PATCH /api/groups/:id/repo updates workBranch in-place (preserving id, /cd bots & sessionId) and replaces on url/baseBranch change', async () => {
    const w = await world()
    const dAlice = await daemon(w.a.token, w.a.machine.id)
    const dBob = await daemon(w.b.token, w.b.machine.id)
    const repo = bareRepo()

    // Another active group holding feat/shared to verify workBranchConflicts on PATCH
    const other = await w.asAlice.post<GroupDto>('/api/groups', {
      name: '其他需求群',
      kind: 'group',
      repo: { url: repo.url, branch: 'main', workBranch: 'feat/shared' },
    })
    expect(other.status).toBe(200)

    // Create target group with aliceBot (managed) and bobBot (/cd)
    const created = await w.asAlice.post<GroupDto>('/api/groups', {
      name: '主需求群',
      kind: 'group',
      memberIds: [w.bob.id],
      botIds: [w.aliceBot.id, w.bobBot.id],
      workspaces: { [w.aliceBot.id]: null },
      repo: { url: repo.url, branch: 'main', workBranch: 'feat/v1' },
    })
    expect(created.status).toBe(200)
    const groupId = created.body.id

    // Drain initial workspace.ensure for aliceBot
    const initEnsure = await dAlice.next<WorkspaceEnsureMsg>('workspace.ensure')
    expect(initEnsure.repo?.workBranch).toBe('feat/v1')
    dAlice.send({
      t: 'workspace.state',
      groupId,
      botId: w.aliceBot.id,
      requestId: initEnsure.requestId,
      state: 'ready',
      path: `/h/workspaces/${groupId}/${w.aliceBot.id}/${initEnsure.repo?.id}`,
      git: {
        branch: 'feat/v1',
        ahead: 0,
        behind: 0,
        dirty: false,
        workspace: 'managed',
        backing: 'worktree',
        repos: [],
      },
      error: null,
    })
    await until(async () => {
      const [r] = await t.db
        .select({ state: groupBots.workspaceState })
        .from(groupBots)
        .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, w.aliceBot.id)))
      return r?.state === 'ready'
    })

    // Give aliceBot a sessionId and mark bobBot as /cd with a sessionId
    await t.db
      .update(groupBots)
      .set({ sessionId: 'sess-alice' })
      .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, w.aliceBot.id)))
    await t.db
      .update(groupBots)
      .set({
        workspaceKind: 'cd',
        cdPath: '/Users/bob/local',
        workspaceState: 'ready',
        sessionId: 'sess-bob',
      })
      .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, w.bobBot.id)))

    const [repoBefore] = await t.db
      .select()
      .from(groupRepos)
      .where(and(eq(groupRepos.groupId, groupId), eq(groupRepos.isPrimary, true)))

    // PATCH changing ONLY workBranch -> in-place UPDATE
    const patched = await w.asAlice.patch<GroupDto>(`/api/groups/${groupId}/repo`, {
      url: repo.url,
      branch: 'main',
      workBranch: 'feat/shared',
    })
    expect(patched.status).toBe(200)
    expect(patched.body.repo).toEqual({ url: repo.url, branch: 'main', workBranch: 'feat/shared' })
    expect(patched.body.workBranchConflicts).toEqual([{ groupId: other.body.id, groupName: '其他需求群' }])

    // UUID preserved!
    const [repoAfter] = await t.db
      .select()
      .from(groupRepos)
      .where(and(eq(groupRepos.groupId, groupId), eq(groupRepos.isPrimary, true)))
    expect(repoAfter!.id).toBe(repoBefore!.id)
    expect(repoAfter!.workBranch).toBe('feat/shared')

    // Managed bot kept its sessionId, and received workspace.ensure with updated repo.workBranch
    const [gbAlice] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, w.aliceBot.id)))
    expect(gbAlice!.sessionId).toBe('sess-alice')
    const switchEnsure = await dAlice.next<WorkspaceEnsureMsg>('workspace.ensure')
    expect(switchEnsure.repo).toMatchObject({ id: repoBefore!.id, workBranch: 'feat/shared' })
    expect(switchEnsure.allowWorktree).toBe(true)

    // /cd bot kept its cdPath, workspaceKind, workspaceState, and sessionId untouched!
    const [gbBob] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, w.bobBot.id)))
    expect(gbBob).toMatchObject({
      workspaceKind: 'cd',
      cdPath: '/Users/bob/local',
      workspaceState: 'ready',
      sessionId: 'sess-bob',
    })

    // P2-M1: PATCH omitting workBranch (old web RepoDialog) preserves existing workBranch without triggering ensure
    const omitted = await w.asAlice.patch<GroupDto>(`/api/groups/${groupId}/repo`, {
      url: repo.url,
      branch: 'main',
    })
    expect(omitted.status).toBe(200)
    expect(omitted.body.repo).toEqual({ url: repo.url, branch: 'main', workBranch: 'feat/shared' })
    const [repoStill] = await t.db
      .select()
      .from(groupRepos)
      .where(and(eq(groupRepos.groupId, groupId), eq(groupRepos.isPrimary, true)))
    expect(repoStill!.id).toBe(repoBefore!.id)
    expect(repoStill!.workBranch).toBe('feat/shared')

    // P2-M2: force-sync group rejects workBranch-only edit with 409
    await t.db.update(groups).set({ mode: 'force' }).where(eq(groups.id, groupId))
    const forceBlocked = await w.asAlice.patch(`/api/groups/${groupId}/repo`, {
      url: repo.url,
      branch: 'main',
      workBranch: 'feat/force-nope',
    })
    expect(forceBlocked.status).toBe(409)
    await t.db.update(groups).set({ mode: 'partition' }).where(eq(groups.id, groupId))

    // Explicit null clears workBranch in-place
    const cleared = await w.asAlice.patch<GroupDto>(`/api/groups/${groupId}/repo`, {
      url: repo.url,
      branch: 'main',
      workBranch: null,
    })
    expect(cleared.status).toBe(200)
    expect(cleared.body.repo).toEqual({ url: repo.url, branch: 'main', workBranch: null })
    const clearEnsure = await dAlice.next<WorkspaceEnsureMsg>('workspace.ensure')
    expect(clearEnsure.repo?.id).toBe(repoBefore!.id)
    expect(clearEnsure.repo?.workBranch).toBeUndefined()

    // PATCH changing url or baseBranch -> replaces group_repos.id UUID as before
    const otherRepo = bareRepo()
    const replaced = await w.asAlice.patch<GroupDto>(`/api/groups/${groupId}/repo`, {
      url: otherRepo.url,
      branch: 'main',
      workBranch: 'feat/new-repo',
    })
    expect(replaced.status).toBe(200)
    expect(replaced.body.repo).toEqual({ url: otherRepo.url, branch: 'main', workBranch: 'feat/new-repo' })
    const [repoReplaced] = await t.db
      .select()
      .from(groupRepos)
      .where(and(eq(groupRepos.groupId, groupId), eq(groupRepos.isPrimary, true)))
    expect(repoReplaced!.id).not.toBe(repoBefore!.id)
    expect(repoReplaced!.workBranch).toBe('feat/new-repo')

    await dAlice.close()
    await dBob.close()
  })
})

describe('POST /api/groups/:id/bots/:botId/repair', () => {
  it('dispatches workspace.repair, updates group_bots and broadcasts state, and enforces permissions & workspace kind', async () => {
    const w = await world()
    const d = await daemon(w.a.token, w.a.machine.id)
    const repo = bareRepo()
    const g = await t.seed.group({
      createdBy: w.alice.id,
      name: '修复测试群',
      memberIds: [w.bob.id, w.charlie.id],
      botIds: [w.aliceBot.id, w.bobBot.id],
    })
    const [repoRow] = await t.db
      .insert(groupRepos)
      .values({ groupId: g.id, url: repo.url, baseBranch: 'main', workBranch: 'feat/fix' })
      .returning()
    await t.db
      .update(groupBots)
      .set({
        workspaceKind: 'managed',
        workspaceState: 'failed',
        workspaceError: 'broken gitdir',
        workspaceReason: 'worktree_broken',
      })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))
    await t.db
      .update(groupBots)
      .set({ workspaceKind: 'cd', cdPath: '/Users/bob/app', workspaceState: 'ready' })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.bobBot.id)))

    // Non-owner non-admin member -> 403
    const forbidden = await w.asCharlie.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/repair`)
    expect(forbidden.status).toBe(403)

    // /cd workspace -> 409
    const cdRejected = await w.asAlice.post(`/api/groups/${g.id}/bots/${w.bobBot.id}/repair`)
    expect(cdRejected.status).toBe(409)

    // P2-M3(a): daemon without 'worktree' feature -> fast 409
    await d.close()
    const dOld = await daemon(w.a.token, w.a.machine.id, ['gitOps'])
    const oldDaemonRejected = await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/repair`)
    expect(oldDaemonRejected.status).toBe(409)
    await dOld.close()
    const dWt = await daemon(w.a.token, w.a.machine.id)

    // Owner repairs broken managed workspace -> dispatches workspace.repair, updates group_bots, broadcasts WS
    const got = events(t, w.bob.id)
    const repairPromise = w.asAlice.post<GroupBotStateDto>(`/api/groups/${g.id}/bots/${w.aliceBot.id}/repair`)
    const req = await dWt.next<WorkspaceRepair>('workspace.repair')
    expect(req).toMatchObject({
      t: 'workspace.repair',
      groupId: g.id,
      botId: w.aliceBot.id,
      repo: { id: repoRow!.id, url: repo.url, branch: 'main', workBranch: 'feat/fix' },
      names: { group: '修复测试群', bot: '小王的 Claude' },
    })
    const repairedPath = `/h/workspaces/${g.id}/${w.aliceBot.id}/${repoRow!.id}`
    const repairedGit = {
      branch: 'feat/fix',
      ahead: 0,
      behind: 0,
      dirty: false,
      workspace: 'managed' as const,
      backing: 'worktree' as const,
      repos: [],
    }
    // Codex #5: workspace.repair.result directly carries path & git, so server writes back atomically without
    // relying on a separate unrequested workspace.state message.
    dWt.send({
      t: 'workspace.repair.result',
      requestId: req.requestId,
      error: null,
      path: repairedPath,
      git: repairedGit,
    })

    const res = await repairPromise
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      botId: w.aliceBot.id,
      state: 'ready',
      path: repairedPath,
      error: null,
      reason: null,
      git: { branch: 'feat/fix', backing: 'worktree' },
    })
    const [gbAfterRepair] = await t.db
      .select({ path: groupBots.workspacePath, git: groupBots.gitStatus })
      .from(groupBots)
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))
    expect(gbAfterRepair?.path).toBe(repairedPath)
    expect((gbAfterRepair?.git as { branch?: string; backing?: string } | null)?.backing).toBe('worktree')
    expect(got.some((e) => e.t === 'group.botState' && e.groupId === g.id && e.state.state === 'ready')).toBe(
      true,
    )

    // P2-M3(a): non-worktree_broken workspace (now ready) -> fast 409
    const healthyRejected = await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/repair`)
    expect(healthyRejected.status).toBe(409)

    // Codex #4: explicit user-triggered migrate-worktree (owner only, persists path & git atomically)
    const migrateForbidden = await w.asCharlie.post(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/migrate-worktree`,
    )
    expect(migrateForbidden.status).toBe(403)

    // Step 1 guard: daemon without 'worktreeSubmoduleGuard' -> fast 409 on migrate-worktree
    await dWt.close()
    const dNoSubmoduleGuard = await daemon(w.a.token, w.a.machine.id, ['worktree', 'gitOps'])
    const migrateNoGuard = await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/migrate-worktree`)
    expect(migrateNoGuard.status).toBe(409)
    await dNoSubmoduleGuard.close()
    const dWt2 = await daemon(w.a.token, w.a.machine.id)

    const migratePromise = w.asAlice.post<GroupBotStateDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/migrate-worktree`,
    )
    const migReq = await dWt2.next<{
      t: 'workspace.migrate'
      requestId: string
      groupId: string
      botId: string
    }>('workspace.migrate')
    expect(migReq).toMatchObject({ groupId: g.id, botId: w.aliceBot.id })
    dWt2.send({
      t: 'workspace.migrate.result',
      requestId: migReq.requestId,
      error: null,
      path: repairedPath,
      git: { ...repairedGit, branch: 'feat/migrated' },
    })
    const migRes = await migratePromise
    expect(migRes.status).toBe(200)
    expect(migRes.body).toMatchObject({
      state: 'ready',
      path: repairedPath,
      git: { branch: 'feat/migrated', backing: 'worktree' },
    })

    // Codex #2 recovery: /recheck works on general failed managed workspace (reason = null, e.g. dirty worktree blocked
    // workBranch switch) and still rejects worktree_broken!
    await t.db
      .update(groupBots)
      .set({
        workspaceState: 'failed',
        workspaceError: '工作区有未提交修改，无法切换到工作分支 feat/new',
        workspaceReason: null,
      })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))
    const recheckOk = await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/recheck`)
    expect(recheckOk.status).toBe(204)
    const recheckEnsure = await dWt2.next<WorkspaceEnsureMsg>('workspace.ensure')
    expect(recheckEnsure.botId).toBe(w.aliceBot.id)

    // Mark broken again: /recheck refuses worktree_broken, and repair error updates state + returns 409
    await t.db
      .update(groupBots)
      .set({ workspaceState: 'failed', workspaceError: 'broken again', workspaceReason: 'worktree_broken' })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))
    expect((await w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/recheck`)).status).toBe(409)
    const failPromise = w.asAlice.post(`/api/groups/${g.id}/bots/${w.aliceBot.id}/repair`)
    const req2 = await dWt2.next<WorkspaceRepair>('workspace.repair')
    dWt2.send({ t: 'workspace.repair.result', requestId: req2.requestId, error: 'git repair failed' })
    const failedRes = await failPromise
    expect(failedRes.status).toBe(409)
    const [gbAfterFail] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.aliceBot.id)))
    expect(gbAfterFail).toMatchObject({
      workspaceState: 'failed',
      workspaceError: 'git repair failed',
      workspaceReason: 'worktree_broken',
    })

    await dWt2.close()
  })
})

describe('get_group_info, branchHint, and git worktree passthrough', () => {
  it('formats workBranch in get_group_info when set and preserves original format when null', async () => {
    const w = await world()
    const withWb = await t.seed.group({ createdBy: w.alice.id, name: '带工作分支', botIds: [w.aliceBot.id] })
    await t.db.insert(groupRepos).values({
      groupId: withWb.id,
      url: 'git@example.com:team/app.git',
      baseBranch: 'main',
      workBranch: 'feat/worktree',
    })
    const withoutWb = await t.seed.group({
      createdBy: w.alice.id,
      name: '无工作分支',
      botIds: [w.aliceBot.id],
    })
    await t.db.insert(groupRepos).values({
      groupId: withoutWb.id,
      url: 'git@example.com:team/legacy.git',
      baseBranch: 'develop',
    })

    const callInfo = async (groupId: string) => {
      const [msg] = await t.db
        .insert(messages)
        .values({ groupId, kind: 'user', authorUserId: w.alice.id, body: 'info' })
        .returning()
      const [r] = await t.db
        .insert(runs)
        .values({
          groupId,
          botId: w.aliceBot.id,
          triggerMessageId: msg!.id,
          originUserId: w.alice.id,
          status: 'running',
        })
        .returning()
      const res = await t.app.inject({
        method: 'POST',
        url: `/api/daemon/runs/${r!.id}/tools/get_group_info`,
        headers: { authorization: `Bearer ${w.a.token}` },
        payload: { arguments: {} },
      })
      expect(res.statusCode).toBe(200)
      return res.json<ToolCallRes>().text
    }

    expect(await callInfo(withWb.id)).toContain(
      '仓库：git@example.com:team/app.git（基准 main · 工作分支 feat/worktree）',
    )
    expect(await callInfo(withoutWb.id)).toContain('仓库：git@example.com:team/legacy.git（develop）')
  })

  it('includes workBranch in branchHint and passes checkedOutElsewhere / branch_in_use_by_worktree through git endpoints without blocking workBranch push', async () => {
    const w = await world()
    const d = await daemon(w.a.token, w.a.machine.id)
    const g = await t.seed.group({ createdBy: w.alice.id, name: '分支保护群', botIds: [w.aliceBot.id] })
    await t.db.update(groups).set({ protectBase: true }).where(eq(groups.id, g.id))
    await t.db.insert(groupRepos).values({
      groupId: g.id,
      url: 'git@example.com:team/app.git',
      baseBranch: 'main',
      workBranch: 'feat/wt',
    })
    await t.db.update(groupBots).set({ workspaceState: 'ready' }).where(eq(groupBots.groupId, g.id))

    // branchHint includes workBranch in run.start
    const [m] = await t.db
      .insert(messages)
      .values({ groupId: g.id, kind: 'user', authorUserId: w.alice.id, body: '@bot go' })
      .returning()
    await rerunFor(t.ctx, m!, [w.aliceBot.id])
    const start = await d.next<RunStart>('run.start')
    expect(start.workspace.repo?.workBranch).toBe('feat/wt')
    expect(start.workspace.allowWorktree).toBe(true)
    expect(start.bot.systemPrompt).toContain('feat/wt')
    expect(start.bot.systemPrompt).toContain('main')
    d.send({
      t: 'run.done',
      runId: start.runId,
      outcome: 'completed',
      reply: 'done',
      filesChanged: 0,
      usage: null,
      sessionId: 's1',
      newSessionReason: 'first',
      error: null,
      git: null,
      patch: null,
      appendsApplied: 0,
    })
    await until(async () => {
      const [r] = await t.db.select({ status: runs.status }).from(runs).where(eq(runs.id, start.runId))
      return r?.status === 'completed'
    })

    // git.refs preserves checkedOutElsewhere (read-only builder omits allowWorktree per S1)
    const refsPromise = w.asAlice.get<GitRefsDto>(`/api/groups/${g.id}/bots/${w.aliceBot.id}/git/refs`)
    const refsReq = await d.next('git.refs')
    expect(refsReq).toMatchObject({ workspace: { repo: { workBranch: 'feat/wt' } } })
    expect((refsReq.workspace as { allowWorktree?: boolean }).allowWorktree).toBeUndefined()
    d.send({
      t: 'git.refs.result',
      requestId: refsReq.requestId,
      branches: [
        {
          name: 'feat/wt',
          kind: 'local',
          current: true,
          upstream: 'origin/feat/wt',
          ahead: 0,
          behind: 0,
          commit: 'a1b2c3d',
          subject: 'work branch commit',
          at: '2026-12-11T08:00:00Z',
          checkedOutElsewhere: false,
        },
        {
          name: 'feat/other',
          kind: 'local',
          current: false,
          upstream: null,
          ahead: null,
          behind: null,
          commit: '9f8e7d6',
          subject: 'other worktree commit',
          at: '2026-12-11T08:00:00Z',
          checkedOutElsewhere: true,
        },
      ],
      remotes: [{ name: 'origin', url: 'git@example.com:team/app.git' }],
      tags: [],
      recent: [],
      error: null,
    })
    const refsRes = await refsPromise
    expect(refsRes.status).toBe(200)
    expect(refsRes.body.branches[1]?.checkedOutElsewhere).toBe(true)

    // git.action preserves branch_in_use_by_worktree detail code
    const checkoutPromise = w.asAlice.post<GitOperationDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/git/actions`,
      { action: 'checkout', branch: 'feat/other' },
    )
    const checkoutReq = await d.next('git.action')
    d.send({
      t: 'git.action.result',
      requestId: checkoutReq.requestId,
      ok: false,
      busy: false,
      output: null,
      error: 'branch is already checked out in another worktree',
      detail: {
        code: 'branch_in_use_by_worktree',
        paths: [],
        ahead: null,
        behind: null,
        updated: null,
        commands: null,
      },
    })
    const checkoutRes = await checkoutPromise
    expect(checkoutRes.status).toBe(200)
    expect(checkoutRes.body.status).toBe('failed')
    expect(checkoutRes.body.detail?.code).toBe('branch_in_use_by_worktree')

    // guardBase allows pushing workBranch (pushesBase: false)
    const pushPromise = w.asAlice.post<GitOperationDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/git/actions`,
      { action: 'push', branch: 'feat/wt', remote: 'origin' },
    )
    // gitOps4 asks git.refs to pinTarget first
    const pinRefs = await d.next('git.refs')
    d.send({
      t: 'git.refs.result',
      requestId: pinRefs.requestId,
      branches: [
        {
          name: 'feat/wt',
          kind: 'local',
          current: true,
          upstream: 'origin/feat/wt',
          ahead: 0,
          behind: 0,
          commit: 'a1b2c3d',
          subject: 'work branch commit',
          at: '2026-12-11T08:00:00Z',
        },
      ],
      remotes: [{ name: 'origin', url: 'git@example.com:team/app.git' }],
      tags: [],
      recent: [],
      error: null,
    })
    const pushReq = await d.next('git.action')
    d.send({
      t: 'git.action.result',
      requestId: pushReq.requestId,
      ok: true,
      busy: false,
      output: 'pushed',
      error: null,
    })
    const pushRes = await pushPromise
    expect(pushRes.status).toBe(200)
    expect(pushRes.body.status).toBe('succeeded')
    expect(pushRes.body.pushesBase).toBe(false)

    await d.close()
  })

  it('repo-candidates reports willUseWorktree and ensure ready event distinguishes worktree vs clone', async () => {
    const w = await world()
    const repo = bareRepo()
    const d = await daemon(w.a.token, w.a.machine.id)

    const created = await w.asAlice.post<GroupDto>('/api/groups', {
      name: '工作树显性化测试群',
      kind: 'group',
      botIds: [w.aliceBot.id],
      repo: { url: repo.url, branch: 'main' },
    })
    expect(created.status).toBe(200)
    const g = created.body

    // Daemon with 'worktree' feature -> willUseWorktree: true, forwards hasSubmodules
    const candPromise = w.asAlice.get<RepoCandidatesDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/repo-candidates`,
    )
    const findReq = await d.next('repo.find')
    d.send({
      t: 'repo.found',
      requestId: findReq.requestId,
      managedPath: '/h/workspaces/g/b/app',
      paths: [],
      hasSubmodules: true,
    })
    const candRes = await candPromise
    expect(candRes.status).toBe(200)
    expect(candRes.body).toMatchObject({
      managedPath: '/h/workspaces/g/b/app',
      paths: [],
      willUseWorktree: true,
      hasSubmodules: true,
    })

    // Trigger ensure -> ready with backing: 'worktree' posts worktree event
    await ensureWorkspace(t.ctx, g.id, {
      id: w.aliceBot.id,
      name: '小王的 Claude',
      machineId: w.a.machine.id,
    })
    const ensureReq = await d.next<WorkspaceEnsureMsg>('workspace.ensure')
    d.send({
      t: 'workspace.state',
      groupId: g.id,
      botId: w.aliceBot.id,
      requestId: ensureReq.requestId,
      state: 'ready',
      path: '/h/workspaces/g/b/app',
      git: {
        branch: 'gg/demo-claude',
        ahead: 0,
        behind: 0,
        dirty: false,
        workspace: 'managed',
        backing: 'worktree',
        repos: [],
      },
      error: null,
      reason: null,
      remotes: [],
    })

    await new Promise((r) => setTimeout(r, 80))
    const rows = await t.db.select({ body: messages.body }).from(messages).where(eq(messages.groupId, g.id))
    expect(rows.some((r) => r.body === '小王的 Claude · 已创建托管工作树')).toBe(true)

    // Daemon without 'worktree' feature -> willUseWorktree: false
    await d.close()
    const dOld = await daemon(w.a.token, w.a.machine.id, ['gitOps'])
    const candOldPromise = w.asAlice.get<RepoCandidatesDto>(
      `/api/groups/${g.id}/bots/${w.aliceBot.id}/repo-candidates`,
    )
    const findReq2 = await dOld.next('repo.find')
    dOld.send({
      t: 'repo.found',
      requestId: findReq2.requestId,
      managedPath: '/h/workspaces/g/b/app',
      paths: [],
    })
    const candOldRes = await candOldPromise
    expect(candOldRes.status).toBe(200)
    expect(candOldRes.body.willUseWorktree).toBe(false)

    await dOld.close()
  })
})

describe('P2 Git worktrees endpoint, refs holder enrichment, and worktree actions', () => {
  it('enriches worktrees for owners and redacts cross-group & external worktrees for non-owners', async () => {
    const w = await world()
    const repo = bareRepo()
    const aliceBot2 = await t.seed.bot({
      ownerId: w.alice.id,
      name: '小王的 Codex',
      machineId: w.a.machine.id,
    })
    const g1 = await t.seed.group({
      createdBy: w.alice.id,
      name: '当前群',
      memberIds: [w.bob.id],
      botIds: [w.aliceBot.id, aliceBot2.id],
    })
    const gSecret = await t.seed.group({
      createdBy: w.alice.id,
      name: '机密财务群',
      botIds: [w.aliceBot.id],
    })
    await t.db.insert(groupRepos).values({ groupId: g1.id, url: repo.url, baseBranch: 'main' })
    await t.db.insert(groupRepos).values({ groupId: gSecret.id, url: repo.url, baseBranch: 'main' })
    await t.db
      .update(groupBots)
      .set({ workspaceState: 'ready', workspacePath: '/home/a/wt/g1-claude' })
      .where(and(eq(groupBots.groupId, g1.id), eq(groupBots.botId, w.aliceBot.id)))
    await t.db
      .update(groupBots)
      .set({ workspaceState: 'ready', workspacePath: '/home/a/wt/g1-codex' })
      .where(and(eq(groupBots.groupId, g1.id), eq(groupBots.botId, aliceBot2.id)))
    await t.db
      .update(groupBots)
      .set({ workspaceState: 'ready', workspacePath: '/home/a/wt/secret-claude' })
      .where(and(eq(groupBots.groupId, gSecret.id), eq(groupBots.botId, w.aliceBot.id)))

    const d = await daemon(w.a.token, w.a.machine.id, [
      'worktree',
      'worktreeSubmoduleGuard',
      'gitWorktrees',
      'gitOps',
      'gitOps2',
      'gitOps3',
      'gitOps4',
    ])

    // Seed an active run on aliceBot2 in g1 after daemon hello so it stays live
    const [m] = await t.db
      .insert(messages)
      .values({ groupId: g1.id, kind: 'user', authorUserId: w.alice.id, body: 'hi' })
      .returning()
    await t.db.insert(runs).values({
      groupId: g1.id,
      botId: aliceBot2.id,
      triggerMessageId: m!.id,
      triggerUserId: w.alice.id,
      originUserId: w.alice.id,
      status: 'running',
    })

    const rawWorktrees = [
      {
        path: '/home/a/wt/g1-claude',
        head: 'aaaaaaa1111111',
        branch: 'feat/p2',
        current: true,
        main: false,
        prunable: false,
        locked: false,
        origin: 'managed',
        groupId: g1.id,
        botId: w.aliceBot.id,
        dirtyCount: 2,
        unpushedCount: 1,
        ahead: 1,
        behind: 0,
      },
      {
        path: '/home/a/wt/g1-codex',
        head: 'bbbbbbb2222222',
        branch: 'feat/api',
        current: false,
        main: false,
        prunable: false,
        locked: false,
        origin: 'managed',
        groupId: g1.id,
        botId: aliceBot2.id,
        dirtyCount: 0,
        unpushedCount: 0,
        ahead: 0,
        behind: 0,
      },
      {
        path: '/home/a/wt/secret-claude',
        head: 'ccccccc3333333',
        branch: 'feat/payroll',
        current: false,
        main: false,
        prunable: false,
        locked: false,
        origin: 'managed',
        groupId: gSecret.id,
        botId: w.aliceBot.id,
        dirtyCount: 3,
        unpushedCount: 0,
        ahead: 0,
        behind: 0,
      },
      {
        path: '/Users/alice/code/pay-server',
        head: 'ddddddd4444444',
        branch: 'main',
        current: false,
        main: true,
        prunable: false,
        locked: false,
        origin: 'external',
        groupId: null,
        botId: null,
        dirtyCount: 0,
        unpushedCount: 0,
        ahead: 0,
        behind: 0,
      },
    ]

    // 1. Owner request sees full metadata
    const ownerReq = w.asAlice.get<GitWorktreesDto>(
      `/api/groups/${g1.id}/bots/${w.aliceBot.id}/git/worktrees`,
    )
    const dReq1 = await d.next('git.worktrees')
    d.send({ t: 'git.worktrees.result', requestId: dReq1.requestId, worktrees: rawWorktrees, error: null })
    const ownerRes = await ownerReq
    expect(ownerRes.status).toBe(200)
    expect(ownerRes.body.worktrees).toHaveLength(4)
    expect(ownerRes.body.worktrees[1]).toMatchObject({
      path: '/home/a/wt/g1-codex',
      sameGroup: true,
      groupName: '当前群',
      botName: '小王的 Codex',
      running: true,
      redacted: false,
    })
    expect(ownerRes.body.worktrees[2]).toMatchObject({
      path: '/home/a/wt/secret-claude',
      sameGroup: false,
      groupName: '机密财务群',
      botName: '小王的 Claude',
      redacted: false,
    })
    expect(ownerRes.body.worktrees[3]).toMatchObject({
      path: '/Users/alice/code/pay-server',
      main: true,
      origin: 'external',
      redacted: false,
    })

    // 2. Non-owner request sees current group fully, but cross-group & external are redacted
    const memberReq = w.asBob.get<GitWorktreesDto>(`/api/groups/${g1.id}/bots/${w.aliceBot.id}/git/worktrees`)
    const dReq2 = await d.next('git.worktrees')
    d.send({ t: 'git.worktrees.result', requestId: dReq2.requestId, worktrees: rawWorktrees, error: null })
    const memberRes = await memberReq
    expect(memberRes.status).toBe(200)
    expect(memberRes.body.worktrees[1]).toMatchObject({
      sameGroup: true,
      groupName: '当前群',
      botName: '小王的 Codex',
      running: true,
      redacted: false,
    })
    // Cross-group secret worktree MUST NOT leak groupName, botName, groupId, botId, or path
    expect(memberRes.body.worktrees[2]).toMatchObject({
      path: null,
      sameGroup: false,
      groupId: null,
      groupName: null,
      botId: null,
      botName: null,
      redacted: true,
    })
    expect(JSON.stringify(memberRes.body)).not.toContain('机密财务群')
    expect(JSON.stringify(memberRes.body)).not.toContain('/Users/alice/code/pay-server')
    expect(JSON.stringify(memberRes.body)).not.toContain('/home/a/wt/secret-claude')

    // 3. Refs strips checkedOutAt and enriches checkedOutBy with privacy redaction
    const rawRefs = {
      branches: [
        {
          name: 'feat/api',
          kind: 'local',
          current: false,
          upstream: null,
          ahead: null,
          behind: null,
          commit: 'bbbbbbb',
          subject: 'api',
          at: '2026-12-13T00:00:00Z',
          checkedOutElsewhere: true,
          checkedOutAt: '/home/a/wt/g1-codex',
        },
        {
          name: 'feat/payroll',
          kind: 'local',
          current: false,
          upstream: null,
          ahead: null,
          behind: null,
          commit: 'ccccccc',
          subject: 'pay',
          at: '2026-12-13T00:00:00Z',
          checkedOutElsewhere: true,
          checkedOutAt: '/home/a/wt/secret-claude',
        },
        {
          name: 'main',
          kind: 'local',
          current: false,
          upstream: null,
          ahead: null,
          behind: null,
          commit: 'ddddddd',
          subject: 'init',
          at: '2026-12-13T00:00:00Z',
          checkedOutElsewhere: true,
          checkedOutAt: '/Users/alice/code/pay-server',
        },
      ],
      remotes: [],
      tags: [],
      recent: [],
      error: null,
    }
    const ownerRefsP = w.asAlice.get<GitRefsDto>(`/api/groups/${g1.id}/bots/${w.aliceBot.id}/git/refs`)
    const rReq1 = await d.next('git.refs')
    d.send({ t: 'git.refs.result', requestId: rReq1.requestId, ...rawRefs })
    const ownerRefs = await ownerRefsP
    expect(ownerRefs.status).toBe(200)
    expect(ownerRefs.body.branches[0]?.checkedOutAt).toBeUndefined()
    expect(ownerRefs.body.branches[0]?.checkedOutBy).toEqual({
      sameGroup: true,
      groupName: '当前群',
      botName: '小王的 Codex',
      path: '/home/a/wt/g1-codex',
    })
    expect(ownerRefs.body.branches[1]?.checkedOutBy).toEqual({
      sameGroup: false,
      groupName: '机密财务群',
      botName: '小王的 Claude',
      path: '/home/a/wt/secret-claude',
    })
    expect(ownerRefs.body.branches[2]?.checkedOutBy).toEqual({
      sameGroup: false,
      groupName: null,
      botName: null,
      path: '/Users/alice/code/pay-server',
    })

    const bobRefsP = w.asBob.get<GitRefsDto>(`/api/groups/${g1.id}/bots/${w.aliceBot.id}/git/refs`)
    const rReq2 = await d.next('git.refs')
    d.send({ t: 'git.refs.result', requestId: rReq2.requestId, ...rawRefs })
    const bobRefs = await bobRefsP
    expect(bobRefs.status).toBe(200)
    expect(bobRefs.body.branches[0]?.checkedOutBy).toEqual({
      sameGroup: true,
      groupName: '当前群',
      botName: '小王的 Codex',
      path: null,
    })
    expect(bobRefs.body.branches[1]?.checkedOutBy).toEqual({
      sameGroup: false,
      groupName: null,
      botName: null,
      path: null,
    })
    expect(JSON.stringify(bobRefs.body)).not.toContain('机密财务群')
    expect(JSON.stringify(bobRefs.body)).not.toContain('/Users/alice/code/pay-server')

    // 4. worktree-remove refuses when target worktree has a live run
    const busyRemove = await w.asAlice.post(`/api/groups/${g1.id}/bots/${w.aliceBot.id}/git/actions`, {
      action: 'worktree-remove',
      path: '/home/a/wt/g1-codex',
      force: false,
    })
    expect(busyRemove.status).toBe(409)

    // 5. worktree-add succeeds for owner and returns worktreePath in detail
    const addP = w.asAlice.post<GitOperationDto>(`/api/groups/${g1.id}/bots/${w.aliceBot.id}/git/actions`, {
      action: 'worktree-add',
      branch: 'feat/new-wt',
      from: 'main',
      newBranch: true,
    })
    const addReq = await d.next('git.action')
    expect(addReq).toMatchObject({
      action: 'worktree-add',
      branch: 'feat/new-wt',
      args: { from: 'main', newBranch: true },
    })
    d.send({
      t: 'git.action.result',
      requestId: addReq.requestId,
      ok: true,
      busy: false,
      output: '已创建工作树：/home/a/worktrees/k/feat-new-wt',
      error: null,
      detail: {
        code: null,
        paths: [],
        ahead: null,
        behind: null,
        updated: null,
        commands: [],
        worktreePath: '/home/a/worktrees/k/feat-new-wt',
      },
    })
    const addRes = await addP
    expect(addRes.status).toBe(200)
    expect(addRes.body.status).toBe('succeeded')
    expect(addRes.body.detail?.worktreePath).toBe('/home/a/worktrees/k/feat-new-wt')

    // 6. Older daemon without gitWorktrees gets 409 on /git/worktrees and worktree-prune
    await d.close()
    const dOld = await daemon(w.a.token, w.a.machine.id, [
      'worktree',
      'gitOps',
      'gitOps2',
      'gitOps3',
      'gitOps4',
    ])
    const oldList = await w.asAlice.get(`/api/groups/${g1.id}/bots/${w.aliceBot.id}/git/worktrees`)
    expect(oldList.status).toBe(409)
    const oldPrune = await w.asAlice.post(`/api/groups/${g1.id}/bots/${w.aliceBot.id}/git/actions`, {
      action: 'worktree-prune',
    })
    expect(oldPrune.status).toBe(409)
    await dOld.close()

    // Step 1 guard: daemon without 'worktreeSubmoduleGuard' gets 409 on worktree-add
    const dNoSubmoduleGuard = await daemon(w.a.token, w.a.machine.id, [
      'worktree',
      'gitWorktrees',
      'gitOps',
      'gitOps2',
      'gitOps3',
      'gitOps4',
    ])
    const noGuardAdd = await w.asAlice.post(`/api/groups/${g1.id}/bots/${w.aliceBot.id}/git/actions`, {
      action: 'worktree-add',
      branch: 'feat/blocked-no-guard',
      from: 'main',
      newBranch: true,
    })
    expect(noGuardAdd.status).toBe(409)
    await dNoSubmoduleGuard.close()
  })
})

describe('P3 Local directory derive worktree via PUT /workspace', () => {
  it('validates feature gate, forwards deriveWorktree options in workspace.cd, and persists derived worktree path', async () => {
    const w = await world()
    const repo = bareRepo()
    const g1 = await t.seed.group({
      createdBy: w.alice.id,
      name: '本机派生测试群',
      botIds: [w.aliceBot.id],
    })
    await t.db.insert(groupRepos).values({ groupId: g1.id, url: repo.url, baseBranch: 'main' })
    await t.db.update(groupBots).set({ workspaceState: 'ready' }).where(eq(groupBots.botId, w.aliceBot.id))

    // 1. Daemon without localWorktree or worktreeSubmoduleGuard gets 409
    const dOld = await daemon(w.a.token, w.a.machine.id, ['worktree', 'gitWorktrees', 'gitOps'])
    const oldRes = await w.asAlice.put(`/api/groups/${g1.id}/bots/${w.aliceBot.id}/workspace`, {
      path: '/Users/alice/code/app',
      deriveWorktree: true,
    })
    expect(oldRes.status).toBe(409)
    await dOld.close()

    const dNoSubmoduleGuard = await daemon(w.a.token, w.a.machine.id, [
      'worktree',
      'gitWorktrees',
      'localWorktree',
      'gitOps',
    ])
    const noGuardRes = await w.asAlice.put(`/api/groups/${g1.id}/bots/${w.aliceBot.id}/workspace`, {
      path: '/Users/alice/code/app',
      deriveWorktree: true,
    })
    expect(noGuardRes.status).toBe(409)
    await dNoSubmoduleGuard.close()

    // 2. Daemon with localWorktree and worktreeSubmoduleGuard forwards options and persists derived path from workspace.state
    const d = await daemon(w.a.token, w.a.machine.id, [
      'worktree',
      'worktreeSubmoduleGuard',
      'gitWorktrees',
      'localWorktree',
      'gitOps',
    ])
    const nullPath = await w.asAlice.put(`/api/groups/${g1.id}/bots/${w.aliceBot.id}/workspace`, {
      path: null,
      deriveWorktree: true,
    })
    expect(nullPath.status).toBe(400)

    const putRes = await w.asAlice.put(`/api/groups/${g1.id}/bots/${w.aliceBot.id}/workspace`, {
      path: '/Users/alice/code/app',
      deriveWorktree: true,
      worktreeBranch: 'feat/from-local',
      copyEnv: true,
    })
    expect(putRes.status).toBe(204)

    const cdMsg = await d.next('workspace.cd')
    expect(cdMsg).toMatchObject({
      path: '/Users/alice/code/app',
      deriveWorktree: true,
      worktreeBranch: 'feat/from-local',
      copyEnv: true,
    })

    const derivedPath = '/Users/alice/.gonggong/local-wt/app-12345678/bot-a1b2'
    d.send({
      t: 'workspace.state',
      groupId: g1.id,
      botId: w.aliceBot.id,
      requestId: cdMsg.requestId,
      state: 'ready',
      path: derivedPath,
      git: {
        branch: 'feat/from-local',
        ahead: 0,
        behind: 0,
        dirty: false,
        workspace: 'cd',
        backing: 'worktree',
        repos: [],
      },
      error: null,
      reason: null,
      remotes: [repo.url],
    })

    await until(async () => {
      const [row] = await t.db
        .select({ cdPath: groupBots.cdPath, workspacePath: groupBots.workspacePath })
        .from(groupBots)
        .where(and(eq(groupBots.groupId, g1.id), eq(groupBots.botId, w.aliceBot.id)))
      return row?.cdPath === derivedPath && row?.workspacePath === derivedPath
    })

    const eventsList = await t.db
      .select({ body: messages.body })
      .from(messages)
      .where(eq(messages.groupId, g1.id))
    expect(eventsList.some((e) => e.body.includes('从 /Users/alice/code/app 派生工作树'))).toBe(true)
    expect(eventsList.some((e) => e.body.includes(`已从本机仓库派生工作树：${derivedPath}`))).toBe(true)
    await d.close()
  })
})
