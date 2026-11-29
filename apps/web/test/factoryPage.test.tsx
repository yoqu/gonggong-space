import type { BotDto, GroupDto, RunDto, UserDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen } from '@testing-library/react'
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
    <MemoryRouter initialEntries={['/factory']}>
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
  it('falls back to the card list without WebGL2 and links bots to their thread and run', () => {
    window.innerWidth = 1280
    show()
    expect(screen.queryByRole('radio', { name: '3D 视图' })).toBeNull()
    expect(screen.getByRole('button', { name: '退款对账' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /小王的 Claude/ }))
    expect(screen.getByTestId('where').textContent).toBe('/g/g1?thread=m1&run=r1')
  })

  it('sends idle bots to their page and quiet groups to the group', () => {
    useWorkspace.setState({ groups: [group, { ...group, id: 'g2', name: '静默的群' }] })
    window.innerWidth = 1280
    show()
    fireEvent.click(screen.getByRole('button', { name: /Codex 助手/ }))
    expect(screen.getByTestId('where').textContent).toBe('/bot/b2')
    fireEvent.click(screen.getByRole('button', { name: '静默的群' }))
    expect(screen.getByTestId('where').textContent).toBe('/g/g2')
  })

  it('opens as a list on narrow screens without touching WebGL, and offers 3D', () => {
    window.innerWidth = 600
    show()
    expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled()
    expect(screen.getByRole('radio', { name: '3D 视图' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: '列表' }).getAttribute('aria-checked')).toBe('true')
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
