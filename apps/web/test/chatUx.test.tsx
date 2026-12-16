import type { BotDto, GroupDto, MessageDto, RunDto, UserDto, WebEvent } from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { useActivityMode } from '../src/app/activityMode'
import { Sidebar } from '../src/app/Sidebar'
import { useSession } from '../src/app/session'
import { useWorkbench } from '../src/app/workbench'
import { useWorkspace } from '../src/app/workspace'
import { uploadFile } from '../src/features/attachments/api'
import { useQuote } from '../src/features/attachments/quote'
import { Markdown } from '../src/features/chat/Markdown'
import { useThreadUnread } from '../src/features/chat/threadUnread'
import { useToasts } from '../src/ui'

vi.mock('../src/features/attachments/api', async (orig) => ({
  ...(await orig<typeof import('../src/features/attachments/api')>()),
  uploadFile: vi.fn(),
}))

const me: UserDto = {
  id: 'u1',
  account: 'wanglei',
  name: '王磊',
  role: 'member',
  mustChangePassword: false,
  disabled: false,
  gitProtocol: 'auto',
  email: null,
  avatar: null,
}

const group = (o: Partial<GroupDto> = {}): GroupDto => ({
  id: 'g1',
  teamId: 't1',
  name: '退款 v2 迁移',
  kind: 'group',
  mode: 'force',
  adminOnlyInvite: false,
  protectBase: false,
  notice: '',
  noticeHidden: false,
  avatar: null,
  repo: null,
  members: [
    { userId: 'u1', name: '王磊', avatar: null, isAdmin: true },
    { userId: 'u2', name: '李建国', avatar: null, isAdmin: false },
  ],
  botIds: ['b1', 'b2'],
  unread: 0,
  lastSeq: 4,
  last: '',
  pinned: false,
  notifyLevel: 'mentions',
  foldRuns: false,
  liveRunIds: [],
  liveRuns: [],
  ...o,
})

const bot = (o: Partial<BotDto>): BotDto => ({
  id: 'b1',
  teamId: 't1',
  name: '小王的 Claude',
  ownerId: 'u1',
  ownerName: '王磊',
  agentKind: 'claude',
  avatar: 'role-no',
  followAgent: false,
  avatarUrl: null,
  machineId: 'mc1',
  machineName: 'wanglei-mbp',
  binding: 'bound',
  presence: 'online',
  systemPrompt: '',
  tier: 'workspace',
  triggerScope: 'all',
  access: { trusted: 'ask', others: 'auto' },
  triggerList: [],
  concurrency: 2,
  createdBy: 'u1',
  agentVersion: null,
  agentMinVersion: null,
  groupCount: 0,
  defaultWorkspace: null,
  gitName: null,
  gitEmail: null,
  gitDefaultEmail: 'b1@bots.gonggong.local',
  sharedWith: [],
  memoryMaintenanceEnabled: false,
  memoryMaintenanceCron: '0 3 * * *',
  memoryMaintenanceTz: 'Asia/Shanghai',
  inactivityDays: 5,
  memoryCount: 0,
  connectorCount: 0,
  mcpCount: 0,
  skillCount: 0,
  agentSettings: {},
  approval: 'ask',
  allowlist: [],
  alwaysAllow: [],
  aiReview: false,
  model: null,
  effort: null,
  catalog: null,
  ...o,
})
const bots = [bot({}), bot({ id: 'b2', name: '老李的 Codex', agentKind: 'codex', presence: 'offline' })]

const at = '2026-09-23T02:21:00.000Z'
const msg = (o: Partial<MessageDto>): MessageDto => ({
  id: `m${o.seq}`,
  seq: 1,
  groupId: 'g1',
  kind: 'user',
  authorId: 'u1',
  authorName: '王磊',
  body: '',
  mentions: [],
  runId: null,
  createdAt: at,
  attachments: [],
  quote: null,
  ...o,
})
const reply = (o: Partial<MessageDto>) =>
  msg({ kind: 'bot', authorId: 'b1', authorName: '小王的 Claude', runId: 'r1', ...o })

const run = (o: Partial<RunDto> = {}): RunDto => ({
  id: 'r1',
  groupId: 'g1',
  botId: 'b1',
  triggerMessageId: 'm2',
  triggerUserId: 'u1',
  hop: 1,
  status: 'running',
  step: '读取 server/refund.go',
  filesChanged: 2,
  usage: { totalTokens: 1500 },
  newSessionReason: null,
  parentRunId: null,
  hopMax: 3,
  offlineWaitMin: 30,
  originUserId: 'u1',
  approvals: [],
  questions: [],
  interrupt: null,
  stoppedBy: null,
  delegation: { subagents: 0, subagentsRunning: 0, tasksRunning: 0 },
  model: null,
  effort: null,
  queuedAt: at,
  startedAt: at,
  endedAt: null,
  lastActivityAt: at,
  ...o,
})

class FakeSocket {
  static last: FakeSocket | undefined
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  constructor() {
    FakeSocket.last = this
  }
  close() {}
}
const push = (e: WebEvent) => act(() => FakeSocket.last!.onmessage!({ data: JSON.stringify(e) }))

type Timeline = { messages: MessageDto[]; runs: RunDto[] }
type Call = { method: string; path: string; body: Record<string, unknown> | undefined }
/** Handlers get the full path (with query) so pages can be told apart. */
function mockApi(
  timeline: Timeline | ((path: string) => Timeline | Promise<Timeline>),
  extra: Record<string, (body: unknown) => unknown> = {},
) {
  const calls: Call[] = []
  const routes: Record<string, (body: unknown, path: string) => unknown> = {
    'GET /groups': () => [group()],
    'GET /users': () => [],
    'GET /bots': () => bots,
    'GET /machines': () => [],
    'GET /notifications/unread': () => ({ n: 0 }),
    'GET /groups/g1/timeline': (_b, path) => (typeof timeline === 'function' ? timeline(path) : timeline),
    'POST /groups/g1/read': () => group(),
    ...extra,
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^\/api/, '')
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method, path, body })
      const handler = routes[`${method} ${path.split('?')[0]}`]
      if (!handler) return new Response(JSON.stringify({ error: 'not_found', message: '' }), { status: 404 })
      return new Response(JSON.stringify(await handler(body, path)))
    }),
  )
  return calls
}

