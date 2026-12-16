import type {
  BotCapabilitiesDto,
  BotDto,
  BotMemoriesDto,
  BotMemoryDetailDto,
  BotOwnerDto,
  InstallDto,
  MachineDto,
  McpServerDto,
  UserDto,
} from '@gonggong/protocol'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspace } from '../src/app/workspace'
import { BotPage } from '../src/features/bots/BotPage'
import { BotDetail } from '../src/features/bots/BotSettings'
import { NewBotDialog } from '../src/features/bots/NewBotDialog'
import { BotMemoryPanel } from '../src/features/bots/panels/BotMemoryPanel'
import { BotSchedulePanel } from '../src/features/bots/panels/BotSchedulePanel'
import { BotSkillsPanel } from '../src/features/bots/panels/BotSkillsPanel'
import { BotToolsPanel } from '../src/features/bots/panels/BotToolsPanel'
import { realtime } from '../src/lib/realtime'
import { browserTimeZone } from '../src/lib/time'

const me: UserDto = {
  id: 'u1',
  name: '王磊',
  account: 'wanglei',
  email: 'wanglei@example.com',
  role: 'member',
  avatar: null,
  mustChangePassword: false,
  disabled: false,
  gitProtocol: 'auto',
}

const EFFORTS = [
  { value: 'low', name: 'Low' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
]

const CATALOG = {
  models: [
    { value: 'claude-sonnet-4-5', name: 'Sonnet 4.5', efforts: EFFORTS, effort: 'medium' },
    { value: 'claude-opus-4-1', name: 'Opus 4.1', efforts: EFFORTS, effort: 'medium' },
  ],
  current: 'claude-sonnet-4-5',
  efforts: EFFORTS,
  effort: 'medium',
}

const makeMachine = (o: Partial<MachineDto> = {}): MachineDto => ({
  id: 'm1',
  name: 'wanglei-mbp',
  hostname: 'wanglei-mbp',
  ownerId: 'u1',
  os: 'macos',
  arch: 'arm64',
  system: null,
  online: true,
  agents: [
    {
      kind: 'claude',
      available: true,
      version: '2.1.0',
      minVersion: '2.0.0',
      path: '/usr/local/bin/claude',
      catalog: CATALOG,
      latest: null,
      managed: false,
      upgradeCommand: null,
      installCommand: null,
    },
  ],
  daemonVersion: '1.0.0',
  boundAt: '2026-01-01T00:00:00Z',
  createdAt: '2026-01-01T00:00:00Z',
  lastSeenAt: '2026-12-08T00:00:00Z',
  features: ['providers', 'reprobe', 'agentSettings', 'approvalGates', 'builtinReview'],
  ...o,
})

const makeBot = (o: Partial<BotDto> = {}): BotDto => ({
  id: 'b1',
  teamId: 't1',
  name: '架构助手',
  ownerId: 'u1',
  ownerName: '王磊',
  agentKind: 'claude',
  avatar: 'role-gong',
  followAgent: true,
  avatarUrl: null,
  machineId: 'm1',
  machineName: 'wanglei-mbp',
  binding: 'bound',
  presence: 'online',
  systemPrompt: '专注后端架构与代码评审',
  tier: 'workspace',
  triggerScope: 'self',
  triggerList: [],
  access: { trusted: 'ask', others: 'ask' },
  concurrency: 2,
  createdBy: 'u1',
  agentVersion: '2.1.0',
  agentMinVersion: '2.0.0',
  groupCount: 1,
  defaultWorkspace: null,
  model: 'claude-sonnet-4-5',
  effort: 'medium',
  catalog: CATALOG,
  approval: 'ask',
  allowlist: [],
  alwaysAllow: [],
  aiReview: false,
  gitName: null,
  gitEmail: null,
  gitDefaultEmail: 'bot@gonggong.local',
  agentSettings: {},
  sharedWith: [],
  memoryMaintenanceEnabled: false,
  memoryMaintenanceCron: '0 3 * * *',
  memoryMaintenanceTz: 'Asia/Shanghai',
  inactivityDays: 5,
  memoryCount: 2,
  connectorCount: 1,
  mcpCount: 1,
  skillCount: 3,
  ...o,
})

type RouteHandler = (method: string, path: string, body: unknown) => unknown

const EMPTY_PROVIDERS = { providers: [], machine: {}, official: {}, bots: {}, agentSettings: {} }

function mockFetch(handler: RouteHandler) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = (init?.method ?? 'GET').toUpperCase()
    const path = url.replace(/^https?:\/\/[^/]+/, '')
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const res = handler(method, path, body)
    if (res === null) return new Response(null, { status: 204 })
    return new Response(JSON.stringify(res), {
      status: method === 'POST' ? 201 : 200,
      headers: { 'content-type': 'application/json' },
    })
  })
}

