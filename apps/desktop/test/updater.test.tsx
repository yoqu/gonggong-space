import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import './ipc-mock'
import { ipc, type Update } from '../src/ipc'
import { SettingsPage } from '../src/pages/Settings'
import { UpdateBanner } from '../src/shell/UpdateBanner'
import { useDaemon } from '../src/store'
import { autoRestart, checkForUpdate, startUpdater, useUpdate } from '../src/updater'
import { INFO, run, status } from './ipc-mock'

const m = vi.mocked(ipc)

function fakeUpdate(calls: string[], version = '0.2.0') {
  return {
    version,
    body: '## 更新内容\n\n- 修复模型选择\n- 支持多张图片',
    download: vi.fn(async () => {
      calls.push(`download ${version}`)
    }),
    install: vi.fn(async () => {
      calls.push(`install ${version}`)
    }),
  } as unknown as Update
}

let calls: string[]

beforeEach(() => {
  vi.clearAllMocks()
  calls = []
  useUpdate.setState({ state: { phase: 'idle' }, dismissed: false })
  useDaemon.setState({ info: INFO, snapshot: { phase: 'running', status: status() } })
  m.settings.mockResolvedValue({
    autoUpgrade: true,
    launchAtLogin: false,
    keepAliveOnQuit: false,
    autoConnectAtLogin: false,
    hideDockOnClose: false,
    mirror: { kind: 'npmmirror' },
    env: {},
  })
  m.checkUpdate.mockResolvedValue(fakeUpdate(calls))
  m.acquireUpgradeLease.mockImplementation(async () => {
    calls.push('lease')
  })
  m.cancelUpgradeLease.mockImplementation(async () => {
    calls.push('cancel-lease')
  })
  m.stopDaemon.mockImplementation(async () => {
    calls.push('stop')
  })
  m.relaunch.mockImplementation(async () => {
    calls.push('relaunch')
  })
})

it('downloads an update at launch, offers a restart and can be put off', async () => {
  render(<UpdateBanner />)
  const stop = startUpdater()
  const banner = await screen.findByRole('alert')
  expect(banner.textContent).toContain('v0.2.0 已就绪，任务结束且空闲 1 分钟后自动更新')
  expect(banner.textContent).toContain('修复模型选择')
  expect(banner.textContent).toContain('支持多张图片')
  expect(calls).toEqual(['download 0.2.0'])
  fireEvent.click(within(banner).getByRole('button', { name: '稍后' }))
  const wrap = banner.closest('.dk-update') as HTMLElement
  expect(wrap.dataset.state).toBe('closed')
  expect(wrap.hasAttribute('inert')).toBe(true)
  expect(wrap.getAttribute('aria-hidden')).toBe('true')
  fireEvent.animationEnd(wrap)
  expect(screen.queryByRole('alert')).toBeNull()
  stop()
})

it('fades the update banner out cleanly under prefers-reduced-motion', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' }))
  try {
    render(<UpdateBanner />)
    const stop = startUpdater()
    const banner = await screen.findByRole('alert')
    const wrap = banner.closest('.dk-update') as HTMLElement
    fireEvent.click(within(banner).getByRole('button', { name: '稍后' }))
    expect(wrap.dataset.state).toBe('closed')
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() => expect(document.querySelector('.dk-update')).toBeNull())
    stop()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('does not check by itself while 自动升级 is off', async () => {
  m.settings.mockResolvedValue({
    autoUpgrade: false,
    launchAtLogin: false,
    hideDockOnClose: false,
    mirror: { kind: 'npmmirror' },
    env: {},
  })
  const stop = startUpdater()
  await act(async () => {})
  expect(m.checkUpdate).not.toHaveBeenCalled()
  stop()
})

it('acquires companion upgrade lease, installs without stopDaemon, and relaunches when nothing runs', async () => {
  render(<UpdateBanner />)
  startUpdater()()
  fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: '立即重启' }))
  await waitFor(() => expect(calls).toEqual(['download 0.2.0', 'lease', 'install 0.2.0', 'relaunch']))
  expect(m.acquireUpgradeLease).toHaveBeenCalledWith(60_000, true)
  expect(m.stopDaemon).not.toHaveBeenCalled()
})

it('cancels companion upgrade lease when installer fails', async () => {
  const failing = fakeUpdate(calls)
  vi.mocked(failing.install).mockRejectedValueOnce(new Error('install boom'))
  m.checkUpdate.mockResolvedValueOnce(failing).mockRejectedValueOnce('offline')
  render(<UpdateBanner />)
  startUpdater()()
  fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: '立即重启' }))
  await waitFor(() => expect(calls).toEqual(['download 0.2.0', 'lease', 'cancel-lease']))
})

