import type {
  BotDto,
  ConversationStatsRowDto,
  GroupDto,
  GroupPluginDto,
  GroupSchedulesDto,
  ScheduleDto,
  UserDto,
  WebhookDto,
} from '@gonggong/protocol'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import { useConnectorStore } from '../src/features/connectors/store'
import { ConversationStatsPanel } from '../src/features/conversation-stats/ConversationStatsPanel'
import { AddTabDialog } from '../src/features/group-tabs/AddTabDialog'
import { GroupCredentialsPanel } from '../src/features/groups/GroupCredentialsPanel'
import { BotsView, GroupInfo } from '../src/features/groups/GroupInfo'
import { GroupPluginsPanel } from '../src/features/groups/GroupPluginsPanel'
import { GroupSettingsDialog } from '../src/features/groups/GroupSettingsDialog'
import { PluginLayerList } from '../src/features/plugins/PluginLayer'
import { usePluginStore } from '../src/features/plugins/store'
import { RepoDialog } from '../src/features/repos/RepoDialog'
import { RepoSettings } from '../src/features/repos/RepoSettings'
import { SchedulesView } from '../src/features/schedules/SchedulesView'
import { resetSchedules } from '../src/features/schedules/store'
import { resetWebhooks } from '../src/features/webhooks/store'
import { WebhooksView } from '../src/features/webhooks/WebhooksView'
import { useToasts } from '../src/ui'
import { apiError, mockApi } from './mockApi'

class NoopSocket {
  close() {}
}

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
  name: '支付服务重构',
  kind: 'group',
  visibility: 'private',
  mode: 'partition',
  adminOnlyInvite: false,
  protectBase: false,
  notice: '',
  noticeHidden: false,
  avatar: null,
  repo: null,
  extraRepos: [],
  members: [
    { userId: 'u1', name: '王磊', avatar: null, isAdmin: true },
    { userId: 'u2', name: '李建国', avatar: null, isAdmin: true },
  ],
  botIds: [],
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

const bot = (o: Partial<BotDto> = {}): BotDto =>
  ({
    id: 'b1',
    teamId: 't1',
    name: 'Claude',
    ownerId: 'u1',
    ownerName: '王磊',
    agentKind: 'claude',
    avatar: 'role-no',
    binding: 'bound',
    presence: 'online',
    triggerScope: 'all',
    triggerList: [],
    ...o,
  }) as unknown as BotDto

const schedule = (o: Partial<ScheduleDto> = {}): ScheduleDto => ({
  id: 's1',
  groupId: 'g1',
  name: '日报',
  prompt: '汇总昨天合并的 PR',
  cron: '0 9 * * 1-5',
  runAt: null,
  timezone: 'Asia/Shanghai',
  botIds: ['b1'],
  runOptions: {},
  enabled: true,
  pausedReason: null,
  nextRunAt: '2026-10-05T01:00:00.000Z',
  lastFiredAt: null,
  lastRunId: null,
  lastBotId: null,
  lastStatus: null,
  failStreak: 0,
  ownerId: 'u1',
  ownerName: '王磊',
  createdByBotId: null,
  canManage: true,
  createdAt: '2026-10-03T10:00:00Z',
  ...o,
})

const webhook = (o: Partial<WebhookDto> = {}): WebhookDto =>
  ({
    id: 'w1',
    groupId: 'g1',
    name: 'Jenkins',
    botIds: [],
    runOptions: {},
    prompt: null,
    enabled: true,
    hasToken: false,
    lastCalledAt: null,
    lastStatus: null,
    ownerId: 'u1',
    ownerName: '王磊',
    createdByBotId: null,
    canManage: true,
    createdAt: '2026-10-03T10:00:00Z',
    ...o,
  }) as WebhookDto

const params = { approvalTimeoutMin: 30, chainMaxHops: 3, offlineWaitMin: 30 }

const held = <T,>() => {
  let release: (v: T) => void = () => {}
  const promise = new Promise<T>((r) => {
    release = r
  })
  return { promise, release }
}

