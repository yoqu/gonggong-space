import type {
  GroupDto,
  MessageDto,
  NotificationDto,
  SearchResultDto,
  ThreadInboxItemDto,
  UserDto,
  WebEvent,
} from '@gonggong/protocol'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppRail } from '../src/app/AppRail'
import { AppShell, ShellBar } from '../src/app/AppShell'
import { useActivityMode } from '../src/app/activityMode'
import { useSession } from '../src/app/session'
import { alertCount, useWorkspace } from '../src/app/workspace'
import { ActivityList } from '../src/features/activity/ActivityList'
import { useBotDialog } from '../src/features/bots/dialogStore'
import { SearchOverlay } from '../src/features/search/SearchOverlay'
import { useSettings } from '../src/features/settings/store'
import { realtime } from '../src/lib/realtime'
import { Icon, listTime, useToasts } from '../src/ui'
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

const note = (o: Partial<NotificationDto>): NotificationDto => ({
  id: 'n1',
  teamId: 't1',
  type: 'approval',
  payload: {
    groupId: 'g1',
    groupName: '支付服务重构',
    runId: 'r2',
    botName: '小王的 Claude',
    title: 'go build ./...',
  },
  readAt: null,
  resolvedAt: null,
  createdAt: new Date().toISOString(),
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

/** Persistent ShellBar with 会话 / 动态 switcher; ActivityList mounts below it once switched. */
function Side() {
  return (
    <div className="sidebar">
      <ShellBar showModeTabs />
      {useActivityMode((s) => s.on) ? <ActivityList embedded /> : null}
    </div>
  )
}

function Where() {
  const l = useLocation()
  return <div data-testid="where">{l.pathname + l.search}</div>
}

const renderShell = (initial = '/') =>
  render(
    <MemoryRouter initialEntries={[initial]}>
      <Routes>
        <Route element={<AppShell />}>
          <Route
            path="*"
            element={
              <>
                <AppRail />
                <Side />
                <Where />
              </>
            }
          />
        </Route>
      </Routes>
    </MemoryRouter>,
  )

beforeEach(() => {
  useSession.setState({ user: me, status: 'ready' })
  useWorkspace.setState({ notifCount: 2, groups: [] })
  useActivityMode.setState({ on: false, tab: 'all' })
})
afterEach(() => vi.unstubAllGlobals())

describe('动态', () => {
  it('shows the unread count on 动态 tab and lists actionable items with the prototype copy', async () => {
    const calls = mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': [
        note({}),
        note({
          id: 'n2',
          type: 'offline_expired',
          payload: {
            groupId: 'g1',
            groupName: '支付服务重构',
            runId: 'r3',
            botName: '小周的 Codex',
            waitMin: 30,
          },
          readAt: new Date().toISOString(),
        }),
      ],
      'POST /notifications/read-all': undefined,
      'POST /notifications/n1/read': undefined,
    })
    renderShell()
    const tab = screen.getByRole('tab', { name: /^动态/ })
    expect(tab.textContent).toContain('2')
    fireEvent.click(tab)
    const list = await screen.findByTestId('notification-list')
    await within(list).findByText('待审批')
    expect(list.textContent).toContain('小王的 Claude 请求执行 go build ./...')
    expect(list.textContent).toContain('支付服务重构')
    expect(list.textContent).toContain('Bot 离线超时')
    expect(list.textContent).toContain('你 @小周的 Codex 的请求等待 30 分钟未上线，已失效')

    fireEvent.click(screen.getByRole('button', { name: '全部标为已读' }))
    await waitFor(() => expect(useWorkspace.getState().notifCount).toBe(0))
    expect(calls.some((c) => c.method === 'POST' && c.path === '/notifications/read-all')).toBe(true)
    expect(screen.getByRole('tab', { name: /^动态/ }).textContent).not.toContain('2')

    fireEvent.click(within(list).getByText('小王的 Claude 请求执行 go build ./...'))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/g/g1?run=r2'))
    // 全部标为已读 already read it.
    expect(calls.some((c) => c.path === '/notifications/n1/read')).toBe(false)
    // The list stays beside what it opened.
    expect(screen.getByTestId('notification-list')).toBeTruthy()
  })

  it('decides right there an approval from a chat the owner is not in, e.g. a shared bot’s DM', async () => {
    const options = [
      { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
      { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
    ]
    const payload = { ...note({}).payload, approvalId: 'a1', options }
    let release: (v: unknown) => void = () => {}
    const held = new Promise((r) => {
      release = r
    })
    useWorkspace.setState({ groups: [{ id: 'g2', members: [] } as never] })
    const calls = mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': [
        note({ payload }),
        note({ id: 'n2', payload: { ...payload, groupId: 'g2', approvalId: 'a2' } }),
      ],
      'POST /runs/r2/approvals/a1': () => held,
    })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    const list = await screen.findByTestId('notification-list')
    await within(list).findAllByText('待审批')
    // In a chat of mine the card in the chat is where to decide.
    expect(within(list).getAllByRole('button', { name: '批准' })).toHaveLength(1)
    const approve = within(list).getByRole('button', { name: '批准' })
    fireEvent.click(approve)
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/runs/r2/approvals/a1')?.body).toEqual({ optionId: 'allow' }),
    )
    // Only the clicked decision spins; the other one waits disabled.
    expect(approve.getAttribute('aria-busy')).toBe('true')
    const reject = within(list).getByRole('button', { name: '拒绝' })
    expect(reject.getAttribute('aria-busy')).toBeNull()
    expect(reject.hasAttribute('disabled')).toBe(true)
    act(() => release(undefined))
    await waitFor(() => expect(approve.getAttribute('aria-busy')).toBeNull())
    expect(screen.getByTestId('where').textContent).toBe('/')
  })

  it('offers an approval settings shortcut on cross-group approval notifications', async () => {
    const options = [
      { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
      { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
    ]
    useWorkspace.setState({
      groups: [],
      bots: [
        {
          id: 'b1',
          teamId: 't1',
          name: '小王的 Claude',
          ownerId: 'u1',
          ownerName: '王磊',
          agentKind: 'claude',
          avatar: 'role-no',
          followAgent: false,
          avatarUrl: null,
          machineId: 'm1',
          machineName: 'mbp',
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
          groupCount: 1,
          defaultWorkspace: null,
          approval: 'ask',
          allowlist: [],
          alwaysAllow: [],
          aiReview: false,
          model: null,
          effort: null,
          catalog: null,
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
        },
      ],
    })
    const payload = { ...note({}).payload, botId: 'b1', approvalId: 'a1', options, audience: 'others' }
    mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': [note({ payload })],
      'GET /users': [],
    })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    const list = await screen.findByTestId('notification-list')
    const btn = await within(list).findByRole('button', { name: '调整权限设置' })
    fireEvent.click(btn)
    const dialog = await screen.findByRole('dialog', { name: 'Bot 详情' })
    expect(within(dialog).getByRole('heading', { name: '谁可以提问' })).toBeTruthy()
    expect(useBotDialog.getState().target?.focus).toBe('others')
    act(() => useBotDialog.getState().close())
  })

  it('lets the machine owner allow a plugin to run code right in the notification', async () => {
    const calls = mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': [
        note({
          type: 'plugin_trust',
          payload: {
            trustId: 'pt1',
            machineId: 'm1',
            machineName: 'wanglei-mbp',
            pluginTitle: '缺陷跟踪',
            version: '1.0.0',
          },
        }),
      ],
      'PUT /machines/m1/plugin-trusts/pt1': {},
    })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    const list = await screen.findByTestId('notification-list')
    expect(
      await within(list).findByText('插件 缺陷跟踪 1.0.0 要在 wanglei-mbp 上运行代码，请确认'),
    ).toBeTruthy()
    fireEvent.click(within(list).getByRole('button', { name: '允许' }))
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/machines/m1/plugin-trusts/pt1')?.body).toEqual({ allow: true }),
    )
    expect(screen.getByTestId('where').textContent).toBe('/')
  })

  it('opens a bot shared with me from its notification, reading it', async () => {
    const calls = mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': [
        note({ type: 'bot_shared', payload: { botId: 'b1', botName: '小王的 Claude', byName: '王磊' } }),
      ],
      'POST /notifications/n1/read': undefined,
    })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    const list = await screen.findByTestId('notification-list')
    fireEvent.click(await within(list).findByText('王磊 将 小王的 Claude 共享给你，可以和它私聊'))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/bot/b1'))
    expect(calls.some((c) => c.path === '/notifications/n1/read')).toBe(true)
  })

  it('shows market notifications with their icons and opens the market tab they point to', async () => {
    mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': [
        note({
          type: 'install_request',
          payload: {
            requestId: 'q1',
            requesterName: '陈晨',
            listingName: 'review-pr',
            targetLabel: '闲聊群',
          },
        }),
        note({
          id: 'n2',
          type: 'install_request_decided',
          payload: { listingName: 'review-pr', targetLabel: '闲聊群', approved: false, note: '已有同类' },
        }),
        note({
          id: 'n3',
          type: 'listing_reviewed',
          payload: { listingId: 'l1', listingName: 'review-pr', revision: 4, approved: true, note: '' },
        }),
      ],
      'POST /notifications/n1/read': undefined,
      'POST /notifications/n3/read': undefined,
    })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    const list = await screen.findByTestId('notification-list')
    const request = (await within(list).findByText('陈晨 申请把 review-pr 引入到 闲聊群')).closest(
      'button',
    ) as HTMLElement
    const decided = within(list)
      .getByText('引入 review-pr 到 闲聊群 的申请被拒绝：已有同类')
      .closest('button') as HTMLElement
    const reviewed = within(list).getByText('review-pr r4 审核通过').closest('button') as HTMLElement
    const color = (el: HTMLElement) => (el.querySelector('.notif__icon') as HTMLElement).style.color
    expect(color(request)).toBe('var(--system-orange)')
    expect(color(decided)).toBe('var(--system-blue)')
    expect(color(reviewed)).toBe('var(--system-green)')
    fireEvent.click(request)
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/market?tab=requests'))
  })

  it('pins unresolved requests above handled items, follows live resolutions and clamps long text', async () => {
    const done = new Date().toISOString()
    const long = `rm -rf ${'x'.repeat(400)}`
    mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': [
        note({ id: 'n1', readAt: done, resolvedAt: done }),
        note({ id: 'n2', payload: { groupId: 'g1', runId: 'r3', botName: 'B', title: long } }),
      ],
    })
    vi.stubGlobal('WebSocket', FakeSocket)
    realtime.start()
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    const list = await screen.findByTestId('notification-list')
    await within(list).findByText('已处理')
    const [first, second] = [...list.querySelectorAll<HTMLElement>('.notif__item')] as [
      HTMLElement,
      HTMLElement,
    ]
    // Unresolved approval pins ahead of resolved ones.
    expect(within(first).queryByText('已处理')).toBeNull()
    expect(within(first).getByText(`B 请求执行 ${long}`).getAttribute('title')).toBe(`B 请求执行 ${long}`)
    expect(second.className).toContain('notif__item--resolved')
    expect(within(second).getByText('已处理')).toBeTruthy()

    const resolved = { ...note({ id: 'n2' }), readAt: done, resolvedAt: done }
    push({ t: 'notification.resolved', notifications: [resolved], unread: 0 })
    await waitFor(() => expect(within(list).getAllByText('已处理')).toHaveLength(2))
    realtime.stop()
  })

  it('puts a new notification on top of the open list without reloading it', async () => {
    const calls = mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': [
        note({ id: 'n1', type: 'offline_expired', payload: { groupId: 'g1', botName: 'A' } }),
      ],
    })
    vi.stubGlobal('WebSocket', FakeSocket)
    realtime.start()
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    const list = await screen.findByTestId('notification-list')
    await within(list).findByText('Bot 离线超时')
    push({
      t: 'notification.new',
      notification: note({
        id: 'n9',
        type: 'chain_done',
        payload: { groupId: 'g1', hops: 2 },
        createdAt: new Date(Date.now() + 1000).toISOString(),
      }),
    })
    await waitFor(() => expect(list.querySelectorAll('.notif__item')).toHaveLength(2))
    expect(within(list.querySelector('.notif__item') as HTMLElement).getByText('接力链结束')).toBeTruthy()
    // Only the pushed one drops in; the loaded list stays still.
    expect([...list.querySelectorAll('.notif__row')].map((r) => r.hasAttribute('data-new'))).toEqual([
      true,
      false,
    ])
    expect(calls.filter((c) => c.path === '/notifications')).toHaveLength(1)
    realtime.stop()
  })

  it('deletes one notification and clears the read ones', async () => {
    const done = new Date().toISOString()
    useWorkspace.setState({ notifCount: 1 })
    let items = [
      note({ id: 'n1', readAt: done, resolvedAt: done }),
      note({ id: 'n2', type: 'offline_expired', payload: { groupId: 'g1', botName: '小周的 Codex' } }),
      note({ id: 'n3', readAt: done, type: 'chain_done', payload: { groupId: 'g1', hops: 2 } }),
    ]
    const calls = mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': () => items,
      'DELETE /notifications/n2': () => {
        items = items.filter((n) => n.id !== 'n2')
      },
      'DELETE /notifications/read': () => {
        items = items.filter((n) => !n.readAt)
      },
    })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    const list = await screen.findByTestId('notification-list')
    await within(list).findByText('Bot 离线超时')
    const deletes = within(list).getAllByRole('button', { name: '删除通知' })
    expect(deletes).toHaveLength(3)

    const targetRow = (await within(list).findByText('Bot 离线超时')).closest('.notif__row') as HTMLElement
    fireEvent.click(within(targetRow).getByRole('button', { name: '删除通知' }))
    // Single-row removal slides out on transform/opacity only (.ui-leaving), never animating its height.
    await waitFor(() => expect(targetRow.classList.contains('ui-leaving')).toBe(true))
    await waitFor(() => expect(within(list).queryByText('Bot 离线超时')).toBeNull())
    expect(useWorkspace.getState().notifCount).toBe(0)
    expect(screen.getByTestId('where').textContent).toBe('/')

    fireEvent.click(screen.getByRole('button', { name: '清除已读' }))
    expect(await screen.findByText('暂无动态')).toBeTruthy()
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([
      '/notifications/n2',
      '/notifications/read',
    ])
  })

  it('leaves out the bulk actions while there is nothing to act on', async () => {
    mockApi({ 'GET /threads?unread=true&limit=50': { threads: [] }, 'GET /notifications': [] })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    await screen.findByText('暂无动态')
    expect(screen.queryByRole('button', { name: '全部标为已读' })).toBeNull()
    expect(screen.queryByRole('button', { name: '清除已读' })).toBeNull()
  })

  it('opens the notification settings from its head', async () => {
    mockApi({ 'GET /threads?unread=true&limit=50': { threads: [] }, 'GET /notifications': [] })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    await screen.findByText('暂无动态')
    fireEvent.click(screen.getByRole('button', { name: '通知设置' }))
    expect(useSettings.getState().page).toBe('notifications')
    act(() => useSettings.getState().close())
  })

  it('shows loading, then a retryable error instead of 暂无动态', async () => {
    let fail = true
    mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': () => (fail ? apiError(500, 'internal') : [note({})]),
    })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    const list = screen.getByTestId('notification-list')
    expect(within(list).getByRole('status')).toBeTruthy()
    expect(await within(list).findByText('动态加载失败')).toBeTruthy()
    expect(within(list).queryByText('暂无动态')).toBeNull()
    fail = false
    fireEvent.click(within(list).getByRole('button', { name: '重试' }))
    expect(await within(list).findByText('待审批')).toBeTruthy()
  })

  it('sends 全部标为已读 / 清除已读 once while the first request is still on a slow network', async () => {
    const done = new Date().toISOString()
    let release = () => {}
    const calls = mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': [note({ id: 'n1' }), note({ id: 'n2', readAt: done, type: 'chain_done' })],
      'POST /notifications/read-all': () => new Promise<void>((r) => (release = r)),
      'DELETE /notifications/read': () => new Promise<void>(() => {}),
    })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    await screen.findByText('待审批')
    const readAll = screen.getByRole('button', { name: '全部标为已读' })
    fireEvent.click(readAll)
    fireEvent.click(readAll)
    fireEvent.click(screen.getByRole('button', { name: '清除已读' }))
    expect(readAll.hasAttribute('disabled')).toBe(true)
    expect(calls.filter((c) => c.method !== 'GET').map((c) => c.path)).toEqual(['/notifications/read-all'])
    await act(async () => release())
    await waitFor(() => expect(useWorkspace.getState().notifCount).toBe(0))
    fireEvent.click(screen.getByRole('button', { name: '清除已读' }))
    fireEvent.click(screen.getByRole('button', { name: '清除已读' }))
    expect(calls.filter((c) => c.path === '/notifications/read')).toHaveLength(1)
  })

  it('toasts when marking all read fails and keeps the count', async () => {
    mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': [note({})],
      'POST /notifications/read-all': apiError(500, 'internal', '服务异常'),
    })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    await screen.findByText('待审批')
    fireEvent.click(screen.getByRole('button', { name: '全部标为已读' }))
    expect(await screen.findByText('服务异常')).toBeTruthy()
    expect(useWorkspace.getState().notifCount).toBe(2)
  })

  it('counts new notifications live', () => {
    mockApi({})
    renderShell()
    act(() => useWorkspace.getState().applyEvent({ t: 'notification.new', notification: note({ id: 'n9' }) }))
    expect(screen.getByRole('tab', { name: /^动态/ }).textContent).toContain('3')
  })

  it('uses group name + @我 as mention headline and offers inline 完成/改期 on due reminders', async () => {
    const calls = mockApi({
      'GET /threads?unread=true&limit=50': { threads: [] },
      'GET /notifications': [
        note({
          id: 'n-mention',
          type: 'mention',
          payload: {
            groupId: 'g1',
            groupName: '支付对账',
            messageId: 'm1',
            byName: '王磊',
            text: '看下对账单',
          },
        }),
        note({
          id: 'n-rem',
          type: 'reminder',
          payload: {
            groupId: 'g1',
            groupName: '发版群',
            messageId: 'm2',
            byName: '陈晨',
            text: '记得切流量',
          },
        }),
      ],
      'PUT /messages/m2/save/done': { ok: true },
    })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    const list = await screen.findByTestId('notification-list')
    await within(list).findByText('支付对账')
    expect(within(list).queryByText('有人@我')).toBeNull()
    expect(within(list).getByText('@我')).toBeTruthy()
    // Due reminder pins ahead of normal @ mention and can be completed right here.
    const rows = [...list.querySelectorAll('.notif__row')]
    expect(rows[0]?.getAttribute('data-id')).toBe('n-rem')
    fireEvent.click(within(rows[0] as HTMLElement).getByRole('button', { name: '完成' }))
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({ method: 'PUT', path: '/messages/m2/save/done', body: { done: true } }),
      ),
    )
  })
})

