import {
  type FeishuProjectBotsDto,
  type FeishuProjectChatDto,
  type FeishuProjectDirsDto,
  type GroupBotStateDto,
  type GroupDto,
  type GroupFromFeishuDto,
  PROTOCOL_VERSION,
  type TimelineDto,
} from '@gonggong/protocol'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bots, feishuIdentities, groupBots, messages } from '../src/db/schema.js'
import { seal } from '../src/lib/seal.js'
import { parentOf } from '../src/modules/integrations/feishu-project-bots.js'
import { integrationTokens } from '../src/modules/integrations/tokens.js'
import { recordRepo } from '../src/modules/repos/service.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'
import { client } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

const MAIN = 'cli_main'
const CHAT = 'oc_req1'
const TOKEN = 'fp-token-for-tests-0123456789'
const REPO = { url: 'https://gitlab.example.com/luke-plus/app.git', branch: 'main' }
const BASE = '/api/integrations/feishu-project'

type Msg = Record<string, unknown> & { t: string; requestId?: string; path?: string | null }

async function until(check: () => Promise<boolean> | boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('condition not met in time')
    await new Promise((r) => setTimeout(r, 20))
  }
}

async function daemon(token: string, machineId: string, features?: string[]) {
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
      ...(features ? { features } : {}),
    }),
  )
  expect(await box.next()).toMatchObject({ t: 'welcome' })
  await until(() => t.ctx.hub.isOnline(machineId))
  return { send: (m: unknown) => ws.send(JSON.stringify(m)), next: () => box.next<Msg>() }
}

const get = <T>(url: string, token = TOKEN) =>
  t.app
    .inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } })
    .then((r) => ({ status: r.statusCode, body: r.json() as T }))

const create = (o: Record<string, unknown> = {}) =>
  t.app
    .inject({
      method: 'POST',
      url: `${BASE}/chats`,
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: {
        feishuChatId: CHAT,
        workItem: { id: 1, name: '登录改版', url: 'https://project.feishu.cn/x/story/detail/1' },
        ...o,
      },
    })
    .then((r) => ({ status: r.statusCode, body: r.json() as FeishuProjectChatDto }))

/** A team with the main app in CHAT and 赵六's bot on his machine (offline until `daemon` is called). */
async function setup() {
  const sys = await t.seed.user({ role: 'sysadmin' })
  const zhao = await t.seed.user({ name: '赵六' })
  const { machine, token } = await t.seed.machine(zhao.id)
  const bot = await t.seed.bot({ ownerId: zhao.id, name: '工作Bot', machineId: machine.id })
  const adminHttp = client(t, await t.seed.cookie(sys.id))
  expect((await adminHttp.put('/api/admin/feishu', { appId: MAIN, appSecret: 's' })).status).toBe(200)
  const fu = t.feishu.user()
  await t.db
    .insert(feishuIdentities)
    .values({ userId: sys.id, unionId: fu.unionId, openId: fu.openId, name: fu.name, accessToken: seal('u') })
  t.ctx.config.feishuProjectTokens = integrationTokens(`${bot.teamId}:${TOKEN}`)
  t.feishu.chats.set(MAIN, [{ chatId: CHAT, name: '登录改版需求群', avatar: null, ownerUnionId: fu.unionId }])
  t.feishu.members.set(CHAT, [fu.unionId])
  const asZhao = client(t, await t.seed.cookie(zhao.id))
  const stateOf = async (groupId: string) =>
    (await asZhao.get<GroupBotStateDto[]>(`/api/groups/${groupId}/bot-states`)).body.find(
      (s) => s.botId === bot.id,
    )!
  const bodies = async (groupId: string) =>
    (await asZhao.get<TimelineDto>(`/api/groups/${groupId}/timeline`)).body.messages.map((m) => m.body)
  return { sys, zhao, machine, token, bot, asZhao, stateOf, bodies, teamId: bot.teamId }
}

const ready = (req: Msg) => ({
  t: 'workspace.state',
  groupId: req.groupId,
  botId: req.botId,
  requestId: req.requestId,
  state: 'ready',
  path: req.path,
  git: null,
  remotes: [],
  error: null,
})