function Probe() {
  const loc = useLocation()
  return <output data-testid="loc">{loc.search}</output>
}
const renderAt = (path = '/g/g1') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Probe />
    </MemoryRouter>,
  )

const box = () =>
  screen.getByPlaceholderText('输入消息，@ 触发 Bot 或引用文件，/ 查看命令') as HTMLTextAreaElement
const sendButton = () => screen.getByRole('button', { name: '发送' }) as HTMLButtonElement
const timelineEl = () => document.querySelector('.chat-scroll') as HTMLDivElement
const precedes = (a: Element, b: Element) =>
  !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

/** jsdom has no layout: fake a scrolled-up timeline. */
function scrollUp(el: HTMLElement) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 2000 })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: 400 })
  el.scrollTop = 600
  fireEvent.scroll(el)
}

const page = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => msg({ seq: from + i, body: `第 ${from + i} 条` }))

let hidden = false
beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  hidden = false
  vi.stubGlobal('WebSocket', FakeSocket)
  Element.prototype.scrollIntoView = vi.fn()
  sessionStorage.clear()
  useSession.setState({ user: me, status: 'ready' })
  useWorkspace.setState({ groups: [], bots: [], machines: [], activeGroupId: null })
  useWorkbench.setState({ groupId: 'g1', benches: {} })
  useQuote.setState({ quote: null })
  useToasts.setState({ items: [] })
  vi.mocked(uploadFile).mockReset()
  vi.mocked(uploadFile).mockImplementation((_g, f) => ({
    done: Promise.resolve({ id: 'up1', name: f.name, size: f.size, mime: f.type }),
    abort: vi.fn(),
  }))
})
afterEach(() => vi.unstubAllGlobals())

describe('run card merged with the final reply', () => {
  it('keeps the card under its trigger until the reply arrives, then shows one item at the reply', async () => {
    mockApi({
      messages: [msg({ seq: 2, body: '@小王的 Claude 看下字段' }), msg({ seq: 3, body: '插一句' })],
      runs: [run()],
    })
    renderAt()
    const card = await screen.findByTestId('run-card')
    expect(precedes(card, screen.getByText('插一句'))).toBe(true)
    expect(screen.queryByTestId('bot-reply')).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: '引用回复' }))
    expect(useQuote.getState().quote).toMatchObject({
      kind: 'run',
      id: 'r1',
      who: '小王的 Claude 的运行卡片',
      bot: '小王的 Claude',
    })

    push({ t: 'run.updated', run: run({ status: 'completed', endedAt: at }) })
    push({ t: 'message.new', message: reply({ seq: 4, body: '已修改 `src/a.ts`' }) })
    const cards = screen.getAllByTestId('run-card')
    expect(cards).toHaveLength(1)
    const merged = cards[0]!
    expect(precedes(screen.getByText('插一句'), merged)).toBe(true)
    expect(merged.textContent).toContain('Claude Code · 王磊 触发')
    expect(merged.querySelector('.run-mcard')).toBeNull()
    expect(merged.textContent).not.toContain('已完成')
    const body = within(merged).getByTestId('bot-reply')
    const tags = body.querySelector('.run-card__tags') as HTMLElement
    expect(tags.textContent).toContain('改动 2 个文件')
    expect(precedes(body.querySelector('code')!, tags)).toBe(true)
    expect(within(body).getByRole('button', { name: 'a.ts' }).title).toBe('src/a.ts')
    expect(screen.queryByText('最终回复')).toBeNull()
    expect(within(merged).queryByRole('button', { name: '引用' })).toBeNull()
    fireEvent.click(within(body).getByRole('button', { name: '引用回复' }))
    expect(useQuote.getState().quote).toMatchObject({ kind: 'message', id: 'm4' })
    expect(within(tags).getByRole('button', { name: '查看过程' })).toBeTruthy()
    expect(within(merged).getAllByRole('button', { name: '查看过程' })).toHaveLength(1)
  })

  it('names at most two changed files by their base name and sends the rest to the full diff', async () => {
    mockApi({
      messages: [reply({ seq: 2, body: '改了 `src/a.ts`、`src/b.ts` 和 `lib/c.ts`' })],
      runs: [run({ status: 'completed', endedAt: at })],
    })
    renderAt()
    const body = await screen.findByTestId('bot-reply')
    const files = [...body.querySelectorAll('.tl-file')].map((b) => b.textContent)
    expect(files).toEqual(['a.ts', 'b.ts', '+1'])
    fireEvent.click(within(body).getByRole('button', { name: '还有 1 个文件，查看完整改动' }))
    expect(useWorkbench.getState().benches.g1?.tabs).toEqual([
      { kind: 'run', runId: 'r1', view: 'diff', file: null },
    ])
  })

  it('renders bot messages without a run as plain replies', async () => {
    mockApi({ messages: [reply({ seq: 2, body: '独立消息', runId: null })], runs: [] })
    renderAt()
    const r = await screen.findByTestId('bot-reply')
    expect(r.textContent).toContain('独立消息')
    expect(screen.queryByTestId('run-card')).toBeNull()
  })
})

describe('timeline loading', () => {
  it('shows a retry state when the first load fails', async () => {
    let fail = true
    mockApi(() => {
      if (fail) throw new Error('down')
      return { messages: [msg({ seq: 2, body: '你好' })], runs: [] }
    })
    renderAt()
    const retry = await screen.findByRole('button', { name: '重试' })
    expect(screen.getByText('消息加载失败')).toBeTruthy()
    fail = false
    fireEvent.click(retry)
    expect(await screen.findByText('你好')).toBeTruthy()
  })

  it('shows a spinner while loading older pages and a retry row when that fails', async () => {
    let older: (() => void) | null = null
    let fail = true
    mockApi((path) => {
      if (!path.includes('before=')) return { messages: page(100, 50), runs: [] }
      if (fail)
        return new Promise((_, reject) => {
          older = () => reject(new Error('down'))
        })
      return { messages: page(90, 10), runs: [] }
    })
    renderAt()
    await screen.findByText('第 149 条')
    const el = timelineEl()
    el.scrollTop = 0
    fireEvent.scroll(el)
    expect(await screen.findByTestId('older-loading')).toBeTruthy()
    await act(async () => older?.())
    const row = await screen.findByTestId('older-error')
    expect(row.textContent).toContain('加载更早消息失败')
    fail = false
    fireEvent.click(within(row).getByRole('button', { name: '重试' }))
    expect(await screen.findByText('第 90 条')).toBeTruthy()
    expect(screen.queryByTestId('older-error')).toBeNull()
  })
})

