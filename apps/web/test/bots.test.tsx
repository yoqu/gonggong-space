import { readFileSync } from 'node:fs'
import type {
  AgentCatalog,
  BotDto,
  BotOwnerDto,
  MachineDto,
  UsageBreakdownDto,
  UsageFacetsDto,
  UsageHeatmapDto,
  UsageKpiDto,
  UsageOverviewDto,
  UsageTimeseriesDto,
  UserDto,
  WebEvent,
} from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { useSession } from '../src/app/session'
import { loadWorkspace, useWorkspace } from '../src/app/workspace'
import { avatarSrc } from '../src/features/bots/avatars'
import { BotDialog } from '../src/features/bots/BotDialog'
import { BotDetail, type BotTab } from '../src/features/bots/BotSettings'
import { botStateText } from '../src/features/bots/model'
import { NewBotDialog } from '../src/features/bots/NewBotDialog'
import { BotEnginePanel } from '../src/features/bots/panels/BotEnginePanel'
import { BotInstallsView } from '../src/features/bots/panels/BotInstallsView'
import { BotMemoryPanel } from '../src/features/bots/panels/BotMemoryPanel'
import { BotToolsPanel } from '../src/features/bots/panels/BotToolsPanel'
import { storeTeam } from '../src/lib/team'
import { Toaster, useToasts } from '../src/ui'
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
  memoryMaintenanceEnabled: false,
  memoryMaintenanceCron: '0 3 * * *',
  memoryMaintenanceTz: 'Asia/Shanghai',
  inactivityDays: 5,
  memoryCount: 0,
  connectorCount: 0,
  mcpCount: 0,
  skillCount: 0,
  agentSettings: {},
  ...o,
})

type Handler = (body: unknown) => unknown
let routes: Record<string, Handler>
let calls: { key: string; body: unknown }[]

beforeAll(() => import('../src/features/feishu/FeishuScanDialog'))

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
      const baseKey = key.split('?')[0] ?? key
      const h =
        routes[key] ??
        routes[baseKey] ??
        (key === 'GET /api/admin/bots' ? routes['GET /api/bots'] : undefined)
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

/** Members open their bots from 电脑与 Bot: BotDetail settings are embedded directly on BotPage. */
async function openMyBot(name = '小王的 Claude') {
  const rail = screen.getByRole('navigation', { name: '应用导航' })
  fireEvent.click(await within(rail).findByRole('button', { name: '电脑与 Bot' }))
  const nav = await screen.findByRole('navigation', { name: '电脑与 Bot' })
  fireEvent.click(await within(nav).findByRole('link', { name: new RegExp(name) }))
  await screen.findByRole('region', { name: 'Bot 概况' })
  return screen.findByRole('complementary', { name: 'Bot 详情' })
}

const TAB_ROW_CLASS: Record<string, string> = {
  基本信息: 'bot-settings-row--identity',
  运行配置: 'bot-settings-row--engine',
  权限: 'bot-settings-row--access',
  高级: 'bot-settings-row--advanced',
  飞书: 'bot-settings-row--feishu',
  共享: 'bot-settings-row--share',
}

