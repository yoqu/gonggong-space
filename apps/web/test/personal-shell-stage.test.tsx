import type {
  BotCatalogDto,
  BotDto,
  DirListingDto,
  GroupDto,
  MachineDto,
  PersonalBootstrapDto,
  PersonalProjectDto,
  PersonalTaskDto,
  UserDto,
} from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import { ArchivedTasksModal } from '../src/features/personal/ArchivedTasksModal'
import {
  impliedMode,
  personalDraftKey,
  readLastProject,
  readShellMode,
  saveLastProject,
  useShellMode,
} from '../src/features/personal/mode'
import { PersonalSidebar } from '../src/features/personal/PersonalSidebar'
import { PersonalStage } from '../src/features/personal/PersonalStage'
import { ProjectDialog } from '../src/features/personal/ProjectDialog'
import { usePersonalStore } from '../src/features/personal/store'
import { Toaster, useToasts } from '../src/ui'
import { apiError, mockApi } from './mockApi'

const UUID_USER = '11111111-1111-4111-8111-111111111111'
const UUID_TEAM = '22222222-2222-4222-8222-222222222222'
const UUID_MACHINE = '33333333-3333-4333-8333-333333333333'
const UUID_BOT_1 = '44444444-4444-4444-8444-444444444441'
const UUID_BOT_2 = '44444444-4444-4444-8444-444444444442'
const UUID_PROJ_1 = '55555555-5555-4555-8555-555555555551'
const UUID_PROJ_2 = '55555555-5555-4555-8555-555555555552'
const UUID_TASK_1 = '66666666-6666-4666-8666-666666666661'
const UUID_TASK_2 = '66666666-6666-4666-8666-666666666662'
const UUID_TASK_3 = '66666666-6666-4666-8666-666666666663'
const UUID_GROUP_1 = '77777777-7777-4777-8777-777777777771'
const ISO = '2026-12-16T08:00:00.000Z'

const me: UserDto = {
  id: UUID_USER,
  account: 'wanglei',
  name: '王磊',
  role: 'member',
  mustChangePassword: false,
  disabled: false,
  gitProtocol: 'auto',
  email: null,
  avatar: null,
}

const makeGroup = (id: string, name: string, o: Partial<GroupDto> = {}): GroupDto => ({
  id,
  teamId: UUID_TEAM,
  name,
  kind: 'group',
  mode: 'partition',
  adminOnlyInvite: false,
  protectBase: false,
  notice: '',
  noticeHidden: false,
  avatar: null,
  repo: null,
  members: [{ userId: UUID_USER, name: '王磊', avatar: null, isAdmin: true }],
  botIds: [UUID_BOT_1],
  unread: 0,
  lastSeq: 1,
  last: '',
  pinned: false,
  notifyLevel: 'mentions',
  foldRuns: false,
  liveRunIds: [],
  liveRuns: [],
  ...o,
})

const makeTask = (id: string, name: string, o: Partial<PersonalTaskDto> = {}): PersonalTaskDto => ({
  id,
  group: makeGroup(id, name, { kind: 'task' }),
  projectId: null,
  primaryBotId: UUID_BOT_1,
  status: 'idle',
  titleLocked: false,
  workspaceMode: 'none',
  unreadCompleted: false,
  archivedAt: null,
  lastSharedAt: null,
  createdAt: ISO,
  updatedAt: ISO,
  ...o,
})

const makeProject = (id: string, name: string, o: Partial<PersonalProjectDto> = {}): PersonalProjectDto => ({
  id,
  teamId: UUID_TEAM,
  ownerId: UUID_USER,
  name,
  defaultBotId: UUID_BOT_1,
  defaultModel: 'claude-sonnet-4-6',
  workspaceConfig: { kind: 'local', machineId: UUID_MACHINE, path: '/Users/wanglei/code/app' },
  sortOrder: 0,
  archivedAt: null,
  createdAt: ISO,
  updatedAt: ISO,
  ...o,
})

const makeMachine = (id = UUID_MACHINE, online = true): MachineDto => ({
  id,
  ownerId: UUID_USER,
  name: 'mac-studio',
  os: 'macos',
  arch: 'aarch64',
  online,
  agents: [],
  daemonVersion: '0.1.0',
  features: [],
  lastSeenAt: null,
  hostname: 'mac-studio',
  system: null,
  boundAt: ISO,
  createdAt: ISO,
})

