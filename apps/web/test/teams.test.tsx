import type { GroupDto, TeamDto, TeamGroupDto, TeamMemberDto, UserDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { type Tenancy, useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import { TeamManage } from '../src/features/teams/TeamManagePage'
import { mockCrop, uploadAvatar } from './crop'
import { apiError, mockApi } from './mockApi'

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

const team = (o: Partial<TeamDto> = {}): TeamDto => ({
  id: 't1',
  name: '支付组',
  avatar: null,
  role: 'member',
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  unread: 0,
  ...o,
})

const members: TeamMemberDto[] = [
  { userId: 'u1', name: '王磊', account: 'wanglei', avatar: null, role: 'member', joinedAt: '' },
  { userId: 'u2', name: '李建国', account: 'lijg', avatar: null, role: 'owner', joinedAt: '' },
]

class FakeSocket {
  onopen = null
  onmessage = null
  onclose = null
  close() {}
}

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>
}

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Where />
    </MemoryRouter>,
  )

const teamGroup = (o: Partial<TeamGroupDto>): TeamGroupDto => ({
  id: 'g1',
  name: '支付服务重构',
  ownerName: '王磊',
  kind: 'group',
  mode: 'partition',
  repo: null,
  members: 2,
  bots: 1,
  archivedAt: null,
  teamId: 't1',
  teamName: '支付组',
  memberNames: ['王磊', '李建国'],
  joined: false,
  ...o,
})

const mine = { userId: 'u1', name: '王磊', avatar: null, isAdmin: true }

/** A group of team t1 that I (u1) am not in. */
const chatGroup = (o: Partial<GroupDto> = {}): GroupDto => ({
  id: 'g1',
  teamId: 't1',
  name: '支付服务重构',
  kind: 'group',
  mode: 'partition',
  adminOnlyInvite: false,
  protectBase: false,
  notice: '',
  noticeHidden: false,
  avatar: null,
  repo: null,
  members: [
    { userId: 'u2', name: '李建国', avatar: null, isAdmin: true },
    { userId: 'u3', name: '赵敏', avatar: null, isAdmin: false },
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

const chatRoutes = {
  'GET /groups': [],
  'GET /bots': [],
  'GET /machines': [],
  'GET /notifications/unread': { n: 0 },
}

const signIn = (tenancy: Omit<Tenancy, 'demoMode' | 'pluginsEnabled'> | null) =>
  useSession.setState({
    user: me,
    tenancy: tenancy && { ...tenancy, demoMode: false, pluginsEnabled: false },
    status: 'ready',
  })

let assign: ReturnType<typeof vi.fn>
beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('gg.locale', 'zh')
  vi.stubGlobal('WebSocket', FakeSocket)
  assign = vi.fn()
  vi.stubGlobal('location', { ...window.location, origin: 'http://10.0.0.5', assign })
  useWorkspace.setState({ groups: [], bots: [], machines: [], loaded: false, notifCount: 0 })
})
afterEach(() => vi.unstubAllGlobals())

describe('team switcher', () => {
  it('is hidden in single-team mode', async () => {
    mockApi(chatRoutes)
    signIn({ teams: [team()], singleTeamMode: true, canCreateTeam: false })
    renderAt('/')
    expect(await screen.findByText('共工空间')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /切换团队/ })).toBeNull()
  })

  it('lists my teams with unread counts and switches to the picked one', async () => {
    mockApi(chatRoutes)
    localStorage.setItem('gg.team', 't1')
    signIn({
      teams: [team(), team({ id: 't2', name: '风控组', unread: 3 })],
      singleTeamMode: false,
      canCreateTeam: false,
    })
    renderAt('/')
    fireEvent.click(await screen.findByRole('button', { name: '切换团队，当前：支付组' }))
    const menu = screen.getByRole('menu')
    expect(within(menu).getByText('3')).toBeTruthy()
    expect(within(menu).queryByText('新建团队')).toBeNull()
    fireEvent.click(within(menu).getByText('风控组'))
    expect(localStorage.getItem('gg.team')).toBe('t2')
    expect(assign).toHaveBeenCalledWith('/')
  })

  it('offers admins 邀请成员 straight to the invite tab; members do not see it', async () => {
    mockApi({ ...chatRoutes, 'GET /teams/t1/invites': [] })
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: false, canCreateTeam: false })
    const view = renderAt('/')
    fireEvent.click(await screen.findByRole('button', { name: '切换团队，当前：支付组' }))
    fireEvent.click(within(screen.getByRole('menu')).getByText('邀请成员'))
    expect(await screen.findByRole('button', { name: '生成并复制链接' })).toBeTruthy()
    expect(screen.getByTestId('where').textContent).toBe('/team/t1/invites')
    expect(screen.getByRole('heading', { name: '邀请' })).toBeTruthy()
    view.unmount()

    signIn({ teams: [team({ role: 'member' })], singleTeamMode: false, canCreateTeam: false })
    renderAt('/')
    fireEvent.click(await screen.findByRole('button', { name: '切换团队，当前：支付组' }))
    expect(within(screen.getByRole('menu')).queryByText('邀请成员')).toBeNull()
  })

  it('opens 加入团队 as a page dialog over the app, not inside the sidebar toolbar', async () => {
    mockApi(chatRoutes)
    signIn({ teams: [team()], singleTeamMode: false, canCreateTeam: false })
    renderAt('/')
    fireEvent.click(await screen.findByRole('button', { name: '切换团队，当前：支付组' }))
    fireEvent.click(within(screen.getByRole('menu')).getByText('加入团队'))
    const dialog = await screen.findByRole('dialog', { name: '加入团队' })
    expect(dialog.closest('.ui-toolbar')).toBeNull()
    expect(within(dialog).getByLabelText('邀请链接')).toBeTruthy()
  })

  it('sends someone in no team to /welcome, offering to create a team or join by invite', async () => {
    mockApi(chatRoutes)
    signIn({ teams: [], singleTeamMode: false, canCreateTeam: true })
    renderAt('/')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/welcome'))
    expect(await screen.findByText('新建一个团队，或粘贴团队管理员发给你的邀请链接加入。')).toBeTruthy()
    expect(screen.getByRole('button', { name: '新建团队' }).closest('.auth__foot')).toBeNull()
  })

  it('tells someone who may not create teams to ask for an invite', async () => {
    mockApi(chatRoutes)
    signIn({ teams: [], singleTeamMode: false, canCreateTeam: false })
    renderAt('/welcome')
    expect(
      await screen.findByText('需要加入团队才能使用。请向团队管理员索取邀请链接，粘贴到下方加入。'),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: '新建团队' })).toBeNull()
  })
})

