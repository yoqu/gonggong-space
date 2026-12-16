import {
  awaitsAction,
  countsInBadge,
  type NotificationDto,
  notificationView,
  type PersonalBootstrapDto,
  type ThreadInboxDto,
  type ThreadInboxItemDto,
  type ThreadUnreadDto,
} from '@gonggong/protocol'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { type ActivityTab, useActivityMode } from '../../app/activityMode'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { realtime } from '../../lib/realtime'
import {
  Alert,
  EmptyState,
  Icon,
  IconButton,
  listTime,
  NoNotificationsArt,
  Spinner,
  Tag,
  toast,
  useLeaving,
} from '../../ui'
import { useListGlide } from '../../ui/glide'
import { messageSnippet } from '../chat/snippet'
import { useThreadUnread } from '../chat/threadUnread'
import { useSaved } from '../saved/store'
import { otherTeam } from '../teams/store'
import { ActivityLater } from './ActivityLater'
import { ActivityThreads, type ThreadUnreadState } from './ActivityThreads'
import { ApprovalActions, DECIDED_HERE, DecideActions, ICON, ReminderActions } from './NotificationActions'
import './activity.css'

type Item =
  | { kind: 'n'; key: string; at: string; n: NotificationDto }
  | { kind: 't'; key: string; at: string; thread: ThreadInboxItemDto; mentions: NotificationDto[] }

const THREAD_LIMIT = 50
const threadAt = (x: ThreadInboxItemDto) => x.latest.at(-1)?.createdAt ?? x.root.createdAt
const threadLastSeq = (x: ThreadInboxItemDto) => x.latest.at(-1)?.seq ?? x.root.seq
const threadOf = (n: NotificationDto) =>
  n.type === 'mention' && typeof n.payload.threadRootId === 'string' ? n.payload.threadRootId : null
const isUrgent = (it: Item) =>
  it.kind === 'n' && (awaitsAction(it.n) || (it.n.type === 'reminder' && !it.n.readAt))
const isItemUnread = (it: Item) => (it.kind === 't' ? it.thread.state.unread > 0 : !it.n.readAt)

/**
 * 动态 inside the messaging sidebar: 全部 / @我 / 话题 / 稍后.
 * 全部 combines notifications and unread followed threads (awaiting approvals & due reminders pinned first);
 * an unread @ in a listed thread folds into its card.
 */
