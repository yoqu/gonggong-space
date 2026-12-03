import type {
  BotDto,
  BotProbeDto,
  CommandCandidatesDto,
  FileCandidatesDto,
  GroupDto,
  MachineDto,
  MessageDto,
  RepoProbeRes,
  RunDto,
  TerminalSpaceDto,
  UserDto,
  WebEvent,
} from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { useInspector } from '../src/app/inspector'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import { useRunDeltas } from '../src/features/chat/deltas'
import { useTerminalSpaces } from '../src/features/terminal/spaces'
import { useToasts } from '../src/ui/toast'
import { apiError } from './mockApi'

vi.mock('../src/features/terminal/TerminalView', () => ({
  TerminalView: ({ spaceId }: { spaceId?: string }) => <div data-testid="terminal-body">{spaceId}</div>,
}))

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

const group = (o: Partial<GroupDto> = {}): GroupDto => ({
  id: 'g1',
  teamId: 't1',
  name: '退款 v2 迁移',
  kind: 'group',
  mode: 'partition',
  adminOnlyInvite: false,
  protectBase: false,
  notice: '周五前合入 v2',
  noticeHidden: false,
  avatar: null,
  repo: { url: 'git@git.corp:pay/refund.git', branch: 'main' },
  members: [
    { userId: 'u1', name: '王磊', avatar: null, isAdmin: true },
    { userId: 'u2', name: '李建国', avatar: null, isAdmin: false },
  ],
  botIds: ['b1', 'b2'],
  unread: 0,
  lastSeq: 4,
  last: '',
  pinned: false,
  notifyLevel: 'mentions',
  foldRuns: false,
  liveRunIds: [],
  liveRuns: [],
  ...o,
})

const users = [
  { id: 'u1', name: '王磊', account: 'wanglei' },
  { id: 'u2', name: '李建国', account: 'lijg' },
  { id: 'u3', name: '赵敏', account: 'zhaomin' },
]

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
  machineId: 'mc1',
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
  agentVersion: null,
  agentMinVersion: null,
  groupCount: 0,
  defaultWorkspace: null,
  gitName: null,
  gitEmail: null,
  gitDefaultEmail: 'b1@bots.gonggong.local',
  sharedWith: [],
  agentSettings: {},
  approval: 'ask',
  allowlist: [],
  alwaysAllow: [],
  aiReview: false,
  model: null,
  effort: null,
  catalog: null,
  ...o,
})
const bots = [
  bot({}),
  bot({
    id: 'b2',
    name: '老李的 Codex',
    ownerId: 'u2',
    ownerName: '李建国',
    agentKind: 'codex',
    presence: 'offline',
  }),
  bot({
    id: 'b3',
    name: '小王的 Codex',
    agentKind: 'codex',
    binding: 'pending_confirm',
    presence: 'pending_confirm',
  }),
]

const machine: MachineDto = {
  id: 'mc1',
  ownerId: 'u1',
  name: 'wanglei-mbp',
  os: 'macos',
  arch: 'aarch64',
  online: true,
  agents: [],
  daemonVersion: '0.1.0',
  features: [],
  lastSeenAt: null,
  hostname: 'wanglei-mbp',
  system: null,
  boundAt: '2026-09-01T00:00:00Z',
  createdAt: '2026-09-01T00:00:00Z',
}

const at = '2026-09-23T02:21:00.000Z'
const msg = (o: Partial<MessageDto>): MessageDto => ({
  id: `m${o.seq}`,
  seq: 1,
  groupId: 'g1',
  kind: 'user',
  authorId: 'u1',
  authorName: '王磊',
  body: '',
  mentions: [],
  runId: null,
  createdAt: at,
  attachments: [],
  quote: null,
  ...o,
})

const run = (o: Partial<RunDto> = {}): RunDto => ({
  id: 'r1',
  groupId: 'g1',
  botId: 'b1',
  triggerMessageId: 'm2',
  triggerUserId: 'u1',
  hop: 1,
  status: 'running',
  step: '读取 server/refund.go',
  filesChanged: 2,
  usage: { totalTokens: 1500 },
  newSessionReason: null,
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
  queuedAt: at,
  startedAt: at,
  endedAt: null,
  lastActivityAt: at,
  ...o,
})

const commandCandidates = (
  agent: CommandCandidatesDto['agent'] = [],
  skill: CommandCandidatesDto['skill'] = [],
  plugin: CommandCandidatesDto['plugin'] = [],
): CommandCandidatesDto => ({
  skill,
  plugin,
  system: [
    { name: 'stop', hint: '停止运行（未 @ Bot 时停止本群全部）' },
    { name: 'new', hint: '开新会话' },
    { name: 'cd', hint: '绑定本机目录（仅分区）' },
  ],
  agent,
})

const reply = [
  '字段变化如下：',
  '',
  '| 字段 | v1 | v2 |',
  '| --- | --- | --- |',
  '| amount | 元 | 分 |',
  '',
  '```go',
  'func main() {}',
  '```',
].join('\n')

const timeline = {
  messages: [
    msg({ seq: 1, kind: 'event', authorId: null, authorName: '', body: '王磊 创建了群 · 成为群管理员' }),
    msg({ seq: 2, body: '@小王的 Claude 看下字段', mentions: ['b1'] }),
    msg({ seq: 3, kind: 'bot', authorId: 'b1', authorName: '小王的 Claude', body: reply, runId: 'r0' }),
  ],
  runs: [run()],
}

class FakeSocket {
  static last: FakeSocket | undefined
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  constructor() {
    FakeSocket.last = this
  }
  close() {}
}

const push = (e: WebEvent) => act(() => FakeSocket.last!.onmessage!({ data: JSON.stringify(e) }))

type Call = { method: string; path: string; body: Record<string, unknown> | undefined }
function mockApi(routes: Record<string, (body: Record<string, unknown> | undefined) => unknown>) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^\/api/, '')
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method, path, body })
      const handler = routes[`${method} ${path.split('?')[0]}`]
      if (!handler) return new Response(JSON.stringify({ error: 'not_found', message: '' }), { status: 404 })
      const out = await handler(body)
      return out instanceof Response ? out : new Response(JSON.stringify(out))
    }),
  )
  return calls
}

const probeRes = (
  results: Partial<BotProbeDto>[],
  branches = ['main'],
  defaultBranch: string | null = 'main',
): RepoProbeRes => ({
  results: results.map((r) => ({ botId: 'b1', ok: false, reason: null, usedUrl: null, detail: null, ...r })),
  defaultBranch,
  branches,
})

const baseRoutes = (groups: GroupDto[]) => ({
  'GET /groups': () => groups,
  'GET /users': () => users,
  'GET /bots': () => bots,
  'GET /machines': () => [],
  'GET /notifications/unread': () => ({ n: 0 }),
  'GET /groups/g1/timeline': () => timeline,
  'POST /groups/g1/read': () => groups[0],
})

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  vi.stubGlobal('WebSocket', FakeSocket)
  useSession.setState({ user: me, status: 'ready' })
  useWorkspace.setState({ groups: [], bots: [], machines: [], activeGroupId: null })
  useTerminalSpaces.setState({ spaces: [] })
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.removeItem('gg.builder')
})