describe('team settings', () => {
  it('is read-only for members: no editing, no invites, no member actions', async () => {
    mockApi({ 'GET /teams/t1/members': members })
    signIn(null)
    render(<TeamManage team={team()} onClose={() => {}} />)
    expect(screen.queryByRole('textbox', { name: '团队名称' })).toBeNull()
    expect(screen.queryByRole('button', { name: '邀请' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '成员' }))
    expect(await screen.findByTestId('team-member-u2')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /管理/ })).toBeNull()
    expect(screen.queryByPlaceholderText('输入账号添加成员')).toBeNull()
  })

  it('keeps leave and archive in a quiet danger section; the sole owner cannot leave', async () => {
    const owners = (list: TeamMemberDto[]) => {
      mockApi({ 'GET /teams/t1/members': list })
      signIn(null)
      return render(<TeamManage team={team({ role: 'owner' })} onClose={() => {}} />)
    }
    const asOwner = members.map((m) => ({
      ...m,
      role: m.userId === 'u1' ? ('owner' as const) : ('member' as const),
    }))
    const a = owners(asOwner)
    expect(document.activeElement).not.toBe(screen.getByRole('textbox', { name: '团队名称' }))
    expect(screen.getByText('危险操作')).toBeTruthy()
    expect(screen.getByRole('button', { name: '归档' })).toBeTruthy()
    expect(await screen.findByText('你是唯一的所有者，需先在「成员」里转让所有权')).toBeTruthy()
    expect((screen.getByRole('button', { name: '退出' }) as HTMLButtonElement).disabled).toBe(true)
    a.unmount()

    owners(asOwner.slice(0, 1))
    expect(await screen.findByText('团队只有你一人，无法退出；如需清理请联系系统管理员')).toBeTruthy()
    expect((screen.getByRole('button', { name: '退出' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('lets a member leave after confirming', async () => {
    mockApi({ 'GET /teams/t1/members': members })
    signIn(null)
    render(<TeamManage team={team()} onClose={() => {}} />)
    expect(screen.queryByRole('button', { name: '归档' })).toBeNull()
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '退出' }) as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(screen.getByRole('button', { name: '退出' }))
    expect(await screen.findByText('要退出团队「支付组」吗？')).toBeTruthy()
  })

  it('uses unified 要……吗？ titles for archive/remove/transfer and primary variant for ownership transfer', async () => {
    const adminMe = { ...members[0]!, role: 'owner' as const }
    const memberOther = { ...members[1]!, role: 'admin' as const }
    mockApi({ 'GET /teams/t1/members': [adminMe, memberOther] })
    signIn(null)
    render(<TeamManage team={team({ role: 'owner' })} onClose={() => {}} />)

    // Archive team (destructive)
    fireEvent.click(screen.getByRole('button', { name: '归档' }))
    const archiveDlg = await screen.findByRole('alertdialog', { name: '要归档团队「支付组」吗？' })
    expect(within(archiveDlg).getByRole('button', { name: '归档团队' }).className).toContain(
      'ui-btn--destructive',
    )
    fireEvent.click(within(archiveDlg).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    // Switch to 成员 tab
    fireEvent.click(screen.getByRole('button', { name: '成员' }))
    await screen.findByTestId('team-member-u2')

    // Transfer ownership (primary!)
    fireEvent.click(screen.getByRole('button', { name: '管理' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '转让所有权' }))
    const transferDlg = await screen.findByRole('alertdialog', { name: '要将团队所有权转让给 李建国 吗？' })
    const transferConfirm = within(transferDlg).getByRole('button', { name: '转让所有权' })
    expect(transferConfirm.className).toContain('ui-btn--primary')
    expect(transferConfirm.className).not.toContain('ui-btn--destructive')
    fireEvent.click(within(transferDlg).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    // Remove member (destructive)
    fireEvent.click(screen.getByRole('button', { name: '管理' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '移出团队' }))
    const removeDlg = await screen.findByRole('alertdialog', { name: '要将 李建国 移出团队吗？' })
    expect(within(removeDlg).getByRole('button', { name: '移出团队' }).className).toContain(
      'ui-btn--destructive',
    )
  })

  it('lets admins rename and create an invite link', async () => {
    const calls = mockApi({
      'PATCH /teams/t1': (body: { name: string }) => team({ role: 'admin', name: body.name }),
      'GET /teams/t1/invites': [],
      'POST /teams/t1/invites': {
        token: 'ggi_abc',
        invite: {
          id: 'i1',
          teamId: 't1',
          role: 'member',
          maxUses: null,
          uses: 0,
          expiresAt: '2026-12-01T00:00:00Z',
          createdBy: 'u1',
          revokedAt: null,
          createdAt: '',
        },
      },
    })
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: false, canCreateTeam: false })
    render(<TeamManage team={team({ role: 'admin' })} onClose={() => {}} />)
    fireEvent.change(screen.getByRole('textbox', { name: '团队名称' }), { target: { value: '支付中台' } })
    const saveBtn = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    fireEvent.click(saveBtn)
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
    await waitFor(() => expect(saveBtn.disabled && !saveBtn.hasAttribute('aria-busy')).toBe(true))
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ name: '支付中台', avatar: null })

    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    fireEvent.click(screen.getByRole('button', { name: '邀请' }))
    fireEvent.click(screen.getByRole('button', { name: '生成并复制链接' }))
    expect(await screen.findByText('http://10.0.0.5/join/ggi_abc')).toBeTruthy()
    expect(writeText).toHaveBeenCalledWith('http://10.0.0.5/join/ggi_abc')
    expect(await screen.findByText('已复制到剪贴板')).toBeTruthy()
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      role: 'member',
      expiresInDays: 7,
      maxUses: null,
    })
  })

  it('locks leaving while saving and preserves edits typed while an earlier save is in flight', async () => {
    let resolvePatch!: (v: TeamDto) => void
    mockApi({
      'PATCH /teams/t1': () =>
        new Promise<TeamDto>((r) => {
          resolvePatch = r
        }),
      'GET /teams/t1/members': members,
    })
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: false, canCreateTeam: false })
    const onClose = vi.fn()
    render(<TeamManage team={team({ role: 'admin' })} onClose={onClose} />)

    const input = screen.getByRole('textbox', { name: '团队名称' }) as HTMLInputElement
    fireEvent.change(input, { target: { value: '支付中台 A' } })
    const saveBtn = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    fireEvent.click(saveBtn)
    await waitFor(() => expect(saveBtn.getAttribute('aria-busy')).toBe('true'))

    // While saving A, user continues typing B, and trying to close or switch tab is locked.
    fireEvent.change(input, { target: { value: '支付中台 B' } })
    fireEvent.click(screen.getByRole('button', { name: '成员' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('textbox', { name: '团队名称' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '返回消息' }))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()

    // When save A completes, B is NOT overwritten and dirty stays true.
    await act(async () => resolvePatch(team({ role: 'admin', name: '支付中台 A' })))
    await waitFor(() => expect(saveBtn.hasAttribute('aria-busy')).toBe(false))
    expect(input.value).toBe('支付中台 B')
    expect(saveBtn.disabled).toBe(false)

    // Attempting to leave now opens DiscardChangesDialog because B is still unsaved.
    fireEvent.click(screen.getByRole('button', { name: '返回消息' }))
    expect(screen.getByRole('alertdialog', { name: '要放弃未保存的更改吗？' })).toBeTruthy()
  })

  it('handles clipboard failure gracefully and clears the link card when that invite is revoked', async () => {
    const invite = {
      id: 'i1',
      teamId: 't1',
      role: 'admin' as const,
      maxUses: 1,
      uses: 0,
      expiresAt: '2099-12-01T00:00:00Z',
      createdBy: 'u1',
      revokedAt: null,
      createdAt: '',
    }
    let invites: (typeof invite)[] = []
    mockApi({
      'GET /teams/t1/invites': () => invites,
      'POST /teams/t1/invites': () => {
        invites = [invite]
        return { token: 'ggi_failcopy', invite }
      },
      'DELETE /teams/t1/invites/i1': () => {
        invites = []
        return {}
      },
    })
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: false, canCreateTeam: false })

    render(<TeamManage team={team({ role: 'admin' })} tab="invites" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '生成并复制链接' }))
    expect(await screen.findByText('http://10.0.0.5/join/ggi_failcopy')).toBeTruthy()
    expect(await screen.findByText('邀请链接已生成')).toBeTruthy()
    expect(await screen.findByText('邀请链接')).toBeTruthy()
    expect(screen.getByText('刚刚生成')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(screen.queryByText('http://10.0.0.5/join/ggi_failcopy')).toBeNull())
  })

  it('lets admins upload a cropped image and reset it; the text avatar is only for no image', async () => {
    const image = '/api/avatars/0b7e7c1e-0000-4000-8000-000000000000.png'
    const calls = mockApi({
      'PUT /teams/t1/avatar': team({ role: 'admin', avatar: image }),
      'DELETE /teams/t1/avatar': team({ role: 'admin', avatar: null }),
    })
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: false, canCreateTeam: false })
    const { rerender } = render(<TeamManage team={team({ role: 'admin' })} onClose={() => {}} />)
    expect(screen.getByRole('textbox', { name: '头像文字' })).toBeTruthy()
    mockCrop()
    await uploadAvatar(screen.getByRole('main'))
    expect((calls.find((c) => c.method === 'PUT')?.body as FormData | undefined)?.get('file')).toBeInstanceOf(
      Blob,
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑头像' })).toBeNull())

    rerender(<TeamManage team={team({ role: 'admin', avatar: image })} onClose={() => {}} />)
    expect(screen.queryByRole('textbox', { name: '头像文字' })).toBeNull()
    expect(screen.getAllByRole('img', { name: '支付组' })[0]?.querySelector('img')?.getAttribute('src')).toBe(
      image,
    )
    fireEvent.click(screen.getByRole('button', { name: '恢复默认' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true))
  })

  it('guards unsaved OverviewTab edits on tab switch and 返回消息', async () => {
    mockApi({ 'GET /teams/t1/members': members })
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: false, canCreateTeam: false })

    const onCloseClean = vi.fn()
    const cleanView = render(<TeamManage team={team({ role: 'admin' })} onClose={onCloseClean} />)
    fireEvent.click(screen.getByRole('button', { name: '返回消息' }))
    expect(onCloseClean).toHaveBeenCalledTimes(1)
    cleanView.unmount()

    const onClose = vi.fn()
    render(<TeamManage team={team({ role: 'admin' })} onClose={onClose} />)
    expect(screen.getByRole('heading', { name: '概览' })).toBeTruthy()
    const nameInput = screen.getByRole('textbox', { name: '团队名称' }) as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '未保存团队名' } })

    // Switching tabs opens DiscardChangesDialog; 继续编辑 keeps edits.
    fireEvent.click(screen.getByRole('button', { name: '成员' }))
    const alert1 = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(alert1).getByRole('button', { name: '继续编辑' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(nameInput.value).toBe('未保存团队名')

    // Confirming 放弃更改 switches to 成员 and clears dirty.
    fireEvent.click(screen.getByRole('button', { name: '成员' }))
    const alert2 = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(alert2).getByRole('button', { name: '放弃更改' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByRole('heading', { name: '成员' })).toBeTruthy()

    // Switching back to 概览 resets the input; editing and leaving prompts first.
    fireEvent.click(screen.getByRole('button', { name: '概览' }))
    const freshInput = screen.getByRole('textbox', { name: '团队名称' }) as HTMLInputElement
    expect(freshInput.value).toBe('支付组')
    fireEvent.change(freshInput, { target: { value: '待放弃名称' } })
    fireEvent.click(screen.getByRole('button', { name: '返回消息' }))
    const alert3 = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(within(alert3).getByRole('button', { name: '放弃更改' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('team management tabs', () => {
  const TABS = ['群', '凭据与授权', '参数', '会话统计', '用量', '审计']

  it('are only for admins', () => {
    mockApi({ 'GET /teams/t1/members': members })
    signIn(null)
    const { unmount } = render(<TeamManage team={team()} onClose={() => {}} />)
    for (const name of TABS) expect(screen.queryByRole('button', { name })).toBeNull()
    unmount()
    render(<TeamManage team={team({ role: 'admin' })} onClose={() => {}} />)
    for (const name of TABS) expect(screen.getByRole('button', { name })).toBeTruthy()
  })

  it('shows the team its own conversation stats', async () => {
    const calls = mockApi({ 'GET /teams/t1/conversation-stats?by=conversation&days=30': [] })
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: false, canCreateTeam: false })
    render(<TeamManage team={team({ role: 'admin' })} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '会话统计' }))
    expect(await screen.findByText('近 30 天没有会话')).toBeTruthy()
    expect(calls.some((c) => c.path.startsWith('/teams/t1/conversation-stats/overview?days=30&tz='))).toBe(
      true,
    )
    expect(screen.queryByRole('tab', { name: '按团队' })).toBeNull()
  })

  it('shows the admin console usage analytics, scoped to the team', async () => {
    const calls = mockApi({})
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: false, canCreateTeam: false })
    render(<TeamManage team={team({ role: 'admin' })} tab="usage" onClose={() => {}} />)
    expect(screen.getByRole('tab', { name: '运行明细' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: '会话洞察' })).toBeTruthy()
    await waitFor(() => expect(calls.some((c) => c.path.startsWith('/teams/t1/usage/overview?'))).toBe(true))
    expect(calls.some((c) => c.path.startsWith('/teams/t1/usage/facets?'))).toBe(true)
    expect(calls.some((c) => c.path.includes('/admin/'))).toBe(false)
  })

  it('overrides params with the platform value as placeholder, and can inherit again', async () => {
    const calls = mockApi({
      'GET /teams/t1/params': {
        overrides: { chainMaxHops: 2 },
        platform: {
          approvalTimeoutMin: 30,
          chainMaxHops: 3,
          offlineWaitMin: 30,
          contextInlineTokens: 8000,
          sessionReplayTokens: 16000,
          botConcurrencyDefault: 2,
          attachmentsPerMessage: 10,
          questionsPerCard: 5,
        },
      },
      'PATCH /teams/t1': () => team({ role: 'admin' }),
    })
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: false, canCreateTeam: false })
    render(<TeamManage team={team({ role: 'admin' })} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '参数' }))
    const context = (await screen.findByLabelText(
      '每轮随消息附带的群聊上下文（token 上限）',
    )) as HTMLInputElement
    expect([context.value, context.placeholder]).toEqual(['', '8000'])
    expect((screen.getByLabelText('接力链长上限 · 群默认') as HTMLInputElement).value).toBe('2')
    fireEvent.change(context, { target: { value: '4000' } })
    fireEvent.blur(context)
    fireEvent.click(screen.getByRole('button', { name: '接力链长上限 · 群默认：恢复继承' }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ params: { contextInlineTokens: 4000 } })
  })

  it('enables 保存 while typing, so the first click saves without a blur first', async () => {
    const calls = mockApi({
      'GET /teams/t1/params': {
        overrides: {},
        platform: {
          approvalTimeoutMin: 30,
          chainMaxHops: 3,
          offlineWaitMin: 30,
          contextInlineTokens: 8000,
          sessionReplayTokens: 16000,
          botConcurrencyDefault: 2,
          attachmentsPerMessage: 10,
          questionsPerCard: 5,
        },
      },
      'PATCH /teams/t1': () => team({ role: 'admin' }),
    })
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: false, canCreateTeam: false })
    render(<TeamManage team={team({ role: 'admin' })} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '参数' }))
    const hops = await screen.findByLabelText('接力链长上限 · 群默认')
    fireEvent.change(hops, { target: { value: '45' } })
    const save = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ params: { chainMaxHops: 45 } })
  })

  it('confirms a saved form on the button itself, without a toast', async () => {
    mockApi({
      'GET /teams/t1/params': {
        overrides: {},
        platform: {
          approvalTimeoutMin: 30,
          chainMaxHops: 3,
          offlineWaitMin: 30,
          contextInlineTokens: 8000,
          sessionReplayTokens: 16000,
          botConcurrencyDefault: 2,
          attachmentsPerMessage: 10,
          questionsPerCard: 5,
        },
      },
      'PATCH /teams/t1': () => team({ role: 'admin' }),
    })
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: false, canCreateTeam: false })
    render(<TeamManage team={team({ role: 'admin' })} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '参数' }))
    const context = await screen.findByLabelText('每轮随消息附带的群聊上下文（token 上限）')
    fireEvent.change(context, { target: { value: '4000' } })
    fireEvent.blur(context)
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    const done = await screen.findByRole('button', { name: '已保存' })
    expect(done.className).toContain('ui-btn--done')
    expect(screen.queryByText('团队参数已保存')).toBeNull()
  })

  it('opens my groups; views or takes over the others; never archives', async () => {
    const calls = mockApi({
      'GET /teams/t1/groups': [
        teamGroup({ id: 'g1', name: '支付服务重构', joined: false }),
        teamGroup({ id: 'g2', name: '风控规则', joined: true }),
      ],
      'POST /teams/t1/groups/g1/takeover': chatGroup({ members: [...chatGroup().members, mine] }),
    })
    const onClose = vi.fn()
    render(
      <MemoryRouter>
        <TeamManage team={team({ role: 'admin' })} onClose={onClose} />
        <Where />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: '群' }))
    expect(await screen.findAllByText('2 位成员 · 1 个 Bot')).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: '查看成员' })[0]!)
    const list = await screen.findByRole('dialog', { name: '「支付服务重构」的成员' })
    expect(within(list).getByText('李建国')).toBeTruthy()
    fireEvent.click(within(list).getByRole('button', { name: '完成' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '「支付服务重构」的成员' })).toBeNull())
    expect(screen.queryByRole('button', { name: '归档' })).toBeNull()
    expect(screen.getAllByRole('button', { name: '打开' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: '查看' })).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '打开' }))
    expect(screen.getByTestId('where').textContent).toBe('/g/g2')
    fireEvent.click(screen.getByRole('button', { name: '查看' }))
    expect(screen.getByTestId('where').textContent).toBe('/g/g1')

    fireEvent.click(screen.getByRole('button', { name: '进群并成为管理员' }))
    const confirm = await screen.findByRole('alertdialog', {
      name: '要进群并成为「支付服务重构」的群管理员吗？',
    })
    const takeoverConfirm = within(confirm).getByRole('button', { name: '进群并成为管理员' })
    expect(takeoverConfirm.className).toContain('ui-btn--primary')
    expect(takeoverConfirm.className).not.toContain('ui-btn--destructive')
    fireEvent.click(takeoverConfirm)
    await waitFor(() => expect(calls.some((c) => c.path === '/teams/t1/groups/g1/takeover')).toBe(true))
    expect(onClose).not.toHaveBeenCalled()
    expect(useWorkspace.getState().groups.map((g) => g.id)).toEqual(['g1'])
  })

  it('heads 概览 with the team and its counts, each count opening its tab', async () => {
    mockApi({
      'GET /teams/t1/members': members,
      'GET /teams/t1/groups': [teamGroup({ id: 'g1' }), teamGroup({ id: 'g2' }), teamGroup({ id: 'g3' })],
    })
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: false, canCreateTeam: false })
    render(<TeamManage team={team({ role: 'admin' })} onClose={() => {}} />)
    const hero = screen.getByRole('region', { name: '支付组' })
    expect(within(hero).getByText('管理员')).toBeTruthy()
    await waitFor(() => expect(within(hero).getByRole('button', { name: /2\s*成员/ })).toBeTruthy())
    await waitFor(() => expect(within(hero).getByRole('button', { name: /3\s*群/ })).toBeTruthy())
    fireEvent.click(within(hero).getByRole('button', { name: /成员/ }))
    expect(screen.getByRole('heading', { name: '成员' })).toBeTruthy()
  })

  it('staggers rows in only the first time a list arrives; coming back just fades', async () => {
    const mine = team({ id: 't9', role: 'admin' })
    mockApi({ 'GET /teams/t9/members': members, 'GET /teams/t9/groups': [teamGroup({ teamId: 't9' })] })
    render(
      <MemoryRouter>
        <TeamManage team={mine} tab="groups" onClose={() => {}} />
      </MemoryRouter>,
    )
    const first = (await screen.findByText('支付服务重构')).closest('.ui-group') as HTMLElement
    expect(first.className).toContain('team-rows--intro')
    fireEvent.click(screen.getByRole('button', { name: '成员' }))
    fireEvent.click(screen.getByRole('button', { name: '群' }))
    const again = (await screen.findByText('支付服务重构')).closest('.ui-group') as HTMLElement
    expect(again.className).toContain('team-rows--fade')
    expect(again.className).not.toContain('team-rows--intro')
  })

  it('shows an empty state when the team has no groups or repos', async () => {
    mockApi({ 'GET /teams/t1/groups': [], 'GET /teams/t1/repos': [] })
    render(
      <MemoryRouter>
        <TeamManage team={team({ role: 'admin' })} tab="groups" onClose={() => {}} />
      </MemoryRouter>,
    )
    expect((await screen.findByText('团队里还没有群')).closest('.ui-empty')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '仓库' }))
    expect((await screen.findByText('团队里还没有仓库')).closest('.ui-empty')).toBeTruthy()
  })

  it('saves the team MCP layer under the team', async () => {
    const calls = mockApi({
      'GET /teams/t1/mcp': [
        {
          id: 'm1',
          enabled: true,
          config: { transport: 'http', name: 'wiki', url: 'https://mcp.corp/wiki', headers: {} },
          updatedAt: '',
        },
      ],
      'PATCH /teams/t1/mcp/m1': (b: unknown) => b,
      'GET /teams/t1/plugin-list': { items: [], reviews: 0 },
    })
    render(<TeamManage team={team({ role: 'owner' })} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '插件' }))
    fireEvent.click(screen.getByRole('button', { name: '开发者配置（自定义 MCP）' }))
    expect(await screen.findByText('wiki')).toBeTruthy()
    expect(screen.getByText('团队层')).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: '启用 wiki' }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true))
    expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({ enabled: false })
  })
})

