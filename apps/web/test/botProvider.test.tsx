import type {
  AgentCatalog,
  BotDto,
  MachineDto,
  ProviderStoreView,
  ProviderView,
  UserDto,
} from '@gonggong/protocol'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspace } from '../src/app/workspace'
import { botProviderText } from '../src/features/agents/model'
import { BotPage } from '../src/features/bots/BotPage'
import { BotDetail } from '../src/features/bots/BotSettings'
import { mockApi } from './mockApi'

const me: UserDto = {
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

const OFFICIAL: AgentCatalog = {
  current: 'sonnet',
  efforts: [],
  effort: null,
  models: [{ value: 'sonnet', name: 'Sonnet', efforts: [], effort: null }],
}
const level = (value: string) => ({ value, name: value })
const KIMI: AgentCatalog = {
  current: 'kimi-for-coding',
  efforts: [],
  effort: null,
  models: [
    { value: 'kimi-for-coding', name: 'kimi-for-coding', efforts: [], effort: null },
    { value: 'kimi-k2', name: 'kimi-k2', efforts: ['low', 'high'].map(level), effort: 'low' },
  ],
}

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
      path: '/c',
      minVersion: null,
      catalog: OFFICIAL,
      latest: null,
      managed: false,
      upgradeCommand: null,
      installCommand: null,
    },
  ],
  daemonVersion: '0.9.0',
  features: ['tools', 'providers', 'agentSettings', 'protocolProviders'],
  lastSeenAt: null,
  hostname: 'wanglei-mbp',
  system: null,
  boundAt: '2026-09-01T00:00:00Z',
  createdAt: '2026-09-01T00:00:00Z',
}

const bot = (o: Partial<BotDto> = {}): BotDto => ({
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
  groupCount: 1,
  defaultWorkspace: null,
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
  approval: 'ask',
  allowlist: [],
  alwaysAllow: [],
  aiReview: false,
  model: null,
  effort: null,
  catalog: OFFICIAL,
  ...o,
})

const provider = (
  id: string,
  name: string,
  protocol: 'anthropic' | 'openai' = 'anthropic',
  o: Partial<ProviderView['endpoints'][number]> = {},
): ProviderView => ({
  id,
  name,
  presetId: null,
  revision: 1,
  apiKey: '****abcd',
  proxy: null,
  source: null,
  endpoints: [
    {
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
      modelOptions: [],
      ...o,
    },
  ],
})

const VIEW: ProviderStoreView = {
  official: {},
  machine: { claude: { provider: 'p1', model: 'kimi-k2' } },
  bots: {},
  providers: [
    provider('p1', 'Kimi', 'anthropic', { modelOptions: ['kimi-for-coding', 'kimi-k2'] }),
    provider('p2', 'GLM', 'anthropic', { model: 'glm-4.6' }),
    provider('p3', 'Codex 中转', 'openai'),
  ],
  sessions: [],
  agentSettings: {},
  cli: {},
}

beforeEach(() => {
  useWorkspace.setState({ machines: [mbp], groups: [], bots: [] })
})
afterEach(() => vi.unstubAllGlobals())

/** Renders the settings on the engine or advanced drill-down panel. */
const renderDetail = (b: BotDto = bot(), user: UserDto = me, tab: 'run' | 'advanced' = 'run') =>
  render(
    <MemoryRouter>
      <BotDetail bot={b} me={user} users={[]} tab={tab} />
    </MemoryRouter>,
  )

