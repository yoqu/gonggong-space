import type { BotDto, GroupDto, RunDto, UserDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import { FactoryPage } from '../src/features/factory/FactoryPage'
import { FactoryStatusBar } from '../src/features/factory/FactoryStatusBar'
import type { FactoryModel } from '../src/features/factory/model'
import { applyFactoryEvent, useFactoryData } from '../src/features/factory/store'
import type { RunInspectorProps } from '../src/features/runs/RunInspector'
import { ApiError, api } from '../src/lib/api'
import { realtime } from '../src/lib/realtime'

const inspector = vi.hoisted(() => ({ props: null as RunInspectorProps | null }))
vi.mock('../src/features/runs/RunInspector', () => ({
  RunInspector: (p: RunInspectorProps) => {
    inspector.props = p
    return (
      <div data-testid="inspector">
        {`${p.runId}:${p.view}`}
        <textarea aria-label="回答" onChange={(e) => p.onDraft?.(!!e.target.value.trim())} />
      </div>
    )
  },
}))

const filter = vi.hoisted(() => ({ emptyMine: false }))
vi.mock('../src/features/factory/summary', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/features/factory/summary')>()
  return {
    ...real,
    onlyMine: (m: FactoryModel) =>
      filter.emptyMine ? { ...m, workshops: [], lounge: [], idleOverflow: 0 } : real.onlyMine(m),
  }
})

const me = { id: 'u1', name: '王磊', role: 'member' } as UserDto

const group = {
  id: 'g1',
  name: '支付重构',
  kind: 'group',
  mode: 'partition',
  pinned: false,
  liveRuns: [],
  members: [],
} as unknown as GroupDto
const bots = [
  {
    id: 'b1',
    name: '小王的 Claude',
    ownerId: 'u1',
    agentKind: 'claude',
    followAgent: true,
    presence: 'online',
  },
  { id: 'b2', name: 'Codex 助手', ownerId: 'u2', agentKind: 'codex', followAgent: true, presence: 'online' },
] as BotDto[]
const run = (o: Partial<RunDto>) =>
  ({
    id: 'r1',
    groupId: 'g1',
    botId: 'b1',
    threadRootId: 'm1',
    status: 'running',
    delegation: { subagents: 0, subagentsRunning: 0, tasksRunning: 0 },
    ...o,
  }) as RunDto

function Where() {
  const loc = useLocation()
  return <output data-testid="where">{loc.pathname + loc.search}</output>
}

const show = () =>
  render(
    <MemoryRouter initialEntries={['/sandbox']}>
      <FactoryPage />
      <Where />
    </MemoryRouter>,
  )

