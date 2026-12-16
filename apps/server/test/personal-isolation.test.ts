import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  AdminGroupDto,
  ConversationOverviewDto,
  ConversationStatsRowDto,
  GroupDto,
  SearchResultDto,
  TrashWorkDto,
  UsageBreakdownDto,
  UsageRunsDto,
  WorkDto,
  WorkGroupDto,
} from '@gonggong/protocol'
import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  artifactMembers,
  artifacts,
  artifactVersions,
  groupBots,
  groupMembers,
  groups,
  messages,
  personalTasks,
  runs,
  sidebarSections,
  workMemberPermissions,
} from '../src/db/schema.js'
import { saveSysParams } from '../src/modules/admin/params.js'
import { assertCanConfigure } from '../src/modules/bots/config.js'
import { inSharedDm } from '../src/modules/bots/shares.js'
import { publishGroup, unreadByTeam } from '../src/modules/groups/service.js'
import { BUILTIN_PLUGINS, syncBuiltinPlugins } from '../src/modules/plugins/builtin.js'
import { createCreation } from '../src/modules/plugins/creations.js'
import { groupPluginList } from '../src/modules/plugins/service.js'
import { triggerRuns } from '../src/modules/runs/trigger.js'
import { allowWorktreeFor } from '../src/modules/workspaces/provision.js'
import { createTestApp, type TestApp } from './support/app.js'
import { client, events } from './support/http.js'

let t: TestApp
beforeAll(() => {
  process.env.GONGGONG_DATA_DIR = mkdtempSync(join(tmpdir(), 'gonggong-isolation-'))
})
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const PATCH = `diff --git a/src/isolation/target.ts b/src/isolation/target.ts
--- a/src/isolation/target.ts
+++ b/src/isolation/target.ts
@@ -1 +1 @@
-a
+b
`

async function seedTask(o: { ownerId: string; teamId: string; name?: string; botId?: string }) {
  const [g] = await t.db
    .insert(groups)
    .values({
      teamId: o.teamId,
      name: o.name ?? '私密个人任务',
      kind: 'task',
      visibility: 'private',
      createdBy: o.ownerId,
    })
    .returning()
  await t.db
    .insert(groupMembers)
    .values({ groupId: g!.id, userId: o.ownerId, isAdmin: true, notifyLevel: 'all' })
  if (o.botId) await t.db.insert(groupBots).values({ groupId: g!.id, botId: o.botId })
  await t.db.insert(personalTasks).values({
    groupId: g!.id,
    teamId: o.teamId,
    ownerId: o.ownerId,
    primaryBotId: o.botId ?? null,
    status: 'idle',
  })
  return g!
}

async function seedWorks(o: { ownerId: string; teamId: string; name?: string }) {
  const [g] = await t.db
    .insert(groups)
    .values({
      teamId: o.teamId,
      name: o.name ?? '作品空间',
      kind: 'works',
      visibility: 'private',
      createdBy: o.ownerId,
    })
    .returning()
  return g!
}

