import type { ArtifactDto, BotDto, MessageDto, RunDto, UserDto } from '@gonggong/protocol'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../src/app/session'
import { useWorkbench } from '../src/app/workbench'
import { useWorkspace } from '../src/app/workspace'
import { ArtifactTab } from '../src/features/artifacts/ArtifactTab'
import { CanvasChat } from '../src/features/artifacts/CanvasChat'
import { formatCanvasReply, formatCanvasUserMessage } from '../src/features/artifacts/canvasChatText'
import { FloatingCanvasChat, useFloatingChat } from '../src/features/artifacts/FloatingCanvasChat'
import { PageRail } from '../src/features/artifacts/PageRail'
import { resetArtifacts } from '../src/features/artifacts/store'
import { realtime } from '../src/lib/realtime'
import { ORIGIN, versionAt } from './artifactFixtures'
import { group } from './gitFixtures'
import { mockApi } from './mockApi'

const me = { id: 'u1', name: '蒋庆' } as UserDto
const bot = {
  id: 'b1',
  name: '共字君',
  agentKind: 'claude',
  avatar: 'role-gong',
  presence: 'online',
} as BotDto

const msg = (o: Partial<MessageDto> & Pick<MessageDto, 'id' | 'seq' | 'kind' | 'body'>): MessageDto => ({
  groupId: 'g1',
  authorId: o.kind === 'user' ? 'u1' : o.kind === 'bot' ? 'b1' : null,
  authorName: o.kind === 'user' ? '蒋庆' : o.kind === 'bot' ? '共字君' : '系统',
  mentions: [],
  runId: null,
  createdAt: '2026-12-16T06:00:00Z',
  attachments: [],
  quote: null,
  threadRootId: 'root1',
  ...o,
})

const run = (o: Partial<RunDto> = {}): RunDto =>
  ({
    id: 'r1',
    groupId: 'g1',
    botId: 'b1',
    triggerMessageId: 'm2',
    triggerUserId: 'u1',
    originUserId: 'u1',
    status: 'completed',
    step: 'bash: grep -rn tokens.css screens/home.html',
    queuedAt: '2026-12-16T06:00:00Z',
    startedAt: '2026-12-16T06:00:01Z',
    endedAt: '2026-12-16T06:00:10Z',
    filesChanged: 4,
    usage: { inputTokens: 1200, outputTokens: 300, totalTokens: 1500 },
    hop: 1,
    hopMax: 5,
    personalSkills: 1,
    approvals: [],
    questions: [],
    artifacts: [
      { artifactId: 'a1', title: '首页原型', versionId: 'v2', n: 2, candidate: false, changedScreens: [] },
    ],
    ...o,
  }) as unknown as RunDto

const chatRoutes = (replies: MessageDto[], runs: RunDto[] = []) => ({
  'POST /artifacts/a1/chat': { rootId: 'root1' },
  'GET /messages/root1/thread?limit=50': {
    root: msg({ id: 'root1', seq: 1, kind: 'event', body: '画布 AI 对话' }),
    replies,
    runs,
    state: { rootId: 'root1', groupId: 'g1', following: false, lastReadSeq: 0, unread: 0, mentioned: false },
  },
  'GET /artifacts/a1/history': [],
})

class NoopSocket {
  close() {}
}