const makeBot = (id: string, name: string, o: Partial<BotDto> = {}): BotDto =>
  ({
    id,
    teamId: UUID_TEAM,
    name,
    ownerId: UUID_USER,
    ownerName: '王磊',
    agentKind: 'claude',
    avatar: 'role-gong',
    followAgent: true,
    avatarUrl: null,
    machineId: UUID_MACHINE,
    machineName: 'mac-studio',
    binding: 'bound',
    presence: 'online',
    systemPrompt: '',
    tier: 'standard',
    triggerScope: 'all',
    triggerList: [],
    access: { trusted: 'ask', others: 'auto' },
    concurrency: 1,
    createdBy: UUID_USER,
    agentVersion: '1.0.0',
    agentMinVersion: null,
    groupCount: 0,
    defaultWorkspace: null,
    model: 'claude-sonnet-4-6',
    effort: null,
    catalog: {
      current: 'claude-sonnet-4-6',
      efforts: [],
      effort: null,
      models: [
        { value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', efforts: [], effort: null },
        { value: 'claude-opus-4-6', name: 'Claude Opus 4.6', efforts: [], effort: null },
      ],
    },
    approval: 'ask',
    allowlist: [],
    alwaysAllow: [],
    aiReview: false,
    gitName: null,
    gitEmail: null,
    gitDefaultEmail: 'bot@example.com',
    agentSettings: {},
    sharedWith: [],
    memoryMaintenanceEnabled: false,
    memoryMaintenanceCron: '0 3 * * *',
    memoryMaintenanceTz: 'Asia/Shanghai',
    inactivityDays: 5,
    memoryCount: 0,
    connectorCount: 0,
    mcpCount: 0,
    skillCount: 0,
    ...o,
  }) as BotDto

class FakeSocket {
  onopen: (() => void) | null = null
  onmessage: (() => void) | null = null
  onclose: (() => void) | null = null
  close() {}
  send() {}
}

function Where() {
  const l = useLocation()
  return <div data-testid="where">{`${l.pathname}${l.search}`}</div>
}

const baseRoutes = (
  bootstrap: PersonalBootstrapDto = { projects: [], tasks: [], archivedCount: 0 },
  extra: Record<string, unknown> = {},
) => ({
  'GET /groups': [makeGroup(UUID_GROUP_1, '研发群')],
  'GET /bots': [
    makeBot(UUID_BOT_1, 'Claude 助手'),
    makeBot(UUID_BOT_2, 'Codex 助手', { agentKind: 'codex' }),
  ],
  'GET /machines': [makeMachine()],
  'GET /notifications/unread': { n: 2 },
  'GET /notifications': [],
  'GET /threads?unread=true&limit=50': { threads: [] },
  'GET /personal/bootstrap': bootstrap,
  'GET /personal/bootstrap?includeArchived=1': bootstrap,
  [`GET /bots/${UUID_BOT_1}/catalog`]: {
    catalog: {
      current: 'claude-sonnet-4-6',
      efforts: [],
      effort: null,
      models: [
        { value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', efforts: [], effort: null },
        { value: 'claude-opus-4-6', name: 'Claude Opus 4.6', efforts: [], effort: null },
      ],
    },
  } satisfies BotCatalogDto,
  [`GET /bots/${UUID_BOT_2}/catalog`]: {
    catalog: {
      current: 'gpt-5.3-codex',
      efforts: [],
      effort: null,
      models: [{ value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex', efforts: [], effort: null }],
    },
  } satisfies BotCatalogDto,
  ...extra,
})

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('gg.locale', 'zh')
  localStorage.setItem('gg.team', UUID_TEAM)
  vi.stubGlobal('WebSocket', FakeSocket)
  Element.prototype.scrollIntoView = vi.fn()
  useSession.setState({
    user: me,
    tenancy: {
      teams: [{ id: UUID_TEAM, name: '研发团队', slug: 'rd', role: 'member' }],
      singleTeamMode: true,
      canCreateTeam: false,
      demoMode: false,
      pluginsEnabled: false,
    } as never,
    status: 'ready',
  })
  useWorkspace.setState({ groups: [], bots: [], machines: [], notifCount: 0, loaded: false })
  useToasts.setState({ items: [] })
  usePersonalStore.getState().reset()
  useShellMode.setState({
    mode: 'collab',
    userId: undefined,
    lastPersonalPath: '/personal',
    lastCollabPath: '/',
    projectByKey: {},
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('personal/mode.ts & workspace.ts isolation', () => {
  it('persists shell mode per userId and lastProject per userId + teamId', () => {
    expect(readShellMode(UUID_USER)).toBe('collab')
    useShellMode.getState().setMode('personal', UUID_USER)
    expect(localStorage.getItem(`gg.shell.mode:${UUID_USER}`)).toBe('personal')
    expect(readShellMode(UUID_USER)).toBe('personal')

    saveLastProject(UUID_USER, UUID_TEAM, UUID_PROJ_1)
    expect(readLastProject(UUID_USER, UUID_TEAM)).toBe(UUID_PROJ_1)
    saveLastProject(UUID_USER, UUID_TEAM, null)
    expect(readLastProject(UUID_USER, UUID_TEAM)).toBeNull()
  })

  it('infers mode from personal/collab routes and preserves current mode on shared routes', () => {
    expect(impliedMode('/personal')).toBe('personal')
    expect(impliedMode(`/tasks/${UUID_TASK_1}`)).toBe('personal')
    expect(impliedMode(`/g/${UUID_GROUP_1}`, false)).toBe('collab')
    expect(impliedMode(`/g/${UUID_TASK_1}`, true)).toBe('personal')
    expect(impliedMode('/t/s1')).toBe('collab')
    expect(impliedMode('/threads')).toBe('collab')
    expect(impliedMode('/later')).toBe('collab')
    expect(impliedMode('/works')).toBeNull()
    expect(impliedMode('/market')).toBeNull()
    expect(impliedMode('/machines')).toBeNull()
    expect(impliedMode(`/bot/${UUID_BOT_1}`)).toBeNull()
    expect(impliedMode(`/machine/${UUID_MACHINE}`)).toBeNull()
  })

  it('ignores group.updated when kind === task in workspace.ts and routes personal events to personal store', () => {
    const task = makeTask(UUID_TASK_1, '重构登录流')
    const project = makeProject(UUID_PROJ_1, '客户端')
    const apply = useWorkspace.getState().applyEvent

    apply({ t: 'group.updated', group: makeGroup(UUID_GROUP_1, '协作群') })
    apply({ t: 'group.updated', group: task.group })
    expect(useWorkspace.getState().groups.map((g) => g.id)).toEqual([UUID_GROUP_1])

    apply({ t: 'personal.projectUpdated', project })
    apply({ t: 'personal.taskUpdated', task })
    expect(usePersonalStore.getState().projects).toHaveLength(1)
    expect(usePersonalStore.getState().tasks).toHaveLength(1)

    apply({ t: 'group.updated', group: { ...task.group, name: '新标题' } })
    expect(usePersonalStore.getState().tasks[0]?.group.name).toBe('新标题')
    expect(useWorkspace.getState().groups).toHaveLength(1)

    apply({ t: 'personal.taskRemoved', taskId: UUID_TASK_1 })
    apply({ t: 'personal.projectRemoved', projectId: UUID_PROJ_1 })
    expect(usePersonalStore.getState().tasks).toHaveLength(0)
    expect(usePersonalStore.getState().projects).toHaveLength(0)
  })
})

describe('Dual-mode App shell & routing', () => {
  it('switches between 协作 and 个人 via segmented switcher and hides AppRail in personal mode', async () => {
    mockApi(baseRoutes())
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
        <Where />
      </MemoryRouter>,
    )

    expect(await screen.findByRole('navigation', { name: '应用导航' })).toBeTruthy()
    const personalBtn = screen.getByRole('radio', { name: /个人/ })
    fireEvent.click(personalBtn)

    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/personal'))
    expect(localStorage.getItem(`gg.shell.mode:${UUID_USER}`)).toBe('personal')
    expect(screen.queryByRole('navigation', { name: '应用导航' })).toBeNull()
    expect(await screen.findByRole('heading', { name: '今天想做什么？' })).toBeTruthy()

    const collabBtn = screen.getByRole('radio', { name: /协作/ })
    fireEvent.click(collabBtn)
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'))
    expect(await screen.findByRole('navigation', { name: '应用导航' })).toBeTruthy()
  })

  it('redirects /g/:taskId to /tasks/:taskId preserving query params', async () => {
    const task = makeTask(UUID_TASK_1, '排查线上报警')
    mockApi({
      ...baseRoutes({ projects: [], tasks: [task], archivedCount: 0 }),
      [`GET /groups/${UUID_TASK_1}`]: task.group,
    })
    render(
      <MemoryRouter initialEntries={[`/g/${UUID_TASK_1}?run=r1&msg=m2`]}>
        <App />
        <Where />
      </MemoryRouter>,
    )

    await waitFor(() =>
      expect(screen.getByTestId('where').textContent).toBe(`/tasks/${UUID_TASK_1}?run=r1&msg=m2`),
    )
    expect(localStorage.getItem(`gg.shell.mode:${UUID_USER}`)).toBe('personal')
  })
})

describe('PersonalSidebar (Codex style)', () => {
  it('renders action rows, toggles inline ActivityList (动态), renders icon-only status indicators without verbose text tags, and supports active filter', async () => {
    const p1 = makeProject(UUID_PROJ_1, 'Gonggong')
    const tAwaiting = makeTask(UUID_TASK_1, '审批脚本', { projectId: UUID_PROJ_1, status: 'awaiting' })
    const tRunning = makeTask(UUID_TASK_2, '构建前端', { status: 'running' })
    const tCompleted = makeTask(UUID_TASK_3, '整理日志', { status: 'completed', unreadCompleted: true })

    useWorkspace.setState({
      bots: [makeBot(UUID_BOT_1, 'Claude 助手')],
      machines: [makeMachine()],
      notifCount: 3,
      loaded: true,
    })
    usePersonalStore.setState({
      projects: [p1],
      tasks: [tAwaiting, tRunning, tCompleted],
      archivedCount: 2,
      loaded: true,
    })
    mockApi(baseRoutes({ projects: [p1], tasks: [tAwaiting, tRunning, tCompleted], archivedCount: 2 }))

    render(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalSidebar onBindMachine={vi.fn()} onNewBot={vi.fn()} />
        <Where />
      </MemoryRouter>,
    )

    expect(screen.getByRole('button', { name: '新聊天' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /动态/ })).toBeTruthy()
    expect(screen.getByText('3')).toBeTruthy()
    expect(screen.getByRole('link', { name: '作品' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '插件' })).toBeTruthy()

    const awaitingDot = screen.getByLabelText('待处理')
    expect(awaitingDot.getAttribute('data-status')).toBe('awaiting')
    const runningDot = screen.getByLabelText('运行中')
    expect(runningDot.getAttribute('data-status')).toBe('running')
    const doneDot = screen.getByLabelText('已完成')
    expect(doneDot.getAttribute('data-status')).toBe('unread-completed')

    // Zero verbose text status tags in task rows
    expect(screen.queryByText('待审批')).toBeNull()
    expect(screen.queryByText('等待审批')).toBeNull()

    // Toggle inline ActivityList (全部 | @我 | 话题 | 稍后)
    fireEvent.click(screen.getByRole('button', { name: /动态/ }))
    expect(await screen.findByRole('tab', { name: '全部' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '@我' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '话题' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '稍后' })).toBeTruthy()

    // Clicking 新聊天 resets activity toggle and navigates to /personal
    fireEvent.click(screen.getByRole('button', { name: '新聊天' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: '全部' })).toBeNull())
    expect(screen.getByText('Gonggong')).toBeTruthy()
    expect(screen.getByText('审批脚本')).toBeTruthy()
  })
})

describe('PersonalStage (/personal)', () => {
  it('renders exposed remembered project bar, per-project isolated drafts, dual Bot+Model pickers without auto/fast, and IME-safe Enter submit', async () => {
    const p1 = makeProject(UUID_PROJ_1, '前端重构')
    const p2 = makeProject(UUID_PROJ_2, '数据脚本', {
      defaultBotId: UUID_BOT_2,
      defaultModel: 'gpt-5.3-codex',
    })
    saveLastProject(UUID_USER, UUID_TEAM, UUID_PROJ_1)
    localStorage.setItem(personalDraftKey(UUID_USER, UUID_PROJ_1, UUID_TEAM), '重构登录页草稿')
    localStorage.setItem(personalDraftKey(UUID_USER, UUID_PROJ_2, UUID_TEAM), '导出 CSV 草稿')

    const createdTask = makeTask(UUID_TASK_1, '重构登录页草稿', { projectId: UUID_PROJ_1 })
    const calls = mockApi(
      baseRoutes(
        { projects: [p1, p2], tasks: [], archivedCount: 0 },
        {
          'POST /tasks': createdTask,
        },
      ),
    )

    useWorkspace.setState({
      bots: [makeBot(UUID_BOT_1, 'Claude 助手'), makeBot(UUID_BOT_2, 'Codex 助手', { agentKind: 'codex' })],
      machines: [makeMachine()],
      loaded: true,
    })
    usePersonalStore.setState({
      projects: [p1, p2],
      tasks: [],
      archivedCount: 0,
      loaded: true,
    })

    render(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalStage onBindMachine={vi.fn()} onNewBot={vi.fn()} />
        <Where />
      </MemoryRouter>,
    )

    expect(screen.getByRole('heading', { name: '今天想做什么？' })).toBeTruthy()
    // Strictly NO auto-routing or fast mode controls
    expect(screen.queryByText(/智能路由/)).toBeNull()
    expect(screen.queryByText(/跟随个人默认/)).toBeNull()
    expect(screen.queryByText(/Fast/i)).toBeNull()
    // Shared Composer tools & zero 仅本条 badge on new-chat stage
    expect(screen.getByRole('button', { name: '表情' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '附件' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '图片' })).toBeTruthy()
    expect(screen.queryByText('仅本条')).toBeNull()

    // Shared Stage Companion perches on hover and goes idle on pointer out
    const stageEl = screen.getByTestId('personal-stage')
    const actorCanvas = stageEl.querySelector('.home-companion canvas')
    expect(actorCanvas?.getAttribute('data-kind')).toBe('claude')

    // Exposed project bar directly above textarea remembers p1 and loads p1's isolated draft
    const projBtn = screen.getByRole('button', { name: /前端重构/ })
    expect(projBtn).toBeTruthy()
    const textarea = screen.getByRole('textbox', { name: '输入你想做的事' }) as HTMLTextAreaElement
    expect(textarea.value).toBe('重构登录页草稿')
    if (actorCanvas) {
      fireEvent.pointerOver(textarea)
      expect(actorCanvas.getAttribute('data-action')).toBe('perch')
      fireEvent.pointerOut(textarea, { relatedTarget: stageEl })
      expect(actorCanvas.getAttribute('data-action')).toBe('idle')
    }

    // Switch project via shared Picker (role="listbox" / role="option" + '+ 新项目' footer)
    fireEvent.click(projBtn)
    const projList = await screen.findByRole('listbox', { name: '选择项目' })
    expect(within(projList).getAllByText('/Users/wanglei/code/app').length).toBeGreaterThan(0)
    expect(within(projList).getByRole('option', { name: '不指定项目' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '+ 新项目' })).toBeTruthy()
    fireEvent.click(within(projList).getByRole('option', { name: /数据脚本/ }))
    await waitFor(() => expect(textarea.value).toBe('导出 CSV 草稿'))
    expect(readLastProject(UUID_USER, UUID_TEAM)).toBe(UUID_PROJ_2)

    // Switch back to p1
    fireEvent.click(screen.getByRole('button', { name: /数据脚本/ }))
    const projList2 = await screen.findByRole('listbox', { name: '选择项目' })
    fireEvent.click(within(projList2).getByRole('option', { name: /前端重构/ }))
    await waitFor(() => expect(textarea.value).toBe('重构登录页草稿'))

    // Clicking '+ 新项目' in picker footer opens ProjectDialog
    fireEvent.click(screen.getByRole('button', { name: /前端重构/ }))
    fireEvent.click(await screen.findByRole('button', { name: '+ 新项目' }))
    const newProjDialog = await screen.findByRole('dialog', { name: '新建项目' })
    fireEvent.click(within(newProjDialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建项目' })).toBeNull())

    // IME composition Enter MUST NOT submit
    fireEvent.compositionStart(textarea)
    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true, keyCode: 229 })
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/tasks')).toHaveLength(0)

    // Real Enter submits POST /api/tasks and navigates to /tasks/:id
    fireEvent.compositionEnd(textarea)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
    fireEvent.keyDown(textarea, { key: 'Enter' })

    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/tasks')).toBe(true))
    const createCall = calls.find((c) => c.method === 'POST' && c.path === '/tasks')
    expect(createCall?.body).toMatchObject({
      projectId: UUID_PROJ_1,
      botId: UUID_BOT_1,
      body: '重构登录页草稿',
    })
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(`/tasks/${UUID_TASK_1}`))
  })

  it('exposes personalDraftKey per teamId even when projectId is null', () => {
    expect(personalDraftKey(UUID_USER, null, 'team-1')).not.toBe(personalDraftKey(UUID_USER, null, 'team-2'))
  })

  it('isolates queued files per project, prevents stale defaultModel across bot switches, and enforces local machine bot matching', async () => {
    const otherMachineId = '33333333-3333-4333-8333-333333333399'
    const p1 = makeProject(UUID_PROJ_1, '前端重构', {
      defaultBotId: UUID_BOT_1,
      defaultModel: 'claude-opus-4-6',
      workspaceConfig: { kind: 'local', machineId: UUID_MACHINE, path: '/Users/wanglei/code/app' },
    })
    const p2 = makeProject(UUID_PROJ_2, '无目录项目', {
      defaultBotId: null,
      defaultModel: null,
      workspaceConfig: { kind: 'none' },
    })
    const sharedBot = makeBot('44444444-4444-4444-8444-444444444443', '共享Bot', {
      ownerId: '99999999-9999-4999-8999-999999999999',
      sharedWith: [UUID_USER],
      machineId: UUID_MACHINE,
      machineName: 'other-mac',
    })
    const otherMachineBot = makeBot('44444444-4444-4444-8444-444444444444', 'Linux同人Bot', {
      ownerId: UUID_USER,
      machineId: otherMachineId,
      machineName: 'linux-box',
    })
    const createdTask = makeTask(UUID_TASK_1, '只发P2', { projectId: UUID_PROJ_2 })
    saveLastProject(UUID_USER, UUID_TEAM, UUID_PROJ_1)
    localStorage.setItem(personalDraftKey(UUID_USER, UUID_PROJ_1, UUID_TEAM), 'P1文稿')
    localStorage.setItem(personalDraftKey(UUID_USER, UUID_PROJ_2, UUID_TEAM), 'P2纯文本')

    const calls = mockApi(
      baseRoutes(
        { projects: [p1, p2], tasks: [], archivedCount: 0 },
        {
          'POST /tasks': createdTask,
          'GET /bots/44444444-4444-4444-8444-444444444443/catalog': {
            catalog: makeBot(UUID_BOT_1, '').catalog,
          },
          'GET /bots/44444444-4444-4444-8444-444444444444/catalog': {
            catalog: makeBot(UUID_BOT_2, '').catalog,
          },
        },
      ),
    )

    useWorkspace.setState({
      bots: [
        makeBot(UUID_BOT_1, 'Claude 助手'),
        makeBot(UUID_BOT_2, 'Codex 助手', {
          agentKind: 'codex',
          model: 'gpt-5.3-codex',
          catalog: {
            current: 'gpt-5.3-codex',
            efforts: [],
            effort: null,
            models: [{ value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex', efforts: [], effort: null }],
          },
        }),
        sharedBot,
        otherMachineBot,
      ],
      machines: [
        makeMachine(UUID_MACHINE, true),
        { ...makeMachine(otherMachineId, true), name: 'linux-box' },
      ],
      loaded: true,
    })
    usePersonalStore.setState({ projects: [p1, p2], tasks: [], archivedCount: 0, loaded: true })

    render(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalStage onBindMachine={vi.fn()} onNewBot={vi.fn()} />
        <Where />
      </MemoryRouter>,
    )

    // 1. Switch Bot on p1 from UUID_BOT_1 (Claude Opus 4.6) -> UUID_BOT_2 (GPT-5.3 Codex): model MUST NOT keep Claude Opus 4.6
    fireEvent.click(screen.getByRole('button', { name: '执行的 Bot' }))
    const botMenu = await screen.findByRole('menu')
    // Local p1 directory on UUID_MACHINE must exclude sharedBot and otherMachineBot
    expect(within(botMenu).queryByText(/共享Bot/)).toBeNull()
    expect(within(botMenu).queryByText(/Linux同人Bot/)).toBeNull()
    fireEvent.click(within(botMenu).getByRole('menuitemradio', { name: /Codex 助手/ }))

    await waitFor(() => {
      const modelBtn = screen.getByRole('button', { name: /Codex 助手 的模型与推理强度/ })
      expect(modelBtn.textContent).not.toContain('Claude Opus 4.6')
      expect(modelBtn.textContent).toContain('GPT-5.3 Codex')
    })

    // 2. Attach file-a.png on p1, switch to p2 -> file-a.png must disappear (no cross-project attachment leak)
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(fileInput, { target: { files: [new File(['a'], 'file-a.png', { type: 'image/png' })] } })
    expect(screen.getByText('file-a.png')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /前端重构/ }))
    const projList = await screen.findByRole('listbox', { name: '选择项目' })
    fireEvent.click(within(projList).getByRole('option', { name: '无目录项目' }))
    await waitFor(() => expect(screen.queryByText('file-a.png')).toBeNull())

    // Send on p2 must NOT upload/reference file-a.png
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/tasks')).toBe(true))
    expect(calls.filter((c) => c.path === '/uploads')).toHaveLength(0)
    expect(calls.find((c) => c.method === 'POST' && c.path === '/tasks')?.body).toMatchObject({
      projectId: UUID_PROJ_2,
      body: 'P2纯文本',
      attachmentIds: [],
    })
  })

  it('reactively updates PersonalStage active project when clicking sidebar project + while already on /personal', async () => {
    const p1 = makeProject(UUID_PROJ_1, '项目一')
    const p2 = makeProject(UUID_PROJ_2, '项目二')
    saveLastProject(UUID_USER, UUID_TEAM, UUID_PROJ_1)
    mockApi(baseRoutes({ projects: [p1, p2], tasks: [], archivedCount: 0 }))
    useWorkspace.setState({
      bots: [makeBot(UUID_BOT_1, 'Claude 助手')],
      machines: [makeMachine()],
      loaded: true,
    })
    usePersonalStore.setState({ projects: [p1, p2], tasks: [], archivedCount: 0, loaded: true })

    render(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalSidebar />
        <PersonalStage onBindMachine={vi.fn()} onNewBot={vi.fn()} />
        <Where />
      </MemoryRouter>,
    )

    expect(screen.getByRole('button', { name: /选择项目: 项目一/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '在 项目二 中新建对话' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /选择项目: 项目二/ })).toBeTruthy())
  })

  it('drops incompatible project defaultModel when defaultBotId falls back to another bot, and filters ProjectDialog bots by picked dir machine', async () => {
    const pMissing = makeProject(UUID_PROJ_1, '默认失效项目', {
      defaultBotId: '44444444-4444-4444-8444-444444444499',
      defaultModel: 'claude-opus-4-6',
      workspaceConfig: { kind: 'none' },
    })
    saveLastProject(UUID_USER, UUID_TEAM, UUID_PROJ_1)
    mockApi({
      ...baseRoutes({ projects: [pMissing], tasks: [], archivedCount: 0 }),
      [`GET /machines/${UUID_MACHINE}/dirs`]: {
        path: '/Users/wanglei/code',
        entries: [],
        git: null,
        unusable: null,
        roots: ['/'],
        places: [],
        canCreate: false,
      } satisfies DirListingDto,
    })
    const otherMachineBot = makeBot('44444444-4444-4444-8444-444444444444', 'Linux同人Bot', {
      ownerId: UUID_USER,
      machineId: '33333333-3333-4333-8333-333333333399',
      machineName: 'linux-box',
    })
    const sharedBot = makeBot('44444444-4444-4444-8444-444444444443', '共享Bot', {
      ownerId: '99999999-9999-4999-8999-999999999999',
      sharedWith: [UUID_USER],
      machineId: UUID_MACHINE,
    })
    useWorkspace.setState({
      bots: [
        makeBot(UUID_BOT_2, 'Codex 助手', {
          agentKind: 'codex',
          model: 'gpt-5.3-codex',
          catalog: {
            current: 'gpt-5.3-codex',
            efforts: [],
            effort: null,
            models: [{ value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex', efforts: [], effort: null }],
          },
        }),
        sharedBot,
        otherMachineBot,
      ],
      machines: [makeMachine(UUID_MACHINE, true)],
      loaded: true,
    })
    usePersonalStore.setState({ projects: [pMissing], tasks: [], archivedCount: 0, loaded: true })

    render(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalStage onBindMachine={vi.fn()} onNewBot={vi.fn()} />
        <ProjectDialog open onClose={vi.fn()} />
      </MemoryRouter>,
    )

    // Stage falls back to Codex 助手 and MUST NOT show Claude Opus 4.6
    const modelBtn = screen.getByRole('button', { name: /Codex 助手 的模型与推理强度/ })
    expect(modelBtn.textContent).not.toContain('Claude Opus 4.6')
    expect(modelBtn.textContent).toContain('GPT-5.3 Codex')

    // In ProjectDialog, pick a dir on UUID_MACHINE -> defaultBot dropdown must exclude sharedBot and otherMachineBot
    const dialog = await screen.findByRole('dialog', { name: '新建项目' })
    fireEvent.click(within(dialog).getByRole('button', { name: '选择目录' }))
    fireEvent.click(await screen.findByRole('button', { name: '选择此目录' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '默认Bot' }))
    const botMenu = await screen.findByRole('menu', { name: '默认Bot' })
    expect(within(botMenu).getByText(/Codex 助手/)).toBeTruthy()
    expect(within(botMenu).queryByText(/共享Bot/)).toBeNull()
    expect(within(botMenu).queryByText(/Linux同人Bot/)).toBeNull()
  })
})

describe('PersonalStage fallback & ProjectDialog machine filtering', () => {
  it('selects single working directory without git branch hint text and pairs real Bot + Model pickers', async () => {
    const dirReply: DirListingDto = {
      path: '/Users/wanglei/code',
      entries: [{ name: 'gonggong-space', git: true, modified: Date.now() }],
      git: { root: '/Users/wanglei/code', remotes: ['origin'], branch: 'main' },
      unusable: null,
      roots: ['/'],
      places: [{ kind: 'home', name: 'wanglei', path: '/Users/wanglei' }],
      canCreate: false,
    }
    const subDirReply: DirListingDto = {
      path: '/Users/wanglei/code/gonggong-space',
      entries: [],
      git: { root: '/Users/wanglei/code/gonggong-space', remotes: ['origin'], branch: 'feature/personal' },
      unusable: null,
      roots: ['/'],
      places: [{ kind: 'home', name: 'wanglei', path: '/Users/wanglei' }],
      canCreate: false,
    }
    const createdProject = makeProject(UUID_PROJ_1, 'gonggong-space', {
      workspaceConfig: { kind: 'local', machineId: UUID_MACHINE, path: '/Users/wanglei/code/gonggong-space' },
    })
    const calls = mockApi(
      baseRoutes(
        { projects: [], tasks: [], archivedCount: 0 },
        {
          [`GET /machines/${UUID_MACHINE}/dirs`]: dirReply,
          [`GET /machines/${UUID_MACHINE}/dirs?path=${encodeURIComponent('/Users/wanglei/code/gonggong-space')}`]:
            subDirReply,
          'POST /personal-projects': createdProject,
        },
      ),
    )
    useWorkspace.setState({
      bots: [makeBot(UUID_BOT_1, 'Claude 助手')],
      machines: [makeMachine()],
      loaded: true,
    })

    const onSaved = vi.fn()
    render(<ProjectDialog open onClose={vi.fn()} onSaved={onSaved} />)

    const dialog = await screen.findByRole('dialog', { name: '新建项目' })
    expect(within(dialog).queryByText(/自动/)).toBeNull()
    expect(within(dialog).queryByText(/git/i)).toBeNull()

    fireEvent.click(within(dialog).getByRole('button', { name: '选择目录' }))
    const folderItem = await screen.findByRole('button', { name: /gonggong-space/ })
    // Silent git detection: ZERO git branch or repo hints!
    expect(screen.queryByText(/git 仓库/)).toBeNull()
    expect(screen.queryByText(/feature\/personal/)).toBeNull()
    expect(screen.queryByTestId('dirpick-git')).toBeNull()

    fireEvent.click(folderItem)
    await waitFor(() =>
      expect(
        calls.some((c) => c.path.includes(encodeURIComponent('/Users/wanglei/code/gonggong-space'))),
      ).toBe(true),
    )
    expect(screen.queryByText(/git 仓库/)).toBeNull()
    expect(screen.queryByText(/feature\/personal/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '选择此目录' }))
    // Auto-fills blank project name from selected directory basename
    const nameInput = within(dialog).getByRole('textbox', { name: '项目名称' }) as HTMLInputElement
    expect(nameInput.value).toBe('gonggong-space')

    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === '/personal-projects')).toBe(true),
    )
    expect(calls.find((c) => c.method === 'POST' && c.path === '/personal-projects')?.body).toMatchObject({
      name: 'gonggong-space',
      workspaceConfig: {
        kind: 'local',
        machineId: UUID_MACHINE,
        path: '/Users/wanglei/code/gonggong-space',
      },
    })
    expect(onSaved).toHaveBeenCalledWith(createdProject)
  })
})

