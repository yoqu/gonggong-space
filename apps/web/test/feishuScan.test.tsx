import type { FeishuAppView, FeishuRegisterDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { FeishuAppForm } from '../src/features/feishu/FeishuAppForm'
import { FeishuScanDialog } from '../src/features/feishu/FeishuScanDialog'
import { Toaster, useToasts } from '../src/ui'
import { apiError, mockApi } from './mockApi'

const waiting: FeishuRegisterDto = {
  id: 's1',
  url: 'https://open.feishu.cn/page/register?code=abc',
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  status: 'waiting',
  error: null,
  app: null,
  configError: null,
}
const bound: FeishuAppView = {
  app: {
    appId: 'cli_bot01',
    status: 'connected',
    error: null,
    configError: null,
    review: 'approved',
    updatedAt: '2026-10-01T00:00:00Z',
  },
}

// The dialog is lazy; a cold first import can outlast findBy's default timeout.
beforeAll(() => import('../src/features/feishu/FeishuScanDialog'))

describe('扫码创建或接入', () => {
  it('handles success only once when parent callbacks change', async () => {
    mockApi({
      'POST /bots/b1/feishu/register': {
        ...waiting,
        status: 'succeeded',
        configError: 'no permission',
      },
    })
    const done = vi.fn()
    const view = render(
      <FeishuScanDialog path="/bots/b1/feishu" update={false} onDone={done} onClose={() => {}} />,
    )
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    view.rerender(<FeishuScanDialog path="/bots/b1/feishu" update={false} onDone={done} onClose={() => {}} />)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('waits for a slow poll and aborts it on unmount', async () => {
    vi.useFakeTimers()
    mockApi({ 'POST /bots/b1/feishu/register': waiting })
    const view = render(
      <FeishuScanDialog path="/bots/b1/feishu" update={false} onDone={() => {}} onClose={() => {}} />,
    )
    await act(async () => {})
    expect(screen.getByTitle('飞书扫码')).toBeTruthy()
    const fetchMock = vi.mocked(fetch)
    let signal: AbortSignal | undefined
    fetchMock.mockImplementation((_input, init) => {
      signal = init?.signal ?? undefined
      return new Promise(() => {})
    })
    fetchMock.mockClear()
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000)
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      view.unmount()
      expect(signal?.aborted).toBe(true)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000)
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the QR, then the created app once confirmed in Feishu', async () => {
    let view: FeishuAppView = { app: null }
    let session = waiting
    const calls = mockApi({
      'GET /bots/b1/feishu': () => view,
      'POST /bots/b1/feishu/register': () => waiting,
      'GET /feishu/register/s1': () => session,
    })
    render(<FeishuAppForm path="/bots/b1/feishu" removeLabel="移除飞书应用" />)
    fireEvent.click(await screen.findByRole('button', { name: '扫码创建或接入' }))
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByTitle('飞书扫码')).toBeTruthy()
    expect(within(dialog).getByRole('link', { name: '在飞书中打开' }).getAttribute('href')).toBe(waiting.url)
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ update: false })

    view = bound
    session = { ...waiting, status: 'succeeded', app: bound.app }
    // Saved is not done: the dialog stays with what is left (the availability range at least).
    expect(await within(dialog).findByText('已接通')).toBeTruthy()
    expect(within(dialog).getByText(/新应用默认只有创建者可用/)).toBeTruthy()
    expect(within(dialog).getByRole('link', { name: '打开飞书管理后台' })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '完成' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // Connected and approved: one status line, scanning again tucked behind 更换应用….
    expect(await screen.findByText('已接通')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '扫码创建或接入' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '更换应用…' }))
    expect(screen.getByRole('button', { name: '扫码创建或接入' }).className).not.toContain('primary')
    expect(screen.getByLabelText('App ID')).toBeTruthy()
  })

  it('says it is waiting while the first version awaits approval, and checks again on demand', async () => {
    const pendingApp = {
      ...bound.app!,
      configError: '自动配置失败：no permission',
      review: 'pending' as const,
    }
    let view: FeishuAppView = { app: pendingApp }
    mockApi({
      'GET /bots/b1/feishu': () => view,
      'POST /bots/b1/feishu/register': waiting,
      'GET /feishu/register/s1': {
        ...waiting,
        status: 'succeeded',
        app: pendingApp,
        configError: '自动配置失败：no permission',
      },
      'POST /bots/b1/feishu/configure': () => {
        view = bound
        return view
      },
    })
    render(<FeishuAppForm path="/bots/b1/feishu" removeLabel="移除飞书应用" />)
    fireEvent.click(await screen.findByRole('button', { name: '更换应用…' }))
    fireEvent.click(screen.getByRole('button', { name: '扫码创建或接入' }))
    const dialog = await screen.findByRole('dialog')
    const steps = await within(dialog).findByRole('list', { name: '接入进度' })
    // Pending never reads as done.
    expect(within(steps).queryByText('飞书管理员已审核通过')).toBeNull()
    expect(within(steps).getByText('等待飞书管理员审核')).toBeTruthy()
    expect(within(steps).getByText('管理员通过后自动生效，无需回来操作', { exact: false })).toBeTruthy()
    // Feishu's raw reason is the expected symptom of waiting: kept out of sight, one click away.
    expect(within(steps).getByText('自动配置失败：no permission').closest('details')?.open).toBe(false)
    fireEvent.click(within(steps).getByRole('button', { name: '立即检查' }))
    expect(await within(dialog).findByText('已接通')).toBeTruthy()
  })

  it('checks the approval by itself while waiting', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      let view: FeishuAppView = { app: { ...bound.app!, configError: 'x', review: 'pending' } }
      mockApi({ 'GET /bots/b1/feishu': () => view })
      render(<FeishuAppForm path="/bots/b1/feishu" removeLabel="移除飞书应用" />)
      expect(await screen.findByText('等待飞书管理员审核')).toBeTruthy()
      view = bound
      await vi.advanceTimersByTimeAsync(10_000)
      await waitFor(() => expect(screen.queryByText('等待飞书管理员审核')).toBeNull())
    } finally {
      vi.useRealTimers()
    }
  })

  it('cannot tell approval of an app Feishu will not let us modify', async () => {
    mockApi({
      'GET /bots/b1/feishu': { app: { ...bound.app!, configError: '无法自动配置', review: 'unknown' } },
    })
    render(<FeishuAppForm path="/bots/b1/feishu" removeLabel="移除飞书应用" />)
    const steps = await screen.findByRole('list', { name: '接入进度' })
    expect(within(steps).getByText('请在飞书开发者后台确认已发布')).toBeTruthy()
    // The status tag tells the same: not 已接通 until confirmed.
    expect(screen.getAllByText('待确认').length).toBeGreaterThan(0)
    expect(screen.queryByText('已接通')).toBeNull()
  })

  it('更新权限 re-confirms the bound app; closing cancels the session', async () => {
    const calls = mockApi({
      'GET /bots/b1/feishu': bound,
      'POST /bots/b1/feishu/register': waiting,
      'GET /feishu/register/s1': waiting,
      'DELETE /feishu/register/s1': undefined,
    })
    render(<FeishuAppForm path="/bots/b1/feishu" removeLabel="移除飞书应用" />)
    fireEvent.click(await screen.findByRole('button', { name: '更新权限' }))
    await screen.findByRole('dialog')
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ update: true })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true))
  })

  it('reports an expired QR and offers a new one', async () => {
    mockApi({
      'GET /bots/b1/feishu': { app: null },
      'POST /bots/b1/feishu/register': waiting,
      'GET /feishu/register/s1': { ...waiting, status: 'expired' },
    })
    render(<FeishuAppForm path="/bots/b1/feishu" removeLabel="移除飞书应用" />)
    fireEvent.click(await screen.findByRole('button', { name: '扫码创建或接入' }))
    expect(await screen.findByText('二维码已过期')).toBeTruthy()
    expect(screen.getByRole('button', { name: '重新生成' })).toBeTruthy()
  })

  it('offers 开通附件上传 only for bot apps and sends { update: true, media: true }', async () => {
    mockApi({ 'GET /admin/feishu': bound })
    const adminView = render(<FeishuAppForm path="/admin/feishu" removeLabel="移除主应用" />)
    expect(await screen.findByRole('button', { name: '更新权限' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '开通附件上传' })).toBeNull()
    adminView.unmount()

    const calls = mockApi({
      'GET /bots/b1/feishu': bound,
      'POST /bots/b1/feishu/register': waiting,
      'GET /feishu/register/s1': waiting,
      'DELETE /feishu/register/s1': undefined,
    })
    render(<FeishuAppForm path="/bots/b1/feishu" removeLabel="移除飞书应用" />)
    fireEvent.click(await screen.findByRole('button', { name: '开通附件上传' }))
    const dialog = await screen.findByRole('dialog', { name: '开通飞书附件上传权限' })
    expect(dialog).toBeTruthy()
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ update: true, media: true })
  })

  it('shows attachment review Alert instead of 已接通 for media scan, hides RangeNote on update, copies URL, and locks start()', async () => {
    // 1) media: true succeeded -> hides prompt subtitle, renders review Alert, omits 已接通 & RangeNote
    mockApi({
      'POST /bots/b1/feishu/register': { ...waiting, status: 'succeeded' },
      'GET /bots/b1/feishu': bound,
    })
    const mediaView = render(
      <FeishuScanDialog path="/bots/b1/feishu" update media onDone={() => {}} onClose={() => {}} />,
    )
    const dlg1 = await screen.findByRole('dialog', { name: '开通飞书附件上传权限' })
    expect(await within(dlg1).findByText('已提交附件上传权限申请')).toBeTruthy()
    expect(within(dlg1).getByRole('link', { name: '打开飞书管理后台' })).toBeTruthy()
    expect(within(dlg1).queryByText(/用飞书扫码/)).toBeNull()
    expect(within(dlg1).queryByText('已接通')).toBeNull()
    expect(within(dlg1).queryByText(/新应用默认只有创建者可用/)).toBeNull()
    mediaView.unmount()

    // 2) update: true (non-media) succeeded -> shows 已接通 without RangeNote
    const updView = render(
      <FeishuScanDialog path="/bots/b1/feishu" update onDone={() => {}} onClose={() => {}} />,
    )
    const dlg2 = await screen.findByRole('dialog', { name: '更新飞书应用权限' })
    expect(await within(dlg2).findByText('已接通')).toBeTruthy()
    expect(within(dlg2).queryByText(/新应用默认只有创建者可用/)).toBeNull()
    updView.unmount()

    // 3) waiting state offers 复制链接 + starting lock on failed/expired retry
    let resolveStart!: (res: FeishuRegisterDto) => void
    let failCount = 0
    const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    useToasts.setState({ items: [] })
    try {
      const calls = mockApi({
        'POST /bots/b1/feishu/register': () => {
          failCount++
          if (failCount === 1) return apiError(500, 'err', '生成二维码失败')
          return new Promise<FeishuRegisterDto>((r) => {
            resolveStart = r
          })
        },
        'DELETE /feishu/register/s1': undefined,
      })
      render(
        <>
          <FeishuScanDialog path="/bots/b1/feishu" update={false} onDone={() => {}} onClose={() => {}} />
          <Toaster />
        </>,
      )
      const retryBtn = await screen.findByRole('button', { name: '重试' })
      fireEvent.click(retryBtn)
      expect(retryBtn.getAttribute('aria-busy')).toBe('true')
      fireEvent.click(retryBtn)
      expect(calls.filter((c) => c.path === '/bots/b1/feishu/register')).toHaveLength(2)

      await act(async () => resolveStart(waiting))
      const copyBtn = await screen.findByRole('button', { name: '复制链接' })
      fireEvent.click(copyBtn)
      await waitFor(() =>
        expect(useToasts.getState().items.some((x) => x.message === '已复制链接')).toBe(true),
      )
    } finally {
      if (origClipboard) Object.defineProperty(navigator, 'clipboard', origClipboard)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('clears FeishuAppForm error on cancel/edit, hides 开通附件上传 when pending, standardizes remove title, and spins 立即检查', async () => {
    let resolveCheck!: () => void
    let formView: FeishuAppView = {
      app: {
        ...bound.app!,
        review: 'pending',
      },
    }
    mockApi({
      'GET /bots/b1/feishu': () => formView,
      'POST /bots/b1/feishu/configure': () =>
        new Promise<FeishuAppView>((r) => {
          resolveCheck = () => {
            formView = bound
            r(bound)
          }
        }),
      'PUT /bots/b1/feishu': () => apiError(400, 'bad', '凭证无效'),
    })
    render(<FeishuAppForm path="/bots/b1/feishu" removeLabel="移除飞书应用" />)
    await screen.findByText('cli_bot01')

    // Pending review hides 开通附件上传
    expect(screen.queryByRole('button', { name: '开通附件上传' })).toBeNull()

    // 立即检查 shows aria-busy while retrying
    const checkBtn = screen.getByRole('button', { name: '立即检查' })
    fireEvent.click(checkBtn)
    expect(checkBtn.getAttribute('aria-busy')).toBe('true')
    await act(async () => resolveCheck())
    await screen.findByRole('button', { name: '开通附件上传' })

    // Standardized remove title drops 确定… message
    fireEvent.click(screen.getByRole('button', { name: '移除飞书应用' }))
    const rmDlg = await screen.findByRole('alertdialog', { name: '要移除飞书应用 cli_bot01 吗？' })
    fireEvent.click(within(rmDlg).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    // Error cleared when editing field or clicking 取消
    fireEvent.click(screen.getByRole('button', { name: '更换应用…' }))
    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli_bad' } })
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_bad' } })
    fireEvent.click(screen.getByRole('button', { name: '更换' }))
    expect(await screen.findByText('凭证无效')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli_next' } })
    expect(screen.queryByText('凭证无效')).toBeNull()

    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_bad2' } })
    fireEvent.click(screen.getByRole('button', { name: '更换' }))
    expect(await screen.findByText('凭证无效')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    fireEvent.click(await screen.findByRole('button', { name: '更换应用…' }))
    expect(screen.queryByText('凭证无效')).toBeNull()
  })
})