beforeEach(() => {
  localStorage.clear()
  resetSchedules()
  resetWebhooks()
  useToasts.setState({ items: [] })
  usePluginStore.setState({ lists: {}, errors: {} })
  useConnectorStore.setState({ lists: {}, errors: {} })
  vi.stubGlobal('WebSocket', NoopSocket)
  useSession.setState({
    user: me,
    status: 'ready',
    tenancy: { teams: [], singleTeamMode: true, canCreateTeam: false, demoMode: false, pluginsEnabled: true },
  } as never)
  useWorkspace.setState({ groups: [group()], bots: [bot()], machines: [], botStates: {} } as never)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('G-1 notice draft survives back / close / Escape', () => {
  it('asks before discarding an unsaved group notice', async () => {
    mockApi({ 'GET /groups/g1/params': params })
    const onClose = vi.fn()
    render(
      <MemoryRouter>
        <GroupInfo group={group()} initialView="info" onClose={onClose} onSettings={() => {}} />
      </MemoryRouter>,
    )
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: '周五发版冻结' } })

    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    const alert = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(alert).getByRole('button', { name: '继续编辑' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('周五发版冻结')

    fireEvent.keyDown(document, { key: 'Escape' })
    await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '放弃更改' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('locks back / close / Escape while the notice is saving', async () => {
    let release: (v: unknown) => void = () => {}
    mockApi({
      'GET /groups/g1/params': params,
      'PATCH /groups/g1': () => new Promise((r) => (release = r)),
    })
    const onClose = vi.fn()
    render(
      <MemoryRouter>
        <GroupInfo group={group()} initialView="info" onClose={onClose} onSettings={() => {}} />
      </MemoryRouter>,
    )
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '周五发版冻结' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '保存' }).getAttribute('aria-busy')).toBe('true'),
    )
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    release(group({ notice: '周五发版冻结' }))
  })

  it('pauses the panel Escape while the discard confirm is open', async () => {
    mockApi({ 'GET /groups/g1/params': params })
    const onClose = vi.fn()
    render(
      <MemoryRouter>
        <GroupInfo group={group()} initialView="info" onClose={onClose} onSettings={() => {}} />
      </MemoryRouter>,
    )
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '周五发版冻结' } })
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('周五发版冻结')
  })

  it('goes back at once when the notice is unchanged', () => {
    mockApi({ 'GET /groups/g1/params': params })
    render(
      <MemoryRouter>
        <GroupInfo group={group()} initialView="info" onClose={() => {}} onSettings={() => {}} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('complementary', { name: '群设置' })).toBeTruthy()
  })
})

describe('G-5 leave / dissolve show progress', () => {
  it('spins the confirm button while leaving', async () => {
    const req = held<unknown>()
    mockApi({ 'GET /groups/g1/params': params, 'POST /groups/g1/leave': () => req.promise })
    render(
      <MemoryRouter>
        <GroupInfo group={group()} onClose={() => {}} onSettings={() => {}} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByText('退出群'))
    const alert = await screen.findByRole('alertdialog')
    const ok = within(alert).getByRole('button', { name: '退出群' })
    fireEvent.click(ok)
    await waitFor(() => expect(ok.getAttribute('aria-busy')).toBe('true'))
    req.release({})
  })
})

describe('G-2 credentials panel does not claim "no credentials" before it knows', () => {
  it('shows loading, then an error with retry instead of the empty sentence', async () => {
    const needs = held<unknown>()
    let fail = false
    mockApi({
      'GET /groups/g1/connectors': { connectors: [] },
      'GET /groups/g1/secret-needs': () => (fail ? apiError(500, 'internal', '服务异常') : needs.promise),
      'GET /groups/g1/secrets': [],
    })
    const { unmount } = render(<GroupCredentialsPanel group={group()} readOnly={false} />)
    expect(screen.queryByText('本群当前插件无需额外凭据或账号授权。')).toBeNull()
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0)
    needs.release([])
    await screen.findByText('本群当前插件无需额外凭据或账号授权。')
    unmount()

    fail = true
    render(<GroupCredentialsPanel group={group()} readOnly={false} />)
    await screen.findByText('凭据加载失败')
    expect(screen.queryByText('本群当前插件无需额外凭据或账号授权。')).toBeNull()
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
  })
})

