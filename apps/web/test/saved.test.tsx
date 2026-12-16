import type { BotDto, GroupDto, MessageDto, SavedMessageDto, UserDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'
import { useInspector } from '../src/app/inspector'
import { useSession } from '../src/app/session'
import { useWorkspace } from '../src/app/workspace'
import { remindLabel, remindPresets, useSaved } from '../src/features/saved/store'
import { apiError, mockApi } from './mockApi'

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

const group: GroupDto = {
  id: 'g1',
  teamId: 't1',
  name: '退款 v2 迁移',
  kind: 'group',
  mode: 'partition',
  adminOnlyInvite: false,
  protectBase: false,
  notice: '',
  noticeHidden: false,
  avatar: null,
  repo: null,
  members: [{ userId: 'u1', name: '王磊', avatar: null, isAdmin: true }],
  botIds: [],
  unread: 0,
  lastSeq: 9,
  last: '',
  pinned: false,
  notifyLevel: 'mentions',
  foldRuns: false,
  liveRunIds: [],
  liveRuns: [],
}

const msg = (o: Partial<MessageDto>): MessageDto => ({
  id: `m${o.seq}`,
  seq: 1,
  groupId: 'g1',
  kind: 'user',
  authorId: 'u2',
  authorName: '李建国',
  body: `第 ${o.seq} 条`,
  mentions: [],
  runId: null,
  createdAt: '2026-11-08T02:00:00.000Z',
  attachments: [],
  quote: null,
  ...o,
})

const saved = (o: Partial<SavedMessageDto> = {}): SavedMessageDto => ({
  groupId: 'g1',
  groupName: '退款 v2 迁移',
  message: msg({ seq: 1, body: '记得看发版清单' }),
  remindAt: null,
  remindedAt: null,
  doneAt: null,
  createdAt: '2026-11-08T02:05:00.000Z',
  ...o,
})

class FakeSocket {
  close() {}
}

const renderAt = (path: string, routes: Record<string, unknown> = {}) => {
  const calls = mockApi({
    'GET /groups': [group],
    'GET /bots': [] as BotDto[],
    'GET /machines': [],
    'GET /notifications/unread': { n: 0 },
    'GET /threads/unread': { unread: 0, mentioned: 0 },
    'GET /saved/state': { ids: [], due: 0 },
    'GET /groups/g1/timeline?limit=50': { messages: [msg({ seq: 1, body: '记得看发版清单' })], runs: [] },
    ...routes,
  })
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
  return calls
}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  vi.stubGlobal('WebSocket', FakeSocket)
  Element.prototype.scrollIntoView = vi.fn()
  useSession.setState({ user: me, status: 'ready' })
  useWorkspace.setState({ groups: [], bots: [], machines: [], activeGroupId: null })
  useInspector.setState({ view: null, payload: null })
  useSaved.setState({ ids: new Set(), due: 0 })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('稍后处理 on a message', () => {
  it('saves from the 更多 menu with a reminder and marks the message', async () => {
    let ids: string[] = []
    const calls = renderAt('/g/g1', {
      'GET /saved/state': () => ({ ids, due: 0 }),
      'PUT /messages/m1/save': () => {
        ids = ['m1']
        return { ok: true }
      },
    })
    const row = (await screen.findByText('记得看发版清单')).closest('.pn-msg') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: '更多' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '稍后处理' }))
    const before = Date.now()
    fireEvent.click(await screen.findByRole('menuitem', { name: '1 小时后' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'PUT' && c.path === '/messages/m1/save')).toBe(true),
    )
    const put = calls.find((c) => c.method === 'PUT' && c.path === '/messages/m1/save')!
    const at = Date.parse((put.body as { remindAt: string }).remindAt)
    expect(at - before).toBeGreaterThanOrEqual(59 * 60_000)
    expect(at - before).toBeLessThanOrEqual(61 * 60_000)
    expect(await within(row).findByRole('img', { name: '稍后' })).toBeTruthy()
    expect(
      await screen.findByText(`已加入稍后，${remindLabel(new Date(at).toISOString())} 提醒`),
    ).toBeTruthy()
  })

  it('confirms a save without a reminder', async () => {
    renderAt('/g/g1', { 'GET /saved/state': { ids: [], due: 0 }, 'PUT /messages/m1/save': { ok: true } })
    const row = (await screen.findByText('记得看发版清单')).closest('.pn-msg') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: '更多' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '稍后处理' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '不提醒' }))
    expect(await screen.findByText('已加入稍后')).toBeTruthy()
  })

  it('removes a saved message from the menu and 撤销 restores its reminder', async () => {
    const calls = renderAt('/g/g1', {
      'GET /saved/state': { ids: ['m1'], due: 0 },
      'DELETE /messages/m1/save': { ok: true, remindAt: '2026-11-09T01:00:00.000Z' },
      'PUT /messages/m1/save': { ok: true },
    })
    const row = (await screen.findByText('记得看发版清单')).closest('.pn-msg') as HTMLElement
    await within(row).findByRole('img', { name: '稍后' })
    fireEvent.click(within(row).getByRole('button', { name: '更多' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '修改提醒' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '移出稍后' }))
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'DELETE' && c.path === '/messages/m1/save')).toBe(true),
    )
    expect(await screen.findByText('已移除')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'PUT',
          path: '/messages/m1/save',
          body: { remindAt: '2026-11-09T01:00:00.000Z' },
        }),
      ),
    )
  })
})