/** Drill into a BotDetail panel (returning to root first if already inside another panel). */
function openTab(detail: HTMLElement, name: string) {
  const back = within(detail).queryByRole('button', { name: '返回' })
  if (back) fireEvent.click(back)
  const cls = TAB_ROW_CLASS[name]
  if (!cls) throw new Error(`Unknown panel: ${name}`)
  const row = detail.querySelector<HTMLElement>(`.${cls}`)
  if (!row) throw new Error(`Row .${cls} not found`)
  fireEvent.click(row)
}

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
    expect(row.querySelector('.ui-avatar canvas.ip2-fig[data-kind=steps]')).toBeTruthy()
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
    expect(within(dialog).getByText('创建后立即可用')).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: 'Bot 主人' })).toBeNull()
    fireEvent.change(name, { target: { value: '小王的 Claude' } })
    const face = within(dialog).getByRole('img', { name: '小王的 Claude' }).querySelector('img')
    expect(face?.getAttribute('src')).toBe(avatarSrc('agent-claude'))
    expect(within(dialog).queryByRole('radiogroup', { name: '角色' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: '换角色' }))
    const roles = within(dialog).getByRole('radiogroup', { name: '角色' })
    expect(within(roles).getAllByRole('radio')).toHaveLength(4)
    expect((within(roles).getByRole('radio', { name: /跟随 Agent/ }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(within(roles).getByRole('radio', { name: /慢想/ }))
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
      avatar: 'role-hammock',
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

  it('offers 扫码创建飞书机器人 on the completion screen for a manageable bot', async () => {
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [mbp] }]
    routes['POST /api/bots'] = () => bot({})
    routes['GET /api/machines'] = () => [mbp]
    routes['POST /api/bots/b1/feishu/register'] = () => ({
      id: 's1',
      url: 'https://open.feishu.cn/page/register?code=abc',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      status: 'waiting',
      error: null,
      app: null,
      configError: null,
    })
    routes['GET /api/feishu/register/s1'] = () => ({
      id: 's1',
      url: 'https://open.feishu.cn/page/register?code=abc',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      status: 'succeeded',
      error: null,
      app: {
        appId: 'cli_bot01',
        status: 'connected',
        error: null,
        configError: null,
        review: 'approved',
        updatedAt: '2026-10-01T00:00:00Z',
      },
      configError: null,
    })
    routes['GET /api/bots/b1/feishu'] = () => ({
      app: {
        appId: 'cli_bot01',
        status: 'connected',
        error: null,
        configError: null,
        review: 'approved',
        updatedAt: '2026-10-01T00:00:00Z',
      },
    })
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    fireEvent.click(await within(dialog).findByRole('button', { name: '创建并绑定' }))
    fireEvent.click(await within(dialog).findByRole('button', { name: '扫码创建飞书机器人' }))
    const scan = await screen.findByRole('dialog', { name: '扫码创建或接入飞书应用' })
    expect(calls.find((c) => c.key === 'POST /api/bots/b1/feishu/register')?.body).toEqual({ update: false })
    expect(await within(scan).findByText('已接通')).toBeTruthy()
    fireEvent.click(within(scan).getByRole('button', { name: '完成' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '扫码创建或接入飞书应用' })).toBeNull())
    expect(await within(dialog).findByText('已接入飞书')).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: '扫码创建飞书机器人' })).toBeNull()
  })

  it('hides 扫码创建飞书机器人 when a non-sysadmin member cannot manage the owner bot', async () => {
    routes['GET /api/bots/owners'] = () => [{ id: 'u9', name: '陈晨', machines: [] }]
    routes['POST /api/bots'] = () =>
      bot({
        ownerId: 'u9',
        ownerName: '陈晨',
        name: '陈晨的 Claude Code',
        machineId: null,
        machineName: null,
        binding: 'pending_bind',
        presence: 'pending_bind',
      })
    useSession.setState({ user: wang, status: 'ready' })
    render(
      <MemoryRouter>
        <NewBotDialog me={wang} onClose={() => {}} />
      </MemoryRouter>,
    )
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    await waitFor(() =>
      expect((within(dialog).getByRole('button', { name: '创建' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    expect(await within(dialog).findByText('陈晨的 Claude Code 已创建')).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: '扫码创建飞书机器人' })).toBeNull()
  })

  it('dims unavailable agents in BotEnginePicker rail', async () => {
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [mbp] }]
    routes['GET /api/machines'] = () => [mbp]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    fireEvent.click(await within(dialog).findByRole('button', { name: /Claude Code · 自动/ }))
    const codexTab = await within(dialog).findByRole('tab', { name: /Codex/ })
    expect(codexTab.getAttribute('data-dimmed')).toBe('true')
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
    fireEvent.click(await within(dialog).findByRole('button', { name: /Claude Code · 自动/ }))
    const agyTab = await within(dialog).findByRole('tab', { name: /Antigravity CLI/ })
    expect(agyTab.getAttribute('data-dimmed')).toBeNull()
  })

  it('leads with 完成 and says 待检测 when the machine is offline and never reported its agents', async () => {
    const unseen = { ...mbp, online: false, agents: [] }
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [unseen] }]
    routes['POST /api/bots'] = () => bot({ presence: 'agent_missing' })
    routes['GET /api/machines'] = () => [unseen]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    fireEvent.click(await within(dialog).findByRole('button', { name: /Claude Code · 自动/ }))
    expect(await within(dialog).findByRole('tab', { name: /Claude Code.*待检测/ })).toBeTruthy()
    expect(dialog.textContent).not.toContain('未安装')
    expect(dialog.textContent).toContain('wanglei-mbp 还没上线检测 Claude Code，上线并检测到后自动可用。')
    fireEvent.click(within(dialog).getByRole('button', { name: '创建并绑定' }))
    expect(
      await within(dialog).findByText('wanglei-mbp 还没上线检测 Claude Code，上线并检测到后自动可用。'),
    ).toBeTruthy()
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

  it('picks the model and thought level via BotEnginePicker', async () => {
    const withCatalog = { ...mbp, agents: [{ ...mbp.agents[0]!, catalog: CATALOG }, mbp.agents[1]!] }
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [withCatalog] }]
    routes['POST /api/bots'] = () => bot({})
    routes['GET /api/machines'] = () => [withCatalog]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    fireEvent.click(await within(dialog).findByRole('button', { name: /Claude Code · 自动/ }))
    fireEvent.click(await within(dialog).findByRole('option', { name: 'Opus' }))
    fireEvent.click(await within(dialog).findByRole('radio', { name: '最高' }))
    fireEvent.click(within(dialog).getByRole('option', { name: 'Haiku' }))
    expect(within(dialog).queryByRole('radiogroup', { name: '推理强度' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('option', { name: 'Opus' }))
    fireEvent.click(within(dialog).getByRole('radio', { name: '最高' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '创建并绑定' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'POST /api/bots')?.body).toMatchObject({
        model: 'opus',
        effort: 'max',
      }),
    )
  })

  it('picks provider and model via BotEnginePicker disclosure, greying out providers of another protocol', async () => {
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
    routes['GET /api/machines/m1/catalog?agent=claude&provider=p1'] = () => ({
      catalog: {
        current: 'kimi-for-coding',
        efforts: [],
        effort: null,
        models: [
          { value: 'kimi-for-coding', name: 'kimi-for-coding' },
          { value: 'kimi-k2', name: 'kimi-k2' },
        ],
      },
    })
    routes['POST /api/bots'] = () => bot({})
    routes['GET /api/machines'] = () => [withProviders]
    renderAt('/machines', wang)
    fireEvent.click((await screen.findAllByRole('button', { name: /上新建 Bot$/ }))[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建 Bot' })
    fireEvent.click(await within(dialog).findByRole('button', { name: /Claude Code · 自动/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: /供应商与刷新/ }))
    const select = await within(dialog).findByRole('button', { name: '供应商' })
    fireEvent.click(select)
    const items = screen.getAllByRole('menuitemcheckbox')
    const codex = items.at(-1) as HTMLElement
    expect(codex.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Kimi' }))
    fireEvent.click(await within(dialog).findByRole('option', { name: 'kimi-k2' }))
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
    fireEvent.click(await within(dialog).findByRole('button', { name: '选择目录…' }))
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
    await within(dialog).findByText('尚未绑定电脑（创建后待绑定）')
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
    openTab(detail, '基本信息')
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

  it('keeps the Feishu app in its own drill-down panel without a 保存 button', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    routes['GET /api/bots/b1/feishu'] = () => ({ app: null })
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '高级')
    expect(within(detail).queryByText(/飞书应用/)).toBeNull()
    openTab(detail, '飞书')
    expect(await within(detail).findByRole('heading', { name: '飞书应用' })).toBeTruthy()
    expect(within(detail).getByRole('button', { name: '扫码创建或接入' })).toBeTruthy()
    expect(within(detail).queryByRole('button', { name: '保存' })).toBeNull()
  })

  it('saves identity edits inside the identity drill-down panel', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    routes['PATCH /api/bots/b1'] = (b) => bot(b as Partial<BotDto>)
    renderAt('/admin/bots', admin)
    const detail = await screen.findByRole('complementary', { name: 'Bot 详情' })
    openTab(detail, '基本信息')
    fireEvent.change(within(detail).getByRole('textbox', { name: '名称' }), { target: { value: '跨页修改' } })
    const saveBtn = within(detail).getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(saveBtn.disabled).toBe(false)
    fireEvent.click(saveBtn)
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
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toEqual({ concurrency: 3 }),
    )
    openTab(detail, '权限')
    expect(within(detail).getByRole('radio', { name: '每次问我' }).getAttribute('aria-checked')).toBe('true')
    expect(within(detail).getByText(/只读命令自动放行/)).toBeTruthy()
    fireEvent.click(within(detail).getByRole('radio', { name: '帮我审批' }))
    expect(within(detail).getByText(/工作区和临时目录（\/tmp）里的读写直接放行/)).toBeTruthy()
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.key === 'PATCH /api/bots/b1').at(-1)?.body).toEqual({ aiReview: true }),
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
    fireEvent.click(await within(detail).findByRole('option', { name: 'Opus' }))
    expect(within(detail).getByRole('radio', { name: '低' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(detail).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.key === 'PATCH /api/bots/b1')?.body).toMatchObject({ model: 'opus' }),
    )
  })

  it('shows 自动 when machine has not reported models yet', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '运行配置')
    expect(within(detail).getByRole('option', { name: '自动' })).toBeTruthy()
  })

  it('shows the default workspace to its owner only, who clears it on 保存', async () => {
    routes['GET /api/bots'] = () => [bot({ defaultWorkspace: '/src/pay' })]
    routes['PUT /api/bots/b1/default-workspace'] = () => bot({})
    const { unmount } = renderAt('/admin/bots', admin)
    const other = await screen.findByRole('complementary', { name: 'Bot 详情' })
    openTab(other, '高级')
    expect(within(other).queryByTestId('default-workspace')).toBeNull()
    unmount()
    renderAt('/', wang)
    const detail = await openMyBot()
    openTab(detail, '高级')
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
    openTab(detail, '基本信息')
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
})

