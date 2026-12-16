import type { BotDto, GroupDto, MachineDto, MessageDto, ThreadDto, UserDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import { loadMemory } from '../src/features/home/memory'

const me = { id: 'u1', account: 'wanglei', name: '王磊', role: 'member' } as UserDto
const bot = (o: Partial<BotDto>) =>
  ({
    id: 'b1',
    name: '小王的 Claude',
    ownerId: 'u1',
    agentKind: 'claude',
    avatar: 'role-no',
    followAgent: true,
    avatarUrl: null,
    machineId: 'mc1',
    machineName: 'wanglei-mbp',
    binding: 'bound',
    presence: 'online',
    sharedWith: [],
    catalog: null,
    ...o,
  }) as BotDto
const group = (o: Partial<GroupDto>) =>
  ({
    id: 'g1',
    teamId: 't1',
    name: '退款',
    kind: 'group',
    members: [{ userId: 'u1', name: '王磊', avatar: null, isAdmin: true }],
    botIds: ['b1'],
    unread: 0,
    lastSeq: 0,
    last: '',
    liveRunIds: [],
    liveRuns: [],
    ...o,
  }) as GroupDto
const msg = (o: Partial<MessageDto>) =>
  ({
    id: 'm9',
    seq: 9,
    groupId: 'g1',
    kind: 'user',
    authorId: 'u1',
    authorName: '王磊',
    body: '',
    mentions: [],
    runId: null,
    createdAt: '2026-12-01T02:00:00.000Z',
    attachments: [],
    quote: null,
    ...o,
  }) as MessageDto

class FakeSocket {
  close() {}
}

type Call = { method: string; path: string; body: Record<string, unknown> | undefined }
function mockApi(routes: Record<string, (body: Record<string, unknown> | undefined) => unknown>) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^\/api/, '')
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method, path, body })
      const handler = routes[`${method} ${path.split('?')[0]}`]
      if (!handler) return new Response(JSON.stringify({ error: 'not_found', message: '' }), { status: 404 })
      return new Response(JSON.stringify(await handler(body)))
    }),
  )
  return calls
}

function Where() {
  const l = useLocation()
  return <span data-testid="where">{l.pathname + l.search}</span>
}
const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Where />
    </MemoryRouter>,
  )

const routes = (
  groups: GroupDto[],
  bots: BotDto[],
  extra: Record<string, (b?: unknown) => unknown> = {},
) => ({
  'GET /groups': () => groups,
  'GET /bots': () => bots,
  'GET /machines': () => [],
  'GET /users': () => [],
  'GET /notifications/unread': () => ({ n: 0 }),
  ...extra,
})

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  vi.stubGlobal('WebSocket', FakeSocket)
  Element.prototype.scrollIntoView = vi.fn()
  useSession.setState({ user: me, status: 'ready', tenancy: null })
  useWorkspace.setState({ groups: [], bots: [], machines: [], activeGroupId: null, loaded: false })
  localStorage.clear()
  sessionStorage.clear()
})
afterEach(() => vi.unstubAllGlobals())

