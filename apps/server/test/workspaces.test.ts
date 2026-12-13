import {
  type BotDto,
  type DirListingDto,
  type GroupBotStateDto,
  type GroupDto,
  PROTOCOL_VERSION,
  type RepoCandidatesDto,
  type TimelineDto,
  type WebEvent,
} from '@gonggong/protocol'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bots, groupBots, groupRepos, groups, messages, runs } from '../src/db/schema.js'
import { triggerRuns } from '../src/modules/runs/trigger.js'
import { requestCd } from '../src/modules/workspaces/cd.js'
import { ensureWorkspace } from '../src/modules/workspaces/provision.js'
import { createTestApp, inbox, type TestApp } from './support/app.js'
import { bareRepo } from './support/git.js'
import { client } from './support/http.js'

let t: TestApp
beforeEach(async () => {
  t = await createTestApp()
})
afterEach(() => t.close())

type Msg = Record<string, unknown> & {
  t: string
  requestId?: string
  path?: string | null
  repo?: { id: string; url: string }
}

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
  const close = async () => {
    ws.close()
    await box.closed
    await until(async () => !t.ctx.hub.isOnline(machineOf.get(token)!))
  }
  return {
    send: (m: unknown) => ws.send(JSON.stringify(m)),
    next: () => box.next<Msg>(),
    close,
  }
}
const machineOf = new Map<string, string>()

async function until(check: () => Promise<boolean> | boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('condition not met in time')
    await new Promise((r) => setTimeout(r, 20))
  }
}

const git = { branch: 'main', ahead: 0, behind: 0, dirty: false, workspace: 'managed' as const, repos: [] }
const reply = (req: Msg, o: Record<string, unknown> = {}) => ({
  t: 'workspace.state',
  groupId: req.groupId,
  botId: req.botId,
  requestId: req.requestId,
  state: 'ready',
  path: `/h/workspaces/${req.groupId}/${req.botId}/${req.repo?.id ?? '_empty'}`,
  git,
  error: null,
  ...o,
})

async function world() {
  const alice = await t.seed.user({ name: '王磊' })
  const bob = await t.seed.user({ name: '陈晨' })
  const a = await t.seed.machine(alice.id)
  const b = await t.seed.machine(bob.id)
  machineOf.set(a.token, a.machine.id)
  machineOf.set(b.token, b.machine.id)
  const bot = await t.seed.bot({ ownerId: alice.id, name: '小王的 Claude', machineId: a.machine.id })
  const bobBot = await t.seed.bot({ ownerId: bob.id, name: '陈晨的 Codex', machineId: b.machine.id })
  const asAlice = client(t, await t.seed.cookie(alice.id))
  const asBob = client(t, await t.seed.cookie(bob.id))
  const repo = bareRepo()
  const createGroup = async (
    o: { repo?: boolean; botIds?: string[]; workspaces?: Record<string, string | null> } = {},
  ) =>
    (
      await asAlice.post<GroupDto>('/api/groups', {
        name: '仓库协作',
        kind: 'group',
        botIds: o.botIds ?? [bot.id],
        repo: o.repo === false ? null : { url: repo.url, branch: 'main' },
        ...(o.workspaces && { workspaces: o.workspaces }),
      })
    ).body
  const states = async (groupId: string) =>
    (await asAlice.get<GroupBotStateDto[]>(`/api/groups/${groupId}/bot-states`)).body
  const stateOf = async (groupId: string, botId = bot.id) =>
    (await states(groupId)).find((s) => s.botId === botId)!
  const bodies = async (groupId: string) =>
    (await asAlice.get<TimelineDto>(`/api/groups/${groupId}/timeline`)).body.messages.map((m) => m.body)
  const repoOf = async (groupId: string) =>
    (await t.db.select().from(groupRepos).where(eq(groupRepos.groupId, groupId)))[0]!
  return { alice, bob, a, b, bot, bobBot, asAlice, asBob, repo, createGroup, states, stateOf, bodies, repoOf }
}

/** The managed clone requested when the bot joined a repo group. */
async function joinEnsure(d: Awaited<ReturnType<typeof daemon>>, groupId: string) {
  const req = await d.next()
  expect(req).toMatchObject({ t: 'workspace.ensure', groupId })
  return req
}

describe('joining a repo-less group without a default workspace', () => {
  it('starts on a managed directory right away so the first @ runs, asking the daemon nothing', async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const g = await w.createGroup({ repo: false })
    expect(await w.stateOf(g.id)).toMatchObject({ state: 'ready', workspace: 'managed' })
    expect(await w.bodies(g.id)).toContain('小王的 Claude 加入 · 使用托管工作区，主人可在聊天区更换')
    const late = Promise.race([d.next(), new Promise((r) => setTimeout(() => r('quiet'), 300))])
    expect(await late).toBe('quiet')
  })
})

