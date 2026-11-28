import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import { NewTerminalDialog } from '../src/features/terminal/NewTerminalDialog'
import { mockApi } from './mockApi'

const machine = (o: Record<string, unknown>) =>
  ({ id: 'm1', name: 'wanglei-mbp', ownerId: 'u1', online: true, os: 'macos', features: [], ...o }) as never

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>
}

const renderDialog = (onClose = vi.fn()) => {
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <NewTerminalDialog onClose={onClose} />
              <Where />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  )
  return onClose
}

beforeEach(() => {
  useSession.setState({ user: { id: 'u1', name: '王磊' } as never })
  mockApi({ 'GET /machines': [] })
})
afterEach(() => vi.unstubAllGlobals())

describe('新建终端 without a usable computer', () => {
  it('offers binding one when I have none', async () => {
    useWorkspace.setState({ machines: [machine({ ownerId: 'u2' })] })
    renderDialog()
    expect(screen.getByText('还没有绑定电脑')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '去绑定新电脑' }))
    expect(await screen.findByRole('dialog', { name: '绑定新电脑' })).toBeTruthy()
  })

  it('says they are all offline and links to my computers', () => {
    useWorkspace.setState({ machines: [machine({ online: false })] })
    const onClose = renderDialog()
    expect(screen.getByText('你的电脑都不在线：打开电脑上的共工客户端后再试。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '查看我的电脑' }))
    expect(onClose).toHaveBeenCalled()
    expect(screen.getByTestId('where').textContent).toBe('/machines')
  })

  it('says why an online computer cannot run a terminal', () => {
    useWorkspace.setState({ machines: [machine({ os: 'windows' })] })
    renderDialog()
    expect(
      screen.getByText('你在线的电脑都不支持终端：需要 macOS 或 Linux，且共工客户端已升级到最新版本。'),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: '查看我的电脑' })).toBeTruthy()
  })
})