describe('scroll position', () => {
  it('counts new items while scrolled up and jumps to the bottom from the pill', async () => {
    mockApi({ messages: [msg({ seq: 2, body: '你好' })], runs: [] })
    renderAt()
    await screen.findByText('你好')
    const el = timelineEl()
    scrollUp(el)
    push({ t: 'message.new', message: msg({ seq: 3, authorId: 'u2', authorName: '李建国', body: '在吗' }) })
    expect(screen.getByRole('button', { name: '1 条新消息' })).toBeTruthy()
    push({ t: 'run.updated', run: run({ triggerMessageId: 'm3' }) })
    fireEvent.click(screen.getByRole('button', { name: '2 条新消息' }))
    expect(el.scrollTop).toBe(2000)
    expect(screen.queryByRole('button', { name: /条新消息/ })).toBeNull()
  })

  it('clears the new-message count only on arriving, and a wheel mid-glide hands the scroll back', async () => {
    mockApi({ messages: [msg({ seq: 2, body: '你好' })], runs: [] })
    renderAt()
    await screen.findByText('你好')
    const el = timelineEl()
    scrollUp(el)
    const other = (seq: number) => msg({ seq, authorId: 'u2', authorName: '李建国', body: `新的 ${seq}` })
    push({ t: 'message.new', message: other(3) })
    const scrollTo = vi.fn()
    el.scrollTo = scrollTo as unknown as typeof el.scrollTo
    fireEvent.click(screen.getByRole('button', { name: '1 条新消息' }))
    expect(scrollTo).toHaveBeenCalledWith({ top: 1600, behavior: 'smooth' })
    expect(screen.queryByRole('button', { name: /条新消息/ })).toBeNull()

    // The user scrolls up mid-way: the glide stops, nothing was read, and a new arrival leaves the view where it is.
    el.scrollTop = 1000
    fireEvent.wheel(el)
    expect(screen.getByRole('button', { name: '1 条新消息' })).toBeTruthy()
    push({ t: 'message.new', message: other(4) })
    expect(el.scrollTop).toBe(1000)
    expect(screen.getByRole('button', { name: '2 条新消息' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '2 条新消息' }))
    el.scrollTop = 1600
    fireEvent.scroll(el)
    expect(screen.queryByRole('button', { name: /条新消息|回到底部/ })).toBeNull()
  })

  it('rolls the new-message count in place on every arrival', async () => {
    mockApi({ messages: [msg({ seq: 2, body: '你好' })], runs: [] })
    renderAt()
    await screen.findByText('你好')
    scrollUp(timelineEl())
    push({ t: 'message.new', message: msg({ seq: 3, authorId: 'u2', authorName: '李建国', body: '在吗' }) })
    const first = document.querySelector('.chat-scroll__count')
    push({ t: 'message.new', message: msg({ seq: 4, authorId: 'u2', authorName: '李建国', body: '人呢' }) })
    const second = document.querySelector('.chat-scroll__count')
    expect(second?.textContent).toBe('2 条新消息')
    expect(second).toBe(first)
    expect(second?.querySelector<HTMLElement>('.ui-roll__digit')?.style.getPropertyValue('--d')).toBe('2')
  })

  it('jumps from a quote to its original message and flashes it', async () => {
    mockApi({
      messages: [
        msg({ seq: 2, body: '先合 v2' }),
        msg({
          seq: 3,
          authorId: 'u2',
          authorName: '李建国',
          body: '同意',
          quote: { kind: 'message', id: 'm2', who: '王磊', text: '先合 v2' },
        }),
      ],
      runs: [],
    })
    renderAt()
    fireEvent.click(await screen.findByRole('button', { name: /引用 王磊/ }))
    const item = document.querySelector('[data-msg-id="m2"]') as HTMLElement
    await waitFor(() => expect(item.className).toContain('tl-item--flash'))
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe(''))
  })

  it('says so when a linked message is not in the loaded history', async () => {
    mockApi({ messages: [msg({ seq: 2, body: '你好' })], runs: [] })
    renderAt('/g/g1?msg=gone')
    await screen.findByText('你好')
    await waitFor(() =>
      expect(useToasts.getState().items.map((t) => t.message)).toContain(
        '没有找到这条消息，它可能在话题里或已太久远',
      ),
    )
  })

  it('does not count thread runs as new items in the main channel', async () => {
    mockApi({ messages: [msg({ seq: 2, body: '你好' })], runs: [] })
    renderAt()
    await screen.findByText('你好')
    scrollUp(timelineEl())
    push({ t: 'run.updated', run: run({ triggerMessageId: 'm2', threadRootId: 'm2' }) })
    expect(screen.queryByRole('button', { name: /条新消息/ })).toBeNull()
  })

  it('offers a jump to the bottom while scrolled up with nothing new', async () => {
    mockApi({ messages: [msg({ seq: 2, body: '你好' })], runs: [] })
    renderAt()
    await screen.findByText('你好')
    const el = timelineEl()
    expect(screen.queryByRole('button', { name: '回到底部' })).toBeNull()
    scrollUp(el)
    fireEvent.click(screen.getByRole('button', { name: '回到底部' }))
    expect(el.scrollTop).toBe(2000)
    expect(screen.queryByRole('button', { name: '回到底部' })).toBeNull()
  })

  it('opens a deep-linked message from an older page, highlights it and drops the param', async () => {
    mockApi((path) =>
      path.includes('before=') ? { messages: page(1, 50), runs: [] } : { messages: page(51, 50), runs: [] },
    )
    renderAt('/g/g1?msg=m7')
    const target = await screen.findByText('第 7 条')
    const item = target.closest('[data-msg-id]') as HTMLElement
    expect(item.dataset.msgId).toBe('m7')
    await waitFor(() => expect(item.className).toContain('tl-item--flash'))
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe(''))
  })
})