describe('sidebar', () => {
  it('lists groups and DMs with last line and unread badge', async () => {
    mockApi(
      baseRoutes([
        group({ unread: 5, mentionCount: 3, last: '李建国：好的' }),
        group({ id: 'd1', kind: 'dm', name: '脚本实验' }),
      ]),
    )
    renderAt('/')
    const nav = screen.getByRole('navigation', { name: '会话列表' })
    const row = await within(nav).findByRole('link', { name: /退款 v2 迁移/ })
    // The second line is the latest message; the mode is shown in the chat header instead.
    expect(row.querySelector('.pn-conv__preview')?.textContent).toBe('[有人@我] 李建国：好的')
    expect(within(row).getByText('3')).toBeTruthy()
    expect(within(nav).getByRole('link', { name: /脚本实验/ })).toBeTruthy()
  })

  it('right-clicking a conversation pins, mutes or clears its unread', async () => {
    const calls = mockApi({
      ...baseRoutes([group({ unread: 3, lastSeq: 9 })]),
      'PUT /groups/g1/prefs': (body) => group({ ...(body as Partial<GroupDto>), unread: 3 }),
      'POST /groups/g1/read': () => group({ unread: 0 }),
    })
    renderAt('/')
    const nav = screen.getByRole('navigation', { name: '会话列表' })
    await within(nav).findByRole('link', { name: /退款 v2 迁移/ })
    // Starring moves the row under 星标, so look it up each time.
    const row = () => within(nav).getByRole('link', { name: /退款 v2 迁移/ })
    fireEvent.contextMenu(row())
    fireEvent.click(await screen.findByRole('menuitem', { name: '加星标' }))
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/groups/g1/prefs')?.body).toEqual({ pinned: true }),
    )
    fireEvent.contextMenu(row())
    fireEvent.click(await screen.findByRole('menuitem', { name: '通知' }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: '关闭' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/groups/g1/prefs').at(-1)?.body).toEqual({ notifyLevel: 'off' }),
    )
    fireEvent.contextMenu(row())
    fireEvent.click(await screen.findByRole('menuitem', { name: '清除未读' }))
    await waitFor(() => expect(within(row()).queryByText('3')).toBeNull())
    expect(calls.some((c) => c.method === 'POST' && c.path === '/groups/g1/read')).toBe(true)
  })

  it('folds done conversations until a new message, flags others and filters to the flagged', async () => {
    const calls = mockApi({
      ...baseRoutes([
        group({ doneSeq: 4 }),
        group({ id: 'g2', name: '发版', flagged: true }),
        group({ id: 'g3', name: '杂项' }),
      ]),
      'PUT /groups/g3/prefs': (body) => group({ id: 'g3', name: '杂项', ...(body as object) }),
    })
    renderAt('/')
    const nav = screen.getByRole('navigation', { name: '会话列表' })
    await within(nav).findByRole('link', { name: /发版/ })
    expect(within(nav).queryByRole('link', { name: /退款 v2 迁移/ })).toBeNull()
    fireEvent.click(within(nav).getByRole('button', { name: '已完成 · 1' }))
    expect(within(nav).getByRole('link', { name: /退款 v2 迁移/ })).toBeTruthy()
    expect(within(within(nav).getByRole('link', { name: /发版/ })).getByLabelText('已标记')).toBeTruthy()

    const row = within(nav).getByRole('link', { name: /杂项/ })
    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByRole('menuitem', { name: '完成' }))
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/groups/g3/prefs')?.body).toEqual({ done: true }),
    )
    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByRole('menuitem', { name: '标记' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/groups/g3/prefs').at(-1)?.body).toEqual({ flagged: true }),
    )

    fireEvent.click(within(nav).getByRole('button', { name: '只看已标记' }))
    expect(within(nav).queryByRole('link', { name: /退款 v2 迁移/ })).toBeNull()
    expect(within(nav).getByRole('link', { name: /发版/ })).toBeTruthy()
  })

  it('guides a new user on 主页: the sentence for a local agent, then 新建 Bot on the bound computer', async () => {
    mockApi({
      ...baseRoutes([]),
      'GET /bots': () => [],
      'POST /bind-codes': () => ({
        code: 'K7QM-4X2P',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        link: 'gonggong://bind?server=x&code=K7QM-4X2P',
        agentPrompt: '请帮我接入共工：curl … | sh',
      }),
      'GET /bots/owners': () => [{ id: 'u1', name: '王磊', machines: [] }],
    })
    renderAt('/')
    const main = screen.getByRole('main')
    const guide = await within(main).findByRole('region', { name: '接入 Agent' })
    expect(within(main).getByRole('heading', { name: '接入你的第一个 Agent' })).toBeTruthy()
    expect(await within(guide).findByText('请帮我接入共工：curl … | sh')).toBeTruthy()
    expect(within(guide).getByRole('button', { name: '复制接入指令' })).toBeTruthy()
    // The main area carries the guide, so the sidebar doesn't repeat it.
    expect(
      within(screen.getByRole('navigation', { name: '会话列表' })).queryByRole('region', {
        name: '开始使用',
      }),
    ).toBeNull()
    fireEvent.click(within(guide).getByRole('button', { name: '其他方式' }))
    expect(await screen.findByRole('dialog', { name: '绑定新电脑' })).toBeTruthy()
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '绑定新电脑' })).getByRole('button', { name: '取消' }),
    )

    act(() => {
      useWorkspace.setState({ machines: [machine] })
    })
    expect(await within(main).findByRole('heading', { name: '在 wanglei-mbp 上启用第一个 Bot' })).toBeTruthy()
    fireEvent.click(within(guide).getByRole('button', { name: '新建 Bot' }))
    expect(await screen.findByRole('dialog', { name: /新建 Bot/ })).toBeTruthy()
    fireEvent.click(
      within(screen.getByRole('dialog', { name: /新建 Bot/ })).getByRole('button', { name: '取消' }),
    )

    // The first bot turns the card into the composer, addressed to it.
    act(() => {
      useWorkspace.setState({ bots: [bot({ name: '小王的 Claude' })] })
    })
    expect(await within(main).findByRole('heading', { name: '今天让 小王的 Claude 做什么？' })).toBeTruthy()
    expect(within(main).getByTestId('home-shelf')).toBeTruthy()
    expect(within(main).queryByRole('region', { name: '接入 Agent' })).toBeNull()
  })

  it('offers only the main area 绑定新电脑 in an empty 电脑与 Bot, and no 新建 Bot yet', async () => {
    mockApi({ ...baseRoutes([]), 'GET /bots': () => [] })
    renderAt('/machines')
    const nav = screen.getByRole('navigation', { name: '电脑与 Bot' })
    await within(screen.getByRole('main')).findByRole('region', { name: '电脑总览' })
    expect(screen.getAllByRole('button', { name: /绑定新电脑/ })).toHaveLength(1)
    expect(within(nav).queryByRole('button', { name: /绑定新电脑/ })).toBeNull()
    expect(within(nav).queryByRole('button', { name: /新建 Bot/ })).toBeNull()
  })

  it('names 新建 Bot in 电脑与 Bot, offers it under each machine with that machine picked, and binds from the tree end', async () => {
    const other: MachineDto = { ...machine, id: 'mc2', name: 'old-box', os: 'linux' }
    mockApi({
      ...baseRoutes([]),
      'GET /machines': () => [machine, other],
      'GET /bots/owners': () => [{ id: 'u1', name: '王磊', machines: [machine, other] }],
      'POST /bind-codes': () => ({
        code: 'K7QM-4X2P',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        link: 'gonggong://bind?server=x&code=K7QM-4X2P',
      }),
    })
    renderAt('/machines')
    const nav = screen.getByRole('navigation', { name: '电脑与 Bot' })
    const head = await within(nav).findByRole('button', { name: '新建 Bot' })
    expect(head.textContent).toContain('新建 Bot')
    fireEvent.click(head)
    let dialog = await screen.findByRole('dialog', { name: /新建 Bot/ })
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /新建 Bot/ })).toBeNull())

    const mine = within(nav).getByRole('region', { name: '我的电脑' })
    fireEvent.click(within(mine).getByRole('button', { name: '在 old-box 上新建 Bot' }))
    dialog = await screen.findByRole('dialog', { name: /新建 Bot/ })
    const picked = await within(dialog).findByRole('radiogroup', { name: '运行电脑' })
    expect((within(picked).getByRole('radio', { name: /old-box/ }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /新建 Bot/ })).toBeNull())

    // The overview card offers it too.
    const overview = within(screen.getByRole('main')).getByRole('region', { name: '电脑总览' })
    fireEvent.click(within(overview).getByRole('button', { name: '在 wanglei-mbp 上新建 Bot' }))
    dialog = await screen.findByRole('dialog', { name: /新建 Bot/ })
    const again = await within(dialog).findByRole('radiogroup', { name: '运行电脑' })
    expect((within(again).getByRole('radio', { name: /wanglei-mbp/ }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /新建 Bot/ })).toBeNull())

    const bind = within(nav).getByRole('button', { name: '绑定新电脑' })
    expect(bind.closest('[aria-label="我的电脑"]')).toBe(mine)
    fireEvent.click(bind)
    expect(await screen.findByRole('dialog', { name: '绑定新电脑' })).toBeTruthy()
  })

  it('counts a DM with a bot as the first conversation in the sidebar 开始使用', async () => {
    const dm = group({ id: 'd1', kind: 'dm', name: '小王的 Claude', botIds: ['b1'], members: [], repo: null })
    mockApi({
      ...baseRoutes([dm]),
      'GET /machines': () => [machine],
      'GET /groups/d1/timeline': () => ({ messages: [], runs: [] }),
      'POST /groups/d1/read': () => dm,
    })
    renderAt('/g/d1')
    const nav = screen.getByRole('navigation', { name: '会话列表' })
    await within(nav).findByRole('link', { name: /小王的 Claude/ })
    expect(within(nav).queryByRole('region', { name: '开始使用' })).toBeNull()
  })

  it('shows 发起第一次对话 as the last sidebar step until a conversation exists', async () => {
    const dm = group({ id: 'd1', kind: 'dm', name: '小王的 Claude', botIds: ['b1'], members: [], repo: null })
    mockApi({
      ...baseRoutes([dm]),
      'GET /groups/d1/timeline': () => ({ messages: [], runs: [] }),
      'POST /groups/d1/read': () => dm,
    })
    renderAt('/g/d1')
    const nav = screen.getByRole('navigation', { name: '会话列表' })
    const guide = await within(nav).findByRole('region', { name: '开始使用' })
    const last = within(guide).getByRole('button', { name: /发起第一次对话/ })
    expect(last.hasAttribute('disabled')).toBe(true)
    expect(within(guide).queryByText('建群并 @ Bot')).toBeNull()
  })
})