export function ActivityList({
  header,
  embedded = false,
}: {
  header?: ReactNode
  /** True when the parent already mounts a persistent ShellBar above this list. */
  embedded?: boolean
}) {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const tab = useActivityMode((s) => s.tab)
  const setTab = useActivityMode((s) => s.setTab)
  const setTools = useActivityMode((s) => s.setTools)
  const [notes, setNotes] = useState<NotificationDto[] | null>(null)
  const [threads, setThreads] = useState<ThreadInboxItemDto[]>([])
  const [taskIds, setTaskIds] = useState<ReadonlySet<string>>(() => new Set())
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const loadSeq = useRef(0)
  const [bulk, setBulk] = useState<'read' | 'clear' | null>(null)
  const [threadsReadAll, setThreadsReadAll] = useState<{ run: () => Promise<void> } | null>(null)
  const handleThreadsReadAll = useCallback((fn: (() => Promise<void>) | null) => {
    setThreadsReadAll(fn ? { run: fn } : null)
  }, [])
  const [threadBar, setThreadBar] = useState<{
    unreadCount: number
    onLocate: () => void
    onReadAll: () => Promise<void>
  } | null>(null)
  const handleThreadBar = useCallback((next: ThreadUnreadState | null) => {
    setThreadBar(
      next ? { unreadCount: next.unreadCount, onLocate: next.locate, onReadAll: next.readAll } : null,
    )
  }, [])
  const { leaving, leave } = useLeaving()
  // Pushed while the list is open: these drop in on top, the loaded ones stay still.
  const arrived = useRef(new Set<string>())
  const groups = useWorkspace((s) => s.groups)
  const { unread: threadUnread } = useThreadUnread()
  const { due: savedDue } = useSaved()

  const loadThreads = useCallback(async () => {
    const { threads: list } = await api.get<ThreadInboxDto>(`/threads?unread=true&limit=${THREAD_LIMIT}`)
    // Listed once, a thread stays for this visit; new ones join while they have something new.
    // The endpoint only returns unread threads, so a listed thread absent from a complete response
    // (or newer than the page cutoff) has been read or unfollowed elsewhere.
    const tail = list.length >= THREAD_LIMIT ? list.at(-1) : undefined
    const cutoff = tail ? threadLastSeq(tail) : -1
    setThreads((prev) => {
      const fresh = new Map(list.map((x) => [x.root.id, x]))
      const kept = prev.map((x) => {
        const hit = fresh.get(x.root.id)
        if (hit) {
          if (x.state.lastReadSeq > hit.state.lastReadSeq && threadLastSeq(hit) <= x.state.lastReadSeq)
            return { ...hit, state: x.state }
          return hit
        }
        if (x.state.unread > 0 && (cutoff < 0 || threadLastSeq(x) > cutoff))
          return { ...x, state: { ...x.state, unread: 0, mentioned: false } }
        return x
      })
      const added = list.filter((x) => x.state.unread > 0 && !prev.some((p) => p.root.id === x.root.id))
      return [...added, ...kept]
    })
  }, [])

  const load = useCallback(() => {
    const seq = ++loadSeq.current
    setLoading(true)
    Promise.all([api.get<NotificationDto[]>('/notifications'), loadThreads()]).then(
      ([list]) => {
        if (seq !== loadSeq.current) return
        setNotes(list)
        setFailed(false)
        setLoading(false)
      },
      () => {
        if (seq !== loadSeq.current) return
        setFailed(true)
        setLoading(false)
      },
    )
    api
      .get<PersonalBootstrapDto>('/personal/bootstrap')
      .then((d) => setTaskIds(new Set(d.tasks.map((x) => x.id))))
      .catch(() => {})
  }, [loadThreads])

  useEffect(load, [load])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = realtime.subscribe((e) => {
      if (e.t === 'notification.new') {
        const n = e.notification
        if (otherTeam(n.teamId)) return
        arrived.current.add(n.id)
        setNotes((list) => list && [n, ...list.filter((x) => x.id !== n.id)])
      } else if (e.t === 'notification.resolved') {
        const done = new Map(e.notifications.map((n) => [n.id, n]))
        setNotes((list) => list?.map((n) => done.get(n.id) ?? n) ?? null)
      } else if (e.t === 'notification.removed') {
        const gone = new Set(e.ids)
        setNotes((list) => list?.filter((n) => !gone.has(n.id)) ?? null)
      } else if (e.t === 'thread.state') {
        const { t: _, ...state } = e
        setThreads((prev) => prev.map((x) => (x.root.id === state.rootId ? { ...x, state } : x)))
        if (state.unread > 0) {
          clearTimeout(timer)
          timer = setTimeout(() => void loadThreads().catch(() => {}), 300)
        }
      } else if (e.t === 'personal.taskUpdated') {
        setTaskIds((prev) => (prev.has(e.task.id) ? prev : new Set(prev).add(e.task.id)))
      } else if (e.t === 'personal.taskRemoved') {
        setTaskIds((prev) => {
          if (!prev.has(e.taskId)) return prev
          const next = new Set(prev)
          next.delete(e.taskId)
          return next
        })
      }
    })
    const offReconnect = realtime.onReconnect(load)
    return () => {
      clearTimeout(timer)
      off()
      offReconnect()
    }
  }, [load, loadThreads])

  const inFeed = tab === 'all' || tab === 'mentions'
  const items = inFeed ? merge(notes ?? [], threads).filter((it) => shows(it, tab)) : []
  const unreadItems = items.filter(isItemUnread)
  const prevTabRef = useRef(tab)
  const prevScrollTabRef = useRef(tab)
  const tabSwappedRef = useRef(false)
  if (prevTabRef.current !== tab) {
    prevTabRef.current = tab
    tabSwappedRef.current = true
  }
  const glide = useListGlide<HTMLDivElement>(
    items.map((x) => x.key).join(),
    '.notif__row[data-id]',
    '.activity__list',
    tab,
  )
  useEffect(() => {
    if (prevScrollTabRef.current !== tab) {
      prevScrollTabRef.current = tab
      if (glide.current) glide.current.scrollTop = 0
    }
  }, [tab, glide])
  const anyUnread = !!notes?.some((n) => !n.readAt) || threads.some((x) => x.state.unread > 0)
  const anyCleared = !!notes?.some((n) => n.readAt && !awaitsAction(n))

  const runBulk = async (kind: 'read' | 'clear', request: () => Promise<unknown>, failure: string) => {
    if (bulk) return false
    setBulk(kind)
    try {
      await request()
      return true
    } catch (e) {
      toastError(e, failure)
      return false
    } finally {
      setBulk(null)
    }
  }

  const readAll = async () => {
    const ok = await runBulk('read', () => api.post('/notifications/read-all'), t('标记已读失败'))
    if (!ok) return
    const now = new Date().toISOString()
    setNotes((list) => list?.map((n) => ({ ...n, readAt: n.readAt ?? now })) ?? null)
    useWorkspace.setState({ notifCount: 0 })
    setThreads((list) => list.map((x) => ({ ...x, state: { ...x.state, unread: 0, mentioned: false } })))
    useThreadUnread.setState({ unread: 0, mentioned: 0, groups: {} })
  }

  const readMentions = async () => {
    const mentionItems = merge(notes ?? [], threads).filter((it) => shows(it, 'mentions'))
    const notesById = new Map<string, NotificationDto>()
    const rootIds = new Set<string>()
    for (const it of mentionItems) {
      if (it.kind === 'n') {
        if (!it.n.readAt) notesById.set(it.n.id, it.n)
      } else {
        for (const m of it.mentions) {
          if (!m.readAt) notesById.set(m.id, m)
        }
        if (it.thread.state.unread > 0) rootIds.add(it.thread.root.id)
      }
    }
    const noteIds = [...notesById.keys()]
    const threadRootIds = [...rootIds]
    if (!noteIds.length && !threadRootIds.length) return
    const ok = await runBulk(
      'read',
      () =>
        Promise.all([
          ...noteIds.map((id) => api.post(`/notifications/${id}/read`)),
          ...threadRootIds.map((id) => api.put(`/messages/${id}/thread/read`, {})),
        ]),
      t('标记已读失败'),
    )
    if (!ok) return
    const now = new Date().toISOString()
    setNotes(
      (list) => list?.map((n) => (notesById.has(n.id) ? { ...n, readAt: n.readAt ?? now } : n)) ?? null,
    )
    for (const n of notesById.values()) uncount(n)
    if (rootIds.size) {
      setThreads((list) =>
        list.map((x) =>
          rootIds.has(x.root.id) ? { ...x, state: { ...x.state, unread: 0, mentioned: false } } : x,
        ),
      )
      void api
        .get<ThreadUnreadDto>('/threads/unread')
        .then((d) => useThreadUnread.setState(d))
        .catch(() => {})
    }
  }

  const clearRead = async () => {
    if (!(await runBulk('clear', () => api.del('/notifications/read'), t('清除已读失败')))) return
    const kept = (notes ?? []).filter((n) => n.readAt && awaitsAction(n)).length
    if (kept)
      toast({
        type: 'info',
        message: t('已清除 {n} 条，保留 {m} 条待处理的请求', {
          n: (notes ?? []).filter((n) => n.readAt && !awaitsAction(n)).length,
          m: kept,
        }),
      })
    setNotes((list) => list?.filter((n) => !n.readAt || awaitsAction(n)) ?? null)
    setThreads((list) => list.filter((x) => x.state.unread > 0))
  }

  const deleting = useRef(new Set<string>())
  const remove = async (n: NotificationDto) => {
    if (deleting.current.has(n.id)) return
    deleting.current.add(n.id)
    try {
      await api.del(`/notifications/${n.id}`)
    } catch (e) {
      toastError(e, t('删除通知失败'))
      return
    } finally {
      deleting.current.delete(n.id)
    }
    leave(n.id, () => setNotes((list) => list?.filter((x) => x.id !== n.id) ?? null))
    if (!n.readAt) uncount(n)
  }

  const markLocalRead = (n: NotificationDto) => {
    if (n.readAt) return
    setNotes(
      (list) => list?.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)) ?? null,
    )
    uncount(n)
  }

  const isTaskNote = (n: NotificationDto) => {
    const gid = typeof n.payload.groupId === 'string' ? n.payload.groupId : null
    return !!gid && (n.payload.groupKind === 'task' || taskIds.has(gid))
  }

  const noteHref = (n: NotificationDto) => {
    const href = notificationView(n, t.text).href
    const gid = typeof n.payload.groupId === 'string' ? n.payload.groupId : null
    if (gid && (n.payload.groupKind === 'task' || taskIds.has(gid)) && href.startsWith(`/g/${gid}`))
      return `/tasks/${gid}${href.slice(`/g/${gid}`.length)}`
    return href
  }

  const itemHref = (it: Item) =>
    it.kind === 't' ? `/g/${it.thread.groupId}?thread=${it.thread.root.id}` : noteHref(it.n)

  const openNote = (n: NotificationDto) => {
    if (!n.readAt) {
      markLocalRead(n)
      void api.post(`/notifications/${n.id}/read`).catch(() => {})
    }
    navigate(noteHref(n))
  }

  const openThread = (x: ThreadInboxItemDto, mentions?: NotificationDto[]) => {
    const msgId = mentions?.find((m) => typeof m.payload.messageId === 'string')?.payload.messageId
    if (mentions?.length) {
      const now = new Date().toISOString()
      const readIds = new Set(mentions.filter((m) => !m.readAt).map((m) => m.id))
      if (readIds.size) {
        setNotes(
          (list) => list?.map((n) => (readIds.has(n.id) ? { ...n, readAt: n.readAt ?? now } : n)) ?? null,
        )
        for (const m of mentions) if (!m.readAt) uncount(m)
      }
    }
    navigate(
      typeof msgId === 'string'
        ? `/g/${x.groupId}?thread=${x.root.id}&msg=${msgId}`
        : `/g/${x.groupId}?thread=${x.root.id}`,
    )
  }

  const locateItem = (it: Item) => (it.kind === 't' ? openThread(it.thread, it.mentions) : openNote(it.n))

  const markReadNote = async (n: NotificationDto) => {
    if (n.readAt) return
    markLocalRead(n)
    try {
      await api.post(`/notifications/${n.id}/read`)
    } catch (e) {
      toastError(e, t('标记已读失败'))
      load()
    }
  }

  const markReadThread = async (x: ThreadInboxItemDto) => {
    if (x.state.unread <= 0) return
    setThreads((list) =>
      list.map((it) =>
        it.root.id === x.root.id ? { ...it, state: { ...it.state, unread: 0, mentioned: false } } : it,
      ),
    )
    try {
      await api.put(`/messages/${x.root.id}/thread/read`, {})
    } catch (e) {
      toastError(e, t('标记已读失败'))
      void loadThreads().catch(() => {})
    }
  }

  const here = `${pathname}${search}`

  const actionsRef = useRef({ readAll, readMentions, clearRead, runBulk, threadsReadAll })
  actionsRef.current = { readAll, readMentions, clearRead, runBulk, threadsReadAll }
  const hasFeedItems = !!(notes?.length || threads.length)
  const mentionsUnreadCount = tab === 'mentions' ? unreadItems.length : 0
  const hasThreadsReadAll = !!threadsReadAll
  useEffect(() => {
    if (inFeed) {
      setTools({
        showBulk: hasFeedItems,
        busy: !!bulk,
        canReadAll: tab === 'mentions' ? mentionsUnreadCount > 0 : anyUnread,
        canClearRead: anyCleared,
        onReadAll: () =>
          void (tab === 'mentions' ? actionsRef.current.readMentions() : actionsRef.current.readAll()),
        onClearRead: () => void actionsRef.current.clearRead(),
      })
    } else if (tab === 'threads') {
      setTools({
        showBulk: hasThreadsReadAll,
        busy: !!bulk,
        canReadAll: hasThreadsReadAll,
        canClearRead: false,
        onReadAll: () => {
          const fn = actionsRef.current.threadsReadAll?.run
          if (fn) void actionsRef.current.runBulk('read', fn, t('标记已读失败'))
        },
      })
    } else {
      setTools({ showBulk: false, busy: false, canReadAll: false, canClearRead: false })
    }
    return () => setTools(null)
  }, [
    inFeed,
    tab,
    hasFeedItems,
    mentionsUnreadCount,
    hasThreadsReadAll,
    bulk,
    anyUnread,
    anyCleared,
    setTools,
  ])

  const subTabs: { value: ActivityTab; label: string; bold?: boolean; dot?: boolean }[] = [
    { value: 'all', label: t('全部#activity') },
    { value: 'mentions', label: t('@我') },
    { value: 'threads', label: t('话题#inbox'), bold: threadUnread > 0 },
    { value: 'later', label: t('稍后'), dot: savedDue > 0 },
  ]

  const unreadBar =
    inFeed && unreadItems.length > 0
      ? {
          count: unreadItems.length,
          onLocate: () => {
            const next = unreadItems.find((it) => itemHref(it) !== here) ?? unreadItems[0]
            if (next) locateItem(next)
          },
          onReadAll: () => void (tab === 'mentions' ? readMentions() : readAll()),
        }
      : tab === 'threads' && threadBar && threadBar.unreadCount > 0
        ? {
            count: threadBar.unreadCount,
            onLocate: threadBar.onLocate,
            onReadAll: () => void runBulk('read', threadBar.onReadAll, t('标记已读失败')),
          }
        : null

  const body = (
    <>
      {!embedded ? header : null}
      <div className="activity__subtabs" role="tablist" aria-label={t('筛选动态')}>
        {subTabs.map((it) => {
          const active = tab === it.value
          return (
            <button
              key={it.value}
              type="button"
              role="tab"
              aria-selected={active}
              className={cx(
                'activity__subtab',
                active && 'activity__subtab--active',
                it.bold && 'activity__subtab--bold',
              )}
              onClick={() => setTab(it.value)}
            >
              <span>{it.label}</span>
              {it.dot ? <span className="activity__subtab-dot" aria-hidden="true" /> : null}
            </button>
          )
        })}
      </div>
      {unreadBar ? (
        <div className="sidebar__unreadbar">
          <span>{t('未读 · {n}', { n: unreadBar.count })}</span>
          <span className="sidebar__unread-actions">
            <button type="button" className="sidebar__readall" onClick={unreadBar.onLocate}>
              {t('定位未读')}
            </button>
            <button
              type="button"
              className="sidebar__readall"
              disabled={!!bulk}
              onClick={unreadBar.onReadAll}
            >
              {t('全部已读#action')}
            </button>
          </span>
        </div>
      ) : null}
      <div className="sidebar__scroll activity__list" data-testid="notification-list" ref={glide}>
        <div key={tab} className={tabSwappedRef.current ? 'activity__panel ui-fade-swap' : 'activity__panel'}>
          {tab === 'threads' ? (
            <ActivityThreads onReadAllReady={handleThreadsReadAll} onUnreadStateChange={handleThreadBar} />
          ) : tab === 'later' ? (
            <ActivityLater />
          ) : failed && !notes ? (
            <div className="notif__empty">
              <Alert variant="error" title={t('动态加载失败')} retrying={loading} onRetry={load} />
            </div>
          ) : !notes ? (
            <div className="notif__empty">
              <Spinner />
            </div>
          ) : !items.length ? (
            <EmptyState compact illustration={<NoNotificationsArt />} title={t('暂无动态')} />
          ) : (
            items.map((it) =>
              it.kind === 't' ? (
                <ThreadRow
                  key={it.key}
                  item={it.thread}
                  mentioned={it.thread.state.mentioned || it.mentions.length > 0}
                  current={here === `/g/${it.thread.groupId}?thread=${it.thread.root.id}`}
                  onOpen={() => openThread(it.thread, it.mentions)}
                  onRead={() => void markReadThread(it.thread)}
                />
              ) : (
                <NoteRow
                  key={it.key}
                  n={it.n}
                  leaving={leaving.has(it.n.id)}
                  arrived={arrived.current.has(it.n.id)}
                  outside={
                    it.n.type === 'approval' &&
                    !it.n.resolvedAt &&
                    !!it.n.payload.options &&
                    !groups.some((g) => g.id === it.n.payload.groupId) &&
                    !isTaskNote(it.n)
                  }
                  onOpen={() => openNote(it.n)}
                  onRead={() => void markReadNote(it.n)}
                  onRemove={() => void remove(it.n)}
                  onSettled={() => markLocalRead(it.n)}
                />
              ),
            )
          )}
        </div>
      </div>
    </>
  )
  return embedded ? body : <div className="sidebar activity">{body}</div>
}

