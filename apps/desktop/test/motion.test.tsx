import { readFileSync } from 'node:fs'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import './ipc-mock'
import { ipc } from '../src/ipc'
import { Shell } from '../src/shell/Shell'
import { useDaemon } from '../src/store'
import { INFO, run, status } from './ipc-mock'

const m = vi.mocked(ipc)

beforeEach(() => {
  vi.clearAllMocks()
  m.bots.mockResolvedValue([])
  m.overview.mockResolvedValue({ workspaces: { count: 0, detail: '' } })
  m.settings.mockResolvedValue({
    autoUpgrade: true,
    launchAtLogin: false,
    hideDockOnClose: false,
    mirror: { kind: 'npmmirror' },
    env: {},
  })
  useDaemon.setState({
    info: INFO,
    snapshot: { phase: 'running', status: status({ runs: [run({ runId: 'r1', groupName: '官网改版' })] }) },
  })
})

describe('desktop motion contract', () => {
  it('renders the initial page calmly, swaps on navigation, and resets scrollTop', () => {
    render(<Shell />)
    const scroll = document.querySelector('.dk-scroll') as HTMLElement
    const page = document.querySelector('.dk-page') as HTMLElement
    expect(page).not.toBeNull()
    expect(page.classList.contains('ui-panel-swap')).toBe(false)

    scroll.scrollTop = 180
    fireEvent.click(screen.getByRole('button', { name: '设置' }))
    const swappedPage = document.querySelector('.dk-page') as HTMLElement
    expect(swappedPage.classList.contains('ui-panel-swap')).toBe(true)
    expect(scroll.scrollTop).toBe(0)
  })

  it('uses shared motion tokens and compositor-safe status dots in desktop.css', () => {
    const css = readFileSync('src/desktop.css', 'utf8')
    expect(css).toContain('scale var(--spring-interactive)')
    expect(css).toContain('background-color var(--fade-fast)')
    expect(css).toContain('animation: dk-status-pulse var(--pulse) infinite')
    expect(css).toContain('.dk-page')
    // Uses box-shadow rather than border-width so offline <-> ok transitions never jump size.
    expect(css).toMatch(/\.dk-statusline__dot--offline \{[^}]*box-shadow:/)
  })
})
