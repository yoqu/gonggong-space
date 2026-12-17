import type {
  AgentCatalog,
  ArtifactDto,
  BotDto,
  GroupDto,
  MessageDto,
  NotificationDto,
  PersonalBootstrapDto,
  PersonalTaskDto,
  RunDto,
  SearchResultDto,
  UserDto,
  WorkDto,
} from '@gonggong/protocol'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useInspector } from '../src/app/inspector'
import { useSession } from '../src/app/session'
import { useSidebarCollapse } from '../src/app/sidebarCollapse'
import { useWorkbench } from '../src/app/workbench'
import { useWorkspace } from '../src/app/workspace'
import { ActivityList } from '../src/features/activity/ActivityList'
import { resetGroupArtifacts } from '../src/features/artifacts/groupArtifacts'
import { resetArtifacts } from '../src/features/artifacts/store'
import { ChatView } from '../src/features/chat/ChatView'
import { MessageComposer } from '../src/features/chat/MessageComposer'
import { usePending } from '../src/features/chat/pending'
import { sanitizeShareText, TaskShareDialog } from '../src/features/chat/TaskShareDialog'
import { useThreadUnread } from '../src/features/chat/threadUnread'
import { SearchOverlay } from '../src/features/search/SearchOverlay'
import { useTerminalSpaces } from '../src/features/terminal/spaces'
import { resetWorks, WorksPage } from '../src/features/works/WorksPage'
import { Toaster, useToasts } from '../src/ui'
import { mockApi } from './mockApi'

const now = '2026-12-16T06:00:00.000Z'
const USER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222'
const TEAM_ID = '33333333-3333-4333-8333-333333333333'
const TASK_ID = '44444444-4444-4444-8444-444444444444'
const TASK2_ID = '55555555-5555-4555-8555-555555555555'
const GROUP_ID = '66666666-6666-4666-8666-666666666666'
const DM_ID = '77777777-7777-4777-8777-777777777777'
const BOT1_ID = '88888888-8888-4888-8888-888888888881'
const BOT2_ID = '88888888-8888-4888-8888-888888888882'
const BOT3_ID = '88888888-8888-4888-8888-888888888883'
const MSG_BOT_1 = '99999999-9999-4999-8999-999999999901'
const MSG_BOT_2 = '99999999-9999-4999-8999-999999999902'
const ART_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'

const me: UserDto = {
  id: USER_ID,
  account: 'alice',
  name: 'Alice',
  role: 'member',
  mustChangePassword: false,
  disabled: false,
  gitProtocol: 'auto',
  email: null,
  avatar: null,
}

const makeBot = (o: Partial<BotDto>): BotDto => ({
  id: BOT1_ID,
  teamId: TEAM_ID,
  name: 'Claude-MBP',
  ownerId: USER_ID,
  ownerName: 'Alice',
  agentKind: 'claude',
  avatar: 'role-no',
  followAgent: false,
  avatarUrl: null,
  machineId: 'mc1',
  machineName: 'alice-mbp',
  binding: 'bound',
  presence: 'online',
  systemPrompt: '',
  tier: 'workspace',
  triggerScope: 'all',
  access: { trusted: 'ask', others: 'auto' },
  triggerList: [],
  concurrency: 2,
  createdBy: USER_ID,
  agentVersion: null,
  agentMinVersion: null,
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
  catalog: null,
  ...o,
})

const makeGroup = (o: Partial<GroupDto> = {}): GroupDto => ({
  id: TASK_ID,
  teamId: TEAM_ID,
  name: '排查 /Users/alice/中文 目录/app.ts 报错',
  kind: 'task',
  mode: 'partition',
  adminOnlyInvite: false,
  protectBase: false,
  notice: '这是一个群公告，个人任务不应显示',
  noticeHidden: false,
  avatar: null,
  repo: null,
  members: [{ userId: USER_ID, name: 'Alice', avatar: null, isAdmin: true }],
  botIds: [BOT1_ID],
  unread: 0,
  lastSeq: 2,
  last: '',
  pinned: false,
  notifyLevel: 'mentions',
  foldRuns: false,
  liveRunIds: [],
  liveRuns: [],
  feishu: { chatId: 'oc_123', name: '飞书测试群' },
  ...o,
})

const makeMessage = (o: Partial<MessageDto> = {}): MessageDto => ({
  id: MSG_BOT_1,
  groupId: TASK_ID,
  seq: 2,
  kind: 'bot',
  authorId: BOT1_ID,
  authorName: 'Claude-MBP',
  body: '首条回复内容',
  attachments: [],
  mentions: [],
  userMentions: [],
  reactions: [],
  quote: null,
  recalled: false,
  editedAt: null,
  runId: null,
  createdAt: now,
  ...o,
})

