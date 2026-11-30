import type {
  AdminScheduleDto,
  AdminSchedulesDto,
  AdminTeamDto,
  DaemonRelease,
  GroupDto,
  GroupSchedulesDto,
  KnowledgeEntryDto,
  MySecretDto,
  ScheduleDto,
  SystemParams,
  UserDto,
} from '@gonggong/protocol'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import { KnowledgeHistory } from '../src/features/knowledge/KnowledgeHistory'
import { ScheduleCard } from '../src/features/schedules/ScheduleCard'
import { SchedulesView } from '../src/features/schedules/SchedulesView'
import { resetSchedules } from '../src/features/schedules/store'
import { MySecrets } from '../src/features/secrets/MySecrets'
import { useGitAccounts } from '../src/features/settings/api'
import { SettingsDialog } from '../src/features/settings/SettingsDialog'
import { useToasts } from '../src/ui'
import { apiError, mockApi } from './mockApi'

class NoopSocket {
  close() {}
  send() {}
}

const admin: UserDto = {
  id: 'u0',
  account: 'chenchen',
  name: '陈晨',
  role: 'sysadmin',
  mustChangePassword: false,
  disabled: false,
  gitProtocol: 'auto',
  email: null,
  avatar: null,
}

const held = <T,>() => {
  let release: (v: T) => void = () => {}
  const promise = new Promise<T>((r) => {
    release = r
  })
  return { promise, release }
}

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )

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
  nextRunAt: '2026-12-01T01:00:00.000Z',
  lastFiredAt: null,
  lastRunId: null,
  lastBotId: null,
  lastStatus: null,
  failStreak: 0,
  ownerId: 'u0',
  ownerName: '陈晨',
  createdByBotId: null,
  canManage: true,
  createdAt: '2026-11-20T10:00:00Z',
  ...o,
})

const adminSchedule = (o: Partial<AdminScheduleDto> = {}): AdminScheduleDto =>
  ({
    ...schedule(),
    teamId: 't1',
    teamName: '产品研发团队',
    groupName: '研发群',
    groupKind: 'group',
    name: '每日构建巡检任务',
    botNames: ['研发助手 Bot'],
    ...o,
  }) as AdminScheduleDto

const team: AdminTeamDto = {
  id: 't1',
  name: '产品研发团队',
  avatar: null,
  ownerId: 'u0',
  ownerName: '陈晨',
  members: 3,
  archivedAt: null,
  createdAt: '2026-10-01T00:00:00Z',
}

