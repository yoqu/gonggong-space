import type { GroupDto, GroupThreadsDto, MessageDto, ThreadInboxDto, WebEvent } from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspace } from '../src/app/workspace'
import { ActivityThreads } from '../src/features/activity/ActivityThreads'
import { GroupThreads } from '../src/features/chat/GroupThreads'
import { api } from '../src/lib/api'
import { realtime } from '../src/lib/realtime'

class FakeSocket {
  static last: FakeSocket | undefined
  onmessage: ((e: { data: string }) => void) | null = null
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(_url: string) {
    FakeSocket.last = this
  }
  close() {}
}
const push = (e: WebEvent) => act(() => FakeSocket.last!.onmessage!({ data: JSON.stringify(e) }))

const GROUP: GroupDto = {
  id: 'g1',
  teamId: 't1',
  name: '开发群',
  kind: 'group',
  mode: 'partition',
  adminOnlyInvite: false,
  protectBase: false,
  notice: '',
  noticeHidden: false,
  avatar: null,
  repo: null,
  members: [{ userId: 'u1', name: '张三', avatar: null, isAdmin: true }],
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

const msg = (id: string, body: string, seq: number): MessageDto => ({
  id,
  groupId: 'g1',
  seq,
  kind: 'bot',
  authorId: 'b1',
  authorName: '共字君',
  body,
  mentions: [],
  createdAt: '2026-11-21T06:00:00.000Z',
  editedAt: null,
  recalled: false,
  hidden: false,
  runId: null,
  quote: null,
  attachments: [],
  reactions: [],
  threadRootId: null,
  thread: { replyCount: 2, lastReplyAt: '2026-11-21T06:05:00.000Z', participants: [] },
})

describe('ThreadInbox & GroupThreads UX', () => {
  beforeEach(() => {
    useWorkspace.setState({ groups: [GROUP], bots: [] })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('strips Markdown in ActivityThreads and avoids <p> inside <button>', async () => {
    const inbox: ThreadInboxDto = {
      threads: [
        {
          groupId: 'g1',
          groupName: '开发群',
          root: msg('m1', '## 发布检查\n- **单元测试** 通过，见 [日志](https://example.com)', 1),
          latest: [msg('m2', '已运行 `pnpm check` 全部通过', 2)],
          state: {
            rootId: 'm1',
            groupId: 'g1',
            following: true,
            lastReadSeq: 0,
            unread: 1,
            mentioned: false,
          },
        },
      ],
    }
    vi.spyOn(api, 'get').mockResolvedValue(inbox)

    const { container } = render(
      <MemoryRouter>
        <ActivityThreads />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByText(/已运行/)).toBeTruthy())
    expect(container.textContent).not.toContain('## ')
    expect(container.textContent).not.toContain('**')
    expect(container.textContent).not.toContain('`pnpm check`')
    expect(container.textContent).not.toContain('https://example.com')
    expect(container.querySelector('button.notif__item p')).toBeNull()
  })

  it('clears ActivityThreads unread dot immediately on thread.state without dropping loaded pages', async () => {
    const page1: ThreadInboxDto = {
      threads: Array.from({ length: 20 }, (_, i) => ({
        groupId: 'g1',
        groupName: '开发群',
        root: msg(`p1-${i}`, `话题 ${i}`, 100 - i * 2),
        latest: [msg(`p1-r-${i}`, `最新回复 ${i}`, 101 - i * 2)],
        state: {
          rootId: `p1-${i}`,
          groupId: 'g1',
          following: true,
          lastReadSeq: 101 - i * 2,
          unread: 0,
          mentioned: false,
        },
      })),
    }
    const page2: ThreadInboxDto = {
      threads: [
        {
          groupId: 'g1',
          groupName: '开发群',
          root: msg('p2-0', '第二页未读话题', 10),
          latest: [msg('p2-r-0', '第二页新回复', 11)],
          state: {
            rootId: 'p2-0',
            groupId: 'g1',
            following: true,
            lastReadSeq: 10,
            unread: 2,
            mentioned: false,
          },
        },
      ],
    }
    vi.spyOn(api, 'get').mockImplementation(async (path: string) =>
      path.includes('before=') ? page2 : page1,
    )
    vi.stubGlobal('WebSocket', FakeSocket)
    realtime.start()
    try {
      render(
        <MemoryRouter>
          <ActivityThreads />
        </MemoryRouter>,
      )
      await screen.findByText('话题 0')
      fireEvent.click(screen.getByRole('button', { name: '加载更多' }))
      const card = (await screen.findByText('第二页未读话题')).closest('button') as HTMLElement
      expect(card.className).toContain('notif__item--unread')

      push({
        t: 'thread.state',
        rootId: 'p2-0',
        groupId: 'g1',
        following: true,
        lastReadSeq: 11,
        unread: 0,
        mentioned: false,
      })

      expect(card.className).not.toContain('notif__item--unread')
      // Page 2 stays mounted instead of being wiped by a page-1 reload.
      await new Promise((r) => setTimeout(r, 350))
      expect(screen.getByText('第二页未读话题')).toBeTruthy()
      expect(card.className).not.toContain('notif__item--unread')
    } finally {
      realtime.stop()
    }
  })

  it('strips Markdown in GroupThreads and shows retry when loading more fails', async () => {
    const first: GroupThreadsDto = {
      threads: [
        {
          root: msg('m1', '## 架构讨论\n- **方案 A** 使用 `Redis`', 1),
          state: {
            rootId: 'm1',
            groupId: 'g1',
            following: true,
            lastReadSeq: 0,
            unread: 0,
            mentioned: false,
          },
          live: false,
        },
      ],
      next: 10,
    }
    const getSpy = vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path.includes('cursor=')) throw new Error('network error')
      return first
    })

    const { container } = render(
      <MemoryRouter>
        <GroupThreads group={GROUP} onClose={() => {}} />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByText(/架构讨论/)).toBeTruthy())
    expect(container.textContent).not.toContain('## ')
    expect(container.textContent).not.toContain('**')
    expect(container.textContent).not.toContain('`Redis`')

    const list = container.querySelector('.group-threads__list') as HTMLElement
    Object.defineProperty(list, 'scrollHeight', { value: 500, configurable: true })
    Object.defineProperty(list, 'clientHeight', { value: 500, configurable: true })
    fireEvent.scroll(list)

    await waitFor(() => expect(screen.getByText('加载更多失败')).toBeTruthy())
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
    expect(getSpy).toHaveBeenCalledWith('/groups/g1/threads?cursor=10')
  })
  it('searches the group threads on the server and restores the list when cleared', async () => {
    const item = (id: string, body: string) => ({
      root: msg(id, body, 1),
      state: { rootId: id, groupId: 'g1', following: false, lastReadSeq: 0, unread: 0, mentioned: false },
      live: false,
    })
    const getSpy = vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path.includes('q=')) return { threads: [item('m2', '发布计划')], next: 5 }
      return { threads: [item('m1', '架构讨论'), item('m2', '发布计划')], next: null }
    })
    const { container } = render(
      <MemoryRouter>
        <GroupThreads group={GROUP} onClose={() => {}} />
      </MemoryRouter>,
    )
    await waitFor(() => expect(screen.getByText('架构讨论')).toBeTruthy())

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索话题' }), { target: { value: ' 发布 ' } })
    // The previous list stays (dimmed) until the search answers.
    await waitFor(() => expect(screen.queryByText('架构讨论')).toBeNull())
    expect(screen.getByText('发布计划')).toBeTruthy()
    expect(getSpy).toHaveBeenCalledWith(`/groups/g1/threads?q=${encodeURIComponent('发布')}`)

    const list = container.querySelector('.group-threads__list') as HTMLElement
    Object.defineProperty(list, 'scrollHeight', { value: 500, configurable: true })
    Object.defineProperty(list, 'clientHeight', { value: 500, configurable: true })
    fireEvent.scroll(list)
    await waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith(`/groups/g1/threads?q=${encodeURIComponent('发布')}&cursor=5`),
    )

    fireEvent.click(screen.getByRole('button', { name: '清除' }))
    await waitFor(() => expect(screen.getByText('架构讨论')).toBeTruthy())
    expect(getSpy).toHaveBeenLastCalledWith('/groups/g1/threads')
  })

  it('keeps the list on screen while a search loads, and Esc clears the search before it closes the panel', async () => {
    const item = (id: string, body: string) => ({
      root: msg(id, body, 1),
      state: { rootId: id, groupId: 'g1', following: false, lastReadSeq: 0, unread: 0, mentioned: false },
      live: false,
    })
    let answer: (page: GroupThreadsDto) => void = () => {}
    vi.spyOn(api, 'get').mockImplementation(async (path: string) =>
      path.includes('q=')
        ? new Promise<GroupThreadsDto>((r) => {
            answer = r
          })
        : { threads: [item('m1', '架构讨论'), item('m2', '发布计划')], next: null },
    )
    const onClose = vi.fn()
    const { container } = render(
      <MemoryRouter>
        <GroupThreads group={GROUP} onClose={onClose} />
      </MemoryRouter>,
    )
    await waitFor(() => expect(screen.getByText('架构讨论')).toBeTruthy())
    const box = screen.getByRole('searchbox', { name: '搜索话题' }) as HTMLInputElement
    fireEvent.change(box, { target: { value: '发布' } })
    expect(screen.getByText('架构讨论')).toBeTruthy()
    expect(screen.queryByLabelText('加载中')).toBeNull()
    expect(container.querySelector('.group-threads__list')?.getAttribute('aria-busy')).toBe('true')
    await waitFor(() =>
      expect(api.get).toHaveBeenCalledWith(`/groups/g1/threads?q=${encodeURIComponent('发布')}`),
    )
    answer({ threads: [item('m2', '发布计划')], next: null })
    await waitFor(() => expect(screen.queryByText('架构讨论')).toBeNull())

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(box.value).toBe('')
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps the search when coming back from a thread opened in its results, not after closing', async () => {
    vi.spyOn(api, 'get').mockImplementation(async () => ({
      threads: [
        {
          root: msg('m2', '发布计划', 1),
          state: {
            rootId: 'm2',
            groupId: 'g1',
            following: false,
            lastReadSeq: 0,
            unread: 0,
            mentioned: false,
          },
          live: false,
        },
      ],
      next: null,
    }))
    const panel = () => (
      <MemoryRouter>
        <GroupThreads group={GROUP} onClose={() => {}} />
      </MemoryRouter>
    )
    const first = render(panel())
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索话题' }), { target: { value: '发布' } })
    fireEvent.click(await screen.findByTestId('group-thread'))
    first.unmount()
    const back = render(panel())
    expect((screen.getByRole('searchbox', { name: '搜索话题' }) as HTMLInputElement).value).toBe('发布')
    back.unmount()
    render(panel())
    expect((screen.getByRole('searchbox', { name: '搜索话题' }) as HTMLInputElement).value).toBe('')
  })

  it('says so when no thread matches', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (path: string) =>
      path.includes('q=')
        ? { threads: [], next: null }
        : {
            threads: [
              {
                root: msg('m1', '架构讨论', 1),
                state: {
                  rootId: 'm1',
                  groupId: 'g1',
                  following: false,
                  lastReadSeq: 0,
                  unread: 0,
                  mentioned: false,
                },
                live: false,
              },
            ],
            next: null,
          },
    )
    render(
      <MemoryRouter>
        <GroupThreads group={GROUP} onClose={() => {}} />
      </MemoryRouter>,
    )
    await waitFor(() => expect(screen.getByText('架构讨论')).toBeTruthy())
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索话题' }), { target: { value: '不存在' } })
    await waitFor(() => expect(screen.getByText('没有匹配的话题')).toBeTruthy())
  })

  it('sorts unread threads ahead of read ones and offers locate and read-all actions', async () => {
    const readThread = {
      root: msg('m-read', '已读话题', 20),
      state: {
        rootId: 'm-read',
        groupId: 'g1',
        following: true,
        lastReadSeq: 20,
        unread: 0,
        mentioned: false,
      },
      live: false,
    }
    const unreadThread = {
      root: msg('m-unread', '未读话题', 10),
      state: {
        rootId: 'm-unread',
        groupId: 'g1',
        following: true,
        lastReadSeq: 5,
        unread: 2,
        mentioned: true,
      },
      live: false,
    }
    vi.spyOn(api, 'get').mockResolvedValue({ threads: [readThread, unreadThread], next: null })
    const putSpy = vi.spyOn(api, 'put').mockResolvedValue({})

    render(
      <MemoryRouter>
        <GroupThreads group={GROUP} onClose={() => {}} />
      </MemoryRouter>,
    )

    const items = await screen.findAllByTestId('group-thread')
    expect(items.map((el) => el.textContent)).toEqual([
      expect.stringContaining('未读话题'),
      expect.stringContaining('已读话题'),
    ])
    expect(screen.getByText('1 个未读')).toBeTruthy()
    expect(screen.getByRole('button', { name: '定位未读' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '全部已读' }))
    await waitFor(() => expect(putSpy).toHaveBeenCalledWith('/messages/m-unread/thread/read', {}))
    await waitFor(() => expect(screen.queryByText('1 个未读')).toBeNull())
  })

  it('renders standalone unreadbar in ActivityThreads when onUnreadStateChange is omitted, locates next unread, and marks all read', async () => {
    const t1 = {
      groupId: 'g1',
      groupName: '开发群',
      root: msg('t1', '话题一', 10),
      latest: [msg('t1-r', '新回复一', 11)],
      state: { rootId: 't1', groupId: 'g1', following: true, lastReadSeq: 10, unread: 2, mentioned: false },
    }
    const t2 = {
      groupId: 'g1',
      groupName: '开发群',
      root: msg('t2', '话题二', 8),
      latest: [msg('t2-r', '新回复二', 9)],
      state: { rootId: 't2', groupId: 'g1', following: true, lastReadSeq: 8, unread: 1, mentioned: false },
    }
    vi.spyOn(api, 'get').mockResolvedValue({ threads: [t1, t2] } satisfies ThreadInboxDto)
    const putSpy = vi.spyOn(api, 'put').mockResolvedValue({})
    function Where() {
      const l = useLocation()
      return <div data-testid="where">{l.pathname + l.search}</div>
    }

    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <ActivityThreads />
        <Where />
      </MemoryRouter>,
    )

    const bar = await waitFor(() => {
      const el = container.querySelector('.sidebar__unreadbar')
      expect(el).toBeTruthy()
      return el as HTMLElement
    })
    expect(bar.textContent).toContain('未读 · 2')

    fireEvent.click(screen.getByRole('button', { name: '定位未读' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/g/g1?thread=t1'))
    fireEvent.click(screen.getByRole('button', { name: '定位未读' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/g/g1?thread=t2'))

    fireEvent.click(screen.getByRole('button', { name: '全部已读' }))
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith('/messages/t1/thread/read', {})
      expect(putSpy).toHaveBeenCalledWith('/messages/t2/thread/read', {})
    })
    await waitFor(() => expect(container.querySelector('.sidebar__unreadbar')).toBeNull())
  })
})