describe('需求群建群自动绑定工作区', () => {
  it('binds the directory asked for when the bot is online, without asking its owner', async () => {
    const s = await setup()
    const d = await daemon(s.token, s.machine.id)
    const res = await create({ repo: REPO, botNames: ['工作Bot'], botWorkspaces: { 工作Bot: '/src/app' } })
    expect(res.body.created).toBe(true)
    const req = await d.next()
    expect(req).toMatchObject({ t: 'workspace.cd', groupId: res.body.groupId, path: '/src/app' })
    d.send(ready(req))
    await until(async () => (await s.stateOf(res.body.groupId)).state === 'ready')
    expect(await s.stateOf(res.body.groupId)).toMatchObject({ workspace: 'cd', path: '/src/app' })
    expect((await s.bodies(res.body.groupId)).some((b) => b.includes('确认工作区'))).toBe(false)
  })

  it('reuses a clone of the repo the bot’s machine already has, skipping managed copies', async () => {
    const s = await setup()
    const d = await daemon(s.token, s.machine.id)
    const known = { url: REPO.url, teamId: s.teamId, machineId: s.machine.id }
    await recordRepo(t.ctx, { ...known, path: '/Users/z/code/app' })
    await recordRepo(t.ctx, { ...known, path: '/Users/z/gonggong/workspaces/g/b/r' })
    const res = await create({ repo: REPO, botNames: ['工作Bot'] })
    expect(await d.next()).toMatchObject({ t: 'workspace.cd', path: '/Users/z/code/app' })
    expect(res.body.created).toBe(true)
  })

  it('falls back to a managed clone, telling the group when the asked directory cannot be used', async () => {
    const s = await setup()
    const d = await daemon(s.token, s.machine.id)
    const res = await create({ repo: REPO, botNames: ['工作Bot'], botWorkspaces: { 工作Bot: 'src/app' } })
    expect(await d.next()).toMatchObject({ t: 'workspace.ensure', groupId: res.body.groupId })
    const bodies = await s.bodies(res.body.groupId)
    expect(bodies).toContain('工作Bot · 指定的工作目录 src/app 暂不可用，已自动改用其他工作区')
    expect(bodies.some((b) => b.includes('确认工作区'))).toBe(false)
  })

  it('does not wait on an offline machine: managed clone once it connects', async () => {
    const s = await setup()
    const res = await create({ repo: REPO, botNames: ['工作Bot'], botWorkspaces: { 工作Bot: '/src/app' } })
    expect(res.status).toBe(200)
    expect(await s.stateOf(res.body.groupId)).toMatchObject({ state: 'pending', workspace: 'managed' })
    expect(await s.bodies(res.body.groupId)).toContain(
      '工作Bot · 指定的工作目录 /src/app 暂不可用，已自动改用其他工作区',
    )
  })

  it('uses the bot’s default directory in a group without a repo', async () => {
    const s = await setup()
    await t.db.update(bots).set({ defaultWorkspace: '/src/default' }).where(eq(bots.id, s.bot.id))
    const d = await daemon(s.token, s.machine.id)
    await create({ botNames: ['工作Bot'] })
    expect(await d.next()).toMatchObject({ t: 'workspace.cd', path: '/src/default', repo: null })
  })

  it('keeps asking the owner when autoPrepareWorkspace is off', async () => {
    const s = await setup()
    await daemon(s.token, s.machine.id)
    const res = await create({ repo: REPO, botNames: ['工作Bot'], autoPrepareWorkspace: false })
    expect(await s.stateOf(res.body.groupId)).toMatchObject({ state: 'confirm' })
  })

  it('leaves an already bound group’s bots and workspaces alone', async () => {
    await setup()
    const first = await create()
    const again = await create({ botNames: ['工作Bot'], botWorkspaces: { 工作Bot: '/src/app' } })
    expect(again.body).toEqual({ groupId: first.body.groupId, created: false })
    const rows = await t.db.select().from(groupBots).where(eq(groupBots.groupId, first.body.groupId))
    expect(rows).toEqual([])
  })

  it('uses isolated managed worktree with workBranch even when a local clone exists on the machine', async () => {
    const s = await setup()
    const d = await daemon(s.token, s.machine.id, ['worktree'])
    await recordRepo(t.ctx, {
      url: REPO.url,
      teamId: s.teamId,
      machineId: s.machine.id,
      path: '/Users/z/code/app',
    })

    const res = await create({
      repo: { ...REPO, workBranch: 'feature-101' },
      botNames: ['工作Bot'],
      useWorktree: true,
    })
    expect(res).toMatchObject({ status: 200, body: { created: true } })
    const req = await d.next()
    expect(req).toMatchObject({
      t: 'workspace.ensure',
      groupId: res.body.groupId,
      allowWorktree: true,
      repo: { url: REPO.url, branch: REPO.branch, workBranch: 'feature-101' },
    })
    const group = (await s.asZhao.get<GroupDto>(`/api/groups/${res.body.groupId}`)).body
    expect(group.repo).toEqual({ ...REPO, workBranch: 'feature-101' })
  })

  it('skips local clone reuse when useWorktree is true even without a fixed workBranch', async () => {
    const s = await setup()
    const d = await daemon(s.token, s.machine.id, ['worktree'])
    await recordRepo(t.ctx, {
      url: REPO.url,
      teamId: s.teamId,
      machineId: s.machine.id,
      path: '/Users/z/code/app',
    })

    const res = await create({ repo: REPO, botNames: ['工作Bot'], useWorktree: true })
    expect(res).toMatchObject({ status: 200, body: { created: true } })
    expect(await d.next()).toMatchObject({
      t: 'workspace.ensure',
      groupId: res.body.groupId,
      allowWorktree: true,
      repo: { url: REPO.url, branch: REPO.branch },
    })
  })

  it('updates workBranch in place on an existing group with the same repo and re-ensures managed bots', async () => {
    const s = await setup()
    const d = await daemon(s.token, s.machine.id, ['worktree'])
    const first = await create({ repo: REPO, botNames: ['工作Bot'], useWorktree: true })
    const firstReq = await d.next()
    expect(firstReq).toMatchObject({ t: 'workspace.ensure', allowWorktree: true })
    d.send({ ...ready(firstReq), path: '/Users/z/gonggong/workspaces/g/b/app' })
    await until(async () => (await s.stateOf(first.body.groupId)).state === 'ready')

    const second = await create({
      repo: { ...REPO, workBranch: 'feature-202' },
      botNames: ['工作Bot'],
      useWorktree: true,
    })
    expect(second).toEqual({ status: 200, body: { groupId: first.body.groupId, created: false } })
    expect(await d.next()).toMatchObject({
      t: 'workspace.ensure',
      groupId: first.body.groupId,
      allowWorktree: true,
      repo: { url: REPO.url, branch: REPO.branch, workBranch: 'feature-202' },
    })
    const group = (await s.asZhao.get<GroupDto>(`/api/groups/${first.body.groupId}`)).body
    expect(group.repo).toEqual({ ...REPO, workBranch: 'feature-202' })
  })

  it('rejects an invalid workBranch on create', async () => {
    await setup()
    expect((await create({ repo: { ...REPO, workBranch: 'main' }, useWorktree: true })).status).toBe(400)
    expect((await create({ repo: { ...REPO, workBranch: 'gg/auto' }, useWorktree: true })).status).toBe(400)
  })

  it('backfills repo, workBranch, notice, and worktree onto a bare group created manually from Feishu', async () => {
    const s = await setup()
    const d = await daemon(s.token, s.machine.id, ['worktree'])
    const asSys = client(t, await t.seed.cookie(s.sys.id))
    const manual = await asSys.post<GroupFromFeishuDto>('/api/groups/from-feishu', {
      chatId: CHAT,
      name: '手动建群',
    })
    expect(manual.status).toBe(200)
    const groupId = manual.body.group.id
    expect(manual.body.group.repo).toBeNull()
    expect((await asSys.post(`/api/groups/${groupId}/bots`, { botId: s.bot.id })).status).toBe(200)
    await until(async () => (await s.stateOf(groupId)).state === 'ready')
    expect(await s.stateOf(groupId)).toMatchObject({ state: 'ready', workspace: 'managed' })

    const synced = await create({
      repo: { ...REPO, workBranch: 'feature-812' },
      useWorktree: true,
      botRepliesInThread: true,
      replyStyle: 'tech',
      botNames: ['工作Bot'],
    })
    expect(synced).toEqual({ status: 200, body: { groupId, created: false } })
    expect(await d.next()).toMatchObject({
      t: 'workspace.ensure',
      groupId,
      allowWorktree: true,
      repo: { url: REPO.url, branch: REPO.branch, workBranch: 'feature-812' },
    })
    const group = (await s.asZhao.get<GroupDto>(`/api/groups/${groupId}`)).body
    expect(group.repo).toEqual({ ...REPO, workBranch: 'feature-812' })
    expect(group.notice).toBe('需求：登录改版\nhttps://project.feishu.cn/x/story/detail/1')
    expect(group).toMatchObject({ replyStyle: 'tech', botRepliesInThread: true })
  })

  it('backfills default bots and worktree onto an empty bare group created manually from Feishu', async () => {
    const s = await setup()
    const d = await daemon(s.token, s.machine.id, ['worktree'])
    const asSys = client(t, await t.seed.cookie(s.sys.id))
    await asSys.put(`/api/bots/${s.bot.id}/feishu`, { appId: 'cli_work', appSecret: 's' })
    const manual = await asSys.post<GroupFromFeishuDto>('/api/groups/from-feishu', {
      chatId: CHAT,
      name: '空群',
    })
    expect(manual.status).toBe(200)
    const groupId = manual.body.group.id
    expect(manual.body.group.botIds).toEqual([])

    const synced = await create({
      repo: { ...REPO, workBranch: 'feature-812' },
      useWorktree: true,
      botNames: ['工作Bot'],
    })
    expect(synced).toEqual({ status: 200, body: { groupId, created: false } })
    expect(await d.next()).toMatchObject({
      t: 'workspace.ensure',
      groupId,
      allowWorktree: true,
      repo: { url: REPO.url, branch: REPO.branch, workBranch: 'feature-812' },
    })
    const group = (await asSys.get<GroupDto>(`/api/groups/${groupId}`)).body
    expect(group.botIds).toEqual([s.bot.id])
    expect(group.repo).toEqual({ ...REPO, workBranch: 'feature-812' })
    expect(t.feishu.botsAdded.map((b) => b.botAppId)).toEqual(['cli_work'])
  })

  it('does not overwrite an existing group’s different primary repo', async () => {
    const s = await setup()
    const asSys = client(t, await t.seed.cookie(s.sys.id))
    const first = await create({ repo: REPO })
    const otherRepo = {
      url: 'https://gitlab.example.com/luke-plus/other.git',
      branch: 'main',
      workBranch: 'f-1',
    }
    const again = await create({ repo: otherRepo })
    expect(again).toEqual({ status: 200, body: { groupId: first.body.groupId, created: false } })
    const group = (await asSys.get<GroupDto>(`/api/groups/${first.body.groupId}`)).body
    expect(group.repo).toEqual({ ...REPO, workBranch: null })
  })
})