describe('my machines and bots', () => {
  const oldBox: MachineDto = { ...machine, id: 'mc2', name: 'old-box', os: 'linux', online: false }

  it('lists my bots under their machine in 电脑与 Bot, in place of the conversation list', async () => {
    mockApi({ ...baseRoutes([group()]), 'GET /machines': () => [machine, oldBox] })
    renderAt('/g/g1')
    const rail = screen.getByRole('navigation', { name: '应用导航' })
    fireEvent.click(await within(rail).findByRole('button', { name: '电脑与 Bot' }))
    const nav = await screen.findByRole('navigation', { name: '电脑与 Bot' })
    expect(screen.queryByRole('navigation', { name: '会话列表' })).toBeNull()
    expect(within(rail).getByRole('button', { name: '电脑与 Bot' }).getAttribute('aria-current')).toBe('page')
    const mine = within(nav).getByRole('region', { name: '我的电脑' })
    const bot = await within(mine).findByRole('link', { name: /小王的 Claude/ })
    expect(bot.closest('.sidebar__machine')?.textContent).toContain('wanglei-mbp')
    expect(bot.closest('.sidebar__machine')?.textContent).not.toContain('old-box')
    const overview = await within(screen.getByRole('main')).findByRole('region', { name: '电脑总览' })
    expect(
      within(overview)
        .getByRole('link', { name: /wanglei-mbp/ })
        .getAttribute('href'),
    ).toBe('/machine/mc1')
    expect(within(overview).getByRole('link', { name: /old-box/ })).toBeTruthy()

    fireEvent.click(within(rail).getByRole('button', { name: /^消息/ }))
    expect(await screen.findByRole('navigation', { name: '会话列表' })).toBeTruthy()
  })

  it('opens a machine from the sidebar to see, rename and revoke it', async () => {
    const detailed: MachineDto = {
      ...oldBox,
      agents: [
        {
          kind: 'claude',
          available: true,
          version: '2.1.4',
          path: '/bin/claude',
          minVersion: null,
          catalog: null,
          latest: null,
          managed: false,
          upgradeCommand: null,
          installCommand: null,
        },
      ],
      system: {
        osVersion: 'Ubuntu 24.04',
        kernel: '6.8.0',
        cpuModel: 'AMD EPYC',
        cpuCores: 8,
        memoryBytes: 17179869184,
        macAddress: 'a4:83:e7:12:34:56',
      },
    }
    const calls = mockApi({
      ...baseRoutes([]),
      'GET /machines': () => [machine, detailed],
      'PATCH /machines/mc2': (b) => ({ ...detailed, name: b?.name }),
      'DELETE /machines/mc2': () => null,
    })
    renderAt('/machines')
    const nav = screen.getByRole('navigation', { name: '电脑与 Bot' })
    const section = await within(nav).findByRole('region', { name: '我的电脑' })
    fireEvent.click(await within(section).findByRole('link', { name: /old-box/ }))
    const dialog = await screen.findByRole('region', { name: '电脑详情' })
    for (const text of ['Ubuntu 24.04', '6.8.0', 'AMD EPYC · 8 核', '16 GB', 'Claude Code', '2.1.4'])
      expect(within(dialog).getByText(text)).toBeTruthy()
    expect(within(dialog).queryByRole('textbox', { name: '名称' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: '重命名' }))
    const name = within(dialog).getByRole('textbox', { name: '名称' })
    fireEvent.change(name, { target: { value: '旧服务器' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() =>
      expect(calls).toContainEqual({ method: 'PATCH', path: '/machines/mc2', body: { name: '旧服务器' } }),
    )

    fireEvent.click(within(dialog).getByRole('button', { name: '更多操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '解绑电脑…' }))
    const confirm = await screen.findByRole('alertdialog', { name: /解绑电脑 old-box/ })
    fireEvent.click(within(confirm).getByRole('button', { name: '解绑' }))
    await waitFor(() => expect(within(section).queryByText('old-box')).toBeNull())
    await waitFor(() => expect(screen.queryByRole('region', { name: '电脑详情' })).toBeNull())
    expect(calls).toContainEqual(expect.objectContaining({ method: 'DELETE', path: '/machines/mc2' }))
  })

  it('greets a member without machines on /machines with the same bind dialog', async () => {
    mockApi({
      ...baseRoutes([]),
      'POST /bind-codes': () => ({
        code: 'K7QM-4X2P',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        link: 'gonggong://bind?server=x&code=K7QM-4X2P',
      }),
    })
    renderAt('/machines')
    const main = screen.getByRole('main')
    const empty = await within(main).findByRole('region', { name: '电脑总览' })
    expect(empty.textContent).toContain('还没有绑定电脑')
    fireEvent.click(within(empty).getByRole('button', { name: '绑定新电脑' }))
    const dialog = await screen.findByRole('dialog', { name: '绑定新电脑' })
    expect(within(dialog).getByRole('region', { name: '发给你的 Agent' })).toBeTruthy()
  })

  it('opens a bot from the sidebar and deletes it after confirmation', async () => {
    const calls = mockApi({
      ...baseRoutes([]),
      'GET /machines': () => [machine],
      'GET /usage': () => [],
      'DELETE /bots/b1': () => null,
    })
    renderAt('/machines')
    const nav = screen.getByRole('navigation', { name: '电脑与 Bot' })
    fireEvent.click(await within(nav).findByRole('link', { name: /小王的 Claude/ }))
    const page = await screen.findByRole('region', { name: 'Bot 概况' })
    fireEvent.click(within(page).getByRole('button', { name: '编辑 Bot' }))
    const detail = await screen.findByRole('dialog', { name: /Bot 详情/ })
    expect(within(detail).getByRole('textbox', { name: '系统提示词' })).toBeTruthy()

    fireEvent.click(within(detail).getByRole('button', { name: '删除 Bot' }))
    const confirm = await screen.findByRole('alertdialog', { name: /删除 小王的 Claude/ })
    fireEvent.click(within(confirm).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(within(nav).queryByRole('link', { name: /小王的 Claude/ })).toBeNull()
    expect(calls).toContainEqual(expect.objectContaining({ method: 'DELETE', path: '/bots/b1' }))
  })
})

describe('chat view', () => {
  it('names the sharer in a DM with a shared bot, and turns it read-only once unshared', async () => {
    const dm = group({ kind: 'dm', name: '老李的 Codex · 李建国', repo: null, botIds: ['b2'], members: [] })
    mockApi(baseRoutes([dm]))
    renderAt('/g/g1')
    const main = screen.getByRole('main')
    expect(await within(main).findByText(/李建国 共享的 Bot/)).toBeTruthy()
    expect(within(main).getByPlaceholderText(/输入消息/)).toBeTruthy()

    act(() => useWorkspace.getState().applyEvent({ t: 'group.updated', group: { ...dm, botIds: [] } }))
    expect(await within(main).findByText('只读')).toBeTruthy()
    expect(within(main).getByText('Bot 已取消共享或已删除，只能查看历史消息。')).toBeTruthy()
    expect(within(main).queryByPlaceholderText(/输入消息/)).toBeNull()
  })

  it('renders events, messages, markdown replies and run cards', async () => {
    const calls = mockApi(baseRoutes([group()]))
    renderAt('/g/g1')
    const main = screen.getByRole('main')
    expect(await within(main).findByRole('heading', { name: '退款 v2 迁移' })).toBeTruthy()
    expect(within(main).getByText('refund · main').getAttribute('title')).toBe('git@git.corp:pay/refund.git')
    // The notice shows once, on its banner; the header leaves it out rather than repeat it.
    expect(within(main).getAllByText('周五前合入 v2')).toHaveLength(1)
    expect(within(main).getByTestId('group-notice').textContent).toContain('周五前合入 v2')

    expect(await within(main).findByText('王磊 创建了群 · 成为群管理员')).toBeTruthy()
    expect(within(main).getByText('@小王的 Claude').className).toContain('mention')
    expect(within(main).getByTestId('bot-reply').textContent).toContain('字段变化如下')
    expect(within(main).getByRole('cell', { name: '分' })).toBeTruthy()
    expect(
      within(main.querySelector('.pn-code') as HTMLElement).getByRole('button', { name: '复制' }),
    ).toBeTruthy()

    const card = within(main).getByTestId('run-card')
    expect(card.textContent).toContain('小王的 Claude')
    expect(card.textContent).toContain('Claude Code · 王磊 触发')
    expect(card.textContent).toContain('运行中')
    expect(card.textContent).toContain('读取 server/refund.go')
    expect(card.textContent).toContain('改动 2 个文件')
    expect(card.textContent).toContain('1.5k tokens')
    await waitFor(() => expect(calls.some((c) => c.path === '/groups/g1/read')).toBe(true))
    // An MCP call's step reads as the tool's name, not its raw `mcp__server__tool` id.
    push({ t: 'run.updated', run: run({ step: 'mcp__gonggong__list_messages' }) })
    expect(card.textContent).toContain('读取聊天记录')
    expect(card.textContent).not.toContain('mcp__')

    // A burst of streamed text lands as one update rather than a re-render per chunk.
    push({
      t: 'run.delta',
      runId: 'r1',
      text: '正在对比 v1 与 v2 ',
      lastActivityAt: new Date().toISOString(),
    })
    push({ t: 'run.delta', runId: 'r1', text: '的字段', lastActivityAt: new Date().toISOString() })
    expect(card.textContent).not.toContain('正在对比')
    await waitFor(() => expect(card.textContent).toContain('正在对比 v1 与 v2 的字段'))
    // Streamed text is the reply itself: it reads plainly and grows in place, no shimmer.
    const streamed = within(card).getByText('正在对比 v1 与 v2 的字段')
    expect(streamed.className).not.toContain('ui-shimmer')
    push({ t: 'run.delta', runId: 'r1', text: '差异', lastActivityAt: new Date().toISOString() })
    await waitFor(() => expect(card.textContent).toContain('的字段差异'))
    expect(within(card).getByText('正在对比 v1 与 v2 的字段差异')).toBe(streamed)
    push({
      t: 'run.updated',
      run: run({ status: 'completed', usage: null, endedAt: at, newSessionReason: 'resume_failed' }),
    })
    expect(card.textContent).toContain('已完成')
    expect(card.textContent).toContain('用量未上报')
    expect(card.textContent).toContain('会话恢复失败')
    push({ t: 'message.new', message: msg({ seq: 9, authorId: 'u2', authorName: '李建国', body: '收到' }) })
    expect(within(main).getByText('收到')).toBeTruthy()

    expect(within(main).getByTestId('git-bar-more').textContent).toContain('更多工作区')
    fireEvent.click(within(main).getByTestId('git-bar-more'))
    expect(within(main).getByTestId('git-bar').textContent).toContain('老李的 Codex待创建')
    const git = { branch: 'main', ahead: 0, behind: 1, dirty: true, workspace: 'managed' as const, repos: [] }
    push({
      t: 'group.botState',
      groupId: 'g1',
      state: {
        botId: 'b1',
        workspace: 'managed',
        state: 'ready',
        path: null,
        git,
        error: null,
        reason: null,
        tier: null,
        model: null,
        effort: null,
        context: null,
        extraDirs: [],
        repoPaths: {},
      },
    })
    expect(within(main).getByTestId('git-b1').textContent).toBe('小王的 Claudemain1未提交')
  })

  it('marks a group bound to a Feishu chat with a link that opens the chat in the Feishu client', async () => {
    mockApi(baseRoutes([group({ feishu: { chatId: 'oc_1', name: '飞书研发群' } }), group({ id: 'g2' })]))
    renderAt('/g/g1')
    const main = screen.getByRole('main')
    const link = await within(main).findByRole('link', { name: '在飞书中打开「飞书研发群」' })
    expect(link.getAttribute('href')).toBe('https://applink.feishu.cn/client/chat/open?openChatId=oc_1')
  })

  it('shows no Feishu mark for an unbound group', async () => {
    mockApi(baseRoutes([group()]))
    renderAt('/g/g1')
    const main = screen.getByRole('main')
    await within(main).findByRole('heading', { name: '退款 v2 迁移' })
    expect(within(main).queryByRole('link', { name: /在飞书中打开/ })).toBeNull()
  })

  it('plays the enter animation only for messages that arrive after the first load', async () => {
    mockApi(baseRoutes([group()]))
    renderAt('/g/g1')
    const main = screen.getByRole('main')
    await within(main).findByText('王磊 创建了群 · 成为群管理员')
    const entering = () => main.querySelectorAll('.tl-item--enter')
    expect(entering()).toHaveLength(0)

    push({ t: 'run.delta', runId: 'r1', text: '流式输出', lastActivityAt: new Date().toISOString() })
    push({ t: 'message.new', message: timeline.messages[1]! })
    expect(entering()).toHaveLength(0)

    push({ t: 'message.new', message: msg({ seq: 9, authorId: 'u2', authorName: '李建国', body: '收到' }) })
    const item = within(main).getByText('收到').closest('.tl-item')
    expect(item?.classList.contains('tl-item--enter')).toBe(true)
    expect(entering()).toHaveLength(1)

    push({ t: 'message.new', message: msg({ seq: 9, authorId: 'u2', authorName: '李建国', body: '收到了' }) })
    expect(within(main).getByText('收到了').closest('.tl-item')).toBe(item)
    expect(entering()).toHaveLength(1)
  })

  it('keeps streamed text only for runs of the open timeline', async () => {
    mockApi(baseRoutes([group()]))
    renderAt('/g/g1')
    await within(screen.getByRole('main')).findByTestId('run-card')
    // Deltas carry no group: another group's run streams over the same socket.
    push({ t: 'run.delta', runId: 'r-other', text: '别的群', lastActivityAt: new Date().toISOString() })
    push({ t: 'run.delta', runId: 'r1', text: '本群', lastActivityAt: new Date().toISOString() })
    await waitFor(() => expect(useRunDeltas.getState()).toEqual({ r1: '本群' }))
    push({ t: 'run.updated', run: run({ id: 'r2' }) })
    push({ t: 'run.delta', runId: 'r2', text: '新一轮', lastActivityAt: new Date().toISOString() })
    await waitFor(() => expect(useRunDeltas.getState()).toEqual({ r1: '本群', r2: '新一轮' }))
  })

  it('keeps the open inspector host as realtime events re-render the page', async () => {
    mockApi({ ...baseRoutes([group()]), 'GET /groups/g1/bot-states': () => [] })
    renderAt('/g/g1')
    const main = screen.getByRole('main')
    fireEvent.click(await within(main).findByRole('button', { name: /^群成员：2 人/ }))
    await screen.findByRole('complementary', { name: '群设置' })
    const setState = vi.spyOn(useInspector, 'setState')
    push({ t: 'group.updated', group: group({ name: '退款 v3' }) })
    expect(await within(main).findByRole('heading', { name: '退款 v3' })).toBeTruthy()
    expect(setState).not.toHaveBeenCalled()
    setState.mockRestore()
  })

  it('marks human fan-out and shows relay hops as triggered by the bot', async () => {
    mockApi({
      ...baseRoutes([group()]),
      'GET /groups/g1/timeline': () => ({
        messages: [
          msg({ seq: 2, body: '@小王的 Claude @老李的 Codex 迁移', mentions: ['b1', 'b2'] }),
          msg({
            seq: 3,
            kind: 'bot',
            authorId: 'b1',
            authorName: '小王的 Claude',
            body: '@老李的 Codex 补单测',
          }),
        ],
        runs: [
          run({ id: 'r1', status: 'completed' }),
          run({ id: 'r2', botId: 'b2', status: 'completed' }),
          run({
            id: 'r3',
            botId: 'b2',
            triggerMessageId: 'm3',
            triggerUserId: null,
            hop: 2,
            parentRunId: 'r1',
          }),
        ],
      }),
    })
    renderAt('/g/g1')
    const main = screen.getByRole('main')
    expect(await within(main).findByText('扇出 · 2 个 Bot 并行')).toBeTruthy()
    const cards = await within(main).findAllByTestId('run-card')
    expect(cards[2]!.textContent).toContain('Codex · 小王的 Claude 触发')
  })

  it('sends over plain http on a LAN address, where crypto.randomUUID is missing', async () => {
    const calls = mockApi({ ...baseRoutes([group()]), 'POST /groups/g1/messages': () => msg({ id: 'm11' }) })
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    renderAt('/g/g1')
    const box = (await screen.findByPlaceholderText(
      '输入消息，@ 触发 Bot 或引用文件，/ 查看命令',
    )) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '你好' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''))
    const post = calls.find((c) => c.path === '/groups/g1/messages')
    expect(String(post?.body?.clientId)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
  })

  it('sends with Enter once, deduping the realtime echo, and suggests @ candidates', async () => {
    const sent = msg({ id: 'm10', seq: 10, body: '@小王的 Claude 跑一下', mentions: ['b1'] })
    const calls = mockApi({ ...baseRoutes([group()]), 'POST /groups/g1/messages': () => sent })
    renderAt('/g/g1')
    await screen.findByTestId('bot-reply')
    const box = screen.getByPlaceholderText(
      '输入消息，@ 触发 Bot 或引用文件，/ 查看命令',
    ) as HTMLTextAreaElement

    fireEvent.change(box, { target: { value: '@', selectionStart: 1 } })
    const list = screen.getByRole('listbox', { name: '@ 候选' })
    expect(within(list).getByRole('option', { name: /老李的 Codex/ })).toBeTruthy()
    expect(
      within(within(list).getByRole('group', { name: '成员 / Bot' })).getByRole('option', {
        name: /^李建国/,
      }),
    ).toBeTruthy()
    fireEvent.click(within(list).getByRole('option', { name: /小王的 Claude/ }))
    expect(box.value).toBe('@小王的 Claude ')

    fireEvent.change(box, { target: { value: '@小王的 Claude 跑一下' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''))
    const posts = calls.filter((c) => c.path === '/groups/g1/messages')
    expect(posts).toHaveLength(1)
    expect(posts[0]!.body).toMatchObject({ body: '@小王的 Claude 跑一下' })
    expect(String(posts[0]!.body!.clientId).length).toBeGreaterThanOrEqual(8)

    push({ t: 'message.new', message: sent })
    expect(within(screen.getByRole('main')).getAllByText('跑一下', { exact: false })).toHaveLength(1)
  })

  it('offers @所有人 to group admins only', async () => {
    mockApi(baseRoutes([group()]))
    const { unmount } = renderAt('/g/g1')
    const box = (await screen.findByPlaceholderText(
      '输入消息，@ 触发 Bot 或引用文件，/ 查看命令',
    )) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '@', selectionStart: 1 } })
    fireEvent.click(
      within(screen.getByRole('listbox', { name: '@ 候选' })).getByRole('option', { name: /^所有人/ }),
    )
    expect(box.value).toBe('@所有人 ')
    unmount()

    const members = group().members.map((m) => ({ ...m, isAdmin: m.userId !== me.id }))
    mockApi(baseRoutes([group({ members })]))
    renderAt('/g/g1')
    const other = (await screen.findByPlaceholderText(
      '输入消息，@ 触发 Bot 或引用文件，/ 查看命令',
    )) as HTMLTextAreaElement
    fireEvent.change(other, { target: { value: '@', selectionStart: 1 } })
    const list = screen.getByRole('listbox', { name: '@ 候选' })
    expect(within(list).getByRole('option', { name: /^李建国/ })).toBeTruthy()
    expect(within(list).queryByRole('option', { name: /^所有人/ })).toBeNull()
  })

  it('suggests system commands after a leading / with keyboard navigation', async () => {
    mockApi({ ...baseRoutes([group()]), 'GET /groups/g1/candidates/commands': () => commandCandidates() })
    renderAt('/g/g1')
    await screen.findByTestId('bot-reply')
    const box = screen.getByPlaceholderText(
      '输入消息，@ 触发 Bot 或引用文件，/ 查看命令',
    ) as HTMLTextAreaElement

    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    const list = await screen.findByRole('listbox', { name: '/ 命令' })
    const options = within(within(list).getByRole('group', { name: '系统命令' })).getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual([
      '/stop停止运行（未 @ Bot 时停止本群全部）',
      '/new开新会话',
      '/cd绑定本机目录（仅分区）',
    ])
    fireEvent.keyDown(box, { key: 'ArrowUp' })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('/cd ')
    expect(screen.queryByRole('listbox')).toBeNull()

    fireEvent.change(box, { target: { value: '  /N', selectionStart: 4 } })
    const filtered = within(screen.getByRole('listbox', { name: '/ 命令' })).getAllByRole('option')
    expect(filtered.map((o) => o.textContent)).toEqual(['/new开新会话'])
    fireEvent.keyDown(box, { key: 'Tab' })
    expect(box.value).toBe('  /new ')

    // Mid-sentence after a space it opens too, and the picked command moves to the start.
    fireEvent.change(box, { target: { value: '看下 /', selectionStart: 4 } })
    expect(await screen.findByRole('listbox')).toBeTruthy()
    fireEvent.change(box, { target: { value: '看下 /n', selectionStart: 5 } })
    await waitFor(() =>
      expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['/new开新会话']),
    )
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('/new 看下 ')
    fireEvent.change(box, { target: { value: 'src/a', selectionStart: 5 } })
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()

    // The toolbar's 命令 button inserts `/` at the end and opens the list, even with a stale caret.
    fireEvent.change(box, { target: { value: '', selectionStart: 0 } })
    box.setSelectionRange(0, 0)
    box.blur()
    fireEvent.click(screen.getByTitle('命令'))
    expect(box.value).toBe('/')
    expect(screen.getByRole('listbox', { name: '/ 命令' })).toBeTruthy()
  })

  it('groups file candidates by source with hints and inserts paths', async () => {
    let files: FileCandidatesDto = {
      source: 'workspace',
      label: '小王的 Claude 工作区 · 含未提交',
      entries: [
        { path: 'server/refund/', dir: true, uncommitted: false, notInWorkspace: false },
        { path: 'server/refund/v2/handler.go', dir: false, uncommitted: true, notInWorkspace: false },
        { path: 'server/refund.md', dir: false, uncommitted: false, notInWorkspace: true },
      ],
    }
    const calls = mockApi({ ...baseRoutes([group()]), 'GET /groups/g1/candidates/files': () => files })
    renderAt('/g/g1')
    await screen.findByTestId('bot-reply')
    const box = screen.getByPlaceholderText(
      '输入消息，@ 触发 Bot 或引用文件，/ 查看命令',
    ) as HTMLTextAreaElement

    fireEvent.change(box, { target: { value: '@小王的 Claude @ser', selectionStart: 17 } })
    const pop = await screen.findByTestId('composer-popover')
    const group_ = await within(pop).findByRole('group', { name: '文件' })
    expect(group_.textContent).toContain('来源：小王的 Claude 工作区 · 含未提交')
    expect(
      within(group_)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([
      'server/refund/文件夹',
      'server/refund/v2/handler.go未提交',
      'server/refund.md该文件不在你的工作区，可能需要拉取',
    ])
    expect(calls.map((c) => c.path)).toContain('/groups/g1/candidates/files?q=ser&botId=b1')
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'ArrowUp' })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('@小王的 Claude @server/refund/ ')

    files = {
      source: 'mirror',
      label: 'main 镜像 · 3 分钟前更新',
      entries: [{ path: 'README.md', dir: false, uncommitted: false, notInWorkspace: false }],
    }
    fireEvent.change(box, { target: { value: '@READ', selectionStart: 5 } })
    expect(await screen.findByText('来源：main 镜像 · 3 分钟前更新')).toBeTruthy()
    expect(calls.map((c) => c.path)).toContain('/groups/g1/candidates/files?q=READ')
    fireEvent.click(
      within(screen.getByTestId('composer-popover')).getByRole('option', { name: /README\.md/ }),
    )
    expect(box.value).toBe('@README.md ')
  })

  it('says so when nobody matches the @ query, and Escape hides it', async () => {
    mockApi({
      ...baseRoutes([group()]),
      'GET /groups/g1/candidates/files': () => ({ source: 'none', label: '', entries: [] }),
    })
    renderAt('/g/g1')
    await screen.findByTestId('bot-reply')
    const box = screen.getByPlaceholderText(
      '输入消息，@ 触发 Bot 或引用文件，/ 查看命令',
    ) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '@zzzq', selectionStart: 5 } })
    const pop = await screen.findByTestId('composer-popover')
    expect(pop.textContent).toContain('没有匹配的成员或 Bot')
    expect(within(pop).queryAllByRole('option')).toHaveLength(0)
    expect(box.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(box, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('composer-popover')).toBeNull())
  })

  it('lists agent commands of the mentioned bot after the mention', async () => {
    const calls = mockApi({
      ...baseRoutes([group()]),
      'GET /groups/g1/candidates/commands': () =>
        commandCandidates([
          { name: 'compact', hint: 'Compact the conversation', botId: 'b1', botName: '小王的 Claude' },
          { name: '小王的Claude:new', hint: '与系统命令重名', botId: 'b1', botName: '小王的 Claude' },
        ]),
    })
    renderAt('/g/g1')
    await screen.findByTestId('bot-reply')
    const box = screen.getByPlaceholderText(
      '输入消息，@ 触发 Bot 或引用文件，/ 查看命令',
    ) as HTMLTextAreaElement

    fireEvent.change(box, { target: { value: '@小王的 Claude /', selectionStart: 14 } })
    const list = await screen.findByRole('listbox', { name: '/ 命令' })
    const sys = await within(list).findByRole('group', { name: '系统命令' })
    expect(list.textContent).not.toContain('ACP 上报')
    await waitFor(() => expect(within(sys).getByText('/compact')).toBeTruthy())
    expect(
      within(sys)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toContain('/compactCompact the conversation')
    expect(
      within(sys)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toContain('/小王的Claude:new与系统命令重名')
    // Long names may still be cut on narrow screens: the full name stays available on hover.
    expect(within(sys).getByText('/compact').getAttribute('title')).toBe('/compact')
    expect(calls.map((c) => c.path)).toContain('/groups/g1/candidates/commands?botId=b1')
    fireEvent.change(box, { target: { value: '@小王的 Claude /com', selectionStart: 17 } })
    expect(
      within(list)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['/compactCompact the conversation'])
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('@小王的 Claude /compact ')
  })

  it('lists shortcuts ahead of system commands without technical Skill or ACP headings', async () => {
    mockApi({
      ...baseRoutes([group()]),
      'GET /groups/g1/candidates/commands': () =>
        commandCandidates(
          [{ name: 'compact', hint: 'Compact', botId: 'b1', botName: '小王的 Claude' }],
          [{ name: 'gonggong-team:review-pr', hint: '按团队规范审查 diff' }],
        ),
    })
    renderAt('/g/g1')
    await screen.findByTestId('bot-reply')
    const box = screen.getByPlaceholderText(
      '输入消息，@ 触发 Bot 或引用文件，/ 查看命令',
    ) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    const list = await screen.findByRole('listbox', { name: '/ 命令' })
    const shortcuts = await within(list).findByRole('group', { name: '快捷指令' })
    expect(list.textContent).not.toContain('配置中心')
    expect(
      within(list)
        .getAllByRole('group')
        .map((g) => g.getAttribute('aria-label')),
    ).toEqual(['快捷指令', '系统命令'])
    // Shown without the plugin prefix the agents need; picking it still inserts the full name.
    expect(within(shortcuts).getByRole('option').textContent).toBe('/review-pr按团队规范审查 diff')
    fireEvent.change(box, { target: { value: '/review', selectionStart: 7 } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('/gonggong-team:review-pr ')

    // A shortcut picked mid-sentence stays where it was typed (agents read skill mentions anywhere).
    fireEvent.change(box, { target: { value: '@小王的 Claude 先 /rev', selectionStart: 19 } })
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(0))
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('@小王的 Claude 先 /gonggong-team:review-pr ')
    // Codex mentions shortcuts as $name.
    fireEvent.change(box, { target: { value: '@老李的 Codex 先 /rev', selectionStart: 18 } })
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(0))
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('@老李的 Codex 先 $gonggong-team:review-pr ')
  })

  it('lists my personal shortcuts before team shortcuts inside 快捷指令', async () => {
    mockApi({
      ...baseRoutes([group()]),
      'GET /groups/g1/candidates/commands': () =>
        commandCandidates(
          [],
          [
            { name: 'gonggong-team:review-pr', hint: '按团队规范审查 diff' },
            { name: 'gonggong-team:notes', hint: '整理我的笔记', personal: true },
          ],
        ),
    })
    renderAt('/g/g1')
    await screen.findByTestId('bot-reply')
    const box = screen.getByPlaceholderText(
      '输入消息，@ 触发 Bot 或引用文件，/ 查看命令',
    ) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '', selectionStart: 0 } })
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    const list = await screen.findByRole('listbox', { name: '/ 命令' })
    const shortcuts = await within(list).findByRole('group', { name: '快捷指令' })
    expect(
      within(shortcuts)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['/notes整理我的笔记', '/review-pr按团队规范审查 diff'])
    expect(
      within(list)
        .getAllByRole('group')
        .map((g) => g.getAttribute('aria-label')),
    ).toEqual(['快捷指令', '系统命令'])
  })

  it("lists the enabled plugins' chat commands under 创作与插件, ahead of shortcuts and system commands", async () => {
    mockApi({
      ...baseRoutes([group()]),
      'GET /groups/g1/candidates/commands': () =>
        commandCandidates(
          [],
          [{ name: 'gonggong-team:review-pr', hint: '按团队规范审查 diff' }],
          [{ name: 'standup', hint: '按今天的消息写站会小结', plugin: '团队工具' }],
        ),
    })
    renderAt('/g/g1')
    await screen.findByTestId('bot-reply')
    const box = screen.getByPlaceholderText(
      '输入消息，@ 触发 Bot 或引用文件，/ 查看命令',
    ) as HTMLTextAreaElement
    // The previous test's draft may still be `/`.
    fireEvent.change(box, { target: { value: '', selectionStart: 0 } })
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } })
    const list = await screen.findByRole('listbox', { name: '/ 命令' })
    const plugin = await within(list).findByRole('group', { name: '创作与插件' })
    expect(within(plugin).getByRole('option').textContent).toBe('/standup按今天的消息写站会小结 · 团队工具')
    expect(
      within(list)
        .getAllByRole('group')
        .map((g) => g.getAttribute('aria-label')),
    ).toEqual(['创作与插件', '快捷指令', '系统命令'])
    fireEvent.change(box, { target: { value: '/stand', selectionStart: 6 } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('/standup ')
  })

  it('shows a not-found state for groups I am not in', async () => {
    mockApi(baseRoutes([]))
    renderAt('/g/zz')
    expect(await screen.findByText('群不存在或你已不在群内')).toBeTruthy()
    // Says why it may be gone, not the generic "pick a conversation" line.
    expect(screen.getByText('它可能已解散，或你已被移出。')).toBeTruthy()
  })
})