describe('task dock', () => {
  const bar = () => screen.queryByTestId('task-dock')
  const rows = () => [...(bar()?.querySelectorAll<HTMLElement>('[data-testid="task-dock-row"]') ?? [])]
  /** Opens a chip's popover and takes one of its actions. */
  const pick = (row: HTMLElement, action: '定位' | '过程') => {
    fireEvent.click(within(row).getByRole('button', { name: /小王的 Claude/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: action }))
  }

  it('lists only live runs above the composer, those waiting on someone first', async () => {
    const started = new Date(Date.now() - 65_000).toISOString()
    mockApi({
      messages: [msg({ seq: 2, body: '@小王的 Claude 看下字段' })],
      runs: [
        run({ id: 'r1', startedAt: started, queuedAt: '2026-09-23T02:21:01.000Z' }),
        run({ id: 'r2', status: 'queued', startedAt: null }),
        run({ id: 'r3', status: 'completed', endedAt: at }),
        run({ id: 'r4', botId: 'b2', status: 'awaiting_answer', queuedAt: '2026-09-23T02:21:03.000Z' }),
        run({ id: 'r5', status: 'awaiting_approval', queuedAt: '2026-09-23T02:21:02.000Z' }),
      ],
    })
    renderAt()
    await waitFor(() => expect(rows()).toHaveLength(4))
    expect(precedes(bar()!, box())).toBe(true)
    expect(bar()!.textContent).toContain('运行中 1')
    expect(rows().map((row) => row.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('排队中'), expect.stringContaining('等待审批')]),
    )
    expect(within(bar()!).getByRole('button', { name: /读取 server\/refund.go/ })).toBeTruthy()
  })

  it('keeps every live run on one line of chips, without folding', async () => {
    mockApi({
      messages: [msg({ seq: 2 })],
      runs: ['r1', 'r2', 'r3', 'r4', 'r5'].map((id) => run({ id })),
    })
    renderAt()
    await waitFor(() => expect(rows()).toHaveLength(5))
    expect(within(bar()!).queryByRole('button', { name: /展开/ })).toBeNull()
  })

  it('opens the run process from 过程', async () => {
    mockApi({ messages: [msg({ seq: 2 })], runs: [run()] })
    renderAt()
    await waitFor(() => expect(rows()).toHaveLength(1))
    pick(rows()[0]!, '过程')
    expect(useWorkbench.getState().benches.g1?.tabs).toEqual([
      { kind: 'run', runId: 'r1', view: 'process', file: null },
    ])
  })

  it('locates a run whose trigger is on an older page', async () => {
    mockApi((path) =>
      path.includes('before=')
        ? { messages: page(1, 50), runs: [] }
        : { messages: page(51, 50), runs: [run({ triggerMessageId: 'm7' })] },
    )
    renderAt()
    await waitFor(() => expect(rows()).toHaveLength(1))
    pick(rows()[0]!, '定位')
    const target = await screen.findByText('第 7 条')
    const item = target.closest('[data-msg-id]') as HTMLElement
    await waitFor(() => expect(item.className).toContain('tl-item--flash'))
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe(''))
    expect(useWorkbench.getState().benches.g1?.tabs ?? []).toEqual([])
  })

  it('locates a run at its reply once the card moved there', async () => {
    mockApi({
      messages: [msg({ seq: 2 }), reply({ seq: 3, body: '先问一下' })],
      runs: [run({ status: 'awaiting_answer' })],
    })
    renderAt()
    await waitFor(() => expect(rows()).toHaveLength(1))
    pick(rows()[0]!, '定位')
    const item = document.querySelector('[data-msg-id="m3"]') as HTMLElement
    await waitFor(() => expect(item.className).toContain('tl-item--flash'))
  })

  it('opens the process when the run cannot be found in the timeline', async () => {
    mockApi({ messages: [msg({ seq: 2 })], runs: [run({ triggerMessageId: 'm999' })] })
    renderAt()
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(screen.queryByText('小王的 Claude 正在处理…')).toBeNull()
    pick(rows()[0]!, '定位')
    await waitFor(() =>
      expect(useWorkbench.getState().benches.g1?.tabs).toEqual([
        { kind: 'run', runId: 'r1', view: 'process', file: null },
      ]),
    )
    expect(screen.getByTestId('loc').textContent).toBe('')
  })

  it('shows queued work while it is live', async () => {
    mockApi({
      messages: [msg({ seq: 2 })],
      runs: [run({ status: 'queued', startedAt: null }), run({ id: 'r2', status: 'completed', endedAt: at })],
    })
    renderAt()
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]!.textContent).toContain('排队中')
  })
})

describe('progress cards in run cards', () => {
  const card = (id: string, runId?: string) => ({
    id,
    botId: 'b1',
    ...(runId && { runId }),
    title: `部署 ${id}`,
    stages: [
      { name: '构建', status: 'done' as const },
      { name: '部署', status: 'running' as const },
    ],
    percent: null,
    detail: null,
    link: null,
    status: 'running' as const,
    updatedAt: at,
  })

  it('shows a progress card inside the card of its run, not on its own; older cards stay in the timeline', async () => {
    mockApi({
      messages: [
        msg({ seq: 2 }),
        msg({ id: 'p1', seq: 3, kind: 'event', authorId: null, body: '进度', progress: card('p1', 'r1') }),
        msg({ id: 'p2', seq: 4, kind: 'event', authorId: null, body: '进度', progress: card('p2') }),
      ],
      runs: [run()],
    })
    renderAt()
    const inRun = await screen.findByTestId('run-progress')
    expect(inRun.closest('[data-testid="run-card"]')).toBeTruthy()
    expect(inRun.textContent).toContain('部署 p1')
    expect(inRun.textContent).toContain('1/2')
    expect(screen.getAllByTestId('progress-card').map((c) => c.textContent)).toEqual([
      expect.stringContaining('部署 p2'),
    ])
    expect(document.querySelector('[data-msg-id="p1"]')).toBeNull()
  })

  const withCard = () => ({
    messages: [
      msg({ seq: 2 }),
      msg({ id: 'p1', seq: 3, kind: 'event', authorId: null, body: '进度', progress: card('p1', 'r1') }),
    ],
    runs: [run()],
  })

  it('共字君 walks the stages instead of the step line: one character per card', async () => {
    mockApi(withCard(), { 'GET /bots': () => [bot({ avatar: 'role-gong' })] })
    renderAt()
    const walker = await screen.findByTestId('progress-walker')
    expect(walker.dataset.stage).toBe('1')
    expect(walker.closest('[data-testid="run-card"]')!.querySelectorAll('.ui-mascot')).toHaveLength(1)
  })

  it('a bot in costume also walks the stages instead of the step line: one character per card', async () => {
    mockApi(withCard())
    renderAt()
    const walker = await screen.findByTestId('progress-walker')
    expect(walker.dataset.stage).toBe('1')
    const cardEl = walker.closest('[data-testid="run-card"]')!
    expect(cardEl.querySelectorAll('.ui-mascot')).toHaveLength(1)
    expect(walker.querySelector<HTMLElement>('.ui-mascot')?.dataset.kind).toBe('steps')
  })
})

