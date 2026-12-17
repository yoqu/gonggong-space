import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import './ipc-mock'
import { ipc } from '../src/ipc'
import { SettingsPage } from '../src/pages/Settings'
import { useDaemon } from '../src/store'
import { INFO } from './ipc-mock'

const m = vi.mocked(ipc)

beforeEach(() => {
  vi.clearAllMocks()
  m.settings.mockResolvedValue({
    autoUpgrade: true,
    launchAtLogin: false,
    keepAliveOnQuit: true,
    autoConnectAtLogin: false,
    autostartPendingVerify: false,
    registrationError: null,
    externalServiceDetected: false,
    hideDockOnClose: false,
    mirror: { kind: 'npmmirror' },
    env: { FOO: '1' },
  })
  m.setAutoUpgrade.mockResolvedValue()
  m.setLaunchAtLogin.mockResolvedValue()
  m.setKeepAliveOnQuit.mockResolvedValue()
  m.setAutoConnectAtLogin.mockResolvedValue()
  m.retryAutostartRegistration.mockResolvedValue()
  m.setHideDockOnClose.mockResolvedValue()
  m.unbind.mockResolvedValue()
  m.reveal.mockResolvedValue()
  useDaemon.setState({ info: INFO, snapshot: { phase: 'unbound' } })
})

it('offers the menu-bar-only preference on macOS and saves it', async () => {
  render(<SettingsPage go={() => {}} />)
  const dock = await screen.findByRole('switch', { name: '关闭窗口后隐藏程序坞图标' })
  expect(dock).toHaveProperty('checked', false)
  fireEvent.click(dock)
  await waitFor(() => expect(dock).toHaveProperty('checked', true))
  expect(m.setHideDockOnClose).toHaveBeenCalledWith(true)
})

it('does not show the macOS dock preference on other platforms', async () => {
  useDaemon.setState({ info: { ...INFO, machine: { ...INFO.machine, os: 'windows' } } })
  render(<SettingsPage go={() => {}} />)
  await screen.findByRole('switch', { name: '自动升级' })
  expect(screen.queryByRole('switch', { name: '关闭窗口后隐藏程序坞图标' })).toBeNull()
})

it('shows local paths and the server, toggles preferences and unbinds after confirmation', async () => {
  render(<SettingsPage go={() => {}} />)
  const workspaces = screen.getByRole('navigation', { name: '~/gonggong/workspaces' })
  fireEvent.click(within(workspaces).getByRole('button', { name: 'workspaces' }))
  expect(m.reveal).toHaveBeenCalledWith('/Users/wl/gonggong/workspaces')
  const backups = screen.getByRole('navigation', { name: '~/.gonggong/backups' })
  fireEvent.click(within(backups).getByRole('button', { name: 'backups' }))
  expect(m.reveal).toHaveBeenCalledWith('/Users/wl/.gonggong/backups')
  expect(screen.getByText('gonggong.corp.cn')).toBeTruthy()
  expect(screen.getByText('由本机主动加密连接服务器')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '帮助' }))
  expect(screen.getByText('发现不兼容的旧版本时，会提示你升级后再连接。')).toBeTruthy()

  const upgrade = screen.getByRole('switch', { name: '自动升级' })
  await waitFor(() => expect(upgrade).toHaveProperty('checked', true))
  fireEvent.click(upgrade)
  await waitFor(() => expect(upgrade).toHaveProperty('checked', false))
  expect(m.setAutoUpgrade).toHaveBeenCalledWith(false)
  fireEvent.click(screen.getByRole('switch', { name: '登录系统后自动连接' }))
  await waitFor(() => expect(m.setAutoConnectAtLogin).toHaveBeenCalledWith(true))

  let resolveUnbind: () => void = () => {}
  m.unbind.mockImplementationOnce(() => new Promise<void>((r) => (resolveUnbind = r)))
  fireEvent.click(screen.getByRole('button', { name: '解除绑定…' }))
  expect(m.unbind).not.toHaveBeenCalled()
  const dialog = screen.getByRole('alertdialog')
  expect(dialog.textContent).toContain('要解除这台电脑与团队服务器的绑定吗？')
  expect(dialog.textContent).toContain(
    '这台电脑将断开连接，团队密钥和托管工作区会被清理，你手动选择的本机目录和本地备份会保留。此操作不可撤销。',
  )
  expect(dialog.textContent).not.toContain('/cd')
  const confirm = within(dialog).getByRole('button', { name: '解除绑定' }) as HTMLButtonElement
  await waitFor(() => expect(confirm.disabled).toBe(false))
  fireEvent.click(confirm)
  expect(within(dialog).getByRole('button', { name: '解除绑定' }).getAttribute('aria-busy')).toBe('true')
  expect((within(dialog).getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByRole('alertdialog')).toBeTruthy()
  await act(async () => resolveUnbind())
  expect(m.unbind).toHaveBeenCalled()
})