function mockBotUsage(kpi: Partial<UsageKpiDto>) {
  const capabilities = {
    hasInputOutput: false,
    hasCost: false,
    hasCache: false,
    hasProvider: false,
    hasModels: false,
    hasTools: false,
    hasPlugins: false,
    retentionDays: 30,
  }
  const facets: UsageFacetsDto = {
    models: [],
    providers: [],
    agentKinds: [],
    bots: [{ value: 'b1', label: '小王的 Claude', count: kpi.totalRuns ?? 0 }],
    users: [],
    groups: [],
    capabilities,
  }
  const overview: UsageOverviewDto = {
    range: {
      from: '2026-11-08T00:00:00Z',
      to: '2026-12-08T00:00:00Z',
      previousFrom: null,
      previousTo: null,
      granularity: 'day',
    },
    kpi: {
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      tokenReportedRuns: 0,
      unreportedRuns: 0,
      totalRuns: 0,
      endedRuns: 0,
      completedRuns: 0,
      failedRuns: 0,
      cancelledRuns: 0,
      liveRuns: 0,
      successRate: null,
      totalCostUsd: 0,
      costReportedRuns: 0,
      cacheReadTokens: 0,
      cacheInputTokens: 0,
      cacheHitRate: null,
      cacheReportedRuns: 0,
      avgDurationMs: null,
      p50DurationMs: null,
      p95DurationMs: null,
      avgOutputTps: null,
      activeUsers: 0,
      activeBots: 0,
      activeGroups: 0,
      ...kpi,
    },
    previous: null,
    capabilities,
  }
  const timeseries: UsageTimeseriesDto = {
    granularity: 'day',
    metric: 'tokens',
    breakdown: 'agentKind',
    buckets: [],
    series: [],
  }
  const breakdown: UsageBreakdownDto = { by: 'agentKind', totalItems: 0, items: [] }
  const heatmap: UsageHeatmapDto = { mode: 'calendar', metric: 'tokens', maxValue: 0, calendar: [] }
  routes['GET /api/usage/facets'] = () => facets
  routes['GET /api/usage/overview'] = () => overview
  routes['GET /api/usage/timeseries'] = () => timeseries
  routes['GET /api/usage/breakdown'] = () => breakdown
  routes['GET /api/usage/heatmap'] = () => heatmap
}