/** Awaiting approvals/requests & due reminders first, then newest first; unread @ in a listed thread folds into its card. */
function merge(notes: NotificationDto[], threads: ThreadInboxItemDto[]): Item[] {
  const listed = new Set(threads.map((x) => x.root.id))
  const folded = new Map<string, NotificationDto[]>()
  const out: Item[] = []
  for (const n of notes) {
    const root = threadOf(n)
    if (root && listed.has(root) && !n.readAt) folded.set(root, [...(folded.get(root) ?? []), n])
    else out.push({ kind: 'n', key: n.id, at: n.createdAt, n })
  }
  for (const x of threads) {
    const mentions = folded.get(x.root.id) ?? []
    const at = [threadAt(x), ...mentions.map((n) => n.createdAt)].sort().at(-1) ?? threadAt(x)
    out.push({ kind: 't', key: `thread:${x.root.id}`, at, thread: x, mentions })
  }
  return out.sort(
    (a, b) =>
      Number(isUrgent(b)) - Number(isUrgent(a)) ||
      Number(isItemUnread(b)) - Number(isItemUnread(a)) ||
      b.at.localeCompare(a.at),
  )
}

function shows(it: Item, filter: 'all' | 'mentions') {
  if (filter === 'all') return true
  if (it.kind === 't') return it.thread.state.mentioned || it.mentions.length > 0
  return it.n.type === 'mention'
}