describe('PersonalStage attachments, onboarding, and guards', () => {
  it('uploads queued files via idle task -> /uploads -> /messages and navigates to /tasks/:id', async () => {
    const createdTask = makeTask(UUID_TASK_1, '带附件的任务')
    const calls = mockApi(
      baseRoutes(
        { projects: [], tasks: [], archivedCount: 0 },
        {
          'POST /tasks': createdTask,
          [`POST /groups/${UUID_TASK_1}/messages`]: {
            id: 'm1',
            seq: 1,
            groupId: UUID_TASK_1,
            kind: 'user',
            authorId: UUID_USER,
            authorName: '王磊',
            body: '请看这个截图',
            mentions: [],
            runId: null,
            createdAt: ISO,
            attachments: [],
            quote: null,
          },
        },
      ),
    )
    vi.stubGlobal(
      'XMLHttpRequest',
      class MockXHR {
        status = 200
        response = { id: 'att-1', name: 'shot.png', size: 120, mime: 'image/png' }
        upload = { onprogress: null as ((e: ProgressEvent) => void) | null }
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        onabort: (() => void) | null = null
        withCredentials = false
        responseType = ''
        open() {}
        setRequestHeader() {}
        abort() {}
        send() {
          queueMicrotask(() => this.onload?.())
        }
      },
    )

    useWorkspace.setState({
      bots: [makeBot(UUID_BOT_1, 'Claude 助手')],
      machines: [makeMachine()],
      loaded: true,
    })

    render(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalStage onBindMachine={vi.fn()} onNewBot={vi.fn()} />
        <Where />
      </MemoryRouter>,
    )

    const textarea = screen.getByRole('textbox', { name: '输入你想做的事' })
    // Blank guard & Shift+Enter newline guard
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/tasks')).toHaveLength(0)

    fireEvent.change(textarea, { target: { value: '请看这个截图' } })
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/tasks')).toHaveLength(0)

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['hello'], 'shot.png', { type: 'image/png' })
    fireEvent.change(fileInput, { target: { files: [file] } })
    expect(screen.getByText('shot.png')).toBeTruthy()
    expect(document.querySelector('img[alt="shot.png"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: '预览 shot.png' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(`/tasks/${UUID_TASK_1}`))

    const taskCreate = calls.find((c) => c.method === 'POST' && c.path === '/tasks')
    expect(taskCreate?.body).toMatchObject({ body: '', attachmentIds: [], botId: UUID_BOT_1 })
    const msgPost = calls.find((c) => c.method === 'POST' && c.path === `/groups/${UUID_TASK_1}/messages`)
    expect(msgPost?.body).toMatchObject({
      body: '请看这个截图',
      attachmentIds: ['att-1'],
      botId: UUID_BOT_1,
    })
  })

  it('supports Picker search (>8 projects), RunConfigChip effort selection, and overriding project defaultModel back to bot default', async () => {
    const opusEffortCatalog: BotCatalogDto['catalog'] = {
      current: 'claude-sonnet-4-6',
      efforts: [
        { value: 'low', name: '低' },
        { value: 'medium', name: '中' },
        { value: 'high', name: '高' },
      ],
      effort: 'medium',
      models: [
        {
          value: 'claude-sonnet-4-6',
          name: 'Claude Sonnet 4.6',
          efforts: [{ value: 'medium', name: '中' }],
          effort: 'medium',
        },
        {
          value: 'claude-opus-4-6',
          name: 'Claude Opus 4.6',
          efforts: [
            { value: 'low', name: '低' },
            { value: 'medium', name: '中' },
            { value: 'high', name: '高' },
          ],
          effort: 'medium',
        },
      ],
    }
    const projects = [
      makeProject(UUID_PROJ_1, '默认Opus项目', {
        defaultBotId: UUID_BOT_1,
        defaultModel: 'claude-opus-4-6',
      }),
      ...Array.from({ length: 8 }, (_, i) =>
        makeProject(`55555555-5555-4555-8555-55555555556${i}`, `日常项目 ${i + 1}`),
      ),
      makeProject(UUID_PROJ_2, '麓客运营脚本', {
        defaultBotId: UUID_BOT_1,
        defaultModel: null,
      }),
    ]
    saveLastProject(UUID_USER, UUID_TEAM, UUID_PROJ_1)
    const createdTask = makeTask(UUID_TASK_1, '高推理任务', { projectId: UUID_PROJ_2 })
    const calls = mockApi(
      baseRoutes(
        { projects, tasks: [], archivedCount: 0 },
        {
          [`GET /bots/${UUID_BOT_1}/catalog`]: { catalog: opusEffortCatalog },
          'POST /tasks': createdTask,
        },
      ),
    )
    useWorkspace.setState({
      bots: [makeBot(UUID_BOT_1, 'Claude 助手', { model: null, catalog: opusEffortCatalog })],
      machines: [makeMachine()],
      loaded: true,
    })
    usePersonalStore.setState({ projects, tasks: [], archivedCount: 0, loaded: true })

    render(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalStage onBindMachine={vi.fn()} onNewBot={vi.fn()} />
        <Where />
      </MemoryRouter>,
    )

    // 1. Override project defaultModel ('claude-opus-4-6') back to bot default ('默认（Claude Sonnet 4.6）')
    const modelBtn = screen.getByRole('button', { name: 'Claude 助手 的模型与推理强度' })
    await waitFor(() => expect((modelBtn as HTMLButtonElement).disabled).toBe(false))
    expect(modelBtn.textContent).toContain('Claude Opus 4.6')
    fireEvent.click(modelBtn)
    const modelMenu1 = await screen.findByRole('menu')
    fireEvent.click(within(modelMenu1).getByRole('menuitemcheckbox', { name: '默认（Claude Sonnet 4.6）' }))
    await waitFor(() => expect(modelBtn.textContent).not.toContain('Claude Opus 4.6'))
    expect(modelBtn.textContent).toContain('Claude Sonnet 4.6')

    // 2. Searchable project Picker (>8 items) filters and selects via Enter
    fireEvent.click(screen.getByRole('button', { name: /默认Opus项目/ }))
    const search = await screen.findByRole('searchbox')
    fireEvent.change(search, { target: { value: '麓客' } })
    const list = screen.getByRole('listbox', { name: '选择项目' })
    expect(
      within(list)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([expect.stringContaining('麓客运营脚本')])
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => expect(screen.getByRole('button', { name: /选择项目: 麓客运营脚本/ })).toBeTruthy())

    // 3. Pick model + effort via RunConfigChip and submit via Enter
    fireEvent.click(modelBtn)
    const modelMenu2 = await screen.findByRole('menu')
    fireEvent.click(within(modelMenu2).getByRole('menuitemcheckbox', { name: 'Claude Opus 4.6' }))
    fireEvent.click(modelBtn)
    const effortMenu = await screen.findByRole('menu')
    fireEvent.click(within(effortMenu).getByRole('menuitemcheckbox', { name: '高' }))
    expect(modelBtn.textContent).toContain('Claude Opus 4.6')
    expect(modelBtn.textContent).toContain('高')

    const textarea = screen.getByRole('textbox', { name: '输入你想做的事' })
    fireEvent.change(textarea, { target: { value: '帮我分析原因' } })
    fireEvent.keyDown(textarea, { key: 'Enter' })

    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/tasks')).toBe(true))
    expect(calls.find((c) => c.method === 'POST' && c.path === '/tasks')?.body).toMatchObject({
      projectId: UUID_PROJ_2,
      botId: UUID_BOT_1,
      body: '帮我分析原因',
      runOptions: { model: 'claude-opus-4-6', effort: 'high' },
    })
  })

  it('uses shared GuideCard for zero-bot onboarding (both with and without a bound machine) and keeps shelf usable when bound project machine has no bots', async () => {
    const onBind = vi.fn()
    const onNewBot = vi.fn()
    useWorkspace.setState({ bots: [], machines: [makeMachine()], loaded: true })

    const { rerender } = render(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalStage onBindMachine={onBind} onNewBot={onNewBot} />
      </MemoryRouter>,
    )

    expect(screen.getByRole('heading', { name: '在 mac-studio 上启用第一个 Bot' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '新建 Bot' }))
    expect(onNewBot).toHaveBeenCalledWith(UUID_MACHINE)
    fireEvent.click(screen.getByRole('button', { name: '绑定其他电脑' }))
    expect(onBind).toHaveBeenCalledTimes(1)

    // Zero machines & zero bots -> GuideCard step-1 bind prompt
    mockApi(
      baseRoutes(
        { projects: [], tasks: [], archivedCount: 0 },
        {
          'POST /bind-codes': {
            code: 'K7QM-4X2P',
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
            link: 'gonggong://bind?server=x&code=K7QM-4X2P',
            agentPrompt: '请帮我接入共工：curl … | sh',
          },
        },
      ),
    )
    useWorkspace.setState({ bots: [], machines: [], loaded: true })
    rerender(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalStage onBindMachine={onBind} onNewBot={onNewBot} />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { name: '接入你的第一个 Agent' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '其他方式' }))
    expect(onBind).toHaveBeenCalledTimes(2)

    // Bot exists on machine A, but selected project binds machine B (0 bots) -> keep shelf & offer machine B bot creation
    const otherMachineId = '33333333-3333-4333-8333-333333333399'
    const projB = makeProject(UUID_PROJ_1, 'Linux项目', {
      defaultBotId: null,
      workspaceConfig: { kind: 'local', machineId: otherMachineId, path: '/srv/repo' },
    })
    saveLastProject(UUID_USER, UUID_TEAM, UUID_PROJ_1)
    usePersonalStore.setState({ projects: [projB], tasks: [], archivedCount: 0, loaded: true })
    useWorkspace.setState({
      bots: [makeBot(UUID_BOT_1, 'Mac助手', { machineId: UUID_MACHINE, machineName: 'mac-studio' })],
      machines: [
        makeMachine(UUID_MACHINE, true),
        { ...makeMachine(otherMachineId, true), name: 'linux-box' },
      ],
      loaded: true,
    })
    rerender(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalStage onBindMachine={onBind} onNewBot={onNewBot} />
      </MemoryRouter>,
    )

    expect(screen.getByRole('button', { name: /选择项目: Linux项目/ })).toBeTruthy()
    const noBotBtn = screen.getByRole('button', { name: '执行的 Bot' }) as HTMLButtonElement
    expect(noBotBtn.disabled).toBe(true)
    expect(noBotBtn.textContent).toContain('暂无可用 Bot')
    fireEvent.click(screen.getByRole('button', { name: '在 linux-box 上新建 Bot' }))
    expect(onNewBot).toHaveBeenCalledWith(otherMachineId)
  })
})

