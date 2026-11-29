import type { BotDto, GroupDto, RunDto, UserDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import { FactoryPage } from '../src/features/factory/FactoryPage'
import { applyFactoryEvent, useFactoryData } from '../src/features/factory/store'

const me = { id: 'u1', name: '王磊', role: 'member' } as UserDto

const group = {
  id: 'g1',
  name: '支付重构',
  kind: 'group',
  mode: 'partition',
  pinned: false,
  liveRuns: [],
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

  it('shows idle bots and quiet groups in the drawer with their own way out', () => {
    useWorkspace.setState({ groups: [group, { ...group, id: 'g2', name: '静默的群' }] })
    window.innerWidth = 1280
    show()
    fireEvent.click(screen.getByRole('button', { name: /Codex 助手/ }))
    expect(screen.getByTestId('where').textContent).toBe('/sandbox')
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: '查看 Bot' }))
    expect(screen.getByTestId('where').textContent).toBe('/bot/b2')
  })

  it('opens a quiet group in the drawer', () => {
    useWorkspace.setState({ groups: [group, { ...group, id: 'g2', name: '静默的群' }] })
    window.innerWidth = 1280
    show()
    fireEvent.click(screen.getByRole('button', { name: '静默的群' }))
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: '进入群聊' }))
    expect(screen.getByTestId('where').textContent).toBe('/g/g2')
  })

  it('opens as a list on narrow screens without touching WebGL, and offers 3D', () => {
    window.innerWidth = 600
    show()
    expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled()
    expect(screen.getByRole('radio', { name: '3D 视图' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: '列表' }).getAttribute('aria-checked')).toBe('true')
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
    expect(screen.getByText('1 施工 · 1 休闲 · 1 活跃群')).toBeTruthy()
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
})