describe('confirming the workspace of a bot joining a repo group', () => {
  it('waits for its online owner to choose instead of cloning silently', async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const g = await w.createGroup()
    expect(await w.stateOf(g.id)).toMatchObject({ state: 'confirm', workspace: 'managed', path: null })
    expect(await w.bodies(g.id)).toContain(
      '小王的 Claude 加入 · 等待 王磊 确认工作区：自动克隆或使用本机已有目录',
    )
    // The next message is the owner's choice: no workspace.ensure was sent on join.
    expect(
      (await w.asAlice.put(`/api/groups/${g.id}/bots/${w.bot.id}/workspace`, { path: null })).status,
    ).toBe(204)
    const req = await d.next()
    expect(req).toMatchObject({ t: 'workspace.cd', groupId: g.id, path: null })
    d.send(reply(req))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
  })

  it('does not run the bot nor clone on reconnect while unconfirmed', async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const g = await w.createGroup()
    await d.close()
    const again = await daemon(w.a.token)
    const quiet = Promise.race([again.next(), new Promise((r) => setTimeout(() => r('quiet'), 300))])
    expect(await quiet).toBe('quiet')
    const [m] = await t.db
      .insert(messages)
      .values({
        groupId: g.id,
        kind: 'user',
        authorUserId: w.alice.id,
        body: '@bot hi',
        meta: { mentions: [w.bot.id] },
      })
      .returning()
    await triggerRuns(t.ctx, m!)
    expect(await t.db.select().from(runs).where(eq(runs.groupId, g.id))).toEqual([])
    expect(await w.bodies(g.id)).toContain(
      '小王的 Claude 等待 王磊 确认工作区，本次未执行；确认后重新发起即可',
    )
  })

  it('keeps the owner’s directory choice when a reconnect is racing it', async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const g = await w.createGroup()
    expect(
      (await w.asAlice.put(`/api/groups/${g.id}/bots/${w.bot.id}/workspace`, { path: '/src/local' })).status,
    ).toBe(204)
    await t.db
      .update(groupBots)
      .set({ workspaceState: 'cloning' })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.bot.id)))
    t.ctx.hub.emit('online', w.a.machine.id)

    for (;;) {
      const req = await d.next()
      expect(req.t).not.toBe('workspace.ensure')
      if (req.t === 'workspace.cd') break
    }
  })

  it('lists the owner’s local clones found by the daemon, with where a managed clone would go', async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const g = await w.createGroup()
    const url = `/api/groups/${g.id}/bots/${w.bot.id}/repo-candidates`
    const pending = w.asAlice.get<RepoCandidatesDto>(url)
    const req = await d.next()
    expect(req).toMatchObject({
      t: 'repo.find',
      groupId: g.id,
      botId: w.bot.id,
      repo: { url: w.repo.url },
      names: { group: '仓库协作', bot: '小王的 Claude' },
    })
    d.send({ t: 'repo.found', requestId: req.requestId, managedPath: '/h/workspaces/x', paths: ['/src/pay'] })
    expect((await pending).body).toEqual({
      managedPath: '/h/workspaces/x',
      paths: ['/src/pay'],
      willUseWorktree: false,
    })
    await w.asAlice.post(`/api/groups/${g.id}/members`, { userIds: [w.bob.id] })
    expect((await w.asBob.get(url)).status).toBe(403)
  })
})

describe('choosing workspaces while creating a group', () => {
  it('binds the creator’s bot to the directory picked in the dialog', async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const g = await w.createGroup({ repo: false, workspaces: { [w.bot.id]: '/src/notes' } })
    const req = await d.next()
    expect(req).toMatchObject({ t: 'workspace.cd', groupId: g.id, repo: null, path: '/src/notes' })
    d.send(reply(req, { path: '/src/notes', git: null }))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
    expect(await w.stateOf(g.id)).toMatchObject({ workspace: 'cd', path: '/src/notes' })
  })

  it('clones a repo group right away when the creator left the directory to the system', async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const g = await w.createGroup({ workspaces: { [w.bot.id]: null } })
    await joinEnsure(d, g.id)
    expect(await w.stateOf(g.id)).toMatchObject({ state: 'cloning', workspace: 'managed' })
    expect((await w.bodies(g.id)).some((b) => b.includes('确认工作区'))).toBe(false)
  })

  it('checks a directory picked for a repo group against the repo instead of asking again', async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const g = await w.createGroup({ workspaces: { [w.bot.id]: '/src/pay' } })
    const req = await d.next()
    expect(req).toMatchObject({ t: 'workspace.cd', path: '/src/pay', repo: { url: w.repo.url } })
    d.send(reply(req, { path: '/src/pay' }))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
    expect(await w.stateOf(g.id)).toMatchObject({ workspace: 'cd', path: '/src/pay' })
  })

  it('leaves other owners’ bots to their owners and wants absolute paths', async () => {
    const w = await world()
    const post = (workspaces: Record<string, string | null>) =>
      w.asAlice.post('/api/groups', {
        name: '仓库协作',
        kind: 'group',
        botIds: [w.bot.id, w.bobBot.id],
        repo: null,
        workspaces,
      })
    expect((await post({ [w.bobBot.id]: '/src/x' })).status).toBe(403)
    expect((await post({ [w.bot.id]: 'src/x' })).status).toBe(400)
  })

  it('may turn off base-branch protection for the new group', async () => {
    const w = await world()
    const res = await w.asAlice.post<GroupDto>('/api/groups', {
      name: '仓库协作',
      kind: 'group',
      botIds: [],
      repo: { url: w.repo.url, branch: 'main' },
      protectBase: false,
    })
    expect(res.body.protectBase).toBe(false)
  })
})