describe('动态 list and badges', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 4, 9, min)).toISOString()
  const message = (o: Partial<MessageDto>) =>
    ({
      id: 'm1',
      seq: 1,
      groupId: 'g1',
      kind: 'user',
      authorId: 'u2',
      authorName: '李建国',
      body: '发版前要不要冻结主干？',
      mentions: [],
      runId: null,
      createdAt: at(1),
      attachments: [],
      quote: null,
      ...o,
    }) as MessageDto
  const thread: ThreadInboxItemDto = {
    groupId: 'g1',
    groupName: '退款 v2 迁移',
    root: message({}),
    latest: [message({ id: 'm3', seq: 3, body: '要，周四开始', createdAt: at(5) })],
    state: { rootId: 'm1', groupId: 'g1', following: true, lastReadSeq: 1, unread: 2, mentioned: true },
  }
  const mention = note({
    id: 'n5',
    type: 'mention',
    createdAt: at(4),
    payload: {
      groupId: 'g1',
      groupName: '退款 v2 迁移',
      messageId: 'm2',
      threadRootId: 'm1',
      byName: '李建国',
      text: '@王磊 看下',
    },
  })

  it('folds an unread @ into its thread card, pins awaiting items first, filters to @, and opens the thread', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    mockApi({
      'GET /notifications': [
        mention,
        note({ id: 'n1', createdAt: at(2) }),
        note({
          id: 'n2',
          type: 'chain_done',
          createdAt: at(3),
          readAt: at(3),
          payload: { groupId: 'g1', hops: 2 },
        }),
      ],
      'GET /threads?unread=true&limit=50': {
        threads: [
          thread,
          {
            ...thread,
            root: message({ id: 'm9', body: '读过的话题' }),
            state: { ...thread.state, rootId: 'm9', unread: 0, mentioned: false },
          },
        ],
      },
    })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    const list = await screen.findByTestId('notification-list')
    const card = (await within(list).findByText('李建国：要，周四开始')).closest('button') as HTMLElement
    expect(within(card).getByText('@我')).toBeTruthy()
    expect(card.className).toContain('notif__item--unread')
    // The @ shows on the card, not on a row of its own; a thread with nothing new is not listed.
    expect(within(list).queryByText(/看下/)).toBeNull()
    expect(within(list).queryByText('读过的话题')).toBeNull()
    expect(list.querySelectorAll('.notif__item')).toHaveLength(3)
    // Awaiting approval (n1) pins ahead of normal thread/notifications.
    expect(list.querySelector('.notif__row')?.getAttribute('data-id')).toBe('n1')

    fireEvent.click(screen.getByRole('tab', { name: '@我' }))
    expect(list.querySelectorAll('.notif__item')).toHaveLength(1)

    fireEvent.click(screen.getByRole('tab', { name: '全部' }))
    fireEvent.click(within(list).getByText('李建国：要，周四开始'))
    expect(screen.getByTestId('where').textContent).toBe('/g/g1?thread=m1&msg=m2')
  })

  it('clears a thread card unread dot when read via thread.state or omitted from unread refetch', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    const second: ThreadInboxItemDto = {
      groupId: 'g1',
      groupName: '发版同步',
      root: message({ id: 'm2', seq: 10, body: '发版排期' }),
      latest: [message({ id: 'm4', seq: 12, body: '今晚八点', createdAt: at(6) })],
      state: { rootId: 'm2', groupId: 'g1', following: true, lastReadSeq: 10, unread: 1, mentioned: false },
    }
    let unreadThreads: ThreadInboxItemDto[] = [thread, second]
    mockApi({
      'GET /notifications': [],
      'GET /threads?unread=true&limit=50': () => ({ threads: unreadThreads }),
    })
    vi.stubGlobal('WebSocket', FakeSocket)
    realtime.start()
    try {
      renderShell()
      fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
      const list = await screen.findByTestId('notification-list')
      const firstCard = (await within(list).findByText('李建国：要，周四开始')).closest(
        'button',
      ) as HTMLElement
      const secondCard = (await within(list).findByText('李建国：今晚八点')).closest('button') as HTMLElement
      expect(firstCard.className).toContain('notif__item--unread')
      expect(within(firstCard).getByText('2 条新回复 · 退款 v2 迁移')).toBeTruthy()
      expect(within(firstCard).getByText('@我')).toBeTruthy()
      expect(secondCard.className).toContain('notif__item--unread')

      // Opening the first thread marks it read: server emits thread.state (unread: 0) and omits it from /threads?unread=true.
      unreadThreads = [second]
      push({
        t: 'thread.state',
        rootId: 'm1',
        groupId: 'g1',
        following: true,
        lastReadSeq: 3,
        unread: 0,
        mentioned: false,
      })

      await waitFor(() => expect(firstCard.className).not.toContain('notif__item--unread'))
      expect(within(firstCard).queryByText(/条新回复/)).toBeNull()
      expect(within(firstCard).queryByText('@我')).toBeNull()
      expect(within(firstCard).getByText('退款 v2 迁移')).toBeTruthy()

      // If another listed thread was read elsewhere and is omitted on a later unread refetch (e.g. after a third thread updates),
      // its unread dot clears too instead of sticking to the stale count.
      const third: ThreadInboxItemDto = {
        groupId: 'g1',
        groupName: '值班群',
        root: message({ id: 'm5', seq: 20, body: '告警排查' }),
        latest: [message({ id: 'm6', seq: 21, body: '已恢复', createdAt: at(7) })],
        state: { rootId: 'm5', groupId: 'g1', following: true, lastReadSeq: 20, unread: 1, mentioned: false },
      }
      unreadThreads = [third]
      push({
        t: 'thread.state',
        rootId: 'm5',
        groupId: 'g1',
        following: true,
        lastReadSeq: 20,
        unread: 1,
        mentioned: false,
      })

      await within(list).findByText('李建国：已恢复')
      await waitFor(() => expect(secondCard.className).not.toContain('notif__item--unread'))
      expect(within(secondCard).queryByText(/条新回复/)).toBeNull()
      expect(within(secondCard).getByText('发版同步')).toBeTruthy()
      // First thread remains listed and read.
      expect(firstCard.className).not.toContain('notif__item--unread')
    } finally {
      realtime.stop()
    }
  })

  it('leaves outcomes out of the badge but says them once, and counts what needs me', () => {
    mockApi({})
    vi.stubGlobal('WebSocket', FakeSocket)
    realtime.start()
    renderShell()
    push({
      t: 'notification.new',
      notification: note({ id: 'n8', type: 'chain_done', payload: { groupId: 'g1', hops: 2 } }),
    })
    expect(useWorkspace.getState().notifCount).toBe(2)
    expect(useToasts.getState().items.at(-1)?.title).toBe('接力链结束')
    const apply = (e: WebEvent) => act(() => useWorkspace.getState().applyEvent(e))
    apply({
      t: 'notification.new',
      notification: note({ id: 'n8', type: 'chain_done', payload: { groupId: 'g1', hops: 2 } }),
    })
    expect(useWorkspace.getState().notifCount).toBe(2)
    apply({ t: 'notification.new', notification: mention })
    expect(useWorkspace.getState().notifCount).toBe(3)
    apply({ t: 'notification.removed', ids: ['n5'], unread: 2 })
    expect(useWorkspace.getState().notifCount).toBe(2)
    realtime.stop()
  })

  it('counts a DM on 消息 and a group @ only in 动态, and keeps counting the open group while the tab is hidden', () => {
    const group = (o: Partial<GroupDto>) =>
      ({
        id: 'g1',
        kind: 'group',
        unread: 0,
        mentionCount: 0,
        notifyLevel: 'mentions',
        lastSeq: 1,
        ...o,
      }) as GroupDto
    expect(alertCount(group({ unread: 4, mentionCount: 2 }))).toBe(0)
    expect(alertCount(group({ kind: 'dm', unread: 3 }))).toBe(3)
    expect(alertCount(group({ kind: 'dm', unread: 3, notifyLevel: 'off' }))).toBe(0)

    useWorkspace.setState({ groups: [group({})], activeGroupId: 'g1' })
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    useWorkspace.getState().applyEvent({ t: 'message.new', message: message({ id: 'm7', seq: 2 }) })
    expect(useWorkspace.getState().groups[0]?.unread).toBe(1)
    hidden.mockReturnValue('visible')
    useWorkspace.getState().applyEvent({ t: 'message.new', message: message({ id: 'm8', seq: 3 }) })
    expect(useWorkspace.getState().groups[0]?.unread).toBe(1)
    hidden.mockRestore()
    useWorkspace.setState({ activeGroupId: null })
  })

  it('pins unread items above read ones, locates folded thread @ replies, and supports single-item read', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    const calls = mockApi({
      'GET /notifications': [
        note({
          id: 'n-read',
          type: 'chain_done',
          createdAt: at(10),
          readAt: at(10),
          payload: { groupId: 'g1', groupName: '发版群', hops: 2 },
        }),
        mention,
      ],
      'GET /threads?unread=true&limit=50': { threads: [thread] },
      'POST /notifications/n5/read': undefined,
      'POST /notifications/read-all': undefined,
      'PUT /messages/m1/thread/read': undefined,
    })
    renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    const list = await screen.findByTestId('notification-list')
    const rows = [...list.querySelectorAll('.notif__row')]
    expect(rows).toHaveLength(2)
    // Unread thread card pins ahead of the newer already-read chain_done notice.
    expect(rows[0]?.getAttribute('data-id')).toBe('thread:m1')
    expect(rows[0]?.querySelector('.notif__item')?.className).toContain('notif__item--unread')
    expect(rows[1]?.querySelector('.notif__item')?.className).toContain('notif__item--read')

    expect(screen.getByText('未读 · 1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '定位未读' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/g/g1?thread=m1&msg=m2'))

    // Inline 标为已读 marks a single unread thread without deleting it.
    const markReadBtn = within(rows[0] as HTMLElement).getByRole('button', { name: '标为已读' })
    fireEvent.click(markReadBtn)
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({ method: 'PUT', path: '/messages/m1/thread/read' }),
      ),
    )
    expect(rows[0]?.querySelector('.notif__item')?.className).toContain('notif__item--read')
  })

  it('定位未读 skips the currently open item (including /tasks/:id) and cycles to the next unread item', async () => {
    const taskNote = note({
      id: 'n-task',
      type: 'approval',
      createdAt: at(10),
      payload: {
        groupId: 'task-1',
        groupKind: 'task',
        groupName: '个人任务',
        runId: 'r1',
        botName: 'B',
        title: 'run1',
      },
    })
    const groupNote = note({
      id: 'n-group',
      type: 'approval',
      createdAt: at(9),
      payload: {
        groupId: 'g1',
        groupName: '支付群',
        runId: 'r2',
        botName: 'B',
        title: 'run2',
      },
    })
    mockApi({
      'GET /notifications': [taskNote, groupNote],
      'GET /threads?unread=true&limit=50': { threads: [] },
      'POST /notifications/n-group/read': undefined,
    })
    useActivityMode.setState({ on: true, tab: 'all' })
    renderShell('/tasks/task-1?run=r1')
    const list = await screen.findByTestId('notification-list')
    await within(list).findByText(/run1/)
    // Already at /tasks/task-1?run=r1, so 定位未读 must advance to the next unread item instead of staying on n-task.
    fireEvent.click(screen.getByRole('button', { name: '定位未读' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/g/g1?run=r2'))
  })

  it('mounts sticky unreadbar outside .sidebar__scroll on 动态 → 话题, skips current thread on locate, and shares bulk lock', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    const t1: ThreadInboxItemDto = {
      groupId: 'g1',
      groupName: '退款 v2 迁移',
      root: message({ id: 'm1', seq: 1, body: '未读话题一' }),
      latest: [message({ id: 'm1-r', seq: 2, body: '新回复一', createdAt: at(5) })],
      state: { rootId: 'm1', groupId: 'g1', following: true, lastReadSeq: 1, unread: 2, mentioned: false },
    }
    const t2: ThreadInboxItemDto = {
      groupId: 'g1',
      groupName: '发版同步',
      root: message({ id: 'm2', seq: 3, body: '未读话题二' }),
      latest: [message({ id: 'm2-r', seq: 4, body: '新回复二', createdAt: at(4) })],
      state: { rootId: 'm2', groupId: 'g1', following: true, lastReadSeq: 3, unread: 1, mentioned: false },
    }
    let releaseRead1!: () => void
    const calls = mockApi({
      'GET /notifications': [note({ id: 'n-unread', createdAt: at(6) })],
      'GET /threads?unread=true&limit=50': { threads: [t1, t2] },
      'GET /threads': { threads: [t1, t2] },
      'PUT /messages/m1/thread/read': () =>
        new Promise<void>((r) => {
          releaseRead1 = r
        }),
      'PUT /messages/m2/thread/read': {},
    })
    const { container } = renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    fireEvent.click(screen.getByRole('tab', { name: '话题' }))
    const list = await screen.findByTestId('notification-list')
    await within(list).findByText('李建国：新回复一')

    // Exactly one .sidebar__unreadbar, sticky outside .sidebar__scroll.
    const bars = container.querySelectorAll('.sidebar__unreadbar')
    expect(bars).toHaveLength(1)
    expect(list.querySelector('.sidebar__unreadbar')).toBeNull()
    expect(bars[0]?.textContent).toContain('未读 · 2')

    fireEvent.click(within(bars[0] as HTMLElement).getByRole('button', { name: '定位未读' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/g/g1?thread=m1'))
    fireEvent.click(within(bars[0] as HTMLElement).getByRole('button', { name: '定位未读' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/g/g1?thread=m2'))

    // Read all in 话题 uses ActivityList's bulk lock (shared with ShellBar / 全部 tab).
    fireEvent.click(within(bars[0] as HTMLElement).getByRole('button', { name: '全部已读' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PUT' && c.path.endsWith('/thread/read'))).toHaveLength(2),
    )
    // While PUT is still in flight, switching to 全部 shows bulk-locked buttons disabled.
    fireEvent.click(screen.getByRole('tab', { name: '全部' }))
    const feedBar = container.querySelector('.sidebar__unreadbar') as HTMLElement
    expect(within(feedBar).getByRole('button', { name: '全部已读' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: '全部标为已读' }).hasAttribute('disabled')).toBe(true)
    await act(async () => releaseRead1())
    await waitFor(() =>
      expect(
        within(container.querySelector('.sidebar__unreadbar') as HTMLElement)
          .getByRole('button', { name: '全部已读' })
          .hasAttribute('disabled'),
      ).toBe(false),
    )
  })

  it('scopes 全部已读 on @我 tab to visible mentions instead of clearing all notifications and unrelated threads', async () => {
    const mentionNote = note({
      id: 'n-mention',
      type: 'mention',
      createdAt: at(10),
      payload: {
        groupId: 'g1',
        groupName: '支付群',
        messageId: 'mm1',
        authorName: '王磊',
        snippet: '@我 确认需求',
      },
    })
    const approvalNote = note({
      id: 'n-approval',
      type: 'approval',
      createdAt: at(9),
      payload: { groupId: 'g1', groupName: '支付群', runId: 'r9', botName: 'B', title: 'run9' },
    })
    const plainThread: ThreadInboxItemDto = {
      groupId: 'g1',
      groupName: '支付群',
      root: message({ id: 'mt1', seq: 1, body: '普通关注话题' }),
      latest: [message({ id: 'mt1-r', seq: 2, body: '普通新回复', createdAt: at(8) })],
      state: { rootId: 'mt1', groupId: 'g1', following: true, lastReadSeq: 1, unread: 1, mentioned: false },
    }
    const calls = mockApi({
      'GET /notifications': [mentionNote, approvalNote],
      'GET /threads?unread=true&limit=50': { threads: [plainThread] },
      'POST /notifications/n-mention/read': {},
      'POST /notifications/read-all': {},
    })
    const { container } = renderShell()
    fireEvent.click(screen.getByRole('tab', { name: /^动态/ }))
    fireEvent.click(screen.getByRole('tab', { name: '@我' }))
    const list = await screen.findByTestId('notification-list')
    await waitFor(() => expect(list.querySelector('[data-id="n-mention"]')).toBeTruthy())
    expect(list.querySelector('[data-id="n-approval"]')).toBeNull()

    const bar = container.querySelector('.sidebar__unreadbar') as HTMLElement
    expect(bar.textContent).toContain('未读 · 1')
    fireEvent.click(within(bar).getByRole('button', { name: '全部已读' }))

    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/notifications/n-mention/read',
        body: undefined,
      }),
    )
    expect(calls.some((c) => c.path === '/notifications/read-all')).toBe(false)

    // Switch to 全部 tab: non-mention approval notification & unmentioned thread remain unread!
    fireEvent.click(screen.getByRole('tab', { name: '全部' }))
    const allBar = container.querySelector('.sidebar__unreadbar') as HTMLElement
    expect(allBar.textContent).toContain('未读 · 2')
  })
})

describe('⌘K search', () => {
  const hit = (o: Partial<SearchResultDto>): SearchResultDto => ({
    kind: 'msg',
    title: '退款 v1 下周一下线',
    sub: '陈晨 · 支付服务重构',
    groupId: 'g1',
    messageId: 'm1',
    runId: null,
    at: '2026-09-23T02:21:00.000Z',
    ...o,
  })

  it('marks a purged run by its flag, whatever its note says', async () => {
    mockApi({
      'GET /search?q=%E5%9F%8B%E7%82%B9&tab=run': [
        hit({
          kind: 'run',
          title: '小王的 Claude · 埋点',
          sub: 'Run details expired',
          runId: 'r8',
          purged: true,
        }),
        hit({
          kind: 'run',
          title: '小王的 Claude · 埋点二期',
          sub: '支付服务重构',
          runId: 'r9',
          purged: false,
        }),
      ],
    })
    renderShell()
    fireEvent.keyDown(document, { key: 'k', metaKey: true })
    const input = await screen.findByPlaceholderText('搜索会话、消息、文件、运行')
    fireEvent.click(screen.getByRole('tab', { name: '运行' }))
    fireEvent.change(input, { target: { value: '埋点' } })
    const results = screen.getByTestId('search-results')
    await waitFor(() => expect(within(results).getAllByRole('option')).toHaveLength(2))
    const [purged, live] = within(results)
      .getAllByRole('option')
      .map((o) => o.querySelector('.search__icon path')?.getAttribute('d'))
    const archive = render(<Icon name="archive" />)
      .container.querySelector('path')
      ?.getAttribute('d')
    expect(purged).toBe(archive)
    expect(live).not.toBe(archive)
  })

  it('opens with ⌘K or Ctrl+K, searches the selected tab, navigates to a hit and closes on Escape', async () => {
    const calls = mockApi({
      'GET /search?q=%E9%80%80%E6%AC%BE&tab=msg': [hit({})],
      'GET /search?q=%E9%80%80%E6%AC%BE&tab=file': [
        hit({ kind: 'file', title: 'server/refund/v2/handler.go', sub: '小王的 Claude 工作区', runId: 'r1' }),
      ],
      'GET /search?q=%E9%80%80%E6%AC%BE&tab=run': [
        hit({ kind: 'run', title: '小王的 Claude · 迁移', runId: 'r7' }),
      ],
    })
    renderShell()
    fireEvent.keyDown(document, { key: 'k', metaKey: true })
    const input = await screen.findByPlaceholderText('搜索会话、消息、文件、运行')
    expect(screen.getByText('esc 关闭')).toBeTruthy()
    fireEvent.change(input, { target: { value: '退款' } })
    const results = screen.getByTestId('search-results')
    await waitFor(() => expect(results.textContent).toContain('退款 v1 下周一下线'))
    expect(results.textContent).toContain('陈晨 · 支付服务重构')

    fireEvent.click(screen.getByRole('tab', { name: '文件' }))
    await within(results).findByText('server/refund/v2/handler.go')
    fireEvent.click(screen.getByRole('tab', { name: '运行' }))
    fireEvent.click(await within(results).findByText('小王的 Claude · 迁移'))
    expect(screen.getByTestId('where').textContent).toBe('/g/g1?run=r7')
    await waitFor(() => expect(screen.queryByPlaceholderText('搜索会话、消息、文件、运行')).toBeNull())
    expect(calls.filter((c) => c.path.startsWith('/search')).length).toBe(3)

    fireEvent.keyDown(document, { key: 'K', ctrlKey: true })
    await screen.findByPlaceholderText('搜索会话、消息、文件、运行')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByPlaceholderText('搜索会话、消息、文件、运行')).toBeNull())
  })

  const q = '/search?q=%E9%80%80%E6%AC%BE&tab=msg'
  const typeQuery = async () => {
    renderShell()
    fireEvent.keyDown(document, { key: 'k', metaKey: true })
    const input = await screen.findByPlaceholderText('搜索会话、消息、文件、运行')
    fireEvent.change(input, { target: { value: '退款' } })
    return input
  }

  it('highlights the query in markdown-free snippets with time and group, and opens the message', async () => {
    mockApi({ [`GET ${q}`]: [hit({ title: '> **退款** v1 下周 `一` [下线](http://x)' })] })
    await typeQuery()
    const results = screen.getByTestId('search-results')
    const row = await within(results).findByRole('option')
    expect(row.textContent).toContain('退款 v1 下周 一 下线')
    expect(row.textContent).not.toMatch(/[*`>[\]]/)
    expect(row.querySelector('mark')?.textContent).toBe('退款')
    expect(row.textContent).toContain('支付服务重构')
    expect(row.textContent).toContain(listTime('2026-09-23T02:21:00.000Z'))
    fireEvent.click(row)
    expect(screen.getByTestId('where').textContent).toBe('/g/g1?msg=m1')
  })

  it('moves through results with arrow keys and opens the active one with Enter', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    mockApi({ [`GET ${q}`]: [hit({}), hit({ title: '退款二', messageId: 'm2' })] })
    const input = await typeQuery()
    const rows = await within(screen.getByTestId('search-results')).findAllByRole('option')
    expect(input.getAttribute('aria-activedescendant')).toBe(rows[0]!.id)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(input.getAttribute('aria-activedescendant')).toBe(rows[1]!.id)
    expect(rows[1]!.getAttribute('aria-selected')).toBe('true')
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByTestId('where').textContent).toBe('/g/g1?msg=m2')
  })

  it('separates loading and failure from no results, and ignores Escape while composing', async () => {
    let fail = true
    mockApi({ [`GET ${q}`]: () => (fail ? apiError(500, 'internal') : []) })
    const input = await typeQuery()
    const results = screen.getByTestId('search-results')
    expect(within(results).getByRole('status')).toBeTruthy()
    expect(await within(results).findByText('搜索失败')).toBeTruthy()
    expect(within(results).queryByText('没有匹配的结果')).toBeNull()
    fail = false
    fireEvent.click(within(results).getByRole('button', { name: '重试' }))
    const none = await within(results).findByText('没有匹配的结果')
    expect(none.closest('.ui-empty')?.querySelector('.ui-empty__art svg[aria-hidden="true"]')).toBeTruthy()

    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    expect(screen.getByPlaceholderText('搜索会话、消息、文件、运行')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByPlaceholderText('搜索会话、消息、文件、运行')).toBeNull())
  })

  it('lists matching conversations above the results, by group name or DM bot name, and opens one', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    const conv = (id: string, name: string, kind: GroupDto['kind']) =>
      ({ id, name, kind, avatar: null, members: [], botIds: [] }) as unknown as GroupDto
    useWorkspace.setState({
      groups: [
        conv('g1', '退款 v2 迁移', 'group'),
        conv('g2', '订单服务', 'group'),
        conv('d1', '退款助手', 'dm'),
      ],
    })
    mockApi({ [`GET ${q}`]: [hit({})] })
    const input = await typeQuery()
    const results = screen.getByTestId('search-results')
    expect(within(results).getByText('会话')).toBeTruthy()
    const rows = within(results).getAllByRole('option')
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('退款 v2 迁移'),
      expect.stringContaining('退款助手'),
    ])
    expect(rows[1]!.textContent).toContain('私聊')
    await waitFor(() => expect(within(results).getAllByRole('option')).toHaveLength(3))
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByTestId('where').textContent).toBe('/g/d1')
    await waitFor(() => expect(screen.queryByPlaceholderText('搜索会话、消息、文件、运行')).toBeNull())
  })

  it('shows matching conversations instead of "no results" when the server finds nothing', async () => {
    useWorkspace.setState({
      groups: [
        {
          id: 'g2',
          name: '退款群',
          kind: 'group',
          avatar: null,
          members: [],
          botIds: [],
        } as unknown as GroupDto,
      ],
    })
    mockApi({ [`GET ${q}`]: [] })
    await typeQuery()
    const results = screen.getByTestId('search-results')
    await waitFor(() => expect(within(results).queryByRole('status')).toBeNull())
    expect(within(results).queryByText('没有匹配的结果')).toBeNull()
    fireEvent.click(within(results).getByRole('option'))
    expect(screen.getByTestId('where').textContent).toBe('/g/g2')
  })

  it('offers the latest conversations before typing, without the open one, as a quick switcher', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    const conv = (id: string, name: string, lastAt: string) =>
      ({ id, name, kind: 'group', avatar: null, members: [], botIds: [], lastAt }) as unknown as GroupDto
    useWorkspace.setState({
      groups: [
        conv('g1', '退款', '2026-09-23T01:00:00.000Z'),
        conv('g2', '支付', '2026-09-23T03:00:00.000Z'),
        conv('g3', '发版', '2026-09-23T02:00:00.000Z'),
      ],
    })
    mockApi({})
    renderShell()
    fireEvent.keyDown(document, { key: 'k', metaKey: true })
    const input = await screen.findByPlaceholderText('搜索会话、消息、文件、运行')
    const results = screen.getByTestId('search-results')
    expect(within(results).getByText('最近')).toBeTruthy()
    expect(
      within(results)
        .getAllByRole('option')
        .map((r) => r.textContent),
    ).toEqual([
      expect.stringContaining('支付'),
      expect.stringContaining('发版'),
      expect.stringContaining('退款'),
    ])
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByTestId('where').textContent).toBe('/g/g2')

    fireEvent.keyDown(document, { key: 'k', metaKey: true })
    await screen.findByPlaceholderText('搜索会话、消息、文件、运行')
    expect(
      within(screen.getByTestId('search-results'))
        .getAllByRole('option')
        .map((r) => r.textContent),
    ).toEqual([expect.stringContaining('发版'), expect.stringContaining('退款')])
    fireEvent.click(screen.getByRole('button', { name: '关闭搜索' }))
    await waitFor(() => expect(screen.queryByPlaceholderText('搜索会话、消息、文件、运行')).toBeNull())
  })

  it('opens from the sidebar search field', async () => {
    mockApi({})
    renderShell()
    fireEvent.click(screen.getByRole('button', { name: /搜索会话、消息、文件、运行/ }))
    expect(await screen.findByRole('dialog', { name: '搜索' })).toBeTruthy()
  })

  it('plays an exit presence animation when SearchOverlay closes via open prop', () => {
    const { rerender } = render(
      <MemoryRouter>
        <SearchOverlay open onClose={() => {}} />
      </MemoryRouter>,
    )
    const dialog = screen.getByRole('dialog', { name: '搜索' })
    expect(dialog.dataset.state).toBe('open')
    rerender(
      <MemoryRouter>
        <SearchOverlay open={false} onClose={() => {}} />
      </MemoryRouter>,
    )
    expect(dialog.dataset.state).toBe('closed')
    fireEvent.animationEnd(dialog)
    expect(screen.queryByRole('dialog', { name: '搜索' })).toBeNull()
  })

  it('keeps loaded notifications visible on reconnect failure and sets aria-busy when retrying ActivityList error', async () => {
    let resolveLoad!: (v: unknown) => void
    vi.stubGlobal('WebSocket', FakeSocket)
    realtime.start()
    useActivityMode.setState({ on: true, tab: 'all' })
    mockApi({
      'GET /threads?unread=true&limit=50': () => ({ threads: [] }),
      'GET /notifications': () =>
        new Promise((r) => {
          resolveLoad = r
        }),
    })
    const { unmount } = renderShell()

    // Initial failure -> Alert with retrying spinner when clicking 重试
    await act(async () => resolveLoad(apiError(500, 'err', '网络断开')))
    const alert = await screen.findByRole('alert')
    const retryBtn = within(alert).getByRole('button', { name: '重试' })
    fireEvent.click(retryBtn)
    expect(retryBtn.getAttribute('aria-busy')).toBe('true')
    await act(async () => resolveLoad([note({ id: 'n1' })]))
    await screen.findByText(/go build/)

    // Reconnect failure preserves already-loaded items
    act(() => {
      ;(FakeSocket.last as unknown as { send: () => void }).send = vi.fn()
      FakeSocket.last!.onopen?.()
    })
    realtime.stop()
    realtime.start()
    act(() => {
      ;(FakeSocket.last as unknown as { send: () => void }).send = vi.fn()
      FakeSocket.last!.onopen?.()
    })
    await act(async () => resolveLoad(apiError(500, 'err', '重连失败')))
    expect(screen.getByText(/go build/)).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    realtime.stop()
    unmount()
  })
})