const history = [
  {
    id: 'r1',
    key: 'git.corp/pay/refund',
    url: 'git@git.corp:pay/refund.git',
    name: 'refund',
    lastBranch: 'release',
    lastUsedAt: '2026-09-20T00:00:00Z',
    groups: 3,
    mine: true,
    localPaths: [{ machineId: 'm1', path: '/Users/w/refund' }],
  },
]

/** Opens the repo popover of `scope` and returns it. */
async function openRepoPanel(scope: HTMLElement) {
  const more = within(scope).queryByRole('button', { name: /^更多设置/ })
  if (more?.getAttribute('aria-expanded') === 'false') fireEvent.click(more)
  fireEvent.click(within(scope).getByRole('button', { name: '仓库' }))
  return screen.findByRole('dialog', { name: '选择仓库' })
}

async function addBot(dialog: HTMLElement, name: RegExp) {
  fireEvent.click(within(dialog).getByRole('button', { name: '添加 Bot' }))
  const pick = await screen.findByRole('dialog', { name: '添加 Bot' })
  fireEvent.click(within(pick).getByRole('menuitemcheckbox', { name }))
  fireEvent.click(within(dialog).getByRole('button', { name: '添加 Bot' }))
}

describe('new group dialog', () => {
  it('offers a flat 私聊 tab; 建群 keeps name, bots and members up front and folds the rest', async () => {
    const created = group({
      id: 'd9',
      kind: 'dm',
      name: '小王的 Claude',
      repo: null,
      botIds: ['b1'],
      members: [],
    })
    const calls = mockApi({
      ...baseRoutes([]),
      'POST /groups': () => created,
      'GET /groups/d9/timeline': () => ({ messages: [], runs: [] }),
      'POST /groups/d9/read': () => created,
    })
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    const dialog = await screen.findByRole('dialog', { name: '发起会话' })
    expect(within(dialog).getByRole('tab', { name: '建群' })).toBeTruthy()
    expect(within(dialog).getByRole('tab', { name: '私聊' })).toBeTruthy()
    expect(within(dialog).getByRole('tab', { name: '新建终端' })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '创建群' })).toBeTruthy()

    // Explanations are help tags, not text on screen; 公开频道 and the repo are folded under 更多设置.
    expect(within(dialog).queryByText('团队成员可在「浏览频道」中找到并自行加入')).toBeNull()
    const more = within(dialog).getByRole('button', { name: '更多设置' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(within(dialog).queryByRole('switch', { name: '公开频道' })).toBeNull()
    fireEvent.click(more)
    expect(within(dialog).getByRole('switch', { name: '公开频道' })).toBeTruthy()
    expect(
      within(dialog).getByRole('button', { name: '团队成员可在「浏览频道」中找到并自行加入' }),
    ).toBeTruthy()
    // Developers who opened it find it open next time.
    expect(localStorage.getItem('gg.newGroup.more')).toBe('1')
    fireEvent.click(more)

    fireEvent.click(within(dialog).getByRole('tab', { name: '私聊' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '选择 Bot' }))
    const pick = await screen.findByRole('dialog', { name: '添加 Bot' })
    fireEvent.click(within(pick).getByRole('menuitemcheckbox', { name: /小王的 Claude/ }))
    expect(within(dialog).queryByLabelText('群名称')).toBeNull()
    expect(screen.getByRole('dialog', { name: '发起会话' })).toBe(dialog)
    // My bot's chip opens its working-directory menu; the help tag says where it will work.
    expect(within(dialog).getByRole('button', { name: '小王的 Claude 的工作目录' })).toBeTruthy()
    expect(document.body.textContent).toContain('Claude Code · 王磊 · 目录 自动创建')
    fireEvent.click(within(dialog).getByRole('button', { name: '开始私聊' }))
    expect(await screen.findByRole('heading', { name: '小王的 Claude' })).toBeTruthy()
    expect(calls.find((c) => c.method === 'POST' && c.path === '/groups')?.body).toEqual({
      name: '小王的 Claude',
      kind: 'dm',
      memberIds: [],
      botIds: ['b1'],
      repo: null,
      workspaces: { b1: null },
    })
  })

  it('lets me pick the working directory of my own bot, and only mine', async () => {
    const calls = mockApi({
      ...baseRoutes([]),
      'GET /machines/mc1/dirs': () => ({
        path: '/Users/w/notes',
        entries: [],
        git: null,
        unusable: null,
        roots: ['/'],
        places: [],
        canCreate: false,
      }),
      'POST /groups': () => group({ id: 'g7', name: '笔记' }),
      'GET /groups/g7/timeline': () => ({ messages: [], runs: [] }),
      'POST /groups/g7/read': () => group({ id: 'g7' }),
    })
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    const dialog = await screen.findByRole('dialog', { name: '发起会话' })
    fireEvent.change(within(dialog).getByLabelText('群名称'), { target: { value: '笔记' } })
    await addBot(dialog, /小王的 Claude/)
    await addBot(dialog, /老李的 Codex/)
    expect(within(dialog).queryByRole('button', { name: '老李的 Codex 的工作目录' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: '小王的 Claude 的工作目录' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '选择目录…' }))
    fireEvent.click(await screen.findByRole('button', { name: '选择此目录' }))
    await waitFor(() => expect(dialog.textContent).toContain('Claude Code · 王磊 · 目录 notes'))
    fireEvent.click(within(dialog).getByRole('button', { name: '创建群' }))
    await waitFor(() => expect(calls.some((c) => c.path === '/groups' && c.method === 'POST')).toBe(true))
    expect(calls.find((c) => c.path === '/groups' && c.method === 'POST')?.body).toMatchObject({
      botIds: ['b1', 'b2'],
      workspaces: { b1: '/Users/w/notes' },
    })
  })

  it('focuses the name and creates the group on Enter, only once while the request is out', async () => {
    let reply: (g: GroupDto) => void = () => {}
    const calls = mockApi({
      ...baseRoutes([]),
      'POST /groups': () => new Promise<GroupDto>((r) => (reply = r)),
      'GET /groups/g7/timeline': () => ({ messages: [], runs: [] }),
      'POST /groups/g7/read': () => group({ id: 'g7', name: '退款' }),
    })
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    const dialog = await screen.findByRole('dialog', { name: '发起会话' })
    const name = within(dialog).getByLabelText('群名称')
    expect(document.activeElement).toBe(name)
    fireEvent.change(name, { target: { value: '退款' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: '创建群' }).getAttribute('aria-busy')).toBe('true'),
    )
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/groups')).toHaveLength(1)
    reply(group({ id: 'g7', name: '退款' }))
    expect(await screen.findByRole('heading', { name: '退款' })).toBeTruthy()
  })

  it('makes a DM with a bot shared with me', async () => {
    mockApi({
      ...baseRoutes([]),
      'GET /bots': () => bots.map((b) => (b.id === 'b2' ? { ...b, sharedWith: ['u1'] } : b)),
    })
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    const dialog = await screen.findByRole('dialog', { name: '发起会话' })
    fireEvent.click(within(dialog).getByRole('tab', { name: '私聊' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '选择 Bot' }))
    const pick = await screen.findByRole('dialog', { name: '添加 Bot' })
    fireEvent.click(within(pick).getByRole('menuitemcheckbox', { name: /老李的 Codex/ }))
    expect(within(dialog).getByRole('button', { name: '开始私聊' }).hasAttribute('disabled')).toBe(false)
  })

  it('checks the repo on its own and marks the result on each bot row', async () => {
    const calls = mockApi({
      ...baseRoutes([]),
      'GET /me/git-accounts': () => [],
      'GET /repos': () => history,
      'POST /repos/probe': () =>
        probeRes([{ botId: 'b2', ok: true, usedUrl: 'git@git.corp:pay/refund.git' }], ['main', 'release']),
      'POST /groups': () => group({ id: 'g7' }),
    })
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    const dialog = await screen.findByRole('dialog', { name: '发起会话' })
    await addBot(dialog, /老李的 Codex/)
    // Someone else's Bot (not shared with me) brings its owner in: a group, never a DM.
    expect(within(dialog).getByLabelText('群名称')).toBeTruthy()
    expect(within(dialog).queryByText('将创建与它的私聊，之后不能再加人')).toBeNull()

    const panel = await openRepoPanel(dialog)
    const option = await within(panel).findByRole('option', { name: /pay\/refund/ })
    expect(option.textContent).toContain('3 个群在用 · release · 本机已有')
    fireEvent.mouseDown(option)
    // The repo name fills the empty name field.
    expect((within(dialog).getByLabelText('群名称') as HTMLInputElement).value).toBe('refund')
    expect((within(dialog).getByLabelText('基准分支') as HTMLInputElement).value).toBe('release')
    expect(within(dialog).getByRole('button', { name: '检查中…' }).hasAttribute('disabled')).toBe(true)

    const row = await within(dialog).findByText('可访问 · SSH')
    expect(row.closest('.ng-chip')?.textContent).toContain('老李的 Codex')
    expect(within(dialog).getByText('1 个 Bot 可访问')).toBeTruthy()
    expect(calls.find((c) => c.path === '/repos/probe')?.body).toEqual({
      url: 'git@git.corp:pay/refund.git',
      branch: 'release',
      botIds: ['b2'],
    })

    const people = within(dialog).getByRole('group', { name: '成员' })
    // The owner joins on their own; the help tag says why.
    expect(within(people).getByText('李建国').closest('.ng-chip')?.className).toContain('ng-chip--auto')
    expect(people.textContent).toContain('Bot 主人，自动加入')
    fireEvent.click(within(people).getByRole('button', { name: '添加成员' }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /赵敏/ }))
    fireEvent.click(screen.getByRole('button', { name: '添加 1 人' }))
    expect(within(people).getByRole('button', { name: '移除 赵敏' })).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('switch', { name: '公开频道' }))
    const create = within(dialog).getByRole('button', { name: '创建群' })
    fireEvent.click(create)
    await waitFor(() => expect(calls.some((c) => c.path === '/groups' && c.method === 'POST')).toBe(true))
    expect(calls.find((c) => c.path === '/groups' && c.method === 'POST')?.body).toEqual({
      name: 'refund',
      kind: 'group',
      memberIds: ['u3'],
      botIds: ['b2'],
      repo: { url: 'git@git.corp:pay/refund.git', branch: 'release' },
      workspaces: {},
      protectBase: true,
      visibility: 'public',
    })
  })

  it('creates a Feishu chat with the new group when asked; a failure keeps the group and says how to retry', async () => {
    let feishuFails = false
    const calls = mockApi({
      ...baseRoutes([]),
      'GET /me/git-accounts': () => [],
      'GET /repos': () => [],
      'GET /auth/options': () => ({ registrationOpen: false, feishuLogin: true }),
      'GET /me/feishu': () => ({ identity: { name: '王磊', email: null } }),
      'POST /groups': () => group({ id: 'g7', name: '研发' }),
      'POST /groups/g7/feishu/chat': () =>
        feishuFails ? apiError(400, 'invalid', '飞书主应用没有建群权限') : {},
      'GET /groups/g7/timeline': () => ({ messages: [], runs: [] }),
      'POST /groups/g7/read': () => group({ id: 'g7' }),
    })
    const create = async () => {
      fireEvent.click(screen.getAllByRole('button', { name: '发起会话' })[0]!)
      const dialog = await screen.findByRole('dialog', { name: '发起会话' })
      fireEvent.change(within(dialog).getByLabelText('群名称'), { target: { value: '研发' } })
      const sync = await within(dialog).findByRole('switch', { name: '同时创建飞书群' })
      expect(sync.getAttribute('aria-checked')).toBe('false')
      fireEvent.click(sync)
      fireEvent.click(within(dialog).getByRole('button', { name: '创建群' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '发起会话' })).toBeNull())
    }
    renderAt('/')
    await create()
    expect(calls.filter((c) => c.path === '/groups/g7/feishu/chat' && c.method === 'POST')).toHaveLength(1)
    expect(calls.findIndex((c) => c.path === '/groups' && c.method === 'POST')).toBeLessThan(
      calls.findIndex((c) => c.path === '/groups/g7/feishu/chat'),
    )
    feishuFails = true
    await create()
    await waitFor(() =>
      expect(useToasts.getState().items.map((i) => i.message)).toContain(
        '群已创建，但没能创建飞书群：飞书主应用没有建群权限。可在群设置 › 飞书重试',
      ),
    )
  })

  it('offers the Feishu chat only after the creator binds a Feishu account', async () => {
    mockApi({
      ...baseRoutes([]),
      'GET /me/git-accounts': () => [],
      'GET /repos': () => [],
      'GET /auth/options': () => ({ registrationOpen: false, feishuLogin: true }),
      'GET /me/feishu': () => ({ identity: null }),
    })
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    const dialog = await screen.findByRole('dialog', { name: '发起会话' })
    const sync = await within(dialog).findByRole('switch', { name: '同时创建飞书群' })
    expect(sync.hasAttribute('disabled')).toBe(true)
    expect(within(dialog).getByRole('button', { name: '先绑定飞书 ›' })).toBeTruthy()
  })

  it('creates a group from a Feishu chat: picks the chat, keeps its name editable and reports who was left out', async () => {
    const calls = mockApi({
      ...baseRoutes([]),
      'GET /me/git-accounts': () => [],
      'GET /repos': () => [],
      'GET /auth/options': () => ({ registrationOpen: false, feishuLogin: true }),
      'GET /feishu/chats': () => ({ available: true, chats: [{ chatId: 'oc_1', name: '研发群' }] }),
      'POST /groups/from-feishu': () => ({
        group: group({ id: 'g7', name: '研发' }),
        added: 2,
        skippedUnlinked: 1,
        skippedNotInTeam: 0,
      }),
      'GET /groups/g7/timeline': () => ({ messages: [], runs: [] }),
      'POST /groups/g7/read': () => group({ id: 'g7' }),
    })
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    fireEvent.click(await screen.findByRole('button', { name: '从飞书群创建…' }))
    const dialog = await screen.findByRole('dialog', { name: '从飞书群创建' })
    fireEvent.click(await within(dialog).findByRole('button', { name: '飞书群' }))
    fireEvent.click(await screen.findByText('研发群'))
    const name = within(dialog).getByLabelText('名称') as HTMLInputElement
    expect(name.value).toBe('研发群')
    fireEvent.change(name, { target: { value: '研发' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/groups/from-feishu')?.body).toEqual({
        chatId: 'oc_1',
        name: '研发',
      }),
    )
    await waitFor(() =>
      expect(useToasts.getState().items.map((i) => i.message)).toContain(
        '已创建并关联飞书群，拉入 2 人；1 人未绑定飞书账号，0 人不在本团队',
      ),
    )
  })

  it('opens 从飞书群创建 with the chat from a Feishu card link', async () => {
    mockApi({
      ...baseRoutes([]),
      'GET /feishu/chats': () => ({ available: true, chats: [{ chatId: 'oc_1', name: '研发群' }] }),
    })
    renderAt('/?feishuChat=oc_1')
    const dialog = await screen.findByRole('dialog', { name: '从飞书群创建' })
    await waitFor(() =>
      expect((within(dialog).getByLabelText('名称') as HTMLInputElement).value).toBe('研发群'),
    )
  })

  it('links the chat from a Feishu card to a group I administer instead of creating one', async () => {
    const mine = group({ id: 'g1', name: '退款 v2 迁移' })
    const linked = group({ id: 'g2', name: '已关联', feishu: { chatId: 'oc_x', name: 'x' } })
    const calls = mockApi({
      ...baseRoutes([mine, linked]),
      'GET /feishu/chats': () => ({ available: true, chats: [{ chatId: 'oc_1', name: '研发群' }] }),
      'PUT /groups/g1/feishu': () => ({}),
    })
    renderAt('/?feishuChat=oc_1')
    const dialog = await screen.findByRole('dialog', { name: '从飞书群创建' })
    fireEvent.click(within(dialog).getByRole('radio', { name: '关联到已有群' }))
    fireEvent.click(await within(dialog).findByRole('button', { name: '共工群' }))
    // Groups already linked to a Feishu chat are not offered.
    expect(screen.queryByRole('menuitemcheckbox', { name: '已关联' })).toBeNull()
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: '退款 v2 迁移' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '关联' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT' && c.path === '/groups/g1/feishu')?.body).toEqual({
        chatId: 'oc_1',
      }),
    )
    await waitFor(() => expect(useToasts.getState().items.map((i) => i.message)).toContain('已关联飞书群'))
  })

  it('blocks creating without a name, while checking, and on a missing branch', async () => {
    let answer: (v: unknown) => void = () => {}
    mockApi({
      ...baseRoutes([]),
      'GET /me/git-accounts': () => [],
      'GET /repos': () => [],
      'POST /repos/probe': () => new Promise((r) => (answer = r)),
    })
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    const dialog = await screen.findByRole('dialog', { name: '发起会话' })
    // Someone else's Bot makes it a group, which needs a name.
    await addBot(dialog, /老李的 Codex/)
    fireEvent.change(within(dialog).getByLabelText('群名称'), { target: { value: '仓库协作' } })
    const panel = await openRepoPanel(dialog)
    fireEvent.change(within(panel).getByLabelText('搜索仓库'), {
      target: { value: 'https://git.corp/pay/demo.git' },
    })
    fireEvent.mouseDown(
      await within(panel).findByRole('option', { name: /使用地址 https:\/\/git.corp\/pay\/demo.git/ }),
    )
    expect((within(dialog).getByLabelText('群名称') as HTMLInputElement).value).toBe('仓库协作')
    fireEvent.change(within(dialog).getByLabelText('基准分支'), { target: { value: 'dev' } })
    const checking = await within(dialog).findByRole('button', { name: '检查中…' })
    expect(checking.hasAttribute('disabled')).toBe(true)
    await waitFor(() => expect(answer).not.toBe(undefined))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 450))
      answer(probeRes([{ botId: 'b2', ok: false, reason: 'branch_missing' }], ['main']))
    })
    expect(within(dialog).getByText('分支不存在')).toBeTruthy()
    expect(within(dialog).getAllByText('分支 dev 不存在').length).toBeGreaterThan(0)
    expect(within(dialog).getByRole('button', { name: '创建群' }).hasAttribute('disabled')).toBe(true)

    fireEvent.change(within(dialog).getByLabelText('群名称'), { target: { value: '' } })
    fireEvent.change(within(dialog).getByLabelText('基准分支'), { target: { value: 'main' } })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 450))
      answer(probeRes([{ botId: 'b2', ok: false, reason: 'denied', detail: 'Repository not found.' }]))
    })
    expect(within(dialog).getByText('无权限 · 进群后暂停').getAttribute('title')).toBe(
      'Repository not found.',
    )
    expect(within(dialog).getByText('1 个 Bot 进群后暂停，主人配置凭据后可重新检查')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '创建群' }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(within(dialog).getByLabelText('群名称'), { target: { value: '仓库协作' } })
    expect(within(dialog).getByRole('button', { name: '创建群' }).hasAttribute('disabled')).toBe(false)
  })
})