const makeTaskDto = (o: Partial<PersonalTaskDto> = {}): PersonalTaskDto => ({
  id: TASK_ID,
  group: makeGroup({ id: TASK_ID, name: '整理发布清单' }),
  projectId: null,
  primaryBotId: BOT1_ID,
  status: 'idle',
  titleLocked: false,
  workspaceMode: 'none',
  unreadCompleted: false,
  archivedAt: null,
  lastSharedAt: null,
  createdAt: now,
  updatedAt: now,
  ...o,
})

const catalog: AgentCatalog = {
  current: 'claude-sonnet-4-5',
  effort: 'medium',
  efforts: [
    { value: 'low', name: '低' },
    { value: 'medium', name: '中' },
    { value: 'high', name: '高' },
  ],
  models: [
    {
      value: 'claude-sonnet-4-5',
      name: 'Sonnet 4.5',
      effort: 'medium',
      efforts: [
        { value: 'low', name: '低' },
        { value: 'medium', name: '中' },
        { value: 'high', name: '高' },
      ],
    },
    {
      value: 'claude-opus-4-5',
      name: 'Opus 4.5',
      effort: 'high',
      efforts: [
        { value: 'medium', name: '中' },
        { value: 'high', name: '高' },
      ],
    },
  ],
}

class NoopSocket {
  close() {}
  send() {}
}

function Where() {
  const l = useLocation()
  return <div data-testid="where">{l.pathname + l.search}</div>
}