describe('personal task isolation', () => {
  it('excludes kind=task and kind=works from /api/groups, /api/groups/read-all, unreadByTeam, and fileDefaultSection', async () => {
    const alice = await t.seed.user({ name: '王磊' })
    const bob = await t.seed.user({ name: '李建国' })
    const bot = await t.seed.bot({ ownerId: alice.id, name: '小王的 Claude' })
    const gCollab = await t.seed.group({
      createdBy: alice.id,
      name: '协作群',
      memberIds: [bob.id],
      botIds: [bot.id],
    })
    const gDm = await t.seed.group({ createdBy: alice.id, name: '私聊', kind: 'dm', botIds: [bot.id] })
    const gTask = await seedTask({
      ownerId: alice.id,
      teamId: gCollab.teamId,
      name: '个人任务秘密',
      botId: bot.id,
    })
    await t.db.update(groups).set({ defaultSection: '默认分区' }).where(eq(groups.id, gTask.id))
    const gWorks = await seedWorks({ ownerId: alice.id, teamId: gCollab.teamId })

    // Unread messages from bot in collab, dm, and task
    await t.db.insert(messages).values([
      { groupId: gCollab.id, kind: 'bot', authorBotId: bot.id, body: '群回复' },
      { groupId: gDm.id, kind: 'bot', authorBotId: bot.id, body: '私聊回复' },
      { groupId: gTask.id, kind: 'bot', authorBotId: bot.id, body: '任务回复' },
    ])

    const asAlice = client(t, await t.seed.cookie(alice.id))
    const list = await asAlice.get<GroupDto[]>('/api/groups')
    expect(list.status).toBe(200)
    expect(list.body.map((g) => g.id).sort()).toEqual([gCollab.id, gDm.id].sort())
    expect(list.body.some((g) => g.id === gTask.id || g.id === gWorks.id)).toBe(false)

    // unreadByTeam counts DM only, never personal task
    expect((await unreadByTeam(t.ctx, alice.id)).get(gCollab.teamId)).toBe(1)

    // read-all marks collab & dm read, but leaves task's lastReadSeq untouched
    const aliceEvents = events(t, alice.id)
    const readAll = await asAlice.post('/api/groups/read-all')
    expect(readAll.status).toBe(204)
    const [taskMember] = await t.db
      .select()
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, gTask.id), eq(groupMembers.userId, alice.id)))
    expect(taskMember?.lastReadSeq).toBe(0)
    expect(aliceEvents.some((e) => e.t === 'group.updated' && e.group.id === gTask.id)).toBe(false)

    // publishGroup for task keeps realtime group.updated intact, without filing a sidebar section
    aliceEvents.length = 0
    await publishGroup(t.ctx, gTask.id)
    expect(aliceEvents).toContainEqual({
      t: 'group.updated',
      group: expect.objectContaining({ id: gTask.id, kind: 'task' }),
    })
    expect(await t.db.select().from(sidebarSections).where(eq(sidebarSections.userId, alice.id))).toEqual([])
  })

  it('denies non-owner team admin and sysadmin from reading tasks, and hides tasks/works from admin groups and conversation stats', async () => {
    const alice = await t.seed.user({ name: '王磊' })
    const teamAdmin = await t.seed.user({ name: '团队管理' })
    const sysadmin = await t.seed.user({ name: '系统管理', role: 'sysadmin' })
    const bot = await t.seed.bot({ ownerId: alice.id, name: '小王的 Claude' })
    const gCollab = await t.seed.group({ createdBy: alice.id, name: '公开研发群', botIds: [bot.id] })
    const gDm = await t.seed.group({ createdBy: alice.id, kind: 'dm', name: 'DM', botIds: [bot.id] })
    const gTask = await seedTask({
      ownerId: alice.id,
      teamId: gCollab.teamId,
      name: '机密个人任务',
      botId: bot.id,
    })
    const gWorks = await seedWorks({ ownerId: alice.id, teamId: gCollab.teamId, name: '隐藏作品空间' })

    const asSys = client(t, await t.seed.cookie(sysadmin.id))
    await t.db.execute(sql`update team_members set role = 'admin' where user_id = ${teamAdmin.id}`)

    const [taskTrigger] = await t.db
      .insert(messages)
      .values({ groupId: gTask.id, kind: 'user', authorUserId: alice.id, body: '秘密任务提示' })
      .returning()
    const [taskReply] = await t.db
      .insert(messages)
      .values({ groupId: gTask.id, kind: 'bot', authorBotId: bot.id, body: '秘密任务输出' })
      .returning()
    const [taskRun] = await t.db
      .insert(runs)
      .values({
        groupId: gTask.id,
        botId: bot.id,
        triggerMessageId: taskTrigger!.id,
        triggerUserId: alice.id,
        originUserId: alice.id,
        status: 'completed',
        startedAt: new Date(Date.now() - 5000),
        endedAt: new Date(),
      })
      .returning()
    expect(taskReply).toBeTruthy()

    const [collabMsg] = await t.db
      .insert(messages)
      .values({ groupId: gCollab.id, kind: 'user', authorUserId: alice.id, body: '协作消息' })
      .returning()
    await t.db.insert(runs).values({
      groupId: gCollab.id,
      botId: bot.id,
      triggerMessageId: collabMsg!.id,
      triggerUserId: alice.id,
      originUserId: alice.id,
      status: 'completed',
      startedAt: new Date(Date.now() - 5000),
      endedAt: new Date(),
    })

    const asTeamAdmin = client(t, await t.seed.cookie(teamAdmin.id))
    // Team admin can read collab group, but NOT personal task
    expect((await asTeamAdmin.get(`/api/groups/${gCollab.id}`)).status).toBe(200)
    for (const c of [asTeamAdmin, asSys]) {
      expect((await c.get(`/api/groups/${gTask.id}`)).status).toBe(404)
      expect((await c.get(`/api/groups/${gTask.id}/timeline`)).status).toBe(404)
      expect((await c.get(`/api/runs/${taskRun!.id}`)).status).toBe(404)
      expect((await c.get(`/api/runs/${taskRun!.id}/events`)).status).toBe(404)
    }

    // /api/admin/groups & /api/teams/:id/groups exclude task and works
    const adminGroups = await asSys.get<AdminGroupDto[]>('/api/admin/groups')
    expect(adminGroups.status).toBe(200)
    expect(adminGroups.body.map((g) => g.id).sort()).toEqual([gCollab.id, gDm.id].sort())
    expect(adminGroups.body.some((g) => g.id === gTask.id || g.id === gWorks.id)).toBe(false)

    // Conversation stats (platform & team) exclude task & works counts/rows
    const platOverview = await asSys.get<ConversationOverviewDto>(
      '/api/admin/conversation-stats/overview?days=30',
    )
    expect(platOverview.status).toBe(200)
    expect([platOverview.body.groups, platOverview.body.dms]).toEqual([1, 1])
    expect(platOverview.body.current.userMessages).toBe(1)
    expect(platOverview.body.current.botMessages).toBe(0)
    expect(platOverview.body.current.runs).toBe(1)

    const platConv = await asSys.get<ConversationStatsRowDto[]>(
      '/api/admin/conversation-stats?by=conversation&days=30',
    )
    expect(platConv.body.map((r) => r.key)).toEqual([gCollab.id])

    const teamOverview = await asTeamAdmin.get<ConversationOverviewDto>(
      `/api/teams/${gCollab.teamId}/conversation-stats/overview?days=30`,
    )
    expect(teamOverview.status).toBe(200)
    expect([teamOverview.body.groups, teamOverview.body.dms]).toEqual([1, 1])
    expect(teamOverview.body.current.runs).toBe(1)

    const teamConv = await asTeamAdmin.get<ConversationStatsRowDto[]>(
      `/api/teams/${gCollab.teamId}/conversation-stats?by=conversation&days=30`,
    )
    expect(teamConv.body.map((r) => r.key)).toEqual([gCollab.id])
  })

  it('rejects collaboration-only group mutations on kind=task', async () => {
    const alice = await t.seed.user({ name: '王磊' })
    const bob = await t.seed.user({ name: '李建国' })
    const bot = await t.seed.bot({ ownerId: alice.id })
    const g = await t.seed.group({ createdBy: alice.id, name: '协作' })
    const gTask = await seedTask({ ownerId: alice.id, teamId: g.teamId, name: '我的任务', botId: bot.id })

    const asAlice = client(t, await t.seed.cookie(alice.id))
    const asBob = client(t, await t.seed.cookie(bob.id))

    const sec = (await asAlice.post<{ id: string }>('/api/team-sections', { name: '研发线' })).body

    expect((await asAlice.post(`/api/groups/${gTask.id}/members`, { userIds: [bob.id] })).status).toBe(409)
    expect((await asAlice.del(`/api/groups/${gTask.id}/members/${alice.id}`)).status).toBe(409)
    expect((await asAlice.post(`/api/groups/${gTask.id}/bots`, { botId: bot.id })).status).toBe(409)
    expect((await asAlice.del(`/api/groups/${gTask.id}/bots/${bot.id}`)).status).toBe(409)
    expect(
      (await asAlice.patch(`/api/groups/${gTask.id}/repo`, { url: 'git@git.corp:a/b.git', branch: 'main' }))
        .status,
    ).toBe(409)
    expect((await asAlice.patch(`/api/groups/${gTask.id}`, { visibility: 'public' })).status).toBe(409)
    expect((await asAlice.post(`/api/groups/${gTask.id}/admins/${alice.id}`)).status).toBe(409)
    expect((await asAlice.post(`/api/groups/${gTask.id}/leave`)).status).toBe(409)
    expect((await asAlice.post(`/api/groups/${gTask.id}/dissolve`)).status).toBe(409)
    expect(
      (await asAlice.put(`/api/groups/${gTask.id}/team-section`, { teamSectionId: sec.id })).status,
    ).toBe(409)
    expect((await asAlice.post(`/api/groups/${gTask.id}/feishu/chat`)).status).toBe(400)
    expect((await asBob.post(`/api/groups/${gTask.id}/join`)).status).toBe(404)
    expect((await asBob.post(`/api/groups/${gTask.id}/join-requests`, { note: '想看' })).status).toBe(404)
  })

  it('supports shared bots in tasks with triggerScope=self, config access, worktree guard, and share revocation', async () => {
    const wang = await t.seed.user({ name: '王磊' })
    const li = await t.seed.user({ name: '李建国' })
    const { machine } = await t.seed.machine(wang.id)
    const bot = await t.seed.bot({
      ownerId: wang.id,
      name: '小王的 Claude',
      machineId: machine.id,
      triggerScope: 'self',
      defaultWorkspace: '/Users/wang/private',
    })
    const asWang = client(t, await t.seed.cookie(wang.id))
    expect((await asWang.put(`/api/bots/${bot.id}/shares`, { userIds: [li.id] })).status).toBe(200)

    const wangTask = await seedTask({ ownerId: wang.id, teamId: bot.teamId, name: '王的任务', botId: bot.id })
    const liTask = await seedTask({ ownerId: li.id, teamId: bot.teamId, name: '李的任务', botId: bot.id })

    // Shared bot triggers inside li's task even with triggerScope='self'
    const [m] = await t.db
      .insert(messages)
      .values({
        groupId: liTask.id,
        kind: 'user',
        authorUserId: li.id,
        body: '帮我处理',
        meta: { mentions: [bot.id] },
      })
      .returning()
    await triggerRuns(t.ctx, m!)
    const [r] = await t.db.select().from(runs).where(eq(runs.triggerMessageId, m!.id))
    expect(r?.status).toBe('offline_wait')

    // Shared bot in task is recognized as inSharedDm, can be configured by task owner, and denies bare worktree cache
    expect(await inSharedDm(t.ctx, liTask.id, bot.id)).toBe(true)
    expect(await inSharedDm(t.ctx, wangTask.id, bot.id)).toBe(false)
    await expect(assertCanConfigure(t.ctx, { id: li.id }, bot, liTask.id)).resolves.toBeUndefined()
    expect(await allowWorktreeFor(t.ctx.db, ['worktree'], liTask.id, 'task', wang.id)).toBe(false)
    expect(await allowWorktreeFor(t.ctx.db, ['worktree'], wangTask.id, 'task', wang.id)).toBe(true)

    // Revoking share removes bot from group_bots (removedAt set) and stops its active runs in liTask
    expect((await asWang.put(`/api/bots/${bot.id}/shares`, { userIds: [] })).status).toBe(200)
    const [gb] = await t.db
      .select()
      .from(groupBots)
      .where(and(eq(groupBots.groupId, liTask.id), eq(groupBots.botId, bot.id)))
    expect(gb?.removedAt).not.toBeNull()
    const [stopped] = await t.db.select().from(runs).where(eq(runs.id, r!.id))
    expect(stopped?.status).toBe('interrupted')
  })

  it('scopes /api/search by collab, personal, and all with accurate groupKind', async () => {
    const alice = await t.seed.user({ name: '王磊' })
    const bob = await t.seed.user({ name: '李建国' })
    const bot = await t.seed.bot({ ownerId: alice.id, name: '小王的 Claude' })
    const gCollab = await t.seed.group({ createdBy: alice.id, name: '研发群', botIds: [bot.id] })
    const gDm = await t.seed.group({ createdBy: alice.id, kind: 'dm', name: '私聊', botIds: [bot.id] })
    const gTask = await seedTask({
      ownerId: alice.id,
      teamId: gCollab.teamId,
      name: '个人任务A',
      botId: bot.id,
    })
    const bobTask = await seedTask({
      ownerId: bob.id,
      teamId: gCollab.teamId,
      name: '他人任务B',
      botId: bot.id,
    })

    const addTurn = async (groupId: string, userId: string, label: string) => {
      const [trig] = await t.db
        .insert(messages)
        .values({ groupId, kind: 'user', authorUserId: userId, body: `隔离检索 ${label}` })
        .returning()
      const [r] = await t.db
        .insert(runs)
        .values({
          groupId,
          botId: bot.id,
          triggerMessageId: trig!.id,
          triggerUserId: userId,
          originUserId: userId,
          status: 'completed',
          step: `步骤 ${label}`,
          patch: PATCH,
        })
        .returning()
      return { trig: trig!, run: r! }
    }

    await addTurn(gCollab.id, alice.id, '群')
    await addTurn(gDm.id, alice.id, '私聊')
    await addTurn(gTask.id, alice.id, '任务')
    await addTurn(bobTask.id, bob.id, '他人')

    const asAlice = client(t, await t.seed.cookie(alice.id))
    const search = async (q: string, tab: 'msg' | 'file' | 'run', scope?: string) => {
      const url = `/api/search?q=${encodeURIComponent(q)}&tab=${tab}${scope ? `&scope=${scope}` : ''}`
      return (await asAlice.get<SearchResultDto[]>(url)).body
    }

    // Default scope = all (unified mixed search: collab + own tasks, never bobTask!)
    const defMsg = await search('隔离检索', 'msg')
    expect(new Set(defMsg.map((r) => r.groupId))).toEqual(new Set([gCollab.id, gDm.id, gTask.id]))
    expect(defMsg.find((r) => r.groupId === gCollab.id)?.groupKind).toBe('group')
    expect(defMsg.find((r) => r.groupId === gDm.id)?.groupKind).toBe('dm')
    expect(defMsg.find((r) => r.groupId === gTask.id)?.groupKind).toBe('task')

    // Explicit scope=collab excludes personal tasks
    const collabMsg = await search('隔离检索', 'msg', 'collab')
    expect(new Set(collabMsg.map((r) => r.groupId))).toEqual(new Set([gCollab.id, gDm.id]))
    const collabRun = await search('步骤', 'run', 'collab')
    expect(new Set(collabRun.map((r) => r.groupId))).toEqual(new Set([gCollab.id, gDm.id]))

    // Personal scope = only alice's task
    const persMsg = await search('隔离检索', 'msg', 'personal')
    expect(persMsg.map((r) => [r.groupId, r.groupKind])).toEqual([[gTask.id, 'task']])
    const persFile = await search('target.ts', 'file', 'personal')
    expect(persFile.map((r) => [r.groupId, r.groupKind])).toEqual([[gTask.id, 'task']])
    const persRun = await search('步骤', 'run', 'personal')
    expect(persRun.map((r) => [r.groupId, r.groupKind])).toEqual([[gTask.id, 'task']])

    // All scope = collab + personal (never bobTask!)
    const allMsg = await search('隔离检索', 'msg', 'all')
    expect(new Set(allMsg.map((r) => r.groupId))).toEqual(new Set([gCollab.id, gDm.id, gTask.id]))
    expect(allMsg.find((r) => r.groupId === gTask.id)?.groupKind).toBe('task')
    const allFile = await search('target.ts', 'file', 'all')
    expect(new Set(allFile.map((r) => r.groupId))).toEqual(new Set([gCollab.id, gDm.id, gTask.id]))
    const allRun = await search('步骤', 'run', 'all')
    expect(new Set(allRun.map((r) => r.groupId))).toEqual(new Set([gCollab.id, gDm.id, gTask.id]))
  })

  it('keeps plugins private in tasks, masks task titles in works, and labels task usage cleanly', async () => {
    const admin = await t.seed.user({ name: '管理员', role: 'sysadmin' })
    const alice = await t.seed.user({ name: '王磊' })
    const bob = await t.seed.user({ name: '李建国' })
    await saveSysParams(t.ctx, { pluginsEnabled: true }, admin.id)
    await syncBuiltinPlugins(t.ctx, BUILTIN_PLUGINS)

    const m = await t.seed.machine(alice.id, { daemonVersion: '0.9.0' })
    const bot = await t.seed.bot({ ownerId: alice.id, name: '原型 Bot', machineId: m.machine.id })
    t.ctx.hub.register(m.machine.id, { send() {}, close() {} }, ['plugins', 'artifacts'])

    const gTask = await seedTask({
      ownerId: alice.id,
      teamId: bot.teamId,
      name: '私密任务标题',
      botId: bot.id,
    })
    const pluginList = await groupPluginList(t.ctx.db, gTask.id)
    const proto = pluginList.find((p) => p.plugin.name === 'web-prototype')!
    expect(proto.enabledInGroup).toBe(true)

    const created = await createCreation(t.ctx, { id: alice.id, name: alice.name }, gTask.id, {
      pluginId: proto.plugin.id,
      templateId: proto.version.manifest.templates[0]?.id ?? null,
      designSystemId: proto.version.manifest.designSystems[0]?.id ?? null,
      inputs: { prompt: '做一个隔离测试原型' },
      directions: false,
      botId: bot.id,
      attachmentIds: [],
    })
    expect(created.artifactId).toBeTruthy()
    const [art] = await t.db.select().from(artifacts).where(eq(artifacts.id, created.artifactId!))
    expect(art?.visibility).toBe('private')

    // Grant bob view access to that artifact: bob sees empty masked groupTitle in /api/works
    await t.db.insert(artifactMembers).values({
      artifactId: art!.id,
      userId: bob.id,
      role: 'view',
      grantedBy: alice.id,
    })
    const asAlice = client(t, await t.seed.cookie(alice.id))
    const asBob = client(t, await t.seed.cookie(bob.id))

    // Duplicating a task artifact keeps visibility='private'
    const [v1] = await t.db
      .insert(artifactVersions)
      .values({
        artifactId: art!.id,
        n: 1,
        parentVersionId: null,
        source: 'edit',
        runId: null,
        userId: alice.id,
        submitKey: null,
        files: [],
        digest: '0'.repeat(64),
        thumbnailHash: null,
        screenThumbs: [],
        stale: false,
        issues: [],
      })
      .returning()
    await t.db.update(artifacts).set({ headVersionId: v1!.id }).where(eq(artifacts.id, art!.id))
    const dupRes = await asAlice.post<{ visibility: string }>(`/api/artifacts/${art!.id}/duplicate`, {})
    expect(dupRes.status).toBe(200)
    expect(dupRes.body.visibility).toBe('private')

    expect((await asAlice.get<WorkDto[]>('/api/works')).body.find((w) => w.id === art!.id)?.groupTitle).toBe(
      '私密任务标题',
    )
    expect((await asBob.get<WorkDto[]>('/api/works')).body.find((w) => w.id === art!.id)?.groupTitle).toBe('')
    // /api/works/groups excludes kind='task'
    expect((await asAlice.get<WorkGroupDto[]>('/api/works/groups')).body.map((g) => g.id)).not.toContain(
      gTask.id,
    )

    // Trash works also masks task title for work admin who isn't a member
    await t.db
      .insert(workMemberPermissions)
      .values({ userId: bob.id, role: 'admin', allowedTypes: ['prototype', 'slides', 'site', 'other'] })
    await t.db
      .update(artifacts)
      .set({ archivedAt: new Date(), archivedBy: alice.id })
      .where(eq(artifacts.id, art!.id))
    const trash = await asBob.get<TrashWorkDto[]>('/api/works/trash')
    expect(trash.status).toBe(200)
    expect(trash.body.find((w) => w.id === art!.id)?.groupTitle).toBe('')

    // Usage analytics labels kind='task' as 个人任务 and triggerSource='web_dm'
    const [trig] = await t.db
      .insert(messages)
      .values({ groupId: gTask.id, kind: 'user', authorUserId: alice.id, body: '跑一次' })
      .returning()
    await t.db.insert(runs).values({
      groupId: gTask.id,
      botId: bot.id,
      triggerMessageId: trig!.id,
      triggerUserId: alice.id,
      originUserId: alice.id,
      status: 'completed',
      startedAt: new Date(Date.now() - 1000),
      endedAt: new Date(),
    })

    const asAdmin = client(t, await t.seed.cookie(admin.id))
    const breakdown = await asAdmin.get<UsageBreakdownDto>(
      '/api/admin/usage/breakdown?preset=30d&by=groupKind',
    )
    expect(breakdown.body.items.find((i) => i.key === 'task')?.name).toBe('个人任务')

    const usageRuns = await asAdmin.get<UsageRunsDto>('/api/admin/usage/runs?preset=30d')
    expect(usageRuns.body.items.find((r) => r.groupId === gTask.id)?.triggerSource).toBe('web_dm')
  })
})