describe('repo picker', () => {
  const account = {
    id: 'a1',
    provider: 'github',
    baseUrl: 'https://github.com',
    login: 'wanglei',
    status: 'ok',
  }

  it('searches my GitHub repos, defaults to their default branch and lists its branches', async () => {
    localStorage.setItem('gonggong.repoSource', 'a1')
    const calls = mockApi({
      ...baseRoutes([]),
      'GET /me/git-accounts': () => [account, { ...account, id: 'a2', login: 'old', status: 'invalid' }],
      'GET /repos': () => history,
      'GET /git-accounts/a1/repos': () => [
        { fullName: 'acme/shop', url: 'git@github.com:acme/shop.git', defaultBranch: 'trunk', private: true },
      ],
      'GET /git-accounts/a1/branches': () => ['trunk', 'next'],
      'POST /repos/probe': () =>
        probeRes([{ botId: 'b1', ok: true, usedUrl: 'git@github.com:acme/shop.git' }]),
    })
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    const dialog = await screen.findByRole('dialog', { name: '发起会话' })
    const panel = await openRepoPanel(dialog)
    const sources = within(panel).getByRole('radiogroup', { name: '来源' })
    expect(
      within(sources)
        .getAllByRole('radio')
        .map((r) => r.textContent),
    ).toEqual(['最近', 'GitHub'])
    expect(within(sources).getByRole('radio', { name: 'GitHub' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.change(within(panel).getByLabelText('搜索仓库'), { target: { value: 'shop' } })
    await waitFor(() => expect(calls.some((c) => c.path === '/git-accounts/a1/repos?q=shop')).toBe(true))
    const option = await within(panel).findByRole('option', { name: /acme\/shop/ })
    expect(within(option).getByRole('img', { name: '私有' })).toBeTruthy()
    fireEvent.keyDown(within(panel).getByLabelText('搜索仓库'), { key: 'Enter' })

    expect((within(dialog).getByLabelText('基准分支') as HTMLInputElement).value).toBe('trunk')
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/git-accounts/a1/branches?repo=acme%2Fshop&q=')).toBe(true),
    )
    fireEvent.click(within(dialog).getAllByRole('button', { name: '显示选项' }).at(-1)!)
    const branches = await screen.findByRole('listbox', { name: '' })
    expect(
      within(branches)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['trunk', 'next'])

    fireEvent.click(within(dialog).getByRole('button', { name: '仓库' }))
    const again = await screen.findByRole('dialog', { name: '选择仓库' })
    fireEvent.click(within(again).getByRole('radio', { name: '最近' }))
    expect(await within(again).findByRole('option', { name: /pay\/refund/ })).toBeTruthy()
    expect(localStorage.getItem('gonggong.repoSource')).toBe('recent')
    fireEvent.click(within(again).getByRole('button', { name: '不绑定仓库' }))
    expect(within(dialog).getByText('不绑定 · 各 Bot 使用本机目录')).toBeTruthy()
    localStorage.clear()
  })

  it('offers to connect an account when there is none', async () => {
    mockApi({ ...baseRoutes([]), 'GET /me/git-accounts': () => [], 'GET /repos': () => [] })
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    const dialog = await screen.findByRole('dialog', { name: '发起会话' })
    const panel = await openRepoPanel(dialog)
    expect(within(panel).queryByRole('radiogroup', { name: '来源' })).toBeNull()
    expect(await within(panel).findByText('没有匹配的仓库')).toBeTruthy()
    fireEvent.click(within(panel).getByRole('button', { name: '连接 GitHub / GitLab 账号…' }))
    expect(await screen.findByRole('dialog', { name: 'Git 与仓库' })).toBeTruthy()
  })

  it('drops a check once the picked bots change, and offers a retry when the check fails', async () => {
    const answers: ((v: unknown) => void)[] = []
    let fail = false
    const calls = mockApi({
      ...baseRoutes([]),
      'GET /me/git-accounts': () => [],
      'GET /repos': () => history,
      'POST /repos/probe': () => {
        if (fail) throw new Error('offline')
        return new Promise((r) => answers.push(r))
      },
    })
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    const dialog = await screen.findByRole('dialog', { name: '发起会话' })
    const panel = await openRepoPanel(dialog)
    fireEvent.mouseDown(await within(panel).findByRole('option', { name: /pay\/refund/ }))
    await waitFor(() => expect(answers).toHaveLength(1))
    await addBot(dialog, /小王的 Claude/)
    await act(async () => answers[0]!(probeRes([{ botId: 'b1', ok: true }])))
    expect(within(dialog).queryByText(/可访问/)).toBeNull()
    await waitFor(() => expect(answers).toHaveLength(2))
    expect(calls.filter((c) => c.path === '/repos/probe').at(-1)?.body).toMatchObject({ botIds: ['b1'] })

    fail = true
    fireEvent.change(within(dialog).getByLabelText('基准分支'), { target: { value: 'main' } })
    expect(await within(dialog).findByText('网络连接失败，请检查网络后重试')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '创建群' }).hasAttribute('disabled')).toBe(true)
    fail = false
    fireEvent.click(within(dialog).getByRole('button', { name: '重新检查' }))
    await waitFor(() => expect(answers).toHaveLength(3))
  })

  it('follows the repo default branch when the branch field was left as is', async () => {
    const calls = mockApi({
      ...baseRoutes([]),
      'GET /me/git-accounts': () => [],
      'GET /repos': () => [],
      'POST /repos/probe': (body) =>
        (body as { branch: string }).branch === 'master'
          ? probeRes(
              [{ botId: 'b1', ok: true, usedUrl: 'https://git.corp/ops/infra.git' }],
              ['master'],
              'master',
            )
          : probeRes([{ botId: 'b1', ok: false, reason: 'branch_missing' }], ['master'], 'master'),
    })
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    const dialog = await screen.findByRole('dialog', { name: '发起会话' })
    await addBot(dialog, /小王的 Claude/)
    const panel = await openRepoPanel(dialog)
    fireEvent.change(within(panel).getByLabelText('搜索仓库'), {
      target: { value: 'https://git.corp/ops/infra.git' },
    })
    fireEvent.mouseDown(await within(panel).findByRole('option', { name: /使用地址/ }))
    expect(await within(dialog).findByText('可访问 · HTTPS')).toBeTruthy()
    expect((within(dialog).getByLabelText('基准分支') as HTMLInputElement).value).toBe('master')
    expect(
      calls.filter((c) => c.path === '/repos/probe').map((c) => (c.body as { branch: string }).branch),
    ).toEqual(['main', 'master'])
  })
})