it('skips interruption warning and upgrade lease when keepAliveOnQuit is true', async () => {
  m.settings.mockResolvedValue({
    autoUpgrade: true,
    launchAtLogin: false,
    keepAliveOnQuit: true,
    autoConnectAtLogin: true,
    hideDockOnClose: false,
    mirror: { kind: 'npmmirror' },
    env: {},
  })
  useDaemon.setState({ snapshot: { phase: 'running', status: status({ runs: [run({})] }) } })
  render(<UpdateBanner />)
  startUpdater()()
  fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: '立即重启' }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  await waitFor(() => expect(calls).toEqual(['download 0.2.0', 'install 0.2.0', 'relaunch']))
  expect(m.acquireUpgradeLease).not.toHaveBeenCalled()
  expect(m.stopDaemon).not.toHaveBeenCalled()
})

it('warns before interrupting running tasks in companion mode', async () => {
  useDaemon.setState({ snapshot: { phase: 'running', status: status({ runs: [run({})] }) } })
  render(<UpdateBanner />)
  startUpdater()()
  fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: '立即重启' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('要重启并中断运行中的任务吗？')
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
  expect(m.relaunch).not.toHaveBeenCalled()

  fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '立即重启' }))
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '仍然重启' }))
  await waitFor(() => expect(calls).toEqual(['download 0.2.0', 'lease', 'install 0.2.0', 'relaunch']))
})

it('checks by hand in Settings and shows the version and the outcome', async () => {
  m.checkUpdate.mockResolvedValueOnce(null).mockRejectedValueOnce('network down')
  render(<SettingsPage go={() => {}} />)
  expect(screen.getByText('v0.1.0')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '检查更新' }))
  expect(await screen.findByText('已是最新版本')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '检查更新' }))
  expect(await screen.findByText('检查更新失败：network down')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '检查更新' }))
  expect(await screen.findByText('v0.2.0 已下载，重启以更新')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '立即重启' }))
  await waitFor(() => expect(calls).toEqual(['download 0.2.0', 'lease', 'install 0.2.0', 'relaunch']))
})

it('keeps checking while an update waits, so a restart skips straight to the latest release', async () => {
  render(<UpdateBanner />)
  startUpdater()()
  await screen.findByRole('alert')
  m.checkUpdate.mockResolvedValue(fakeUpdate(calls, '0.4.0'))
  await act(() => checkForUpdate())
  expect(screen.getByRole('alert').textContent).toContain('v0.4.0 已就绪，任务结束且空闲 1 分钟后自动更新')
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '立即重启' }))
  await waitFor(() =>
    expect(calls).toEqual(['download 0.2.0', 'download 0.4.0', 'lease', 'install 0.4.0', 'relaunch']),
  )
})

it('installs a release published since the download instead of the downloaded one', async () => {
  render(<UpdateBanner />)
  startUpdater()()
  await screen.findByRole('alert')
  m.checkUpdate.mockResolvedValue(fakeUpdate(calls, '0.3.0'))
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '立即重启' }))
  await waitFor(() =>
    expect(calls).toEqual(['download 0.2.0', 'download 0.3.0', 'lease', 'install 0.3.0', 'relaunch']),
  )
})

it('installs the downloaded update when the re-check at restart fails', async () => {
  render(<UpdateBanner />)
  startUpdater()()
  await screen.findByRole('alert')
  m.checkUpdate.mockRejectedValue('network down')
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '立即重启' }))
  await waitFor(() => expect(calls).toEqual(['download 0.2.0', 'lease', 'install 0.2.0', 'relaunch']))
})

it('restarts into a downloaded update by itself once no task has run for a minute in companion mode', async () => {
  const focusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  try {
    useDaemon.setState({ snapshot: { phase: 'running', status: status({ runs: [run({})] }) } })
    render(<UpdateBanner />)
    startUpdater()()
    expect((await screen.findByRole('alert')).textContent).toContain(
      'v0.2.0 已就绪，任务结束且空闲 1 分钟后自动更新',
    )
    await autoRestart(0)
    await autoRestart(120_000)
    expect(m.relaunch).not.toHaveBeenCalled()

    useDaemon.setState({ snapshot: { phase: 'running', status: status() } })
    await autoRestart(130_000)
    await autoRestart(180_000)
    expect(m.relaunch).not.toHaveBeenCalled()
    await autoRestart(190_000)
    await waitFor(() => expect(calls).toEqual(['download 0.2.0', 'lease', 'install 0.2.0', 'relaunch']))
  } finally {
    focusSpy.mockRestore()
  }
})

