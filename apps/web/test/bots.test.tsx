import { readFileSync } from 'node:fs'
import type { AgentCatalog, BotDto, BotOwnerDto, MachineDto, UserDto, WebEvent } from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { useSession } from '../src/app/session'
import { loadWorkspace, useWorkspace } from '../src/app/workspace'
import { avatarSrc } from '../src/features/bots/avatars'
import { BotDialog } from '../src/features/bots/BotDialog'
import { BotDetail, type BotTab } from '../src/features/bots/BotSettings'
import { botStateText } from '../src/features/bots/model'
import { storeTeam } from '../src/lib/team'
import { mockCrop, uploadAvatar } from './crop'
import { group } from './gitFixtures'

const wang: UserDto = {
  id: 'u1',
  account: 'wanglei',
  name: '王磊',
  role: 'member',
  mustChangePassword: false,
  disabled: false,
  gitProtocol: 'auto',
  email: null,
  avatar: null,
}
const admin: UserDto = { ...wang, id: 'u9', account: 'chenchen', name: '陈晨', role: 'sysadmin' }

const mbp: MachineDto = {
  id: 'm1',
  ownerId: 'u1',
  name: 'wanglei-mbp',
  os: 'macos',
  arch: 'aarch64',
  online: true,
  agents: [
    {
      kind: 'claude',
      available: true,
      version: '2.1.4',
      path: '/bin/claude',
      minVersion: '2.0.0',
      catalog: null,
      latest: null,
      managed: false,
      upgradeCommand: null,
      installCommand: null,
    },
    {
      kind: 'codex',
      available: false,
      version: null,
      path: null,
      minVersion: '0.160.1',
      catalog: null,
      latest: null,
      managed: false,
      upgradeCommand: null,
      installCommand: null,
    },
  ],
  daemonVersion: '0.1.0',
  features: [],
  lastSeenAt: null,
  hostname: 'wanglei-mbp',
  system: null,
  boundAt: '2026-09-01T00:00:00Z',
  createdAt: '2026-09-01T00:00:00Z',
}

const level = (value: string) => ({ value, name: value })
const CATALOG: AgentCatalog = {
  current: 'sonnet',
  efforts: ['low', 'medium', 'high'].map(level),
  effort: 'medium',
  models: [
    { value: 'sonnet', name: 'Sonnet', efforts: ['low', 'medium', 'high'].map(level), effort: 'medium' },
    { value: 'opus', name: 'Opus', efforts: ['low', 'high', 'max'].map(level), effort: 'high' },
    { value: 'haiku', name: 'Haiku', efforts: [], effort: null },
  ],
}

const bot = (o: Partial<BotDto>): BotDto => ({
  id: 'b1',
  teamId: 't1',
  name: '小王的 Claude',
  ownerId: 'u1',
  ownerName: '王磊',
  agentKind: 'claude',
  avatar: 'role-no',
  followAgent: false,
  avatarUrl: null,
  machineId: 'm1',
  machineName: 'wanglei-mbp',
  binding: 'bound',
  presence: 'online',
  systemPrompt: '',
  tier: 'workspace',
  triggerScope: 'all',
  access: { trusted: 'ask', others: 'auto' },
  triggerList: [],
  concurrency: 2,
  createdBy: 'u1',
  agentVersion: '2.1.4',
  agentMinVersion: '2.0.0',
  groupCount: 0,
  defaultWorkspace: null,
  approval: 'ask',
  allowlist: [],
  alwaysAllow: [],
  aiReview: false,
  model: null,
  effort: null,
  catalog: null,
  gitName: null,
  gitEmail: null,
  gitDefaultEmail: 'b1@bots.gonggong.local',
  sharedWith: [],
  agentSettings: {},
  ...o,
})

type Handler = (body: unknown) => unknown
let routes: Record<string, Handler>
let calls: { key: string; body: unknown }[]

beforeEach(() => {
  calls = []
  routes = {
    'GET /api/bots': () => [],
    'GET /api/machines': () => [],
    'GET /api/notifications/unread': () => ({ n: 0 }),
    'GET /api/bots/b1/activity': () => [],
    'GET /api/users': () => [
      { id: 'u1', name: '王磊', account: 'wanglei' },
      { id: 'u2', name: '李建国', account: 'lijg' },
    ],
  }
  vi.stubGlobal(
    'WebSocket',
    class {
      close() {}
    },
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const key = `${init.method ?? 'GET'} ${url}`
      const body =
        init.body instanceof FormData ? init.body : init.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ key, body })
      // 管理后台 · Bot lists every team's bots; here they are the open team's.
      const h = routes[key] ?? (key === 'GET /api/admin/bots' ? routes['GET /api/bots'] : undefined)
      if (!h) return new Response(JSON.stringify({ error: 'not_found', message: key }), { status: 404 })
      const res = await h(body)
      return res instanceof Response ? res : new Response(JSON.stringify(res))
    }),
  )
  useWorkspace.setState({ groups: [], bots: [], machines: [], notifCount: 0 })
})
afterEach(() => vi.unstubAllGlobals())

function renderAt(path: string, user: UserDto) {
  useSession.setState({ user, status: 'ready' })
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

/** Members open their bots from 电脑与 Bot: an overview in the main area, settings in a dialog. */
async function openMyBot(name = '小王的 Claude') {
  const rail = screen.getByRole('navigation', { name: '应用导航' })
  fireEvent.click(await within(rail).findByRole('button', { name: '电脑与 Bot' }))
  const nav = await screen.findByRole('navigation', { name: '电脑与 Bot' })
  fireEvent.click(await within(nav).findByRole('link', { name: new RegExp(name) }))
  const page = await screen.findByRole('region', { name: 'Bot 概况' })
  fireEvent.click(within(page).getByRole('button', { name: '编辑 Bot' }))
  return screen.findByRole('complementary', { name: 'Bot 详情' })
}

/** Settings are grouped in tabs: 基本信息 / 运行配置 / 权限 / 高级 (+ 用量 in the admin panel). */
function openTab(detail: HTMLElement, name: string) {
  fireEvent.click(within(detail).getByRole('tab', { name }))
}

const MORE = '设置供应商、模型与默认工作区…'

describe('workspace store', () => {
  it('loads bots, machines and unread notifications, then follows realtime events', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    routes['GET /api/machines'] = () => [mbp]
    routes['GET /api/notifications/unread'] = () => ({ n: 1 })
    await loadWorkspace()
    const s = useWorkspace.getState()
    expect([s.bots.length, s.machines.length, s.notifCount]).toEqual([1, 1, 1])
    // The badge is counted server-side, not by downloading the list.
    expect(calls.map((c) => c.key)).not.toContain('GET /api/notifications')
    expect(calls.map((c) => c.key)).toContain('GET /api/notifications/unread')
    s.applyEvent({ t: 'bot.removed', botId: 'b1' })
    s.applyEvent({
      t: 'notification.new',
      notification: {
        id: 'n3',
        teamId: 't1',
        type: 'bot_confirm',
        payload: {},
        readAt: null,
        resolvedAt: null,
        createdAt: '',
      },
    })
    expect(useWorkspace.getState()).toMatchObject({ bots: [], notifCount: 2 })
  })

  it('re-counts the open team’s badge when notifications resolve and I am in several teams', async () => {
    const team = (id: string) =>
      ({ id, name: id, avatar: null, role: 'member', archivedAt: null, createdAt: '', unread: 0 }) as const
    useSession.setState({
      tenancy: {
        teams: [team('t1'), team('t2')],
        singleTeamMode: false,
        canCreateTeam: false,
        demoMode: false,
        pluginsEnabled: false,
      },
    })
    useWorkspace.setState({ notifCount: 3 })
    routes['GET /api/notifications/unread'] = () => ({ n: 2 })
    // `unread` of the event counts every team.
    useWorkspace.getState().applyEvent({ t: 'notification.resolved', notifications: [], unread: 5 })
    await waitFor(() => expect(useWorkspace.getState().notifCount).toBe(2))
    expect(calls.map((c) => c.key)).not.toContain('GET /api/notifications')
    useSession.setState({ tenancy: null })
  })
})

describe('botStateText', () => {
  it('joins machine and state, leaving out missing parts', () => {
    expect(botStateText(bot({}))).toBe('wanglei-mbp · 在线')
    expect(botStateText(bot({ machineName: null }))).toBe('在线')
    expect(botStateText(bot({ presence: 'pending_bind' }))).toBe('wanglei-mbp')
    expect(botStateText(bot({ binding: 'pending_confirm', presence: 'pending_confirm' }))).toBe('待确认')
  })
})