describe('稍后 inside 动态', () => {
  it('redirects /later into 动态 → 稍后, marks due reminders with a dot, and completes items', async () => {
    const calls = renderAt('/later', {
      'GET /saved/state': { ids: ['m1'], due: 1 },
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': {
        items: [saved({ remindAt: '2026-11-08T03:00:00.000Z', remindedAt: '2026-11-08T03:00:00.000Z' })],
      },
      'PUT /messages/m1/save/done': { ok: true },
    })
    const laterTab = await screen.findByRole('tab', { name: '稍后' })
    expect(laterTab.getAttribute('aria-selected')).toBe('true')
    await waitFor(() => expect(laterTab.querySelector('.activity__subtab-dot')).toBeTruthy())
    expect(within(laterTab).queryByText('1')).toBeNull()
    const item = await screen.findByTestId('later-m1')
    expect(within(item).getByText(/记得看发版清单/)).toBeTruthy()
    expect(within(item).getByText('提醒已到期')).toBeTruthy()
    fireEvent.click(within(item).getByRole('button', { name: '完成' }))
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({ method: 'PUT', path: '/messages/m1/save/done', body: { done: true } }),
      ),
    )
  })

  it('shows no dot while nothing is due, and lists done ones on their tab', async () => {
    renderAt('/later', {
      'GET /saved/state': { ids: ['m1'], due: 0 },
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': { items: [saved()] },
      'GET /saved?state=done': {
        items: [saved({ message: msg({ seq: 2, body: '已经处理了' }), doneAt: '2026-11-08T04:00:00.000Z' })],
      },
    })
    const laterTab = await screen.findByRole('tab', { name: '稍后' })
    expect(laterTab.querySelector('.activity__subtab-dot')).toBeNull()
    await screen.findByTestId('later-m1')
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: '已完成' })))
    expect(await screen.findByText(/已经处理了/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '移回进行中' })).toBeTruthy()
  })

  it('previews a markdown message as plain text', async () => {
    renderAt('/later', {
      'GET /saved/state': { ids: ['m1'], due: 0 },
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': {
        items: [saved({ message: msg({ seq: 1, body: '## 结论\n耗时 **39s**，见 `run.ts`\n- 先拆分' }) })],
      },
    })
    const item = await screen.findByTestId('later-m1')
    expect(item.textContent).toContain('结论 耗时 39s，见 run.ts 先拆分')
  })
})

