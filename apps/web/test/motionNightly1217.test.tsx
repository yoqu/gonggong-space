import { readFileSync } from 'node:fs'
import type {
  ArtifactDto,
  ArtifactVersionDto,
  DesignSystemCatalogDto,
  PersonalProjectDto,
  PersonalTaskDto,
  TeamDto,
  TrashWorkDto,
  UserDto,
} from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useActivityMode } from '../src/app/activityMode'
import { useSession } from '../src/app/session'
import { useWorkbench } from '../src/app/workbench'
import { useWorkspace } from '../src/app/workspace'
import { ActivityList } from '../src/features/activity/ActivityList'
import { ArtifactTab } from '../src/features/artifacts/ArtifactTab'
import { FloatingCanvasChat } from '../src/features/artifacts/FloatingCanvasChat'
import { resetArtifacts } from '../src/features/artifacts/store'
import { ArchivedTasksModal } from '../src/features/personal/ArchivedTasksModal'
import { PersonalSidebar } from '../src/features/personal/PersonalSidebar'
import { usePersonalStore } from '../src/features/personal/store'
import { ContextWindow } from '../src/features/runs/ContextWindow'
import { DesignSystemsView } from '../src/features/works/DesignSystemsView'
import { WorkTrashView } from '../src/features/works/WorkTrashView'
import { realtime } from '../src/lib/realtime'
import { useListGlide } from '../src/ui/glide'
import { ORIGIN, versionAt } from './artifactFixtures'
import { mockApi } from './mockApi'