/** Ahead of the server's count, which follows over realtime. */
const uncount = (n: NotificationDto) => {
  if (countsInBadge(n.type)) useWorkspace.setState((s) => ({ notifCount: Math.max(0, s.notifCount - 1) }))
}

function NoteRow({
  n,
  leaving,
  arrived,
  outside,
  onOpen,
  onRead,
  onRemove,
  onSettled,
}: {
  n: NotificationDto
  leaving: boolean
  arrived: boolean
  outside: boolean
  onOpen: () => void
  onRead: () => void
  onRemove: () => void
  onSettled: () => void
}) {
  const v = notificationView(n, t.text)
  const { icon, color } = ICON[n.type]
  const isMention = n.type === 'mention'
  const botReply = isMention && !!n.payload.botReply
  const headline = isMention && v.group ? v.group : v.label
  const showGroup = !isMention && !!v.group
  const dueReminder = n.type === 'reminder' && !n.readAt && typeof n.payload.messageId === 'string'
  return (
    <div
      data-id={n.id}
      data-new={arrived || undefined}
      data-urgent={awaitsAction(n) || dueReminder || undefined}
      aria-hidden={leaving || undefined}
      inert={leaving}
      className={cx('notif__row', leaving && 'ui-leaving')}
    >
      <div className="notif__row-inner">
        <button
          type="button"
          className={cx(
            'notif__item',
            !n.readAt ? 'notif__item--unread' : !awaitsAction(n) && 'notif__item--read',
            n.resolvedAt && 'notif__item--resolved',
          )}
          onClick={onOpen}
        >
          <span className="notif__icon" style={{ color }}>
            <Icon name={icon} />
          </span>
          <div className="notif__body">
            <div className="notif__line">
              <span className="notif__type">{headline}</span>
              {isMention && v.group ? (
                <span className={cx('activity__at', botReply && 'activity__at--bot')}>
                  {botReply ? t('Bot 回复#activity') : t('@我')}
                </span>
              ) : null}
              {n.resolvedAt ? <Tag>{t('已处理')}</Tag> : null}
              <span className="spacer" />
              <span className="notif__time">{listTime(n.createdAt)}</span>
            </div>
            <div className="notif__text" title={v.text}>
              {v.text}
            </div>
            {showGroup ? <div className="notif__group">{v.group}</div> : null}
          </div>
        </button>
        {outside ? <ApprovalActions n={n} /> : null}
        {DECIDED_HERE.has(n.type) && !n.resolvedAt ? <DecideActions n={n} /> : null}
        {dueReminder ? <ReminderActions n={n} onSettled={onSettled} /> : null}
        <div className="notif__hover-actions">
          {!n.readAt ? (
            <IconButton size="small" variant="plain" title={t('标为已读')} onClick={onRead}>
              <Icon name="check" />
            </IconButton>
          ) : null}
          <IconButton
            size="small"
            variant="plain"
            title={t('删除通知')}
            className="notif__delete"
            onClick={onRemove}
          >
            <Icon name="xmark" />
          </IconButton>
        </div>
      </div>
    </div>
  )
}