beforeEach(() => {
  useWorkspace.setState({ machines: [makeMachine()], bots: [makeBot()], groups: [], botStates: {} })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('BotSettings grouped IA & drill-down', () => {
  it('renders inset-grouped sections, auto-saves inline memory maintenance switch, and drills into Soul panel', async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = []
    mockFetch((method, path, body) => {
      calls.push({ method, path, body })
      if (path.endsWith('/feishu')) return { app: null }
      if (path.endsWith('/providers')) return EMPTY_PROVIDERS
      if (method === 'PATCH' && path === '/api/bots/b1') {
        const patch = body as Partial<BotDto>
        return makeBot(patch)
      }
      return []
    })

    render(
      <MemoryRouter>
        <BotDetail bot={makeBot()} me={me} users={[]} plain />
      </MemoryRouter>,
    )

    // All sections & summaries visible
    expect(screen.getByText('计划')).toBeTruthy()
    expect(screen.getByText('事项')).toBeTruthy()
    expect(screen.getByText('灵魂与记忆')).toBeTruthy()
    expect(screen.getByText('访问权限')).toBeTruthy()
    expect(screen.getByText('运行与高级')).toBeTruthy()
    expect(screen.getByText('2 个文件')).toBeTruthy()
    expect(screen.getByText('3 个')).toBeTruthy()
    expect(screen.getByText('仅你')).toBeTruthy()

    // Toggle inline memory maintenance switch -> auto-saves PATCH /api/bots/b1
    const toggle = screen.getByRole('switch', { name: '记忆维护' })
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === 'PATCH' &&
            c.path === '/api/bots/b1' &&
            (c.body as { memoryMaintenanceEnabled?: boolean }).memoryMaintenanceEnabled === true,
        ),
      ).toBe(true)
    })

    // Drill into Soul panel (live TipTap MarkdownEditor + source toggle) and save updated systemPrompt
    fireEvent.click(screen.getByRole('button', { name: /灵魂/ }))
    expect(screen.getByRole('toolbar', { name: '格式工具栏' })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: '源码' }))
    const editor = screen.getByLabelText('灵魂')
    fireEvent.change(editor, { target: { value: '新的灵魂设定' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === 'PATCH' &&
            c.path === '/api/bots/b1' &&
            (c.body as { systemPrompt?: string }).systemPrompt === '新的灵魂设定',
        ),
      ).toBe(true)
    })
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true),
    )

    // Navigate back to grouped list
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(screen.getByText('删除 Bot')).toBeTruthy()
  })

  it('maps legacy BotTab prop directly to the corresponding drill-down panel', () => {
    mockFetch(() => ({ app: null, providers: [], defaults: {}, bots: {}, agentSettings: {} }))
    render(
      <MemoryRouter>
        <BotDetail bot={makeBot()} me={me} users={[]} tab="access" plain />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { name: '谁可以提问' })).toBeTruthy()
  })

  it('renders macOS System Settings split layout on desktop when layout="split"', () => {
    const origMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('960px'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    try {
      mockFetch(() => ({ app: null, providers: [], machine: {}, bots: {}, agentSettings: {} }))
      render(
        <MemoryRouter>
          <BotDetail bot={makeBot()} me={me} users={[]} plain layout="split" />
        </MemoryRouter>,
      )
      expect(screen.getByRole('navigation', { name: 'Bot 设置导航' })).toBeTruthy()
      expect(screen.getByRole('heading', { name: '模型' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /灵魂/ }))
      expect(screen.getByRole('heading', { name: '灵魂' })).toBeTruthy()
    } finally {
      window.matchMedia = origMatchMedia
    }
  })
})

