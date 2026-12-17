import type { ArtifactCard, ArtifactDto, GroupDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkbench } from '../src/app/workbench'
import { useWorkspace } from '../src/app/workspace'
import { ArtifactCardView } from '../src/features/artifacts/ArtifactCard'
import { ArtifactMembers } from '../src/features/artifacts/ArtifactMembers'
import { ArtifactTab } from '../src/features/artifacts/ArtifactTab'
import { MoveDialog } from '../src/features/artifacts/MoveDialog'
import { QrDialog, resetShares, ShareDialog } from '../src/features/artifacts/share'
import { resetArtifacts } from '../src/features/artifacts/store'
import { formatVersionDateTime } from '../src/features/artifacts/versionTimeline'
import { realtime } from '../src/lib/realtime'
import { ORIGIN, versionAt } from './artifactFixtures'
import { apiError, mockApi } from './mockApi'

const at = '2026-10-29T10:00:00Z'
const version = versionAt(at)
const { files: _, ...head } = version(2)
const artifact = (o: Partial<ArtifactDto> = {}): ArtifactDto => ({
  id: 'a1',
  groupId: 'g1',
  title: '读书会小程序',
  dir: 'design/app-screens-ab12',
  pluginId: 'p1',
  pluginVersionId: 'pv1',
  designSystemId: null,
  headVersionId: 'v2',
  head,
  manifest: {
    title: '读书会小程序',
    device: 'mobile',
    entry: 'home',
    screens: [
      { id: 'home', title: '首页', file: 'screens/home.html' },
      { id: 'detail', title: '书籍详情', file: 'screens/detail.html' },
    ],
  },
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
  running: false,
  queued: false,
  queuedRunCount: 0,
  favorites: [],
  botId: null,
  undoVersionId: 'v1',
  redoVersionId: null,
  visibility: 'group',
  createdBy: null,
  kind: 'prototype',
  ...o,
})
const card = (o: Partial<ArtifactCard> = {}): ArtifactCard => ({
  type: 'artifact',
  artifactId: 'a1',
  title: '读书会小程序',
  versionN: 3,
  status: 'ready',
  thumbnailUrl: null,
  issueCount: 0,
  ...o,
})

const routes = (o: Record<string, unknown> = {}) => ({
  'GET /artifacts/a1': artifact(),
  'GET /artifacts/a1/versions': [
    version(1, { createdAt: '2026-10-29T09:00:00Z', editorId: 'u1', editorName: '陈明' }),
    version(2, { editorId: 'u1', editorName: '陈明' }),
  ],
  'POST /artifacts/a1/preview': { previewId: 'pw1', origin: ORIGIN, url: '/api/previews/pw1/open' },
  ...o,
})
const tab = { kind: 'artifact' as const, artifactId: 'a1', title: '读书会小程序' }
const renderTab = () => render(<ArtifactTab tab={tab} tabKey="artifact:a1" active />)
const canvas = () => screen.getByRole('application', { name: '画布' })
const zoomLabel = () => screen.getByRole('button', { name: '缩放' }).textContent