describe('主页', () => {
  it('stages only explicitly addressed bots, reuses members and restores the default on clear', async () => {
    const others = ['codex', 'gemini', 'qwen', 'copilot'].map((agentKind, i) =>
      bot({
        id: `m${i}`,
        agentKind: agentKind as BotDto['agentKind'],
        name: ['Codex', 'Gemini CLI', 'Qwen Code', 'GitHub Copilot'][i]!,
      }),
    )
    const bots = [bot({}), ...others]
    mockApi(routes([group({ botIds: bots.map((b) => b.id) })], bots))
    renderAt('/')
    const box = await screen.findByPlaceholderText('输入任务，发给 @小王的 Claude')
    const set = (value: string) => fireEvent.change(box, { target: { value } })
    set('@Codex ')
    const codex = screen.getByTestId('mention-cast').querySelector('[data-bot="m0"] canvas')
    expect(codex).toBeTruthy()
    set('@Codex @Gemini CLI @Qwen Code @GitHub Copilot @Codex ')
    const stage = screen.getByTestId('mention-cast')
    expect(stage.querySelectorAll('[data-bot]')).toHaveLength(4)
    expect(stage.querySelector('[data-bot="m0"] canvas')).toBe(codex)
    expect(screen.queryByTestId('composer-perch')).toBeNull()
    expect(within(screen.getByTestId('home')).getByRole('heading').textContent).toContain('4')
    fireEvent.pointerOver(box)
    expect(stage.getAttribute('data-docked')).toBe('true')
    set('')
    expect(screen.queryByTestId('mention-cast')).toBeNull()
    expect(
      screen.getByTestId('home').querySelector('.home-companion canvas')?.getAttribute('data-kind'),
    ).toBe('claude')
  })

  it('sends a task to the chat’s bot without an @, in a thread of its own that opens in place', async () => {
    const sent = msg({ body: '@小王的 Claude 查下报错', mentions: ['b1'] })
    const thread: ThreadDto = {
      root: sent,
      replies: [],
      runs: [],
      state: { rootId: 'm9', groupId: 'g1', following: true, lastReadSeq: 9, unread: 0, mentioned: false },
    }
    const calls = mockApi(
      routes([group({})], [bot({})], {
        'POST /groups/g1/messages': () => sent,
        'GET /messages/m9/thread': () => thread,
      }),
    )
    renderAt('/')
    expect(await screen.findByRole('heading', { name: '在 退款 里让 小王的 Claude 做什么？' })).toBeTruthy()
    const home = screen.getByTestId('home')
    expect(home.querySelector('.home-companion canvas')?.getAttribute('data-kind')).toBe('claude')
    expect(within(home).queryByRole('button', { name: '本地工作' })).toBeNull()
    expect(screen.queryByTestId('composer-perch')).toBeNull()
    const box = screen.getByPlaceholderText('输入任务，发给 @小王的 Claude') as HTMLTextAreaElement
    const actor = home.querySelector('.home-companion canvas')!
    fireEvent.pointerOver(box)
    expect(actor.getAttribute('data-action')).toBe('perch')
    fireEvent.pointerOut(box, { relatedTarget: home })
    expect(actor.getAttribute('data-action')).toBe('idle')
    fireEvent.change(box, { target: { value: '查下报错' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/groups/g1/messages')?.body).toMatchObject({
        body: '@小王的 Claude 查下报错',
        replyInThread: true,
      }),
    )
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/?g=g1&t=m9'))
    const focus = await screen.findByTestId('home-focus')
    // Opened from here: it rises into place.
    expect(focus.dataset.arrived).toBe('true')
    expect(within(focus).getByRole('button', { name: '新对话' })).toBeTruthy()
    expect(within(focus).getByRole('button', { name: /在群里查看/ })).toBeTruthy()
    expect(loadMemory('u1')).toMatchObject({
      groupId: 'g1',
      bot: { id: 'b1', pinned: false },
      recent: [{ groupId: 'g1', rootId: 'm9', title: '查下报错' }],
    })

    fireEvent.click(within(focus).getByRole('button', { name: '新对话' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/'))
    expect(await screen.findByRole('button', { name: /查下报错/ })).toBeTruthy()
  })

  it('posts to the main chat and opens it when 话题 is off', async () => {
    const sent = msg({ body: '@小王的 Claude 跑一下', mentions: ['b1'] })
    const calls = mockApi(
      routes([group({})], [bot({})], {
        'POST /groups/g1/messages': () => sent,
        'GET /groups/g1/timeline': () => ({ messages: [], runs: [], hasMore: false }),
      }),
    )
    renderAt('/')
    fireEvent.click(await screen.findByRole('button', { name: /话题/ }))
    expect(screen.getByRole('button', { name: /群主线/ }).getAttribute('aria-pressed')).toBe('false')
    const box = screen.getByPlaceholderText('输入任务，发给 @小王的 Claude') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '跑一下' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/g/g1'))
    expect(calls.find((c) => c.path === '/groups/g1/messages')?.body?.replyInThread).toBeUndefined()
  })

  it('without any chat, makes the DM with my bot once I click in, then the full composer takes over', async () => {
    const dm = group({ id: 'd1', kind: 'dm', name: '小王的 Claude' })
    const sent = msg({ id: 'm1', groupId: 'd1', body: '你好' })
    const calls = mockApi(
      routes([], [bot({})], {
        'POST /groups': () => dm,
        'POST /groups/d1/messages': () => sent,
        'GET /groups/d1/timeline': () => ({ messages: [], runs: [], hasMore: false }),
        'GET /messages/m1/thread': () => ({
          root: sent,
          replies: [],
          runs: [],
          state: {
            rootId: 'm1',
            groupId: 'd1',
            following: true,
            lastReadSeq: 1,
            unread: 0,
            mentioned: false,
          },
        }),
      }),
    )
    renderAt('/')
    expect(await screen.findByRole('heading', { name: '今天让 小王的 Claude 做什么？' })).toBeTruthy()
    // Visiting makes nothing.
    expect(calls.some((c) => c.method === 'POST' && c.path === '/groups')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '输入任务，发给 @小王的 Claude' }))
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path === '/groups')?.body).toMatchObject({
        kind: 'dm',
        botIds: ['b1'],
      }),
    )
    // The real composer, with its tools.
    const box = await screen.findByRole('combobox')
    expect(screen.getByRole('button', { name: '附件' })).toBeTruthy()
    fireEvent.change(box, { target: { value: '你好' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/?g=d1&t=m1'))
    expect(calls.find((c) => c.path === '/groups/d1/messages')?.body).toMatchObject({
      body: '你好',
      replyInThread: true,
    })
  })

  it('picks a chat from a searchable list that stays one height, however many chats', async () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      group({ id: `many${i}`, name: `需求群 ${i}`, botIds: ['b1'] }),
    )
    mockApi(
      routes([group({}), ...many, group({ id: 'gx', name: '麓客+服务监控告警', botIds: ['b1'] })], [bot({})]),
    )
    renderAt('/')
    fireEvent.click(await screen.findByRole('button', { name: '选择会话' }))
    const list = await screen.findByRole('listbox', { name: '选择会话' })
    expect(within(list).getAllByRole('option')).toHaveLength(32)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '麓客' } })
    expect(
      within(list)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([expect.stringContaining('# 麓客+服务监控告警')])
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' })
    expect(
      await screen.findByRole('heading', { name: '在 麓客+服务监控告警 里让 小王的 Claude 做什么？' }),
    ).toBeTruthy()
    expect(loadMemory('u1').groupId).toBe('gx')
  })
  it('plays its entrance once a visit; back from a thread or on a new target it only fades', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const sent = msg({ body: '@小王的 Claude 查下报错', mentions: ['b1'] })
    mockApi(
      routes([group({}), group({ id: 'g2', name: '发版' })], [bot({})], {
        'POST /groups/g1/messages': () => sent,
        'GET /messages/m9/thread': () => ({
          root: sent,
          replies: [],
          runs: [],
          state: {
            rootId: 'm9',
            groupId: 'g1',
            following: true,
            lastReadSeq: 9,
            unread: 0,
            mentioned: false,
          },
        }),
      }),
    )
    renderAt('/')
    const first = await screen.findByRole('heading', { name: '在 退款 里让 小王的 Claude 做什么？' })
    expect(screen.getByTestId('home').dataset.settled).toBeUndefined()
    expect(first.classList.contains('ui-fade-swap')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: '选择会话' }))
    fireEvent.click(await screen.findByRole('option', { name: /发版/ }))
    const swapped = await screen.findByRole('heading', { name: '在 发版 里让 小王的 Claude 做什么？' })
    expect(swapped.classList.contains('ui-fade-swap')).toBe(true)

    // Past the entrance: a later visit (here, 新对话 from a thread) finds everything already in place.
    vi.advanceTimersByTime(5000)
    fireEvent.click(screen.getByRole('button', { name: '选择会话' }))
    fireEvent.click(await screen.findByRole('option', { name: /退款/ }))
    const box = screen.getByPlaceholderText('输入任务，发给 @小王的 Claude') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '查下报错' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.click(within(await screen.findByTestId('home-focus')).getByRole('button', { name: '新对话' }))
    const back = await screen.findByTestId('home')
    expect(back.dataset.settled).toBe('true')
    // The page fades in as one; the title does not swap on its own.
    expect(
      screen
        .getByRole('heading', { name: '在 退款 里让 小王的 Claude 做什么？' })
        .classList.contains('ui-fade-swap'),
    ).toBe(false)
    vi.useRealTimers()
  })
  it('animates only what changes here: a thread opened by its link fades in, a new default star pops', async () => {
    const root = msg({ body: '@小王的 Claude 查下报错', mentions: ['b1'] })
    mockApi(
      routes([group({})], [bot({})], {
        'GET /messages/m9/thread': () => ({
          root,
          replies: [],
          runs: [],
          state: {
            rootId: 'm9',
            groupId: 'g1',
            following: true,
            lastReadSeq: 9,
            unread: 0,
            mentioned: false,
          },
        }),
      }),
    )
    renderAt('/?g=g1&t=m9')
    expect((await screen.findByTestId('home-focus')).dataset.arrived).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: '新对话' }))
    const shelf = await screen.findByTestId('home-shelf')
    expect(within(shelf).getByRole('button', { name: /话题/ }).querySelector('.ui-fade-swap')).toBeNull()
    fireEvent.click(within(shelf).getByRole('button', { name: '选择 Bot' }))
    fireEvent.click(await screen.findByRole('button', { name: '设为默认 Agent' }))
    expect(shelf.querySelector('.home-shelf__pin')?.classList.contains('ui-pop-in')).toBe(true)
    fireEvent.click(within(shelf).getByRole('button', { name: /话题/ }))
    expect(
      within(shelf)
        .getByRole('button', { name: /群主线/ })
        .querySelector('.ui-fade-swap'),
    ).toBeTruthy()
  })

  it('ignores IME composing Enter and Arrow keys inside home Picker search box', async () => {
    const groups = Array.from({ length: 10 }, (_, i) =>
      group({ id: `g${i + 1}`, name: i === 0 ? '发版' : `工作群 ${i + 1}` }),
    )
    mockApi(routes(groups, [bot({})]))
    renderAt('/')
    await screen.findByRole('heading', { name: /发版/ })
    fireEvent.click(screen.getByRole('button', { name: '选择会话' }))
    const search = await screen.findByPlaceholderText('搜索')

    // IME composing Enter (keyCode 229 / isComposing) must NOT pick item or close popover
    fireEvent.keyDown(search, { key: 'ArrowDown', isComposing: true })
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 })
    expect(screen.getByRole('listbox', { name: '选择会话' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: /在 发版 里/ })).toBeTruthy()

    // Non-composing ArrowDown + Enter selects the second item and closes popover
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(await screen.findByRole('heading', { name: /工作群 2/ })).toBeTruthy()
  })

  it('shows current step status without spinner and compact step-2 GuideCard for first-run setup', async () => {
    mockApi(
      routes([], [], {
        'POST /bind-codes': () => ({
          code: 'K7QM-4X2P',
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          link: 'gonggong://bind?server=x&code=K7QM-4X2P',
          agentPrompt: '请帮我接入共工：curl … | sh',
        }),
      }),
    )
    renderAt('/')
    const main = screen.getByRole('main')
    const guide = await within(main).findByRole('region', { name: '接入 Agent' })
    const step1 = within(guide).getByText('绑定电脑').closest('li')
    const step2 = within(guide).getByText('启用 Bot').closest('li')
    expect(step1?.getAttribute('data-status')).toBe('current')
    expect(step2?.getAttribute('data-status')).toBe('pending')

    act(() => {
      useWorkspace.setState({
        machines: [{ id: 'mc1', ownerId: 'u1', name: 'wanglei-mbp', online: true } as MachineDto],
      })
    })
    expect(await within(main).findByRole('heading', { name: '在 wanglei-mbp 上启用第一个 Bot' })).toBeTruthy()
    expect(within(guide).getByText('绑定电脑').closest('li')?.getAttribute('data-status')).toBe('completed')
    expect(within(guide).getByText('启用 Bot').closest('li')?.getAttribute('data-status')).toBe('current')
    expect(guide.classList.contains('home-guide--compact')).toBe(true)
    expect(within(guide).getByRole('button', { name: '新建 Bot' })).toBeTruthy()
    expect(within(guide).getByRole('button', { name: '绑定其他电脑' })).toBeTruthy()
    expect(within(guide).getByRole('button', { name: '加入团队频道' })).toBeTruthy()
  })

  it('shows switched-team empty state and public channel browser instead of bot wizard when multi-team user has no groups in current team', async () => {
    useSession.setState({
      user: me,
      status: 'ready',
      tenancy: {
        teams: [
          {
            id: 't1',
            name: '研发团队',
            role: 'member',
            avatar: null,
            archivedAt: null,
            createdAt: '',
            unread: 2,
          },
          {
            id: 't2',
            name: '商管会员团队',
            role: 'member',
            avatar: null,
            archivedAt: null,
            createdAt: '',
            unread: 0,
          },
        ],
        singleTeamMode: false,
        canCreateTeam: true,
        demoMode: false,
        pluginsEnabled: false,
      },
    })
    localStorage.setItem('gg.team', 't2')
    const calls = mockApi(
      routes([], [], {
        'GET /machines': () => [
          { id: 'mc1', ownerId: 'u1', name: 'qinmiaozhudebijibendiannao', online: true } as MachineDto,
        ],
        'GET /channels': () => [
          {
            id: 'g9',
            name: '商管公告',
            avatar: null,
            notice: '',
            memberCount: 8,
            joined: false,
            visibility: 'public',
            createdByName: '管理员',
            lastActivityAt: null,
          },
        ],
      }),
    )
    renderAt('/')
    const main = screen.getByRole('main')
    expect(await within(main).findByRole('heading', { name: '还没有加入 商管会员团队 的群聊' })).toBeTruthy()
    expect(within(main).queryByRole('heading', { name: /启用第一个 Bot/ })).toBeNull()
    expect(within(main).queryByRole('region', { name: '接入 Agent' })).toBeNull()

    const card = within(main).getByRole('region', { name: '加入会话' })
    expect(within(card).getByRole('button', { name: '加入团队频道' })).toBeTruthy()
    expect(within(card).getByRole('button', { name: '新建群聊' })).toBeTruthy()
    expect(within(card).getByRole('button', { name: '新建 Bot' })).toBeTruthy()
    expect(calls.some((c) => c.path === '/bind-codes')).toBe(false)

    fireEvent.click(within(card).getByRole('button', { name: '加入团队频道' }))
    const dialog = await screen.findByRole('dialog', { name: '浏览频道' })
    expect(await within(dialog).findByText('商管公告')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))

    act(() => {
      useSession
        .getState()
        .setTeams((teams) => teams.map((t) => (t.id === 't2' ? { ...t, role: 'owner' } : t)))
    })
    expect(await within(main).findByRole('heading', { name: '在 商管会员团队 还没有会话' })).toBeTruthy()
  })
})