function ThreadRow({
  item,
  mentioned,
  current,
  onOpen,
  onRead,
}: {
  item: ThreadInboxItemDto
  mentioned: boolean
  current: boolean
  onOpen: () => void
  onRead: () => void
}) {
  const last = item.latest.at(-1)
  const unread = item.state.unread > 0
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (current) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [current])
  return (
    <div data-id={`thread:${item.root.id}`} className="notif__row">
      <div className="notif__row-inner">
        <button
          ref={ref}
          type="button"
          className={cx(
            'notif__item',
            unread ? 'notif__item--unread' : 'notif__item--read',
            current && 'notif__item--current',
          )}
          aria-current={current || undefined}
          onClick={onOpen}
        >
          <span className="notif__icon" style={{ color: 'var(--system-blue)' }}>
            <Icon name="thread" />
          </span>
          <div className="notif__body">
            <div className="notif__line">
              <span className="notif__type">
                {item.root.threadTitle || messageSnippet(item.root) || item.groupName}
              </span>
              {mentioned && unread ? <span className="activity__at">{t('@我')}</span> : null}
              <span className="spacer" />
              <span className="notif__time">{listTime(threadAt(item))}</span>
            </div>
            <div className="notif__text">
              {last
                ? t('{name}：{line}', { name: last.authorName, line: messageSnippet(last) })
                : messageSnippet(item.root)}
            </div>
            <div className="notif__group">
              {unread
                ? t('{n} 条新回复 · {group}', { n: item.state.unread, group: item.groupName })
                : item.groupName}
            </div>
          </div>
        </button>
        {unread ? (
          <div className="notif__hover-actions">
            <IconButton size="small" variant="plain" title={t('标为已读')} onClick={onRead}>
              <Icon name="check" />
            </IconButton>
          </div>
        ) : null}
      </div>
    </div>
  )
}