describe('repo and workspaces', () => {
  const states = [
    { botId: 'b1', workspace: 'managed', state: 'ready', path: null },
    { botId: 'b2', workspace: 'cd', state: 'failed', path: '/Users/li/pay', reason: 'denied' },
  ].map((s) => ({
    git: null,
    error: null,
    reason: null,
    tier: null,
    model: null,
    effort: null,
    context: null,
    extraDirs: [],
    repoPaths: {},
    ...s,
  }))

  it('opens settings from the header avatar for admins, the info panel otherwise, and members from the header', async () => {
    mockApi({
      ...baseRoutes([group({ notice: '本周冻结主干\n周五发版', noticeHidden: true })]),
      'GET /groups/g1/bot-states': () => states,
    })
    const { unmount } = renderAt('/g/g1')
    const main = screen.getByRole('main')
    fireEvent.click(await within(main).findByRole('button', { name: '打开群设置' }))
    expect(await screen.findByRole('dialog', { name: '基本信息 · 退款 v2 迁移' })).toBeTruthy()
    // Once its banner is hidden, the notice's first line stays in the header as the channel topic.
    expect(within(main).queryByTestId('group-notice')).toBeNull()
    fireEvent.click(within(main).getByRole('button', { name: '本周冻结主干' }))
    expect(await screen.findByRole('complementary', { name: '群设置' })).toBeTruthy()
    fireEvent.click(within(main).getByRole('button', { name: /^群成员：2 人/ }))
    expect(
      await within(screen.getByRole('complementary', { name: '群设置' })).findByText('群成员 · 2'),
    ).toBeTruthy()
    unmount()

    const member = group({
      members: [
        { userId: 'u1', name: '王磊', avatar: null, isAdmin: false },
        { userId: 'u2', name: '李建国', avatar: null, isAdmin: true },
      ],
    })
    mockApi({ ...baseRoutes([member]), 'GET /groups/g1/bot-states': () => states })
    renderAt('/g/g1')
    fireEvent.click(await within(screen.getByRole('main')).findByRole('button', { name: '打开群信息' }))
    expect(await screen.findByRole('complementary', { name: '群设置' })).toBeTruthy()
  })

  it('lets a group admin unbind the repo after confirming', async () => {
    const calls = mockApi({
      ...baseRoutes([group()]),
      'GET /groups/g1/bot-states': () => states,
      'PATCH /groups/g1/repo': () => group({ repo: null }),
    })
    renderAt('/g/g1')
    fireEvent.click(await within(screen.getByRole('main')).findByRole('button', { name: '群设置' }))
    const drawer = await screen.findByRole('complementary', { name: '群设置' })
    fireEvent.click(within(drawer).getByRole('button', { name: /仓库与同步/ }))
    const dialog = await screen.findByRole('dialog', { name: '仓库与同步 · 退款 v2 迁移' })
    fireEvent.click(within(dialog).getByRole('button', { name: '解绑…' }))
    const confirm = await screen.findByRole('alertdialog', { name: /^要解绑仓库 .+ 吗？$/ })
    fireEvent.click(within(confirm).getByRole('button', { name: '解绑仓库' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({
        path: '/groups/g1/repo',
        body: { url: '', branch: '' },
      }),
    )
  })

  it('lets a group admin change the repo, checking it against the group bots', async () => {
    const calls = mockApi({
      ...baseRoutes([group()]),
      'GET /groups/g1/bot-states': () => states,
      'GET /me/git-accounts': () => [],
      'GET /repos': () => [],
      'POST /repos/probe': () =>
        probeRes(
          [
            { botId: 'b1', ok: true, usedUrl: 'git@git.corp:pay/new.git' },
            { botId: 'b2', ok: false, reason: 'offline' },
          ],
          ['dev'],
        ),
      'PATCH /groups/g1/repo': (body) => group({ repo: body as GroupDto['repo'] }),
    })
    renderAt('/g/g1')
    const main = screen.getByRole('main')
    fireEvent.click(await within(main).findByRole('button', { name: '群设置' }))
    const drawer = await screen.findByRole('complementary', { name: '群设置' })
    fireEvent.click(within(drawer).getByRole('button', { name: /仓库与同步/ }))
    const dialog = await screen.findByRole('dialog', { name: '仓库与同步 · 退款 v2 迁移' })
    expect(within(dialog).getByText('pay/refund')).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: '更换…' }))
    const edit = await screen.findByRole('dialog', { name: '更换主仓库' })
    const panel = await openRepoPanel(edit)
    expect(within(panel).queryByRole('button', { name: '不绑定仓库' })).toBeNull()
    fireEvent.change(within(panel).getByLabelText('搜索仓库'), {
      target: { value: 'git@git.corp:pay/new.git' },
    })
    fireEvent.mouseDown(await within(panel).findByRole('option', { name: /使用地址/ }))
    fireEvent.change(within(edit).getByLabelText('基准分支'), { target: { value: 'dev' } })
    expect(await within(edit).findByText('可访问 · SSH')).toBeTruthy()
    expect(within(edit).getByTestId('repo-check-b2').textContent).toContain('离线 · 上线后验证')
    expect(within(edit).getByText('各 Bot 的自动克隆将重建')).toBeTruthy()
    expect(calls.find((c) => c.path === '/repos/probe')?.body).toMatchObject({ botIds: ['b1', 'b2'] })
    fireEvent.click(within(edit).getByRole('button', { name: '更换仓库' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
        url: 'git@git.corp:pay/new.git',
        branch: 'dev',
      }),
    )
    expect(await within(main).findByText('new · dev')).toBeTruthy()
  })

  it('lets a group admin add and remove extra repos beside the main one', async () => {
    const web = { id: 'r9', url: 'https://git.corp/pay/web.git', branch: 'develop' }
    const calls = mockApi({
      ...baseRoutes([group({ extraRepos: [] })]),
      'GET /groups/g1/bot-states': () => states,
      'GET /me/git-accounts': () => [],
      'GET /repos': () => [],
      'POST /repos/probe': () => probeRes([{ botId: 'b1', ok: true, usedUrl: web.url }], ['develop']),
      'POST /groups/g1/repos': () => group({ extraRepos: [web] }),
      'DELETE /groups/g1/repos/r9': () => group({ extraRepos: [] }),
    })
    renderAt('/g/g1')
    fireEvent.click(await within(screen.getByRole('main')).findByRole('button', { name: '群设置' }))
    const drawer = await screen.findByRole('complementary', { name: '群设置' })
    fireEvent.click(within(drawer).getByRole('button', { name: /仓库与同步/ }))
    const dialog = await screen.findByRole('dialog', { name: '仓库与同步 · 退款 v2 迁移' })
    fireEvent.click(within(dialog).getByRole('button', { name: '添加仓库…' }))
    const add = await screen.findByRole('dialog', { name: '添加仓库' })
    const panel = await openRepoPanel(add)
    fireEvent.change(within(panel).getByLabelText('搜索仓库'), { target: { value: web.url } })
    fireEvent.mouseDown(await within(panel).findByRole('option', { name: /使用地址/ }))
    fireEvent.change(within(add).getByLabelText('基准分支'), { target: { value: 'develop' } })
    expect(await within(add).findByText(/1 个 Bot 可访问/)).toBeTruthy()
    fireEvent.click(within(add).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path === '/groups/g1/repos')?.body).toEqual({
        url: web.url,
        branch: 'develop',
      }),
    )
    expect(await within(dialog).findByText('pay/web')).toBeTruthy()
    // With another repo the main one cannot be unbound.
    expect(within(dialog).getByRole('button', { name: '解绑…' }).hasAttribute('disabled')).toBe(true)

    fireEvent.click(within(dialog).getByRole('button', { name: '移除仓库 pay/web' }))
    const confirm = await screen.findByRole('alertdialog', { name: '要移除仓库 pay/web 吗？' })
    fireEvent.click(within(confirm).getByRole('button', { name: '移除' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true))
    await waitFor(() => expect(within(dialog).queryAllByText('pay/web')).toEqual([]))
  })

  it('changes an extra repo to another URL of the same repo (ssh → http)', async () => {
    const web = { id: 'r9', url: 'git@git.corp:pay/web.git', branch: 'develop' }
    const http = 'http://git.corp/pay/web.git'
    const calls = mockApi({
      ...baseRoutes([group({ extraRepos: [web] })]),
      'GET /groups/g1/bot-states': () => states,
      'GET /me/git-accounts': () => [],
      'GET /repos': () => [],
      'POST /repos/probe': () => probeRes([{ botId: 'b1', ok: true, usedUrl: http }], ['develop']),
      'PATCH /groups/g1/repos/r9': () => group({ extraRepos: [{ ...web, id: 'r10', url: http }] }),
    })
    renderAt('/g/g1')
    fireEvent.click(await within(screen.getByRole('main')).findByRole('button', { name: '群设置' }))
    const drawer = await screen.findByRole('complementary', { name: '群设置' })
    fireEvent.click(within(drawer).getByRole('button', { name: /仓库与同步/ }))
    const dialog = await screen.findByRole('dialog', { name: '仓库与同步 · 退款 v2 迁移' })
    fireEvent.click(within(dialog).getByRole('button', { name: '更改仓库 pay/web' }))
    const edit = await screen.findByRole('dialog', { name: '更改仓库 pay/web' })
    const panel = await openRepoPanel(edit)
    fireEvent.change(within(panel).getByLabelText('搜索仓库'), { target: { value: http } })
    fireEvent.mouseDown(await within(panel).findByRole('option', { name: /使用地址/ }))
    expect(await within(edit).findByText(/1 个 Bot 可访问/)).toBeTruthy()
    fireEvent.click(within(edit).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ url: http, branch: 'develop' }),
    )
    expect(calls.some((c) => c.method === 'POST' && c.path === '/groups/g1/repos')).toBe(false)
  })

  it('shows every member where each bot works; only the owner can move it', async () => {
    const calls = mockApi({
      ...baseRoutes([group({ members: [{ userId: 'u1', name: '王磊', avatar: null, isAdmin: false }] })]),
      'GET /groups/g1/bot-states': () => states,
      'POST /groups/g1/bots/b2/recheck': () => ({}),
    })
    renderAt('/g/g1')
    const main = screen.getByRole('main')
    fireEvent.click(await within(main).findByRole('button', { name: '群设置' }))
    const drawer = await screen.findByRole('complementary', { name: '群设置' })
    fireEvent.click(within(drawer).getByRole('button', { name: /^Bot/ }))
    const card = await within(drawer).findByTestId('bot-b2')
    expect(card.textContent).toContain('主人 李建国')
    expect(card.textContent).toContain('已暂停 · 无权限')
    expect(within(card).queryByRole('button', { name: '重新检查' })).toBeNull()
    expect(within(drawer).getByTestId('bot-b1').textContent).toContain('自动克隆 · 就绪')

    fireEvent.click(within(within(drawer).getByTestId('bot-b1')).getByRole('button', { name: '工作区…' }))
    const mine = await screen.findByRole('dialog', { name: '小王的 Claude 的工作区' })
    expect(within(mine).getByRole('button', { name: '更改…' })).toBeTruthy()
    fireEvent.click(within(mine).getByRole('button', { name: '完成' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '小王的 Claude 的工作区' })).toBeNull())
    fireEvent.click(within(card).getByRole('button', { name: '工作区…' }))
    const theirs = await screen.findByRole('dialog', { name: '老李的 Codex 的工作区' })
    expect(within(theirs).queryByRole('button', { name: '更改…' })).toBeNull()
    expect(calls.some((c) => c.path.endsWith('/recheck'))).toBe(false)
  })

  it('lets an admin recheck a paused bot', async () => {
    const calls = mockApi({
      ...baseRoutes([group()]),
      'GET /groups/g1/bot-states': () => states,
      'POST /groups/g1/bots/b2/recheck': () => ({}),
    })
    renderAt('/g/g1')
    const main = screen.getByRole('main')
    fireEvent.click(await within(main).findByRole('button', { name: '群设置' }))
    const drawer = await screen.findByRole('complementary', { name: '群设置' })
    fireEvent.click(within(drawer).getByRole('button', { name: /^Bot/ }))
    const theirs = await within(drawer).findByTestId('bot-b2')
    fireEvent.click(within(theirs).getByRole('button', { name: '重新检查' }))
    await waitFor(() => expect(calls.some((c) => c.path === '/groups/g1/bots/b2/recheck')).toBe(true))
  })

  it('locks repo binding for non-admins: the settings dialog only reads it', async () => {
    mockApi(baseRoutes([group({ members: [{ userId: 'u1', name: '王磊', avatar: null, isAdmin: false }] })]))
    renderAt('/g/g1')
    const main = screen.getByRole('main')
    fireEvent.click(await within(main).findByRole('button', { name: '群设置' }))
    const drawer = await screen.findByRole('complementary', { name: '群设置' })
    fireEvent.click(within(drawer).getByRole('button', { name: /仓库与同步/ }))
    const dialog = await screen.findByRole('dialog', { name: '仓库与同步 · 退款 v2 迁移' })
    expect(within(dialog).queryByRole('button', { name: '更换…' })).toBeNull()
    expect(
      (within(dialog).getByRole('switch', { name: '禁止直推基准分支' }) as HTMLInputElement).disabled,
    ).toBe(true)
  })
})