describe('single-team mode', () => {
  it('keeps 团队设置 in the account menu while hiding team switching', async () => {
    mockApi({ ...chatRoutes, 'GET /teams/t1/members': members })
    signIn({ teams: [team({ role: 'owner' })], singleTeamMode: true, canCreateTeam: false })
    renderAt('/')
    expect(await screen.findByText('共工空间')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /切换团队/ })).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: '账户菜单' })[0] as HTMLElement)
    fireEvent.click(within(screen.getByRole('menu')).getByText('团队设置'))
    const nav = await screen.findByRole('navigation', { name: '团队设置' })
    expect(screen.getByTestId('where').textContent).toBe('/team/t1/overview')
    expect(within(nav).getByRole('button', { name: '插件' })).toBeTruthy()
    expect(within(nav).getByRole('button', { name: '凭据与授权' })).toBeTruthy()
    expect(screen.queryByText('新建团队')).toBeNull()
  })

  it('offers admins 邀请成员 in the account menu', async () => {
    mockApi({ ...chatRoutes, 'GET /teams/t1/invites': [] })
    signIn({ teams: [team({ role: 'owner' })], singleTeamMode: true, canCreateTeam: false })
    renderAt('/')
    fireEvent.click((await screen.findAllByRole('button', { name: '账户菜单' }))[0] as HTMLElement)
    fireEvent.click(within(screen.getByRole('menu')).getByText('邀请成员'))
    expect(await screen.findByRole('button', { name: '生成并复制链接' })).toBeTruthy()
    expect(screen.getByTestId('where').textContent).toBe('/team/t1/invites')
  })

  it('has no 团队设置 entry outside single-team mode (the switcher has it)', async () => {
    mockApi(chatRoutes)
    signIn({ teams: [team()], singleTeamMode: false, canCreateTeam: false })
    renderAt('/')
    fireEvent.click((await screen.findAllByRole('button', { name: '账户菜单' }))[0] as HTMLElement)
    expect(within(screen.getByRole('menu')).queryByText('团队设置')).toBeNull()
  })
})

