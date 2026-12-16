import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import './ipc-mock'
import { ipc, type QuitConfirmPayload } from '../src/ipc'
import { QuitConfirmDialog } from '../src/shell/QuitConfirmDialog'

const listeners = new Map<string, (p: QuitConfirmPayload) => void>()

vi.mock('@tauri-apps/api/event', async () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: QuitConfirmPayload }) => void) => {
    listeners.set(name, (payload) => cb({ payload }))
    return () => listeners.delete(name)
  }),
}))

const m = vi.mocked(ipc)

beforeEach(() => {
  vi.clearAllMocks()
  listeners.clear()
  m.cancelCompanionQuit.mockResolvedValue()
  m.confirmCompanionQuit.mockResolvedValue(null)
})

describe('伴随模式退出确认', () => {
  it('shows active workload breakdown, resumes intake on cancel, and confirms disconnect', async () => {
    const trigger = vi.fn()
    render(
      <QuitConfirmDialog
        payload={{
          instanceId: 'inst-42',
          unknown: false,
          workload: { runs: 2, terminals: 1, services: 1, previews: 3 },
          prepareToken: 'tok-1',
        }}
        onClose={trigger}
      />,
    )
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('2 个任务')
    expect(dialog.textContent).toContain('1 个网页终端')
    expect(dialog.textContent).toContain('1 个托管服务')
    expect(dialog.textContent).toContain('3 个预览')

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(m.cancelCompanionQuit).toHaveBeenCalledTimes(1))
    expect(trigger).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '退出并断开' }))
    await waitFor(() =>
      expect(m.confirmCompanionQuit).toHaveBeenCalledWith(
        'inst-42',
        true,
        { runs: 2, terminals: 1, services: 1, previews: 3 },
        'tok-1',
      ),
    )
  })

  it('re-prompts when workload grows before final confirm', async () => {
    m.confirmCompanionQuit.mockResolvedValueOnce({
      instanceId: 'inst-42',
      unknown: false,
      workload: { runs: 3, terminals: 1, services: 1, previews: 3 },
      prepareToken: 'tok-2',
    })
    render(
      <QuitConfirmDialog
        payload={{
          instanceId: 'inst-42',
          unknown: false,
          workload: { runs: 2, terminals: 1, services: 1, previews: 3 },
          prepareToken: 'tok-2',
        }}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '退出并断开' }))
    expect(await screen.findByText(/3 个任务/)).toBeTruthy()
    expect(screen.getByText(/刚才又有新的工作开始运行/)).toBeTruthy()
  })

  it('shows unconfirmed stop warning when IPC is unreachable during quit', async () => {
    const onClose = vi.fn()
    render(
      <QuitConfirmDialog payload={{ instanceId: null, unknown: true, workload: null }} onClose={onClose} />,
    )
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('停机状态未确认')
    fireEvent.click(screen.getByRole('button', { name: '仍然退出界面' }))
    await waitFor(() => expect(m.confirmCompanionQuit).toHaveBeenCalledWith('', true, undefined, undefined))
  })
})