describe('bot page', () => {
  it('shows where the bot works, its live turn and token usage in the activity view', async () => {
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
    mockBotUsage({
      totalTokens: 256_000,
      tokenReportedRuns: 3,
      unreportedRuns: 1,
      totalRuns: 4,
      endedRuns: 4,
      completedRuns: 4,
      successRate: 1,
      activeUsers: 2,
      activeBots: 1,
      activeGroups: 2,
    })
    renderAt('/bot/b1', wang)
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    expect(within(page).getByRole('heading', { name: '小王的 Claude' })).toBeTruthy()
    fireEvent.click(within(page).getByRole('radio', { name: '动态与用量' }))

    const live = await within(page).findByRole('list', { name: '正在工作' })
    expect(within(live).getByText('运行中')).toBeTruthy()
    expect(within(live).getByText('支付服务重构')).toBeTruthy()
    expect(within(live).getByText('编辑 src/pay.ts')).toBeTruthy()
    const places = within(page).getByRole('list', { name: '工作位置' })
    expect(within(places).getByText('~/pay')).toBeTruthy()
    expect(within(places).getByText('~/docs')).toBeTruthy()
    expect(within(places).getByText('官网改版')).toBeTruthy()

    const tokensKpi = await within(page).findByTestId('usage-kpi-tokens')
    expect(tokensKpi.textContent).toContain('Token')
    expect(tokensKpi.textContent).toContain('25.6 万')
    const runsKpi = within(page).getByTestId('usage-kpi-runs')
    expect(runsKpi.textContent).toContain('运行轮次')
    expect(runsKpi.textContent).toContain('4')
    expect(
      calls.some((c) => c.key.startsWith('GET /api/usage/overview?') && c.key.includes('botId=b1')),
    ).toBe(true)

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
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    fireEvent.click(within(page).getByRole('radio', { name: '动态与用量' }))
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
    fireEvent.click(within(page).getByRole('radio', { name: '动态与用量' }))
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

  it('embeds unified grouped BotDetail settings on BotPage', async () => {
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
    expect(within(page).getByText('Claude Code · Opus · 高')).toBeTruthy()
    expect(within(page).getByText('信任名单（1）')).toBeTruthy()
    await waitFor(() => expect(within(page).getByText('已接通')).toBeTruthy())
    expect(within(page).getByText('1 人')).toBeTruthy()

    const detail = within(page).getByRole('complementary', { name: 'Bot 详情' })
    openTab(detail, '高级')
    const machine = within(detail).getByRole('link', { name: 'wanglei-mbp' })
    expect(machine.getAttribute('href')).toBe('/machine/m1')
    openTab(detail, '共享')
    expect(within(detail).getByRole('heading', { name: '共享' })).toBeTruthy()
  })

  it('keeps the owner’s directory, Feishu app and share list from other members', async () => {
    routes['GET /api/bots'] = () => [full]
    renderAt('/bot/b1', zhao)
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    expect(within(page).getByText('Claude Code · Opus · 高')).toBeTruthy()
    expect(within(page).queryByText('飞书应用')).toBeNull()
    expect(within(page).queryByText('共享')).toBeNull()
    expect(within(page).queryByRole('button', { name: '私聊' })).toBeNull()
    expect(within(page).queryByRole('heading', { name: /用量/ })).toBeNull()
    expect(calls.some((c) => c.key.startsWith('GET /api/bots/b1/feishu'))).toBe(false)
  })

  it('lets someone it is shared with see it in the sidebar, chat with it and see their own usage', async () => {
    routes['GET /api/bots'] = () => [full, bot({ id: 'b2', name: '别人的', ownerId: 'u9' })]
    mockBotUsage({
      totalTokens: 12_000,
      tokenReportedRuns: 2,
      totalRuns: 2,
      endedRuns: 2,
      completedRuns: 2,
      successRate: 1,
      activeUsers: 1,
      activeBots: 1,
      activeGroups: 1,
    })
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
    fireEvent.click(within(page).getByRole('radio', { name: '动态与用量' }))
    expect(await within(page).findByTestId('usage-workspace')).toBeTruthy()
    const tokensKpi = await within(page).findByTestId('usage-kpi-tokens')
    expect(tokensKpi.textContent).toContain('Token')
    expect(tokensKpi.textContent).toContain('1.2 万')
    expect(
      calls.some((c) => c.key.startsWith('GET /api/usage/overview?') && c.key.includes('botId=b1')),
    ).toBe(true)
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
    fireEvent.click(within(page).getByRole('radio', { name: '动态与用量' }))
    const places = await within(page).findByRole('list', { name: '工作位置' })
    const managed = within(places).getByText('托管工作区')
    expect(managed.getAttribute('title')).toBe('/Users/wang/.gonggong/workspaces/g1/b1/_empty')
    expect(within(places).getByText('~/site').getAttribute('title')).toBe('/home/wang/site')
    expect(within(places).queryByText(/\.gonggong/)).toBeNull()
  })

  it('renders embedded BotDetail settings directly on BotPage', async () => {
    routes['GET /api/bots'] = () => [bot({})]
    renderAt('/bot/b1', wang)
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    expect(within(page).getByRole('complementary', { name: 'Bot 详情' })).toBeTruthy()
    expect(within(page).getByRole('radio', { name: '设置' }).getAttribute('aria-checked')).toBe('true')
    expect(within(page).queryByText(/优先级/)).toBeNull()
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
    expect(within(dialog).getByText('灵魂与记忆')).toBeTruthy()

    // Reopening/switching initialTab updates active drill-down panel without remounting.
    rerender(
      <MemoryRouter>
        <BotDialog bot={bot({})} me={wang} tab="access" onClose={onClose} />
      </MemoryRouter>,
    )
    expect(within(dialog).getByRole('heading', { name: '谁可以提问' })).toBeTruthy()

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
    expect(within(detail).getByText('灵魂与记忆')).toBeTruthy()
    rerender(renderDetail('advanced'))
    expect(within(detail).getByRole('heading', { name: '高级' })).toBeTruthy()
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
      openTab(detail, '权限')
      expect((within(detail).getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true)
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

      openTab(detail, '基本信息')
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
    fireEvent.click(await within(dialog).findByRole('button', { name: '选择目录…' }))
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

  it('guards BotMemoryPanel back navigation, keeps delete AlertDialog open while deleting, and locks pin actions', async () => {
    const item = {
      id: 'mem1',
      title: '发布规范',
      summary: '先跑 check',
      pinned: false,
      version: 1,
      updatedAt: '2026-12-01T00:00:00Z',
    }
    let finishDelete!: () => void
    let finishPin!: () => void
    routes['GET /api/bots/b1/memories'] = () => ({ entries: [item], dir: '/mem', canManage: true })
    routes['GET /api/bots/b1/memories/mem1'] = () => ({ ...item, body: '先跑 check' })
    routes['GET /api/bots/b1/memories/mem1/versions'] = () => []
    routes['DELETE /api/bots/b1/memories/mem1'] = () =>
      new Promise<void>((r) => {
        finishDelete = r
      }).then(() => ({ ok: true }))
    routes['PATCH /api/bots/b1/memories/mem1'] = () =>
      new Promise<void>((r) => {
        finishPin = r
      }).then(() => ({ ...item, pinned: true }))

    render(<BotMemoryPanel botId="b1" canEdit />)
    await screen.findByText('发布规范')

    // Pin lock prevents duplicate PATCH
    const pinBtn = screen.getByRole('button', { name: '置顶' })
    fireEvent.click(pinBtn)
    expect(pinBtn.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(pinBtn)
    await act(async () => finishPin())
    expect(calls.filter((c) => c.key === 'PATCH /api/bots/b1/memories/mem1')).toHaveLength(1)

    // Open item, modify, guard back button
    fireEvent.click(screen.getByText('发布规范'))
    const titleInput = await screen.findByLabelText('标题')
    fireEvent.change(titleInput, { target: { value: '修改后标题' } })
    fireEvent.click(screen.getByRole('button', { name: /记忆列表/ }))
    const discardDlg = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(discardDlg).getByRole('button', { name: '继续编辑' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    // Delete from edit mode opens standardized AlertDialog and keeps it open until request finishes
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    const delDlg = await screen.findByRole('alertdialog', { name: '要删除「发布规范」吗？' })
    const delConfirm = within(delDlg).getByRole('button', { name: '删除' })
    fireEvent.click(delConfirm)
    await waitFor(() => expect(delConfirm.getAttribute('aria-busy')).toBe('true'))
    expect(screen.getByRole('alertdialog', { name: '要删除「发布规范」吗？' })).toBeTruthy()

    await act(async () => finishDelete())
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('tracks true field diff in BotToolsPanel, guards dirty back, locks switch, and keeps delete dialog open while removing', async () => {
    const srv = {
      name: 'docs',
      transport: 'stdio' as const,
      command: 'npx',
      args: ['-y', 'docs-mcp'],
      env: {},
      url: null,
      headers: {},
    }
    const mcpDto = {
      id: 'mcp1',
      botId: 'b1',
      enabled: true,
      config: srv,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    }
    let finishDelete!: () => void
    let finishToggle!: () => void
    routes['GET /api/bots/b1/mcp'] = () => [mcpDto]
    routes['PUT /api/bots/b1/mcp/mcp1'] = () =>
      new Promise<void>((r) => {
        finishToggle = r
      }).then(() => ({ ...mcpDto, enabled: false }))
    routes['DELETE /api/bots/b1/mcp/mcp1'] = () =>
      new Promise<void>((r) => {
        finishDelete = r
      }).then(() => ({ ok: true }))

    render(<BotToolsPanel botId="b1" owner />)
    await screen.findByText('docs')

    // Switch lock while toggling MCP tool
    const sw = screen.getByRole('switch', { name: 'docs' })
    fireEvent.click(sw)
    expect(sw.getAttribute('aria-busy')).toBe('true')
    await act(async () => finishToggle())

    // Click edit on existing tool -> 保存 disabled until actual change; clean back closes immediately
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    const saveBtn = (await screen.findByRole('button', { name: '保存' })) as HTMLButtonElement
    expect(saveBtn.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /工具列表/ }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(await screen.findByText('docs')).toBeTruthy()

    // Edit name -> 保存 enables and back is guarded
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(await screen.findByLabelText('名称'), { target: { value: 'docs-v2' } })
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: /工具列表/ }))
    const discardDlg = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(discardDlg).getByRole('button', { name: '放弃更改' }))

    // Standardized delete AlertDialog stays open until DELETE resolves
    await screen.findByText('docs')
    fireEvent.click(screen.getByRole('button', { name: '移除' }))
    const delDlg = await screen.findByRole('alertdialog', { name: '要移除「docs」吗？' })
    const delBtn = within(delDlg).getByRole('button', { name: '移除' })
    fireEvent.click(delBtn)
    await waitFor(() => expect(delBtn.getAttribute('aria-busy')).toBe('true'))
    expect(screen.getByRole('alertdialog', { name: '要移除「docs」吗？' })).toBeTruthy()
    await act(async () => finishDelete())
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('requires confirm before removing in BotInstallsView, retries installable errors, and surfaces secret-needs failure', async () => {
    const installedItem = {
      listing: {
        id: 'l1',
        type: 'skill' as const,
        name: 'code-review',
        title: '代码评审',
        description: '自动审查',
        layer: 'team' as const,
        status: 'listed' as const,
        versionId: 'v1',
        revision: 1,
      },
      scope: 'bot' as const,
      enabled: true,
      pinVersionId: null,
      resolvedVersionId: 'v1',
      resolvedRevision: 1,
      banReason: null,
      updatedBy: '王磊',
      updatedAt: '2026-12-01T00:00:00Z',
    }
    let failInstallable = true
    routes['GET /api/bots/b1/installs'] = () => [installedItem]
    routes['GET /api/bots/b1/installable'] = () =>
      failInstallable
        ? new Response(JSON.stringify({ error: 'internal', message: '商店维护中' }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          })
        : []
    routes['GET /api/bots/b1/capabilities'] = () => ({
      connectors: [],
      mcps: [],
      skills: [],
      ready: [],
      groups: [],
      unavailable: [
        {
          source: 'bot',
          sourceLabel: 'Bot',
          pluginId: 'l1',
          name: 'code-review',
          title: '代码评审',
          description: '自动审查',
          blocker: 'needs-secret',
          reasonLabel: '缺密钥',
          reason: '需配置 API Key',
          action: 'fill-secret',
          groupId: 'g9',
          groups: [{ id: 'g9', name: '测试群' }],
          missingSecrets: ['OPENAI_KEY'],
          statusLabel: '待填写',
          ownMachine: true,
        },
      ],
    })
    routes['GET /api/groups/g9/secret-needs'] = () =>
      new Response(JSON.stringify({ error: 'forbidden', message: '无权限读取密钥' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      })
    routes['DELETE /api/bots/b1/installs/l1'] = () => ({ ok: true })

    useToasts.setState({ items: [] })
    render(
      <>
        <BotInstallsView
          botId="b1"
          owner
          filterInstall={() => true}
          filterInstallable={() => true}
          filterInherited={() => false}
          emptyText="空"
          addLabel="添加技能"
          inheritedLabel={(n) => `继承(${n})`}
        />
        <Toaster />
      </>,
    )

    await screen.findByText('代码评审')

    // Picker surfaces installable fetch failure with retry
    fireEvent.click(screen.getByRole('button', { name: '添加技能' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('商店维护中')
    failInstallable = false
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }))
    expect(await screen.findByText('没有可添加的条目')).toBeTruthy()

    // 去填写 fetches secret-needs imperatively and surfaces error toast on failure
    fireEvent.click(screen.getByRole('button', { name: '去填写' }))
    await waitFor(() =>
      expect(useToasts.getState().items.some((x) => String(x.message).includes('无权限读取密钥'))).toBe(true),
    )

    // 移除 confirms via AlertDialog before DELETE
    fireEvent.click(screen.getByRole('button', { name: '移除' }))
    expect(calls.some((c) => c.key === 'DELETE /api/bots/b1/installs/l1')).toBe(false)
    const confirm = await screen.findByRole('alertdialog', { name: '要移除「代码评审」吗？' })
    expect(within(confirm).getByText('移除后该 Bot 下一轮运行起不再使用它。')).toBeTruthy()
    fireEvent.click(within(confirm).getByRole('button', { name: '移除' }))
    await waitFor(() => expect(calls.some((c) => c.key === 'DELETE /api/bots/b1/installs/l1')).toBe(true))
  })

  it('standardizes BotEnginePanel switch title and keeps NewBotDialog open on DM error while showing FeishuAppTag in NextStep', async () => {
    const engineBot = bot({ id: 'b1', agentKind: 'claude', catalog: CATALOG, machineId: 'm1' })
    const codexMbp: MachineDto = {
      ...mbp,
      agents: mbp.agents.map((a) => ({ ...a, available: true })),
    }
    useWorkspace.setState({ machines: [codexMbp], bots: [engineBot], groups: [] })
    const panel = render(
      <BotEnginePanel
        bot={engineBot}
        machine={codexMbp}
        providerView={null}
        providerBlockedReason={null}
        canEdit
        owner
      />,
    )
    fireEvent.click(screen.getByRole('tab', { name: /Codex/ }))
    fireEvent.click(screen.getByRole('option', { name: /自动/ }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByRole('alertdialog', { name: '要切换为 Codex 吗？' })).toBeTruthy()
    panel.unmount()

    // NewBotDialog: POST /groups failure keeps dialog open and NextStep reads /bots/:id/feishu for pending status
    routes['GET /api/bots/owners'] = () => [{ id: 'u1', name: '王磊', machines: [mbp] }]
    routes['POST /api/bots'] = () => bot({ id: 'b_new', name: '新助手' })
    routes['POST /api/bots/b_new/feishu/register'] = () => ({
      id: 'reg1',
      url: 'https://open.feishu.cn/page/register?code=1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      status: 'succeeded',
      error: null,
      configError: null,
      app: {
        appId: 'cli_new',
        status: 'connected',
        error: null,
        configError: null,
        review: 'pending',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    })
    routes['GET /api/bots/b_new/feishu'] = () => ({
      app: {
        appId: 'cli_new',
        status: 'connected',
        error: null,
        configError: null,
        review: 'pending',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    })
    routes['POST /api/groups'] = () =>
      new Response(JSON.stringify({ error: 'internal', message: '创建群失败' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      })

    const onClose = vi.fn()
    render(
      <MemoryRouter>
        <NewBotDialog me={wang} onClose={onClose} />
        <Toaster />
      </MemoryRouter>,
    )
    fireEvent.change(await screen.findByLabelText('名称'), { target: { value: '新助手' } })
    fireEvent.click(screen.getByRole('button', { name: '创建并绑定' }))
    await screen.findByText('新助手 已创建')

    // Trigger Feishu scan -> NextStep renders actual FeishuAppTag ("待审核" / "等待审核") instead of false "已接入飞书"
    fireEvent.click(screen.getByRole('button', { name: '扫码创建飞书机器人' }))
    const scanDlg = await screen.findByRole('dialog', { name: '扫码创建或接入飞书应用' })
    await waitFor(() => expect(screen.queryByText('已接入飞书')).toBeNull())
    expect(await screen.findByText('等待审核')).toBeTruthy()
    fireEvent.click(within(scanDlg).getByRole('button', { name: '完成' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '扫码创建或接入飞书应用' })).toBeNull())

    // Clicking 和它聊一句 when POST /groups fails must NOT close NewBotDialog
    fireEvent.click(screen.getByRole('button', { name: '和它聊一句' }))
    await waitFor(() =>
      expect(useToasts.getState().items.some((x) => String(x.message).includes('创建群失败'))).toBe(true),
    )
    expect(onClose).not.toHaveBeenCalled()
  })
})