class NoopSocket {
  close() {}
}
beforeEach(() => {
  localStorage.clear()
  resetArtifacts()
  resetShares()
  vi.stubGlobal('WebSocket', NoopSocket)
  vi.spyOn(realtime, 'subscribe').mockImplementation(() => () => {})
  useWorkbench.setState({ groupId: 'g1', open: false, mode: 'split', previous: 'split', benches: {} })
  useWorkspace.setState({ groups: [], bots: [] })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('artifact card', () => {
  it('shows a ready version and opens the canvas tab in focus mode', () => {
    render(<ArtifactCardView card={card()} groupId="g1" />)
    const c = within(screen.getByTestId('artifact-card'))
    expect(c.getByText('读书会小程序')).toBeTruthy()
    expect(c.getByText('v3')).toBeTruthy()
    expect(c.getByText('就绪')).toBeTruthy()
    fireEvent.click(c.getByRole('button', { name: '打开' }))
    const s = useWorkbench.getState()
    expect(s.benches.g1?.tabs).toEqual([tab])
    expect(s.benches.g1?.active).toBe('artifact:a1')
    expect(s.open).toBe(true)
    expect(s.mode).toBe('focus')
  })

  it('says it is generating before the first version', () => {
    render(<ArtifactCardView card={card({ status: 'generating', versionN: null })} groupId="g1" />)
    expect(screen.getByText('生成中')).toBeTruthy()
    expect(screen.queryByText(/^v\d/)).toBeNull()
  })

  it('flags a candidate version and design issues', () => {
    render(
      <ArtifactCardView
        card={card({ status: 'stale-candidate', issueCount: 2, thumbnailUrl: '/t.png' })}
        groupId="g1"
      />,
    )
    expect(screen.getByText('有候选版本')).toBeTruthy()
    expect(screen.getByText('2 项规范问题')).toBeTruthy()
    expect(screen.getByRole('img', { name: '读书会小程序 缩略图' }).getAttribute('src')).toBe('/t.png')
  })
})

describe('artifact tab', () => {
  it('lays the head version’s screens out through the preview', async () => {
    const calls = mockApi(routes())
    renderTab()
    const home = (await screen.findByTitle('首页')) as HTMLIFrameElement
    expect(home.getAttribute('src')).toBe('/api/previews/pw1/open?path=%2Fscreens%2Fhome.html')
    expect(screen.getByTitle('书籍详情')).toBeTruthy()
    expect(screen.getByRole('heading', { name: '读书会小程序' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '版本' }).textContent).toContain('v2')
    expect(calls).toContainEqual({ method: 'POST', path: '/artifacts/a1/preview', body: {} })
    // Mobile screens are 390 wide, laid side by side.
    expect(screen.getByTestId('art-node-detail').style.left).toBe('510px')
  })

  it('shows placeholders until the first version arrives', async () => {
    const calls = mockApi(
      routes({
        'GET /artifacts/a1': artifact({ headVersionId: null, head: null, running: true }),
        'POST /artifacts/a1/chat': {
          rootId: 'chat-root',
          group: { id: 'g1', kind: 'works', name: '作品空间', members: [], botIds: [] },
        },
      }),
    )
    renderTab()
    expect(await screen.findByText('正在生成，第一版完成后显示在这里')).toBeTruthy()
    expect(await screen.findByTestId('art-composer')).toBeTruthy()
    expect(calls.some((c) => c.path === '/artifacts/a1/preview')).toBe(false)
  })

  it('an empty work keeps its canvas, tools and AI chat: editing waits for the first version', async () => {
    const calls = mockApi(
      routes({
        'GET /artifacts/a1': artifact({ headVersionId: null, head: null, manifest: null, running: false }),
        'GET /artifacts/a1/versions': [],
        'POST /artifacts/a1/chat': {
          rootId: 'chat-root',
          group: { id: 'g1', kind: 'works', name: '作品空间', members: [], botIds: [] },
        },
      }),
    )
    renderTab()
    expect(await screen.findByRole('application', { name: '画布' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '选择' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '上传到画布' })).toHaveProperty('disabled', true)
    expect(screen.getByText('在下方对话框里说要做什么，AI 会做出第一版')).toBeTruthy()
    expect(screen.queryByText('正在生成，第一版完成后显示在这里')).toBeNull()
    await waitFor(() =>
      expect(document.querySelector('.composer textarea, .composer [contenteditable]')).toBeTruthy(),
    )
    expect(calls.some((c) => c.path === '/artifacts/a1/preview')).toBe(false)
  })

  it('an empty work can reopen a collapsed page rail', async () => {
    localStorage.setItem('gg.art.rail', '0')
    mockApi(
      routes({
        'GET /artifacts/a1': artifact({ headVersionId: null, head: null, manifest: null, running: false }),
        'GET /artifacts/a1/versions': [],
      }),
    )
    renderTab()
    fireEvent.click(await screen.findByRole('button', { name: '展开侧栏' }))
    expect(localStorage.getItem('gg.art.rail')).toBe('1')
    localStorage.removeItem('gg.art.rail')
  })

  it('zooms from the menu and the keyboard', async () => {
    mockApi(routes())
    renderTab()
    await screen.findByTitle('首页')
    expect(zoomLabel()).toBe('100%')
    fireEvent.click(screen.getByRole('button', { name: '缩放' }))
    const menu = screen.getByRole('menu')
    expect(
      within(menu)
        .getByRole('menuitem', { name: /适应选中/ })
        .hasAttribute('disabled'),
    ).toBe(true)
    fireEvent.click(within(menu).getByRole('menuitem', { name: /放大/ }))
    expect(zoomLabel()).toBe('125%')
    fireEvent.keyDown(canvas(), { key: '-', metaKey: true })
    expect(zoomLabel()).toBe('100%')
    fireEvent.keyDown(canvas(), { key: '=', ctrlKey: true })
    fireEvent.keyDown(canvas(), { key: '=', ctrlKey: true })
    expect(zoomLabel()).toBe('156%')
    fireEvent.keyDown(canvas(), { key: ')', code: 'Digit0', shiftKey: true })
    expect(zoomLabel()).toBe('100%')
  })

  it('pinches with two fingers on a touch screen', async () => {
    mockApi(routes())
    renderTab()
    await screen.findByTitle('首页')
    const plane = screen.getByTestId('art-plane')
    const touch = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', id: number, x: number) =>
      fireEvent[type](plane, { pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: 100 })
    touch('pointerDown', 1, 90)
    touch('pointerDown', 2, 110)
    touch('pointerMove', 2, 130)
    expect(zoomLabel()).toBe('200%')
    touch('pointerUp', 1, 90)
    touch('pointerUp', 2, 130)
    expect(zoomLabel()).toBe('200%')
  })

  it('selects screens: click, shift-click, ⌘A and Esc', async () => {
    mockApi(routes())
    renderTab()
    await screen.findByTitle('首页')
    expect(screen.queryByTestId('art-selection-actions')).toBeNull()
    fireEvent.click(screen.getByTestId('art-node-home'))
    expect(screen.getByTestId('art-select-home').textContent).toContain('390 x 844')
    expect(screen.queryByTestId('art-select-detail')).toBeNull()
    const bar = screen.getByTestId('art-selection-actions')
    for (const name of ['生成', '显示二维码', '下载'])
      expect(within(bar).getByRole('button', { name })).toBeTruthy()
    fireEvent.click(screen.getByTestId('art-node-detail'), { shiftKey: true })
    expect(screen.getByTestId('art-select-home')).toBeTruthy()
    expect(screen.getByTestId('art-select-detail')).toBeTruthy()
    fireEvent.click(screen.getByTestId('art-node-detail'))
    expect(screen.queryByTestId('art-select-home')).toBeNull()
    fireEvent.keyDown(canvas(), { key: 'Escape' })
    expect(screen.queryByTestId('art-select-detail')).toBeNull()
    fireEvent.keyDown(canvas(), { key: 'a', metaKey: true })
    expect(screen.getByTestId('art-select-home')).toBeTruthy()
    expect(screen.getByTestId('art-select-detail')).toBeTruthy()
    fireEvent.click(screen.getByTestId('art-plane'))
    expect(screen.queryByTestId('art-select-home')).toBeNull()
  })

  it('offers the QR code of a selected page, and upload to canvas on an editable version', async () => {
    mockApi(routes())
    renderTab()
    await screen.findByTitle('首页')
    fireEvent.click(screen.getByTestId('art-node-home'))
    expect(screen.getByRole('button', { name: '显示二维码' }).hasAttribute('disabled')).toBe(false)
    expect(screen.getByRole('button', { name: '上传到画布' }).hasAttribute('disabled')).toBe(false)
  })

  it('switches tools with V and H (no hand button: space pans); the hand does not select', async () => {
    mockApi(routes())
    renderTab()
    await screen.findByTitle('首页')
    expect(screen.queryByRole('button', { name: '抓手' })).toBeNull()
    fireEvent.keyDown(canvas(), { key: 'h' })
    expect(screen.getByRole('button', { name: '选择' }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(screen.getByTestId('art-node-home'))
    expect(screen.queryByTestId('art-select-home')).toBeNull()
    fireEvent.keyDown(canvas(), { key: 'v' })
    expect(screen.getByRole('button', { name: '选择' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByTestId('art-node-home'))
    expect(screen.getByTestId('art-select-home')).toBeTruthy()
  })

  it('shows a past version read-only from the version history panel', async () => {
    const calls = mockApi(routes())
    renderTab()
    await screen.findByTitle('首页')
    fireEvent.click(screen.getByRole('button', { name: '版本' }))
    const panel = await screen.findByTestId('art-version-panel')
    const v1Row = within(panel).getByTestId('art-vh-v1')
    expect(v1Row.textContent).toContain(formatVersionDateTime('2026-10-29T09:00:00Z'))
    expect(v1Row.textContent).toContain('陈明')
    expect(v1Row.textContent).not.toContain('AI 生成')
    expect(v1Row.textContent).not.toContain('设计助手')
    fireEvent.click(within(v1Row).getByRole('button', { pressed: false }))
    expect(await screen.findByText('正在查看 v1（只读）')).toBeTruthy()
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/artifacts/a1/preview',
        body: { versionId: 'v1' },
      }),
    )
    expect(screen.getByRole('button', { name: '撤销' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '返回编辑' }))
    expect(screen.queryByText('正在查看 v1（只读）')).toBeNull()
  })

  it('undoes and redoes within the current version record', async () => {
    const calls = mockApi(
      routes({
        'GET /artifacts/a1': artifact({ undoVersionId: 'v1', redoVersionId: null }),
        'GET /artifacts/a1/versions': [
          version(1, { createdAt: '2026-10-29T09:55:00Z', editorId: 'u1', editorName: '陈明' }),
          version(2, { createdAt: '2026-10-29T10:00:00Z', editorId: 'u1', editorName: '陈明' }),
        ],
        'POST /artifacts/a1/versions/v1/restore': artifact({ headVersionId: 'v1' }),
      }),
    )
    renderTab()
    await screen.findByTitle('首页')
    expect(screen.getByRole('button', { name: '重做' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/artifacts/a1/versions/v1/restore',
        body: undefined,
      }),
    )
    // Reloaded after the restore.
    await waitFor(() => expect(calls.filter((c) => c.path === '/artifacts/a1').length).toBe(2))
  })

  it('opens the shortcut sheet with ?', async () => {
    mockApi(routes())
    renderTab()
    await screen.findByTitle('首页')
    act(() => {
      fireEvent.keyDown(canvas(), { key: '?' })
    })
    const dialog = await screen.findByRole('dialog', { name: '快捷键' })
    expect(within(dialog).getByText('适应画布')).toBeTruthy()
    expect(within(dialog).getByText('平移（按住）')).toBeTruthy()
  })

  it('renders a hosted site as a full-bleed iframe without canvas controls or AI composer', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    mockApi(
      routes({
        'GET /artifacts/a1': artifact({
          title: '活动官网',
          manifest: null,
          site: true,
        }),
      }),
    )
    const { container } = renderTab()
    const frame = await waitFor(() => {
      const el = container.querySelector('iframe.art-site__frame') as HTMLIFrameElement | null
      expect(el).toBeTruthy()
      return el!
    })
    expect(frame.getAttribute('title')).toBe('活动官网')
    expect(frame.getAttribute('src')).toBe('/api/previews/pw1/open')
    expect(screen.queryByRole('application', { name: '画布' })).toBeNull()
    expect(screen.queryByRole('button', { name: '预览原型' })).toBeNull()
    expect(screen.queryByRole('button', { name: '展开侧栏' })).toBeNull()
    expect(screen.getByRole('button', { name: '版本' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '分享' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '全屏' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '新窗口打开' }))
    expect(openSpy).toHaveBeenCalledWith('/api/previews/pw1/open', '_blank', 'noopener')
  })

  it('guards duplicateArtifact against double-clicks and spins 确认还原 while restoring', async () => {
    let resolveDup!: (a: ArtifactDto) => void
    let resolveRestore!: (a: ArtifactDto) => void
    const calls = mockApi(
      routes({
        'POST /artifacts/a1/duplicate': () =>
          new Promise<ArtifactDto>((r) => {
            resolveDup = r
          }),
        'GET /artifacts/a1/versions/v1/restore-check': {
          target: version(1),
          currentHead: version(2),
          activeCollaborators: [],
          activeBot: null,
          otherChanges: [],
          laterVersionCount: 1,
        },
        'POST /artifacts/a1/versions/v1/restore': () =>
          new Promise<ArtifactDto>((r) => {
            resolveRestore = r
          }),
      }),
    )
    renderTab()
    await screen.findByTitle('首页')
    fireEvent.click(screen.getByRole('button', { name: '产物菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '创建副本' }))
    fireEvent.click(screen.getByRole('button', { name: '产物菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '创建副本' }))
    expect(calls.filter((c) => c.path === '/artifacts/a1/duplicate')).toHaveLength(1)
    await act(async () => resolveDup(artifact({ id: 'a2', title: '副本' })))

    fireEvent.click(screen.getByRole('button', { name: '版本' }))
    const panel = await screen.findByTestId('art-version-panel')
    fireEvent.click(within(within(panel).getByTestId('art-vh-v1')).getByRole('button', { pressed: false }))
    fireEvent.click(await screen.findByRole('button', { name: '还原此版本' }))
    const dialog = await screen.findByRole('alertdialog')
    const confirmBtn = await within(dialog).findByRole('button', { name: '确认还原' })
    expect(within(dialog).queryByRole('button', { name: '继续还原' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: '上一步' })).toBeNull()
    fireEvent.click(confirmBtn)
    await waitFor(() => expect(confirmBtn.getAttribute('aria-busy')).toBe('true'))
    await act(async () => resolveRestore(artifact({ headVersionId: 'v3' })))
  })
})

describe('ShareDialog, QrDialog, MoveDialog, and ArtifactMembers UX regressions', () => {
  it('shows Spinner while share status loads, surfaces loadShare error with retry, and spins controls when busy', async () => {
    let releaseShare!: (v: unknown) => void
    let failFirst = true
    let releasePost!: (v: unknown) => void
    mockApi({
      'GET /artifacts/a1/members': [],
      'GET /teams/t1/members': [],
      'GET /artifacts/a1/share': () => {
        if (failFirst) return apiError(500, 'err', '分享服务不可用')
        return new Promise((r) => {
          releaseShare = r
        })
      },
      'POST /artifacts/a1/share': () =>
        new Promise((r) => {
          releasePost = r
        }),
    })

    const { unmount } = render(
      <ShareDialog
        artifactId="a1"
        groupId="g1"
        botId={null}
        visibility="private"
        createdBy="u1"
        canManage
        teamId="t1"
        groupKind="works"
        onClose={() => {}}
      />,
    )
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText('分享状态加载失败')).toBeTruthy()
    expect(within(dialog).getByText('分享服务不可用')).toBeTruthy()
    expect(within(dialog).getByText('仅所有者、文档管理员和已授权成员能打开')).toBeTruthy()

    failFirst = false
    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }))
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: '重试' }).getAttribute('aria-busy')).toBe('true'),
    )
    await act(async () =>
      releaseShare({
        enabled: false,
        url: null,
        expiresAt: null,
        version: null,
        latest: 2,
        password: null,
      }),
    )
    const turnOn = await within(dialog).findByRole('button', { name: '开启并复制链接' })
    fireEvent.click(turnOn)
    await waitFor(() => expect(turnOn.getAttribute('aria-busy')).toBe('true'))
    expect(within(dialog).getByRole('switch', { name: '开启分享' }).getAttribute('aria-busy')).toBe('true')
    await act(async () =>
      releasePost({
        enabled: true,
        url: 'https://s.test/1',
        expiresAt: null,
        version: 1,
        latest: 2,
        password: '1234',
      }),
    )
    const updateBtn = await within(dialog).findByRole('button', { name: '更新到 v2' })
    const swapBtn = within(dialog).getByRole('button', { name: '换一个' })
    fireEvent.click(updateBtn)
    await waitFor(() => expect(updateBtn.getAttribute('aria-busy')).toBe('true'))
    expect(swapBtn.getAttribute('aria-busy')).toBe('true')
    await act(async () =>
      releasePost({
        enabled: true,
        url: 'https://s.test/1',
        expiresAt: null,
        version: 2,
        latest: 2,
        password: '1234',
      }),
    )
    unmount()

    // QrDialog also renders Spinner while loading and Alert with retry on error.
    resetShares()
    failFirst = true
    mockApi({
      'GET /artifacts/a1/share': () => {
        if (failFirst) return apiError(500, 'err', '二维码分享读取失败')
        return new Promise((r) => {
          releaseShare = r
        })
      },
      'POST /artifacts/a1/share': () =>
        new Promise((r) => {
          releasePost = r
        }),
    })
    render(<QrDialog artifactId="a1" groupId="g1" botId={null} createdBy="u1" canManage onClose={() => {}} />)
    const qrDlg = await screen.findByRole('dialog', { name: '扫码查看' })
    expect(await within(qrDlg).findByText('分享状态加载失败')).toBeTruthy()
    expect(within(qrDlg).getByText('二维码分享读取失败')).toBeTruthy()
    failFirst = false
    fireEvent.click(within(qrDlg).getByRole('button', { name: '重试' }))
    await act(async () =>
      releaseShare({
        enabled: false,
        url: null,
        expiresAt: null,
        version: null,
        latest: 2,
        password: null,
      }),
    )
    const qrOn = await within(qrDlg).findByRole('button', { name: '开启分享并生成二维码' })
    fireEvent.click(qrOn)
    await waitFor(() => expect(qrOn.getAttribute('aria-busy')).toBe('true'))
    await act(async () =>
      releasePost({
        enabled: true,
        url: 'https://s.test/1',
        expiresAt: null,
        version: 2,
        latest: 2,
        password: null,
      }),
    )
  })

  it('requires confirmation before ownership transfer, surfaces teamMembers error, and guards dirty ShareDialog close', async () => {
    let failMembers = true
    const onClose = vi.fn()
    const calls = mockApi({
      'GET /artifacts/a1/share': {
        enabled: false,
        url: null,
        expiresAt: null,
        version: null,
        latest: 1,
        password: null,
      },
      'GET /artifacts/a1/members': [],
      'GET /teams/t1/members': () => {
        if (failMembers) return apiError(500, 'err', '团队成员请求失败')
        return [
          {
            userId: 'u1',
            name: '姜维川',
            account: 'jwc',
            avatar: null,
            role: 'owner',
            joinedAt: '2026-01-01T00:00:00Z',
          },
          {
            userId: 'u2',
            name: '李四',
            account: 'lisi',
            avatar: null,
            role: 'member',
            joinedAt: '2026-01-01T00:00:00Z',
          },
        ]
      },
      'PUT /artifacts/a1/owner': { id: 'a1', createdBy: 'u2', creatorName: '李四' },
    })

    render(
      <ShareDialog
        artifactId="a1"
        groupId="g1"
        botId={null}
        visibility="private"
        createdBy="u1"
        canManage
        teamId="t1"
        groupKind="group"
        onClose={onClose}
      />,
    )
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '移交所有权' }))

    // teamMembersRes.error surfaced with retry.
    const transferBox = dialog.querySelector('.art-owner__transfer') as HTMLElement
    await within(transferBox).findByText('团队成员请求失败')
    failMembers = false
    fireEvent.click(within(transferBox).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(within(transferBox).queryByText('团队成员请求失败')).toBeNull())

    // Scrim click does not close; header close opens DiscardChangesDialog because transferring is dirty.
    fireEvent.click(screen.getByTestId('dialog-overlay'))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    const discard = await screen.findByRole('alertdialog', { name: '要放弃未保存的更改吗？' })
    fireEvent.click(within(discard).getByRole('button', { name: '继续编辑' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    // Pick new owner -> confirm primary when keepCollaborator checked, destructive when unchecked.
    fireEvent.click(within(dialog).getByRole('button', { name: '新所有者' }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: '李四' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '确认移交' }))
    const confirm1 = await screen.findByRole('alertdialog', { name: '要将所有权移交给 李四 吗？' })
    expect(within(confirm1).getByRole('button', { name: '确认移交' }).className).toContain('ui-btn--primary')
    expect(calls.some((c) => c.path === '/artifacts/a1/owner')).toBe(false)
    fireEvent.click(within(confirm1).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    fireEvent.click(within(dialog).getByRole('checkbox', { name: '保留原所有者为协作者' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '确认移交' }))
    const confirm2 = await screen.findByRole('alertdialog', { name: '要将所有权移交给 李四 吗？' })
    const destructiveBtn = within(confirm2).getByRole('button', { name: '确认移交' })
    expect(destructiveBtn.className).toContain('ui-btn--destructive')
    fireEvent.click(destructiveBtn)
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT' && c.path === '/artifacts/a1/owner')?.body).toEqual({
        userId: 'u2',
        keepCollaborator: false,
      }),
    )
  })

  it('MoveDialog renders info Alert when no other groups exist and blocks close while busy', async () => {
    let resolveMove!: (v: unknown) => void
    const onClose = vi.fn()
    useWorkspace.setState({ groups: [{ id: 'g1', name: '当前群', kind: 'group' } as unknown as GroupDto] })
    const { rerender } = render(
      <MemoryRouter>
        <MoveDialog artifact={{ id: 'a1', title: '原型', groupId: 'g1' }} tabKey="t1" onClose={onClose} />
      </MemoryRouter>,
    )
    expect(screen.getByRole('alert').textContent).toContain('你没有其他可移入的群')

    useWorkspace.setState({
      groups: [
        { id: 'g1', name: '当前群', kind: 'group' } as unknown as GroupDto,
        { id: 'g2', name: '目标群B', kind: 'group' } as unknown as GroupDto,
      ],
    })
    mockApi({
      'POST /artifacts/a1/move': () =>
        new Promise((r) => {
          resolveMove = r
        }),
    })
    rerender(
      <MemoryRouter>
        <MoveDialog artifact={{ id: 'a1', title: '原型', groupId: 'g1' }} tabKey="t1" onClose={onClose} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: '目标群' }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: '目标群B' }))
    const moveBtn = screen.getByRole('button', { name: '移动' })
    fireEvent.click(moveBtn)
    await waitFor(() => expect(moveBtn.getAttribute('aria-busy')).toBe('true'))
    expect((screen.getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => resolveMove({ id: 'a1', groupId: 'g2' }))
  })

  it('ArtifactMembers omits inaccurate helper caption', async () => {
    mockApi({ 'GET /artifacts/a1/members': [], 'GET /teams/t1/members': [] })
    render(<ArtifactMembers artifactId="a1" teamId="t1" createdBy="u1" canManage />)
    await screen.findByText('还没有单独授权的人')
    expect(screen.queryByText(/单独授权团队里的人，不用进群/)).toBeNull()
  })
})