describe('sidebar 我的 BOT', () => {
  it('shows presence per bot and lets the owner confirm a pending bot', async () => {
    routes['GET /api/bots'] = () => [
      bot({}),
      bot({ id: 'b2', name: '小王的 Codex', binding: 'pending_confirm', presence: 'pending_confirm' }),
      bot({ id: 'b3', name: '别人的', ownerId: 'u2' }),
    ]
    let unread = 1
    routes['GET /api/notifications/unread'] = () => ({ n: unread })
    routes['POST /api/bots/b2/confirm'] = () => {
      unread = 0
      return bot({ id: 'b2', name: '小王的 Codex', presence: 'agent_missing' })
    }
    renderAt('/machines', wang)
    const nav = screen.getByRole('navigation', { name: '电脑与 Bot' })
    expect(await within(nav).findByText('wanglei-mbp · 在线')).toBeTruthy()
    expect(within(nav).queryByText('别人的')).toBeNull()
    const row = within(nav).getByRole('link', { name: /小王的 Claude/ })
    expect(row.querySelector('.ui-avatar img')?.getAttribute('src')).toMatch(/^data:image\/svg/)
    expect(row.getAttribute('href')).toBe('/bot/b1')
    fireEvent.click(within(nav).getByRole('button', { name: '确认' }))
    expect(await within(nav).findByText('wanglei-mbp · Agent 缺失')).toBeTruthy()
    expect(within(nav).queryByRole('button', { name: '确认' })).toBeNull()
    await waitFor(() => expect(useWorkspace.getState().notifCount).toBe(0))
  })
})

describe('新建 Bot', () => {
  const owners = (): BotOwnerDto[] => [
    { id: 'u9', name: '陈晨', machines: [] },
    { id: 'u1', name: '王磊', machines: [mbp] },
    { id: 'u3', name: '赵敏', machines: [] },
  ]

  it('creates a bot for myself on my machine', async () => {
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [mbp] }]
    routes['POST /api/bots'] = (b) => bot({ name: (b as { name: string }).name })
    routes['GET /api/machines'] = () => [mbp]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    const name = await within(dialog).findByLabelText('名称')
    expect((name as HTMLInputElement).value).toBe('王磊的 Claude Code')
    expect(
      within(dialog)
        .getByRole('radio', { name: /Codex\s*未安装/ })
        .hasAttribute('disabled'),
    ).toBe(true)
    expect(within(dialog).getByText('创建后立即可用')).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: 'Bot 主人' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: '模型' })).toBeNull()
    fireEvent.change(name, { target: { value: '小王的 Claude' } })
    const face = within(dialog).getByRole('img', { name: '小王的 Claude' }).querySelector('img')
    expect(face?.getAttribute('src')).toBe(avatarSrc('agent-claude'))
    expect(within(dialog).queryByRole('radiogroup', { name: '角色' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: '换个角色…' }))
    const roles = within(dialog).getByRole('radiogroup', { name: '角色' })
    expect(within(roles).getAllByRole('radio')).toHaveLength(14)
    expect((within(roles).getByRole('radio', { name: /跟随 Agent/ }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(within(roles).getByRole('radio', { name: /反推/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '创建并绑定' }))
    expect(await within(dialog).findByText('已就绪，可以在群里 @ 它了')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '和它聊一句' }).className).toContain('ui-btn--primary')
    expect(within(dialog).getByRole('button', { name: '完成' }).className).not.toContain('ui-btn--primary')
    fireEvent.click(within(dialog).getByRole('button', { name: '完成' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls.find((c) => c.key === 'POST /api/bots')?.body).toEqual({
      name: '小王的 Claude',
      ownerId: 'u1',
      agentKind: 'claude',
      machineId: 'm1',
      systemPrompt: '',
      avatar: 'role-invert',
      model: null,
      effort: null,
    })
    expect(screen.getAllByText('小王的 Claude').length).toBeGreaterThan(0)
  })

  it('opens a DM with the bot just created from 和它聊一句', async () => {
    const created = bot({})
    const dm = group({
      id: 'd1',
      name: created.name,
      kind: 'dm',
      botIds: [created.id],
      members: [],
      repo: null,
    })
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [mbp] }]
    routes['POST /api/bots'] = () => created
    routes['GET /api/machines'] = () => [mbp]
    routes['POST /api/groups'] = () => dm
    routes['GET /api/groups/d1/timeline'] = () => ({ messages: [], runs: [] })
    routes['POST /api/groups/d1/read'] = () => dm
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    fireEvent.click(await within(dialog).findByRole('button', { name: '创建并绑定' }))
    fireEvent.click(await within(dialog).findByRole('button', { name: '和它聊一句' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建 Bot' })).toBeNull())
    expect(await within(screen.getByRole('main')).findByRole('heading', { name: created.name })).toBeTruthy()
    expect(calls.find((c) => c.key === 'POST /api/groups')?.body).toEqual({
      name: created.name,
      kind: 'dm',
      memberIds: [],
      botIds: [created.id],
      repo: null,
    })
  })

  it('says to open the desktop app when the machine is offline', async () => {
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [{ ...mbp, online: false }] }]
    routes['POST /api/bots'] = () => bot({ presence: 'offline' })
    routes['GET /api/machines'] = () => [{ ...mbp, online: false }]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    fireEvent.click(await within(dialog).findByRole('button', { name: '创建并绑定' }))
    expect(
      await within(dialog).findByText('电脑 wanglei-mbp 当前离线，打开这台电脑上的共工空间客户端后即可使用'),
    ).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '完成' }).className).toContain('ui-btn--primary')
  })

  it('greys out an agent the machine client is too old for, instead of leaving it out', async () => {
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [mbp] }]
    routes['GET /api/machines'] = () => [mbp]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    const agy = await within(dialog).findByRole('radio', { name: /Antigravity CLI\s*客户端需升级/ })
    expect(agy.hasAttribute('disabled')).toBe(true)
  })

  it('keeps offering an agent the client reported while the machine is reconnecting', async () => {
    const away: MachineDto = {
      ...mbp,
      online: false,
      agents: [
        ...mbp.agents,
        {
          kind: 'antigravity',
          available: true,
          version: '1.5.9',
          path: '/bin/agy',
          minVersion: null,
          catalog: null,
          latest: null,
          managed: false,
          upgradeCommand: null,
          installCommand: null,
        },
      ],
    }
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [away] }]
    routes['GET /api/machines'] = () => [away]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    const agy = await within(dialog).findByRole('radio', { name: /Antigravity CLI\s*1\.5\.9/ })
    expect(agy.hasAttribute('disabled')).toBe(false)
  })

  it('leads with 完成 and says 待检测 when the machine is offline and never reported its agents', async () => {
    const unseen = { ...mbp, online: false, agents: [] }
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [unseen] }]
    routes['POST /api/bots'] = () => bot({ presence: 'agent_missing' })
    routes['GET /api/machines'] = () => [unseen]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    const claude = await within(dialog).findByRole('radio', { name: /Claude Code\s*待检测/ })
    expect(claude.hasAttribute('disabled')).toBe(false)
    expect(dialog.textContent).not.toContain('未安装')
    expect(dialog.textContent).toContain('wanglei-mbp 还没上线检测 Claude Code，上线并检测到后自动可用。')
    fireEvent.click(within(dialog).getByRole('button', { name: '创建并绑定' }))
    expect(
      await within(dialog).findByText('wanglei-mbp 还没上线检测 Claude Code，上线并检测到后自动可用。'),
    ).toBeTruthy()
    // Not usable yet: 完成 leads, chatting stays possible but secondary.
    expect(within(dialog).getByRole('button', { name: '完成' }).className).toContain('ui-btn--primary')
    expect(within(dialog).getByRole('button', { name: '和它聊一句' }).className).not.toContain(
      'ui-btn--primary',
    )
  })

  it('hands out the 接入链接 right away when I have no machine yet', async () => {
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [] }]
    routes['POST /api/bots'] = () =>
      bot({ machineId: null, machineName: null, binding: 'pending_bind', presence: 'pending_bind' })
    routes['POST /api/bind-codes'] = () => ({
      code: 'K7QM-4X2P',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      link: 'gonggong://bind?server=x&code=K7QM-4X2P',
    })
    routes['GET /api/groups'] = () => [group({ botIds: [] })]
    localStorage.setItem('gg.builder', '1')
    renderAt('/', wang)
    const welcome = await within(screen.getByRole('navigation', { name: '会话列表' })).findByRole('region', {
      name: '开始使用',
    })
    fireEvent.click(within(welcome).getByRole('button', { name: /新建 Bot/ }))
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    // Until the owners load, the dialog shows a disabled placeholder 创建 that ignores clicks.
    await waitFor(() =>
      expect((within(dialog).getByRole('button', { name: '创建' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    const open = await within(dialog).findByRole('link', { name: '在客户端中打开' })
    expect(open.getAttribute('href')).toBe('gonggong://bind?server=x&code=K7QM-4X2P')
    expect(within(dialog).getByRole('button', { name: '复制接入链接' })).toBeTruthy()
    localStorage.removeItem('gg.builder')
  })

  it('tells an admin the owner was asked to confirm', async () => {
    routes['GET /api/bots/owners'] = () => [
      { id: 'u9', name: '陈晨', machines: [] },
      { id: 'u1', name: '王磊', machines: [mbp] },
    ]
    routes['POST /api/bots'] = () =>
      bot({ createdBy: 'u9', binding: 'pending_confirm', presence: 'pending_confirm' })
    renderAt('/admin/bots', admin)
    fireEvent.click((await screen.findAllByRole('button', { name: '新建 Bot…' }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Bot 主人' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: '王磊 · 1 台电脑' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '创建并发送确认' }))
    expect(await within(dialog).findByText('已发送确认通知给 王磊')).toBeTruthy()
    expect(within(dialog).queryByRole('link', { name: '在客户端中打开' })).toBeNull()
  })

  it('picks the model and thought level the machine reports', async () => {
    const withCatalog = { ...mbp, agents: [{ ...mbp.agents[0]!, catalog: CATALOG }, mbp.agents[1]!] }
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [withCatalog] }]
    routes['POST /api/bots'] = () => bot({})
    routes['GET /api/machines'] = () => [withCatalog]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    fireEvent.click(await within(dialog).findByRole('button', { name: MORE }))
    const model = await within(dialog).findByRole('button', { name: '模型' })
    expect(model.textContent).toContain('默认（Sonnet）')
    expect(within(dialog).getByRole('button', { name: '推理强度' }).textContent).toContain('默认（中）')
    fireEvent.click(model)
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Opus' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '推理强度' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: '最高' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '模型' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Haiku' }))
    expect(within(dialog).queryByRole('button', { name: '推理强度' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: '模型' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Opus' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '推理强度' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: '最高' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '创建并绑定' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'POST /api/bots')?.body).toMatchObject({
        model: 'opus',
        effort: 'max',
      }),
    )
  })

  it('picks provider and model in one, like editing does, greying out providers of another protocol', async () => {
    const withProviders = { ...mbp, features: ['tools', 'providers', 'protocolProviders'] }
    const endpoint = (protocol: 'anthropic' | 'openai', modelOptions: string[] = []) => ({
      protocol,
      baseUrl: 'https://x.example.com',
      apiKeyField: null,
      wireApi: null,
      model: null,
      models: null,
      effort: null,
      env: {},
      args: [],
      configDir: null,
      executablePath: null,
      modelOptions,
    })
    const p = (id: string, name: string, e: ReturnType<typeof endpoint>) => ({
      id,
      name,
      presetId: null,
      revision: 1,
      apiKey: '****abcd',
      proxy: null,
      source: null,
      endpoints: [e],
    })
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [withProviders] }]
    routes['GET /api/machines/m1/providers'] = () => ({
      official: {},
      machine: {},
      bots: {},
      providers: [
        p('p1', 'Kimi', endpoint('anthropic', ['kimi-for-coding', 'kimi-k2'])),
        p('p2', 'Codex 中转', endpoint('openai')),
      ],
      sessions: [],
    })
    routes['GET /api/machines/m1/catalog?agent=claude&provider=official'] = () => ({ catalog: CATALOG })
    routes['GET /api/machines/m1/catalog?agent=claude&provider=p1'] = () => ({ catalog: CATALOG })
    routes['POST /api/bots'] = () => bot({})
    routes['GET /api/machines'] = () => [withProviders]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    fireEvent.click(await within(dialog).findByRole('button', { name: MORE }))
    const select = await within(dialog).findByRole('button', { name: '供应商/模型' })
    await waitFor(() => expect(select.textContent).toContain('使用电脑默认（当前：官方登录）'))
    fireEvent.click(select)
    const items = screen.getAllByRole('menuitemcheckbox')
    expect(items.map((i) => i.querySelector('[id$="-l"]')?.textContent ?? i.textContent)).toEqual([
      '使用电脑默认（当前：官方登录）',
      '官方登录 / 默认模型',
      '官方登录 / Sonnet',
      '官方登录 / Opus',
      '官方登录 / Haiku',
      'Kimi / 默认模型',
      'Kimi / kimi-for-coding',
      'Kimi / kimi-k2',
      'Codex 中转',
    ])
    const codex = items.at(-1) as HTMLElement
    expect(codex.getAttribute('aria-disabled')).toBe('true')
    expect(codex.textContent).toContain('该供应商只提供 OpenAI 兼容 接口，Claude Code 需要 Anthropic 兼容')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Kimi / kimi-k2' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '创建并绑定' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'POST /api/bots')?.body).toMatchObject({
        provider: 'p1',
        model: 'kimi-k2',
      }),
    )
  })

  it('lets the owner pick a default workspace on their online machine and saves it after creating', async () => {
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [mbp] }]
    routes['POST /api/bots'] = () => bot({})
    routes['GET /api/machines/m1/dirs'] = () => ({ path: '/Users/w', entries: [], git: null, unusable: null })
    routes['PUT /api/bots/b1/default-workspace'] = (b) => bot(b as Partial<BotDto>)
    routes['GET /api/machines'] = () => [mbp]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    fireEvent.click(await within(dialog).findByRole('button', { name: MORE }))
    fireEvent.click(within(dialog).getByRole('button', { name: '选择目录…' }))
    const picker = await screen.findByRole('dialog', { name: '默认工作区' })
    await within(picker).findByText('没有子目录')
    fireEvent.click(within(picker).getByRole('button', { name: '选择此目录' }))
    expect(await within(dialog).findByRole('button', { name: 'w' })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '创建并绑定' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PUT /api/bots/b1/default-workspace')?.body).toEqual({
        path: '/Users/w',
      }),
    )
  })

  it('previews confirmation and pending_bind when an admin creates for others', async () => {
    routes['GET /api/bots/owners'] = owners
    renderAt('/admin/bots', admin)
    fireEvent.click((await screen.findAllByRole('button', { name: '新建 Bot…' }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    await within(dialog).findByText('陈晨 还没有绑定电脑。Bot 会以「待绑定」状态创建，可先选择 Agent 种类。')
    const owner = within(dialog).getByRole('button', { name: 'Bot 主人' })
    expect(owner.textContent).toContain('陈晨（我）')
    expect(within(dialog).getByRole('button', { name: '创建' })).toBeTruthy()
    fireEvent.click(owner)
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: '王磊 · 1 台电脑' }))
    expect(within(dialog).getByText('等待 王磊 确认')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '创建并发送确认' })).toBeTruthy()
    expect((within(dialog).getByLabelText('名称') as HTMLInputElement).value).toBe('王磊的 Claude Code')
  })
})