beforeEach(() => {
  useSession.setState({ user: me, status: 'ready' })
  useWorkspace.setState({ groups: [group], bots, loaded: true })
  useFactoryData.setState({
    runs: [run({})],
    threads: { m1: { groupId: 'g1', title: '退款对账' } },
    botStates: {},
    liveContexts: {},
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  // The board above stays put: the live load never answers unless a test says so.
  vi.spyOn(api, 'get').mockReturnValue(new Promise(() => {}))
  inspector.props = null
  filter.emptyMine = false
})

afterEach(() => {
  vi.restoreAllMocks()
  window.innerWidth = 1024
})

describe('FactoryPage', () => {
  it('falls back to the card list without WebGL2; a click selects, only the explicit button leaves', () => {
    window.innerWidth = 1280
    show()
    expect(screen.getByRole('heading', { name: '沙盘' })).toBeTruthy()
    expect(screen.queryByRole('radio', { name: '3D 视图' })).toBeNull()
    expect(screen.getByRole('button', { name: '退款对账' })).toBeTruthy()
    const bot = screen.getByRole('button', { name: /小王的 Claude/ })
    fireEvent.click(bot)
    expect(screen.getByTestId('where').textContent).toBe('/sandbox')
    expect(bot.getAttribute('aria-pressed')).toBe('true')
    const drawer = screen.getByRole('complementary')
    expect(within(drawer).getByText('小王的 Claude')).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('button', { name: '进入群聊' }))
    expect(screen.getByTestId('where').textContent).toBe('/g/g1?thread=m1&run=r1')
  })

  it('closes the drawer on Esc and on the close button', () => {
    window.innerWidth = 1280
    show()
    fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('complementary')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '支付重构' }))
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('keeps the closing drawer mounted, hidden from AT, until its exit ends; switching keeps the same drawer', () => {
    vi.useFakeTimers()
    try {
      window.innerWidth = 1280
      show()
      fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
      const drawer = screen.getByRole('complementary')
      expect(drawer.dataset.state).toBe('open')
      fireEvent.click(screen.getByRole('button', { name: '支付重构' }))
      expect(screen.getByRole('complementary')).toBe(drawer)
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(drawer.isConnected).toBe(true)
      expect(drawer.dataset.state).toBe('closed')
      expect(drawer.getAttribute('aria-hidden')).toBe('true')
      act(() => vi.runAllTimers())
      expect(drawer.isConnected).toBe(false)
      // A run drawer stops following its run as it starts to leave.
      fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
      expect(inspector.props?.active).toBe(true)
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(inspector.props?.active).toBe(false)
      act(() => vi.runAllTimers())
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows idle bots in the drawer with their own way out', () => {
    window.innerWidth = 1280
    show()
    fireEvent.click(screen.getByRole('button', { name: /Codex 助手/ }))
    expect(screen.getByTestId('where').textContent).toBe('/sandbox')
    const drawer = screen.getByRole('complementary')
    expect(within(drawer).getByText('空闲')).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('button', { name: '查看 Bot' }))
    expect(screen.getByTestId('where').textContent).toBe('/bot/b2')
  })

  it('leaves groups without work off the campus', () => {
    useWorkspace.setState({ groups: [group, { ...group, id: 'g2', name: '空闲的群' }] })
    window.innerWidth = 1280
    show()
    expect(screen.queryByRole('button', { name: '空闲的群' })).toBeNull()
  })

  it('tries 3D on narrow screens too, with no view switch', () => {
    window.innerWidth = 600
    show()
    expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalled()
    expect(screen.queryByRole('radio')).toBeNull()
  })

  it('shows the live step of the selected bot as run.step arrives', () => {
    window.innerWidth = 1280
    show()
    fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
    act(() =>
      applyFactoryEvent({
        t: 'run.step',
        runId: 'r1',
        groupId: 'g1',
        botId: 'b1',
        step: '编辑 b.ts',
        usage: null,
        lastActivityAt: '2026-11-29T01:00:00.000Z',
      }),
    )
    expect(within(screen.getByRole('complementary')).getByText('编辑 b.ts')).toBeTruthy()
  })

  it('sums up the campus in the header and narrows it to my bots', () => {
    window.innerWidth = 1280
    show()
    expect(screen.getByText('1 工作中 · 1 空闲 · 1 活跃群')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '只看我的 Bot' }))
    expect(screen.queryByRole('button', { name: /Codex 助手/ })).toBeNull()
    expect(screen.getByRole('button', { name: /小王的 Claude/ })).toBeTruthy()
  })

  it('walks through what waits on me, one click per item', () => {
    useFactoryData.setState({
      runs: [
        run({
          status: 'awaiting_approval',
          originUserId: 'u1',
          approvals: [{ status: 'pending', title: 'Bash', detail: 'rm' }],
          questions: [],
        } as unknown as Partial<RunDto>),
      ],
    })
    window.innerWidth = 1280
    show()
    fireEvent.click(screen.getByRole('button', { name: '待处理 1 项' }))
    expect(within(screen.getByRole('complementary')).getByText('小王的 Claude')).toBeTruthy()
    expect(screen.getByTestId('where').textContent).toBe('/sandbox')
  })

  it('leads from the latest activity in the status bar to its bot', () => {
    useFactoryData.setState({
      runs: [run({ step: '编辑 b.ts', lastActivityAt: '2026-11-29T01:00:00.000Z' })],
    })
    window.innerWidth = 1280
    show()
    fireEvent.click(screen.getByRole('button', { name: /编辑 b.ts/ }))
    expect(within(screen.getByRole('complementary')).getByText('小王的 Claude')).toBeTruthy()
  })

  it('moves a bot when run.updated arrives', () => {
    window.innerWidth = 1280
    show()
    act(() => applyFactoryEvent({ t: 'run.updated', run: run({ status: 'awaiting_approval' }) } as never))
    expect(screen.getByText('待审批')).toBeTruthy()
    act(() => applyFactoryEvent({ t: 'run.updated', run: run({ status: 'completed' }) } as never))
    expect(screen.queryByRole('button', { name: '退款对账' })).toBeNull()
  })

  describe('FactoryPage drawer process', () => {
    it('streams the selected run’s group while its process is shown, and stops on close, switch and leave', () => {
      const focus = vi.spyOn(realtime, 'focus')
      window.innerWidth = 1280
      const { unmount } = show()
      fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
      expect(screen.getByTestId('inspector').textContent).toBe('r1:process')
      expect(focus).toHaveBeenLastCalledWith('g1')
      fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: '关闭' }))
      expect(focus).toHaveBeenLastCalledWith(null)
      fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
      expect(focus).toHaveBeenLastCalledWith('g1')
      fireEvent.click(screen.getByRole('button', { name: '支付重构' }))
      expect(focus).toHaveBeenLastCalledWith(null)
      fireEvent.click(screen.getAllByRole('button', { name: /小王的 Claude/ })[0] as HTMLElement)
      expect(focus).toHaveBeenLastCalledWith('g1')
      unmount()
      expect(focus).toHaveBeenLastCalledWith(null)
    })

    it('switches views in place and opens files in the group', () => {
      window.innerWidth = 1280
      show()
      fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
      act(() => inspector.props?.onChange({ view: 'audit' }))
      expect(screen.getByTestId('inspector').textContent).toBe('r1:audit')
      act(() => inspector.props?.onChange({ view: 'diff', file: 'src/a.ts' }))
      expect(screen.getByTestId('where').textContent).toBe('/g/g1?thread=m1&run=r1&file=src%2Fa.ts')
    })

    it('opens an earlier round’s diff in the group', () => {
      window.innerWidth = 1280
      show()
      fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
      act(() => inspector.props?.onOpenRunDiff('r0', 'b.ts'))
      expect(screen.getByTestId('where').textContent).toBe('/g/g1?thread=m1&run=r0&file=b.ts')
    })

    it('offers the bot’s other places of work, and a way back to the group it came from', () => {
      useFactoryData.setState({ runs: [run({}), run({ id: 'r2', threadRootId: null })] })
      window.innerWidth = 1280
      show()
      fireEvent.click(screen.getByRole('button', { name: '支付重构' }))
      fireEvent.click(
        within(screen.getByRole('complementary')).getAllByRole('button', {
          name: /小王的 Claude/,
        })[0] as HTMLElement,
      )
      const drawer = screen.getByRole('complementary')
      expect(screen.getByTestId('inspector').textContent).toBe('r1:process')
      fireEvent.click(within(drawer).getByRole('tab', { name: '主线' }))
      expect(screen.getByTestId('inspector').textContent).toBe('r2:process')
      fireEvent.click(within(drawer).getByRole('button', { name: '返回群' }))
      expect(
        within(screen.getByRole('complementary')).getByRole('heading', { name: '支付重构' }),
      ).toBeTruthy()
    })
  })
})