describe('joining a repo group', () => {
  it('clones the managed workspace when joining while offline, ignoring the default workspace', async () => {
    const w = await world()
    await t.db.update(bots).set({ defaultWorkspace: '/src/pay' }).where(eq(bots.id, w.bot.id))
    const g = await w.createGroup()
    const d = await daemon(w.a.token)
    const req = await d.next()
    const repo = await w.repoOf(g.id)
    expect(req).toMatchObject({
      t: 'workspace.ensure',
      groupId: g.id,
      botId: w.bot.id,
      repo: { id: repo.id, url: w.repo.url, branch: 'main' },
    })
    expect(await w.stateOf(g.id)).toMatchObject({ state: 'cloning', workspace: 'managed' })
    d.send(reply(req, { state: 'cloning', git: null, path: null }))
    d.send(reply(req))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
    expect(await w.stateOf(g.id)).toEqual({
      botId: w.bot.id,
      workspace: 'managed',
      state: 'ready',
      path: `/h/workspaces/${g.id}/${w.bot.id}/${repo.id}`,
      git,
      error: null,
      reason: null,
      tier: null,
      model: null,
      effort: null,
      context: null,
      extraDirs: [],
      repoPaths: {},
    })
    await until(async () => (await w.bodies(g.id)).includes('小王的 Claude · 已克隆到托管工作区'))
  })

  it('waits for an offline daemon and clones once it comes online', async () => {
    const w = await world()
    const g = await w.createGroup()
    expect(await w.bodies(g.id)).toContain('小王的 Claude 加入 · 所在电脑离线，上线后克隆托管工作区')
    expect(await w.stateOf(g.id)).toMatchObject({ state: 'pending', workspace: 'managed' })
    const d = await daemon(w.a.token)
    d.send(reply(await joinEnsure(d, g.id)))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
  })

  it('asks a connected daemon once while its clone is in flight (a reconnect catch-up may race the join)', async () => {
    const w = await world()
    const g = await w.createGroup()
    const d = await daemon(w.a.token)
    const req = await joinEnsure(d, g.id)
    await ensureWorkspace(t.ctx, g.id, { id: w.bot.id, name: w.bot.name, machineId: w.a.machine.id })
    const late = Promise.race([d.next(), new Promise((r) => setTimeout(() => r('quiet'), 300))])
    expect(await late).toBe('quiet')
    d.send(reply(req))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
  })

  it('passes a confirmed binding outside the group repo on to the daemon', async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const g = await w.createGroup()
    const url = `/api/groups/${g.id}/bots/${w.bot.id}/workspace`
    // The daemon's online catch-up may still be running and ask for the new group's clone; only the cd matters here.
    const cd = async () => {
      for (;;) {
        const m = (await d.next()) as { t: string }
        if (m.t === 'workspace.cd') return m
      }
    }
    expect((await w.asAlice.put(url, { path: '/src/other' })).status).toBe(204)
    expect(await cd()).toMatchObject({ t: 'workspace.cd', path: '/src/other', force: false })
    expect((await w.asAlice.put(url, { path: '/src/other', force: true })).status).toBe(204)
    expect(await cd()).toMatchObject({ t: 'workspace.cd', path: '/src/other', force: true })
  })

  it('only lets the bot owner bind, and only while the machine is online', async () => {
    const w = await world()
    const g = await w.createGroup()
    await w.asAlice.post(`/api/groups/${g.id}/members`, { userIds: [w.bob.id] })
    const url = `/api/groups/${g.id}/bots/${w.bot.id}/workspace`
    expect((await w.asBob.put(url, { path: '/src/x' })).status).toBe(403)
    expect((await w.asAlice.put(url, { path: 'relative' })).status).toBe(400)
    const offline = await w.asAlice.put<{ message: string }>(url, { path: '/src/x' })
    expect([offline.status, offline.body.message]).toEqual([409, '小王的 Claude 离线，无法绑定工作区'])
  })
})

describe('default workspace', () => {
  const setDefault = (w: Awaited<ReturnType<typeof world>>, path: string) =>
    t.db.update(bots).set({ defaultWorkspace: path }).where(eq(bots.id, w.bot.id))

  it('binds a repo-less group to the default directory on join', async () => {
    const w = await world()
    await setDefault(w, '/src/notes')
    const d = await daemon(w.a.token)
    const g = await w.createGroup({ repo: false })
    const req = await d.next()
    expect(req).toMatchObject({ t: 'workspace.cd', groupId: g.id, repo: null, path: '/src/notes' })
    d.send(reply(req, { path: '/src/notes', git: null }))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
    expect(await w.stateOf(g.id)).toMatchObject({ workspace: 'cd', path: '/src/notes' })
    await until(async () =>
      (await w.bodies(g.id)).includes('小王的 Claude 加入 · 使用默认工作区 /src/notes（主人可改绑）'),
    )
  })

  it('falls back to a managed directory when the default one is refused', async () => {
    const w = await world()
    await setDefault(w, '/src/gone')
    const d = await daemon(w.a.token)
    const g = await w.createGroup({ repo: false })
    const req = await d.next()
    expect(req).toMatchObject({ t: 'workspace.cd', path: '/src/gone', repo: null })
    d.send(reply(req, { state: 'failed', path: null, git: null, error: '目录不存在' }))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
    expect(await w.stateOf(g.id)).toMatchObject({ workspace: 'managed', error: null })
    await until(async () =>
      (await w.bodies(g.id)).includes('小王的 Claude 默认工作区不可用：目录不存在，改用托管工作区'),
    )
  })

  it('waits for an offline daemon and binds the default once it comes online, not again after', async () => {
    const w = await world()
    await setDefault(w, '/src/notes')
    const g = await w.createGroup({ repo: false })
    expect(await w.bodies(g.id)).toContain('小王的 Claude 加入 · 所在电脑离线，上线后使用默认工作区')
    expect((await w.stateOf(g.id)).state).toBe('pending')

    const d = await daemon(w.a.token)
    const req = await d.next()
    expect(req).toMatchObject({ t: 'workspace.cd', path: '/src/notes' })
    d.send(reply(req, { path: '/src/notes', git: null }))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
    await d.close()

    const again = await daemon(w.a.token)
    again.send({ t: 'heartbeat' })
    const late = Promise.race([again.next(), new Promise((r) => setTimeout(() => r('quiet'), 300))])
    expect(await late).toBe('quiet')
  })
})