it('switches the download mirror, a custom one only with both addresses', async () => {
  m.setMirror.mockResolvedValue()
  render(<SettingsPage go={() => {}} />)
  const mirror = await screen.findByRole('button', { name: '镜像源' })
  expect(mirror.textContent).toContain('淘宝镜像（npmmirror）')
  fireEvent.click(mirror)
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: '官方源' }))
  await waitFor(() => expect(m.setMirror).toHaveBeenCalledWith({ kind: 'official' }))

  const mirrorRow = () =>
    screen.getByRole('button', { name: '镜像源' }).closest('.ui-group__row') as HTMLElement
  await waitFor(() => expect(within(mirrorRow()).getByRole('status').textContent).toBe('已保存'))

  fireEvent.click(screen.getByRole('button', { name: '镜像源' }))
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: '自定义' }))
  expect(m.setMirror).toHaveBeenCalledTimes(1)
  // Saved by itself, like on the web, once both addresses are in.
  expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
  const registry = screen.getByRole('textbox', { name: 'npm registry' })
  fireEvent.change(registry, { target: { value: 'https://r.corp.cn' } })
  fireEvent.blur(registry)
  expect(screen.getByText('还需要填写 Node.js 下载地址')).toBeTruthy()
  expect(m.setMirror).toHaveBeenCalledTimes(1)
  const node = screen.getByRole('textbox', { name: 'Node.js 下载地址' })
  fireEvent.change(node, { target: { value: 'https://r.corp.cn/node' } })
  fireEvent.keyDown(node, { key: 'Enter' })
  await waitFor(() =>
    expect(m.setMirror).toHaveBeenLastCalledWith({
      kind: 'custom',
      registry: 'https://r.corp.cn',
      node: 'https://r.corp.cn/node',
    }),
  )
})

it('saves the agent environment on blur like the mirror, refusing a malformed line', async () => {
  m.setEnv.mockResolvedValue()
  render(<SettingsPage go={() => {}} />)
  const env = (await screen.findByRole('textbox', { name: '环境变量' })) as HTMLTextAreaElement
  expect(env.value).toBe('FOO=1')
  expect(screen.queryByRole('button', { name: '保存环境变量' })).toBeNull()
  const status = () => within(env.closest('.ui-group__row') as HTMLElement).getByRole('status')
  fireEvent.blur(env)
  expect(m.setEnv).not.toHaveBeenCalled()
  fireEvent.change(env, { target: { value: 'FOO=1\nbroken' } })
  fireEvent.blur(env)
  expect(status().textContent).toContain('环境变量每行一个 KEY=VALUE：broken')
  expect(m.setEnv).not.toHaveBeenCalled()
  fireEvent.change(env, { target: { value: 'FOO=1' } })
  fireEvent.blur(env)
  expect(status().textContent).toBe('')
  fireEvent.change(env, { target: { value: 'FOO=1\nbroken' } })
  fireEvent.blur(env)
  fireEvent.change(env, { target: { value: 'FOO=1\n BAR = a=b \n' } })
  fireEvent.blur(env)
  await waitFor(() => expect(m.setEnv).toHaveBeenCalledWith({ FOO: '1', BAR: 'a=b' }))
  await waitFor(() => expect(status().textContent).toBe('已保存'))
  fireEvent.blur(env)
  expect(m.setEnv).toHaveBeenCalledTimes(1)
})