describe('machine terminals', () => {
  const space: TerminalSpaceDto = {
    id: 's1',
    machineId: 'mc1',
    machineName: 'wanglei-mbp',
    name: '运维脚本',
    cwd: '/Users/w/code/ops',
    createdAt: '2026-09-20T00:00:00.000Z',
    lastActiveAt: '2026-09-30T00:00:00.000Z',
  }

  it('lists one under 终端 below the conversations, and opens nothing but its terminal', async () => {
    const calls = mockApi({
      ...baseRoutes([group({ lastAt: '2026-09-25T00:00:00.000Z' })]),
      'GET /terminal-spaces': () => [space],
      'DELETE /terminal-spaces/s1': () => null,
    })
    renderAt('/g/g1')
    const row = await screen.findByTestId('terminal-item-s1')
    expect(row.textContent).toContain('运维脚本')
    expect(row.textContent).toContain('wanglei-mbp · ')
    expect(within(screen.getByRole('group', { name: '终端' })).getByTestId('terminal-item-s1')).toBe(row)
    expect(within(screen.getByRole('group', { name: '频道' })).getByTestId('group-item-g1')).toBeTruthy()

    fireEvent.click(row)
    const main = screen.getByRole('main')
    expect(await within(main).findByRole('heading', { name: '运维脚本' })).toBeTruthy()
    expect(within(main).getByText('wanglei-mbp · /Users/w/code/ops')).toBeTruthy()
    expect(within(main).getByTestId('terminal-body').textContent).toBe('s1')
    expect(within(main).queryByPlaceholderText(/输入消息/)).toBeNull()

    fireEvent.click(within(main).getByRole('button', { name: '删除终端' }))
    const confirm = await screen.findByRole('alertdialog', { name: /删除终端「运维脚本」/ })
    fireEvent.click(within(confirm).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(screen.queryByTestId('terminal-item-s1')).toBeNull())
    expect(calls).toContainEqual(expect.objectContaining({ method: 'DELETE', path: '/terminal-spaces/s1' }))
  })

  it('creates one from the plus dialog on a capable machine of mine', async () => {
    const calls = mockApi({
      ...baseRoutes([group()]),
      'GET /machines': () => [{ ...machine, features: ['terminal-v2', 'terminal-dir'] }],
      'GET /terminal-spaces': () => [],
      'POST /terminal-spaces': (b) => ({ ...space, id: 's9', ...(b as object) }),
    })
    renderAt('/g/g1')
    fireEvent.click(screen.getByRole('button', { name: '发起会话' }))
    fireEvent.click(await screen.findByRole('tab', { name: '新建终端' }))
    const dialog = await screen.findByRole('dialog', { name: '新建终端' })
    await waitFor(() => expect(within(dialog).getByText('wanglei-mbp')).toBeTruthy())
    fireEvent.change(within(dialog).getByLabelText('目录'), { target: { value: '/Users/w/code/ops' } })
    expect((within(dialog).getByLabelText('名称') as HTMLInputElement).value).toBe('ops')
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    expect(await within(screen.getByRole('main')).findByRole('heading', { name: 'ops' })).toBeTruthy()
    expect(calls.find((c) => c.method === 'POST' && c.path === '/terminal-spaces')?.body).toEqual({
      machineId: 'mc1',
      cwd: '/Users/w/code/ops',
      name: 'ops',
    })
    expect(screen.getByTestId('terminal-item-s9')).toBeTruthy()
  })
})