it('numbers a bot’s places that share a title', () => {
  useFactoryData.setState({ runs: [run({ threadRootId: null }), run({ id: 'r2', threadRootId: null })] })
  window.innerWidth = 1280
  show()
  fireEvent.click(screen.getAllByRole('button', { name: /小王的 Claude/ })[0] as HTMLElement)
  const drawer = screen.getByRole('complementary')
  expect(within(drawer).getByRole('tab', { name: '主线 1' })).toBeTruthy()
  fireEvent.click(within(drawer).getByRole('tab', { name: '主线 2' }))
  expect(screen.getByTestId('inspector').textContent).toBe('r2:process')
})

it('leaves the stream to the chat it opens, whatever order React runs the effects in', () => {
  const focus = vi.spyOn(realtime, 'focus')
  function Chat() {
    useEffect(() => {
      realtime.focus('g1')
      return () => realtime.focus(null)
    }, [])
    return null
  }
  window.innerWidth = 1280
  render(
    <MemoryRouter initialEntries={['/sandbox']}>
      <Routes>
        <Route path="/sandbox" element={<FactoryPage />} />
        <Route path="/g/:id" element={<Chat />} />
      </Routes>
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
  fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: '进入群聊' }))
  expect(focus).toHaveBeenLastCalledWith('g1')
  expect(focus.mock.calls.map(([g]) => g)).toEqual(['g1', null, 'g1'])
})