describe('bot provider and model (BotEnginePanel)', () => {
  it('hides provider plumbing behind 供应商与刷新 disclosure and disables incompatible protocol providers', async () => {
    mockApi({
      'GET /machines/m1/providers': VIEW,
      'GET /bots/b1/catalog': { catalog: KIMI },
    })
    renderDetail()
    expect(await screen.findByRole('option', { name: /kimi-k2/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /供应商与刷新/ }))
    const select = await screen.findByRole('button', { name: '供应商' })
    await waitFor(() => expect(select.textContent).toContain('使用电脑默认'))
    fireEvent.click(select)
    const codex = screen.getAllByRole('menuitemcheckbox').at(-1) as HTMLElement
    expect(codex.getAttribute('aria-disabled')).toBe('true')
    expect(codex.textContent).toContain('该供应商只提供 OpenAI 兼容 接口，Claude Code 需要 Anthropic 兼容')
  })

  it('overrides provider, model and effort atomically in one PATCH on 保存', async () => {
    const calls = mockApi({
      'GET /machines/m1/providers': { ...VIEW, machine: {} },
      'GET /bots/b1/catalog': { catalog: OFFICIAL },
      'GET /machines/m1/catalog?agent=claude&provider=p1': { catalog: KIMI },
      'PATCH /bots/b1': bot({ model: 'kimi-k2', effort: 'high' }),
    })
    renderDetail()
    const save = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /供应商与刷新/ }))
    fireEvent.click(await screen.findByRole('button', { name: '供应商' }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Kimi' }))

    fireEvent.click(await screen.findByRole('option', { name: /kimi-k2/ }))
    fireEvent.click(await screen.findByRole('radio', { name: '高' }))
    fireEvent.click(save)

    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
    expect(calls.find((c) => c.method === 'PATCH')).toEqual({
      method: 'PATCH',
      path: '/bots/b1',
      body: { provider: 'p1', model: 'kimi-k2', effort: 'high' },
    })
  })

  it('changes only the model of its own provider without confirmation', async () => {
    const view = {
      ...VIEW,
      bots: { b1: 'p1' },
      sessions: [{ groupId: 'g1', botId: 'b1', agent: 'claude' as const, provider: 'p1' }],
    }
    const calls = mockApi({
      'GET /machines/m1/providers': view,
      'GET /bots/b1/catalog': { catalog: KIMI },
      'PATCH /bots/b1': bot({ model: 'kimi-for-coding' }),
    })
    renderDetail(bot({ model: 'kimi-k2' }))
    fireEvent.click(await screen.findByRole('option', { name: 'kimi-for-coding' }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ model: 'kimi-for-coding' }),
    )
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('shows offline reason inside 供应商与刷新 and skips /providers when offline', async () => {
    const calls = mockApi({})
    useWorkspace.setState({ machines: [{ ...mbp, online: false }] })
    renderDetail()
    fireEvent.click(screen.getByRole('button', { name: /供应商与刷新/ }))
    expect(screen.getByText(/电脑离线/)).toBeTruthy()
    expect(calls.some((c) => c.path.includes('/providers'))).toBe(false)
  })

  it('shows non-owner reason inside 供应商与刷新 for sysadmin', () => {
    mockApi({})
    renderDetail(bot(), { ...me, id: 'u9', role: 'sysadmin' })
    fireEvent.click(screen.getByRole('button', { name: /供应商与刷新/ }))
    expect(screen.getByText('只有 Bot 主人可以设置其供应商')).toBeTruthy()
  })

  it("offers a sysadmin the models of the bot's provider though they cannot set it", async () => {
    mockApi({ 'GET /bots/b1/catalog': { catalog: KIMI } })
    renderDetail(bot(), { ...me, id: 'u9', role: 'sysadmin' })
    expect(await screen.findByRole('option', { name: /kimi-k2/ })).toBeTruthy()
  })

  it('resets effort to null when switching to a model that does not support it', async () => {
    const richKimi: AgentCatalog = {
      current: 'kimi-for-coding',
      efforts: [],
      effort: null,
      models: [
        { value: 'kimi-for-coding', name: 'kimi-for-coding', efforts: [], effort: null },
        { value: 'kimi-k2', name: 'kimi-k2', efforts: ['low', 'high', 'max'].map(level), effort: 'low' },
        { value: 'kimi-fast', name: 'kimi-fast', efforts: ['low', 'high'].map(level), effort: 'low' },
      ],
    }
    const view: ProviderStoreView = {
      ...VIEW,
      bots: { b1: 'p1' },
      providers: [
        provider('p1', 'Kimi', 'anthropic', { modelOptions: ['kimi-for-coding', 'kimi-k2', 'kimi-fast'] }),
      ],
    }
    const calls = mockApi({
      'GET /machines/m1/providers': view,
      'GET /bots/b1/catalog': { catalog: richKimi },
      'PATCH /bots/b1': bot({ model: 'kimi-for-coding', effort: null }),
    })
    renderDetail(bot({ model: 'kimi-k2', effort: 'max' }))
    expect(await screen.findByRole('radio', { name: '最高' })).toBeTruthy()

    // Switch to a model with no efforts -> effort resets to null and saves as null.
    fireEvent.click(screen.getByRole('option', { name: 'kimi-for-coding' }))
    expect(screen.queryByRole('radiogroup', { name: '推理强度' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
        model: 'kimi-for-coding',
        effort: null,
      }),
    )
  })
})