describe('BotMemoryPanel', () => {
  it('lists memories and creates a new memory entry', async () => {
    const entries: BotMemoriesDto['entries'] = [
      {
        id: 'mem1',
        title: '代码规范',
        excerpt: '始终使用 TypeScript 严格模式',
        tags: [],
        pinned: true,
        version: 1,
        updatedBy: null,
        updatedAt: '2026-12-08T00:00:00Z',
      },
    ]
    mockFetch((method, path, body) => {
      if (method === 'GET' && path.startsWith('/api/bots/b1/memories')) {
        return { entries, canManage: true } satisfies BotMemoriesDto
      }
      if (method === 'POST' && path === '/api/bots/b1/memories') {
        const req = body as { title: string; body: string; pinned?: boolean }
        const created: BotMemoryDetailDto = {
          id: 'mem2',
          title: req.title,
          body: req.body,
          tags: [],
          pinned: !!req.pinned,
          version: 1,
          updatedBy: null,
          updatedAt: '2026-12-08T01:00:00Z',
        }
        entries.push({ ...created, excerpt: req.body })
        return created
      }
      return []
    })

    render(<BotMemoryPanel botId="b1" canEdit />)
    expect(await screen.findByText('代码规范')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '新建记忆' }))
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '部署偏好' } })
    fireEvent.click(screen.getByRole('radio', { name: '源码' }))
    fireEvent.change(screen.getByLabelText('内容'), { target: { value: '优先灰度发布' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    expect(await screen.findByText('部署偏好')).toBeTruthy()
  })
})

describe('BotToolsPanel & BotSkillsPanel', () => {
  it('lists and creates bot-owned MCP servers', async () => {
    const servers: McpServerDto[] = []
    mockFetch((method, path, body) => {
      if (method === 'GET' && path === '/api/bots/b1/mcp') return servers
      if (method === 'POST' && path === '/api/bots/b1/mcp') {
        const req = body as { enabled: boolean; config: McpServerDto['config'] }
        const created: McpServerDto = {
          id: 'mcp1',
          enabled: req.enabled,
          config: req.config,
          updatedAt: '2026-12-08T00:00:00Z',
        }
        servers.push(created)
        return created
      }
      return []
    })

    render(<BotToolsPanel botId="b1" owner />)
    expect(await screen.findByText('尚未添加 Bot 专属工具')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '添加工具' }))
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: 'github' } })
    fireEvent.change(screen.getByLabelText('命令'), { target: { value: 'npx' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    expect(await screen.findByText('github')).toBeTruthy()
  })

  it('shows bot-owned skills and collapsed inherited skills', async () => {
    const installs: InstallDto[] = [
      {
        listing: {
          id: 'l1',
          type: 'skill',
          name: 'code-review',
          title: '代码评审技能',
          description: '自动检查 PR',
          layer: 'team',
          status: 'listed',
          versionId: 'v1',
          revision: 1,
          icon: null,
          category: null,
        },
        scope: 'bot',
        enabled: true,
        pinVersionId: null,
        resolvedVersionId: 'v1',
        resolvedRevision: 1,
        banReason: null,
        updatedBy: 'u1',
        updatedAt: '2026-12-08T00:00:00Z',
      },
    ]
    const caps: BotCapabilitiesDto = {
      botId: 'b1',
      groupId: null,
      groups: [],
      pluginsEnabled: true,
      ready: [
        {
          pluginId: 'p2',
          name: 'team-docs',
          title: '团队文档技能',
          description: '检索团队文档',
          type: 'skill',
          icon: null,
          versionId: 'v2',
          scene: 'tools',
          capabilities: ['do'],
          source: 'team',
          sourceLabel: '团队默认',
          statusLabel: '已就绪',
          createsArtifacts: false,
          chatCommand: null,
          groups: [],
          groupId: null,
          blocker: null,
          reasonLabel: null,
          reason: null,
          action: 'none',
          missingSecrets: [],
          ownMachine: true,
          machineId: 'm1',
          machineName: 'wanglei-mbp',
          machineOwnerName: '王磊',
          minDaemon: null,
          daemonVersion: '1.0.0',
        },
      ],
      unavailable: [],
    }
    mockFetch((_method, path) => {
      if (path === '/api/bots/b1/installs') return installs
      if (path === '/api/bots/b1/installable') return []
      if (path === '/api/bots/b1/capabilities') return caps
      return []
    })

    render(<BotSkillsPanel botId="b1" owner />)
    expect(await screen.findByText('代码评审技能')).toBeTruthy()
    expect(screen.getByText('继承的技能（1）')).toBeTruthy()
  })
})