describe('provisioning', () => {
  it('reports clone failures once, retries when the owner reconnects', async () => {
    const w = await world()
    const g = await w.createGroup()
    const d = await daemon(w.a.token)
    d.send(reply(await joinEnsure(d, g.id), { state: 'failed', git: null, error: 'Permission denied' }))
    await until(async () => (await w.stateOf(g.id)).error === 'Permission denied')
    await d.close()

    const again = await daemon(w.a.token)
    const retry = await again.next()
    expect(retry).toMatchObject({ t: 'workspace.ensure', botId: w.bot.id })
    again.send(reply(retry, { state: 'failed', git: null, error: 'Permission denied' }))
    await until(async () => (await w.stateOf(g.id)).state === 'failed')
    expect((await w.bodies(g.id)).filter((b) => b.includes('Permission denied'))).toEqual([
      '小王的 Claude 工作区创建失败：Permission denied',
    ])
  })

  it('ignores states from machines that do not own the bot and stale or unknown requests', async () => {
    const w = await world()
    const intruder = await daemon(w.b.token)
    const g = await w.createGroup()
    const d = await daemon(w.a.token)
    const req = await joinEnsure(d, g.id)
    intruder.send(reply(req))
    d.send(reply(req, { requestId: 'unknown' }))
    await new Promise((r) => setTimeout(r, 200))
    expect((await w.stateOf(g.id)).state).toBe('cloning')
  })

  it('does not overwrite a concurrent transition to unbound or confirm during ensureWorkspace reconnect', async () => {
    const w = await world()
    const botRef = { id: w.bot.id, name: w.bot.name, machineId: w.a.machine.id }

    const raceOnSecondSelect = (groupId: string, nextState: 'unbound' | 'confirm') => {
      let selects = 0
      const db = new Proxy(t.ctx.db, {
        get(target, prop, receiver) {
          if (prop !== 'select') return Reflect.get(target, prop, receiver)
          return (...args: unknown[]) => {
            selects++
            const q = (target.select as (...a: unknown[]) => unknown)(...args)
            if (selects !== 2) return q
            const origFrom = (q as { from: (...a: unknown[]) => unknown }).from.bind(q)
            return {
              from: (...fArgs: unknown[]) => {
                const afterFrom = origFrom(...fArgs) as { where: (...a: unknown[]) => Promise<unknown> }
                const origWhere = afterFrom.where.bind(afterFrom)
                return {
                  ...afterFrom,
                  where: async (...wArgs: unknown[]) => {
                    await t.db
                      .update(groupBots)
                      .set({ workspaceState: nextState })
                      .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, w.bot.id)))
                    return origWhere(...wArgs)
                  },
                }
              },
            }
          }
        },
      })
      return { ...t.ctx, db }
    }

    // Repo-less group: concurrent transition to 'unbound' must not be overwritten to 'ready'.
    const plain = await w.createGroup({ repo: false })
    await t.db
      .update(groupBots)
      .set({ workspaceState: 'pending' })
      .where(and(eq(groupBots.groupId, plain.id), eq(groupBots.botId, w.bot.id)))
    await ensureWorkspace(raceOnSecondSelect(plain.id, 'unbound'), plain.id, botRef, true)
    expect((await w.stateOf(plain.id)).state).toBe('unbound')

    // Repo group: concurrent transition to 'confirm' must not be overwritten to 'cloning' or send workspace.ensure.
    const repoGroup = await w.createGroup()
    const d = await daemon(w.a.token)
    d.send(reply(await joinEnsure(d, repoGroup.id)))
    await until(async () => (await w.stateOf(repoGroup.id)).state === 'ready')
    await t.db
      .update(groupBots)
      .set({ workspaceState: 'pending' })
      .where(and(eq(groupBots.groupId, repoGroup.id), eq(groupBots.botId, w.bot.id)))
    await ensureWorkspace(raceOnSecondSelect(repoGroup.id, 'confirm'), repoGroup.id, botRef, true)
    expect((await w.stateOf(repoGroup.id)).state).toBe('confirm')
    const late = Promise.race([d.next(), new Promise((r) => setTimeout(() => r('quiet'), 300))])
    expect(await late).toBe('quiet')
  })
})