describe('稍后处理 page actions', () => {
  it('puts fired reminders first', async () => {
    renderAt('/later', {
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': {
        items: [
          saved(),
          saved({
            message: msg({ seq: 2, body: '提醒到了' }),
            remindAt: '2026-11-08T03:00:00.000Z',
            remindedAt: '2026-11-08T03:00:00.000Z',
          }),
        ],
      },
    })
    await screen.findByTestId('later-m2')
    const ids = [...document.querySelectorAll('[data-testid^="later-m"]')].map((e) =>
      e.getAttribute('data-testid'),
    )
    expect(ids).toEqual(['later-m2', 'later-m1'])
  })

  it('takes a done item off the list at once, with 撤销 in the toast', async () => {
    const calls = renderAt('/later', {
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': { items: [saved()] },
      'PUT /messages/m1/save/done': { ok: true },
    })
    const item = await screen.findByTestId('later-m1')
    fireEvent.click(within(item).getByRole('button', { name: '完成' }))
    expect(item.classList.contains('ui-leaving')).toBe(true)
    await waitFor(() => expect(screen.queryByTestId('later-m1')).toBeNull())
    fireEvent.click(await screen.findByRole('button', { name: '撤销' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/messages/m1/save/done').map((c) => c.body)).toEqual([
        { done: true },
        { done: false },
      ]),
    )
  })

  it('removes an item and brings it back with its reminder on 撤销', async () => {
    const calls = renderAt('/later', {
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': { items: [saved({ remindAt: '2026-11-09T01:00:00.000Z' })] },
      'DELETE /messages/m1/save': { ok: true },
      'PUT /messages/m1/save': { ok: true },
    })
    const item = await screen.findByTestId('later-m1')
    fireEvent.click(within(item).getByRole('button', { name: '移除' }))
    await waitFor(() => expect(screen.queryByTestId('later-m1')).toBeNull())
    expect(await screen.findByText('已移除')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'PUT',
          path: '/messages/m1/save',
          body: { remindAt: '2026-11-09T01:00:00.000Z' },
        }),
      ),
    )
  })
})

describe('稍后处理 加载更多', () => {
  const page = Array.from({ length: 30 }, (_, i) =>
    saved({
      message: msg({ seq: i + 1, body: `第 ${i + 1} 条稍后` }),
      createdAt: new Date(Date.UTC(2026, 10, 8, 2, 30 - i)).toISOString(),
    }),
  )
  const olderPath = `GET /saved?state=open&before=${encodeURIComponent(page[29]!.createdAt)}`

  it('fires one request on a double click', async () => {
    let release: (v: unknown) => void = () => {}
    const calls = renderAt('/later', {
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': { items: page },
      [olderPath]: () => new Promise((r) => (release = () => r({ items: [] }))),
    })
    const more = await screen.findByRole('button', { name: '加载更多' })
    fireEvent.click(more)
    fireEvent.click(more)
    await act(async () => release(undefined))
    expect(calls.filter((c) => c.path.includes('&before=')).length).toBe(1)
  })

  it('toasts a failure and keeps the list', async () => {
    renderAt('/later', {
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': { items: page },
      [olderPath]: apiError(500, 'internal', '服务器出错了'),
    })
    fireEvent.click(await screen.findByRole('button', { name: '加载更多' }))
    expect(await screen.findByText('服务器出错了')).toBeTruthy()
    expect(screen.getByTestId('later-m1')).toBeTruthy()
    expect(screen.getByRole('button', { name: '加载更多' })).toBeTruthy()
  })
})

describe('稍后处理 tab races and double-click guards', () => {
  it('ignores a slow open response that resolves after switching to done', async () => {
    let resolveOpen!: (v: unknown) => void
    renderAt('/later', {
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': () =>
        new Promise((resolve) => {
          resolveOpen = resolve
        }),
      'GET /saved?state=done': {
        items: [saved({ message: msg({ seq: 2, body: '已完成条目' }), doneAt: '2026-11-08T04:00:00.000Z' })],
      },
    })
    fireEvent.click(await screen.findByRole('tab', { name: '已完成' }))
    expect(await screen.findByText(/已完成条目/)).toBeTruthy()

    await act(async () => {
      resolveOpen({ items: [saved({ message: msg({ seq: 1, body: '陈旧进行中条目' }) })] })
    })
    expect(screen.getByText(/已完成条目/)).toBeTruthy()
    expect(screen.queryByText(/陈旧进行中条目/)).toBeNull()
  })

  it('resets failed state immediately when switching tabs after an error', async () => {
    let resolveDone!: (v: unknown) => void
    renderAt('/later', {
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': apiError(500, 'internal', '加载失败'),
      'GET /saved?state=done': () =>
        new Promise((resolve) => {
          resolveDone = resolve
        }),
    })
    expect(await screen.findByText('稍后加载失败')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: '已完成' }))
    expect(screen.queryByText('稍后加载失败')).toBeNull()

    await act(async () => {
      resolveDone({ items: [] })
    })
    expect(await screen.findByText('还没有完成的消息')).toBeTruthy()
  })

  it('disables action buttons while leaving so double-clicking 完成 sends one request', async () => {
    const calls = renderAt('/later', {
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': { items: [saved()] },
      'PUT /messages/m1/save/done': { ok: true },
    })
    const item = await screen.findByTestId('later-m1')
    const doneBtn = within(item).getByRole('button', { name: '完成' })
    const removeBtn = within(item).getByRole('button', { name: '移除' })

    fireEvent.click(doneBtn)
    expect(doneBtn.hasAttribute('disabled')).toBe(true)
    expect(removeBtn.hasAttribute('disabled')).toBe(true)
    fireEvent.click(doneBtn)

    await waitFor(() => expect(screen.queryByTestId('later-m1')).toBeNull())
    expect(calls.filter((c) => c.method === 'PUT' && c.path === '/messages/m1/save/done')).toHaveLength(1)
  })
})