it('never saves a half-typed environment while typing, only on blur or when leaving the page', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    m.setEnv.mockResolvedValue()
    const { unmount } = render(<SettingsPage go={() => {}} />)
    const env = (await screen.findByRole('textbox', { name: '环境变量' })) as HTMLTextAreaElement
    fireEvent.change(env, { target: { value: 'FOO=1\nHTTP_PROXY=http://' } })
    await act(async () => vi.advanceTimersByTime(5000))
    expect(m.setEnv).not.toHaveBeenCalled()
    fireEvent.change(env, { target: { value: 'FOO=1\nHTTP_PROXY=http://proxy:8080' } })
    unmount()
    await waitFor(() => expect(m.setEnv).toHaveBeenCalledWith({ FOO: '1', HTTP_PROXY: 'http://proxy:8080' }))
  } finally {
    vi.useRealTimers()
  }
})

it('treats a KEY= line with no value as unfinished: refused on blur, not saved when leaving', async () => {
  m.setEnv.mockResolvedValue()
  const { unmount } = render(<SettingsPage go={() => {}} />)
  const env = (await screen.findByRole('textbox', { name: '环境变量' })) as HTMLTextAreaElement
  const status = () => within(env.closest('.ui-group__row') as HTMLElement).getByRole('status')
  fireEvent.change(env, { target: { value: 'FOO=1\nHTTP_PROXY=' } })
  fireEvent.blur(env)
  expect(status().textContent).toContain('HTTP_PROXY 的值为空')
  unmount()
  await act(async () => {})
  expect(m.setEnv).not.toHaveBeenCalled()
})

it('asks before saving an emptied environment on blur', async () => {
  m.setEnv.mockResolvedValue()
  render(<SettingsPage go={() => {}} />)
  const env = (await screen.findByRole('textbox', { name: '环境变量' })) as HTMLTextAreaElement
  fireEvent.change(env, { target: { value: '' } })
  fireEvent.blur(env)
  expect(m.setEnv).not.toHaveBeenCalled()
  expect(screen.getByText('环境变量已清空，确认保存？')).toBeTruthy()
  fireEvent.change(env, { target: { value: 'FOO=2' } })
  expect(screen.queryByText('环境变量已清空，确认保存？')).toBeNull()
  fireEvent.change(env, { target: { value: '  \n' } })
  fireEvent.blur(env)
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  await waitFor(() => expect(m.setEnv).toHaveBeenCalledWith({}))
  expect(screen.queryByText('环境变量已清空，确认保存？')).toBeNull()
  fireEvent.blur(env)
  expect(m.setEnv).toHaveBeenCalledTimes(1)
})

it('keeps the old environment when leaving the page with it emptied', async () => {
  m.setEnv.mockResolvedValue()
  const { unmount } = render(<SettingsPage go={() => {}} />)
  const env = (await screen.findByRole('textbox', { name: '环境变量' })) as HTMLTextAreaElement
  fireEvent.change(env, { target: { value: '' } })
  unmount()
  await act(async () => {})
  expect(m.setEnv).not.toHaveBeenCalled()
})

it('opens 连接诊断 from Settings', async () => {
  render(<SettingsPage go={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: '连接诊断' }))
  const dialog = screen.getByRole('dialog', { name: '连接诊断' })
  expect(dialog.textContent).toContain('gonggong.corp.cn')
})

it('immediately makes the unbind AlertDialog inert and ignores activation after Esc', () => {
  render(<SettingsPage go={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: '解除绑定…' }))
  const dialog = screen.getByRole('alertdialog')
  const danger = within(dialog).getByRole('button', { name: '解除绑定' })
  fireEvent.keyDown(document, { key: 'Escape' })
  const overlay = dialog.closest('.ui-overlay') as HTMLElement
  expect(overlay.hasAttribute('inert')).toBe(true)
  expect(overlay.getAttribute('aria-hidden')).toBe('true')
  expect(screen.queryByRole('alertdialog')).toBeNull()
  fireEvent.click(danger)
  expect(m.unbind).not.toHaveBeenCalled()
})

