import type { UserDto } from '@gonggong/protocol'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { GLASS_STORAGE_KEY } from '../src/app/glass'
import { useSession } from '../src/app/session'
import { initTheme, setTheme, THEME_STORAGE_KEY } from '../src/app/theme'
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

class NoopSocket {
  close() {}
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

const fill = (label: string, value: string, exact = true) =>
  fireEvent.change(screen.getByLabelText(label, { exact }), { target: { value } })

/** Account menu → 设置…; resolves to the settings window. */
async function openSettings() {
  fireEvent.click(await screen.findByRole('button', { name: '账户菜单' }))
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: '设置…' }))
  return screen.findByRole('dialog', { name: '外观' })
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', NoopSocket)
  useSession.setState({ user: null, status: 'idle' })
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('login page', () => {
  it('backs the stage with the two logo rings instead of waves', async () => {
    mockApi({ 'GET /me': () => apiError(401, 'unauthorized') })
    const { container } = renderAt('/login')
    await screen.findByRole('heading', { name: '登录' })
    const rings = container.querySelector('.auth-rings')
    expect(rings?.getAttribute('aria-hidden')).toBe('true')
    expect(rings?.querySelectorAll('.auth-rings__ring')).toHaveLength(2)
    expect(rings?.querySelectorAll('.auth-rings__pupil')).toHaveLength(2)
    expect(container.querySelector('.auth-waves')).toBeNull()
  })

  it('logs in and lands on the workspace', async () => {
    const calls = mockApi({
      'GET /me': () => apiError(401, 'unauthorized'),
      'POST /auth/login': me,
    })
    renderAt('/login')
    expect(await screen.findByRole('heading', { name: '登录' })).toBeTruthy()
    // Accounts are issued by the sysadmin: no sign-up entry, only the form's own affordances.
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'English',
      '切换到深色',
      '显示明文',
      '忘记密码？',
      '登录',
    ])
    fill('账号', 'wanglei')
    fill('密码', 'password123')
    fireEvent.click(screen.getByRole('button', { name: '登录' }))
    expect(await screen.findByRole('navigation', { name: '会话列表' })).toBeTruthy()
    expect(calls.find((c) => c.path === '/auth/login')?.body).toEqual({
      account: 'wanglei',
      password: 'password123',
    })
  })

  it('remembers the account, reveals the password and explains a forgotten password', async () => {
    mockApi({ 'GET /me': () => apiError(401, 'unauthorized'), 'POST /auth/login': me })
    renderAt('/login')
    await screen.findByTestId('login-page')
    fill('账号', 'wanglei')
    fill('密码', 'password123')
    fireEvent.click(screen.getByRole('button', { name: '显示明文' }))
    expect(screen.getByLabelText('密码', { exact: true }).getAttribute('type')).toBe('text')
    fireEvent.click(screen.getByRole('button', { name: '忘记密码？' }))
    expect(screen.getByText(/请联系系统管理员重置密码/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText('记住我'))
    fireEvent.click(screen.getByRole('button', { name: '登录' }))
    await screen.findByRole('navigation', { name: '会话列表' })
    expect(localStorage.getItem('gonggong.lastAccount')).toBe('wanglei')
  })

  it('accepts the account in any case, since every account is lowercase', async () => {
    const calls = mockApi({ 'GET /me': () => apiError(401, 'unauthorized'), 'POST /auth/login': me })
    renderAt('/login')
    await screen.findByTestId('login-page')
    expect(screen.getByLabelText('账号').getAttribute('autocapitalize')).toBe('none')
    fill('账号', ' WangLei ')
    fill('密码', 'password123')
    fireEvent.click(screen.getByRole('button', { name: '登录' }))
    await screen.findByRole('navigation', { name: '会话列表' })
    expect(calls.find((c) => c.path === '/auth/login')?.body).toEqual({
      account: 'wanglei',
      password: 'password123',
    })
  })

  it('shows the server error', async () => {
    mockApi({ 'POST /auth/login': () => apiError(401, 'unauthorized', '账号或密码错误') })
    renderAt('/login')
    await screen.findByTestId('login-page')
    fill('账号', 'wanglei')
    fill('密码', 'nope')
    fireEvent.click(screen.getByRole('button', { name: '登录' }))
    expect((await screen.findByRole('alert')).textContent).toContain('账号或密码错误')
    expect(screen.getByTestId('login-page')).toBeTruthy()
  })

  it('skips the form shake animation under prefers-reduced-motion: reduce', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' }))
    const { AuthCard } = await import('../src/features/auth/AuthCard')
    const { rerender, container } = render(
      <MemoryRouter>
        <AuthCard variant="login" errorKey={0} onSubmit={(e) => e.preventDefault()}>
          <div />
        </AuthCard>
      </MemoryRouter>,
    )
    const form = container.querySelector('.auth__form') as HTMLElement
    rerender(
      <MemoryRouter>
        <AuthCard variant="login" errorKey={1} onSubmit={(e) => e.preventDefault()}>
          <div />
        </AuthCard>
      </MemoryRouter>,
    )
    // Reduced motion must not animate horizontal translate on the form.
    expect(form.style.transform).toBe('')
  })

  it('navigates crisply (~240ms) after login succeeds without blanking the form', async () => {
    vi.useFakeTimers()
    try {
      mockApi({ 'GET /me': () => apiError(401, 'unauthorized'), 'POST /auth/login': me })
      renderAt('/login')
      await vi.waitFor(() => expect(screen.getByTestId('login-page')).toBeTruthy())
      fill('账号', 'wanglei')
      fill('密码', 'password123')
      fireEvent.click(screen.getByRole('button', { name: '登录' }))
      await vi.waitFor(() => expect(screen.getByTestId('login-page').hasAttribute('data-leaving')).toBe(true))
      await vi.advanceTimersByTimeAsync(240)
      expect(useSession.getState().user?.id).toBe('u1')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('self sign-up', () => {
  it('shows 立即注册 only while the sysadmin has opened registration, and signs the new member in', async () => {
    const calls = mockApi({
      'GET /me': () => apiError(401, 'unauthorized'),
      'GET /auth/options': { registrationOpen: true },
      'POST /auth/register': { ...me, mustChangePassword: false },
    })
    renderAt('/login')
    fireEvent.click(await screen.findByRole('link', { name: '立即注册' }))
    expect(await screen.findByRole('heading', { name: '注册' })).toBeTruthy()
    fill('账号', 'wanglei')
    fill('姓名', '王磊')
    fill('密码', 'password123')
    fill('确认密码', 'password124')
    fireEvent.click(screen.getByRole('button', { name: '注册并进入' }))
    expect((await screen.findByRole('alert')).textContent).toContain('两次输入的密码不一致')
    fill('确认密码', 'password123')
    fireEvent.click(screen.getByRole('button', { name: '注册并进入' }))
    expect(await screen.findByRole('navigation', { name: '会话列表' })).toBeTruthy()
    expect(calls.find((c) => c.path === '/auth/register')?.body).toEqual({
      account: 'wanglei',
      name: '王磊',
      password: 'password123',
    })
  })

  it('lowercases the account itself and puts the caret on the field that needs fixing', async () => {
    const calls = mockApi({
      'GET /me': () => apiError(401, 'unauthorized'),
      'GET /auth/options': { registrationOpen: true },
      'POST /auth/register': { ...me, mustChangePassword: false },
    })
    renderAt('/register')
    await screen.findByRole('heading', { name: '注册' })
    expect(screen.getByLabelText('账号').getAttribute('autocapitalize')).toBe('none')
    fill('账号', 'WangLei')
    fill('密码', 'password123')
    fill('确认密码', 'password123')
    fireEvent.click(screen.getByRole('button', { name: '注册并进入' }))
    expect((await screen.findByRole('alert')).textContent).toContain('请填写姓名')
    expect(document.activeElement).toBe(screen.getByLabelText('姓名'))
    fill('姓名', '王磊')
    fill('确认密码', 'password124')
    fireEvent.click(screen.getByRole('button', { name: '注册并进入' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('确认密码')))
    fill('确认密码', 'password123')
    fireEvent.click(screen.getByRole('button', { name: '注册并进入' }))
    await screen.findByRole('navigation', { name: '会话列表' })
    expect(calls.find((c) => c.path === '/auth/register')?.body).toMatchObject({ account: 'wanglei' })
  })

  it('goes straight in after signing up with an invite, which already joined the team', async () => {
    mockApi({
      'GET /me': () => apiError(401, 'unauthorized'),
      'GET /auth/options': { registrationOpen: false },
      'POST /auth/register': { ...me, mustChangePassword: false },
    })
    renderAt('/register?invite=ggi_abc')
    fill('账号', 'wanglei')
    fill('姓名', '王磊')
    fill('密码', 'password123')
    fill('确认密码', 'password123')
    fireEvent.click(await screen.findByRole('button', { name: '注册并进入' }))
    expect(await screen.findByRole('navigation', { name: '会话列表' })).toBeTruthy()
    expect(screen.queryByTestId('join-page')).toBeNull()
  })

  it('carries the product tagline under the logo for narrow screens, where the stage is hidden', async () => {
    mockApi({ 'GET /me': () => apiError(401, 'unauthorized') })
    renderAt('/login')
    const head = (await screen.findByRole('heading', { name: '登录' })).closest('.auth__head') as HTMLElement
    expect(head.querySelector('.auth__tagline')?.textContent).toBe('在群里 @ 一下，队友的 Bot 就开工。')
  })

  it('keeps the admin-contact line when registration is closed, and the register page says so', async () => {
    mockApi({
      'GET /me': () => apiError(401, 'unauthorized'),
      'GET /auth/options': { registrationOpen: false },
    })
    renderAt('/login')
    expect(await screen.findByText('还没有账号？请联系系统管理员开通')).toBeTruthy()
    expect(screen.queryByRole('link', { name: '立即注册' })).toBeNull()
    cleanup()
    renderAt('/register')
    expect(await screen.findByText('当前未开放注册，请联系系统管理员创建账号。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '注册并进入' })).toBeNull()
  })
})

describe('forced password change', () => {
  it('blocks the app until the password is changed', async () => {
    const calls = mockApi({
      'GET /me': { ...me, mustChangePassword: true },
      'POST /auth/password': { ...me, mustChangePassword: false },
    })
    renderAt('/')
    await screen.findByLabelText('初始密码')
    expect(screen.queryByRole('navigation', { name: '会话列表' })).toBeNull()
    // The workspace endpoints refuse until then; loading early only raised an error toast.
    expect(calls.some((c) => c.path === '/bots')).toBe(false)

    fill('初始密码', 'init-pass')
    fill('新密码', 'new-pass-1')
    fill('确认新密码', 'new-pass-2')
    fireEvent.click(screen.getByRole('button', { name: '修改密码' }))
    expect((await screen.findByRole('alert')).textContent).toContain('两次输入的新密码不一致')
    expect(calls.some((c) => c.path === '/auth/password')).toBe(false)

    fill('确认新密码', 'new-pass-1')
    fireEvent.click(screen.getByRole('button', { name: '修改密码' }))
    expect(await screen.findByRole('navigation', { name: '会话列表' })).toBeTruthy()
    await waitFor(() => expect(calls.some((c) => c.path === '/bots')).toBe(true))
    expect(calls.find((c) => c.path === '/auth/password')?.body).toEqual({
      oldPassword: 'init-pass',
      newPassword: 'new-pass-1',
    })
  })
  it('right after login, reuses the password just typed instead of asking for it again', async () => {
    const calls = mockApi({
      'GET /me': () => apiError(401, 'unauthorized'),
      'POST /auth/login': { ...me, mustChangePassword: true },
      'POST /auth/password': { ...me, mustChangePassword: false },
    })
    renderAt('/login')
    await screen.findByLabelText('账号')
    fill('账号', 'wanglei')
    fill('密码', 'init-pass')
    fireEvent.click(screen.getByRole('button', { name: '登录' }))
    await screen.findByLabelText('新密码')
    expect(screen.queryByLabelText('初始密码')).toBeNull()
    expect(screen.getByRole('heading', { name: '先设置只属于你的密码。' })).toBeTruthy()
    expect(screen.getByRole('list', { name: '首次登录进度' }).textContent).toContain('开始使用共工空间')
    fill('新密码', 'new-pass-1')
    fill('确认新密码', 'new-pass-1')
    fireEvent.click(screen.getByRole('button', { name: '修改密码' }))
    expect(await screen.findByRole('navigation', { name: '会话列表' })).toBeTruthy()
    expect(calls.find((c) => c.path === '/auth/password')?.body).toEqual({
      oldPassword: 'init-pass',
      newPassword: 'new-pass-1',
    })
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('init-pass')
  })

  it('checks the new password live and refuses reusing the current one', async () => {
    const calls = mockApi({ 'GET /me': { ...me, mustChangePassword: true } })
    renderAt('/')
    await screen.findByLabelText('初始密码')
    const rule = (name: string) => screen.getByText(name).closest('li')?.getAttribute('data-state')
    fill('初始密码', 'same-pass-1')
    fill('新密码', 'same-pass-1')
    fill('确认新密码', 'same-pass-1')
    expect([rule('至少 8 位'), rule('与原密码不同'), rule('两次输入一致')]).toEqual(['ok', 'bad', 'ok'])
    fireEvent.click(screen.getByRole('button', { name: '修改密码' }))
    expect((await screen.findByRole('alert')).textContent).toContain('新密码不能与原密码相同')
    expect(calls.some((c) => c.path === '/auth/password')).toBe(false)
  })
})

describe('account menu', () => {
  it('shows who I am, binding and my usage without leaving the chat, and logs out', async () => {
    const calls = mockApi({
      'GET /me': me,
      'POST /auth/logout': undefined,
      'GET /usage?by=bot&days=30': [
        { key: 'b1', name: '小王的 Claude', runs: 12, totalTokens: 98_000, unreported: 0 },
      ],
      [`GET /usage/daily?days=60&tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`]:
        [{ day: '2026-09-25', runs: 12, totalTokens: 98_000, unreported: 0 }],
    })
    renderAt('/')
    fireEvent.click(await screen.findByRole('button', { name: '账户菜单' }))
    const menu = screen.getByRole('menu')
    expect(within(menu).getByText('王磊')).toBeTruthy()
    expect(within(menu).getByText('普通成员 · wanglei')).toBeTruthy()
    expect(within(menu).getByRole('menuitem', { name: '绑定新电脑' })).toBeTruthy()
    expect(within(menu).queryAllByRole('link')).toEqual([])

    fireEvent.click(within(menu).getByRole('menuitem', { name: '我的用量' }))
    const usage = await screen.findByRole('dialog', { name: '我的用量' })
    const table = await within(usage).findByRole('grid', { name: '用量明细' })
    expect(within(table).getAllByRole('row')[1]?.textContent).toBe('小王的 Claude98k120')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '我的用量' })).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: '账户菜单' }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: '退出登录' }))
    expect(await screen.findByTestId('login-page')).toBeTruthy()
    await waitFor(() => expect(calls.some((c) => c.path === '/auth/logout')).toBe(true))
  })

  it('sets which git protocol my bots try first in settings', async () => {
    const calls = mockApi({
      'GET /me': me,
      'GET /me/git-accounts': [],
      'PATCH /me': { ...me, gitProtocol: 'https', email: null, avatar: null },
    })
    renderAt('/')
    const settings = await openSettings()
    fireEvent.click(within(settings).getByRole('button', { name: /Git 与仓库/ }))
    const protocol = await within(settings).findByRole('button', { name: '协议偏好' })
    expect(protocol.textContent).toContain('按仓库地址')
    fireEvent.click(protocol)
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: '优先 HTTPS' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ gitProtocol: 'https' }),
    )
    await waitFor(() => expect(protocol.textContent).toContain('优先 HTTPS'))
  })

  it('connects a git account, showing why a token was rejected', async () => {
    let attempts = 0
    const calls = mockApi({
      'GET /me': me,
      'GET /me/git-accounts': [],
      'POST /me/git-accounts': () =>
        ++attempts === 1
          ? apiError(400, 'invalid', 'Token 无效或已过期')
          : { id: 'a1', provider: 'gitlab', baseUrl: 'https://gl.corp', login: 'wanglei', status: 'ok' },
    })
    renderAt('/')
    const settings = await openSettings()
    fireEvent.click(within(settings).getByRole('button', { name: /Git 与仓库/ }))
    fireEvent.click(await within(settings).findByRole('button', { name: /添加账号/ }))
    const sheet = await screen.findByRole('dialog', { name: '添加 Git 账号' })
    const open = vi.fn()
    vi.stubGlobal('open', open)
    const guide = within(sheet).getByRole('region', { name: '如何获取 Token' })
    fireEvent.click(within(guide).getByRole('button', { name: '在 GitHub 创建 Token' }))
    const github = new URL(open.mock.calls[0]?.[0])
    expect(github.origin + github.pathname).toBe('https://github.com/settings/personal-access-tokens/new')
    expect(github.searchParams.get('contents')).toBe('read')
    expect(github.searchParams.get('name')).toBe('共工空间')
    expect(guide.textContent).toContain('All repositories')

    fireEvent.click(within(sheet).getByRole('radio', { name: 'GitLab' }))
    expect(within(guide).getByRole('button', { name: '在 GitLab 创建 Token' }).hasAttribute('disabled')).toBe(
      true,
    )
    fill('实例地址', 'https://gl.corp/')
    fireEvent.click(within(guide).getByRole('button', { name: '在 GitLab 创建 Token' }))
    const gitlab = new URL(open.mock.calls[1]?.[0])
    expect(gitlab.origin + gitlab.pathname).toBe('https://gl.corp/-/user_settings/personal_access_tokens')
    expect(gitlab.searchParams.get('scopes')).toBe('read_api')
    const legacy = new URL(
      within(guide)
        .getByRole('link', { name: /旧版 GitLab/ })
        .getAttribute('href') ?? '',
    )
    expect(legacy.origin + legacy.pathname).toBe('https://gl.corp/-/profile/personal_access_tokens')
    expect(legacy.searchParams.get('scopes')).toBe('read_api')
    fill('Token', 'glpat-1')
    fireEvent.click(within(sheet).getByRole('button', { name: '连接' }))
    expect(await within(sheet).findByText('Token 无效或已过期')).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: '连接' }))
    expect(await within(settings).findByText('wanglei')).toBeTruthy()
    expect(calls.filter((c) => c.method === 'POST').at(-1)?.body).toEqual({
      provider: 'gitlab',
      baseUrl: 'https://gl.corp',
      token: 'glpat-1',
    })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '添加 Git 账号' })).toBeNull())
  })

  it('changes my own password from settings without leaving the chat', async () => {
    const calls = mockApi({ 'GET /me': me, 'POST /auth/password': me })
    renderAt('/')
    const settings = await openSettings()
    fireEvent.click(within(settings).getByRole('button', { name: /账户/ }))
    fireEvent.click(within(settings).getByRole('button', { name: '修改密码…' }))
    const dialog = await screen.findByRole('dialog', { name: '修改密码' })
    fill('当前密码', 'old-pass-1')
    fill('新密码', 'new-pass-22')
    fill('确认新密码', 'new-pass-22')
    fireEvent.click(within(dialog).getByRole('button', { name: '保存新密码' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '修改密码' })).toBeNull())
    expect(calls.find((c) => c.path === '/auth/password')?.body).toEqual({
      oldPassword: 'old-pass-1',
      newPassword: 'new-pass-22',
    })
  })

  it('asks before Esc or 取消 drops a half-typed password change', async () => {
    mockApi({ 'GET /me': me })
    renderAt('/')
    const settings = await openSettings()
    fireEvent.click(within(settings).getByRole('button', { name: /账户/ }))
    fireEvent.click(within(settings).getByRole('button', { name: '修改密码…' }))
    const dialog = await screen.findByRole('dialog', { name: '修改密码' })
    fill('当前密码', 'old-pass-1')
    fireEvent.keyDown(document, { key: 'Escape' })
    const guard = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(guard).getByRole('button', { name: '继续编辑' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByRole('dialog', { name: '修改密码' })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    const guard2 = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(guard2).getByRole('button', { name: '放弃更改' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '修改密码' })).toBeNull())
  })

  it('shows my account name on the account page', async () => {
    mockApi({ 'GET /me': me })
    renderAt('/')
    const settings = await openSettings()
    fireEvent.click(within(settings).getByRole('button', { name: /账户/ }))
    expect(within(settings).getByText('账号')).toBeTruthy()
    expect(within(settings).getByText('wanglei')).toBeTruthy()
  })

  it('changes my own display name from settings and shows it at once', async () => {
    const calls = mockApi({ 'GET /me': me, 'PATCH /me': { ...me, name: '王小磊' } })
    renderAt('/')
    const settings = await openSettings()
    fireEvent.click(within(settings).getByRole('button', { name: /账户/ }))
    expect(within(settings).getByText('王磊', { ignore: '.ui-avatar__text' })).toBeTruthy()
    fireEvent.click(within(settings).getByRole('button', { name: '修改显示名…' }))
    const sheet = await screen.findByRole('dialog', { name: '修改显示名' })
    const save = within(sheet).getByRole('button', { name: '保存' })
    fill('显示名', '   ')
    expect((save as HTMLButtonElement).disabled).toBe(true)
    fill('显示名', ' 王小磊 ')
    fireEvent.click(save)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '修改显示名' })).toBeNull())
    expect(calls.find((c) => c.method === 'PATCH' && c.path === '/me')?.body).toEqual({ name: '王小磊' })
    expect(useSession.getState().user?.name).toBe('王小磊')
    expect(within(settings).getByText('王小磊', { ignore: '.ui-avatar__text' })).toBeTruthy()
  })

  it('uploads an avatar, switches to the Feishu one and removes it', async () => {
    const feishu = 'https://s1-imfile.feishucdn.com/static-resource/v1/wang~'
    const uploaded = '/api/avatars/0b7e7c1e-0000-4000-8000-000000000000.png'
    const calls = mockApi({
      'GET /me': me,
      'GET /me/feishu': { identity: { name: '王磊', avatar: feishu, email: null, boundAt: '' } },
      'PUT /me/avatar': { ...me, avatar: uploaded },
      'POST /me/avatar/feishu': { ...me, avatar: feishu },
      'DELETE /me/avatar': { ...me, avatar: null },
    })
    renderAt('/')
    const settings = await openSettings()
    fireEvent.click(within(settings).getByRole('button', { name: /账户/ }))
    expect(within(settings).queryByRole('button', { name: '恢复默认' })).toBeNull()

    mockCrop()
    await uploadAvatar(settings)
    await waitFor(() => expect(useSession.getState().user?.avatar).toBe(uploaded))
    const put = calls.find((c) => c.method === 'PUT' && c.path === '/me/avatar')?.body as FormData
    expect((put.get('file') as File).type).toBe('image/png')
    expect(within(settings).getByRole('button', { name: '编辑…' })).toBeTruthy()

    fireEvent.click(await within(settings).findByRole('button', { name: '使用飞书头像' }))
    await waitFor(() => expect(useSession.getState().user?.avatar).toBe(feishu))
    expect(within(settings).queryByRole('button', { name: '使用飞书头像' })).toBeNull()

    fireEvent.click(within(settings).getByRole('button', { name: '恢复默认' }))
    await waitFor(() => expect(useSession.getState().user?.avatar).toBeNull())
  })

  it('refuses a non-image avatar before uploading', async () => {
    const calls = mockApi({ 'GET /me': me })
    renderAt('/')
    const settings = await openSettings()
    fireEvent.click(within(settings).getByRole('button', { name: /账户/ }))
    const file = new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' })
    fireEvent.change(within(settings).getByLabelText('选择图片'), { target: { files: [file] } })
    expect(await screen.findByText('头像仅支持 PNG、JPEG、WebP 或 GIF 图片')).toBeTruthy()
    expect(calls.some((c) => c.path === '/me/avatar')).toBe(false)
  })

  it('sets my email from settings', async () => {
    const calls = mockApi({ 'GET /me': me, 'PATCH /me': { ...me, email: 'wang@corp.com' } })
    renderAt('/')
    const settings = await openSettings()
    fireEvent.click(within(settings).getByRole('button', { name: /账户/ }))
    fireEvent.click(within(settings).getByRole('button', { name: '修改邮箱…' }))
    const sheet = await screen.findByRole('dialog', { name: '修改邮箱' })
    fill('邮箱', 'wang@corp.com')
    fireEvent.click(within(sheet).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(within(settings).getByText('wang@corp.com')).toBeTruthy())
    expect(calls.find((c) => c.method === 'PATCH' && c.path === '/me')?.body).toEqual({
      email: 'wang@corp.com',
    })
  })
})

