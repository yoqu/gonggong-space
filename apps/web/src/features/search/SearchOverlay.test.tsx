import type { SearchResultDto } from '@gonggong/protocol'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mockApi } from '../../../test/mockApi'
import { useWorkspace } from '../../app/workspace'
import { SearchOverlay } from './SearchOverlay'

function Where() {
  const l = useLocation()
  return <div data-testid="where">{l.pathname + l.search}</div>
}

const hit = (o: Partial<SearchResultDto>): SearchResultDto => ({
  kind: 'run',
  title: '小王的 Claude · 迁移',
  sub: '陈晨 · 支付服务重构',
  groupId: 'g1',
  messageId: null,
  runId: 'r7',
  at: '2026-09-23T02:21:00.000Z',
  ...o,
})

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  useWorkspace.setState({ groups: [] })
})
afterEach(() => vi.unstubAllGlobals())

it('returns focus to the input after picking a tab, so arrows and Enter still drive the results', async () => {
  mockApi({
    'GET /search?q=%E9%80%80%E6%AC%BE&tab=msg': [],
    'GET /search?q=%E9%80%80%E6%AC%BE&tab=run': [hit({}), hit({ title: '退款二', runId: 'r8' })],
  })
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <SearchOverlay onClose={() => {}} />
              <Where />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  )
  const input = screen.getByPlaceholderText('搜索会话、消息、文件、运行')
  fireEvent.change(input, { target: { value: '退款' } })
  const tab = screen.getByRole('tab', { name: '运行' })
  tab.focus()
  fireEvent.click(tab)
  expect(document.activeElement).toBe(input)

  const rows = await within(screen.getByTestId('search-results')).findAllByRole('option')
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(rows[1]!.getAttribute('aria-selected')).toBe('true')
  fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
  expect(screen.getByTestId('where').textContent).toBe('/g/g1?run=r8')
})

it('keeps the last results (dimmed, busy) while the next keystroke is searched, instead of blanking', async () => {
  let release = () => {}
  const held = new Promise<void>((r) => {
    release = r
  })
  mockApi({
    'GET /search?q=%E9%80%80%E6%AC%BE&tab=msg': [hit({ kind: 'msg', title: '退款一', messageId: 'm1' })],
    'GET /search?q=%E9%80%80%E6%AC%BE%E4%BA%8C&tab=msg': async () => {
      await held
      return [hit({ kind: 'msg', title: '退款二', messageId: 'm2' })]
    },
  })
  render(
    <MemoryRouter>
      <SearchOverlay onClose={() => {}} />
    </MemoryRouter>,
  )
  const input = screen.getByPlaceholderText('搜索会话、消息、文件、运行')
  fireEvent.change(input, { target: { value: '退款' } })
  const results = screen.getByTestId('search-results')
  await within(results).findByText('一')
  fireEvent.change(input, { target: { value: '退款二' } })
  expect(within(results).getAllByRole('option')).toHaveLength(1)
  expect(within(results).getByRole('listbox').getAttribute('aria-busy')).toBe('true')
  release()
  await within(results).findByText('退款二')
  expect(within(results).getByRole('listbox').hasAttribute('aria-busy')).toBe(false)
})

it('while stale, old remote results cannot be opened and only they dim; conversations still open', async () => {
  let release = () => {}
  const held = new Promise<void>((r) => {
    release = r
  })
  useWorkspace.setState({
    groups: [{ id: 'g9', kind: 'group', name: '退款二群', lastAt: null, botIds: [], members: [] } as never],
  })
  mockApi({
    'GET /search?q=%E9%80%80%E6%AC%BE&tab=msg': [hit({ kind: 'msg', title: '退款一', messageId: 'm1' })],
    'GET /search?q=%E9%80%80%E6%AC%BE%E4%BA%8C&tab=msg': async () => {
      await held
      return []
    },
  })
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <SearchOverlay onClose={() => {}} />
              <Where />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  )
  const input = screen.getByPlaceholderText('搜索会话、消息、文件、运行')
  fireEvent.change(input, { target: { value: '退款' } })
  const results = screen.getByTestId('search-results')
  await within(results).findByText('一')
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.change(input, { target: { value: '退款二' } })
  const remote = screen.getByTestId('search-remote')
  expect(remote.className).toContain('search__remote--stale')
  expect(remote.contains(within(results).getAllByRole('option')[0]!)).toBe(false)
  expect(screen.getByRole('status')).toBeTruthy()
  const stale = within(remote).getByRole('option')
  fireEvent.click(stale)
  expect(screen.getByTestId('where').textContent).toBe('/')
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(stale.getAttribute('aria-selected')).toBe('true')
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.getByTestId('where').textContent).toBe('/')
  fireEvent.keyDown(input, { key: 'ArrowUp' })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.getByTestId('where').textContent).toBe('/g/g9')
  release()
})