describe('BotPage & NewBotDialog', () => {
  it('embeds unified BotDetail settings on BotPage and toggles to Activity & Usage with UsageWorkspace', async () => {
    const paths: string[] = []
    mockFetch((_method, path) => {
      paths.push(path)
      if (path.endsWith('/feishu')) return { app: null }
      if (path.endsWith('/providers')) return EMPTY_PROVIDERS
      if (path.startsWith('/api/usage/facets')) {
        return {
          agentKinds: [],
          models: [],
          providers: [],
          bots: [{ value: 'b1', label: '架构助手' }],
          users: [],
          groups: [],
          capabilities: {
            hasInputOutput: false,
            hasCost: false,
            hasCache: false,
            hasProvider: false,
            hasModels: false,
            hasTools: false,
            hasPlugins: false,
            retentionDays: 30,
          },
        }
      }
      if (path.startsWith('/api/usage/overview')) {
        return {
          kpi: {
            totalRuns: 0,
            completedRuns: 0,
            failedRuns: 0,
            cancelledRuns: 0,
            liveRuns: 0,
            totalTokens: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            totalCostUsd: 0,
            costReportedRuns: 0,
            avgDurationMs: 0,
            p95DurationMs: 0,
            activeUsers: 0,
            activeBots: 0,
            activeGroups: 0,
            deltas: {},
          },
          capabilities: {
            hasInputOutput: false,
            hasCost: false,
            hasCache: false,
            hasProvider: false,
            hasModels: false,
            hasTools: false,
            hasPlugins: false,
            retentionDays: 30,
          },
          pricing: null,
        }
      }
      if (path.startsWith('/api/usage/timeseries')) return { buckets: [], series: [] }
      if (path.startsWith('/api/usage/breakdown')) return { rows: [], total: 0 }
      if (path.startsWith('/api/usage/heatmap')) return { cells: [], max: 0 }
      return []
    })

    render(
      <MemoryRouter>
        <BotPage bot={makeBot()} me={me} />
      </MemoryRouter>,
    )

    expect(screen.getByText('灵魂与记忆')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: '动态与用量' }))
    expect(await screen.findByText('正在工作')).toBeTruthy()
    expect(await screen.findByTestId('usage-workspace')).toBeTruthy()
    await waitFor(() => {
      expect(paths.some((p) => p.startsWith('/api/usage/overview') && p.includes('botId=b1'))).toBe(true)
    })
  })

  it('collapses 工作位置 to first 5 groups when the bot is in more than 5 groups and expands on demand', async () => {
    const manyPlaces = Array.from({ length: 7 }, (_, i) => ({
      groupId: `g${i + 1}`,
      groupName: `研发群 ${i + 1}`,
      groupKind: 'group',
      workspacePath: `/Users/wang/repo-${i + 1}`,
      dirs: [],
      run: null,
      lastRunAt: null,
    }))
    mockFetch((_method, path) => {
      if (path === '/api/bots/b1/activity') return manyPlaces
      if (path.endsWith('/feishu')) return { app: null }
      if (path.endsWith('/providers')) return EMPTY_PROVIDERS
      if (path.startsWith('/api/usage/facets')) {
        return {
          agentKinds: [],
          models: [],
          providers: [],
          bots: [{ value: 'b1', label: '架构助手' }],
          users: [],
          groups: [],
          capabilities: {
            hasInputOutput: false,
            hasCost: false,
            hasCache: false,
            hasProvider: false,
            hasModels: false,
            hasTools: false,
            hasPlugins: false,
            retentionDays: 30,
          },
        }
      }
      if (path.startsWith('/api/usage/overview')) {
        return {
          kpi: {
            totalRuns: 0,
            completedRuns: 0,
            failedRuns: 0,
            cancelledRuns: 0,
            liveRuns: 0,
            totalTokens: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            totalCostUsd: 0,
            costReportedRuns: 0,
            avgDurationMs: 0,
            p95DurationMs: 0,
            activeUsers: 0,
            activeBots: 0,
            activeGroups: 0,
            deltas: {},
          },
          capabilities: {
            hasInputOutput: false,
            hasCost: false,
            hasCache: false,
            hasProvider: false,
            hasModels: false,
            hasTools: false,
            hasPlugins: false,
            retentionDays: 30,
          },
          pricing: null,
        }
      }
      if (path.startsWith('/api/usage/timeseries')) return { buckets: [], series: [] }
      if (path.startsWith('/api/usage/breakdown')) return { items: [], totalItems: 0 }
      return []
    })

    render(
      <MemoryRouter>
        <BotPage bot={makeBot()} me={me} />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('radio', { name: '动态与用量' }))
    const list = await screen.findByRole('list', { name: '工作位置' })
    expect(within(list).getByText('研发群 1')).toBeTruthy()
    expect(within(list).getByText('研发群 5')).toBeTruthy()
    expect(within(list).queryByText('研发群 6')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '展开全部 7 个群' }))
    expect(within(list).getByText('研发群 7')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '收起' }))
    expect(within(list).queryByText('研发群 6')).toBeNull()
  })

  it('uses BotEngineTrigger in NewBotDialog and collapses single machine to summary row', async () => {
    const owners: BotOwnerDto[] = [{ id: 'u1', name: '王磊', machines: [makeMachine()] }]
    mockFetch((_method, path) => {
      if (path === '/api/bots/owners') return owners
      if (path.endsWith('/providers')) return EMPTY_PROVIDERS
      if (path.includes('/catalog')) return { catalog: CATALOG }
      return []
    })

    render(
      <MemoryRouter>
        <NewBotDialog me={me} onClose={() => {}} />
      </MemoryRouter>,
    )

    expect(await screen.findByText('wanglei-mbp')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Claude Code · 自动/ })).toBeTruthy()
  })

  it('guards BotDetail split navigation, drill-down back, FeishuAppForm, and BotPage mode switch with DiscardChangesDialog', async () => {
    mockFetch((_method, path) => {
      if (path.endsWith('/feishu')) return { app: null }
      if (path.endsWith('/providers')) return EMPTY_PROVIDERS
      if (path.includes('/usage/facets')) {
        return {
          models: [],
          providers: [],
          agentKinds: [],
          bots: [],
          users: [],
          groups: [],
          capabilities: {
            hasInputOutput: false,
            hasCost: false,
            hasCache: false,
            hasProvider: false,
            hasModels: false,
            hasTools: false,
            hasPlugins: false,
            retentionDays: 30,
          },
        }
      }
      if (path.includes('/usage/overview')) {
        return {
          range: { from: '2026-12-01', to: '2026-12-08', bucket: 'day' },
          kpi: {
            totalRuns: 0,
            completedRuns: 0,
            failedRuns: 0,
            canceledRuns: 0,
            slowRuns: 0,
            totalTokens: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            tokenReportedRuns: 0,
            totalCostUsd: 0,
            costReportedRuns: 0,
            totalDurationMs: 0,
            avgDurationMs: null,
            p95DurationMs: null,
            activeBots: 0,
            activeGroups: 0,
          },
          capabilities: {
            hasInputOutput: false,
            hasCost: false,
            hasCache: false,
            hasProvider: false,
            hasModels: false,
            hasTools: false,
            hasPlugins: false,
            retentionDays: 30,
          },
          pricing: null,
        }
      }
      if (path.startsWith('/api/usage/timeseries')) return { buckets: [], series: [] }
      if (path.startsWith('/api/usage/breakdown')) return { items: [], totalItems: 0 }
      return []
    })

    const origMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('960px'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    try {
      const { container, unmount } = render(
        <MemoryRouter>
          <BotPage bot={makeBot()} me={me} />
        </MemoryRouter>,
      )

      // Switch to Feishu panel in split layout and dirty App ID
      fireEvent.click(container.querySelector('.bot-settings-row--feishu')!)
      const appIdInput = await screen.findByLabelText('App ID')
      fireEvent.change(appIdInput, { target: { value: 'cli_draft' } })

      // Split nav switch triggers DiscardChangesDialog; 继续编辑 preserves draft
      fireEvent.click(container.querySelector('.bot-settings-row--identity')!)
      const dlg1 = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
      fireEvent.click(within(dlg1).getByRole('button', { name: '继续编辑' }))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
      expect((screen.getByLabelText('App ID') as HTMLInputElement).value).toBe('cli_draft')

      // Mode toggle triggers DiscardChangesDialog; 放弃更改 allows switching
      fireEvent.click(screen.getByRole('radio', { name: '动态与用量' }))
      const dlg2 = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
      fireEvent.click(within(dlg2).getByRole('button', { name: '放弃更改' }))
      await screen.findByText('正在工作')
      unmount()

      // Drill-down back button is also guarded when dirty
      const drill = render(
        <MemoryRouter>
          <BotDetail bot={makeBot()} me={me} users={[]} plain layout="drilldown" />
        </MemoryRouter>,
      )
      fireEvent.click(
        drill.container.querySelector(
          '.bot-settings-row--identity .ui-group__main, button.bot-settings-row--identity',
        )!,
      )
      fireEvent.change(await screen.findByLabelText('名称'), { target: { value: '改名草稿' } })
      fireEvent.click(screen.getByRole('button', { name: '返回' }))
      const dlg3 = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
      fireEvent.click(within(dlg3).getByRole('button', { name: '放弃更改' }))
      expect(await screen.findByText('灵魂与记忆')).toBeTruthy()
    } finally {
      window.matchMedia = origMatchMedia
    }
  })

  it('shows Spinner while loading activity places, surfaces error Alert with retry, and keeps loaded places on background refresh failure', async () => {
    let resolveNext!: (res: Response) => void
    let activityCalls = 0
    const subs: Array<(e: unknown) => void> = []
    vi.spyOn(realtime, 'subscribe').mockImplementation((fn) => {
      subs.push(fn as (e: unknown) => void)
      return () => {}
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const path = url.replace(/^https?:\/\/[^/]+/, '')
      if (path === '/api/bots/b1/activity') {
        activityCalls++
        return new Promise<Response>((r) => {
          resolveNext = r
        })
      }
      if (path.endsWith('/feishu')) return Promise.resolve(new Response(JSON.stringify({ app: null })))
      if (path.endsWith('/providers')) return Promise.resolve(new Response(JSON.stringify(EMPTY_PROVIDERS)))
      if (path.includes('/usage/facets')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              models: [],
              providers: [],
              agentKinds: [],
              bots: [],
              users: [],
              groups: [],
              capabilities: {
                hasInputOutput: false,
                hasCost: false,
                hasCache: false,
                hasProvider: false,
                hasModels: false,
                hasTools: false,
                hasPlugins: false,
                retentionDays: 30,
              },
            }),
          ),
        )
      }
      if (path.includes('/usage/overview')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              range: { from: '2026-12-01', to: '2026-12-08', bucket: 'day' },
              kpi: {
                totalRuns: 0,
                completedRuns: 0,
                failedRuns: 0,
                canceledRuns: 0,
                slowRuns: 0,
                totalTokens: 0,
                inputTokens: 0,
                outputTokens: 0,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                tokenReportedRuns: 0,
                totalCostUsd: 0,
                costReportedRuns: 0,
                totalDurationMs: 0,
                avgDurationMs: null,
                p95DurationMs: null,
                activeBots: 0,
                activeGroups: 0,
              },
              capabilities: {
                hasInputOutput: false,
                hasCost: false,
                hasCache: false,
                hasProvider: false,
                hasModels: false,
                hasTools: false,
                hasPlugins: false,
                retentionDays: 30,
              },
              pricing: null,
            }),
          ),
        )
      }
      if (path.startsWith('/api/usage/timeseries')) {
        return Promise.resolve(new Response(JSON.stringify({ buckets: [], series: [] })))
      }
      if (path.startsWith('/api/usage/breakdown')) {
        return Promise.resolve(new Response(JSON.stringify({ items: [], totalItems: 0 })))
      }
      return Promise.resolve(new Response(JSON.stringify([])))
    })

    render(
      <MemoryRouter>
        <BotPage bot={makeBot()} me={me} />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('radio', { name: '动态与用量' }))
    const liveCard = screen.getByRole('region', { name: '正在工作' })
    expect(within(liveCard).queryByText('…')).toBeNull()
    expect(within(liveCard).getByRole('status', { name: '加载中' })).toBeTruthy()

    await act(async () => {
      resolveNext(new Response(JSON.stringify({ error: 'internal', message: '接口故障' }), { status: 500 }))
    })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('动态加载失败')
    expect(alert.textContent).toContain('接口故障')

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }))
    await act(async () => {
      resolveNext(
        new Response(
          JSON.stringify([
            {
              groupId: 'g1',
              groupName: '研发群 1',
              groupKind: 'group',
              workspacePath: '/Users/wang/repo-1',
              dirs: [],
              run: null,
              lastRunAt: null,
            },
          ]),
        ),
      )
    })
    expect(await screen.findByText('研发群 1')).toBeTruthy()

    // Background realtime failure preserves loaded places
    const beforeRefresh = activityCalls
    for (const fn of subs) fn({ t: 'run.updated', run: { botId: 'b1' } })
    await waitFor(() => expect(activityCalls).toBeGreaterThan(beforeRefresh))
    await act(async () => {
      resolveNext(new Response(JSON.stringify({ error: 'internal', message: '短暂失败' }), { status: 500 }))
    })
    expect(screen.getByText('研发群 1')).toBeTruthy()
  })

  it('folds frequency, Cron, and timezone rows when BotSchedulePanel is disabled and falls back to browserTimeZone', () => {
    render(
      <BotSchedulePanel
        bot={makeBot({ memoryMaintenanceEnabled: false, memoryMaintenanceTz: '' })}
        canEdit
      />,
    )
    expect(screen.queryByRole('button', { name: '维护频率' })).toBeNull()
    expect(screen.queryByLabelText('Cron')).toBeNull()
    expect(screen.queryByLabelText('时区')).toBeNull()

    fireEvent.click(screen.getByRole('switch', { name: '记忆维护' }))
    expect(screen.getByRole('button', { name: '维护频率' })).toBeTruthy()
    expect((screen.getByLabelText('时区') as HTMLInputElement).value).toBe(browserTimeZone || 'Asia/Shanghai')
  })
})