describe('botProviderText and BotPage provider row', () => {
  it('formats own provider, custom model and machine default in Chinese', () => {
    const withOwn: ProviderStoreView = { ...VIEW, bots: { b1: 'p1' } }
    expect(botProviderText(withOwn, { id: 'b1', agentKind: 'claude', model: 'kimi-k2' })).toBe(
      'Kimi / kimi-k2',
    )
    expect(botProviderText(withOwn, { id: 'b1', agentKind: 'claude', model: null })).toBe('Kimi')
    expect(botProviderText(VIEW, { id: 'b1', agentKind: 'claude', model: 'kimi-for-coding' })).toBe(
      '使用电脑默认（Kimi / kimi-for-coding）',
    )
    expect(botProviderText(VIEW, { id: 'b1', agentKind: 'claude', model: null })).toBe(
      '使用电脑默认（Kimi / kimi-k2）',
    )
    expect(botProviderText(VIEW, { id: 'b1', agentKind: 'gemini', model: null })).toBe(
      '使用电脑默认（官方登录）',
    )
  })

  it('formats botProviderText in English without Chinese parentheses', async () => {
    localStorage.setItem('gg.locale', 'en')
    vi.resetModules()
    try {
      const { botProviderText: enBotProviderText } = await import('../src/features/agents/model')
      const withOwn: ProviderStoreView = { ...VIEW, bots: { b1: 'p1' } }
      expect(enBotProviderText(withOwn, { id: 'b1', agentKind: 'claude', model: 'kimi-k2' })).toBe(
        'Kimi / kimi-k2',
      )
      expect(enBotProviderText(VIEW, { id: 'b1', agentKind: 'claude', model: null })).toBe(
        'Computer default (Kimi / kimi-k2)',
      )
      expect(enBotProviderText(VIEW, { id: 'b1', agentKind: 'claude', model: 'kimi-for-coding' })).toBe(
        'Computer default (Kimi / kimi-for-coding)',
      )
      expect(enBotProviderText(VIEW, { id: 'b1', agentKind: 'gemini', model: null })).toBe(
        'Computer default (Official login)',
      )
    } finally {
      localStorage.setItem('gg.locale', 'zh')
      vi.resetModules()
    }
  })

  it('shows engine summary on BotPage and skips /providers for a non-owner sysadmin', async () => {
    const calls = mockApi({
      'GET /bots/b1/activity': [],
      'GET /users': [],
      'GET /usage': [],
      'GET /usage/daily': [],
      'GET /bots/b1/feishu': null,
      'GET /machines/m1/providers': VIEW,
    })
    const { rerender } = render(
      <MemoryRouter>
        <BotPage bot={bot({ model: null })} me={me} onSettings={() => {}} />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Claude Code · 自动')).toBeTruthy()
    expect(calls.some((c) => c.path.includes('/providers'))).toBe(true)

    mockApi({
      'GET /bots/b1/activity': [],
      'GET /users': [],
      'GET /usage': [],
      'GET /usage/daily': [],
      'GET /bots/b1/feishu': null,
      'GET /machines/m1/providers': { ...VIEW, bots: { b1: 'p1' } },
    })
    rerender(
      <MemoryRouter>
        <BotPage key="own" bot={bot({ model: 'kimi-for-coding' })} me={me} onSettings={() => {}} />
      </MemoryRouter>,
    )
    expect(await screen.findByText('Claude Code · kimi-for-coding')).toBeTruthy()

    const adminCalls = mockApi({
      'GET /bots/b1/activity': [],
      'GET /users': [],
      'GET /usage': [],
      'GET /usage/daily': [],
      'GET /bots/b1/feishu': null,
    })
    rerender(
      <MemoryRouter>
        <BotPage
          key="admin"
          bot={bot({ model: 'sonnet' })}
          me={{ ...me, id: 'u9', role: 'sysadmin' }}
          onSettings={() => {}}
        />
      </MemoryRouter>,
    )
    await waitFor(() => expect(adminCalls.some((c) => c.path.includes('/bots/b1/feishu'))).toBe(true))
    expect(adminCalls.some((c) => c.path.includes('/providers'))).toBe(false)
  })
})

describe('bot agent settings', () => {
  const view = { ...VIEW, agentSettings: { claude: { values: { thinking: 'true' }, inheritCli: true } } }

  it('follows the machine until overridden, and saves the overrides', async () => {
    const calls = mockApi({
      'GET /machines/m1/providers': view,
      'GET /bots/b1/catalog': { catalog: KIMI },
      'PATCH /bots/b1': bot(),
    })
    renderDetail(bot(), me, 'advanced')
    const thinking = await screen.findByRole('button', { name: '扩展思考' })
    await waitFor(() => expect(thinking.textContent).toContain('跟随电脑设置（当前：开）'))
    fireEvent.click(thinking)
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: '关' }))
    fireEvent.click(screen.getByRole('button', { name: '提交署名' }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: '不署名' }))
    fireEvent.change(screen.getByRole('textbox', { name: '语言' }), { target: { value: 'english' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
        agentSettings: { thinking: 'false', attribution: 'none', language: 'english' },
      }),
    )
  })

  it('goes back to following the machine', async () => {
    const calls = mockApi({
      'GET /machines/m1/providers': view,
      'GET /bots/b1/catalog': { catalog: KIMI },
      'PATCH /bots/b1': bot(),
    })
    renderDetail(bot({ agentSettings: { thinking: 'false' } }), me, 'advanced')
    const thinking = await screen.findByRole('button', { name: '扩展思考' })
    expect(thinking.textContent).toBe('关')
    fireEvent.click(thinking)
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /跟随电脑设置/ }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ agentSettings: {} }))
  })

  it('caps the language override and warns when the daemon cannot apply overrides', async () => {
    mockApi({ 'GET /machines/m1/providers': view, 'GET /bots/b1/catalog': { catalog: KIMI } })
    useWorkspace.setState({ machines: [{ ...mbp, features: ['tools', 'providers', 'protocolProviders'] }] })
    renderDetail(bot(), me, 'advanced')
    const language = await screen.findByRole('textbox', { name: '语言' })
    expect(language.getAttribute('maxlength')).toBe('64')
    expect(screen.getByText('这台电脑的共工客户端版本过旧，覆盖不会生效')).toBeTruthy()
  })

  it('does not warn on a daemon that applies the overrides', async () => {
    mockApi({ 'GET /machines/m1/providers': view, 'GET /bots/b1/catalog': { catalog: KIMI } })
    renderDetail(bot(), me, 'advanced')
    await screen.findByRole('textbox', { name: '语言' })
    expect(screen.queryByText('这台电脑的共工客户端版本过旧，覆盖不会生效')).toBeNull()
  })

  it("shows the overrides read-only to anyone but the bot's owner", () => {
    mockApi({})
    renderDetail(
      bot({ agentSettings: { thinking: 'false' } }),
      { ...me, id: 'u9', role: 'sysadmin' },
      'advanced',
    )
    expect(screen.queryByRole('button', { name: '扩展思考' })).toBeNull()
    expect(screen.getByText('只有 Bot 主人可以修改 Agent 设置')).toBeTruthy()
    expect(screen.getByText('语言：跟随电脑设置 · 扩展思考：关 · 提交署名：跟随电脑设置')).toBeTruthy()
  })
})