describe('bot detail', () => {
  it('uploads a cropped image that shows instead of the role, and resets it', async () => {
    const image = '/api/avatars/0b7e7c1e-0000-4000-8000-000000000000.png'
    routes['GET /api/bots'] = () => [bot({})]
    routes['PUT /api/bots/b1/avatar'] = () => bot({ avatarUrl: image })
    routes['DELETE /api/bots/b1/avatar'] = () => bot({})
    renderAt('/', wang)
    const detail = await openMyBot()
    mockCrop()
    await uploadAvatar(detail)
    expect(calls.find((c) => c.key === 'PUT /api/bots/b1/avatar')?.body).toBeInstanceOf(FormData)
    await waitFor(() => expect(useWorkspace.getState().bots[0]?.avatarUrl).toBe(image))
    fireEvent.click(await within(detail).findByRole('button', { name: '恢复默认' }))
    await waitFor(() => expect(useWorkspace.getState().bots[0]?.avatarUrl).toBeNull())
  })

  it('sets the owner, the trusted list and everyone else apart; 完全允许 for others is confirmed', async () => {
    routes['GET /api/bots'] = () => [bot({ triggerScope: 'list', triggerList: ['u2'] })]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    fireEvent.click(within(detail).getByRole('radio', { name: /算盘/ }))
    openTab(detail, '权限')
    expect(within(detail).getByText('李建国')).toBeTruthy()
    for (const t of ['每次问我', '帮我审批', '完全允许'])
      expect(within(detail).getByRole('radio', { name: t })).toBeTruthy()
    expect(within(detail).queryByRole('radio', { name: '只读' })).toBeNull()
    fireEvent.click(within(detail).getByRole('radio', { name: '完全允许' }))
    expect(within(detail).queryByRole('combobox', { name: '已允许的命令' })).toBeNull()
    const others = within(detail).getByRole('button', { name: '其他成员' })
    expect(others.textContent).toContain('不可触发')
    fireEvent.click(others)
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /完全允许/ }))
    const confirm = await screen.findByRole('alertdialog')
    expect(within(confirm).getByText('允许其他成员完全控制这台电脑？')).toBeTruthy()
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }))
    expect(within(detail).getByRole('button', { name: '其他成员' }).textContent).toContain('不可触发')
    fireEvent.click(within(detail).getByRole('button', { name: '其他成员' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /自动审批/ }))
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({
        avatar: 'role-abacus',
        tier: 'full',
        triggerScope: 'all',
      }),
    )
  })

  it('confirms 完全允许 for the trusted list and keeps it out of reach while everyone else may trigger', async () => {
    routes['GET /api/bots'] = () => [bot({ triggerList: ['u2'] })]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')
    fireEvent.click(within(detail).getByRole('button', { name: '信任名单' }))
    expect(screen.getByRole('menuitemcheckbox', { name: /不可触发/ }).getAttribute('aria-disabled')).toBe(
      'true',
    )
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /完全允许/ }))
    const confirm = await screen.findByRole('alertdialog')
    expect(within(confirm).getByText('允许名单成员完全控制这台电脑？')).toBeTruthy()
    fireEvent.click(within(confirm).getByRole('button', { name: '确定允许' }))
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({
        access: { trusted: 'full', others: 'auto' },
      }),
    )
  })

  it('warns that 完全允许 for others also opens the trusted list when trusted is 不可触发', async () => {
    routes['GET /api/bots'] = () => [bot({ triggerScope: 'self', triggerList: ['u2'] })]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')
    expect(within(detail).getByRole('button', { name: '信任名单' }).textContent).toContain('不可触发')
    fireEvent.click(within(detail).getByRole('button', { name: '其他成员' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /完全允许/ }))
    const confirm = await screen.findByRole('alertdialog')
    expect(within(confirm).getByText('允许信任名单和其他成员完全控制这台电脑？')).toBeTruthy()
    expect(within(confirm).getByText(/同时将「信任名单」设为完全允许/)).toBeTruthy()
    fireEvent.click(within(confirm).getByRole('button', { name: '确定允许' }))
    expect(within(detail).getByRole('button', { name: '信任名单' }).textContent).toContain('完全允许')
    expect(within(detail).getByRole('button', { name: '其他成员' }).textContent).toContain('完全允许')
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({
        triggerScope: 'all',
        access: { trusted: 'full', others: 'full' },
      }),
    )
  })

  it('keeps the Feishu app on its own 飞书 tab, without the 保存 button', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    routes['GET /api/bots/b1/feishu'] = () => ({ app: null })
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '高级')
    expect(within(detail).queryByText(/飞书应用/)).toBeNull()
    openTab(detail, '飞书')
    expect(await within(detail).findByText(/飞书应用/)).toBeTruthy()
    expect(within(detail).getByText('本页修改即时生效，无需点击底部「保存」。')).toBeTruthy()
    expect(within(detail).getByRole('button', { name: '扫码创建或接入' })).toBeTruthy()
    expect(within(detail).queryByRole('button', { name: '保存' })).toBeNull()
  })

  it('keeps 保存 visible with an unsaved hint on 共享, 飞书 and 用量 tabs whenever dirty', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    routes['GET /api/bots/b1/feishu'] = () => ({ app: null })
    routes['GET /api/usage?by=user&days=7&botId=b1'] = () => []
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/admin/bots', admin)
    const detail = await screen.findByRole('complementary', { name: 'Bot 详情' })
    fireEvent.change(within(detail).getByRole('textbox', { name: '名称' }), { target: { value: '跨页修改' } })

    for (const tabName of ['飞书', '共享', '用量']) {
      openTab(detail, tabName)
      expect(within(detail).getByText('其他标签页有未保存的更改')).toBeTruthy()
      const saveBtn = within(detail).getByRole('button', { name: '保存' }) as HTMLButtonElement
      expect(saveBtn.disabled).toBe(false)
    }
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({ name: '跨页修改' }),
    )
  })

  it('lets the owner pick 审批方式 and set concurrency', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '高级')
    expect((within(detail).getByRole('spinbutton', { name: '并发上限' }) as HTMLInputElement).value).toBe('2')
    fireEvent.click(within(detail).getByRole('button', { name: '增加' }))
    openTab(detail, '权限')
    expect(within(detail).getByRole('radio', { name: '每次问我' }).getAttribute('aria-checked')).toBe('true')
    expect(within(detail).getByText(/只读命令自动放行/)).toBeTruthy()
    fireEvent.click(within(detail).getByRole('radio', { name: '帮我审批' }))
    expect(within(detail).getByText(/工作区和临时目录（\/tmp）里的读写直接放行/)).toBeTruthy()
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({
        concurrency: 3,
        aiReview: true,
      }),
    )
    expect(screen.getByText(/下一轮运行起生效/)).toBeTruthy()
  })

  it('帮我审批 offers no AI 预审 model to pick', async () => {
    routes['GET /api/bots'] = () => [bot({ aiReview: true, catalog: CATALOG })]
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')
    expect(within(detail).getByRole('radio', { name: '帮我审批' }).getAttribute('aria-checked')).toBe('true')
    expect(within(detail).queryByRole('button', { name: 'AI 预审' })).toBeNull()
  })

  it('says when the machine client is too old for 帮我审批 rules', async () => {
    routes['GET /api/bots'] = () => [bot({ aiReview: true })]
    routes['GET /api/machines'] = () => [mbp]
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')
    expect(
      await within(detail).findByText(/的客户端版本较旧，「帮我审批」还不能自动放行开发命令/),
    ).toBeTruthy()
    fireEvent.click(within(detail).getByRole('radio', { name: '每次问我' }))
    expect(within(detail).queryByText(/的客户端版本较旧/)).toBeNull()
  })

  it('does not blame the client version while the machine is offline', async () => {
    routes['GET /api/bots'] = () => [bot({ aiReview: true })]
    routes['GET /api/machines'] = () => [{ ...mbp, online: false, features: [] }]
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')
    expect(within(detail).getByRole('radio', { name: '帮我审批' }).getAttribute('aria-checked')).toBe('true')
    expect(within(detail).queryByText(/的客户端版本较旧/)).toBeNull()
    openTab(detail, '运行配置')
    expect(within(detail).queryByText(/版本过旧/)).toBeNull()
  })

  it('says nothing about the client once it has 帮我审批 rules', async () => {
    routes['GET /api/bots'] = () => [bot({ aiReview: true })]
    routes['GET /api/machines'] = () => [{ ...mbp, features: ['approvalGates'] }]
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')
    expect(within(detail).getByRole('radio', { name: '帮我审批' }).getAttribute('aria-checked')).toBe('true')
    expect(within(detail).queryByText(/的客户端版本较旧/)).toBeNull()
    expect(within(detail).queryByText(/改由 agent 内置的自动审核把关/)).toBeNull()
  })

  it('says 帮我审批 goes to the agent’s built-in review where the client supports it', async () => {
    routes['GET /api/bots'] = () => [bot({ aiReview: true })]
    routes['GET /api/machines'] = () => [{ ...mbp, features: ['approvalGates', 'builtinReview'] }]
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')
    expect(await within(detail).findByText(/改由 agent 内置的自动审核把关/)).toBeTruthy()
    fireEvent.click(within(detail).getByRole('radio', { name: '每次问我' }))
    expect(within(detail).queryByText(/改由 agent 内置的自动审核把关/)).toBeNull()
  })

  it('switching from 完全允许 to 帮我审批 lowers the tier and turns AI review on', async () => {
    routes['GET /api/bots'] = () => [bot({ tier: 'full', triggerScope: 'list', triggerList: ['u2'] })]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')
    expect(within(detail).getByRole('radio', { name: '完全允许' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(detail).getByRole('radio', { name: '帮我审批' }))
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({
        tier: 'workspace',
        aiReview: true,
      }),
    )
  })

  it('lets the owner edit the allowed commands', async () => {
    routes['GET /api/bots'] = () => [bot({ alwaysAllow: ['npm run build', 'tool:Fetch'] })]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')
    const field = within(detail).getByRole('combobox', { name: '已允许的命令' })
    expect(within(detail).getByText(/审批卡片上选「批准，不再询问」会加到这里/)).toBeTruthy()
    fireEvent.click(within(detail).getByRole('button', { name: '移除 npm run build' }))
    fireEvent.change(field, { target: { value: '  cargo   test ' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({
        alwaysAllow: ['tool:Fetch', 'cargo test'],
      }),
    )
  })

  it('keeps a legacy read-only bot selectable as 只读', async () => {
    routes['GET /api/bots'] = () => [bot({ tier: 'read-only' })]
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')
    expect(within(detail).getByRole('radio', { name: '只读' }).getAttribute('aria-checked')).toBe('true')
  })

  it('leaves unchanged always-allow rules out of the update', async () => {
    routes['GET /api/bots'] = () => [bot({ alwaysAllow: ['tail'] })]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '高级')
    fireEvent.click(within(detail).getByRole('button', { name: '增加' }))
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')).toBeTruthy())
    const body = calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body as Record<string, unknown>
    expect('alwaysAllow' in body).toBe(false)
  })

  it('lets a sysadmin who is not the owner change only the tier, not AI review or the rules', async () => {
    routes['GET /api/bots'] = () => [bot({ aiReview: true, alwaysAllow: ['npm run build', 'tail'] })]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/admin/bots', admin)
    const detail = await screen.findByRole('complementary', { name: 'Bot 详情' })
    openTab(detail, '权限')
    expect(within(detail).getByRole('radio', { name: '帮我审批' }).getAttribute('aria-checked')).toBe('true')
    expect(within(detail).getByRole('radio', { name: '每次问我' }).hasAttribute('disabled')).toBe(true)
    expect(within(detail).getByText('npm run build、tail')).toBeTruthy()
    expect(within(detail).queryByRole('combobox', { name: '已允许的命令' })).toBeNull()
    fireEvent.click(within(detail).getByRole('radio', { name: '完全允许' }))
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')).toBeTruthy())
    const body = calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body as Record<string, unknown>
    expect(body).toEqual({ tier: 'full' })
  })

  it('lets the owner set the git commit identity, blank = default', async () => {
    routes['GET /api/bots'] = () => [bot({ gitEmail: 'old@corp.com' })]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '高级')
    const name = within(detail).getByRole('textbox', { name: 'Git 提交名' }) as HTMLInputElement
    const email = within(detail).getByRole('textbox', { name: 'Git 提交邮箱' }) as HTMLInputElement
    expect([name.placeholder, email.placeholder, email.value]).toEqual([
      '小王的 Claude',
      'b1@bots.gonggong.local',
      'old@corp.com',
    ])
    fireEvent.change(name, { target: { value: ' CC Bot ' } })
    fireEvent.change(email, { target: { value: ' ' } })
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toMatchObject({
        gitName: 'CC Bot',
        gitEmail: null,
      }),
    )
  })

  it('shows the git commit identity read-only to a sysadmin who is not the owner', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/admin/bots', admin)
    const detail = await screen.findByRole('complementary', { name: 'Bot 详情' })
    openTab(detail, '高级')
    expect(within(detail).queryByRole('textbox', { name: 'Git 提交名' })).toBeNull()
    expect(within(detail).getByText('小王的 Claude <b1@bots.gonggong.local>')).toBeTruthy()
    fireEvent.click(within(detail).getByRole('button', { name: '增加' }))
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')).toBeTruthy())
    const body = calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body as Record<string, unknown>
    expect('gitName' in body || 'gitEmail' in body).toBe(false)
  })

  it('opens a bot page from the ?bot= deep link', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    // Home redirects to the last group; the dialog must survive that.
    routes['GET /api/groups'] = () => [
      {
        id: 'g1',
        name: '退款 v2 迁移',
        kind: 'group',
        members: [],
        botIds: [],
        unread: 0,
        lastSeq: 0,
        liveRunIds: [],
        liveRuns: [],
      },
    ]
    useSession.setState({ user: wang, status: 'ready' })
    let search = ''
    let pathname = ''
    function Probe() {
      ;({ search, pathname } = useLocation())
      return null
    }
    render(
      <MemoryRouter initialEntries={['/?bot=b1']}>
        <App />
        <Probe />
      </MemoryRouter>,
    )
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    expect(within(page).getByRole('heading', { name: '小王的 Claude' })).toBeTruthy()
    await waitFor(() => expect([pathname, search]).toEqual(['/bot/b1', '']))
  })

  it('changes the default model, keeping a thought level the new model offers', async () => {
    routes['GET /api/bots'] = () => [bot({ catalog: CATALOG, model: 'sonnet', effort: 'low' })]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '运行配置')
    fireEvent.click(within(detail).getByRole('button', { name: '模型' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Opus' }))
    expect(within(detail).getByRole('button', { name: '推理强度' }).textContent).toContain('低')
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toMatchObject({ model: 'opus' }),
    )
  })

  it('says models become selectable once the machine reports them', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '运行配置')
    expect(within(detail).getByText('跟随默认 · 电脑上报可选模型后可设置')).toBeTruthy()
  })

  it('shows the default workspace to its owner only, who clears it on 保存', async () => {
    routes['GET /api/bots'] = () => [bot({ defaultWorkspace: '/src/pay' })]
    routes['PUT /api/bots/b1/default-workspace'] = () => bot({})
    const { unmount } = renderAt('/admin/bots', admin)
    const other = await screen.findByRole('complementary', { name: 'Bot 详情' })
    openTab(other, '运行配置')
    expect(within(other).queryByTestId('default-workspace')).toBeNull()
    unmount()
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '运行配置')
    expect(within(detail).getByTestId('default-workspace').title).toBe('/src/pay')
    fireEvent.click(within(detail).getByRole('button', { name: '清除' }))
    expect(within(detail).getByTestId('default-workspace').textContent).toBe('未设置')
    expect(calls.some((c) => c.key === 'PUT /api/bots/b1/default-workspace')).toBe(false)
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PUT /api/bots/b1/default-workspace')?.body).toEqual({ path: null }),
    )
    expect(calls.some((c) => c.key === 'PATCH /api/bots/b1')).toBe(false)
  })

  it('renames the bot, saving only once something changed', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    expect(within(detail).queryByRole('tab', { name: '用量' })).toBeNull()
    const save = within(detail).getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    const name = within(detail).getByRole('textbox', { name: '名称' })
    fireEvent.change(name, { target: { value: '  ' } })
    expect(save.disabled).toBe(true)
    fireEvent.change(name, { target: { value: ' 支付助手 ' } })
    fireEvent.click(save)
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({ name: '支付助手' }),
    )
  })

  it('deletes a bot from its row menu in the admin list', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    renderAt('/admin/bots', admin)
    const grid = await screen.findByRole('grid', { name: 'Bot 列表' })
    fireEvent.click(within(grid).getByRole('button', { name: '操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '删除 Bot…' }))
    expect(within(await screen.findByRole('alertdialog')).getByText('要删除 小王的 Claude 吗？')).toBeTruthy()
  })

  it('keeps the Bot name column wide while machine and Agent shrink beside the detail panel', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    renderAt('/admin/bots', admin)
    const grid = await screen.findByRole('grid', { name: 'Bot 列表' })
    const template = (grid.querySelector('.ui-table__head') as HTMLElement).style.gridTemplateColumns
    expect(
      template.startsWith('minmax(160px, 1fr) minmax(0, 150px) 96px 96px 64px minmax(0, 200px) 104px'),
    ).toBe(true)
  })

  it('warns when the bot waits for its owner', async () => {
    routes['GET /api/bots'] = () => [
      bot({ binding: 'pending_confirm', presence: 'pending_confirm', createdBy: 'u9', agentVersion: null }),
    ]
    renderAt('/admin/bots', admin)
    const detail = await screen.findByRole('complementary', { name: 'Bot 详情' })
    expect(within(detail).getByText('等待 王磊 确认')).toBeTruthy()
    expect(within(detail).queryByRole('button', { name: '确认' })).toBeNull()
  })

  it('warns when the agent CLI is older than the adapter supports', async () => {
    routes['GET /api/bots'] = () => [bot({ agentVersion: '1.0.128', agentMinVersion: '2.0.0' })]
    renderAt('/admin/bots', admin)
    const detail = await screen.findByRole('complementary', { name: 'Bot 详情' })
    expect(within(detail).getByText('Claude Code 版本过低')).toBeTruthy()
    expect(within(detail).getByText(/claude-code 1.0.128 低于需要的 2.0.0/)).toBeTruthy()
  })

  it('shows last-7-day usage and who used the bot in the admin panel', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    routes['GET /api/usage?by=user&days=7&botId=b1'] = () => [
      { key: 'u1', name: '王磊', runs: 3, totalTokens: 256_000, unreported: 0 },
      { key: 'u2', name: '李建国', runs: 1, totalTokens: 0, unreported: 1 },
    ]
    renderAt('/admin/bots', admin)
    const detail = await screen.findByRole('complementary', { name: 'Bot 详情' })
    openTab(detail, '用量')
    expect(await within(detail).findByText('256k tokens · 4 轮')).toBeTruthy()
    const rows = within(detail)
      .getAllByTestId('usage-row')
      .map((r) => r.textContent)
    expect(rows).toEqual(['王磊256k', '李建国未上报'])
  })
})