describe('rebinding the repo', () => {
  it('only admins may change it', async () => {
    const w = await world()
    const g = await w.createGroup()
    await w.asAlice.post(`/api/groups/${g.id}/members`, { userIds: [w.bob.id] })
    expect((await w.asBob.patch(`/api/groups/${g.id}/repo`, { url: w.repo.url, branch: 'dev' })).status).toBe(
      403,
    )
    expect((await w.asBob.patch(`/api/groups/${g.id}/repo`, { url: '', branch: '' })).status).toBe(403)
    expect(
      (await w.asAlice.patch(`/api/groups/${g.id}/repo`, { url: 'ftp://x', branch: 'main' })).status,
    ).toBe(400)
  })

  it('unbinds the repo: managed bots fall back to their default workspace, /cd bots keep their directory', async () => {
    const w = await world()
    await t.db.update(bots).set({ defaultWorkspace: '/src/default' }).where(eq(bots.id, w.bobBot.id))
    const g = await w.createGroup({ botIds: [w.bot.id, w.bobBot.id] })
    const a = await daemon(w.a.token)
    a.send(reply(await joinEnsure(a, g.id)))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
    expect(
      (await w.asAlice.put(`/api/groups/${g.id}/bots/${w.bot.id}/workspace`, { path: '/src/pay' })).status,
    ).toBe(204)
    const cd = await a.next()
    a.send(reply(cd, { path: '/src/pay', git: { ...git, workspace: 'cd' } }))
    await until(async () => (await w.stateOf(g.id)).workspace === 'cd')
    const context = { used: 9000, size: 200000 }
    await t.db
      .update(groupBots)
      .set({ sessionId: 's1', contextUsage: context })
      .where(eq(groupBots.groupId, g.id))

    const res = await w.asAlice.patch<GroupDto>(`/api/groups/${g.id}/repo`, { url: '', branch: '' })
    expect(res.status).toBe(200)
    expect(res.body.repo).toBeNull()
    expect(await t.db.select().from(groupRepos).where(eq(groupRepos.groupId, g.id))).toEqual([])
    expect(await w.stateOf(g.id)).toMatchObject({
      workspace: 'cd',
      state: 'ready',
      path: '/src/pay',
      context,
    })
    // Bob's machine is offline: his bot moves to its default directory, checked once it is back.
    expect(await w.stateOf(g.id, w.bobBot.id)).toMatchObject({
      workspace: 'cd',
      state: 'pending',
      context: null,
    })
    expect(await w.bodies(g.id)).toContain('群解绑仓库 · 各 Bot 改用默认工作区或本机目录，自动克隆保留在本机')
    expect((await w.asAlice.patch(`/api/groups/${g.id}/repo`, { url: '', branch: '' })).status).toBe(200)
  })

  it('refuses unbinding a force-sync group', async () => {
    const w = await world()
    const g = await w.createGroup()
    await t.db.update(groups).set({ mode: 'force' }).where(eq(groups.id, g.id))
    const res = await w.asAlice.patch<{ message: string }>(`/api/groups/${g.id}/repo`, {
      url: '',
      branch: '',
    })
    expect([res.status, res.body.message]).toEqual([409, '强制同步群不能解绑仓库，请先切回分区模式'])
  })

  it('replaces the repo and re-clones every bot, dropping stale replies', async () => {
    const w = await world()
    const g = await w.createGroup()
    const d = await daemon(w.a.token)
    const first = await joinEnsure(d, g.id)
    d.send(reply(first))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
    await updateCd(g.id, w.bot.id)
    const old = await w.repoOf(g.id)

    const other = bareRepo()
    const res = await w.asAlice.patch<GroupDto>(`/api/groups/${g.id}/repo`, {
      url: other.url,
      branch: 'main',
    })
    expect(res.status).toBe(200)
    expect(res.body.repo).toEqual({ url: other.url, branch: 'main', workBranch: null })
    const now = await w.repoOf(g.id)
    expect(now.id).not.toBe(old.id)
    expect(await w.stateOf(g.id)).toMatchObject({
      state: 'cloning',
      workspace: 'managed',
      git: null,
      context: null,
    })
    const [row] = await t.db.select().from(groupBots).where(eq(groupBots.groupId, g.id))
    expect(row).toMatchObject({ cdPath: null, sessionId: null, contextUsage: null })

    const rebuild = await joinEnsure(d, g.id)
    expect(rebuild).toMatchObject({ repo: { id: now.id, url: other.url } })
    d.send(reply(first))
    await new Promise((r) => setTimeout(r, 200))
    expect((await w.stateOf(g.id)).state).toBe('cloning')
    d.send(reply(rebuild))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
    expect(await w.bodies(g.id)).toContain(`群更换仓库 ${other.url} · 基准分支 main · 各 Bot 重建托管工作区`)
  })

  it('binds a repo to a repo-less group, moving bots off their default workspace to a managed clone', async () => {
    const w = await world()
    await t.db.update(bots).set({ defaultWorkspace: '/src/pay' }).where(eq(bots.id, w.bot.id))
    const d = await daemon(w.a.token)
    const g = await w.createGroup({ repo: false })
    d.send(reply(await d.next(), { path: '/src/pay', git: null }))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
    await w.asAlice.patch(`/api/groups/${g.id}/repo`, { url: w.repo.url, branch: 'main' })
    expect(await joinEnsure(d, g.id)).toMatchObject({ repo: { url: w.repo.url } })
    expect(await w.stateOf(g.id)).toMatchObject({ state: 'cloning', workspace: 'managed' })
    expect(await w.bodies(g.id)).toContain(`群绑定仓库 ${w.repo.url} · 基准分支 main · 分区模式`)
  })
})

