import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import './ipc-mock'
import { type Check, ipc, type LogLine } from '../src/ipc'
import { LogsPage } from '../src/pages/Logs'

const m = vi.mocked(ipc)

const CHECKS: Check[] = [
  { kind: 'server', label: '服务器连接', status: 'ok', detail: 'WSS 正常 · 证书固定通过' },
  { kind: 'agent', label: 'Agent', status: 'warn', detail: 'Codex 未安装' },
  { kind: 'git', label: 'git 凭据', status: 'error', detail: 'SSH · Permission denied' },
  { kind: 'disk', label: '磁盘', status: 'ok', detail: '工作区 1.8 GB · 剩余 212 GB' },
  { kind: 'eol', label: '换行符', status: 'skipped', detail: '本机暂无托管仓库' },
]

const LINES: LogLine[] = [
  { seq: 1, level: 'info', text: '10:21:12 INFO  router  msg m_8812' },
  { seq: 2, level: 'warn', text: '10:05:02 WARN  sync    local edit without lock' },
]

beforeEach(() => {
  vi.clearAllMocks()
  m.diagnostics.mockResolvedValue(CHECKS)
  m.recentLogs.mockResolvedValue(LINES)
  m.measureNet.mockResolvedValue({ latencyMs: 23.4, bandwidthMbps: 87.5 })
  m.exportDiagnostics.mockResolvedValue('/Users/wl/Desktop/gonggong-diag.zip')
})
afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
})

describe('日志与诊断', () => {
  it('shows the five checks with their status', async () => {
    render(<LogsPage go={() => {}} />)
    const git = (await screen.findByText('git 凭据')).closest('[data-testid="check"]') as HTMLElement
    expect(git.dataset.status).toBe('error')
    expect(git.textContent).toContain('SSH · Permission denied')
    expect(screen.getAllByTestId('check').map((c) => c.dataset.status)).toEqual([
      'ok',
      'warn',
      'error',
      'ok',
      'skipped',
    ])
  })

  it('measures the network and exports a bundle', async () => {
    render(<LogsPage go={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '测量延迟与带宽' }))
    expect(await screen.findByText('延迟 23.4 ms · 带宽 87.5 Mbps · 已上报服务器')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '导出诊断包…' }))
    await waitFor(() => expect(m.exportDiagnostics).toHaveBeenCalled())
  })

  it('shows recent lines for the chosen level and refreshes them', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    render(<LogsPage go={() => {}} />)
    await waitFor(() =>
      expect(screen.getByTestId('log-pane').textContent).toContain('WARN  sync    local edit'),
    )
    expect(m.recentLogs).toHaveBeenLastCalledWith('info', expect.any(Number), null)
    fireEvent.click(screen.getByRole('radio', { name: 'warn' }))
    await waitFor(() => expect(m.recentLogs).toHaveBeenLastCalledWith('warn', expect.any(Number), null))
    const calls = m.recentLogs.mock.calls.length
    await act(async () => vi.advanceTimersByTime(2000))
    expect(m.recentLogs.mock.calls.length).toBeGreaterThan(calls)
    fireEvent.click(screen.getByRole('radio', { name: 'debug' }))
    await waitFor(() => expect(m.recentLogs).toHaveBeenLastCalledWith('debug', expect.any(Number), null))
  })

  it('fetches only the lines after the last one shown and appends them', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    render(<LogsPage go={() => {}} />)
    const pane = screen.getByTestId('log-pane')
    await waitFor(() => expect(pane.textContent).toContain('local edit'))
    m.recentLogs.mockResolvedValue([{ seq: 7, level: 'error', text: '10:22:00 ERROR engine  boom' }])
    await act(async () => vi.advanceTimersByTime(2000))
    expect(m.recentLogs).toHaveBeenLastCalledWith('info', expect.any(Number), 2)
    await waitFor(() => expect(pane.textContent).toContain('boom'))
    expect(pane.textContent).toContain('router  msg m_8812')
    await act(async () => vi.advanceTimersByTime(2000))
    expect(m.recentLogs).toHaveBeenLastCalledWith('info', expect.any(Number), 7)
    expect(pane.textContent?.match(/boom/g)).toHaveLength(1)
  })

  it('does not overlap slow log refreshes and pauses while hidden', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let finish: (v: LogLine[]) => void = () => {}
    m.recentLogs.mockImplementationOnce(() => new Promise((r) => (finish = r))).mockResolvedValue(LINES)
    render(<LogsPage go={() => {}} />)
    expect(m.recentLogs).toHaveBeenCalledTimes(1)

    await act(async () => vi.advanceTimersByTime(6000))
    expect(m.recentLogs).toHaveBeenCalledTimes(1)

    await act(async () => finish(LINES))
    let hidden = true
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    await act(async () => vi.advanceTimersByTime(6000))
    expect(m.recentLogs).toHaveBeenCalledTimes(1)

    hidden = false
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(m.recentLogs).toHaveBeenCalledTimes(2)
  })
})