describe('需求群建群拉 Bot 的飞书应用', () => {
  it('pulls named bots’ apps into the chat; a refusal neither blocks the group nor the other bots', async () => {
    const s = await setup()
    const setApp = (botId: string, appId: string) =>
      s.asZhao.put(`/api/bots/${botId}/feishu`, { appId, appSecret: 's' })
    expect((await setApp(s.bot.id, 'cli_work')).status).toBe(200)
    const other = await t.seed.bot({ ownerId: s.zhao.id, name: '审查Bot', machineId: s.machine.id })
    expect((await setApp(other.id, 'cli_review')).status).toBe(200)
    const inChat = await t.seed.bot({ ownerId: s.zhao.id, name: '在群Bot', machineId: s.machine.id })
    expect((await setApp(inChat.id, 'cli_in')).status).toBe(200)
    t.feishu.chats.set('cli_in', [{ chatId: CHAT, name: '登录改版需求群', avatar: null }])

    const res = await create({ botNames: ['工作Bot', '审查Bot'] })
    expect(res.body.created).toBe(true)
    expect(t.feishu.botsAdded.map((b) => b.botAppId).sort()).toEqual(['cli_review', 'cli_work'])

    t.feishu.botsAdded.length = 0
    t.feishu.addBotError = 'unavailable ids: [cli_x]'
    t.feishu.addBotErrorCode = 232043
    t.feishu.chats.set(MAIN, [
      ...(t.feishu.chats.get(MAIN) ?? []),
      { chatId: 'oc_req2', name: '第二个需求', avatar: null },
    ])
    t.feishu.members.set('oc_req2', t.feishu.members.get(CHAT) ?? [])
    const second = await create({ feishuChatId: 'oc_req2', botNames: ['工作Bot', '审查Bot'] })
    expect(second).toMatchObject({ status: 200, body: { created: true } })
    const notes = (
      await t.db.select().from(messages).where(eq(messages.groupId, second.body.groupId))
    ).filter((m) => m.body.includes('没能自动拉入飞书群'))
    expect(notes.map((m) => (m.meta as { feishuIssue: { botId: string } }).feishuIssue.botId).sort()).toEqual(
      [s.bot.id, other.id].sort(),
    )
  })
})