async function updateCd(groupId: string, botId: string) {
  await t.db
    .update(groupBots)
    .set({
      workspaceKind: 'cd',
      cdPath: '/elsewhere',
      sessionId: 's1',
      contextUsage: { used: 9000, size: 200000 },
    })
    .where(and(eq(groupBots.groupId, groupId), eq(groupBots.botId, botId)))
}

describe('workspace names', () => {
  it('tells the daemon the group and bot names its managed workspace is named after', async () => {
    const w = await world()
    const g = await w.createGroup()
    const d = await daemon(w.a.token)
    const names = { group: '仓库协作', bot: '小王的 Claude' }
    expect(await joinEnsure(d, g.id)).toMatchObject({ names })
    await requestCd(t.ctx, { groupId: g.id, botId: w.bot.id, path: '/src/app' })
    expect(await d.next()).toMatchObject({ t: 'workspace.cd', path: '/src/app', names })
  })
})

describe('/cd requests', () => {
  it('clears the previous Git status when switching to a non-Git workspace', async () => {
    const w = await world()
    const g = await w.createGroup({ repo: false })
    const d = await daemon(w.a.token)
    await requestCd(t.ctx, { groupId: g.id, botId: w.bot.id, path: '/src/git' })
    d.send(reply(await d.next(), { path: '/src/git', git: { ...git, workspace: 'cd' } }))
    await until(async () => (await w.stateOf(g.id)).git !== null)
    await requestCd(t.ctx, { groupId: g.id, botId: w.bot.id, path: '/src/plain' })
    d.send(reply(await d.next(), { path: '/src/plain', git: null }))
    await until(async () => (await w.stateOf(g.id)).path === '/src/plain')
    expect((await w.stateOf(g.id)).git).toBeNull()
  })

  it('keeps a new directory binding when the superseded clone answers late', async () => {
    const w = await world()
    const g = await w.createGroup()
    const d = await daemon(w.a.token)
    const cloning = await joinEnsure(d, g.id)
    await requestCd(t.ctx, { groupId: g.id, botId: w.bot.id, path: '/src/new' })
    const cd = await d.next()
    d.send(reply(cd, { path: '/src/new', git: { ...git, workspace: 'cd' } }))
    await until(async () => (await w.stateOf(g.id)).workspace === 'cd')

    d.send(reply(cloning))
    await new Promise((r) => setTimeout(r, 200))
    expect(await w.stateOf(g.id)).toMatchObject({
      workspace: 'cd',
      state: 'ready',
      path: '/src/new',
    })
    expect(await w.bodies(g.id)).not.toContain('小王的 Claude · 已克隆到托管工作区')
  })

  it('resumes the managed clone when the directory that replaced it is refused', async () => {
    const w = await world()
    const g = await w.createGroup()
    const d = await daemon(w.a.token)
    await joinEnsure(d, g.id)
    await requestCd(t.ctx, { groupId: g.id, botId: w.bot.id, path: '/src/bad' })
    const cd = await d.next()
    d.send(reply(cd, { state: 'failed', path: null, git: null, error: '目录不存在' }))
    await until(async () => (await w.bodies(g.id)).includes('小王的 Claude 绑定工作区失败：目录不存在'))

    const retry = await joinEnsure(d, g.id)
    d.send(reply(retry))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
    expect(await w.stateOf(g.id)).toMatchObject({ workspace: 'managed', state: 'ready' })
  })

  it('binds to a validated directory, keeps the workspace on refusal, and goes back to managed', async () => {
    const w = await world()
    const g = await w.createGroup()
    const d = await daemon(w.a.token)
    d.send(reply(await joinEnsure(d, g.id)))
    await until(async () => (await w.stateOf(g.id)).state === 'ready')
    const repo = await w.repoOf(g.id)
    const said = (text: string) => until(async () => (await w.bodies(g.id)).includes(text))

    expect(await requestCd(t.ctx, { groupId: g.id, botId: w.bot.id, path: '/tmp/foreign' })).toBe(true)
    const badReq = await d.next()
    expect(badReq).toMatchObject({
      t: 'workspace.cd',
      path: '/tmp/foreign',
      repo: { id: repo.id, url: w.repo.url, branch: 'main' },
    })
    d.send(reply(badReq, { state: 'failed', path: null, git: null, error: 'remote 与群仓库不一致（x）' }))
    await said('小王的 Claude 绑定工作区失败：remote 与群仓库不一致（x）')
    expect(await w.stateOf(g.id)).toMatchObject({ state: 'ready', workspace: 'managed', error: null })

    await requestCd(t.ctx, { groupId: g.id, botId: w.bot.id, path: '/src/clone' })
    d.send(reply(await d.next(), { path: '/src/clone', git: { ...git, workspace: 'cd' } }))
    await said('✓ 小王的 Claude 已绑定到 /src/clone（本机目录）')
    expect(await w.stateOf(g.id)).toMatchObject({ state: 'ready', workspace: 'cd' })
    const [row] = await t.db.select().from(groupBots).where(eq(groupBots.groupId, g.id))
    expect(row).toMatchObject({ cdPath: '/src/clone', workspacePath: '/src/clone' })

    await requestCd(t.ctx, { groupId: g.id, botId: w.bot.id, path: null })
    const backReq = await d.next()
    expect(backReq).toMatchObject({ t: 'workspace.cd', path: null })
    d.send(reply(backReq, { state: 'cloning', path: null, git: null }))
    d.send(reply(backReq))
    const managed = async () => (await w.bodies(g.id)).filter((b) => b === '✓ 小王的 Claude 已使用托管工作区')
    await until(async () => (await managed()).length === 1)
    expect(await w.stateOf(g.id)).toMatchObject({ state: 'ready', workspace: 'managed' })
  })

  it('returns false when the owner is offline; repo-less groups send no repo', async () => {
    const w = await world()
    const g = await w.createGroup()
    expect(await requestCd(t.ctx, { groupId: g.id, botId: w.bot.id, path: '/x' })).toBe(false)
    const d = await daemon(w.a.token)
    await joinEnsure(d, g.id)
    const plain = await w.createGroup({ repo: false })
    expect(await requestCd(t.ctx, { groupId: plain.id, botId: w.bot.id, path: '/x' })).toBe(true)
    expect(await d.next()).toMatchObject({ t: 'workspace.cd', repo: null, path: '/x' })
  })

  it('reports the managed dir of a repo-less group, created not cloned, when a bot goes back to managed', async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const g = await w.createGroup({ repo: false })
    await requestCd(t.ctx, { groupId: g.id, botId: w.bot.id, path: '/src/x' })
    d.send(reply(await d.next(), { path: '/src/x', git: null }))
    await until(async () => (await w.stateOf(g.id)).workspace === 'cd')
    await requestCd(t.ctx, { groupId: g.id, botId: w.bot.id, path: null })
    const back = await d.next()
    expect(back).toMatchObject({ t: 'workspace.cd', path: null, repo: null })
    d.send(reply(back, { git: null }))
    await until(async () => (await w.stateOf(g.id)).workspace === 'managed')
    expect(await w.stateOf(g.id)).toMatchObject({
      state: 'ready',
      path: `/h/workspaces/${g.id}/${w.bot.id}/_empty`,
    })
  })
})

