import type { BotDto, GroupDto, RunDto, UserDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import type { FactoryTarget } from '../src/features/factory/engine/controller'
import { FactoryPage } from '../src/features/factory/FactoryPage'
import type { FactoryFigure } from '../src/features/factory/model'
import { useFactoryData } from '../src/features/factory/store'
import type { RunInspectorProps } from '../src/features/runs/RunInspector'
import { api } from '../src/lib/api'

const stage = vi.hoisted(() => ({
  pick: null as ((t: FactoryTarget | null) => void) | null,
  inspector: null as RunInspectorProps | null,
}))
vi.mock('../src/features/factory/FactoryStage', () => ({
  FactoryStage: (p: { onPick: (t: FactoryTarget | null) => void }) => {
    stage.pick = p.onPick
    return <div data-testid="stage" />
  },
}))
vi.mock('../src/features/runs/RunInspector', () => ({
  RunInspector: (p: RunInspectorProps) => {
    stage.inspector = p
    return <textarea aria-label="回答" onChange={(e) => p.onDraft?.(!!e.target.value.trim())} />
  },
}))

const group = { id: 'g1', name: '支付重构', kind: 'group', liveRuns: [], members: [] } as unknown as GroupDto
const bot = {
  id: 'b1',
  name: '小王的 Claude',
  ownerId: 'u1',
  agentKind: 'claude',
  followAgent: true,
  presence: 'online',
} as BotDto
const figure = { runId: 'r1', groupId: 'g1', botId: 'b1', threadRootId: 'm1' } as FactoryFigure

beforeEach(() => {
  useSession.setState({ user: { id: 'u1', name: '王磊' } as UserDto, status: 'ready' })
  useWorkspace.setState({ groups: [group], bots: [bot], loaded: true })
  useFactoryData.setState({
    runs: [{ id: 'r1', groupId: 'g1', botId: 'b1', threadRootId: 'm1', status: 'running' } as RunDto],
    threads: {},
    botStates: {},
    liveContexts: {},
  })
  vi.spyOn(api, 'get').mockReturnValue(new Promise(() => {}))
})

it('asks before a click on empty ground throws away an unsent answer, and closes right away without one', () => {
  render(
    <MemoryRouter initialEntries={['/sandbox']}>
      <FactoryPage />
    </MemoryRouter>,
  )
  act(() => stage.pick?.({ kind: 'figure', figure }))
  fireEvent.change(screen.getByRole('textbox', { name: '回答' }), { target: { value: '用方案 B' } })
  act(() => stage.pick?.(null))
  expect(screen.getByRole('alertdialog', { name: '要放弃未保存的更改吗？' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
  expect((screen.getByRole('textbox', { name: '回答' }) as HTMLTextAreaElement).value).toBe('用方案 B')
  act(() => stage.pick?.(null))
  fireEvent.click(screen.getByRole('button', { name: '放弃更改' }))
  expect(screen.queryByRole('complementary')).toBeNull()
  act(() => stage.pick?.({ kind: 'figure', figure }))
  fireEvent.change(screen.getByRole('textbox', { name: '回答' }), { target: { value: '  ' } })
  act(() => stage.pick?.(null))
  expect(screen.queryByRole('complementary')).toBeNull()
})

it('asks before a pick of another figure throws away an unsent answer, then switches to it', () => {
  render(
    <MemoryRouter initialEntries={['/sandbox']}>
      <FactoryPage />
    </MemoryRouter>,
  )
  act(() => stage.pick?.({ kind: 'figure', figure }))
  fireEvent.change(screen.getByRole('textbox', { name: '回答' }), { target: { value: '用方案 B' } })
  act(() => stage.pick?.({ kind: 'lounge', botId: 'b1', name: '小王的 Claude' }))
  expect(screen.getByRole('alertdialog', { name: '要放弃未保存的更改吗？' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
  expect((screen.getByRole('textbox', { name: '回答' }) as HTMLTextAreaElement).value).toBe('用方案 B')
  act(() => stage.pick?.({ kind: 'lounge', botId: 'b1', name: '小王的 Claude' }))
  fireEvent.click(screen.getByRole('button', { name: '放弃更改' }))
  expect(screen.queryByRole('textbox', { name: '回答' })).toBeNull()
  expect(screen.getByRole('complementary')).toBeTruthy()
})

function Where() {
  const loc = useLocation()
  return <output data-testid="where">{loc.pathname + loc.search}</output>
}

it('asks before leaving the page (进入群聊, a file, 返回) throws away an unsent answer, then leaves', () => {
  const onBack = vi.fn()
  render(
    <MemoryRouter initialEntries={['/sandbox']}>
      <FactoryPage onBack={onBack} />
      <Where />
    </MemoryRouter>,
  )
  act(() => stage.pick?.({ kind: 'figure', figure }))
  fireEvent.change(screen.getByRole('textbox', { name: '回答' }), { target: { value: '用方案 B' } })
  fireEvent.click(screen.getByRole('button', { name: '返回' }))
  expect(screen.getByRole('alertdialog', { name: '要放弃未保存的更改吗？' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
  expect(onBack).not.toHaveBeenCalled()
  act(() => stage.inspector?.onLocateFile('b1', 'src/a.ts'))
  expect(screen.getByRole('alertdialog', { name: '要放弃未保存的更改吗？' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
  fireEvent.click(screen.getByRole('button', { name: '进入群聊' }))
  expect(screen.getByTestId('where').textContent).toBe('/sandbox')
  fireEvent.click(screen.getByRole('button', { name: '放弃更改' }))
  expect(screen.getByTestId('where').textContent).toBe('/g/g1?thread=m1&run=r1')
})

it('leaves right away when the drawer holds nothing unsent', () => {
  const onBack = vi.fn()
  render(
    <MemoryRouter initialEntries={['/sandbox']}>
      <FactoryPage onBack={onBack} />
    </MemoryRouter>,
  )
  act(() => stage.pick?.({ kind: 'figure', figure }))
  fireEvent.click(screen.getByRole('button', { name: '返回' }))
  expect(onBack).toHaveBeenCalled()
  expect(screen.queryByRole('alertdialog')).toBeNull()
})