describe('read marks and timestamps', () => {
  const reads = (calls: Call[], id = 'g1') =>
    calls.filter((c) => c.path === `/groups/${id}/read`).map((c) => c.body)
  const arrive = (seqs: number[]) => {
    for (const seq of seqs)
      push({
        t: 'message.new',
        message: msg({ seq, id: `m${seq}`, authorId: 'u2', authorName: '李建国', body: `新 ${seq}` }),
      })
  }

  it('marks read on entry, then once for a burst of messages with the highest seq', async () => {
    const calls = mockApi({ messages: [msg({ seq: 2, body: '你好' })], runs: [] })
    renderAt()
    await screen.findByText('你好')
    await waitFor(() => expect(reads(calls)).toEqual([{ seq: 2 }]))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      arrive([3, 4, 5, 6])
      await screen.findByText('新 6')
      expect(reads(calls)).toEqual([{ seq: 2 }])
      await act(() => vi.advanceTimersByTimeAsync(1000))
      expect(reads(calls)).toEqual([{ seq: 2 }, { seq: 6 }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends the pending read at once when switching to another group', async () => {
    const calls = mockApi(
      { messages: [msg({ seq: 2, body: '你好' })], runs: [] },
      {
        'GET /groups': () => [group(), group({ id: 'g2', name: '另一个群' })],
        'GET /groups/g2/timeline': () => ({ messages: [], runs: [] }),
        'POST /groups/g2/read': () => group({ id: 'g2', name: '另一个群' }),
      },
    )
    renderAt()
    await screen.findByText('你好')
    await waitFor(() => expect(reads(calls)).toEqual([{ seq: 2 }]))
    arrive([3, 4])
    await screen.findByText('新 4')
    expect(reads(calls)).toEqual([{ seq: 2 }])
    const nav = screen.getByRole('navigation', { name: '会话列表' })
    fireEvent.click(within(nav).getByRole('link', { name: /另一个群/ }))
    expect(reads(calls)).toEqual([{ seq: 2 }, { seq: 4 }])
  })

  it('sends the pending read at once when the tab is hidden', async () => {
    const calls = mockApi({ messages: [msg({ seq: 2, body: '你好' })], runs: [] })
    renderAt()
    await screen.findByText('你好')
    await waitFor(() => expect(reads(calls)).toEqual([{ seq: 2 }]))
    arrive([3])
    await screen.findByText('新 3')
    hidden = true
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(reads(calls)).toEqual([{ seq: 2 }, { seq: 3 }])
  })

  it('does not mark read while the tab is hidden and flushes when it becomes visible', async () => {
    hidden = true
    const calls = mockApi({ messages: [msg({ seq: 2, body: '你好' })], runs: [] })
    renderAt()
    await screen.findByText('你好')
    expect(calls.some((c) => c.path === '/groups/g1/read')).toBe(false)
    hidden = false
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/groups/g1/read').map((c) => c.body)).toEqual([{ seq: 2 }]),
    )
  })

  it('separates days and shows the full time on hover', async () => {
    const now = new Date()
    const yesterday = new Date(now.getTime() - 86_400_000)
    const old = new Date(2026, 2, 5, 9, 30)
    mockApi({
      messages: [
        msg({ seq: 1, body: '很早', createdAt: old.toISOString() }),
        msg({ seq: 2, body: '昨天的', createdAt: yesterday.toISOString() }),
        msg({ seq: 3, body: '今天的', createdAt: now.toISOString() }),
        msg({ seq: 4, body: '又一条', createdAt: now.toISOString() }),
      ],
      runs: [],
    })
    renderAt()
    await screen.findByText('今天的')
    expect([...document.querySelectorAll('.pn-notice--date')].map((d) => d.textContent)).toEqual([
      '3月5日',
      '昨天',
      '今天',
    ])
    const time = document.querySelector(`time[datetime="${old.toISOString()}"]`) as HTMLElement
    expect(time.title).toBe('2026-03-05 09:30')
  })
})

describe('chat header', () => {
  it('labels member and bot counts on the members button; the subtitle is the repo without a topic', async () => {
    mockApi({ messages: [], runs: [] })
    renderAt()
    const members = await screen.findByRole('button', { name: '群成员：2 人，2 个 Bot' })
    expect(members.textContent).toContain('2')
    expect(document.querySelector('.pn-chathead__sub')?.textContent).not.toContain('2 人')
  })
})

describe('empty group', () => {
  it('asks to add a bot when the group has none', async () => {
    mockApi({ messages: [], runs: [] }, { 'GET /groups': () => [group({ botIds: [] })] })
    renderAt()
    expect(await screen.findByText('群里还没有 Bot，先添加一个进来再 @ 它开始工作。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '添加 Bot' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it('keeps the @ hint once the group has bots', async () => {
    mockApi({ messages: [], runs: [] })
    renderAt()
    await screen.findByText('还没有消息')
    expect(screen.queryByRole('button', { name: '添加 Bot' })).toBeNull()
  })
})

describe('composer', () => {
  it('only sends real content', async () => {
    mockApi({ messages: [], runs: [] })
    renderAt()
    await screen.findByText('还没有消息')
    // The hint shows only once there is something to send without an @.
    expect(screen.queryByText(/未 @ 的消息不会触发 Bot/)).toBeNull()
    for (const v of ['  ', '@', ' / ']) {
      fireEvent.change(box(), { target: { value: v } })
      expect(sendButton().disabled).toBe(true)
    }
    fireEvent.change(box(), { target: { value: '背景' } })
    expect(screen.getByText('未 @ 的消息不会触发 Bot，会作为背景补充给下一次任务')).toBeTruthy()
    // @所有人 addresses members only: say so instead of "未 @".
    fireEvent.change(box(), { target: { value: '@所有人 看下' } })
    expect(screen.queryByText(/未 @ 的消息不会触发 Bot/)).toBeNull()
    expect(screen.getByText('@所有人 只通知成员，不会触发 Bot')).toBeTruthy()
    // A mention replaces the hint with the bot's model picker.
    fireEvent.change(box(), { target: { value: '@小王的 Claude' } })
    expect(sendButton().disabled).toBe(false)
    expect(screen.getByRole('button', { name: '小王的 Claude 的模型与推理强度' })).toBeTruthy()
    expect(screen.queryByText(/未 @ 的消息不会触发 Bot/)).toBeNull()
    fireEvent.change(box(), { target: { value: '' } })
    expect(screen.queryByText(/未 @ 的消息不会触发 Bot/)).toBeNull()
  })

  it('grows with its content', async () => {
    mockApi({ messages: [], runs: [] })
    renderAt()
    await screen.findByText('还没有消息')
    Object.defineProperty(box(), 'scrollHeight', { configurable: true, value: 120 })
    fireEvent.change(box(), { target: { value: 'a\nb\nc\nd' } })
    expect(box().style.height).toBe('120px')
    expect(box().style.overflowY).toBe('hidden')
  })

  it('caps its growth and scrolls beyond the cap', async () => {
    mockApi({ messages: [], runs: [] })
    renderAt()
    await screen.findByText('还没有消息')
    Object.defineProperty(box(), 'scrollHeight', { configurable: true, value: 2000 })
    fireEvent.change(box(), { target: { value: 'long\n'.repeat(100) } })
    expect(box().style.height).toBe('240px')
    expect(box().style.overflowY).toBe('auto')
  })

  it('shows quote and attachment chips inside the input block, above the text', async () => {
    mockApi({ messages: [], runs: [] })
    renderAt()
    await screen.findByText('还没有消息')
    act(() =>
      useQuote.getState().set({ kind: 'message', id: 'm1', who: '李建国', text: '看下字段', groupId: 'g1' }),
    )
    fireEvent.paste(box(), { clipboardData: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] } })
    const block = document.querySelector('.pn-composer') as HTMLElement
    const chips = within(block).getByTestId('composer-chips')
    expect(within(chips).getByText('引用 李建国')).toBeTruthy()
    expect(within(chips).getByText('引用内容一起发送')).toBeTruthy()
    expect(within(chips).queryByRole('button', { name: /^@/ })).toBeNull()
    expect(await within(chips).findByText('shot.png')).toBeTruthy()
    expect(precedes(chips, box())).toBe(true)
    expect(precedes(box(), within(block).getByRole('button', { name: '发送' }))).toBe(true)
  })

  it('shows the send state and replays the sent animation after each send', async () => {
    mockApi({ messages: [], runs: [] }, { 'POST /groups/g1/messages': () => msg({ seq: 9, body: '你好' }) })
    renderAt()
    await screen.findByText('还没有消息')
    expect(sendButton().dataset.state).toBe('idle')
    fireEvent.change(box(), { target: { value: '你好' } })
    expect(sendButton().dataset.state).toBe('ready')
    expect(sendButton().dataset.sent).toBe('0')
    fireEvent.click(sendButton())
    await waitFor(() => expect(sendButton().dataset.sent).toBe('1'))
    expect(sendButton().dataset.state).toBe('idle')
  })

  it('adds pasted and dropped files to the uploads', async () => {
    mockApi({ messages: [], runs: [] })
    renderAt()
    await screen.findByText('还没有消息')
    fireEvent.paste(box(), { clipboardData: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] } })
    expect(await screen.findByText('shot.png')).toBeTruthy()
    const drop = document.querySelector('.pn-composer') as HTMLElement
    fireEvent.drop(drop, {
      dataTransfer: { files: [new File(['x'], 'ci.log', { type: 'text/plain' })], types: ['Files'] },
    })
    expect(await screen.findByText('ci.log')).toBeTruthy()
    expect(uploadFile).toHaveBeenCalledTimes(2)
  })

  it('keeps a draft per group and clears it on send', async () => {
    mockApi({ messages: [], runs: [] }, { 'POST /groups/g1/messages': () => msg({ seq: 9, body: '草稿' }) })
    const view = renderAt()
    await screen.findByText('还没有消息')
    fireEvent.change(box(), { target: { value: '草稿' } })
    view.unmount()
    renderAt()
    await screen.findByText('还没有消息')
    expect(box().value).toBe('草稿')
    fireEvent.click(sendButton())
    await waitFor(() => expect(box().value).toBe(''))
    // Persisted in a passive effect, which can run after the commit that cleared the box.
    await waitFor(() => expect(sessionStorage.getItem('gonggong:draft:g1')).toBeNull())
  })

  it('drops the draft once the message is queued, before the send completes', async () => {
    let reply: (m: MessageDto) => void = () => {}
    mockApi(
      { messages: [], runs: [] },
      { 'POST /groups/g1/messages': () => new Promise<MessageDto>((r) => (reply = r)) },
    )
    const view = renderAt()
    await screen.findByText('还没有消息')
    fireEvent.change(box(), { target: { value: '草稿' } })
    fireEvent.click(sendButton())
    expect(await screen.findByTestId('pending-message')).toBeTruthy()
    expect(sessionStorage.getItem('gonggong:draft:g1')).toBeNull()
    view.unmount()
    await act(async () => reply(msg({ seq: 9, body: '草稿' })))
    expect(sessionStorage.getItem('gonggong:draft:g1')).toBeNull()
  })

  it('ignores Enter while an IME composition is active or just ended', async () => {
    const calls = mockApi(
      { messages: [], runs: [] },
      { 'POST /groups/g1/messages': () => msg({ seq: 9, body: '你好' }) },
    )
    renderAt()
    await screen.findByText('还没有消息')
    fireEvent.change(box(), { target: { value: '你好' } })
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(box(), { key: 'Enter', keyCode: 229 })
    fireEvent.compositionStart(box())
    fireEvent.compositionEnd(box())
    fireEvent.keyDown(box(), { key: 'Enter' })
    await new Promise((r) => setTimeout(r, 0))
    expect(calls.some((c) => c.path === '/groups/g1/messages')).toBe(false)
    fireEvent.keyDown(box(), { key: 'Enter' })
    await waitFor(() => expect(calls.some((c) => c.path === '/groups/g1/messages')).toBe(true))
  })

  it('shows bot status in @ candidates and exposes combobox semantics', async () => {
    mockApi({ messages: [], runs: [] })
    renderAt()
    await screen.findByText('还没有消息')
    const input = screen.getByRole('combobox')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    fireEvent.change(input, { target: { value: '@', selectionStart: 1 } })
    const list = screen.getByRole('listbox', { name: '@ 候选' })
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(input.getAttribute('aria-controls')).toBe(list.id)
    const options = within(list).getAllByRole('option')
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]!.id)
    expect(options[0]!.tabIndex).toBe(-1)
    expect(within(list).getByRole('option', { name: /小王的 Claude/ }).textContent).toContain('在线')
    expect(within(list).getByRole('option', { name: /老李的 Codex/ }).textContent).toContain('离线')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input.getAttribute('aria-activedescendant')).toBe(options[1]!.id)
  })

  it('highlights picked Bots and members in the input', async () => {
    mockApi({ messages: [], runs: [] })
    renderAt()
    await screen.findByText('还没有消息')
    fireEvent.change(box(), { target: { value: '@小王的 Claude 看下 @nobody', selectionStart: 0 } })
    const marks = document.querySelectorAll('.pn-composer__mirror .pn-mention')
    expect([...marks].map((m) => m.textContent)).toEqual(['@小王的 Claude'])
  })

  it('inserts @ at the caret from the @ tool and opens the candidates', async () => {
    mockApi({ messages: [], runs: [] })
    renderAt()
    await screen.findByText('还没有消息')
    fireEvent.change(box(), { target: { value: '看下字段' } })
    box().focus()
    box().setSelectionRange(2, 2)
    fireEvent.click(screen.getByRole('button', { name: '@ 提及' }))
    expect(box().value).toBe('看下 @字段')
    expect(screen.getByRole('listbox', { name: '@ 候选' })).toBeTruthy()
  })
})