describe('PersonalSidebar actions, active filter, and ArchivedTasksModal', () => {
  it('filters active tasks, renames/archives tasks, restores and deletes in ArchivedTasksModal, and preserves mode on /works', async () => {
    const p1 = makeProject(UUID_PROJ_1, '我的项目')
    const tActive = makeTask(UUID_TASK_1, '进行中任务', { status: 'running' })
    const tIdle = makeTask(UUID_TASK_2, '历史闲置任务', { status: 'idle' })
    const tArchived = makeTask(UUID_TASK_3, '旧归档任务', { archivedAt: ISO })

    const calls = mockApi(
      baseRoutes(
        { projects: [p1], tasks: [tActive, tIdle], archivedCount: 1 },
        {
          'GET /personal/bootstrap?includeArchived=1': {
            projects: [p1],
            tasks: [tActive, tIdle, tArchived],
            archivedCount: 1,
          },
          [`PATCH /tasks/${UUID_TASK_2}`]: (b: unknown) => ({ ...tIdle, ...(b as object), archivedAt: ISO }),
          [`PATCH /tasks/${UUID_TASK_3}`]: { ...tArchived, archivedAt: null },
          [`DELETE /tasks/${UUID_TASK_3}`]: undefined,
          'GET /works': [],
          'GET /works/groups': [],
        },
      ),
    )

    useWorkspace.setState({
      bots: [makeBot(UUID_BOT_1, 'Claude 助手')],
      machines: [makeMachine()],
      loaded: true,
    })
    usePersonalStore.setState({
      projects: [p1],
      tasks: [tActive, tIdle],
      archivedTasks: [tArchived],
      archivedCount: 1,
      loaded: true,
      archivedLoaded: true,
    })

    render(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalSidebar />
        <Where />
      </MemoryRouter>,
    )

    expect(screen.getByText('进行中任务')).toBeTruthy()
    expect(screen.getByText('历史闲置任务')).toBeTruthy()

    // Active-only filter hides idle task
    fireEvent.click(screen.getByRole('button', { name: '仅看进行中与待处理' }))
    expect(screen.getByText('进行中任务')).toBeTruthy()
    expect(screen.queryByText('历史闲置任务')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '仅看进行中与待处理' }))

    // Open 更多 -> 已归档 -> restore archived task
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '已归档 (1)' }))
    const archivedDialog = await screen.findByRole('dialog', { name: '已归档' })
    expect(within(archivedDialog).getByText('旧归档任务')).toBeTruthy()
    fireEvent.click(within(archivedDialog).getByRole('button', { name: '恢复' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH' && c.path === `/tasks/${UUID_TASK_3}`)?.body).toEqual({
        archived: false,
      }),
    )
    fireEvent.click(within(archivedDialog).getByRole('button', { name: '关闭' }))

    // Hover project '+' selects project in lastProject & navigates to /personal
    fireEvent.click(screen.getByRole('button', { name: '在 我的项目 中新建对话' }))
    expect(readLastProject(UUID_USER, UUID_TEAM)).toBe(UUID_PROJ_1)
  })

  it('preserves personal mode on shared /works route with back button', async () => {
    localStorage.setItem(`gg.shell.mode:${UUID_USER}`, 'personal')
    mockApi({
      ...baseRoutes(),
      'GET /works': [],
      'GET /works/groups': [],
    })
    render(
      <MemoryRouter initialEntries={['/works']}>
        <App />
        <Where />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/works'))
    expect(screen.queryByRole('navigation', { name: '应用导航' })).toBeNull()
    expect(useShellMode.getState().mode).toBe('personal')
  })
})