describe('join page', () => {
  it('shows the invite to a signed-out visitor with login and sign-up paths', async () => {
    mockApi({
      'GET /me': apiError(401, 'unauthorized'),
      'GET /invites/ggi_abc': { teamName: '支付组', inviterName: '李建国', valid: true },
    })
    useSession.setState({ user: null, tenancy: null, status: 'idle' })
    renderAt('/join/ggi_abc')
    expect(await screen.findByText('李建国 邀请你加入')).toBeTruthy()
    expect(screen.getByRole('heading', { name: '支付组' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '注册并加入' }).getAttribute('href')).toBe(
      '/register?invite=ggi_abc',
    )
    fireEvent.click(screen.getByRole('button', { name: '登录后加入' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/login'))
  })

  it('joins a signed-in user and switches to the team', async () => {
    const calls = mockApi({
      'GET /invites/ggi_abc': { teamName: '支付组', inviterName: '李建国', valid: true },
      'POST /invites/ggi_abc/accept': team({ id: 't9' }),
    })
    signIn({ teams: [team()], singleTeamMode: false, canCreateTeam: false })
    renderAt('/join/ggi_abc')
    fireEvent.click(await screen.findByRole('button', { name: '加入团队' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/'))
    expect(localStorage.getItem('gg.team')).toBe('t9')
    expect(calls.some((c) => c.path === '/invites/ggi_abc/accept')).toBe(true)
  })

  it('says when the invite is no longer valid', async () => {
    mockApi({ 'GET /invites/ggi_old': { teamName: '支付组', inviterName: '李建国', valid: false } })
    signIn(null)
    renderAt('/join/ggi_old')
    expect(await screen.findByRole('heading', { name: '邀请链接已失效' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '加入团队' })).toBeNull()
  })

  it('stops loading on an unknown invite and gives a signed-out visitor a way to log in', async () => {
    mockApi({
      'GET /me': apiError(401, 'unauthorized'),
      'GET /invites/ggi_bad': apiError(404, 'not_found', '邀请链接无效'),
    })
    useSession.setState({ user: null, tenancy: null, status: 'idle' })
    renderAt('/join/ggi_bad')
    expect(await screen.findByRole('heading', { name: '邀请链接已失效' })).toBeTruthy()
    expect(screen.queryByText('正在读取邀请…')).toBeNull()
    expect(screen.queryByText('邀请链接无效')).toBeNull()
    expect(screen.getByText('该链接已过期或被撤销，请联系团队管理员重新邀请。')).toBeTruthy()
    expect(screen.getByRole('link', { name: '返回登录' }).getAttribute('href')).toBe('/login')
  })
})

describe('viewing a group as team admin (plan D19)', () => {
  it('is read-only until the team admin joins as group admin', async () => {
    const calls = mockApi({
      ...chatRoutes,
      'GET /groups/g1': chatGroup(),
      'GET /groups/g1/timeline?limit=50': {
        messages: [
          {
            id: 'm1',
            seq: 1,
            groupId: 'g1',
            kind: 'user',
            authorId: 'u2',
            authorName: '李建国',
            body: '周五前完成评审',
            mentions: [],
            runId: null,
            createdAt: '2026-01-01T00:00:00Z',
            attachments: [],
            quote: null,
          },
        ],
        runs: [],
      },
      'POST /teams/t1/groups/g1/takeover': chatGroup({ members: [...chatGroup().members, mine] }),
    })
    localStorage.setItem('gg.team', 't1')
    signIn({ teams: [team({ role: 'admin' })], singleTeamMode: true, canCreateTeam: false })
    renderAt('/g/g1')
    const banner = await screen.findByTestId('readonly-banner')
    expect(within(banner).getByText(/你正以团队管理员身份查看此群/)).toBeTruthy()
    // Shown as members see it, but nothing in it can be acted on.
    expect((await screen.findByText('周五前完成评审')).closest('[inert]')).toBeTruthy()
    expect(screen.queryByPlaceholderText(/触发 Bot/)).toBeNull()
    expect(screen.queryByRole('button', { name: '群设置' })).toBeNull()
    expect(calls.some((c) => c.method === 'POST' && c.path === '/groups/g1/read')).toBe(false)

    fireEvent.click(within(banner).getByRole('button', { name: '进群并成为管理员' }))
    const takeoverDlg = await screen.findByRole('alertdialog', {
      name: '要进群并成为「支付服务重构」的群管理员吗？',
    })
    expect(within(takeoverDlg).getByRole('button', { name: '进群并成为管理员' }).className).toContain(
      'ui-btn--primary',
    )
    fireEvent.click(within(takeoverDlg).getByRole('button', { name: '进群并成为管理员' }))
    expect(await screen.findByPlaceholderText(/触发 Bot/)).toBeTruthy()
    expect(screen.queryByTestId('readonly-banner')).toBeNull()
  })
})