it('shows <home>/named and <home>/backups when GONGGONG_HOME is customized', () => {
  useDaemon.setState({
    info: {
      ...INFO,
      workspacesDir: '/opt/gg-home/named',
      backupsDir: '/opt/gg-home/backups',
    },
  })
  render(<SettingsPage go={() => {}} />)
  expect(screen.getByRole('navigation', { name: '/opt/gg-home/named' })).toBeTruthy()
  expect(screen.getByRole('navigation', { name: '/opt/gg-home/backups' })).toBeTruthy()
})

it('links keep-alive master and auto-connect child switches, preserves child preference, and supports registration retry', async () => {
  m.settings.mockResolvedValue({
    autoUpgrade: true,
    launchAtLogin: true,
    keepAliveOnQuit: true,
    autoConnectAtLogin: true,
    autostartPendingVerify: true,
    registrationError: 'Bootstrap failed: 5',
    externalServiceDetected: false,
    hideDockOnClose: false,
    mirror: { kind: 'npmmirror' },
    env: {},
  })
  render(<SettingsPage go={() => {}} />)
  const master = (await screen.findByRole('switch', { name: '退出客户端后保持连接' })) as HTMLInputElement
  const child = screen.getByRole('switch', { name: '登录系统后自动连接' }) as HTMLInputElement
  await waitFor(() => expect(master.checked).toBe(true))
  expect(child.checked).toBe(true)
  expect(child.disabled).toBe(false)
  expect(screen.getByText(/Bootstrap failed: 5/)).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '重试注册' }))
  await waitFor(() => expect(m.retryAutostartRegistration).toHaveBeenCalled())

  fireEvent.click(master)
  await waitFor(() => expect(m.setKeepAliveOnQuit).toHaveBeenCalledWith(false))
  expect(child.disabled).toBe(true)
  expect(child.checked).toBe(false)

  fireEvent.click(master)
  await waitFor(() => expect(m.setKeepAliveOnQuit).toHaveBeenCalledWith(true))
  expect(child.checked).toBe(true)
})

it('disables desktop lifecycle toggles and shows source when an external CLI or gg service is running', async () => {
  m.settings.mockResolvedValue({
    autoUpgrade: true,
    launchAtLogin: false,
    keepAliveOnQuit: true,
    autoConnectAtLogin: false,
    autostartPendingVerify: false,
    registrationError: null,
    externalServiceDetected: true,
    hideDockOnClose: false,
    mirror: { kind: 'npmmirror' },
    env: {},
  })
  useDaemon.setState({
    info: INFO,
    snapshot: {
      phase: 'running',
      status: {
        conn: { state: 'connecting' },
        heartbeatSec: null,
        lastHeartbeatMs: null,
        latencyMs: null,
        agents: [],
        runs: [],
      },
      origin: 'cliRun',
    },
  })
  render(<SettingsPage go={() => {}} />)
  await screen.findByRole('switch', { name: '退出客户端后保持连接' })
  expect(screen.getByText(/当前由外部终端/)).toBeTruthy()
  expect((screen.getByRole('switch', { name: '登录系统后自动连接' }) as HTMLInputElement).disabled).toBe(true)
})

it('warns and passes allowExternal=true when unbinding with a running external gg instance', async () => {
  m.unbindPreview.mockResolvedValueOnce({
    runningOrigin: 'cliRun',
    externalServiceInstalled: false,
    workload: null,
    managedWorkspacesCount: 0,
  })
  m.unbind.mockResolvedValueOnce()
  render(<SettingsPage go={() => {}} />)
  await screen.findByRole('button', { name: '解除绑定…' })
  fireEvent.click(screen.getByRole('button', { name: '解除绑定…' }))
  const dialog = screen.getByRole('alertdialog')
  await waitFor(() =>
    expect(dialog.textContent).toContain('检测到由命令行或系统服务启动的外部 gg 实例仍在运行'),
  )
  fireEvent.click(within(dialog).getByRole('button', { name: '解除绑定' }))
  await waitFor(() => expect(m.unbind).toHaveBeenCalledWith(true))
})