describe('appearance settings', () => {
  type ChangeListener = (event: { matches: boolean }) => void
  let systemDark = false
  let changeListeners: Set<ChangeListener> = new Set()

  // same matchMedia stub as theme.test.ts: jsdom has no implementation
  const installMatchMedia = () => {
    changeListeners = new Set()
    window.matchMedia = ((query: string) => ({
      media: query,
      get matches() {
        return systemDark
      },
      onchange: null,
      addEventListener: (_: string, cb: ChangeListener) => changeListeners.add(cb),
      removeEventListener: (_: string, cb: ChangeListener) => changeListeners.delete(cb),
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
  }

  const setSystemDark = (dark: boolean) => {
    systemDark = dark
    for (const cb of changeListeners) cb({ matches: dark })
  }

  const openMenu = async () => {
    mockApi({ 'GET /me': me })
    renderAt('/')
    return openSettings()
  }

  beforeEach(() => {
    systemDark = false
    installMatchMedia()
    window.localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
  })

  afterEach(() => {
    // detach any system-mode listener the theme module installed, then reset DOM state
    setTheme('light')
    window.localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.removeAttribute('data-glass')
  })

  it('offers light / dark / system with the current preference marked', async () => {
    setTheme('dark')
    const menu = await openMenu()
    expect(within(menu).getByRole('radiogroup', { name: '主题' })).toBeTruthy()
    expect(within(menu).getByRole('radio', { name: '浅色' }).getAttribute('aria-checked')).toBe('false')
    expect(within(menu).getByRole('radio', { name: '深色' }).getAttribute('aria-checked')).toBe('true')
    expect(within(menu).getByRole('radio', { name: '跟随系统' }).getAttribute('aria-checked')).toBe('false')
  })

  it('applies the choice immediately and persists across reload and remount', async () => {
    const menu = await openMenu()
    fireEvent.click(within(menu).getByRole('radio', { name: '深色' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

    // simulate a reload: startup code re-applies the stored preference
    document.documentElement.removeAttribute('data-theme')
    initTheme()
    expect(document.documentElement.dataset.theme).toBe('dark')

    cleanup()
    const remounted = await openMenu()
    expect(within(remounted).getByRole('radio', { name: '深色' }).getAttribute('aria-checked')).toBe('true')

    fireEvent.click(within(remounted).getByRole('radio', { name: '浅色' }))
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
  })

  it('follows the OS appearance in system mode', async () => {
    setSystemDark(true)
    const menu = await openMenu()
    fireEvent.click(within(menu).getByRole('radio', { name: '跟随系统' }))
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('system')
    expect(document.documentElement.dataset.theme).toBe('dark')

    setSystemDark(false)
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('offers clear / standard / tinted glass with standard marked by default', async () => {
    const menu = await openMenu()
    expect(within(menu).getByRole('radiogroup', { name: '玻璃效果' })).toBeTruthy()
    const checked = (name: string) => within(menu).getByRole('radio', { name }).getAttribute('aria-checked')
    expect(checked('清透')).toBe('false')
    expect(checked('标准')).toBe('true')
    expect(checked('着色')).toBe('false')
  })

  it('applies the glass choice immediately and persists across remount', async () => {
    const menu = await openMenu()
    fireEvent.click(within(menu).getByRole('radio', { name: '着色' }))
    expect(document.documentElement.dataset.glass).toBe('tinted')
    expect(window.localStorage.getItem(GLASS_STORAGE_KEY)).toBe('tinted')

    cleanup()
    const remounted = await openMenu()
    expect(within(remounted).getByRole('radio', { name: '着色' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(remounted).getByRole('radio', { name: '清透' }))
    expect(document.documentElement.dataset.glass).toBe('clear')
  })
})