beforeEach(() => {
  localStorage.setItem('gg.locale', 'zh')
  vi.stubGlobal('WebSocket', NoopSocket)
  resetSchedules()
  useToasts.setState({ items: [] })
  useGitAccounts.setState({ accounts: null })
  useSession.setState({ user: admin, status: 'ready' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('K-3 立即执行 confirms once', () => {
  const initial = useWorkspace.getState()
  beforeEach(() =>
    useWorkspace.setState({
      groups: [{ id: 'g1', botIds: ['b1'] } as unknown as GroupDto],
      bots: [],
    } as never),
  )
  afterEach(() => useWorkspace.setState(initial, true))
  it('the schedules list shows a single toast, not ×2', async () => {
    mockApi({
      'GET /groups/g1/schedules': { schedules: [schedule()] } satisfies GroupSchedulesDto,
      'POST /schedules/s1/run': schedule(),
    })
    render(<SchedulesView groupId="g1" />)
    fireEvent.click(await screen.findByRole('button', { name: '立即执行「日报」' }))
    await waitFor(() =>
      expect(useToasts.getState().items[0]).toMatchObject({ message: '已触发「日报」，结果会发到群里' }),
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(useToasts.getState().items[0]?.count).toBe(1)
  })

  it('the chat card shows a single toast, not ×2', async () => {
    mockApi({
      'GET /groups/g1/schedules': { schedules: [schedule()] } satisfies GroupSchedulesDto,
      'POST /schedules/s1/run': schedule(),
    })
    render(<ScheduleCard scheduleId="s1" groupId="g1" fallback="日报" />)
    fireEvent.click(await screen.findByRole('button', { name: '立即执行' }))
    await waitFor(() =>
      expect(useToasts.getState().items[0]).toMatchObject({ message: '已触发「日报」，结果会发到群里' }),
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(useToasts.getState().items[0]?.count).toBe(1)
  })
})

describe('K-4 a pasted Git token is not lost by a stray close', () => {
  it('asks before closing 添加 Git 账号 with a token typed in', async () => {
    mockApi({ 'GET /me/git-accounts': [] })
    render(<SettingsDialog page="git" onClose={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: '添加账号…' }))
    fireEvent.change(screen.getByLabelText('Token'), { target: { value: 'github_pat_123' } })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    const alert = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(alert).getByRole('button', { name: '继续编辑' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect((screen.getByLabelText('Token') as HTMLInputElement).value).toBe('github_pat_123')
  })
})

describe('K-5 管理后台 · 定时任务 switch answers at once', () => {
  it('flips and spins while saving, and a second row is not silently ignored', async () => {
    const req = held<unknown>()
    const calls = mockApi({
      'GET /admin/teams': () => [team],
      'GET /admin/schedules': (): AdminSchedulesDto => ({
        schedules: [adminSchedule(), adminSchedule({ id: 's2', name: '周报汇总' })],
        stats: { enabled: 2, fired24h: 0, failed24h: 0, autoPaused: 0 },
      }),
      'PATCH /admin/schedules/s1': () => req.promise,
      'PATCH /admin/schedules/s2': () => adminSchedule({ id: 's2', enabled: false }),
    })
    renderAt('/admin/schedules')
    const sw = await screen.findByRole('switch', { name: '启用「每日构建巡检任务」' })
    fireEvent.click(sw)
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBe('true'))
    expect(sw.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(screen.getByRole('switch', { name: '启用「周报汇总」' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PATCH' && c.path === '/admin/schedules/s2')).toBe(true),
    )
    req.release(adminSchedule({ enabled: false }))
  })
})

describe('K-6 系统参数 switches show they are saving', () => {
  it('spins the switch being saved and holds the others', async () => {
    const req = held<unknown>()
    const params = {
      approvalTimeoutMin: 30,
      chainMaxHops: 3,
      offlineWaitMin: 30,
      registrationOpen: false,
      singleTeamMode: false,
      teamCreation: 'all',
      demoMode: false,
      pluginsEnabled: true,
      pluginCodeEnabled: false,
    } as unknown as SystemParams
    mockApi({ 'GET /admin/params': params, 'PUT /admin/params': () => req.promise })
    renderAt('/admin/params')
    const reg = await screen.findByRole('switch', { name: '开放自助注册' })
    fireEvent.click(reg)
    await waitFor(() => expect(reg.getAttribute('aria-busy')).toBe('true'))
    expect((screen.getByRole('switch', { name: '演示模式' }) as HTMLInputElement).disabled).toBe(true)
    req.release(params)
  })
})

describe('K-7 我的密钥 keeps the list when a refresh fails', () => {
  it('a failed reload after data keeps the rows', async () => {
    const item = {
      secret: { id: 's5', name: 'JIRA_TOKEN', mode: 'personal', description: '', expiresAt: null },
      where: '支付服务重构',
      mine: {
        last4: 'abcd',
        updatedBy: null,
        updatedAt: new Date().toISOString(),
        allowForeignMachines: false,
      },
    } as unknown as MySecretDto
    let fail = false
    mockApi({
      'GET /me/secrets': () => (fail ? apiError(500, 'err', '密钥服务不可用') : [item]),
      'PUT /me/secrets/s5': () => {
        fail = true
        return {}
      },
    })
    render(<MySecrets />)
    await screen.findByText('JIRA_TOKEN')
    fireEvent.click(screen.getByRole('switch', { name: /JIRA_TOKEN/ }))
    await screen.findByText('密钥服务不可用')
    expect(screen.getByText('JIRA_TOKEN')).toBeTruthy()
  })
})

describe('K-8 knowledge history says it is loading', () => {
  it('shows a spinner, not an empty box, until versions arrive', async () => {
    const req = held<unknown>()
    mockApi({ 'GET /knowledge/k1/versions': () => req.promise })
    const entry = { id: 'k1', title: '发布流程' } as KnowledgeEntryDto
    render(<KnowledgeHistory entry={entry} onClose={() => {}} />)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('status')).toBeTruthy()
    req.release([])
  })
})

describe('K-11 版本说明 cannot be saved empty', () => {
  it('disables 保存版本说明 instead of warning after the click', async () => {
    const rel: DaemonRelease = {
      version: '0.4.25',
      releaseNotes: '初始说明',
      builds: {},
      cast: {},
      desktop: {},
      update: {},
      signature: {},
    }
    mockApi({ 'GET /admin/daemon-release': rel, 'GET /admin/machines': [] })
    renderAt('/admin/releases')
    fireEvent.click(await screen.findByRole('button', { name: '编辑版本说明' }))
    const save = screen.getByRole('button', { name: '保存版本说明' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(screen.getByRole('textbox', { name: '版本说明' }), { target: { value: '   ' } })
    expect(save.disabled).toBe(true)
    fireEvent.change(screen.getByRole('textbox', { name: '版本说明' }), { target: { value: '修复登录' } })
    expect(save.disabled).toBe(false)
  })
})

describe('K-12 new account names are lowercased as typed', () => {
  it('turns WangLei into wanglei', async () => {
    mockApi({ 'GET /admin/users': [] })
    renderAt('/admin/users')
    fireEvent.click((await screen.findAllByRole('button', { name: '新建账号…' }))[0]!)
    const field = (await screen.findByRole('textbox', { name: '账号' })) as HTMLInputElement
    fireEvent.change(field, { target: { value: 'WangLei' } })
    expect(field.value).toBe('wanglei')
  })
})