describe('飞书项目 · Bot 与目录查询接口', () => {
  it('lists the team’s bots with presence, default and recent directories, and Feishu apps', async () => {
    const s = await setup()
    const outsider = await t.seed.user({ name: '外队', teamId: null })
    const otherTeam = await t.seed.team({ ownerId: outsider.id })
    await t.seed.bot({ ownerId: outsider.id, name: '外队Bot', teamId: otherTeam.id })
    await t.db.update(bots).set({ defaultWorkspace: '/src/default' }).where(eq(bots.id, s.bot.id))
    await s.asZhao.put(`/api/bots/${s.bot.id}/feishu`, { appId: 'cli_work', appSecret: 's' })
    const known = { url: REPO.url, teamId: s.teamId, machineId: s.machine.id }
    await recordRepo(t.ctx, { ...known, path: '/Users/z/code/app' })
    await recordRepo(t.ctx, { ...known, path: '/Users/z/.gonggong/workspaces/g/b/r' })
    const g = await t.seed.group({ createdBy: s.zhao.id })
    await t.db
      .insert(groupBots)
      .values({ groupId: g.id, botId: s.bot.id, workspaceKind: 'cd', cdPath: '/Users/z/code/app' })

    const offline = await get<FeishuProjectBotsDto>(`${BASE}/bots`)
    expect(offline.body.bots).toEqual([
      {
        id: s.bot.id,
        name: '工作Bot',
        online: false,
        defaultWorkspace: '/src/default',
        hasFeishuApp: true,
        recentWorkspaces: ['/Users/z/code/app'],
      },
    ])
    await daemon(s.token, s.machine.id)
    expect((await get<FeishuProjectBotsDto>(`${BASE}/bots`)).body.bots[0]?.online).toBe(true)
    expect((await get(`${BASE}/bots`, 'nope-nope-nope-nope-nope-nope')).status).toBe(401)
  })

  it('browses a bot’s machine through its daemon, offline answering empty, other teams refused', async () => {
    const s = await setup()
    const dirs = (name: string, path?: string) =>
      get<FeishuProjectDirsDto>(
        `${BASE}/bots/${encodeURIComponent(name)}/dirs${path ? `?path=${encodeURIComponent(path)}` : ''}`,
      )
    expect(await dirs('工作Bot')).toEqual({
      status: 200,
      body: { path: '', parent: null, dirs: [], offline: true },
    })

    const d = await daemon(s.token, s.machine.id)
    const pending = dirs('工作Bot', '/src')
    const req = await d.next()
    expect(req).toMatchObject({ t: 'dir.list', path: '/src', hidden: false })
    d.send({
      t: 'dir.result',
      requestId: req.requestId,
      path: '/src',
      entries: [{ name: 'pay', git: true, modified: null }],
      git: null,
      unusable: null,
      error: null,
    })
    expect(await pending).toEqual({
      status: 200,
      body: { path: '/src', parent: '/', dirs: [{ name: 'pay', path: '/src/pay' }] },
    })

    const outsider = await t.seed.user({ name: '外队', teamId: null })
    const otherTeam = await t.seed.team({ ownerId: outsider.id })
    const theirs = await t.seed.bot({ ownerId: outsider.id, name: '外队Bot', teamId: otherTeam.id })
    expect((await dirs('外队Bot')).status).toBe(403)
    expect((await dirs(theirs.id)).status).toBe(403)
    expect((await dirs('没有这个Bot')).status).toBe(404)
    expect((await get(`${BASE}/bots/工作Bot/dirs`, 'nope-nope-nope-nope-nope-nope')).status).toBe(401)
  })

  it('names the parent of a listed directory', () => {
    expect(parentOf('/')).toBeNull()
    expect(parentOf('/Users')).toBe('/')
    expect(parentOf('/Users/z/code/')).toBe('/Users/z')
    expect(parentOf('C:\\')).toBeNull()
    expect(parentOf('C:\\Users')).toBe('C:\\')
    expect(parentOf('C:\\Users\\z')).toBe('C:\\Users')
  })
})