describe('reminder presets', () => {
  it('offers the next Monday at 9, a week ahead on a Monday', () => {
    const monday = new Date(2026, 10, 9, 15, 0)
    const at = remindPresets(monday).find((p) => p.value === 'remind:monday')!.at!
    expect([at.getDate(), at.getHours()]).toEqual([16, 9])
    const sunday = new Date(2026, 10, 8, 15, 0)
    expect(
      remindPresets(sunday)
        .find((p) => p.value === 'remind:monday')!
        .at!.getDate(),
    ).toBe(9)
    expect(
      remindPresets(sunday)
        .find((p) => p.value === 'remind:tomorrow')!
        .at!.getDate(),
    ).toBe(9)
  })

  it('labels today and tomorrow', () => {
    const now = new Date(2026, 10, 8, 15, 0)
    expect(remindLabel(new Date(2026, 10, 8, 18, 30).toISOString(), now)).toBe('今天 18:30')
    expect(remindLabel(new Date(2026, 10, 9, 9, 0).toISOString(), now)).toBe('明天 09:00')
    expect(remindLabel(new Date(2026, 10, 12, 9, 0).toISOString(), now)).toBe('11-12 09:00')
  })
})

describe('稍后处理 reminder wording and custom time', () => {
  it('offers 改期 with custom time validation', async () => {
    renderAt('/later', {
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': { items: [saved({ remindAt: '2026-11-09T01:00:00.000Z' })] },
    })
    const item = await screen.findByTestId('later-m1')
    fireEvent.click(within(item).getByRole('button', { name: '改期' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '自定义…' }))
    const dialog = await screen.findByRole('dialog', { name: '设置提醒时间' })
    fireEvent.change(within(dialog).getByLabelText('提醒时间'), { target: { value: '2020-01-01T09:00' } })
    expect(within(dialog).getByText('提醒时间需晚于现在')).toBeTruthy()
    expect((within(dialog).getByRole('button', { name: '确定' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows retrying on ActivityLater error alert and locks 改期 while updateRemind is pending', async () => {
    let resolveList!: (v: unknown) => void
    let resolveSave!: (v: unknown) => void
    const calls = renderAt('/later', {
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /saved?state=open': () =>
        new Promise((r) => {
          resolveList = r
        }),
      'PUT /messages/m1/save': () =>
        new Promise((r) => {
          resolveSave = r
        }),
    })

    await act(async () => resolveList(apiError(500, 'err', '稍后超时')))
    const alert = await screen.findByRole('alert')
    const retryBtn = within(alert).getByRole('button', { name: '重试' })
    fireEvent.click(retryBtn)
    expect(retryBtn.getAttribute('aria-busy')).toBe('true')
    await act(async () => resolveList({ items: [saved({ remindAt: '2026-11-09T01:00:00.000Z' })] }))

    const item = await screen.findByTestId('later-m1')
    const remindBtn = within(item).getByRole('button', { name: '改期' }) as HTMLButtonElement
    fireEvent.click(remindBtn)
    fireEvent.click(await screen.findByRole('menuitem', { name: /明天/ }))
    expect(remindBtn.disabled).toBe(true)
    expect(calls.filter((c) => c.path === '/messages/m1/save')).toHaveLength(1)
    await act(async () => resolveSave({}))
    await waitFor(() => expect(remindBtn.disabled).toBe(false))
  })
})