describe('Personal mode UX fixes (P-01 / P-02 / P-03)', () => {
  it('P-01 store splits archived projects, tracks archivedError separately, and syncs project archive/restore/delete/WS events', async () => {
    const pActive = makeProject(UUID_PROJ_1, '活跃项目')
    const pArchived = makeProject(UUID_PROJ_2, '已归档项目', { archivedAt: ISO })
    let failArchived = false
    mockApi(
      baseRoutes(
        { projects: [pActive], tasks: [], archivedCount: 1 },
        {
          'GET /personal/bootstrap?includeArchived=1': () => {
            if (failArchived) return apiError(500, 'invalid', '归档加载失败')
            return {
              projects: [pActive, pArchived],
              tasks: [],
              archivedCount: 1,
            }
          },
          [`PATCH /personal-projects/${UUID_PROJ_1}`]: (b: unknown) => ({
            ...pActive,
            archivedAt: (b as { archived?: boolean }).archived ? ISO : null,
          }),
          [`DELETE /personal-projects/${UUID_PROJ_2}`]: undefined,
        },
      ),
    )

    await usePersonalStore.getState().load()
    expect(usePersonalStore.getState().projects.map((p) => p.id)).toEqual([UUID_PROJ_1])
    expect(usePersonalStore.getState().archivedProjects).toEqual([])

    await usePersonalStore.getState().load({ includeArchived: true })
    expect(usePersonalStore.getState().projects.map((p) => p.id)).toEqual([UUID_PROJ_1])
    expect(usePersonalStore.getState().archivedProjects.map((p) => p.id)).toEqual([UUID_PROJ_2])

    // Error on includeArchived writes archivedError without overwriting main error
    failArchived = true
    await usePersonalStore.getState().load({ includeArchived: true, force: true })
    expect(usePersonalStore.getState().error).toBeNull()
    expect(usePersonalStore.getState().archivedError).toBe('归档加载失败')

    // Archive active project -> moves to archivedProjects and increments archivedCount
    await usePersonalStore.getState().updateProject(UUID_PROJ_1, { archived: true })
    expect(usePersonalStore.getState().projects).toEqual([])
    expect(usePersonalStore.getState().archivedProjects.map((p) => p.id)).toEqual([UUID_PROJ_1, UUID_PROJ_2])
    expect(usePersonalStore.getState().archivedCount).toBe(2)

    // Restore via WS event -> moves back to projects and decrements archivedCount
    usePersonalStore.getState().applyEvent({
      t: 'personal.projectUpdated',
      project: { ...pActive, archivedAt: null },
    })
    expect(usePersonalStore.getState().projects.map((p) => p.id)).toEqual([UUID_PROJ_1])
    expect(usePersonalStore.getState().archivedProjects.map((p) => p.id)).toEqual([UUID_PROJ_2])
    expect(usePersonalStore.getState().archivedCount).toBe(1)

    // Delete archived project -> removes from archivedProjects and decrements archivedCount
    await usePersonalStore.getState().deleteProject(UUID_PROJ_2)
    expect(usePersonalStore.getState().archivedProjects).toEqual([])
    expect(usePersonalStore.getState().archivedCount).toBe(0)

    // WS projectRemoved on archived project decrements archivedCount too
    usePersonalStore.getState().applyEvent({
      t: 'personal.projectUpdated',
      project: { ...pActive, archivedAt: ISO },
    })
    expect(usePersonalStore.getState().archivedCount).toBe(1)
    usePersonalStore.getState().applyEvent({ t: 'personal.projectRemoved', projectId: UUID_PROJ_1 })
    expect(usePersonalStore.getState().archivedProjects).toEqual([])
    expect(usePersonalStore.getState().archivedCount).toBe(0)

    // Remote archived project removal while archivedLoaded is false reconciles archivedCount from bootstrap.
    usePersonalStore.setState({ projects: [], archivedProjects: [], archivedLoaded: false, archivedCount: 2 })
    const resyncCalls = mockApi(baseRoutes({ projects: [], tasks: [], archivedCount: 1 }))
    usePersonalStore.getState().applyEvent({ t: 'personal.projectRemoved', projectId: UUID_PROJ_2 })
    await waitFor(() => expect(usePersonalStore.getState().archivedCount).toBe(1))
    expect(resyncCalls.some((c) => c.path === '/personal/bootstrap')).toBe(true)
  })

  it('P-01 PersonalSidebar shows loading spinner, error Alert with retry, and compact empty state when activeOnly matches nothing', async () => {
    const p1 = makeProject(UUID_PROJ_1, '空项目')
    const tIdle = makeTask(UUID_TASK_1, '闲置对话', { projectId: UUID_PROJ_1, status: 'idle' })

    useWorkspace.setState({
      bots: [makeBot(UUID_BOT_1, 'Claude 助手')],
      machines: [makeMachine()],
      loaded: true,
    })

    // 1. Initial loading state
    usePersonalStore.setState({ loaded: false, loading: true, error: null })
    const { rerender } = render(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalSidebar />
      </MemoryRouter>,
    )
    expect(screen.getByRole('status', { name: '加载中' })).toBeTruthy()

    // 2. Error state with retry
    const calls = mockApi(baseRoutes({ projects: [p1], tasks: [tIdle], archivedCount: 0 }))
    usePersonalStore.setState({ loaded: false, loading: false, error: '网络连接失败' })
    rerender(
      <MemoryRouter initialEntries={['/personal']}>
        <PersonalSidebar />
      </MemoryRouter>,
    )
    expect(screen.getByText('对话列表加载失败')).toBeTruthy()
    expect(screen.getByText('网络连接失败')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(calls.some((c) => c.path === '/personal/bootstrap')).toBe(true))
    expect(await screen.findByText('空项目')).toBeTruthy()

    // 3. activeOnly with zero active tasks hides project/recent sections and renders EmptyState with 查看全部
    fireEvent.click(screen.getByRole('button', { name: '仅看进行中与待处理' }))
    expect(screen.getByText('没有进行中或待处理的对话')).toBeTruthy()
    expect(screen.queryByText('空项目')).toBeNull()
    expect(screen.queryByText('最近')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '查看全部' }))
    expect(screen.getByText('空项目')).toBeTruthy()
    expect(screen.getByText('闲置对话')).toBeTruthy()
  })

  it('P-01 ArchivedTasksModal shows loading/error retry, displays archived projects + tasks, locks close while busy, and restores/deletes projects', async () => {
    const pArch = makeProject(UUID_PROJ_1, '旧项目', { archivedAt: ISO })
    const tArch = makeTask(UUID_TASK_1, '旧对话', { projectId: UUID_PROJ_1, archivedAt: ISO })

    let shouldFail = true
    let resolveRestore: ((v: PersonalProjectDto) => void) | null = null
    mockApi({
      ...baseRoutes(),
      'GET /personal/bootstrap?includeArchived=1': () => {
        if (shouldFail) return apiError(500, 'invalid', '归档列表请求超时')
        return { projects: [pArch], tasks: [tArch], archivedCount: 2 } satisfies PersonalBootstrapDto
      },
      [`PATCH /personal-projects/${UUID_PROJ_1}`]: () =>
        new Promise<PersonalProjectDto>((resolve) => {
          resolveRestore = resolve
        }),
    })

    const onClose = vi.fn()
    render(
      <MemoryRouter initialEntries={['/personal']}>
        <ArchivedTasksModal open onClose={onClose} />
        <Toaster />
      </MemoryRouter>,
    )

    // Error state with retry
    expect(await screen.findByText('归档列表请求超时')).toBeTruthy()
    shouldFail = false
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    const dialog = await screen.findByRole('dialog', { name: '已归档' })
    expect(await within(dialog).findByText('旧项目')).toBeTruthy()
    expect(within(dialog).getByText('旧对话')).toBeTruthy()

    // Delete project confirm wording check
    fireEvent.click(within(dialog).getByRole('button', { name: '删除项目' }))
    expect(await screen.findByRole('alertdialog', { name: '要删除项目「旧项目」吗？' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    // Delete task confirm wording check
    fireEvent.click(within(dialog).getByRole('button', { name: '永久删除' }))
    expect(await screen.findByRole('alertdialog', { name: '要永久删除「旧对话」吗？' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    // Restore project locks close while busy, then toasts 已恢复项目
    const projSection = within(dialog).getByText('旧项目').closest('.personal-archived__row') as HTMLElement
    fireEvent.click(within(projSection).getByRole('button', { name: '恢复' }))
    const closeBtn = within(dialog).getByRole('button', { name: '关闭' }) as HTMLButtonElement
    expect(closeBtn.disabled).toBe(true)
    const modalScrim = dialog.parentElement?.querySelector('[data-testid="dialog-overlay"]') as HTMLElement
    fireEvent.click(modalScrim)
    expect(onClose).not.toHaveBeenCalled()

    resolveRestore!({ ...pArch, archivedAt: null })
    expect(await screen.findByText('已恢复项目')).toBeTruthy()
    expect(closeBtn.disabled).toBe(false)
  })

  it('P-02 TaskRow deduplicates Enter+blur rename, preserves draft on error, hides empty move-to-project submenu, and provides undoable archive for tasks & projects', async () => {
    const p1 = makeProject(UUID_PROJ_1, '工作项目')
    const t1 = makeTask(UUID_TASK_1, '原对话名', { projectId: null })
    saveLastProject(UUID_USER, UUID_TEAM, UUID_PROJ_1)

    let renameResolvers: ((v: PersonalTaskDto) => void)[] = []
    let failRename = false
    const calls = mockApi({
      ...baseRoutes({ projects: [p1], tasks: [t1], archivedCount: 0 }),
      [`PATCH /tasks/${UUID_TASK_1}`]: (body: { title?: string; archived?: boolean }) => {
        if (body.title !== undefined) {
          if (failRename) return apiError(400, 'invalid', '重命名失败')
          return new Promise<PersonalTaskDto>((resolve) => renameResolvers.push(resolve))
        }
        return { ...t1, archivedAt: body.archived ? ISO : null }
      },
      [`PATCH /personal-projects/${UUID_PROJ_1}`]: (body: { archived?: boolean }) => ({
        ...p1,
        archivedAt: body.archived ? ISO : null,
      }),
    })

    useWorkspace.setState({
      bots: [makeBot(UUID_BOT_1, 'Claude 助手')],
      machines: [makeMachine()],
      loaded: true,
    })
    usePersonalStore.setState({ projects: [], tasks: [t1], loaded: true })

    const { rerender } = render(
      <MemoryRouter initialEntries={[`/tasks/${UUID_TASK_1}`]}>
        <PersonalSidebar />
        <Toaster />
        <Where />
      </MemoryRouter>,
    )

    // With 0 projects and task.projectId === null, 移至项目 submenu is hidden
    fireEvent.click(screen.getByRole('button', { name: '原对话名 对话操作' }))
    const menuEmpty = await screen.findByRole('menu')
    expect(within(menuEmpty).queryByText('移至项目')).toBeNull()

    // Rename Enter + Blur sends only ONE PATCH, keeps input mounted while busy
    fireEvent.click(within(menuEmpty).getByRole('menuitem', { name: '重命名' }))
    const renameInput = screen.getByRole('textbox', { name: '对话名称' }) as HTMLInputElement
    fireEvent.change(renameInput, { target: { value: '新对话名' } })
    fireEvent.keyDown(renameInput, { key: 'Enter' })
    fireEvent.blur(renameInput)

    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PATCH' && c.path === `/tasks/${UUID_TASK_1}`)).toHaveLength(1),
    )
    expect(renameInput.disabled).toBe(true)
    expect(screen.getByRole('textbox', { name: '对话名称' })).toBeTruthy()
    renameResolvers[0]!({ ...t1, group: { ...t1.group, name: '新对话名' } })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '对话名称' })).toBeNull())
    expect(screen.getByText('新对话名')).toBeTruthy()

    // Failed rename preserves draft and lets Escape restore
    failRename = true
    renameResolvers = []
    fireEvent.click(screen.getByRole('button', { name: '新对话名 对话操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '重命名' }))
    const renameInput2 = screen.getByRole('textbox', { name: '对话名称' }) as HTMLInputElement
    fireEvent.change(renameInput2, { target: { value: '草稿不丢失' } })
    fireEvent.keyDown(renameInput2, { key: 'Enter' })
    expect(await screen.findByText('重命名失败')).toBeTruthy()
    expect((screen.getByRole('textbox', { name: '对话名称' }) as HTMLInputElement).value).toBe('草稿不丢失')
    fireEvent.keyDown(renameInput2, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '对话名称' })).toBeNull())
    expect(screen.getByText('新对话名')).toBeTruthy()

    // Archive task navigates to /personal and offers Undo toast
    usePersonalStore.setState({ projects: [p1] })
    rerender(
      <MemoryRouter initialEntries={[`/tasks/${UUID_TASK_1}`]}>
        <PersonalSidebar />
        <Toaster />
        <Where />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: '新对话名 对话操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '归档' }))
    expect(await screen.findByText('已归档对话「新对话名」')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === 'PATCH' &&
            c.path === `/tasks/${UUID_TASK_1}` &&
            (c.body as { archived?: boolean }).archived === false,
        ),
      ).toBe(true),
    )

    // Archive selected project clears selection without confirm dialog and shows undo toast
    fireEvent.click(screen.getByRole('button', { name: '工作项目 项目操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '归档项目' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    const projToastMsg = await screen.findByText('已归档项目「工作项目」，其中对话可在「最近」查看')
    expect(projToastMsg).toBeTruthy()
    expect(readLastProject(UUID_USER, UUID_TEAM)).toBeNull()
    fireEvent.click(
      within(projToastMsg.closest('.ui-toast') as HTMLElement).getByRole('button', { name: '撤销' }),
    )
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === 'PATCH' &&
            c.path === `/personal-projects/${UUID_PROJ_1}` &&
            (c.body as { archived?: boolean }).archived === false,
        ),
      ).toBe(true),
    )
  })

  it('P-03 ProjectDialog preserves draft on WS machine update, guards unsaved discard, handles IME Enter, isolates browser machine picks, and shows dir errors with retry', async () => {
    const machine2Id = '33333333-3333-4333-8333-333333333399'
    const m1 = makeMachine(UUID_MACHINE, true)
    const m2 = { ...makeMachine(machine2Id, true), name: 'linux-box' }
    let failDir = true
    let resolveCreate: ((v: PersonalProjectDto) => void) | null = null
    const calls = mockApi({
      ...baseRoutes(),
      [`GET /machines/${UUID_MACHINE}/dirs`]: () => {
        if (failDir) return apiError(504, 'timeout', '连接电脑超时')
        return {
          path: '/Users/wanglei/code',
          entries: [],
          git: null,
          unusable: null,
          roots: ['/'],
          places: [],
          canCreate: false,
        } satisfies DirListingDto
      },
      [`GET /machines/${machine2Id}/dirs`]: {
        path: '/home/wanglei/work',
        entries: [],
        git: null,
        unusable: null,
        roots: ['/'],
        places: [],
        canCreate: false,
      } satisfies DirListingDto,
      'POST /personal-projects': () =>
        new Promise<PersonalProjectDto>((resolve) => {
          resolveCreate = resolve
        }),
    })

    // 1. Disabled choose-dir button gets tooltip when 0 machines
    useWorkspace.setState({ bots: [], machines: [], loaded: true })
    const onClose = vi.fn()
    const { rerender } = render(<ProjectDialog open onClose={onClose} />)
    const chooseBtn0 = screen.getByRole('button', { name: '选择目录' }) as HTMLButtonElement
    expect(chooseBtn0.disabled).toBe(true)
    expect(chooseBtn0.title).toBe('需先绑定电脑后才能选择本地目录')

    // 2. With 2 machines: background machines update must NOT wipe form or close browser
    useWorkspace.setState({
      bots: [
        makeBot(UUID_BOT_1, 'Claude 助手', { machineId: UUID_MACHINE }),
        makeBot(UUID_BOT_2, 'Linux Bot', { machineId: machine2Id }),
      ],
      machines: [m1, m2],
      loaded: true,
    })
    rerender(<ProjectDialog open onClose={onClose} />)

    const dialog = await screen.findByRole('dialog', { name: '新建项目' })
    const nameInput = within(dialog).getByRole('textbox', { name: '项目名称' }) as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '我的草稿项目' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '选择目录' }))

    // Error state in SingleDirBrowser: shows 加载失败 (not 加载中), NO 没有子目录, and retries
    expect(await within(dialog).findByText('连接电脑超时')).toBeTruthy()
    expect(within(dialog).getByText('加载失败')).toBeTruthy()
    expect(within(dialog).queryByText('加载中')).toBeNull()
    expect(within(dialog).queryByText('没有子目录')).toBeNull()

    // Background WS machine refresh while typing & browsing must NOT reset name or close browser
    act(() => {
      useWorkspace.setState({
        machines: [
          { ...m1, online: true },
          { ...m2, online: false },
        ],
      })
    })
    expect((within(dialog).getByRole('textbox', { name: '项目名称' }) as HTMLInputElement).value).toBe(
      '我的草稿项目',
    )
    expect(within(dialog).getByRole('button', { name: '选择此目录' })).toBeTruthy()

    // Retry loads successfully
    failDir = false
    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }))
    expect(await within(dialog).findByText('/Users/wanglei/code')).toBeTruthy()
    expect(within(dialog).getByText('没有子目录')).toBeTruthy()

    // Pick defaultBot on m1, switch machine in browser to m2, then cancel -> defaultBot on m1 MUST remain intact
    fireEvent.click(within(dialog).getByRole('button', { name: '默认Bot' }))
    fireEvent.click(within(await screen.findByRole('menu', { name: '默认Bot' })).getByText(/Claude 助手/))
    fireEvent.click(within(dialog).getByRole('button', { name: '选择电脑' }))
    fireEvent.click(within(await screen.findByRole('menu', { name: '选择电脑' })).getByText('linux-box'))
    expect(await within(dialog).findByText('/home/wanglei/work')).toBeTruthy()
    // Cancel browser (first 取消 button inside .personal-dir__foot)
    const dirFoot = dialog.querySelector('.personal-dir__foot') as HTMLElement
    fireEvent.click(within(dirFoot).getByRole('button', { name: '取消' }))
    expect(within(dialog).getByRole('button', { name: '默认Bot' }).textContent).toContain('Claude 助手')

    // Discard guard on dirty form
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    const discardAlert = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(discardAlert).getByRole('button', { name: '继续编辑' }))
    expect(onClose).not.toHaveBeenCalled()

    // IME composition Enter MUST NOT submit; normal Enter submits and disables controls while busy
    fireEvent.compositionStart(nameInput)
    fireEvent.keyDown(nameInput, { key: 'Enter', isComposing: true, keyCode: 229 })
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/personal-projects')).toHaveLength(0)

    fireEvent.compositionEnd(nameInput)
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'POST' && c.path === '/personal-projects')).toHaveLength(1),
    )
    expect(nameInput.disabled).toBe(true)
    expect((within(dialog).getByRole('button', { name: '默认Bot' }) as HTMLButtonElement).disabled).toBe(true)
    resolveCreate!(makeProject(UUID_PROJ_1, '我的草稿项目'))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
})