const baseChatRoutes = (
  groupId: string,
  messages: MessageDto[] = [],
  runs: RunDto[] = [],
  extra: Record<string, unknown> = {},
) => ({
  [`GET /groups/${groupId}/timeline?limit=50`]: { messages, runs },
  [`GET /groups/${groupId}/plugins`]: [],
  [`GET /groups/${groupId}/connectors`]: { connectors: [] },
  [`GET /groups/${groupId}/schedules`]: { schedules: [] },
  [`GET /groups/${groupId}/previews`]: { previews: [], services: [], canManage: false },
  [`GET /groups/${groupId}/provider-state`]: { items: [] },
  [`GET /groups/${groupId}/bot-states`]: [],
  [`GET /groups/${groupId}/git/operations`]: { operations: [] },
  [`GET /groups/${groupId}/tabs`]: [],
  [`GET /groups/${groupId}/pins`]: { pins: [] },
  [`GET /groups/${groupId}/artifacts`]: [],
  [`POST /groups/${groupId}/read`]: makeGroup({ id: groupId }),
  [`GET /bots/${BOT1_ID}/catalog`]: { catalog },
  [`GET /bots/${BOT2_ID}/catalog`]: { catalog },
  ...extra,
})

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  Element.prototype.scrollIntoView = vi.fn()
  resetArtifacts()
  resetGroupArtifacts()
  resetWorks()
  useToasts.setState({ items: [] })
  usePending.setState({ list: [], back: null, reusable: [] })
  useThreadUnread.setState({ unread: 0, mentioned: 0, groups: {} })
  useSidebarCollapse.setState({ collapsed: false })
  useTerminalSpaces.setState({ spaces: [] })
  useWorkbench.setState({ groupId: null, open: false, mode: 'split', previous: 'split', benches: {} })
  useInspector.getState().close()
  vi.stubGlobal('WebSocket', NoopSocket)
  useSession.setState({ user: me, status: 'ready', tenancy: { pluginsEnabled: true, teams: [] } as never })
  useWorkspace.setState({
    groups: [
      makeGroup({ id: GROUP_ID, kind: 'group', name: '后端协作群', notice: '', feishu: undefined }),
      makeGroup({
        id: DM_ID,
        kind: 'dm',
        name: 'Codex-Shared',
        notice: '',
        feishu: undefined,
        botIds: [BOT2_ID],
      }),
    ],
    bots: [
      makeBot({ id: BOT1_ID, name: 'Claude-MBP', ownerId: USER_ID }),
      makeBot({
        id: BOT2_ID,
        name: 'Codex-Shared',
        ownerId: OTHER_USER_ID,
        ownerName: 'Bob',
        sharedWith: [USER_ID],
        agentKind: 'codex',
        presence: 'running',
      }),
      makeBot({
        id: BOT3_ID,
        name: 'OtherPrivate',
        ownerId: OTHER_USER_ID,
        ownerName: 'Bob',
        sharedWith: [],
      }),
    ],
    machines: [],
    loaded: true,
    pins: {},
    notifCount: 0,
    botStates: {},
    gitOps: {},
    workspaceInstances: {},
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Personal ChatView reuse & MessageComposer task mode', () => {
  it('hides group-only noise (GroupNotice, ChatNotice, GroupTabBar, Feishu link, member count, @所有人) and supports inline rename + 分享 action', async () => {
    const taskGroup = makeGroup()
    const reply = makeMessage({ id: MSG_BOT_1, body: '排查完毕' })
    const calls = mockApi(
      baseChatRoutes(TASK_ID, [reply], [], {
        [`PATCH /tasks/${TASK_ID}`]: (body: { title: string }) =>
          makeTaskDto({ group: makeGroup({ name: body.title }) }),
      }),
    )

    const { container } = render(
      <MemoryRouter initialEntries={[`/tasks/${TASK_ID}`]}>
        <ChatView group={taskGroup} />
        <Toaster />
      </MemoryRouter>,
    )

    await screen.findByText('排查完毕')
    expect(screen.queryByTestId('group-notice')).toBeNull()
    expect(container.querySelector('.pn-notice')).toBeNull()
    expect(screen.queryByRole('navigation', { name: '群标签栏' })).toBeNull()
    expect(screen.queryByText('飞书测试群')).toBeNull()
    expect(screen.queryByRole('button', { name: /群成员/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /群设置/ })).toBeNull()
    expect(screen.getByRole('button', { name: '工作台' })).toBeTruthy()
    expect(screen.getByTestId('git-bar')).toBeTruthy()

    // Inline rename calls PATCH /api/tasks/:id
    const titleBtn = screen.getByRole('button', { name: /点击修改/ })
    fireEvent.click(titleBtn)
    const titleInput = screen.getByRole('textbox', { name: '对话标题' })
    fireEvent.change(titleInput, { target: { value: '修复登录重定向' } })
    fireEvent.keyDown(titleInput, { key: 'Enter' })
    await waitFor(() => {
      expect(calls.some((c) => c.method === 'PATCH' && c.path === `/tasks/${TASK_ID}`)).toBe(true)
    })
    expect(await screen.findByText('修复登录重定向')).toBeTruthy()

    // Typing @ in composer never offers @所有人
    const box = screen.getByRole('combobox')
    fireEvent.change(box, { target: { value: '@', selectionStart: 1 } })
    const pop = await screen.findByTestId('composer-popover')
    expect(within(pop).queryByText('所有人')).toBeNull()

    // Header 分享 button opens TaskShareDialog
    fireEvent.click(screen.getByRole('button', { name: '分享' }))
    expect(await screen.findByRole('dialog', { name: '分享到协作会话' })).toBeTruthy()
  })

  it('allows direct send without @bot, offers dual Bot + Model picker (no auto/fast), and isolates drafts per task id', async () => {
    const task1 = makeGroup({ id: TASK_ID, name: '任务一', botIds: [BOT1_ID] })
    const task2 = makeGroup({ id: TASK2_ID, name: '任务二', botIds: [BOT1_ID] })
    const calls = mockApi({
      [`GET /bots/${BOT1_ID}/catalog`]: { catalog },
      [`GET /bots/${BOT2_ID}/catalog`]: { catalog },
      [`GET /groups/${TASK_ID}/artifacts`]: [],
      [`GET /groups/${TASK2_ID}/artifacts`]: [],
      [`GET /groups/${TASK_ID}/plugins`]: [],
      [`GET /groups/${TASK2_ID}/plugins`]: [],
      [`GET /groups/${TASK_ID}/connectors`]: { connectors: [] },
      [`GET /groups/${TASK2_ID}/connectors`]: { connectors: [] },
      [`POST /groups/${TASK_ID}/messages`]: (body: Record<string, unknown>) => ({
        id: 'm-sent-1',
        groupId: TASK_ID,
        seq: 1,
        kind: 'user',
        authorId: USER_ID,
        authorName: 'Alice',
        body: String(body.body ?? ''),
        attachments: [],
        mentions: [],
        userMentions: [],
        reactions: [],
        quote: null,
        recalled: false,
        editedAt: null,
        createdAt: now,
      }),
    })

    const { rerender } = render(
      <MemoryRouter>
        <MessageComposer group={task1} onSent={() => {}} />
      </MemoryRouter>,
    )

    // Bot picker lists owned + shared bots (never unshared OtherPrivate), with no 自动/智能路由/Fast
    const botBtn = await screen.findByRole('button', { name: '执行的 Bot' })
    fireEvent.click(botBtn)
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('执行的 Bot')).toBeTruthy()
    expect(within(menu).getAllByText('alice-mbp')).toHaveLength(1)
    expect(menu.querySelectorAll('.task-device canvas')).toHaveLength(1)
    expect(menu.querySelectorAll('[role=menuitemradio] .ui-avatar')).toHaveLength(2)
    expect(within(menu).getByText('Claude-MBP')).toBeTruthy()
    expect(within(menu).getByText('Codex-Shared')).toBeTruthy()
    expect(within(menu).queryByText('OtherPrivate')).toBeNull()
    expect(within(menu).queryByText(/自动|智能路由/)).toBeNull()
    fireEvent.click(within(menu).getByText('Codex-Shared'))

    // Model picker renders without Fast toggle
    const modelBtn = await screen.findByRole('button', { name: /Codex-Shared 的模型与推理强度/ })
    fireEvent.click(modelBtn)
    const modelMenu = await screen.findByRole('menu')
    expect(within(modelMenu).queryByText(/Fast/i)).toBeNull()
    fireEvent.click(within(modelMenu).getByText('Opus 4.5'))

    // Draft isolation across task switches
    const box = screen.getByRole('combobox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'task1 草稿' } })
    expect(sessionStorage.getItem(`gonggong:draft:${TASK_ID}`)).toBe('task1 草稿')

    rerender(
      <MemoryRouter>
        <MessageComposer group={task2} onSent={() => {}} />
      </MemoryRouter>,
    )
    expect((screen.getByRole('combobox') as HTMLTextAreaElement).value).toBe('')
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'task2 草稿' } })

    rerender(
      <MemoryRouter>
        <MessageComposer group={task1} onSent={() => {}} />
      </MemoryRouter>,
    )
    expect((screen.getByRole('combobox') as HTMLTextAreaElement).value).toBe('task1 草稿')

    // Direct send WITHOUT @bot passes botId + runOptions and preserves plain body
    const sendBtn = screen.getByRole('button', { name: '发送' }) as HTMLButtonElement
    expect(sendBtn.disabled).toBe(false)
    fireEvent.click(sendBtn)

    await waitFor(() => {
      const post = calls.find((c) => c.method === 'POST' && c.path === `/groups/${TASK_ID}/messages`)
      expect(post).toBeTruthy()
      expect(post!.body).toMatchObject({
        body: 'task1 草稿',
        botId: BOT2_ID,
        runOptions: { [BOT2_ID]: { model: 'claude-opus-4-5' } },
      })
    })
  })

  it('restricts MessageComposer taskBot options to local machine owned bots when task has a local cd workspace', async () => {
    const taskGroup = makeGroup({ id: TASK_ID, name: '本地任务', botIds: [BOT1_ID] })
    const crossMachineBot = makeBot({
      id: '88888888-8888-4888-8888-888888888884',
      name: 'OtherMacBot',
      ownerId: USER_ID,
      machineId: 'mc2',
      machineName: 'other-mac',
    })
    useWorkspace.setState({
      bots: [...useWorkspace.getState().bots, crossMachineBot],
      botStates: {
        [TASK_ID]: {
          [BOT1_ID]: {
            botId: BOT1_ID,
            workspace: 'cd',
            state: 'ready',
            path: '/Users/alice/repo',
            git: null,
            error: null,
            reason: null,
            tier: null,
            model: null,
            effort: null,
            context: null,
            extraDirs: [],
            repoPaths: {},
          },
        },
      },
    })
    mockApi(baseChatRoutes(TASK_ID))

    render(
      <MemoryRouter>
        <MessageComposer group={taskGroup} onSent={() => {}} />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: '执行的 Bot' }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Claude-MBP')).toBeTruthy()
    expect(within(menu).queryByText('Codex-Shared')).toBeNull()
    expect(within(menu).queryByText('OtherMacBot')).toBeNull()
  })

  it('scrolls and flashes ?msg= and ?run= targets when opened from notifications or search', async () => {
    const scrollSpy = vi.fn()
    Element.prototype.scrollIntoView = scrollSpy
    const userTrigger = makeMessage({
      id: '99999999-9999-4999-8999-999999999900',
      seq: 1,
      kind: 'user',
      authorId: USER_ID,
      authorName: 'Alice',
      body: '帮我看下',
    })
    const run: RunDto = {
      id: 'run-focus-1',
      groupId: TASK_ID,
      botId: BOT1_ID,
      triggerMessageId: userTrigger.id,
      triggerUserId: USER_ID,
      originUserId: USER_ID,
      status: 'awaiting_approval',
      step: '等待审批',
      newSessionReason: null,
      parentRunId: null,
      offlineWaitMin: 5,
      queuedAt: now,
      startedAt: now,
      endedAt: null,
      lastActivityAt: now,
      filesChanged: 0,
      hop: 1,
      hopMax: 5,
      continuationOf: null,
      threadRootId: null,
      usage: null,
      delegation: { subagents: 0, subagentsRunning: 0, tasksRunning: 0 },
      interrupt: null,
      stoppedBy: null,
      model: null,
      effort: null,
      approvals: [],
      questions: [],
      htmlRenders: [],
    }
    mockApi(baseChatRoutes(TASK_ID, [userTrigger], [run]))

    const { container } = render(
      <MemoryRouter initialEntries={[`/tasks/${TASK_ID}?run=run-focus-1`]}>
        <ChatView group={makeGroup()} />
      </MemoryRouter>,
    )

    await waitFor(() => {
      const card = container.querySelector('[data-run-id="run-focus-1"]')
      expect(card).toBeTruthy()
      expect(scrollSpy).toHaveBeenCalled()
      expect(card?.className).toContain('tl-item--flash')
    })
  })

  it('shows WorkspaceBanner with 重试 action when personal task cd directory fails', async () => {
    const taskGroup = makeGroup({ botIds: [BOT1_ID] })
    const failedState = {
      botId: BOT1_ID,
      workspace: 'cd' as const,
      state: 'failed' as const,
      path: '/Users/alice/missing',
      git: null,
      error: '目录不存在',
      reason: null,
      tier: null,
      model: null,
      effort: null,
      context: null,
      extraDirs: [],
      repoPaths: {},
    }
    const calls = mockApi(
      baseChatRoutes(TASK_ID, [], [], {
        [`GET /groups/${TASK_ID}/bot-states`]: [failedState],
        [`POST /groups/${TASK_ID}/bots/${BOT1_ID}/recheck`]: undefined,
      }),
    )
    useWorkspace.setState((s) => ({
      ...s,
      botStates: {
        [TASK_ID]: {
          [BOT1_ID]: failedState,
        },
      },
    }))

    render(
      <MemoryRouter initialEntries={[`/tasks/${TASK_ID}`]}>
        <ChatView group={taskGroup} />
        <Toaster />
      </MemoryRouter>,
    )

    expect(await screen.findByText('Claude-MBP 工作区未就绪：目录不存在')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() =>
      expect(
        calls.some((c) => c.method === 'POST' && c.path === `/groups/${TASK_ID}/bots/${BOT1_ID}/recheck`),
      ).toBe(true),
    )
  })
})