describe('bot page', () => {
  it('shows where the bot works, its live turn and token usage in the main area', async () => {
    routes['GET /api/bots'] = () => [bot({ presence: 'running', groupCount: 2 })]
    routes['GET /api/bots/b1/activity'] = () => [
      {
        groupId: 'g1',
        groupName: '支付服务重构',
        groupKind: 'group',
        workspacePath: '/Users/wang/pay',
        dirs: ['/Users/wang/docs'],
        run: { id: 'r1', status: 'running', step: '编辑 src/pay.ts', startedAt: new Date().toISOString() },
        lastRunAt: new Date().toISOString(),
      },
      {
        groupId: 'g2',
        groupName: '官网改版',
        groupKind: 'group',
        workspacePath: null,
        dirs: [],
        run: null,
        lastRunAt: null,
      },
    ]
    routes['GET /api/usage?by=user&days=30&botId=b1'] = () => [
      { key: 'u1', name: '王磊', runs: 3, totalTokens: 256_000, unreported: 0 },
      { key: 'u2', name: '李建国', runs: 1, totalTokens: 0, unreported: 1 },
    ]
    routes['GET /api/usage?by=group&days=30&botId=b1'] = () => [
      { key: 'g1', name: '支付服务重构', runs: 4, totalTokens: 256_000, unreported: 1 },
    ]
    renderAt('/bot/b1', wang)
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    expect(within(page).getByRole('heading', { name: '小王的 Claude' })).toBeTruthy()

    const live = await within(page).findByRole('list', { name: '正在工作' })
    expect(within(live).getByText('运行中')).toBeTruthy()
    expect(within(live).getByText('支付服务重构')).toBeTruthy()
    expect(within(live).getByText('编辑 src/pay.ts')).toBeTruthy()
    const places = within(page).getByRole('list', { name: '工作位置' })
    expect(within(places).getByText('~/pay')).toBeTruthy()
    expect(within(places).getByText('~/docs')).toBeTruthy()
    expect(within(places).getByText('官网改版')).toBeTruthy()

    const tile = (label: string) => within(page).getByText(label).closest('.usage-stat')?.textContent
    await waitFor(() => expect(tile('Token 合计')).toBe('Token 合计256k'))
    expect(tile('运行轮次')).toBe('运行轮次4')
    expect(tile('所在群')).toBe('所在群2')

    fireEvent.click(within(places).getByRole('link', { name: /官网改版/ }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Bot 概况' })).toBeNull())
  })

  it('says 待检测, not 未安装, while its machine is offline and never reported its agents', async () => {
    routes['GET /api/bots'] = () => [bot({ presence: 'agent_missing' })]
    routes['GET /api/machines'] = () => [{ ...mbp, online: false, agents: [] }]
    routes['GET /api/bots/b1/activity'] = () => []
    renderAt('/bot/b1', wang)
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    expect(await within(page).findByText('Claude Code 待检测')).toBeTruthy()
    expect(page.textContent).not.toContain('未安装')
  })

  it('moves the live turn’s step in place, refetching where the bot works only when a run changes', async () => {
    class Socket {
      static last: Socket | undefined
      onmessage: ((e: { data: string }) => void) | null = null
      constructor() {
        Socket.last = this
      }
      close() {}
    }
    vi.stubGlobal('WebSocket', Socket)
    const push = (e: WebEvent) => act(() => Socket.last!.onmessage!({ data: JSON.stringify(e) }))
    const place = (step: string) => ({
      groupId: 'g1',
      groupName: '支付服务重构',
      groupKind: 'group',
      workspacePath: null,
      dirs: [],
      run: { id: 'r1', status: 'running', step, startedAt: new Date().toISOString() },
      lastRunAt: new Date().toISOString(),
    })
    let step = '编辑 src/pay.ts'
    routes['GET /api/bots'] = () => [bot({ presence: 'running', groupCount: 1 })]
    routes['GET /api/bots/b1/activity'] = () => [place(step)]
    renderAt('/bot/b1', wang)
    const live = await screen.findByRole('list', { name: '正在工作' })
    expect(within(live).getByText('编辑 src/pay.ts')).toBeTruthy()
    const fetched = () => calls.filter((c) => c.key === 'GET /api/bots/b1/activity').length
    expect(fetched()).toBe(1)

    push({
      t: 'run.step',
      runId: 'r1',
      groupId: 'g1',
      botId: 'b1',
      step: '运行 go test',
      usage: null,
      lastActivityAt: new Date().toISOString(),
    })
    expect(await within(live).findByText('运行 go test')).toBeTruthy()
    await act(() => new Promise((r) => setTimeout(r, 400)))
    expect(fetched()).toBe(1)

    step = '读取 README.md'
    const at = new Date().toISOString()
    push({
      t: 'run.updated',
      run: {
        id: 'r1',
        groupId: 'g1',
        botId: 'b1',
        triggerMessageId: 'm1',
        triggerUserId: 'u1',
        hop: 1,
        status: 'awaiting_approval',
        step,
        filesChanged: 0,
        usage: null,
        newSessionReason: null,
        queuedAt: at,
        startedAt: at,
        endedAt: null,
        lastActivityAt: at,
        parentRunId: null,
        hopMax: 3,
        offlineWaitMin: 30,
        originUserId: 'u1',
        approvals: [],
        questions: [],
        interrupt: null,
        stoppedBy: null,
        delegation: { subagents: 0, subagentsRunning: 0, tasksRunning: 0 },
        model: null,
        effort: null,
      },
    })
    await waitFor(() => expect(fetched()).toBe(2))
    expect(await within(live).findByText('读取 README.md')).toBeTruthy()
  })

  it('says the bot is idle when nothing runs', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    renderAt('/bot/b1', wang)
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    expect(await within(page).findByText('空闲，在群里 @ 它即可开工')).toBeTruthy()
  })
})

describe('bot page profile', () => {
  const li: UserDto = { ...wang, id: 'u2', account: 'lijg', name: '李建国' }
  const zhao: UserDto = { ...wang, id: 'u3', account: 'zhaom', name: '赵敏' }
  const full = bot({
    systemPrompt: '负责支付服务\n只改 src/pay',
    catalog: CATALOG,
    model: 'opus',
    effort: 'high',
    defaultWorkspace: '/Users/wang/pay',
    triggerScope: 'list',
    triggerList: ['u2'],
    aiReview: true,
    alwaysAllow: ['tail'],
    concurrency: 3,
    gitName: 'CC',
    gitEmail: 'cc@corp.com',
    sharedWith: ['u2'],
  })
  /** The text of the `label` row in the `name` section, label included. */
  const row = (page: HTMLElement, name: string, label: string) =>
    within(within(page).getByRole('region', { name })).getByText(label).closest('div')?.textContent

  it('shows every setting of the editor, grouped like its tabs', async () => {
    routes['GET /api/bots'] = () => [full]
    routes['GET /api/machines'] = () => [mbp]
    routes['GET /api/bots/b1/feishu'] = () => ({
      app: {
        appId: 'cli_a1',
        status: 'connected',
        error: null,
        configError: null,
        review: 'approved',
        updatedAt: '',
      },
    })
    renderAt('/bot/b1', wang)
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    expect(row(page, '基本信息', '角色')).toBe('角色说不 · 果断 × 本分 × 聚焦')
    expect(row(page, '基本信息', '系统提示词')).toBe('系统提示词负责支付服务\n只改 src/pay')
    expect(row(page, '运行配置', '运行电脑')).toBe('运行电脑wanglei-mbp')
    // My own machine opens from here.
    const machine = within(within(page).getByRole('region', { name: '运行配置' })).getByRole('link', {
      name: 'wanglei-mbp',
    })
    expect(machine.getAttribute('href')).toBe('/machine/m1')
    expect(row(page, '运行配置', 'Agent')).toBe('Agentclaude-code 2.1.4')
    expect(row(page, '运行配置', '模型')).toBe('模型Opus · 高')
    expect(row(page, '运行配置', '默认工作区')).toBe('默认工作区~/pay')
    expect(row(page, '权限', '审批方式')).toBe('审批方式帮我审批 · 已允许 tail')
    await waitFor(() => expect(row(page, '权限', '信任名单')).toBe('信任名单需要审批 · 李建国'))
    expect(row(page, '权限', '其他成员')).toBe('其他成员不可触发')
    expect(row(page, '高级', '并发上限')).toBe('并发上限3 个群并行')
    expect(row(page, '高级', 'Git 提交身份')).toBe('Git 提交身份CC <cc@corp.com>')
    await waitFor(() => expect(row(page, '高级', '飞书应用')).toBe('飞书应用已接通'))
    expect(row(page, '共享', '共享给')).toBe('共享给李建国')

    fireEvent.click(within(page).getByRole('button', { name: '管理共享' }))
    const detail = await screen.findByRole('complementary', { name: 'Bot 详情' })
    expect(within(detail).getByRole('tab', { name: '共享' }).getAttribute('aria-selected')).toBe('true')
  })

  it('keeps the owner’s directory, Feishu app and share list from other members', async () => {
    routes['GET /api/bots'] = () => [full]
    renderAt('/bot/b1', zhao)
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    expect(row(page, '运行配置', '模型')).toBe('模型Opus · 高')
    expect(within(page).queryByText('默认工作区')).toBeNull()
    expect(within(page).queryByText('飞书应用')).toBeNull()
    expect(within(page).queryByRole('region', { name: '共享' })).toBeNull()
    expect(within(page).queryByRole('button', { name: '私聊' })).toBeNull()
    expect(within(page).queryByRole('heading', { name: /用量/ })).toBeNull()
    expect(calls.some((c) => c.key.startsWith('GET /api/bots/b1/feishu'))).toBe(false)
  })

  it('lets someone it is shared with see it in the sidebar, chat with it and see their own usage', async () => {
    routes['GET /api/bots'] = () => [full, bot({ id: 'b2', name: '别人的', ownerId: 'u9' })]
    routes['GET /api/usage?by=user&days=30&botId=b1'] = () => [
      { key: 'u2', name: '李建国', runs: 2, totalTokens: 12_000, unreported: 0 },
    ]
    routes['POST /api/groups'] = () => ({
      id: 'g9',
      teamId: 't1',
      name: '小王的 Claude · 王磊',
      kind: 'dm',
      mode: 'partition',
      members: [],
      botIds: ['b1'],
      unread: 0,
      lastSeq: 0,
      liveRunIds: [],
      liveRuns: [],
    })
    renderAt('/machines', li)
    const nav = screen.getByRole('navigation', { name: '电脑与 Bot' })
    const shared = await within(nav).findByRole('region', { name: '共享给我' })
    expect(within(shared).getByRole('link', { name: /小王的 Claude/ }).textContent).toContain('王磊 共享')
    expect(within(nav).queryByText('别人的')).toBeNull()
    fireEvent.click(within(shared).getByRole('link', { name: /小王的 Claude/ }))

    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    expect(within(page).getByText('王磊 共享给你')).toBeTruthy()
    expect(within(page).queryByRole('button', { name: '编辑 Bot' })).toBeNull()
    expect(within(page).getByRole('heading', { name: '我的近 30 天用量' })).toBeTruthy()
    const tile = (label: string) => within(page).getByText(label).closest('.usage-stat')?.textContent
    await waitFor(() => expect(tile('Token 合计')).toBe('Token 合计12k'))
    expect(calls.some((c) => c.key === 'GET /api/bots/b1/activity')).toBe(false)

    fireEvent.click(within(page).getByRole('button', { name: '私聊' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'POST /api/groups')?.body).toMatchObject({
        kind: 'dm',
        botIds: ['b1'],
      }),
    )
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Bot 概况' })).toBeNull())
  })

  it('opens the existing DM instead of starting another', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    routes['GET /api/groups'] = () => [
      {
        id: 'g1',
        teamId: 't1',
        name: '小王的 Claude',
        kind: 'dm',
        mode: 'partition',
        members: [],
        botIds: ['b1'],
        unread: 0,
        lastSeq: 0,
        liveRunIds: [],
        liveRuns: [],
      },
    ]
    renderAt('/bot/b1', wang)
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    fireEvent.click(within(page).getByRole('button', { name: '私聊' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Bot 概况' })).toBeNull())
    expect(calls.some((c) => c.key === 'POST /api/groups')).toBe(false)
  })

  it('lets the owner share the bot and confirms with loading lock before stopping sharing', async () => {
    let resolveUnshare: (() => void) | null = null
    routes['GET /api/bots'] = () => [bot({ sharedWith: ['u2'] })]
    routes['GET /api/users'] = () => [
      { id: 'u1', name: '王磊', account: 'wanglei' },
      { id: 'u2', name: '李建国', account: 'lijg' },
      { id: 'u3', name: '赵敏', account: 'zhaom' },
    ]
    routes['PUT /api/bots/b1/shares'] = (b) => {
      const ids = (b as { userIds: string[] }).userIds
      if (ids.length === 1) {
        return new Promise<Response>((resolve) => {
          resolveUnshare = () => resolve(new Response(JSON.stringify(bot({ sharedWith: ids }))))
        })
      }
      return bot({ sharedWith: ids })
    }
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '共享')
    expect(within(detail).getByText('本页修改即时生效，无需点击底部「保存」。')).toBeTruthy()
    expect(within(detail).queryByRole('button', { name: '保存' })).toBeNull()
    const list = within(detail).getByRole('list', { name: '共享对象' })
    expect(within(list).getByText('李建国')).toBeTruthy()
    fireEvent.click(within(detail).getByRole('button', { name: '添加成员…' }))
    const picker = await screen.findByRole('dialog', { name: '添加成员' })
    expect(within(picker).queryByText('王磊')).toBeNull()
    expect(within(picker).queryByText('李建国')).toBeNull()
    fireEvent.click(within(picker).getByRole('menuitemcheckbox', { name: /赵敏/ }))
    fireEvent.click(within(picker).getByRole('button', { name: '添加 1 人' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PUT /api/bots/b1/shares')?.body).toEqual({ userIds: ['u2', 'u3'] }),
    )
    const shareCallsBefore = calls.filter((c) => c.key === 'PUT /api/bots/b1/shares').length
    fireEvent.click(await within(detail).findByRole('button', { name: '移除 李建国' }))
    expect(calls.filter((c) => c.key === 'PUT /api/bots/b1/shares')).toHaveLength(shareCallsBefore)
    const confirm = await screen.findByRole('alertdialog', {
      name: '要取消与 李建国 共享「小王的 Claude」吗？',
    })
    expect(
      within(confirm).getByText('取消后，对方与该 Bot 的私聊会转为只读，历史记录保留。随时可以重新共享。'),
    ).toBeTruthy()
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls.filter((c) => c.key === 'PUT /api/bots/b1/shares')).toHaveLength(shareCallsBefore)

    fireEvent.click(await within(detail).findByRole('button', { name: '移除 李建国' }))
    const confirm2 = await screen.findByRole('alertdialog', {
      name: '要取消与 李建国 共享「小王的 Claude」吗？',
    })
    const okBtn = within(confirm2).getByRole('button', { name: '取消共享' }) as HTMLButtonElement
    const cancelBtn = within(confirm2).getByRole('button', { name: '取消' }) as HTMLButtonElement
    expect(okBtn.className).toContain('ui-btn--destructive')
    fireEvent.click(okBtn)
    await waitFor(() => expect(okBtn.getAttribute('aria-busy')).toBe('true'))
    expect(cancelBtn.disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    await act(async () => {
      resolveUnshare?.()
    })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(calls.filter((c) => c.key === 'PUT /api/bots/b1/shares').at(-1)?.body).toEqual({
      userIds: ['u3'],
    })
  })
})

describe('bot page ux', () => {
  it('lets the page body scroll inside the fixed-height main area', () => {
    const css = readFileSync('src/features/bots/bots.css', 'utf8')
    const block = css.slice(css.indexOf('.bot-page {'), css.indexOf('}', css.indexOf('.bot-page {')))
    expect(block).toContain('min-height: 0')
  })

  it('names managed workspaces instead of showing their internal path', async () => {
    routes['GET /api/bots'] = () => [bot({ groupCount: 2 })]
    routes['GET /api/bots/b1/activity'] = () => [
      {
        groupId: 'g1',
        groupName: '支付服务重构',
        groupKind: 'group',
        workspacePath: '/Users/wang/.gonggong/workspaces/g1/b1/_empty',
        dirs: [],
        run: null,
        lastRunAt: null,
      },
      {
        groupId: 'g2',
        groupName: '官网改版',
        groupKind: 'group',
        workspacePath: '/home/wang/site',
        dirs: [],
        run: null,
        lastRunAt: null,
      },
    ]
    renderAt('/bot/b1', wang)
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    const places = await within(page).findByRole('list', { name: '工作位置' })
    const managed = within(places).getByText('托管工作区')
    expect(managed.getAttribute('title')).toBe('/Users/wang/.gonggong/workspaces/g1/b1/_empty')
    expect(within(places).getByText('~/site').getAttribute('title')).toBe('/home/wang/site')
    expect(within(places).queryByText(/\.gonggong/)).toBeNull()
  })

  it('labels the header button that opens the bot editor', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    renderAt('/bot/b1', wang)
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    const edit = within(page).getByRole('button', { name: '编辑 Bot' })
    expect(edit.textContent).toBe('编辑')
    fireEvent.click(edit)
    const dialog = await screen.findByRole('dialog', { name: /Bot 详情/ })
    expect(within(dialog).getByText(/作为 Bot 的角色说明/)).toBeTruthy()
    expect(within(dialog).queryByText(/优先级/)).toBeNull()
  })

  it('lists the bots running on a machine on its page', async () => {
    routes['GET /api/bots'] = () => [
      bot({}),
      bot({ id: 'b2', name: '小王的 Codex', agentKind: 'codex', presence: 'running' }),
      bot({ id: 'b3', name: '别处的 Bot', machineId: 'm2', machineName: 'other' }),
    ]
    routes['GET /api/machines'] = () => [mbp]
    renderAt('/machines', wang)
    const nav = screen.getByRole('navigation', { name: '电脑与 Bot' })
    const section = await within(nav).findByRole('region', { name: '我的电脑' })
    fireEvent.click(await within(section).findByRole('link', { name: /wanglei-mbp/ }))
    const dialog = await screen.findByRole('region', { name: '电脑详情' })
    const list = within(dialog).getByRole('list', { name: '运行的 Bot' })
    const rows = within(list)
      .getAllByRole('listitem')
      .map((r) => r.textContent)
    expect(rows).toEqual(['小王的 Claude在线空闲', '小王的 Codex运行中'])
    fireEvent.click(within(list).getByRole('link', { name: /小王的 Codex/ }))
    expect(await screen.findByRole('region', { name: 'Bot 概况' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: '电脑详情' })).toBeNull()
  })
})

describe('slice W1: bot settings, permissions, admin and new bot fixes', () => {
  it('guards unsaved edits in BotDialog with DiscardChangesDialog and syncs BotDetail tab prop', async () => {
    const onClose = vi.fn()
    const { rerender } = render(
      <MemoryRouter>
        <BotDialog bot={bot({})} me={wang} tab="basic" onClose={onClose} />
      </MemoryRouter>,
    )
    const dialog = await screen.findByRole('dialog', { name: 'Bot 详情' })
    expect(within(dialog).getByRole('tab', { name: '基本信息' }).getAttribute('aria-selected')).toBe('true')

    // Reopening/switching initialTab updates active tab without remounting.
    rerender(
      <MemoryRouter>
        <BotDialog bot={bot({})} me={wang} tab="access" onClose={onClose} />
      </MemoryRouter>,
    )
    expect(within(dialog).getByRole('tab', { name: '权限' }).getAttribute('aria-selected')).toBe('true')

    // Clean backdrop click closes directly.
    fireEvent.click(screen.getByTestId('dialog-overlay'))
    expect(onClose).toHaveBeenCalledTimes(1)
    onClose.mockClear()

    // Edit a field -> backdrop click is blocked; Close button opens DiscardChangesDialog.
    openTab(dialog, '基本信息')
    fireEvent.change(within(dialog).getByRole('textbox', { name: '名称' }), {
      target: { value: '未保存名字' },
    })
    fireEvent.click(screen.getByTestId('dialog-overlay'))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()

    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    const guard = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(guard).getByRole('button', { name: '继续编辑' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    const guard2 = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(guard2).getByRole('button', { name: '放弃更改' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('syncs BotDetail tab when initialTab prop changes directly', () => {
    const renderDetail = (tab: BotTab) => (
      <MemoryRouter>
        <BotDetail bot={bot({})} me={wang} users={[]} tab={tab} plain />
      </MemoryRouter>
    )
    const { rerender } = render(renderDetail('basic'))
    const detail = screen.getByRole('complementary', { name: 'Bot 详情' })
    expect(within(detail).getByRole('tab', { name: '基本信息' }).getAttribute('aria-selected')).toBe('true')
    rerender(renderDetail('advanced'))
    expect(within(detail).getByRole('tab', { name: '高级' }).getAttribute('aria-selected')).toBe('true')
  })

  it('keeps trusted in sync when opening others from triggerScope=self without escalating to dormant full', async () => {
    routes['GET /api/bots'] = () => [
      bot({ triggerScope: 'self', access: { trusted: 'full', others: 'auto' } }),
    ]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')

    expect(within(detail).getByRole('button', { name: '信任名单' }).textContent).toContain('不可触发')
    expect(within(detail).getByRole('button', { name: '其他成员' }).textContent).toContain('不可触发')

    fireEvent.click(within(detail).getByRole('button', { name: '其他成员' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /只读/ }))

    expect(within(detail).getByRole('button', { name: '信任名单' }).textContent).toContain('只读')
    expect(within(detail).getByRole('button', { name: '其他成员' }).textContent).toContain('只读')

    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({
        triggerScope: 'all',
        access: { trusted: 'read-only', others: 'read-only' },
      }),
    )
  })

  it('syncs trusted to full when confirming others=full from triggerScope=self', async () => {
    routes['GET /api/bots'] = () => [
      bot({ triggerScope: 'self', access: { trusted: 'ask', others: 'auto' } }),
    ]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')

    fireEvent.click(within(detail).getByRole('button', { name: '其他成员' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /完全允许/ }))
    const confirm = await screen.findByRole('alertdialog')
    fireEvent.click(within(confirm).getByRole('button', { name: '确定允许' }))

    expect(within(detail).getByRole('button', { name: '信任名单' }).textContent).toContain('完全允许')
    expect(within(detail).getByRole('button', { name: '其他成员' }).textContent).toContain('完全允许')

    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({
        triggerScope: 'all',
        access: { trusted: 'full', others: 'full' },
      }),
    )
  })

  it('downgrades dormant full on the denied audience under demoMode without falsely marking clean bots dirty', async () => {
    const team = (id: string) =>
      ({ id, name: id, avatar: null, role: 'member', archivedAt: null, createdAt: '', unread: 0 }) as const
    useSession.setState({
      tenancy: {
        teams: [team('t1')],
        singleTeamMode: true,
        canCreateTeam: false,
        demoMode: true,
        pluginsEnabled: false,
      },
    })
    try {
      routes['GET /api/bots'] = () => [
        bot({ triggerScope: 'list', access: { trusted: 'ask', others: 'full' } }),
      ]
      routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
      renderAt('/', wang)
      const detail = await openMyBot()
      expect((within(detail).getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true)

      openTab(detail, '权限')
      fireEvent.click(within(detail).getByRole('button', { name: '信任名单' }))
      fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /只读/ }))
      fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
      await waitFor(() =>
        expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({
          access: { trusted: 'read-only', others: 'ask' },
        }),
      )
    } finally {
      useSession.setState({ tenancy: null })
    }
  })

  it('picks trusted members by userId, distinguishes duplicate names, excludes owner, and preserves unknown IDs', async () => {
    routes['GET /api/bots'] = () => [bot({ triggerScope: 'list', triggerList: ['u-foreign'] })]
    routes['GET /api/users'] = () => [
      { id: 'u1', name: '王磊', account: 'wanglei' },
      { id: 'u2', name: '张伟', account: 'zhangwei1' },
      { id: 'u3', name: '张伟', account: 'zhangwei2' },
    ]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')

    const list = within(detail).getByRole('list', { name: '名单成员' })
    expect(within(list).getByText('--')).toBeTruthy()

    fireEvent.click(within(detail).getByRole('button', { name: '添加成员…' }))
    const picker = await screen.findByRole('dialog', { name: '添加成员' })
    expect(within(picker).queryByText('王磊')).toBeNull()
    fireEvent.click(within(picker).getByRole('menuitemcheckbox', { name: /zhangwei1/ }))
    fireEvent.click(within(picker).getByRole('menuitemcheckbox', { name: /zhangwei2/ }))
    fireEvent.click(within(picker).getByRole('button', { name: '添加 2 人' }))

    expect(within(list).getByText('张伟 (zhangwei1)')).toBeTruthy()
    expect(within(list).getByText('张伟 (zhangwei2)')).toBeTruthy()
    fireEvent.click(within(list).getByRole('button', { name: '移除 张伟 (zhangwei1)' }))

    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({
        triggerList: ['u-foreign', 'u3'],
      }),
    )
  })

  it('fetches /admin/bots once on mount and reloads after cross-team bot edits without workspace live change', async () => {
    const team = (id: string) =>
      ({ id, name: id, avatar: null, role: 'member', archivedAt: null, createdAt: '', unread: 0 }) as const
    storeTeam('t1')
    useSession.setState({
      tenancy: {
        teams: [team('t1'), team('t2')],
        singleTeamMode: false,
        canCreateTeam: false,
        demoMode: false,
        pluginsEnabled: false,
      },
    })
    try {
      let current = bot({ id: 'b2', teamId: 't2', name: '跨团队 Bot' })
      routes['GET /api/admin/bots'] = () => [current]
      routes['GET /api/admin/teams'] = () => [
        { id: 't1', name: '一队', avatar: null, archivedAt: null, createdAt: '', members: 1, bots: 0 },
        { id: 't2', name: '二队', avatar: null, archivedAt: null, createdAt: '', members: 1, bots: 1 },
      ]
      routes['PATCH /api/bots/b2'] = (b) => {
        current = { ...current, ...(b as Partial<BotDto>) }
        return current
      }
      renderAt('/admin/bots', admin)
      const detail = await screen.findByRole('complementary', { name: 'Bot 详情' })
      expect(calls.filter((c) => c.key === 'GET /api/admin/bots')).toHaveLength(1)

      fireEvent.change(within(detail).getByRole('textbox', { name: '名称' }), {
        target: { value: '跨团队新名' },
      })
      const save = within(detail).getByRole('button', { name: '保存' }) as HTMLButtonElement
      expect(save.disabled).toBe(false)
      fireEvent.click(save)

      await waitFor(() => expect(calls.filter((c) => c.key === 'GET /api/admin/bots')).toHaveLength(2))
      await waitFor(() => expect(save.disabled).toBe(true))
      expect(useWorkspace.getState().bots).toEqual([])
    } finally {
      storeTeam(null)
      useSession.setState({ tenancy: null })
    }
  })

  it('shows error Alert with retry in NewBotDialog when /bots/owners fails and recovers on retry', async () => {
    let fail = true
    routes['GET /api/bots/owners'] = () =>
      fail
        ? new Response(JSON.stringify({ error: 'internal', message: '主人列表不可用' }), { status: 500 })
        : [{ id: 'u1', name: '王磊', machines: [mbp] }]
    routes['GET /api/machines'] = () => [mbp]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })

    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toContain('主人列表不可用')
    expect(within(dialog).queryByRole('status', { name: '加载中' })).toBeNull()

    fail = false
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }))
    expect(await within(dialog).findByLabelText('名称')).toBeTruthy()
  })

  it('keeps non-empty alwaysAllow rules visible and removable when owner approval is 完全允许', async () => {
    routes['GET /api/bots'] = () => [bot({ tier: 'full', alwaysAllow: ['cargo test'] })]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '权限')

    expect(within(detail).getByRole('combobox', { name: '已允许的命令' })).toBeTruthy()
    fireEvent.click(within(detail).getByRole('button', { name: '移除 cargo test' }))
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({
        alwaysAllow: [],
      }),
    )
  })

  it('lets NewBotDialog clear a chosen default workspace and keeps ShareRequest/NewBotDialog styles wired', async () => {
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [mbp] }]
    routes['POST /api/bots'] = () => bot({})
    routes['GET /api/machines/m1/dirs'] = () => ({ path: '/Users/w', entries: [], git: null, unusable: null })
    routes['GET /api/machines'] = () => [mbp]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    fireEvent.click(await within(dialog).findByRole('button', { name: MORE }))
    fireEvent.click(within(dialog).getByRole('button', { name: '选择目录…' }))
    const picker = await screen.findByRole('dialog', { name: '默认工作区' })
    await within(picker).findByText('没有子目录')
    fireEvent.click(within(picker).getByRole('button', { name: '选择此目录' }))
    expect(await within(dialog).findByRole('button', { name: 'w' })).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: '清除' }))
    expect(within(dialog).getByTestId('default-workspace').textContent).toBe('未设置')
    fireEvent.click(within(dialog).getByRole('button', { name: '创建并绑定' }))
    await waitFor(() => expect(calls.some((c) => c.key === 'POST /api/bots')).toBe(true))
    expect(calls.some((c) => c.key === 'PUT /api/bots/b1/default-workspace')).toBe(false)

    expect(readFileSync('src/features/bots/ShareRequest.tsx', 'utf8')).toContain("import './bots.css'")
    expect(readFileSync('src/features/bots/NewBotDialog.tsx', 'utf8')).not.toContain('./BotSettings')
  })
})