describe('G-3 plugins panel surfaces install load errors', () => {
  it('does not show the empty state while installs fail, and offers retry', async () => {
    usePluginStore.setState({ lists: { g1: [] }, errors: {} })
    let fail = true
    const calls = mockApi({
      'GET /groups/g1/connectors': { connectors: [] },
      'GET /groups/g1/installs': () => (fail ? apiError(500, 'internal', '服务异常') : []),
      'GET /groups/g1/inherited-skills': [],
      'GET /groups/g1/secret-needs': [],
    })
    render(
      <MemoryRouter>
        <GroupPluginsPanel
          group={group()}
          readOnly={false}
          onOpenCredentials={() => {}}
          onOpenBots={() => {}}
          onLeave={() => {}}
        />
      </MemoryRouter>,
    )
    await screen.findByText('市场插件加载失败')
    expect(screen.queryByText('还没有可用插件')).toBeNull()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByText('还没有可用插件')
    expect(calls.filter((c) => c.path === '/groups/g1/installs').length).toBe(2)
  })
})

describe('R2 plugins panel: secondary lists never hold the main list', () => {
  const plugin = {
    id: 'p1',
    builtin: false,
    layer: 'group',
    enabledInGroup: true,
    bots: [],
    manifest: { name: 'ppt', title: 'PPT 制作', category: 'deck', description: '做演示文稿' },
  } as unknown as GroupPluginDto
  const renderPanel = () =>
    render(
      <MemoryRouter>
        <GroupPluginsPanel
          group={group()}
          readOnly={false}
          onOpenCredentials={() => {}}
          onOpenBots={() => {}}
          onLeave={() => {}}
        />
      </MemoryRouter>,
    )

  it('shows the plugins while market installs are still loading', async () => {
    usePluginStore.setState({ lists: { g1: [plugin] }, errors: {} })
    const installs = held<unknown>()
    mockApi({
      'GET /groups/g1/connectors': { connectors: [] },
      'GET /groups/g1/installs': () => installs.promise,
      'GET /groups/g1/inherited-skills': [],
      'GET /groups/g1/secret-needs': [],
    })
    renderPanel()
    expect(await screen.findByText('PPT 制作')).toBeTruthy()
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0)
    installs.release([])
  })

  it('merges a plugin failure and a market failure into one retryable alert', async () => {
    usePluginStore.setState({ lists: {}, errors: { g1: '插件目录不可用' } })
    let fail = true
    const calls = mockApi({
      'GET /groups/g1/plugins': () => (fail ? apiError(500, 'internal', '插件目录不可用') : []),
      'GET /groups/g1/connectors': { connectors: [] },
      'GET /groups/g1/installs': () => (fail ? apiError(500, 'internal', '服务异常') : []),
      'GET /groups/g1/inherited-skills': [],
      'GET /groups/g1/secret-needs': [],
    })
    renderPanel()
    await screen.findByText('插件加载失败')
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(1))
    expect(screen.queryByText('市场插件加载失败')).toBeNull()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByText('还没有可用插件')
    expect(calls.filter((c) => c.path === '/groups/g1/installs').length).toBe(2)
    expect(calls.filter((c) => c.path === '/groups/g1/plugins').length).toBe(1)
  })
})

describe('R2 credentials alert spins while connectors retry', () => {
  it('covers a connectors retry in the alert', async () => {
    let fail = true
    const again = held<unknown>()
    mockApi({
      'GET /groups/g1/connectors': () => (fail ? apiError(500, 'internal', '连接器异常') : again.promise),
      'GET /groups/g1/secret-needs': [],
      'GET /groups/g1/secrets': [],
    })
    render(<GroupCredentialsPanel group={group()} readOnly={false} />)
    await screen.findByText('凭据加载失败')
    fail = false
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /重试|正在/ }).getAttribute('aria-busy')).toBe('true'),
    )
    again.release({ connectors: [] })
  })
})

