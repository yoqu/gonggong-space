import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'
import { useSession } from '../src/app/session'
import { avatarSrc } from '../src/features/bots/avatars'
import { runMascot } from '../src/features/runs/mascot'
import { MASCOT_ACTIONS, MASCOT_MOVES, MASCOT_SCENES, Mascot, type MascotCostume } from '../src/ui'

const tester: MascotCostume = {
  role: 't',
  scene: (action, words, still) =>
    `data:image/svg+xml,${action}${words ? '+words' : ''}${still ? '+still' : ''}`,
}

describe('Mascot', () => {
  it('draws 共字君 in the requested action with its prop', () => {
    render(<Mascot action="carry" label="执行工具" />)
    const art = screen.getByRole('img', { name: '执行工具' })
    expect(art.getAttribute('data-action')).toBe('carry')
    expect(art.querySelector('canvas[data-kind=gong]')?.getAttribute('data-action')).toBe('carry')
  })

  it('crops the dragon for a decorative head and keeps compact scenes still when requested', () => {
    const { container, rerender } = render(<Mascot crop="head" size={32} still />)
    const head = container.querySelector('.ui-mascot--head')
    expect(head?.getAttribute('aria-hidden')).toBe('true')
    expect(head?.classList.contains('ui-mascot--still')).toBe(true)
    expect(head?.classList.contains('ui-mascot--compact')).toBe(true)
    rerender(<Mascot size={48} action="raise" />)
    expect(container.querySelector('.ui-mascot--compact')).toBeNull()
    expect(container.querySelector('canvas')?.dataset.action).toBe('raise')
  })

  it('covers every action and move (14 scenes)', () => {
    expect(MASCOT_ACTIONS).toEqual([
      'idle',
      'wave',
      'think',
      'ask',
      'raise',
      'wait',
      'type',
      'carry',
      'run',
      'done',
      'error',
      'sleep',
    ])
    expect(MASCOT_MOVES).toEqual(['walk', 'hop'])
    expect(MASCOT_SCENES).toEqual([...MASCOT_ACTIONS, ...MASCOT_MOVES])
  })
})

describe('costume', () => {
  it("plays a bot's character across all 14 actions and moves, tagged with its role", () => {
    const { container, rerender } = render(<Mascot action="carry" size={32} costume={tester} />)
    const art = container.querySelector('.ui-mascot') as HTMLImageElement
    expect(art.tagName).toBe('IMG')
    expect(art.getAttribute('src')).toBe('data:image/svg+xml,carry')
    expect([art.dataset.role, art.dataset.action]).toEqual(['t', 'carry'])
    expect(art.getAttribute('aria-hidden')).toBe('true')
    rerender(<Mascot action="walk" size={28} costume={tester} />)
    expect(container.querySelector('.ui-mascot')?.getAttribute('src')).toBe('data:image/svg+xml,walk')
    rerender(<Mascot action="hop" size={28} costume={tester} />)
    expect(container.querySelector('.ui-mascot')?.getAttribute('src')).toBe('data:image/svg+xml,hop')
    rerender(<Mascot action="done" size={32} costume={tester} label="完成" still />)
    expect(container.querySelector('[role=img]')?.getAttribute('aria-label')).toBe('完成')
    expect(container.querySelector('.ui-mascot')?.getAttribute('src')).toBe('data:image/svg+xml,done+still')
    expect(container.querySelector('.ui-mascot')?.classList.contains('ui-mascot--still')).toBe(true)
    rerender(<Mascot action="ask" size={96} costume={tester} />)
    expect(container.querySelector('.ui-mascot')?.getAttribute('src')).toBe('data:image/svg+xml,ask+words')
  })
})

describe('runMascot', () => {
  it('maps what a run is doing to an action', () => {
    // Only the status and streaming pick the move, so fast-changing step text never flickers it.
    expect(runMascot('running', true)).toEqual({ action: 'type', label: '正在回复' })
    expect(runMascot('running', false)).toEqual({ action: 'carry', label: '正在工作' })
    expect(runMascot('queued', false)).toEqual({ action: 'wait', label: '排队中' })
    expect(runMascot('awaiting_approval', false)).toEqual({ action: 'raise', label: '等待审批' })
    expect(runMascot('awaiting_answer', false)).toEqual({ action: 'ask', label: '等待回答' })
    expect(runMascot('completed', false)).toBeNull()
  })
})

describe('splash', () => {
  it('shows the idle logo while the session connects', () => {
    useSession.setState({ user: null, status: 'loading' })
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    )
    const splash = screen.getByRole('status')
    const logo = splash.querySelector('.ui-logo')
    expect(logo?.classList.contains('ui-logo--idle')).toBe(true)
    expect(logo?.getAttribute('width')).toBe('64')
    expect(splash.querySelector('.ui-mascot')).toBeNull()
    expect(splash.textContent).toContain('正在连接')
  })
})

describe('共字君 avatar', () => {
  it('provides separate dragon portraits for idle and working image tiles', () => {
    expect(avatarSrc('role-gong')).toContain('/gong-idle.webp')
    expect(avatarSrc('role-gong', true)).toContain('/gong-work.webp')
  })
})