describe('machine admin tabs', () => {
  const admin: MachineDto = { ...machine, features: ['machineAdmin'], daemonVersion: '0.4.4' }

  it("shows the machine's 工作区 by group, deletes the picked ones after warning of unpushed work, and reads its logs", async () => {
    const day = 24 * 3600_000
    const ws = (o: Record<string, unknown>) => ({
      groupId: 'g1',
      groupName: '退款 v2 迁移',
      dm: false,
      botId: 'b1',
      botName: '小王的 Claude',
      kind: 'managed',
      size: 1024,
      state: 'idle',
      lastUsedAt: null,
      changes: null,
      ...o,
    })
    const entries = [
      ws({ path: '/h/.gonggong/workspaces/g1/b1/refund', size: 5 * 1024 * 1024, state: 'running' }),
      ws({
        botId: 'b2',
        botName: '小李的 Codex',
        path: '/h/.gonggong/workspaces/g1/b2/refund',
        lastUsedAt: Date.now() - 40 * day,
        changes: { uncommitted: 0, unpushed: 0 },
      }),
      ws({
        groupId: 'g0',
        groupName: null,
        botName: null,
        path: '/h/.gonggong/workspaces/g0/b1/refund',
        state: 'removed',
        changes: { uncommitted: 2, unpushed: 1 },
      }),
      ws({
        groupId: 'g0',
        groupName: null,
        botId: 'b3',
        botName: null,
        kind: 'empty',
        path: '/h/.gonggong/workspaces/g0/b3/_empty',
        state: 'unused',
      }),
      ws({ groupId: 'dm1', dm: true, kind: 'cd', path: '/Users/w/code', size: null }),
    ]
    const calls = mockApi({
      ...baseRoutes([]),
      'GET /machines': () => [admin],
      'GET /client-downloads': () => ({ version: '0.4.5', builds: [], desktop: [] }),
      'GET /machines/mc1/workspaces': () => ({
        entries,
        disk: { free: 20 * 1024 ** 3, total: 100 * 1024 ** 3 },
      }),
      'POST /machines/mc1/workspaces/delete': () => null,
      'GET /machines/mc1/logs': () => ({
        lines: [{ level: 'warn', text: '10:23:01 WARN  tunnel token [REDACTED]' }],
      }),
    })
    renderAt('/machine/mc1')
    const page = await screen.findByRole('region', { name: '电脑详情' })
    expect(await within(page).findByText('可升级到 0.4.5')).toBeTruthy()

    fireEvent.click(within(page).getByRole('tab', { name: '工作区' }))
    const list = await within(page).findByRole('region', { name: '工作区' })
    expect(await within(list).findByText('5.0 MB')).toBeTruthy()
    expect(within(list).getByText('合计占用 5.0 MB')).toBeTruthy()
    expect(within(list).getByText('磁盘剩余 20 GB / 共 100 GB')).toBeTruthy()
    // Removed, unused and the one idle for 40 days; the running one and the /cd dir are never counted.
    expect(within(list).getByText('可释放 3.0 KB')).toBeTruthy()
    expect(within(list).getByText('退款 v2 迁移')).toBeTruthy()
    expect(within(list).getByText('已删除的群')).toBeTruthy()
    expect(within(list).getByText('私聊')).toBeTruthy()
    expect(within(list).getByText('40 天前使用')).toBeTruthy()
    expect(within(list).getByText('2 个未提交 · 1 个未推送')).toBeTruthy()
    expect(within(list).queryByText('0 个未提交 · 0 个未推送')).toBeNull()
    // Slimming needs storageAdmin.
    expect(within(list).queryByRole('button', { name: '瘦身' })).toBeNull()
    // Only removed and unused hosted workspaces can be picked.
    expect(within(list).getAllByRole('checkbox')).toHaveLength(2)

    for (const box of within(list).getAllByRole('checkbox', { name: '已删除的 Bot' })) fireEvent.click(box)
    fireEvent.click(within(list).getByRole('button', { name: '删除所选' }))
    const confirm = await screen.findByRole('alertdialog', { name: '要删除所选的 2 个工作区吗？' })
    expect(
      within(confirm).getByText('/h/.gonggong/workspaces/g0/b1/refund（2 个未提交 · 1 个未推送）'),
    ).toBeTruthy()
    fireEvent.click(within(confirm).getByRole('button', { name: '删除' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/machines/mc1/workspaces/delete').map((c) => c.body)).toEqual([
        { groupId: 'g0', botId: 'b1', path: '/h/.gonggong/workspaces/g0/b1/refund' },
        { groupId: 'g0', botId: 'b3', path: '/h/.gonggong/workspaces/g0/b3/_empty' },
      ]),
    )

    fireEvent.click(within(page).getByRole('tab', { name: '诊断' }))
    expect(await within(page).findByText(/tunnel token \[REDACTED\]/)).toBeTruthy()
    expect(within(page).getByText('v0.4.4')).toBeTruthy()
    expect(calls.map((c) => c.path)).toContain('/machines/mc1/logs?level=info&limit=300')
  })

  it('slims an idle hosted workspace with git gc when the daemon has storageAdmin', async () => {
    const entry = {
      groupId: 'g1',
      groupName: '退款 v2 迁移',
      dm: false,
      botId: 'b1',
      botName: '小王的 Claude',
      kind: 'managed',
      path: '/h/.gonggong/workspaces/g1/b1/refund',
      size: 9 * 1024 * 1024,
      state: 'idle',
      lastUsedAt: null,
      changes: null,
    }
    const calls = mockApi({
      ...baseRoutes([]),
      'GET /machines': () => [{ ...admin, features: ['machineAdmin', 'storageAdmin'] }],
      'GET /client-downloads': () => ({ version: '0.4.4', builds: [], desktop: [] }),
      'GET /machines/mc1/workspaces': () => ({
        entries: [
          entry,
          { ...entry, botId: 'b2', path: '/h/.gonggong/workspaces/g1/b2/refund', state: 'running' },
        ],
        disk: null,
      }),
      'POST /machines/mc1/workspaces/gc': () => ({ before: 9 * 1024 * 1024, after: 3 * 1024 * 1024 }),
    })
    renderAt('/machine/mc1')
    const page = await screen.findByRole('region', { name: '电脑详情' })
    fireEvent.click(await within(page).findByRole('tab', { name: '工作区' }))
    const list = await within(page).findByRole('region', { name: '工作区' })
    // A running workspace is never slimmed.
    fireEvent.click(await within(list).findByRole('button', { name: '瘦身' }))
    await waitFor(() => expect(useToasts.getState().items.map((i) => i.message)).toContain('已释放 6.0 MB'))
    expect(calls.find((c) => c.path === '/machines/mc1/workspaces/gc')?.body).toEqual({
      groupId: 'g1',
      botId: 'b1',
      path: entry.path,
    })
    expect(calls.filter((c) => c.path === '/machines/mc1/workspaces').length).toBe(2)
  })
})