describe('scheduling', () => {
  it('holds runs of a repo group until the workspace is ready', async () => {
    const w = await world()
    const g = await w.createGroup()
    const d = await daemon(w.a.token)
    const req = await joinEnsure(d, g.id)
    d.send(reply(req, { state: 'cloning', git: null, path: null }))
    await until(async () => (await w.stateOf(g.id)).state === 'cloning')
    const seen: WebEvent[] = []
    t.ctx.bus.attach(w.alice.id, (e) => seen.push(e))
    const [m] = await t.db
      .insert(messages)
      .values({
        groupId: g.id,
        kind: 'user',
        authorUserId: w.alice.id,
        body: '@bot hi',
        meta: { mentions: [w.bot.id] },
      })
      .returning()
    await triggerRuns(t.ctx, m!)
    const [queued] = await t.db.select().from(runs).where(eq(runs.groupId, g.id))
    expect(queued).toMatchObject({ status: 'queued', step: '工作区准备中' })

    d.send(reply(req))
    const start = await d.next()
    expect(start).toMatchObject({ t: 'run.start', runId: queued!.id })
    await until(() => seen.some((e) => e.t === 'run.updated' && e.run.status === 'running'))
  })

  it('moves a bot left without a workspace onto a managed directory when @-ed, and runs it', async () => {
    const w = await world()
    const g = await w.createGroup({ repo: false })
    await t.db
      .update(groupBots)
      .set({ workspaceState: 'unbound' })
      .where(and(eq(groupBots.groupId, g.id), eq(groupBots.botId, w.bot.id)))
    const [m] = await t.db
      .insert(messages)
      .values({
        groupId: g.id,
        kind: 'user',
        authorUserId: w.alice.id,
        body: '@bot hi',
        meta: { mentions: [w.bot.id] },
      })
      .returning()
    await triggerRuns(t.ctx, m!)
    expect(await t.db.select().from(runs).where(eq(runs.groupId, g.id))).toHaveLength(1)
    expect(await w.stateOf(g.id)).toMatchObject({ state: 'ready', workspace: 'managed' })
    expect(await w.bodies(g.id)).toContain('小王的 Claude · 使用托管工作区，主人可在聊天区更换')
  })
})