describe('诊断 while it runs', () => {
  it('says what it is checking instead of an empty box, and keeps a failure visible', async () => {
    let fail = (_: unknown) => {}
    m.diagnostics.mockReturnValue(new Promise((_, reject) => (fail = reject)))
    render(<LogsPage go={() => {}} />)
    expect(screen.getByText(/正在检测服务器连接、Agent、git 凭据、磁盘与换行符/)).toBeTruthy()
    await act(async () => fail('boom'))
    expect(await screen.findByText('诊断未完成')).toBeTruthy()
  })

  it('keeps loaded checks below the alert when re-running diagnostics fails', async () => {
    render(<LogsPage go={() => {}} />)
    await screen.findByText('git 凭据')

    m.diagnostics.mockRejectedValueOnce(new Error('rerun failed'))
    fireEvent.click(screen.getByRole('button', { name: '重新检测' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('rerun failed')
    expect(screen.getAllByTestId('check')).toHaveLength(5)
    expect(screen.getByText('git 凭据')).toBeTruthy()
  })

  it('keeps loaded log lines without flashing skeleton during retry and spins the retry button', async () => {
    render(<LogsPage go={() => {}} />)
    await waitFor(() => expect(screen.getByTestId('log-pane').textContent).toContain('router  msg m_8812'))

    m.recentLogs.mockRejectedValueOnce(new Error('log tail failed'))
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await act(async () => vi.advanceTimersByTime(2000))
    vi.useRealTimers()

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('log tail failed')

    let resolveRetry: (lines: LogLine[]) => void = () => {}
    m.recentLogs.mockReturnValueOnce(new Promise((r) => (resolveRetry = r)))
    const retryBtn = alert.querySelector('button') as HTMLButtonElement
    fireEvent.click(retryBtn)

    expect(screen.getByTestId('log-pane').textContent).toContain('router  msg m_8812')
    expect(screen.getByTestId('log-pane').querySelector('.ui-skeleton')).toBeNull()
    expect(retryBtn.getAttribute('aria-busy')).toBe('true')

    await act(async () => resolveRetry(LINES))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('guards measureNet and exportDiagnostics against synchronous double clicks', async () => {
    let resolveNet: (v: { latencyMs: number; bandwidthMbps: number }) => void = () => {}
    let resolveExport: (v: string) => void = () => {}
    m.measureNet.mockReturnValueOnce(new Promise((r) => (resolveNet = r)))
    m.exportDiagnostics.mockReturnValueOnce(new Promise((r) => (resolveExport = r)))

    render(<LogsPage go={() => {}} />)
    await screen.findByText('git 凭据')

    const measureBtn = screen.getByRole('button', { name: '测量延迟与带宽' })
    const exportBtn = screen.getByRole('button', { name: '导出诊断包…' })
    fireEvent.click(measureBtn)
    fireEvent.click(measureBtn)
    fireEvent.click(exportBtn)
    fireEvent.click(exportBtn)

    expect(m.measureNet).toHaveBeenCalledTimes(1)
    expect(m.exportDiagnostics).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveNet({ latencyMs: 10, bandwidthMbps: 50 })
      resolveExport('/tmp/diag.zip')
    })
  })

  it('clears stale lines when switching log level so old level logs are never shown under a new filter', async () => {
    let rejectWarn: (e: Error) => void = () => {}
    m.recentLogs
      .mockResolvedValueOnce(LINES)
      .mockImplementationOnce(() => new Promise((_, reject) => (rejectWarn = reject)))

    render(<LogsPage go={() => {}} />)
    const pane = screen.getByTestId('log-pane')
    await waitFor(() => expect(pane.textContent).toContain('router  msg m_8812'))

    fireEvent.click(screen.getByRole('radio', { name: 'warn' }))
    expect(pane.textContent).not.toContain('router  msg m_8812')

    await act(async () => rejectWarn(new Error('warn fetch failed')))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('warn fetch failed')
    expect(pane.textContent).not.toContain('router  msg m_8812')
  })

  it('shows disk-source indicator when daemon logs fall back to disk files', async () => {
    m.recentLogs.mockResolvedValue({ lines: LINES, source: 'disk' })
    render(<LogsPage go={() => {}} />)
    expect(await screen.findByText('磁盘历史')).toBeTruthy()
    expect(screen.getByTestId('log-pane').textContent).toContain('router  msg m_8812')
  })
})