describe('TaskShareDialog & path sanitization', () => {
  it('strips local paths with spaces and Chinese chars BEFORE truncation', () => {
    const raw =
      '检查 /Users/alice/中文 目录/app.ts 和 ~/文档/notes.md 以及 C:\\alice\\secret.txt 与 \\\\filesrv\\share\\中文 目录\\a.txt 还有 file:///home/alice/中文 目录/x.ts 的结尾内容'
    const out = sanitizeShareText(raw, 40)
    expect(out).not.toContain('/Users/')
    expect(out).not.toContain('~/')
    expect(out).not.toContain('C:\\alice')
    expect(out).not.toContain('\\\\filesrv')
    expect(out).not.toContain('file://')
    expect(out).toContain('<path>')

    // Windows forward-slash paths & UNC/mixed paths + URL preservation
    const winSlash = sanitizeShareText(
      '检查 C:/Work/Example/report.txt 和 D:/中文 目录/a.csv 与 file://C:/Work/a.ts 以及 https://example.com/C:/docs 和 mailto:u@example.com',
    )
    expect(winSlash).toBe(
      '检查 <path> 和 <path> 与 <path> 以及 https://example.com/C:/docs 和 mailto:u@example.com',
    )

    // Full sanitization leaves HTTPS URLs intact & handles parenthesized segments inside Markdown links
    const full = sanitizeShareText('参考 https://example.com/home/docs 和 /Users/alice/中文 目录/app.ts')
    expect(full).toBe('参考 https://example.com/home/docs 和 <path>')
    expect(sanitizeShareText('[报告](/Users/test/项目(归档)/secret.txt)')).toBe('[报告](<path>)')
    expect(
      sanitizeShareText(
        '[链接](https://example.com/Users/alice/项目(归档)/docs) 和 http://localhost:3000/c:/a(1)',
      ),
    ).toBe('[链接](https://example.com/Users/alice/项目(归档)/docs) 和 http://localhost:3000/c:/a(1)')
  })

  it('defaults to latest bot reply with neutral title on follow-up replies, supports artifacts, and posts to /api/tasks/:id/share', async () => {
    const m1 = makeMessage({ id: MSG_BOT_1, seq: 2, body: '首条回复' })
    const m2 = makeMessage({
      id: MSG_BOT_2,
      seq: 4,
      body: '已检查 /Users/alice/中文 目录/app.ts 和 C:\\alice\\secret.txt，发现 1 个空指针',
    })
    const art: ArtifactDto = {
      id: ART_1,
      groupId: TASK_ID,
      botId: BOT1_ID,
      dir: 'design/demo',
      pluginId: null,
      pluginVersionId: null,
      designSystemId: null,
      kind: 'prototype',
      title: '原型 /Users/alice/中文 目录/demo',
      visibility: 'private',
      createdBy: USER_ID,
      headVersionId: 'v1',
      queued: false,
      queuedRunCount: 0,
      favorites: [],
      running: false,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    }
    const calls = mockApi({
      [`GET /groups/${TASK_ID}/artifacts`]: [art],
      [`POST /tasks/${TASK_ID}/share`]: { targetGroupId: GROUP_ID, messageId: 'shared-msg-1' },
    })
    const onClose = vi.fn()

    render(
      <MemoryRouter>
        <TaskShareDialog
          group={makeGroup({ name: '这是不该泄露的首条任务标题' })}
          messages={[m1, m2]}
          onClose={onClose}
        />
        <Toaster />
      </MemoryRouter>,
    )

    const preview = await screen.findByTestId('task-share-preview')
    // Follow-up reply defaults to latest (m2), uses neutral heading 对话回复摘要, and redacts paths
    expect(preview.textContent).toContain('对话回复摘要')
    expect(preview.textContent).not.toContain('这是不该泄露的首条任务标题')
    expect(preview.textContent).toContain('<path>')
    expect(preview.textContent).not.toContain('/Users/alice')
    expect(preview.textContent).not.toContain('C:\\alice')

    // Can toggle between 回复摘要 and 作品产物 pills
    fireEvent.click(screen.getByRole('radio', { name: '作品产物' }))
    expect(preview.textContent).toContain('原型 <path>')
    fireEvent.click(screen.getByRole('radio', { name: '回复摘要' }))

    // Add 1-line note with a path
    fireEvent.change(screen.getByPlaceholderText('补充说明（可选）'), {
      target: { value: '重点看 ~/桌面/bug.log' },
    })
    expect(preview.textContent).toContain('重点看 <path>')
    expect(preview.textContent).not.toContain('~/桌面')

    // Submit reply share
    fireEvent.click(screen.getByRole('button', { name: '分享' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    const req = calls.find((c) => c.method === 'POST' && c.path === `/tasks/${TASK_ID}/share`)
    expect(req?.body).toEqual({
      targetGroupId: GROUP_ID,
      mode: 'reply',
      messageId: MSG_BOT_2,
      note: '重点看 ~/桌面/bug.log',
    })
  })

  it('supports 作品产物 share mode in TaskShareDialog', async () => {
    const art: ArtifactDto = {
      id: ART_1,
      groupId: TASK_ID,
      botId: BOT1_ID,
      dir: 'design/demo',
      pluginId: null,
      pluginVersionId: null,
      designSystemId: null,
      kind: 'prototype',
      title: '原型 /Users/alice/中文 目录/demo',
      visibility: 'private',
      createdBy: USER_ID,
      headVersionId: 'v1',
      queued: false,
      queuedRunCount: 0,
      favorites: [],
      running: false,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    }
    const calls = mockApi({
      [`GET /groups/${TASK_ID}/artifacts`]: [art],
      [`POST /tasks/${TASK_ID}/share`]: { targetGroupId: GROUP_ID, messageId: 'shared-art-1' },
    })
    const onClose = vi.fn()

    render(
      <MemoryRouter>
        <TaskShareDialog group={makeGroup()} messages={[]} onClose={onClose} />
        <Toaster />
      </MemoryRouter>,
    )

    const preview = await screen.findByTestId('task-share-preview')
    expect(preview.textContent).toContain('原型 <path>')
    expect(preview.textContent).not.toContain('/Users/alice')

    fireEvent.click(screen.getByRole('button', { name: '分享' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    const req = calls.find((c) => c.method === 'POST' && c.path === `/tasks/${TASK_ID}/share`)
    expect(req?.body).toEqual({
      targetGroupId: GROUP_ID,
      mode: 'artifact',
      artifactId: ART_1,
    })
  })

  it('protects non-empty note with discard guard, hides segmented bar & select for single artifact, and avoids repeating artifact title', async () => {
    const art1: ArtifactDto = {
      id: ART_1,
      groupId: TASK_ID,
      botId: BOT1_ID,
      dir: 'design/demo',
      pluginId: null,
      pluginVersionId: null,
      designSystemId: null,
      kind: 'prototype',
      title: '唯一原型标题',
      visibility: 'private',
      createdBy: USER_ID,
      headVersionId: 'v1',
      queued: false,
      queuedRunCount: 0,
      favorites: [],
      running: false,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    }
    mockApi({
      [`GET /groups/${TASK_ID}/artifacts`]: [art1],
    })
    const onClose = vi.fn()

    render(
      <MemoryRouter>
        <TaskShareDialog group={makeGroup()} messages={[]} onClose={onClose} />
      </MemoryRouter>,
    )

    const preview = await screen.findByTestId('task-share-preview')
    // No SegmentedControl when botReplies is empty
    expect(screen.queryByRole('radiogroup', { name: '分享内容类型' })).toBeNull()
    // No Select dropdown when there is only 1 artifact
    expect(screen.queryByRole('button', { name: '选择作品' })).toBeNull()
    // Artifact title appears once as title, body explains card & permissions
    expect(preview.querySelector('.task-share__preview-title')?.textContent).toBe('唯一原型标题')
    expect(preview.querySelector('.task-share__body')?.textContent).toBe(
      '将发送作品卡片，并向目标会话成员授予查看权限',
    )

    // Typing a note blocks backdrop close and triggers discard confirmation on cancel
    fireEvent.change(screen.getByPlaceholderText('补充说明（可选）'), { target: { value: '未发送的备注' } })
    fireEvent.click(screen.getByTestId('dialog-overlay'))
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    const alert = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(alert).getByRole('button', { name: '继续编辑' }))
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    const alert2 = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(alert2).getByRole('button', { name: '放弃更改' }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})

describe('Scoped SearchOverlay (⌘K), ActivityList task routing & WorksPage task support', () => {
  it('defaults to 全部 mixed search (omitting &scope=all) in both modes and isolates cache across 全部 | 个人 | 团队', async () => {
    const task1 = makeTaskDto({
      id: TASK_ID,
      group: makeGroup({ id: TASK_ID, name: '个人任务一' }),
      updatedAt: '2026-12-16T05:00:00.000Z',
    })
    const task2 = makeTaskDto({
      id: TASK2_ID,
      group: makeGroup({ id: TASK2_ID, name: '个人任务二' }),
      updatedAt: '2026-12-16T06:00:00.000Z',
    })
    const bootstrap: PersonalBootstrapDto = { projects: [], tasks: [task1, task2], archivedCount: 0 }
    const hitTask: SearchResultDto = {
      kind: 'msg',
      title: '命中个人任务消息',
      sub: '个人任务一',
      groupId: TASK_ID,
      groupKind: 'task',
      messageId: MSG_BOT_1,
      runId: null,
      at: now,
    }
    const hitCollab: SearchResultDto = {
      kind: 'msg',
      title: '命中团队群消息',
      sub: '后端协作群',
      groupId: GROUP_ID,
      groupKind: 'group',
      messageId: 'm-collab-1',
      runId: null,
      at: now,
    }
    mockApi({
      'GET /personal/bootstrap': bootstrap,
      'GET /search?q=%E5%91%BD%E4%B8%AD&tab=msg': [hitTask, hitCollab],
      'GET /search?q=%E5%91%BD%E4%B8%AD&tab=msg&scope=personal': [hitTask],
      'GET /search?q=%E5%91%BD%E4%B8%AD&tab=msg&scope=collab': [hitCollab],
    })

    render(
      <MemoryRouter initialEntries={['/personal']}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <SearchOverlay onClose={() => {}} />
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    )

    // Default unified mixed scope: 全部 | 个人 | 团队
    const scopeGroup = screen.getByRole('radiogroup', { name: '搜索范围' })
    expect(within(scopeGroup).getByRole('radio', { name: '全部' }).getAttribute('aria-checked')).toBe('true')
    expect(within(scopeGroup).getByRole('radio', { name: '个人' })).toBeTruthy()
    expect(within(scopeGroup).getByRole('radio', { name: '团队' })).toBeTruthy()

    // Empty query in default 全部 mode shows BOTH personal tasks AND collab groups
    const results = screen.getByTestId('search-results')
    expect(await within(results).findByText('个人任务二')).toBeTruthy()
    expect(within(results).getByText('个人任务一')).toBeTruthy()
    expect(within(results).getByText('后端协作群')).toBeTruthy()

    // Type query in default 全部 scope -> both personal & team hits
    const matchTitle = (text: string) => (_: string, el: Element | null) =>
      el?.className === 'search__title' && el.textContent === text
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: '命中' } })
    expect(await within(results).findByText(matchTitle('命中个人任务消息'))).toBeTruthy()
    expect(within(results).getByText(matchTitle('命中团队群消息'))).toBeTruthy()

    // Switch to 个人 -> isolates cache and shows only personal hit
    fireEvent.click(within(scopeGroup).getByRole('radio', { name: '个人' }))
    expect(await within(results).findByText(matchTitle('命中个人任务消息'))).toBeTruthy()
    expect(within(results).queryByText(matchTitle('命中团队群消息'))).toBeNull()

    // Clicking task hit navigates to /tasks/:id?msg=...
    fireEvent.click(within(results).getByText(matchTitle('命中个人任务消息')))
    expect(screen.getByTestId('where').textContent).toBe(`/tasks/${TASK_ID}?msg=${MSG_BOT_1}`)
  })

  it('defaults to 全部 mixed search in collab mode too and filters to 个人 or 团队 on click', async () => {
    const task1 = makeTaskDto({ id: TASK_ID, group: makeGroup({ id: TASK_ID, name: '个人任务一' }) })
    const hitCollab: SearchResultDto = {
      kind: 'msg',
      title: '仅团队结果',
      sub: '后端协作群',
      groupId: GROUP_ID,
      groupKind: 'group',
      messageId: 'm-c1',
      runId: null,
      at: now,
    }
    const hitTask: SearchResultDto = {
      kind: 'msg',
      title: '跨入个人结果',
      sub: '个人任务一',
      groupId: TASK_ID,
      groupKind: 'task',
      messageId: MSG_BOT_1,
      runId: null,
      at: now,
    }
    mockApi({
      'GET /personal/bootstrap': { projects: [], tasks: [task1], archivedCount: 0 },
      'GET /search?q=%E7%BB%93%E6%9E%9C&tab=msg': [hitCollab, hitTask],
      'GET /search?q=%E7%BB%93%E6%9E%9C&tab=msg&scope=collab': [hitCollab],
    })

    render(
      <MemoryRouter initialEntries={[`/g/${GROUP_ID}`]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <SearchOverlay onClose={() => {}} />
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    )

    const scopeGroup = screen.getByRole('radiogroup', { name: '搜索范围' })
    expect(within(scopeGroup).getByRole('radio', { name: '全部' }).getAttribute('aria-checked')).toBe('true')

    const matchTitle = (text: string) => (_: string, el: Element | null) =>
      el?.className === 'search__title' && el.textContent === text
    const results = screen.getByTestId('search-results')
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '结果' } })
    expect(await within(results).findByText(matchTitle('仅团队结果'))).toBeTruthy()
    expect(within(results).getByText(matchTitle('跨入个人结果'))).toBeTruthy()

    fireEvent.click(within(scopeGroup).getByRole('radio', { name: '团队' }))
    expect(await within(results).findByText(matchTitle('仅团队结果'))).toBeTruthy()
    expect(within(results).queryByText(matchTitle('跨入个人结果'))).toBeNull()
  })

  it('routes personal task approval notifications in ActivityList straight to /tasks/:id?run=:runId', async () => {
    const approval: NotificationDto = {
      id: 'notif-task-1',
      teamId: TEAM_ID,
      type: 'approval',
      payload: {
        groupId: TASK_ID,
        groupName: '个人任务一',
        runId: 'run-approve-9',
        approvalId: 'app-9',
        botId: BOT1_ID,
        botName: 'Claude-MBP',
        title: 'rm -rf dist',
      },
      readAt: null,
      resolvedAt: null,
      createdAt: now,
    }
    mockApi({
      'GET /notifications': [approval],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /personal/bootstrap': { projects: [], tasks: [makeTaskDto()], archivedCount: 0 },
      'POST /notifications/notif-task-1/read': undefined,
    })

    render(
      <MemoryRouter initialEntries={['/personal']}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <ActivityList embedded />
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    )

    const item = await screen.findByText('Claude-MBP 请求执行 rm -rf dist')
    fireEvent.click(item)
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe(`/tasks/${TASK_ID}?run=run-approve-9`)
    })
  })

  it('handles groupKind === "task" cleanly in WorksPage', async () => {
    const taskWork: WorkDto = {
      id: ART_1,
      groupId: TASK_ID,
      groupTitle: '个人任务一',
      groupKind: 'task',
      groupVisibility: 'private',
      type: 'prototype',
      pluginTitle: '产品原型',
      site: false,
      title: '登录原型',
      visibility: 'private',
      thumbnailUrl: null,
      access: 'view',
      canManage: false,
      createdBy: USER_ID,
      creatorName: 'Alice',
      creatorAvatar: null,
      createdAt: now,
      updatedAt: now,
    }
    mockApi({
      'GET /works': [taskWork],
      'GET /works/groups': [],
      [`GET /artifacts/${ART_1}`]: { id: ART_1, groupId: TASK_ID, groupKind: 'task', title: '登录原型' },
    })

    render(
      <MemoryRouter initialEntries={['/works']}>
        <WorksPage />
      </MemoryRouter>,
    )

    expect(await screen.findByText('登录原型')).toBeTruthy()
    // Grid card masks visibility as 仅自己可见; list view exposes 个人任务 as sourceLabel
    expect(screen.getByText('仅自己可见')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: '列表视图' }))
    expect(screen.getByText('个人任务')).toBeTruthy()
  })
})