describe('G-4 立即执行 in the schedules list gives feedback', () => {
  it('spins and toasts like the chat card', async () => {
    const req = held<unknown>()
    mockApi({
      'GET /groups/g1/schedules': { schedules: [schedule()] } satisfies GroupSchedulesDto,
      'POST /schedules/s1/run': () => req.promise,
    })
    render(<SchedulesView groupId="g1" />)
    const run = await screen.findByRole('button', { name: '立即执行「日报」' })
    fireEvent.click(run)
    await waitFor(() => expect(run.getAttribute('aria-busy')).toBe('true'))
    req.release(schedule())
    await waitFor(() =>
      expect(useToasts.getState().items[0]).toMatchObject({
        type: 'success',
        message: '已触发「日报」，结果会发到群里',
      }),
    )
  })
})

describe('G-6 pulling a Bot in sends one request', () => {
  it('ignores a second click while the first is in flight', async () => {
    const req = held<unknown>()
    const calls = mockApi({ 'POST /groups/g1/bots': () => req.promise })
    render(<BotsView group={group()} isAdmin member />)
    fireEvent.click(screen.getByRole('button', { name: '拉入 Bot' }))
    const row = await screen.findByRole('menuitemcheckbox', { name: /Claude/ })
    fireEvent.click(row)
    await waitFor(() => expect(row.getAttribute('aria-busy')).toBe('true'))
    expect((row as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(row)
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/groups/g1/bots')).toHaveLength(1)
    req.release(group({ botIds: ['b1'] }))
    await waitFor(() => expect(row.getAttribute('aria-busy')).toBeNull())
  })
})

describe('R2 reply style hint follows the choice', () => {
  it('explains the picked style and locks the control while saving', async () => {
    const req = held<unknown>()
    const calls = mockApi({ 'GET /groups/g1/params': params, 'PATCH /groups/g1': () => req.promise })
    render(<GroupSettingsDialog group={group()} tab="basic" onClose={() => {}} />)
    expect(screen.getByText('Bot 按默认方式回复，可直接写代码、表名、文件路径和 SQL')).toBeTruthy()
    expect(screen.queryByText('先写结论、口语化，不贴表名、代码和 SQL，依据放在末尾')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '业务' }))
    expect(await screen.findByText('先写结论、口语化，不贴表名、代码和 SQL，依据放在末尾')).toBeTruthy()
    expect((screen.getByRole('radio', { name: '技术' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: '技术' }))
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1)
    req.release(group({ replyStyle: 'business' }))
    await waitFor(() =>
      expect((screen.getByRole('radio', { name: '技术' }) as HTMLButtonElement).disabled).toBe(false),
    )
  })
})

describe('G-7 settings switches show progress', () => {
  it('locks 仅群管理员可拉人 while saving', async () => {
    const req = held<unknown>()
    const calls = mockApi({ 'GET /groups/g1/params': params, 'PATCH /groups/g1': () => req.promise })
    render(<GroupSettingsDialog group={group()} tab="members" onClose={() => {}} />)
    const sw = screen.getByRole('switch', { name: '仅群管理员可拉人' })
    fireEvent.click(sw)
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBe('true'))
    fireEvent.click(sw)
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1)
    req.release(group({ adminOnlyInvite: true }))
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBeNull())
  })

  it('locks 禁止直推基准分支 while saving', async () => {
    const req = held<unknown>()
    mockApi({ 'PATCH /groups/g1': () => req.promise, 'GET /groups/g1/sync': {} })
    render(
      <RepoSettings group={group({ repo: { url: 'git@x.com:a/b.git', branch: 'main' } as never })} isAdmin />,
    )
    const sw = screen.getByRole('switch', { name: '禁止直推基准分支' })
    fireEvent.click(sw)
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBe('true'))
    req.release(group())
  })
})