describe('markdown code blocks', () => {
  it('renders fenced code as a Pane CodeBlock, coloured by language, scrolling inside its cap, and reports copy failures', async () => {
    const code = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')
    render(<Markdown text={`\`\`\`ts\n${code}\n\`\`\``} />)
    const block = document.querySelector('.pn-code') as HTMLElement
    expect(within(block).getByText('ts')).toBeTruthy()
    const pre = block.querySelector('pre') as HTMLElement
    expect(pre.textContent).toBe(code)
    expect(pre.tabIndex).toBe(0)
    await waitFor(() => expect(pre.querySelector('.hl')).toBeTruthy())
    expect(pre.textContent).toBe(code)

    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('denied')) } })
    fireEvent.click(screen.getByRole('button', { name: '复制' }))
    await waitFor(() => expect(useToasts.getState().items.map((t) => t.message)).toContain('复制失败'))
  })

  it('keeps inline code in the text', () => {
    render(<Markdown text={'run `pnpm test` now'} />)
    expect(document.querySelector('.pn-code')).toBeNull()
    expect(screen.getByText('pnpm test').tagName).toBe('CODE')
  })
})

describe('未读体验 (plan 未读与通知)', () => {
  const theirs = (seq: number) => msg({ seq, authorId: 'u2', authorName: '李建国', body: `第 ${seq} 条` })
  const reads = (calls: Call[]) => calls.filter((c) => c.path === '/groups/g1/read').map((c) => c.body)
  const arrive = (seq: number) => push({ t: 'message.new', message: theirs(seq) })
  const msgRow = (body: string) => screen.getByText(body).closest('[data-msg-id]') as HTMLElement

  it('does not mark arrivals read while scrolled up, and does once back at the end', async () => {
    const calls = mockApi({ messages: [theirs(1), theirs(2)], runs: [] })
    renderAt()
    await screen.findByText('第 2 条')
    await waitFor(() => expect(reads(calls)).toEqual([{ seq: 2 }]))
    scrollUp(timelineEl())
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      arrive(3)
      await screen.findByText('第 3 条')
      await act(() => vi.advanceTimersByTimeAsync(1500))
      expect(reads(calls)).toEqual([{ seq: 2 }])
      fireEvent.click(screen.getByRole('button', { name: /1 条新消息/ }))
      await act(() => vi.advanceTimersByTimeAsync(1500))
      expect(reads(calls)).toEqual([{ seq: 2 }, { seq: 3 }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('从这里标为未读 moves the divider, bare Esc protects the manual anchor with a toast action, and confirming clears it', async () => {
    const calls = mockApi(
      { messages: [theirs(1), theirs(2), theirs(3)], runs: [] },
      { 'PUT /groups/g1/unread': () => group({ unread: 2 }) },
    )
    renderAt()
    await screen.findByText('第 3 条')
    await waitFor(() => expect(reads(calls)).toEqual([{ seq: 3 }]))
    fireEvent.contextMenu(screen.getByText('第 2 条'))
    fireEvent.click(await screen.findByRole('menuitem', { name: '从这里标为未读' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT' && c.path === '/groups/g1/unread')?.body).toEqual({
        seq: 2,
      }),
    )
    const divider = screen.getByText('以下为新消息')
    expect(precedes(divider, msgRow('第 2 条'))).toBe(true)
    expect(precedes(msgRow('第 1 条'), divider)).toBe(true)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      arrive(4)
      await screen.findByText('第 4 条')
      await act(() => vi.advanceTimersByTimeAsync(1500))
      expect(reads(calls)).toEqual([{ seq: 3 }])
    } finally {
      vi.useRealTimers()
    }
    // Bare Esc must NOT wipe the manual unread mark; it shows a toast with 全部标为已读 action.
    act(() => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(reads(calls)).toEqual([{ seq: 3 }])
    const toastMsg = await screen.findByText('已保留你手动标记的未读位置')
    const toastRow = toastMsg.closest('.ui-toast') as HTMLElement
    fireEvent.click(within(toastRow).getByRole('button', { name: '全部标为已读' }))
    await waitFor(() => expect(reads(calls)).toContainEqual({}))
  })

  it('offers an inline 全部标为已读 button on the unread divider to clear a manual anchor in one click', async () => {
    const calls = mockApi(
      { messages: [theirs(1), theirs(2), theirs(3)], runs: [] },
      { 'PUT /groups/g1/unread': () => group({ unread: 2 }) },
    )
    renderAt()
    await screen.findByText('第 3 条')
    await waitFor(() => expect(reads(calls)).toEqual([{ seq: 3 }]))
    fireEvent.contextMenu(screen.getByText('第 2 条'))
    fireEvent.click(await screen.findByRole('menuitem', { name: '从这里标为未读' }))
    await waitFor(() => expect(screen.getByText('以下为新消息')).toBeTruthy())
    const divider = screen.getByText('以下为新消息').closest('.pn-notice--unread') as HTMLElement
    fireEvent.click(within(divider).getByRole('button', { name: '全部标为已读' }))
    await waitFor(() => expect(reads(calls)).toContainEqual({}))
    expect(screen.queryByText('以下为新消息')).toBeNull()
  })

  it('bare Esc clears ordinary unread immediately and skips redundant /read when already read', async () => {
    const calls = mockApi(
      { messages: [theirs(1), theirs(2)], runs: [] },
      { 'GET /groups': () => [group({ unread: 2 })] },
    )
    const { unmount } = renderAt()
    await screen.findByText('第 2 条')
    act(() => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    await waitFor(() => expect(reads(calls)).toContainEqual({}))
    expect(screen.queryByText('已保留你手动标记的未读位置')).toBeNull()
    unmount()

    // Already read (unread: 0, all seen): bare Esc does not send a redundant POST /read {}.
    const calls2 = mockApi({ messages: [theirs(1)], runs: [] })
    renderAt()
    await screen.findByText('第 1 条')
    await waitFor(() => expect(reads(calls2)).toEqual([{ seq: 1 }]))
    act(() => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(reads(calls2)).toEqual([{ seq: 1 }])
  })

  it('Esc leaves a draft alone', async () => {
    const calls = mockApi({ messages: [theirs(1)], runs: [] })
    renderAt()
    await screen.findByText('第 1 条')
    await waitFor(() => expect(reads(calls)).toEqual([{ seq: 1 }]))
    fireEvent.change(box(), { target: { value: '还没写完' } })
    box().focus()
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(reads(calls)).toEqual([{ seq: 1 }])
  })

  it('Shift+Esc marks every group read after confirming (primary variant, busy lock, error kept, toast done)', async () => {
    useWorkspace.setState({ notifCount: 0 })
    useThreadUnread.setState({ unread: 0, mentioned: 0, groups: {} })
    let rejectReadAll!: () => void
    let resolveReadAll!: () => void
    let attempt = 0
    const calls = mockApi(
      { messages: [theirs(1)], runs: [] },
      {
        'GET /groups': () => [group({ unread: 2 })],
        'POST /groups/read-all': () => {
          attempt += 1
          if (attempt === 1) {
            return new Promise<null>((_, rej) => {
              rejectReadAll = () => rej(new Error('网络超时'))
            })
          }
          return new Promise<null>((res) => {
            resolveReadAll = () => res(null)
          })
        },
      },
    )
    renderAt()
    await screen.findByText('第 1 条')
    act(() => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', shiftKey: true }))
    })
    const dlg = await screen.findByRole('alertdialog', { name: '要全部标为已读吗？' })
    const confirmBtn = within(dlg).getByRole('button', { name: '全部标为已读' }) as HTMLButtonElement
    const cancelBtn = within(dlg).getByRole('button', { name: '取消' }) as HTMLButtonElement
    expect(confirmBtn.className).toContain('ui-btn--primary')
    expect(confirmBtn.className).not.toContain('ui-btn--destructive')

    // First attempt fails: busy locks while in flight, failure stays in dialog.
    fireEvent.click(confirmBtn)
    await waitFor(() => expect(confirmBtn.getAttribute('aria-busy')).toBe('true'))
    expect(cancelBtn.disabled).toBe(true)
    fireEvent.click(confirmBtn)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(calls.filter((c) => c.path === '/groups/read-all')).toHaveLength(1)

    await act(async () => rejectReadAll())
    await within(dlg).findByRole('alert')
    expect(screen.getByRole('alertdialog', { name: '要全部标为已读吗？' })).toBeTruthy()

    // Second attempt succeeds: closes dialog and toasts 已全部标为已读.
    fireEvent.click(confirmBtn)
    await act(async () => resolveReadAll())
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(useToasts.getState().items.some((i) => i.message === '已全部标为已读')).toBe(true)
  })

  it('Shift+Esc does nothing when groups, notifications, and threads all have zero unreads', async () => {
    useWorkspace.setState({ notifCount: 0 })
    useThreadUnread.setState({ unread: 0, mentioned: 0, groups: {} })
    const calls = mockApi({ messages: [theirs(1)], runs: [] }, { 'POST /groups/read-all': () => null })
    renderAt()
    await screen.findByText('第 1 条')
    act(() => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', shiftKey: true }))
    })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(calls.some((c) => c.path === '/groups/read-all')).toBe(false)
  })

  it('Sidebar uses 要离开「{name}」吗？ and hides 全部已读 when unreadGroups is empty', async () => {
    useWorkspace.setState({ notifCount: 0 })
    useThreadUnread.setState({ unread: 0, mentioned: 0, groups: {} })
    useActivityMode.setState({ onlyUnread: true })
    const g = group({
      unread: 0,
      members: [
        { userId: 'u1', name: '王磊', avatar: null, isAdmin: true },
        { userId: 'u2', name: '李建国', avatar: null, isAdmin: true },
      ],
    })
    const { container } = render(
      <MemoryRouter initialEntries={['/g/g1']}>
        <Sidebar embedded groups={[g]} bots={[]} machines={[]} />
      </MemoryRouter>,
    )
    expect(container.querySelector('.sidebar__unreadbar')).toBeNull()
    expect(screen.queryByRole('button', { name: '全部已读' })).toBeNull()

    const link = screen.getByTestId('group-item-g1')
    fireEvent.contextMenu(link)
    fireEvent.click(await screen.findByRole('menuitem', { name: '离开频道' }))
    expect(await screen.findByRole('alertdialog', { name: '要离开「退款 v2 迁移」吗？' })).toBeTruthy()
  })

  it('pages back on entry until the first unread message is loaded', async () => {
    const span = (from: number, n: number) => Array.from({ length: n }, (_, i) => theirs(from + i))
    const calls = mockApi(
      (path) => ({ messages: path.includes('before=11') ? span(1, 10) : span(11, 50), runs: [] }),
      { 'GET /groups': () => [group({ unread: 60, lastSeq: 60 })] },
    )
    renderAt()
    await screen.findByText('第 1 条')
    expect(calls.some((c) => c.path.includes('before=11'))).toBe(true)
    expect(precedes(await screen.findByText('以下为新消息'), msgRow('第 1 条'))).toBe(true)
  })
})