it('does not restart by itself while offline or with 自动升级 off', async () => {
  render(<UpdateBanner />)
  startUpdater()()
  await screen.findByRole('alert')
  useDaemon.setState({
    snapshot: { phase: 'running', status: status({ conn: { state: 'offline', retryAtMs: 0, error: 'x' } }) },
  })
  await autoRestart(0)
  await autoRestart(120_000)
  useDaemon.setState({ snapshot: { phase: 'running', status: status() } })
  m.settings.mockResolvedValue({
    autoUpgrade: false,
    launchAtLogin: false,
    keepAliveOnQuit: false,
    hideDockOnClose: false,
    mirror: { kind: 'npmmirror' },
    env: {},
  })
  await autoRestart(130_000)
  await autoRestart(300_000)
  expect(m.relaunch).not.toHaveBeenCalled()
})

it('auto-restarts GUI in keepAlive mode even while background runs are active', async () => {
  const focusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  try {
    m.settings.mockResolvedValue({
      autoUpgrade: true,
      launchAtLogin: false,
      keepAliveOnQuit: true,
      autoConnectAtLogin: true,
      hideDockOnClose: false,
      mirror: { kind: 'npmmirror' },
      env: {},
    })
    useDaemon.setState({ snapshot: { phase: 'running', status: status({ runs: [run({})] }) } })
    render(<UpdateBanner />)
    startUpdater()()
    await screen.findByRole('alert')
    await autoRestart(0)
    await autoRestart(70_000)
    await waitFor(() => expect(calls).toEqual(['download 0.2.0', 'install 0.2.0', 'relaunch']))
  } finally {
    focusSpy.mockRestore()
  }
})

it('defers auto-restart when settings fetch fails or companion has active services/terminals/previews', async () => {
  const focusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  try {
    render(<UpdateBanner />)
    startUpdater()()
    await screen.findByRole('alert')

    // Case 1: settings() fails while phase is ready -> must NOT assume KeepAlive or skip lease.
    m.settings.mockRejectedValueOnce(new Error('ipc down')).mockRejectedValueOnce(new Error('ipc down'))
    await autoRestart(0)
    await autoRestart(120_000)
    expect(m.acquireUpgradeLease).not.toHaveBeenCalled()
    expect(m.relaunch).not.toHaveBeenCalled()

    // Case 2: companion mode with 0 runs but active hosted service -> must defer.
    useDaemon.setState({
      snapshot: {
        phase: 'running',
        status: status(),
        workload: { runs: 0, terminals: 0, services: 1, previews: 0 },
      },
    })
    await autoRestart(130_000)
    await autoRestart(260_000)
    expect(m.relaunch).not.toHaveBeenCalled()

    // Case 3: workload looks idle locally, but daemon rejects lease due to concurrent workload.
    useDaemon.setState({
      snapshot: {
        phase: 'running',
        status: status(),
        workload: { runs: 0, terminals: 0, services: 0, previews: 0 },
      },
    })
    m.acquireUpgradeLease.mockRejectedValueOnce(new Error('workload changed'))
    await autoRestart(270_000)
    await autoRestart(340_000)
    expect(m.acquireUpgradeLease).toHaveBeenCalledWith(60_000, true)
    expect(m.relaunch).not.toHaveBeenCalled()
    expect(useUpdate.getState().state.phase).toBe('ready')
  } finally {
    focusSpy.mockRestore()
  }
})

it('warns in companion mode when terminals/services/previews are active with 0 runs', async () => {
  useDaemon.setState({
    snapshot: {
      phase: 'running',
      status: status(),
      workload: { runs: 0, terminals: 1, services: 0, previews: 2 },
    },
  })
  render(<UpdateBanner />)
  startUpdater()()
  fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: '立即重启' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('1 个网页终端')
  expect(dialog.textContent).toContain('2 个预览')
  fireEvent.click(within(dialog).getByRole('button', { name: '仍然重启' }))
  await waitFor(() => expect(calls).toEqual(['download 0.2.0', 'lease', 'install 0.2.0', 'relaunch']))
  expect(m.acquireUpgradeLease).toHaveBeenCalledWith(60_000, false)
})