describe('G-8 repo dialog keeps the draft', () => {
  it('does not close on a stray backdrop click', () => {
    mockApi({})
    const onClose = vi.fn()
    render(<RepoDialog group={group()} target="main" onClose={onClose} />)
    fireEvent.click(screen.getByTestId('dialog-overlay'))
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('G-9 生成令牌 shows progress and runs once', () => {
  it('spins the row button and ignores a second click', async () => {
    const req = held<unknown>()
    const calls = mockApi({
      'GET /groups/g1/webhooks': { webhooks: [webhook()] },
      'POST /webhooks/w1/rotate': () => req.promise,
    })
    render(<WebhooksView group={group()} readOnly={false} />)
    const btn = await screen.findByRole('button', { name: '生成令牌' })
    fireEvent.click(btn)
    fireEvent.click(btn)
    await waitFor(() => expect(btn.getAttribute('aria-busy')).toBe('true'))
    expect(calls.filter((c) => c.path === '/webhooks/w1/rotate')).toHaveLength(1)
    req.release({ webhook: webhook({ hasToken: true }), path: '/api/hooks/w1/tok' })
  })
})

describe('G-10 notices list shows loading', () => {
  it('spins while the notice history loads', () => {
    const req = held<unknown>()
    mockApi({ 'GET /groups/g1/notices': () => req.promise })
    render(
      <MemoryRouter>
        <GroupInfo group={group()} initialView="notices" onClose={() => {}} onSettings={() => {}} />
      </MemoryRouter>,
    )
    expect(screen.getByRole('status')).toBeTruthy()
    req.release([])
  })
})

describe('G-12 add tab accepts a bare domain and explains a bad URL', () => {
  it('normalizes example.com and flags an invalid address', async () => {
    const calls = mockApi({
      'POST /link-meta': { title: null },
      'POST /groups/g1/tabs': { tabs: [] },
      'GET /groups/g1/knowledge': { entries: [] },
    })
    render(<AddTabDialog group={group()} onClose={() => {}} />)
    const url = screen.getByRole('textbox', { name: '链接地址' })
    expect(url.getAttribute('placeholder')).toBe('example.com')
    fireEvent.change(url, { target: { value: 'not a url' } })
    expect(screen.queryByText('请输入有效的网址，如 example.com')).toBeNull()
    fireEvent.blur(url)
    expect(screen.getByText('请输入有效的网址，如 example.com')).toBeTruthy()
    fireEvent.change(url, { target: { value: 'docs.example.com' } })
    expect(screen.queryByText('请输入有效的网址，如 example.com')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path === '/groups/g1/tabs')?.body).toMatchObject({
        target: { kind: 'link', url: 'https://docs.example.com' },
      }),
    )
  })

  it('shows the bad-URL error on 添加 without posting', () => {
    const calls = mockApi({ 'GET /groups/g1/knowledge': { entries: [] } })
    render(<AddTabDialog group={group()} onClose={() => {}} />)
    fireEvent.change(screen.getByRole('textbox', { name: '链接地址' }), { target: { value: 'not a url' } })
    expect(screen.queryByText('请输入有效的网址，如 example.com')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    expect(screen.getByText('请输入有效的网址，如 example.com')).toBeTruthy()
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })
})

describe('G-13 conversation stats empty state matches the tab', () => {
  it('says no members when the member tab is empty', async () => {
    const empty: ConversationStatsRowDto[] = []
    mockApi({
      'GET /teams/t1/conversation-stats?by=conversation&days=30': empty,
      'GET /teams/t1/conversation-stats?by=user&days=30': empty,
    })
    render(<ConversationStatsPanel base="/teams/t1/conversation-stats" />)
    await screen.findByText('近 30 天没有会话')
    fireEvent.click(screen.getByRole('tab', { name: '按成员' }))
    await screen.findByText('近 30 天没有活跃成员')
  })
})

describe('G-14 plugin upload shows progress', () => {
  it('spins the folder button while uploading', async () => {
    const req = held<unknown>()
    mockApi({ 'GET /teams/t1/plugins': [], 'POST /teams/t1/plugins': () => req.promise })
    render(<PluginLayerList base="/teams/t1/plugins" />)
    const btn = await screen.findByRole('button', { name: '上传文件夹…' })
    const input = screen.getByLabelText('上传文件夹') as HTMLInputElement
    const file = new File(['{}'], 'gonggong-plugin.json', { type: 'application/json' })
    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => expect(btn.getAttribute('aria-busy')).toBe('true'))
    expect((screen.getByRole('button', { name: '上传 zip…' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
