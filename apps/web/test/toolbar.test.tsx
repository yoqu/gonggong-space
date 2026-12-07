import type { GroupDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Sidebar } from '../src/app/Sidebar'
import { trackWindowFocus } from '../src/app/windowFocus'
import { Toolbar } from '../src/ui'

class FakeObserver {
  static all: FakeObserver[] = []
  targets: Element[] = []
  constructor(readonly cb: IntersectionObserverCallback) {
    FakeObserver.all.push(this)
  }
  observe(el: Element) {
    this.targets.push(el)
  }
  unobserve() {}
  disconnect() {
    this.targets = []
  }
  fire(isIntersecting: boolean) {
    const entries = this.targets.map((target) => ({ target, isIntersecting }) as IntersectionObserverEntry)
    this.cb(entries, this as unknown as IntersectionObserver)
  }
}

describe('Toolbar scroll edge', () => {
  beforeEach(() => {
    FakeObserver.all = []
    vi.stubGlobal('IntersectionObserver', FakeObserver)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('shows the scroll edge only while its sentinel is out of view', () => {
    render(<Toolbar data-testid="bar">标题</Toolbar>)
    const bar = screen.getByTestId('bar')
    expect(bar.dataset.scrolled).toBeUndefined()
    const io = FakeObserver.all.find((o) => o.targets.length)
    expect(io).toBeDefined()
    act(() => io?.fire(false))
    expect(bar.dataset.scrolled).toBe('')
    act(() => io?.fire(true))
    expect(bar.dataset.scrolled).toBeUndefined()
  })

  it('follows an external scrolled state without its own sentinel', () => {
    const { rerender } = render(
      <Toolbar data-testid="bar" scrolled={false}>
        标题
      </Toolbar>,
    )
    expect(FakeObserver.all.some((o) => o.targets.length)).toBe(false)
    rerender(
      <Toolbar data-testid="bar" scrolled>
        标题
      </Toolbar>,
    )
    expect(screen.getByTestId('bar').dataset.scrolled).toBe('')
  })
})

describe('window focus', () => {
  it('marks the document inactive on blur and active again on focus', () => {
    const stop = trackWindowFocus()
    const root = document.documentElement
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(root.dataset.windowInactive).toBe('')
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(root.dataset.windowInactive).toBeUndefined()
    stop()
    window.dispatchEvent(new Event('blur'))
    expect(root.dataset.windowInactive).toBeUndefined()
  })
})

const group = (id: string, name: string, kind: GroupDto['kind'] = 'group'): GroupDto => ({
  id,
  teamId: 't1',
  name,
  kind,
  mode: 'partition',
  adminOnlyInvite: false,
  protectBase: false,
  notice: '',
  noticeHidden: false,
  avatar: null,
  repo: null,
  members: [],
  botIds: [],
  unread: 0,
  lastSeq: 0,
  last: '',
  pinned: false,
  notifyLevel: 'mentions',
  foldRuns: false,
  liveRunIds: [],
  liveRuns: [],
})

describe('Sidebar rows', () => {
  it("files Bot DMs under the 私聊 head, shows their latest message with the workspace path on hover, prefixes another group's unsent draft and keeps it off the open one", () => {
    sessionStorage.setItem('gonggong:draft:g1', '周报晚点补')
    sessionStorage.setItem('gonggong:draft:g2', '当前草稿')
    try {
      render(
        <MemoryRouter initialEntries={['/g/g2']}>
          <Sidebar
            groups={[
              group('g1', '前端'),
              group('g2', '后端'),
              {
                ...group('d1', '脚本实验', 'dm'),
                last: '设计师大象：**快速开始**',
                workspacePath: '/Users/wang/.gonggong/workspaces/t1/g1/d1/scripts',
              },
            ]}
            bots={[]}
            machines={[]}
          />
        </MemoryRouter>,
      )
      expect(within(screen.getByRole('group', { name: '私聊' })).getByTestId('group-item-d1')).toBeTruthy()
      // The head says it once; a tag on every row would repeat it.
      expect(within(screen.getByTestId('group-item-d1')).queryByText('Bot')).toBeNull()
      const preview = (id: string) => screen.getByTestId(id).querySelector('.pn-conv__preview')?.textContent
      expect(preview('group-item-g1')).toBe('[草稿] 周报晚点补')
      expect(preview('group-item-g2')).toBe('0 人 · 分区模式')
      expect(preview('group-item-d1')).toBe('设计师大象：快速开始')
      expect(screen.getByTestId('group-item-d1').getAttribute('title')).toBe(
        '/Users/wang/.gonggo…es/t1/g1/d1/scripts',
      )
    } finally {
      sessionStorage.clear()
    }
  })
})

describe('Sidebar selection capsule', () => {
  it('keeps aria-current on the open conversation and moves the capsule to it', () => {
    // Rows sit inside wrappers (the context menu), so the capsule goes by on-screen position, not offsetTop.
    const saved = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const top = this.classList.contains('sidebar__scroll')
        ? 100
        : this.dataset.testid === 'group-item-g2'
          ? 130
          : 0
      return { top, height: 48 } as DOMRect
    }
    try {
      render(
        <MemoryRouter initialEntries={['/g/g2']}>
          <Sidebar
            groups={[group('g1', '前端'), group('g2', '后端'), group('d1', '王磊', 'dm')]}
            bots={[]}
            machines={[]}
          />
        </MemoryRouter>,
      )
      const active = screen.getByTestId('group-item-g2')
      expect(active.getAttribute('aria-current')).toBe('page')
      expect(screen.getByTestId('group-item-g1').getAttribute('aria-current')).toBeNull()
      const scroll = active.closest('.sidebar__scroll') as HTMLElement
      expect(scroll.style.getPropertyValue('--capsule-y')).toBe('30px')
      expect(scroll.style.getPropertyValue('--capsule-h')).toBe('48px')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = saved
    }
  })

  it('re-measures when rows above or around the open conversation appear, e.g. expanding 已移出', () => {
    const resized: ResizeObserverCallback[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          resized.push(cb)
        }
        observe() {}
        disconnect() {}
      },
    )
    const saved = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return { top: this.dataset.testid === 'group-item-g2' ? 200 : 0, height: 48 } as DOMRect
    }
    try {
      render(
        <MemoryRouter initialEntries={['/g/g2']}>
          <Sidebar
            groups={[group('g1', '前端'), { ...group('g2', '后端'), doneSeq: 0 }]}
            bots={[]}
            machines={[]}
          />
        </MemoryRouter>,
      )
      const scroll = document.querySelector('.sidebar__scroll') as HTMLElement
      expect(scroll.style.getPropertyValue('--capsule-h')).toBe('0px')
      fireEvent.click(screen.getByRole('button', { name: '已移出 · 1' }))
      act(() => {
        for (const cb of resized) cb([], {} as ResizeObserver)
      })
      expect(scroll.style.getPropertyValue('--capsule-y')).toBe('200px')
      expect(scroll.style.getPropertyValue('--capsule-h')).toBe('48px')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = saved
      vi.unstubAllGlobals()
    }
  })
  it('re-measures once rows easing in settle, so the capsule does not stay where they started', () => {
    let top = 124
    const saved = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return { top: this.dataset.testid === 'group-item-g2' ? top : 0, height: 48 } as DOMRect
    }
    try {
      render(
        <MemoryRouter initialEntries={['/g/g2']}>
          <Sidebar groups={[group('g1', '前端'), group('g2', '后端')]} bots={[]} machines={[]} />
        </MemoryRouter>,
      )
      const scroll = document.querySelector('.sidebar__scroll') as HTMLElement
      expect(scroll.style.getPropertyValue('--capsule-y')).toBe('124px')
      top = 130
      fireEvent.animationEnd(screen.getByTestId('group-item-g2'))
      expect(scroll.style.getPropertyValue('--capsule-y')).toBe('130px')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = saved
    }
  })

  it('uses layout offsetTop when offsetParent reaches .sidebar__scroll, ignoring WAAPI glide transforms', () => {
    const savedRect = HTMLElement.prototype.getBoundingClientRect
    // Simulate a row visually displaced +36px by list-glide WAAPI translate while its layout offsetTop is 92px.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return { top: this.dataset.testid === 'group-item-g2' ? 128 : 0, height: 48 } as DOMRect
    }
    try {
      const { rerender } = render(
        <MemoryRouter initialEntries={['/g/g2']}>
          <Sidebar
            groups={[{ ...group('g1', '前端'), unread: 1 }, group('g2', '后端')]}
            bots={[]}
            machines={[]}
          />
        </MemoryRouter>,
      )
      const active = screen.getByTestId('group-item-g2')
      const scroll = active.closest('.sidebar__scroll') as HTMLElement
      Object.defineProperty(active, 'offsetParent', { configurable: true, value: scroll })
      Object.defineProperty(active, 'offsetTop', { configurable: true, value: 92 })
      Object.defineProperty(active, 'offsetHeight', { configurable: true, value: 64 })
      // Trigger unread filter so useSelectionCapsule re-measures with the layout geometry.
      fireEvent.click(screen.getByTestId('unreads-item'))
      expect(scroll.style.getPropertyValue('--capsule-y')).toBe('92px')
      expect(scroll.style.getPropertyValue('--capsule-h')).toBe('64px')
      rerender(
        <MemoryRouter initialEntries={['/g/g2']}>
          <Sidebar
            groups={[{ ...group('g1', '前端'), unread: 1 }, group('g2', '后端')]}
            bots={[]}
            machines={[]}
          />
        </MemoryRouter>,
      )
    } finally {
      HTMLElement.prototype.getBoundingClientRect = savedRect
    }
  })

  it('re-measures when toggling 未读 even if the open row keeps the same index, and after WAAPI animations finish', async () => {
    let top = 160
    let finishAnim!: () => void
    const finished = new Promise<void>((r) => {
      finishAnim = r
    })
    const savedRect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return { top: this.dataset.testid === 'group-item-g2' ? top : 0, height: 64 } as DOMRect
    }
    try {
      render(
        <MemoryRouter initialEntries={['/g/g2']}>
          <Sidebar
            groups={[{ ...group('g1', '前端'), unread: 1 }, group('g2', '后端')]}
            bots={[]}
            machines={[]}
          />
        </MemoryRouter>,
      )
      const active = screen.getByTestId('group-item-g2')
      const scroll = active.closest('.sidebar__scroll') as HTMLElement
      expect(scroll.style.getPropertyValue('--capsule-y')).toBe('160px')
      // Simulate toggling 未读 while g2 stays at index 1 and a WAAPI list-glide animation runs.
      top = 128
      active.getAnimations = () => [{ finished } as unknown as Animation]
      fireEvent.click(screen.getByTestId('unreads-item'))
      expect(scroll.style.getPropertyValue('--capsule-y')).toBe('128px')
      // Once WAAPI glide finishes, row settles at final 92px and capsule must re-measure.
      top = 92
      active.getAnimations = () => []
      await act(async () => {
        finishAnim()
        await finished
      })
      expect(scroll.style.getPropertyValue('--capsule-y')).toBe('92px')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = savedRect
    }
  })
})

describe('Sidebar unread filter', () => {
  it('ends 未读 once nothing is unread, so the whole list comes back', () => {
    const view = (groups: GroupDto[]) => (
      <MemoryRouter>
        <Sidebar groups={groups} bots={[]} machines={[]} />
      </MemoryRouter>
    )
    const { rerender } = render(view([{ ...group('g1', '前端'), unread: 1 }, group('g2', '后端')]))
    fireEvent.click(screen.getByTestId('unreads-item'))
    expect(screen.queryByTestId('group-item-g2')).toBeNull()
    rerender(view([group('g1', '前端'), group('g2', '后端')]))
    expect(screen.getByTestId('group-item-g2')).toBeTruthy()
    expect(screen.getByTestId('unreads-item').getAttribute('aria-pressed')).toBe('false')
  })
})