describe('FactoryPage states', () => {
  beforeEach(() => {
    window.innerWidth = 1280
  })

  it('shows a spinner while the workspace loads', () => {
    useWorkspace.setState({ loaded: false })
    show()
    expect(screen.getByRole('status', { name: '加载中' })).toBeTruthy()
  })

  it('says there is no bot yet and offers builders to make one', () => {
    useWorkspace.setState({ bots: [] })
    useFactoryData.setState({ runs: [] })
    localStorage.setItem('gg.builder', '1')
    show()
    expect(screen.getByText('还没有 Bot')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '新建 Bot' }))
    expect(screen.getByTestId('where').textContent).toBe('/machines')
    localStorage.removeItem('gg.builder')
  })

  it('says my bots are quiet, not that there are none, when the filter leaves nothing', () => {
    filter.emptyMine = true
    localStorage.setItem('gg.builder', '1')
    show()
    fireEvent.click(screen.getByRole('button', { name: '只看我的 Bot' }))
    expect(screen.queryByText('还没有 Bot')).toBeNull()
    expect(screen.queryByRole('button', { name: '新建 Bot' })).toBeNull()
    expect(screen.getByText('我的 Bot 暂无动态')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '显示全部' }))
    expect(screen.getByRole('button', { name: /Codex 助手/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: '只看我的 Bot' }).getAttribute('aria-pressed')).toBe('false')
    localStorage.removeItem('gg.builder')
  })

  it('offers 只看我的 Bot only when some bot is mine', () => {
    useWorkspace.setState({ bots: bots.map((b) => ({ ...b, ownerId: 'u2' })) })
    show()
    expect(screen.queryByRole('button', { name: '只看我的 Bot' })).toBeNull()
  })

  it('keeps the drawer open on Esc while typing in it', () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: '回答' }), { key: 'Escape' })
    expect(screen.getByRole('complementary')).toBeTruthy()
  })

  it('asks before a click on its card again or Esc outside it throws away an unsent answer', () => {
    show()
    const bot = screen.getByRole('button', { name: /小王的 Claude/ })
    fireEvent.click(bot)
    fireEvent.change(screen.getByRole('textbox', { name: '回答' }), { target: { value: '用方案 B' } })
    fireEvent.click(bot)
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.getByRole('alertdialog', { name: '要放弃未保存的更改吗？' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    expect(screen.getByRole('complementary')).toBeTruthy()
    expect((screen.getByRole('textbox', { name: '回答' }) as HTMLTextAreaElement).value).toBe('用方案 B')
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: '关闭' }))
    expect(screen.getByRole('alertdialog', { name: '要放弃未保存的更改吗？' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    expect(screen.getByRole('complementary')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Codex 助手/ }))
    expect(screen.getByRole('alertdialog', { name: '要放弃未保存的更改吗？' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '放弃更改' }))
    expect(within(screen.getByRole('complementary')).getAllByText(/Codex 助手/).length).toBeGreaterThan(0)
    expect(screen.queryByRole('textbox', { name: '回答' })).toBeNull()
  })

  it('closes and switches right away when the drawer holds nothing unsent', () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
    fireEvent.click(screen.getByRole('button', { name: /Codex 助手/ }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('says when the live board fails to load and loads it again on 重试', async () => {
    const get = vi
      .spyOn(api, 'get')
      .mockRejectedValueOnce(new ApiError(500, 'http_error', '服务器开小差了'))
      .mockResolvedValue({ runs: [run({})], threads: {}, botStates: {}, liveContexts: {} })
    show()
    expect(await screen.findByText('实时进度加载失败')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(screen.queryByText('实时进度加载失败')).toBeNull())
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('takes back a selection when its card is clicked again', () => {
    show()
    const bot = screen.getByRole('button', { name: /小王的 Claude/ })
    fireEvent.click(bot)
    fireEvent.click(bot)
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(bot.getAttribute('aria-pressed')).toBe('false')
  })

  it('comes back from the chat to the same selection and filter', () => {
    function Back() {
      const navigate = useNavigate()
      return (
        <button type="button" onClick={() => navigate(-1)}>
          back
        </button>
      )
    }
    render(
      <MemoryRouter initialEntries={['/sandbox']}>
        <Routes>
          <Route path="/sandbox" element={<FactoryPage />} />
          <Route path="/g/:id" element={<Back />} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: '只看我的 Bot' }))
    fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: '进入群聊' }))
    fireEvent.click(screen.getByRole('button', { name: 'back' }))
    expect(within(screen.getByRole('complementary')).getByText('小王的 Claude')).toBeTruthy()
    expect(screen.getByRole('button', { name: '只看我的 Bot' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('gives phones a way back, since the app rail is not there', () => {
    const onBack = vi.fn()
    render(
      <MemoryRouter initialEntries={['/sandbox']}>
        <FactoryPage onBack={onBack} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(onBack).toHaveBeenCalled()
  })

  it('shows no back button where the app rail is', () => {
    show()
    expect(screen.queryByRole('button', { name: '返回' })).toBeNull()
  })

  it('hides the lounge camera button when nobody idles', () => {
    render(
      <FactoryStatusBar
        model={{ workshops: [], lounge: [], idleOverflow: 0, owners: [] }}
        onSelect={() => {}}
        camera={{ current: null }}
      />,
    )
    expect(screen.getByRole('button', { name: '全景' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '休闲区' })).toBeNull()
  })

  it('names the credits panel and closes it on Esc back onto its button', () => {
    render(
      <FactoryStatusBar
        model={{ workshops: [], lounge: [], idleOverflow: 0, owners: [] }}
        onSelect={() => {}}
        camera={{ current: null }}
      />,
    )
    const button = screen.getByRole('button', { name: '署名' })
    fireEvent.click(button)
    const panel = screen.getByRole('dialog', { name: '署名' })
    expect(within(panel).getAllByRole('link').length).toBeGreaterThan(0)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(button)
  })
})