it('requires explicit confirmation before adopting an external gg service registration', async () => {
  m.settings.mockResolvedValue({
    autoUpgrade: true,
    launchAtLogin: false,
    keepAliveOnQuit: true,
    autoConnectAtLogin: false,
    autostartPendingVerify: false,
    registrationError: null,
    externalServiceDetected: true,
    hideDockOnClose: false,
    mirror: { kind: 'npmmirror' },
    env: {},
  })
  render(<SettingsPage go={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: '切换为客户端管理' }))
  expect(m.adoptExternalService).not.toHaveBeenCalled()

  const dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('要改为由客户端管理后台服务吗？')
  fireEvent.click(within(dialog).getByRole('button', { name: '确认接管' }))
  await waitFor(() => expect(m.adoptExternalService).toHaveBeenCalledTimes(1))
})

it('gates unbind confirmation until preview finishes and shows workspace count and active workload', async () => {
  let resolvePreview!: (v: {
    runningOrigin: 'desktopManaged'
    externalServiceInstalled: false
    workload: { runs: number; terminals: number; services: number; previews: number }
    managedWorkspacesCount: number
  }) => void
  m.unbindPreview.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolvePreview = resolve
      }),
  )
  render(<SettingsPage go={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: '解除绑定…' }))
  const dialog = await screen.findByRole('alertdialog')
  const confirm = within(dialog).getByRole('button', { name: '解除绑定' }) as HTMLButtonElement
  expect(confirm.disabled).toBe(true)

  resolvePreview({
    runningOrigin: 'desktopManaged',
    externalServiceInstalled: false,
    workload: { runs: 1, terminals: 0, services: 1, previews: 0 },
    managedWorkspacesCount: 3,
  })
  await waitFor(() => expect(confirm.disabled).toBe(false))
  expect(dialog.textContent).toContain('3 个托管工作区')
  expect(dialog.textContent).toContain('1 个任务 · 1 个托管服务')
})

it('keeps unbind confirm disabled when preview fails and allows retrying preview', async () => {
  m.unbindPreview.mockRejectedValueOnce(new Error('ipc down')).mockResolvedValueOnce({
    runningOrigin: 'desktopManaged',
    externalServiceInstalled: false,
    workload: null,
    managedWorkspacesCount: 1,
  })
  render(<SettingsPage go={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: '解除绑定…' }))

  const dialog = await screen.findByRole('alertdialog')
  await waitFor(() => expect(dialog.textContent).toContain('无法读取当前后台连接与工作区状态'))
  const confirm = within(dialog).getByRole('button', { name: '解除绑定' }) as HTMLButtonElement
  expect(confirm.disabled).toBe(true)

  fireEvent.click(within(dialog).getByRole('button', { name: '重试' }))
  await waitFor(() => expect(m.unbindPreview).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(dialog.textContent).toContain('1 个托管工作区'))
  await waitFor(() =>
    expect((within(dialog).getByRole('button', { name: '解除绑定' }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  )
})

it('keeps unbind confirm disabled when backend resolves with unknown daemonState', async () => {
  m.unbindPreview
    .mockResolvedValueOnce({
      daemonState: 'unknown',
      runningOrigin: null,
      externalServiceInstalled: false,
      workload: null,
      managedWorkspacesCount: 2,
    })
    .mockResolvedValueOnce({
      daemonState: 'running',
      runningOrigin: 'desktopManaged',
      externalServiceInstalled: false,
      workload: null,
      managedWorkspacesCount: 2,
    })
  render(<SettingsPage go={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: '解除绑定…' }))

  const dialog = await screen.findByRole('alertdialog')
  await waitFor(() => expect(dialog.textContent).toContain('无法读取当前后台连接与工作区状态'))
  expect((within(dialog).getByRole('button', { name: '解除绑定' }) as HTMLButtonElement).disabled).toBe(true)

  fireEvent.click(within(dialog).getByRole('button', { name: '重试' }))
  await waitFor(() => expect(m.unbindPreview).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(dialog.textContent).toContain('2 个托管工作区'))
  await waitFor(() =>
    expect((within(dialog).getByRole('button', { name: '解除绑定' }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  )
})