beforeEach(() => {
  localStorage.clear()
  resetArtifacts()
  vi.stubGlobal('WebSocket', NoopSocket)
  vi.spyOn(realtime, 'subscribe').mockImplementation(() => () => {})
  useWorkbench.setState({ groupId: 'g1', open: false, mode: 'split', previous: 'split', benches: {} })
  useSession.setState({ user: me, status: 'ready' })
  useWorkspace.setState({
    groups: [group({ members: [{ userId: 'u1', name: '蒋庆', avatar: null, isAdmin: true }] })],
    bots: [bot],
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('canvasChatText natural-language formatting', () => {
  it('strips code blocks, Basis section, file paths, and machine syntax while keeping plain explanations', () => {
    const raw = [
      '已按你的要求优化了 `首页` 的顶部搜索栏，把搜索框圆角调大并增加了历史搜索标签。',
      '',
      '改动说明（`screens/home.html`、`tokens.css`）：',
      '- 顶部增加「搜索商品或活动」输入框（`data-gg-link="search"`）',
      '- 主按钮颜色统一改为品牌绿（`--color-primary`）',
      '',
      '```html',
      '<div class="search-bar"><input placeholder="搜索" /></div>',
      '```',
      '',
      '$ pnpm check',
      '',
      '**依据**',
      '- 修改了 `design/app-ab12/screens/home.html` 与 `gg-artifact.json`',
    ].join('\n')

    const clean = formatCanvasReply(raw)
    expect(clean).toContain('已按你的要求优化了 首页 的顶部搜索栏')
    expect(clean).toContain('顶部增加「搜索商品或活动」输入框')
    expect(clean).toContain('主按钮颜色统一改为品牌绿')
    expect(clean).not.toContain('<div')
    expect(clean).not.toContain('screens/home.html')
    expect(clean).not.toContain('tokens.css')
    expect(clean).not.toContain('data-gg-link')
    expect(clean).not.toContain('--color-primary')
    expect(clean).not.toContain('pnpm check')
    expect(clean).not.toContain('依据')
    expect(clean).not.toContain('gg-artifact.json')
    expect(clean).not.toContain('（）')
  })

  it('returns empty string when a reply contains only code or technical logs', () => {
    const raw = '```css\n:root { --color-primary: #155332; }\n```\n\n**依据**\n- `tokens.css`'
    expect(formatCanvasReply(raw)).toBe('')
  })

  it('strips auto-prepended @Bot mention from user canvas command messages', () => {
    expect(formatCanvasUserMessage('@共字君 把首页标题放大一点')).toBe('把首页标题放大一点')
    expect(formatCanvasUserMessage('首页改成深色')).toBe('首页改成深色')
  })
})

describe('CanvasChat natural-language rendering', () => {
  it('shows only user input and plain-language AI feedback, hiding events, code, and machine metadata', async () => {
    const ev = msg({ id: 'e1', seq: 2, kind: 'event', body: '已 clone 到托管工作区 /tmp/work' })
    const userMsg = msg({ id: 'm2', seq: 3, kind: 'user', body: '@共字君 把首页顶部改成搜索栏' })
    const botMsg = msg({
      id: 'm3',
      seq: 4,
      kind: 'bot',
      runId: 'r1',
      body: '已把首页顶部改为搜索栏，方便快速查找内容。\n\n```html\n<header>code</header>\n```\n\n**依据**\n- 修改 `screens/home.html`',
    })
    mockApi(chatRoutes([ev, userMsg, botMsg], [run()]))

    render(
      <MemoryRouter>
        <CanvasChat artifactId="a1" groupId="g1" />
      </MemoryRouter>,
    )

    const chat = await screen.findByTestId('art-chat')
    await waitFor(() => expect(within(chat).getByText('把首页顶部改成搜索栏')).toBeTruthy())
    expect(within(chat).getByText(/已把首页顶部改为搜索栏/)).toBeTruthy()
    expect(within(chat).getByText('已更新到 v2')).toBeTruthy()

    // No system events, code, file paths, or developer run-card chrome.
    expect(within(chat).queryByText(/托管工作区/)).toBeNull()
    expect(within(chat).queryByText(/<header>/)).toBeNull()
    expect(within(chat).queryByText(/screens\/home\.html/)).toBeNull()
    expect(within(chat).queryByText(/查看过程/)).toBeNull()
    expect(within(chat).queryByText(/tokens/i)).toBeNull()
    expect(within(chat).queryByText(/个文件改动/)).toBeNull()
    expect(within(chat).queryByText(/Claude/)).toBeNull()
  })

  it('shows friendly natural-language status instead of raw tool steps while AI is running', async () => {
    const userMsg = msg({ id: 'm2', seq: 2, kind: 'user', body: '新增一个订单详情页' })
    const live = run({
      status: 'running',
      endedAt: null,
      step: 'bash: sed -i s/foo/bar/ design/app/screens/order.html',
    })
    mockApi(chatRoutes([userMsg], [live]))

    render(
      <MemoryRouter>
        <CanvasChat artifactId="a1" groupId="g1" />
      </MemoryRouter>,
    )

    const chat = await screen.findByTestId('art-chat')
    await waitFor(() => expect(within(chat).getByText('正在理解你的需求并更新原型…')).toBeTruthy())
    expect(within(chat).queryByText(/sed -i/)).toBeNull()
    expect(within(chat).queryByText(/查看过程/)).toBeNull()
  })
})

function FloatHarness() {
  const float = useFloatingChat()
  return (
    <MemoryRouter>
      <div
        data-testid="art-main"
        ref={float.stageRef}
        style={{ position: 'relative', display: 'flex', width: 1200, height: 800 }}
      >
        <PageRail
          artifactId="a1"
          groupId="g1"
          manifest={{
            title: '测试原型',
            device: 'mobile',
            entry: 'home',
            screens: [{ id: 'home', title: '首页', file: 'screens/home.html' }],
          }}
          readOnly={false}
          canEdit
          chatDetached={float.open}
          onDetachChat={float.detach}
          refreshKey="v1"
          onEdit={async () => {}}
          onClose={() => {}}
          versionId={null}
          onPicked={() => {}}
        />
        <div data-testid="stage" style={{ position: 'relative', flex: 1, width: 952, height: 800 }} />
        {float.open ? (
          <FloatingCanvasChat artifactId="a1" groupId="g1" refreshKey="v1" state={float} />
        ) : null}
      </div>
    </MemoryRouter>
  )
}

function mockLayoutBounds() {
  const main = screen.getByTestId('art-main')
  vi.spyOn(main, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: 1200,
    bottom: 800,
    width: 1200,
    height: 800,
    x: 0,
    y: 0,
    toJSON: () => {},
  })
  const rail = screen.getByTestId('art-rail')
  vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: 248,
    bottom: 800,
    width: 248,
    height: 800,
    x: 0,
    y: 0,
    toJSON: () => {},
  })
}

describe('detachable & resizable floating AI chat panel', () => {
  it('detaches onto the canvas bias-left vertically, resizes both width & height, drags, and docks back', async () => {
    mockApi(chatRoutes([]))
    render(<FloatHarness />)
    mockLayoutBounds()

    // Initially docked inside the left rail.
    expect(screen.queryByTestId('art-chat-float')).toBeNull()
    const detachBtn = screen.getByRole('button', { name: '拖出到画布独立显示' })
    fireEvent.click(detachBtn)

    // Detached on canvas: bias-left beside the rail (248 + 16), vertical portrait dimensions.
    const panel = await screen.findByTestId('art-chat-float')
    expect(panel.style.left).toBe('264px')
    expect(panel.style.top).toBe('16px')
    expect(Number.parseInt(panel.style.width, 10)).toBeGreaterThanOrEqual(280)
    expect(Number.parseInt(panel.style.height, 10)).toBeGreaterThan(Number.parseInt(panel.style.width, 10))

    // Resize width horizontally.
    const wHandle = screen.getByRole('separator', { name: '调整对话栏宽度' })
    wHandle.setPointerCapture = () => {}
    const w0 = Number.parseInt(panel.style.width, 10)
    fireEvent.pointerDown(wHandle, { pointerId: 1, clientX: 300, clientY: 200 })
    fireEvent.pointerMove(window, { clientX: 380, clientY: 200 })
    fireEvent.pointerUp(window)
    expect(Number.parseInt(panel.style.width, 10)).toBe(w0 + 80)

    // Resize height vertically.
    const hHandle = screen.getByRole('separator', { name: '调整对话栏高度' })
    hHandle.setPointerCapture = () => {}
    const h0 = Number.parseInt(panel.style.height, 10)
    fireEvent.pointerDown(hHandle, { pointerId: 2, clientX: 300, clientY: 500 })
    fireEvent.pointerMove(window, { clientX: 300, clientY: 620 })
    fireEvent.pointerUp(window)
    expect(Number.parseInt(panel.style.height, 10)).toBe(h0 + 120)

    // Resize both via bottom-right corner handle.
    const corner = screen.getByRole('separator', { name: '调整对话栏大小' })
    corner.setPointerCapture = () => {}
    const w1 = Number.parseInt(panel.style.width, 10)
    const h1 = Number.parseInt(panel.style.height, 10)
    fireEvent.pointerDown(corner, { pointerId: 3, clientX: 400, clientY: 600 })
    fireEvent.pointerMove(window, { clientX: 440, clientY: 650 })
    fireEvent.pointerUp(window)
    expect(Number.parseInt(panel.style.width, 10)).toBe(w1 + 40)
    expect(Number.parseInt(panel.style.height, 10)).toBe(h1 + 50)

    // Drag header to reposition on canvas.
    const head = screen.getByTestId('art-chat-float-head')
    head.setPointerCapture = () => {}
    fireEvent.pointerDown(head, { pointerId: 4, clientX: 320, clientY: 30 })
    fireEvent.pointerMove(window, { clientX: 390, clientY: 90 })
    fireEvent.pointerUp(window)
    expect(panel.style.left).toBe('334px')
    expect(panel.style.top).toBe('76px')

    // Dock back explicitly via the header button.
    fireEvent.click(screen.getByRole('button', { name: '收回左侧栏' }))
    expect(screen.queryByTestId('art-chat-float')).toBeNull()
    expect(screen.getByRole('button', { name: '拖出到画布独立显示' })).toBeTruthy()
  })

  it('can be dragged freely over the left operation rail without auto-docking back', async () => {
    mockApi(chatRoutes([]))
    render(<FloatHarness />)
    mockLayoutBounds()

    fireEvent.click(screen.getByRole('button', { name: '拖出到画布独立显示' }))
    const panel = await screen.findByTestId('art-chat-float')
    expect(panel.style.left).toBe('264px')

    // Drag leftward onto the left rail (x = 14px, well inside the 248px rail).
    const head = screen.getByTestId('art-chat-float-head')
    head.setPointerCapture = () => {}
    fireEvent.pointerDown(head, { pointerId: 1, clientX: 300, clientY: 30 })
    fireEvent.pointerMove(window, { clientX: 50, clientY: 50 })
    fireEvent.pointerUp(window)
    expect(screen.getByTestId('art-chat-float')).toBeTruthy()
    expect(panel.style.left).toBe('14px')
    expect(panel.style.top).toBe('36px')

    // Drag even further past the left edge (rawX < -36): stays floating clamped at 0px, never auto-docks.
    fireEvent.pointerDown(head, { pointerId: 2, clientX: 100, clientY: 50 })
    fireEvent.pointerMove(window, { clientX: 0, clientY: 50 })
    fireEvent.pointerUp(window)
    expect(screen.getByTestId('art-chat-float')).toBeTruthy()
    expect(panel.style.left).toBe('0px')
  })

  it('detaches when dragging the docked AI chat header bar out toward the canvas', async () => {
    mockApi(chatRoutes([]))
    render(<FloatHarness />)
    const dockHead = screen.getByTestId('art-rail-chat-head')
    dockHead.setPointerCapture = () => {}
    fireEvent.pointerDown(dockHead, { pointerId: 1, clientX: 100, clientY: 400 })
    fireEvent.pointerMove(window, { clientX: 160, clientY: 400 })
    fireEvent.pointerUp(window)
    expect(await screen.findByTestId('art-chat-float')).toBeTruthy()
  })
})

describe('A-01 floating chat dock & PageRail tab sync', () => {
  const version = versionAt('2026-12-16T06:00:00Z')
  const { files: _, ...head } = version(1)
  const artifact: ArtifactDto = {
    id: 'a1',
    groupId: 'g1',
    title: '首页原型',
    dir: 'design/home-ab12',
    pluginId: 'p1',
    pluginVersionId: 'pv1',
    designSystemId: null,
    headVersionId: 'v1',
    head,
    manifest: {
      title: '首页原型',
      device: 'mobile',
      entry: 'home',
      screens: [{ id: 'home', title: '首页', file: 'screens/home.html' }],
    },
    createdAt: '2026-12-16T06:00:00Z',
    updatedAt: '2026-12-16T06:00:00Z',
    archivedAt: null,
    running: false,
    queued: false,
    queuedRunCount: 0,
    favorites: [],
    botId: null,
    undoVersionId: null,
    redoVersionId: null,
    visibility: 'group',
    createdBy: 'u1',
    access: 'edit',
    kind: 'prototype',
  }

  it('re-expands a collapsed left PageRail when docking back from FloatingCanvasChat', async () => {
    localStorage.setItem('gg.art.rail', '0')
    localStorage.setItem(
      'gg.art.chatFloat',
      JSON.stringify({ open: true, x: 24, y: 24, width: 320, height: 480 }),
    )
    mockApi({
      ...chatRoutes([]),
      'GET /artifacts/a1': artifact,
      'GET /artifacts/a1/versions': [version(1)],
      'POST /artifacts/a1/preview': { previewId: 'pw1', origin: ORIGIN, url: '/api/previews/pw1/open' },
      'PUT /artifacts/a1/presence': { ok: true },
    })

    render(
      <MemoryRouter>
        <ArtifactTab
          tab={{ kind: 'artifact', artifactId: 'a1', title: '首页原型' }}
          tabKey="artifact:a1"
          active
        />
      </MemoryRouter>,
    )

    const floatPanel = await screen.findByTestId('art-chat-float')
    expect(screen.queryByTestId('art-rail')).toBeNull()

    fireEvent.click(within(floatPanel).getByRole('button', { name: '收回左侧栏' }))

    await waitFor(() => expect(screen.queryByTestId('art-chat-float')).toBeNull())
    const rail = await screen.findByTestId('art-rail')
    expect(localStorage.getItem('gg.art.rail')).toBe('1')
    expect(within(rail).getByRole('button', { name: '拖出到画布独立显示' })).toBeTruthy()
  })

  it('syncs PageRail log tab from localStorage when docking back while PageRail stayed open', async () => {
    mockApi(chatRoutes([]))
    render(<FloatHarness />)
    mockLayoutBounds()

    const rail = screen.getByTestId('art-rail')
    expect(within(rail).getByRole('tab', { name: 'AI 对话' }).getAttribute('aria-selected')).toBe('true')

    fireEvent.click(within(rail).getByRole('button', { name: '拖出到画布独立显示' }))
    const floatPanel = await screen.findByTestId('art-chat-float')
    fireEvent.click(within(floatPanel).getByRole('tab', { name: '命令记录' }))
    expect(localStorage.getItem('gg.art.railLog')).toBe('log')

    fireEvent.click(within(floatPanel).getByRole('button', { name: '收回左侧栏' }))

    await waitFor(() => expect(screen.queryByTestId('art-chat-float')).toBeNull())
    expect(within(rail).getByRole('tab', { name: '命令记录' }).getAttribute('aria-selected')).toBe('true')
  })
})