const read = (p: string) => readFileSync(`src/${p}`, 'utf8')
const ruleOf = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`)
  expect(start, selector).toBeGreaterThan(-1)
  return css.slice(start, css.indexOf('}', start))
}

const UUID_USER = '11111111-1111-4111-8111-111111111111'
const UUID_TEAM = '22222222-2222-4222-8222-222222222222'
const UUID_PROJ = '55555555-5555-4555-8555-555555555551'
const UUID_TASK_1 = '66666666-6666-4666-8666-666666666661'
const UUID_TASK_2 = '66666666-6666-4666-8666-666666666662'
const ISO = '2026-12-16T08:00:00.000Z'

const me: UserDto = {
  id: UUID_USER,
  account: 'wanglei',
  name: '王磊',
  role: 'member',
  mustChangePassword: false,
  disabled: false,
  gitProtocol: 'auto',
  email: null,
  avatar: null,
}

const makeTask = (id: string, name: string, o: Partial<PersonalTaskDto> = {}): PersonalTaskDto => ({
  id,
  group: {
    id,
    teamId: UUID_TEAM,
    name,
    kind: 'task',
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
    lastSeq: 1,
    last: '',
    pinned: false,
    notifyLevel: 'mentions',
    foldRuns: false,
    liveRunIds: [],
    liveRuns: [],
  },
  projectId: null,
  primaryBotId: null,
  status: 'idle',
  titleLocked: false,
  workspaceMode: 'none',
  unreadCompleted: false,
  archivedAt: null,
  lastSharedAt: null,
  createdAt: ISO,
  updatedAt: ISO,
  ...o,
})

const makeProject = (id: string, name: string, o: Partial<PersonalProjectDto> = {}): PersonalProjectDto => ({
  id,
  teamId: UUID_TEAM,
  ownerId: UUID_USER,
  name,
  defaultBotId: null,
  defaultModel: null,
  workspaceConfig: { kind: 'none' },
  sortOrder: 0,
  archivedAt: null,
  createdAt: ISO,
  updatedAt: ISO,
  ...o,
})

class NoopSocket {
  close() {}
}

beforeEach(() => {
  localStorage.clear()
  resetArtifacts()
  usePersonalStore.getState().reset()
  useActivityMode.setState({ on: false, tab: 'all', onlyUnread: false, tools: null })
  useWorkbench.setState({ groupId: 'g1', open: false, mode: 'split', previous: 'split', benches: {} })
  useSession.setState({
    user: me,
    tenancy: {
      teams: [
        {
          id: UUID_TEAM,
          name: '研发团队',
          role: 'admin',
          avatar: null,
          archivedAt: null,
          createdAt: '',
          unread: 0,
        } as TeamDto,
      ],
      singleTeamMode: false,
      canCreateTeam: false,
      demoMode: false,
      pluginsEnabled: true,
    },
    status: 'ready',
  })
  useWorkspace.setState({ groups: [], bots: [], machines: [], notifCount: 0, loaded: true })
  vi.stubGlobal('WebSocket', NoopSocket)
  vi.spyOn(realtime, 'subscribe').mockImplementation(() => () => {})
  vi.spyOn(realtime, 'onReconnect').mockImplementation(() => () => {})
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('nightly motion 2026-12-17: CSS contract & tokens across recent slices', () => {
  it('Slice A: uses --pulse and --spring-interactive in personal.css, transitions opacity in activity.css, and animates unread bars', () => {
    const personal = read('features/personal/personal.css')
    expect(personal).toContain('animation: personal-dot-pulse var(--pulse)')
    expect(personal).not.toContain('1.5s ease-in-out')
    expect(ruleOf(personal, '.personal-project__chev')).toContain('rotate var(--spring-interactive)')
    expect(
      ruleOf(personal, '.personal-project__toggle[aria-expanded="true"] .personal-project__chev'),
    ).toContain('rotate: 90deg')

    const activity = read('features/activity/activity.css')
    expect(ruleOf(activity, '.activity__subtab::after')).toContain('opacity var(--fade-fast)')
    expect(ruleOf(activity, '.activity__subtab::after')).toContain('scale var(--spring-interactive)')
    expect(ruleOf(activity, '.notif__time')).toContain('transition: opacity var(--fade-fast)')
    expect(ruleOf(activity, '.notif__row:hover .notif__time')).toContain('opacity: 0')

    expect(ruleOf(read('app/shell.css'), '.sidebar__unreadbar')).toContain('ui-fade-in')
    expect(ruleOf(read('app/shell.css'), '.sidebar__readall')).toContain('scale var(--spring-interactive)')
    expect(ruleOf(read('features/chat/group-threads.css'), '.group-threads__unreadbar')).toContain(
      'ui-fade-in',
    )
  })

  it('Slice B: keeps VersionHistoryPanel out of flow on exit, clips .art-main overflow, and gates FloatingCanvasChat entrance', () => {
    const vh = read('features/artifacts/version-history.css')
    expect(ruleOf(vh, '.art-vh[data-state="open"]')).toContain('var(--spring-smooth) ui-enter')
    const vhClosed = ruleOf(vh, '.art-vh[data-state="closed"]')
    expect(vhClosed).toContain('position: absolute')
    expect(vhClosed).toContain('z-index: 5')
    expect(vhClosed).toContain('pointer-events: none')
    expect(vhClosed).toContain('var(--fade-out) ui-exit forwards')
    expect(ruleOf(vh, '.art-vh__steps-chev')).toContain('rotate var(--spring-interactive)')

    const rail = read('features/artifacts/rail.css')
    expect(ruleOf(rail, '.art-main')).toContain('overflow: clip')
    expect(ruleOf(rail, '.art-chat-float[data-detached="true"][data-state="open"]')).toContain(
      'var(--spring-snappy) ui-enter',
    )
    expect(ruleOf(rail, '.art-chat-float[data-state="closed"]')).toContain('var(--fade-out) ui-exit forwards')
    expect(ruleOf(rail, '.art-chat-float')).toContain('box-shadow var(--fade-fast)')
    expect(ruleOf(rail, '.art-chat-float')).not.toContain('transition: left')
  })

  it('Slice C & D: aligns design system cards with works cards and replaces ContextWindow flex-grow with scaleX', () => {
    const ds = read('features/works/design-systems.css')
    expect(ruleOf(ds, '.ds-grid:not([data-settled]) .ds-card')).toContain('var(--stagger-step)')
    expect(ds).toMatch(
      /@media \(prefers-reduced-motion: no-preference\) \{\s*\.ds-card:active \{\s*scale: var\(--press-card\);/,
    )
    expect(ds).toMatch(/prefers-reduced-motion: reduce[\s\S]*\.ds-card:hover \{[\s\S]*transform: none;/)
    expect(ds).toContain('.ds-card:has(:focus-visible)')
    expect(ruleOf(read('features/works/works.css'), '.works__pane')).toContain('min-height: 0')

    const ctx = read('features/runs/context-window.css')
    expect(ctx).not.toContain('flex-grow')
    expect(ruleOf(ctx, '.ctxw__bar > span')).toContain('transform-origin: left')
    expect(ruleOf(ctx, '.ctxw__bar > span')).toContain('transition: transform var(--motion-data)')
    expect(ruleOf(ctx, '.ctxw__meter > span')).toContain('transform-origin: left')
    expect(ruleOf(ctx, '.ctxw__meter > span')).toContain('transition: transform var(--motion-data)')
    expect(ruleOf(ctx, '.ctxw__meter > span')).not.toContain('border-radius: inherit')
  })
})

describe('nightly motion 2026-12-17: behavioral transitions', () => {
  const baseVer = versionAt('2026-12-16T08:00:00Z')
  const versions: ArtifactVersionDto[] = [
    baseVer(1, { source: 'run', kind: 'auto', authorName: '设计助手' }),
    baseVer(2, { source: 'edit', kind: 'action', sessionId: 's1', summary: '修改标题', authorName: '王磊' }),
    baseVer(3, { source: 'edit', kind: 'auto', sessionId: 's1', summary: '调整间距', authorName: '王磊' }),
  ]
  const artifact: ArtifactDto = {
    id: 'a1',
    groupId: 'g1',
    title: '原型作品',
    dir: 'design/a1',
    pluginId: 'p1',
    pluginVersionId: 'pv1',
    designSystemId: null,
    headVersionId: 'v3',
    head: versions[2]!,
    manifest: {
      title: '原型作品',
      device: 'mobile',
      entry: 'home',
      screens: [{ id: 'home', title: '首页', file: 'screens/home.html' }],
    },
    createdAt: ISO,
    updatedAt: ISO,
    archivedAt: null,
    running: false,
    queued: false,
    queuedRunCount: 0,
    favorites: [],
    botId: null,
    undoVersionId: null,
    redoVersionId: null,
    visibility: 'group',
    createdBy: UUID_USER,
    access: 'edit',
    kind: 'prototype',
  }

  it('VersionHistoryPanel keeps mounted with data-state="closed" & inert on close and rotates single chevron', async () => {
    mockApi({
      'GET /artifacts/a1': artifact,
      'GET /artifacts/a1/versions': versions,
      'POST /artifacts/a1/preview': { previewId: 'pw1', origin: ORIGIN, url: '/api/previews/pw1/open' },
      'PUT /artifacts/a1/presence': { ok: true },
    })
    render(
      <MemoryRouter>
        <ArtifactTab
          tab={{ kind: 'artifact', artifactId: 'a1', title: '原型作品' }}
          tabKey="artifact:a1"
          active
        />
      </MemoryRouter>,
    )
    await screen.findByTitle('首页')

    fireEvent.click(screen.getByRole('button', { name: '版本' }))
    const panel = await screen.findByTestId('art-version-panel')
    expect(panel.getAttribute('data-state')).toBe('open')

    // Uses a single rotating chevron-right icon (no icon swap to chevron-down).
    const stepsBtn = within(panel).getByRole('button', { name: /查看 2 项操作/ })
    expect(stepsBtn.querySelector('.art-vh__steps-chev')).not.toBeNull()
    expect(stepsBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(stepsBtn)
    expect(stepsBtn.getAttribute('aria-expanded')).toBe('true')
    expect(within(panel).getByText('修改标题')).toBeTruthy()

    // Closing enters data-state="closed" + inert before unmounting on timer/animationend.
    vi.useFakeTimers()
    fireEvent.click(within(panel).getByRole('button', { name: '关闭' }))
    const leaving = screen.getByTestId('art-version-panel')
    expect(leaving.getAttribute('data-state')).toBe('closed')
    expect(leaving.hasAttribute('inert')).toBe(true)
    act(() => vi.advanceTimersByTime(320))
    expect(screen.queryByTestId('art-version-panel')).toBeNull()
  })

  it('FloatingCanvasChat skips entrance when restored from storage, plays entrance on detach, and cleans up on pointercancel', () => {
    const state = {
      open: true,
      x: 40,
      y: 40,
      width: 320,
      height: 480,
      detached: false,
      stageRef: () => {},
      detach: () => {},
      dock: () => {},
      update: (r: { open: boolean; x: number; y: number; width: number; height: number }) => r,
      stageSize: () => ({ w: 1200, h: 800 }),
    }
    mockApi({
      'POST /artifacts/a1/chat': { rootId: 'r1' },
      'GET /messages/r1/thread?limit=50': { root: { id: 'r1' }, replies: [], runs: [], state: {} },
      'GET /artifacts/a1/history': [],
    })

    const { rerender } = render(
      <MemoryRouter>
        <FloatingCanvasChat artifactId="a1" groupId="g1" refreshKey="v1" state={state} presenceState="open" />
      </MemoryRouter>,
    )
    const panel = screen.getByTestId('art-chat-float')
    expect(panel.getAttribute('data-detached')).toBeNull()

    rerender(
      <MemoryRouter>
        <FloatingCanvasChat
          artifactId="a1"
          groupId="g1"
          refreshKey="v1"
          state={{ ...state, detached: true }}
          presenceState="open"
        />
      </MemoryRouter>,
    )
    expect(panel.getAttribute('data-detached')).toBe('true')

    const head = screen.getByTestId('art-chat-float-head')
    head.setPointerCapture = () => {}
    fireEvent.pointerDown(head, { pointerId: 1, clientX: 60, clientY: 60 })
    expect(panel.classList.contains('is-dragging')).toBe(true)
    fireEvent(window, new Event('pointercancel'))
    expect(panel.classList.contains('is-dragging')).toBe(false)

    const wHandle = screen.getByRole('separator', { name: '调整对话栏宽度' })
    wHandle.setPointerCapture = () => {}
    fireEvent.pointerDown(wHandle, { pointerId: 2, clientX: 360, clientY: 120 })
    expect(panel.classList.contains('is-resizing')).toBe(true)
    fireEvent(window, new Event('pointercancel'))
    expect(panel.classList.contains('is-resizing')).toBe(false)
  })

  it('ArchivedTasksModal leaves restored rows with .ui-leaving before dropping them, keeping close intact', async () => {
    const tArch = makeTask(UUID_TASK_1, '已归档任务', { archivedAt: ISO })
    mockApi({
      'GET /personal/bootstrap?includeArchived=1': { projects: [], tasks: [tArch], archivedCount: 1 },
      [`PATCH /tasks/${UUID_TASK_1}`]: { ...tArch, archivedAt: null },
    })
    usePersonalStore.setState({ archivedTasks: [tArch], archivedCount: 1, archivedLoaded: true })

    render(
      <MemoryRouter>
        <ArchivedTasksModal open onClose={() => {}} />
      </MemoryRouter>,
    )
    const dialog = await screen.findByRole('dialog', { name: '已归档' })
    const row = within(dialog).getByText('已归档任务').closest('.personal-archived__row') as HTMLElement
    expect(row.dataset.id).toBe(`task:${UUID_TASK_1}`)

    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: '恢复' }))
    })
    // Still visible as a leaving ghost for 130ms after store update.
    expect(
      within(dialog)
        .getByText('已归档任务')
        .closest('.personal-archived__row')
        ?.classList.contains('ui-leaving'),
    ).toBe(true)
    act(() => vi.advanceTimersByTime(140))
    expect(within(dialog).queryByText('已归档任务')).toBeNull()
  })

  it('ActivityList keeps initial feed calm and applies .ui-fade-swap only after user switches sub-tab', async () => {
    mockApi({
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /personal/bootstrap': { projects: [], tasks: [], archivedCount: 0 },
    })
    render(
      <MemoryRouter>
        <ActivityList />
      </MemoryRouter>,
    )
    const list = await screen.findByTestId('notification-list')
    expect(list.querySelector('.ui-fade-swap')).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: '@我' }))
    expect(list.querySelector('.ui-fade-swap')).not.toBeNull()
  })

  it('PersonalSidebar reveals project tasks cleanly when expanded and marks task rows with data-id', () => {
    const p1 = makeProject(UUID_PROJ, '研发项目')
    const t1 = makeTask(UUID_TASK_1, '任务一', { projectId: UUID_PROJ })
    const t2 = makeTask(UUID_TASK_2, '任务二', { projectId: UUID_PROJ })
    usePersonalStore.setState({ projects: [p1], tasks: [t1, t2], loaded: true })

    render(
      <MemoryRouter initialEntries={[`/tasks/${UUID_TASK_1}`]}>
        <Routes>
          <Route path="/tasks/:taskId" element={<PersonalSidebar />} />
        </Routes>
      </MemoryRouter>,
    )
    const toggle = screen.getByRole('button', { name: '研发项目' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const row1 = screen.getByTestId(`task-item-${UUID_TASK_1}`)
    expect(row1.dataset.id).toBe(`task:${UUID_TASK_1}`)
    expect(row1.hasAttribute('data-reveal')).toBe(false)

    // Fold -> only current task remains; unfold -> newly revealed task2 gets data-reveal without re-fading task1.
    fireEvent.click(toggle)
    expect(screen.queryByTestId(`task-item-${UUID_TASK_2}`)).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByTestId(`task-item-${UUID_TASK_1}`).hasAttribute('data-reveal')).toBe(false)
    expect(screen.getByTestId(`task-item-${UUID_TASK_2}`).hasAttribute('data-reveal')).toBe(true)
  })

  it('DesignSystemsView indexes cards continuously across sections and settles stagger after initial arrival', async () => {
    const catalog: DesignSystemCatalogDto = {
      presets: [
        {
          id: 'p1',
          pluginId: 'web-prototype',
          pluginTitle: '原型',
          title: '内置一',
          description: 'desc',
          category: 'clean',
          swatches: [],
          designMd: null,
          tokensCss: null,
        },
      ],
      team: [
        {
          id: 't1',
          teamId: UUID_TEAM,
          groupId: null,
          groupTitle: null,
          title: '团队一',
          description: 'desc',
          url: null,
          repo: null,
          swatches: [],
          designMd: null,
          tokensCss: null,
          createdBy: UUID_USER,
          creatorName: '王磊',
          createdAt: ISO,
          updatedAt: ISO,
        },
      ],
      legacyGroups: [],
    }
    mockApi({ 'GET /design-systems': catalog })
    render(<DesignSystemsView />)
    const grid = await screen.findByRole('list', { name: '设计系统列表' })
    const cards = [...grid.querySelectorAll<HTMLElement>('.ds-card')]
    expect(cards.map((c) => c.style.getPropertyValue('--i'))).toEqual(['0', '1'])

    // Filtering/searching settles the grid so stagger does not replay.
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索设计系统' }), { target: { value: '内置' } })
    expect(grid.hasAttribute('data-settled')).toBe(true)
  })

  it('WorkTrashView leaves restored row with .ui-leaving without flashing back before reload settles', async () => {
    let trash: TrashWorkDto[] = [
      {
        id: 'w1',
        groupId: 'g1',
        groupTitle: '研发群',
        groupKind: 'group',
        groupVisibility: 'private',
        type: 'prototype',
        title: '旧原型',
        pluginTitle: '产品原型',
        site: false,
        visibility: 'group',
        thumbnailUrl: null,
        createdBy: UUID_USER,
        creatorName: '王磊',
        creatorAvatar: null,
        createdAt: ISO,
        updatedAt: ISO,
        access: 'edit',
        archivedAt: ISO,
        archivedBy: UUID_USER,
        archivedByName: '王磊',
        archivedByAvatar: null,
      },
    ]
    mockApi({
      'GET /works/trash': () => trash,
      'POST /artifacts/w1/unarchive': () => {
        trash = []
        return { id: 'w1', archivedAt: null }
      },
    })
    render(<WorkTrashView className="ui-fade-swap" onRestored={() => {}} />)
    await screen.findByText('旧原型')
    expect(document.querySelector('.works__pane.ui-fade-swap')).toBeTruthy()
    expect(document.querySelector('.works__pane .works__pane')).toBeNull()

    vi.useFakeTimers()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '恢复' }))
    })
    const row = screen.getByText('旧原型').closest('.works__trash-row') as HTMLElement
    expect(row.classList.contains('ui-leaving')).toBe(true)
    expect(row.dataset.id).toBe('w1')
    act(() => vi.advanceTimersByTime(140))
    vi.useRealTimers()
    await waitFor(() => expect(screen.queryByText('旧原型')).toBeNull())
  })

  it('ContextWindow drives bars via transform scaleX instead of layout width percentages', () => {
    render(
      <ContextWindow
        context={{ used: 50_000, size: 200_000 }}
        breakdown={{
          tools: [
            { name: 'Bash', kind: 'execute', count: 1, tokens: 49_950 },
            { name: 'Read', kind: 'read', count: 1, tokens: 50 },
          ],
          turns: [],
          cache: { read: 25_000, total: 50_000 },
        }}
      />,
    )
    const cacheBar = document.querySelector('.ctxw__bar > span') as HTMLElement
    expect(cacheBar.style.transform).toBe('scaleX(0.5)')
    expect(cacheBar.style.width).toBe('')

    const meters = [...document.querySelectorAll<HTMLElement>('.ctxw__meter > span')]
    expect(meters[0]?.style.transform).toBe('scaleX(1)')
    // Tiny non-zero item stays visible (>= 0.025 floor).
    expect(meters[1]?.style.transform).toBe('scaleX(0.025)')
  })

  it('useListGlide skips DOM geometry reads when prefers-reduced-motion is reduce', () => {
    const origMatchMedia = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    function Probe({ order }: { order: string }) {
      const ref = useListGlide<HTMLUListElement>(order, '[data-id]', undefined, 'tab')
      return (
        <ul ref={ref}>
          {order.split(',').map((id) => (
            <li key={id} data-id={id}>
              {id}
            </li>
          ))}
        </ul>
      )
    }
    try {
      const { rerender } = render(<Probe order="a,b" />)
      rectSpy.mockClear()
      rerender(<Probe order="b,a" />)
      expect(rectSpy).not.toHaveBeenCalled()
    } finally {
      rectSpy.mockRestore()
      window.matchMedia = origMatchMedia
    }
  })
})