describe('directory picker and default workspace', () => {
  const dirResult = (req: Msg, o: Record<string, unknown> = {}) => ({
    t: 'dir.result',
    requestId: req.requestId,
    path: req.path ?? '/Users/w',
    entries: [{ name: 'pay', git: true }],
    git: null,
    unusable: null,
    roots: ['/'],
    places: [{ kind: 'home', name: 'w', path: '/Users/w' }],
    canCreate: true,
    error: null,
    ...o,
  })

  it("lists a machine's directories for its owner only", async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const dirs = `/api/machines/${w.a.machine.id}/dirs`
    const pending = w.asAlice.get<DirListingDto>(`${dirs}?path=${encodeURIComponent('/src')}`)
    const req = await d.next()
    expect(req).toMatchObject({ t: 'dir.list', path: '/src' })
    d.send(dirResult(req))
    expect((await pending).body).toEqual({
      path: '/src',
      entries: [{ name: 'pay', git: true, modified: null }],
      git: null,
      unusable: null,
      roots: ['/'],
      places: [{ kind: 'home', name: 'w', path: '/Users/w' }],
      canCreate: true,
    })

    const home = w.asAlice.get<DirListingDto>(dirs)
    const homeReq = await d.next()
    expect(homeReq).toMatchObject({ t: 'dir.list', path: null })
    d.send(dirResult(homeReq, { error: '目录不存在' }))
    expect(await home).toMatchObject({ status: 400, body: { message: '目录不存在' } })

    const hidden = w.asAlice.get<DirListingDto>(`${dirs}?hidden=1`)
    const hiddenReq = await d.next()
    expect(hiddenReq).toMatchObject({ t: 'dir.list', path: null, hidden: true })
    d.send(dirResult(hiddenReq))
    expect((await hidden).status).toBe(200)

    expect((await w.asBob.get(dirs)).status).toBe(403)
    const offline = await w.asBob.get<{ message: string }>(`/api/machines/${w.b.machine.id}/dirs`)
    expect([offline.status, offline.body.message]).toEqual([409, `${w.b.machine.name} 离线，无法浏览目录`])
  })

  it("makes a folder on its owner's online machine, naming one path segment", async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const dirs = `/api/machines/${w.a.machine.id}/dirs`
    const made = w.asAlice.post<{ path: string }>(dirs, { parent: '/Users/w', name: '新项目' })
    const req = await d.next()
    expect(req).toMatchObject({ t: 'dir.create', parent: '/Users/w', name: '新项目' })
    d.send({ t: 'dir.create.result', requestId: req.requestId, path: '/Users/w/新项目', error: null })
    expect((await made).body).toEqual({ path: '/Users/w/新项目' })

    const taken = w.asAlice.post(dirs, { parent: '/Users/w', name: 'pay' })
    const takenReq = await d.next()
    d.send({ t: 'dir.create.result', requestId: takenReq.requestId, path: null, error: '已存在同名文件夹' })
    expect(await taken).toMatchObject({ status: 400, body: { message: '已存在同名文件夹' } })

    for (const name of ['a/b', 'a\\b', '.', '..', '  '])
      expect((await w.asAlice.post(dirs, { parent: '/Users/w', name })).status, name).toBe(400)
    expect((await w.asBob.post(dirs, { parent: '/', name: 'x' })).status).toBe(403)
    const offline = await w.asBob.post<{ message: string }>(`/api/machines/${w.b.machine.id}/dirs`, {
      parent: '/',
      name: 'x',
    })
    expect([offline.status, offline.body.message]).toEqual([409, `${w.b.machine.name} 离线，无法新建文件夹`])
  })

  it('stores the default workspace only after the daemon accepts it', async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const url = `/api/bots/${w.bot.id}/default-workspace`

    const bad = w.asAlice.put(url, { path: '/' })
    d.send(dirResult(await d.next(), { path: '/', unusable: '目录范围过大，请选择具体的项目目录' }))
    expect(await bad).toMatchObject({ status: 400, body: { message: '目录范围过大，请选择具体的项目目录' } })

    const ok = w.asAlice.put<BotDto>(url, { path: '/src/pay' })
    d.send(dirResult(await d.next()))
    expect((await ok).body.defaultWorkspace).toBe('/src/pay')

    expect((await w.asAlice.put<BotDto>(url, { path: null })).body.defaultWorkspace).toBeNull()
    expect((await w.asBob.put(url, { path: '/src' })).status).toBe(403)
  })

  it('does not record a reused managed workspace into cross-group local-paths suggestions', async () => {
    const w = await world()
    const d = await daemon(w.a.token)
    const bot2 = await t.seed.bot({ ownerId: w.alice.id, name: '小王的 Codex', machineId: w.a.machine.id })
    const g1 = await w.createGroup({ botIds: [w.bot.id, bot2.id] })
    const managedPath = '/Users/w/gonggong/workspaces/仓库协作/小王的 Claude/pay'
    expect(
      (await w.asAlice.put(`/api/groups/${g1.id}/bots/${bot2.id}/workspace`, { path: managedPath })).status,
    ).toBe(204)
    const req = await d.next()
    expect(req).toMatchObject({ t: 'workspace.cd', groupId: g1.id, botId: bot2.id, path: managedPath })
    d.send(reply(req, { remotes: [w.repo.url] }))
    await until(async () => (await w.stateOf(g1.id, bot2.id)).state === 'ready')

    const g2 = await w.createGroup()
    const res = await w.asAlice.get<{ machineId: string; path: string }[]>(`/api/groups/${g2.id}/local-paths`)
    expect(res.body).toEqual([])
  })
})
