import {
  awaitsAction,
  countsInBadge,
  type NotificationDto,
  notificationView,
  type ThreadInboxDto,
  type ThreadInboxItemDto,
} from '@gonggong/protocol'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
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
  Tabs,
  Tag,
  toast,
  useLeaving,
} from '../../ui'
import { useListGlide } from '../../ui/glide'
import { messageSnippet } from '../chat/snippet'
import { useSettings } from '../settings/store'
import { otherTeam } from '../teams/store'
import { ApprovalActions, DECIDED_HERE, DecideActions, ICON } from './NotificationActions'
import './activity.css'

type Filter = 'all' | 'mentions' | 'pending'

type Item =
  | { kind: 'n'; key: string; at: string; n: NotificationDto }
  | { kind: 't'; key: string; at: string; thread: ThreadInboxItemDto; mentions: NotificationDto[] }

const threadAt = (x: ThreadInboxItemDto) => x.latest.at(-1)?.createdAt ?? x.root.createdAt
const threadOf = (n: NotificationDto) =>
  n.type === 'mention' && typeof n.payload.threadRootId === 'string' ? n.payload.threadRootId : null

/**
 * 动态 in place of the conversation list: notifications and the followed threads with new replies, newest first. An
 * unread @ in a listed thread folds into its card; a thread opened from here stays listed, no longer bold.
 */
export function ActivityList({ header }: { header?: ReactNode }) {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const [notes, setNotes] = useState<NotificationDto[] | null>(null)
  const [threads, setThreads] = useState<ThreadInboxItemDto[]>([])
  const [failed, setFailed] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')
  const [bulk, setBulk] = useState<'read' | 'clear' | null>(null)
  const { leaving, leave } = useLeaving()
  // Pushed while the list is open: these drop in on top, the loaded ones stay still.
  const arrived = useRef(new Set<string>())
  const openSettings = useSettings((s) => s.open)
  const groups = useWorkspace((s) => s.groups)

  const loadThreads = useCallback(async () => {
    const { threads: list } = await api.get<ThreadInboxDto>('/threads')
    // Listed once, a thread stays for this visit; new ones join while they have something new.
    setThreads((prev) => {
      const fresh = new Map(list.map((x) => [x.root.id, x]))
      const kept = prev.map((x) => fresh.get(x.root.id) ?? x)
      const added = list.filter((x) => x.state.unread > 0 && !prev.some((p) => p.root.id === x.root.id))
      return [...added, ...kept]
    })
  }, [])

  const load = useCallback(() => {
    setFailed(false)
    Promise.all([api.get<NotificationDto[]>('/notifications'), loadThreads()]).then(
      ([list]) => setNotes(list),
      () => setFailed(true),
    )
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
        clearTimeout(timer)
        timer = setTimeout(() => void loadThreads().catch(() => {}), 300)
      }
    })
    const offReconnect = realtime.onReconnect(load)
    return () => {
      clearTimeout(timer)
      off()
      offReconnect()
    }
  }, [load, loadThreads])

  const items = merge(notes ?? [], threads).filter((it) => shows(it, filter))
  const glide = useListGlide<HTMLDivElement>(
    items.map((x) => x.key).join(),
    '.notif__row[data-id]',
    '.activity__list',
  )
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
    const unreadThreads = threads.filter((x) => x.state.unread > 0).map((x) => x.root.id)
    const ok = await runBulk(
      'read',
      () =>
        Promise.all([
          api.post('/notifications/read-all'),
          ...unreadThreads.map((id) => api.put(`/messages/${id}/thread/read`, {})),
        ]),
      t('标记已读失败'),
    )
    if (!ok) return
    const now = new Date().toISOString()
    setNotes((list) => list?.map((n) => ({ ...n, readAt: n.readAt ?? now })) ?? null)
    useWorkspace.setState({ notifCount: 0 })
    setThreads((list) => list.map((x) => ({ ...x, state: { ...x.state, unread: 0, mentioned: false } })))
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
    // Threads read by now are cleared too: what is left is what still has something new.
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

  const openNote = (n: NotificationDto) => {
    if (!n.readAt) {
      setNotes(
        (list) => list?.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)) ?? null,
      )
      void api.post(`/notifications/${n.id}/read`).catch(() => {})
      uncount(n)
    }
    navigate(notificationView(n, t.text).href)
  }

  const openThread = (x: ThreadInboxItemDto) => navigate(`/g/${x.groupId}?thread=${x.root.id}`)
  const here = `${pathname}${search}`

  return (
    <div className="sidebar activity">
      {header}
      <div className="activity__head">
        <h2 className="activity__title">{t('动态')}</h2>
        <span className="spacer" />
        {notes?.length || threads.length ? (
          <>
            <IconButton
              size="small"
              variant="plain"
              title={t('全部标为已读')}
              disabled={!!bulk || !anyUnread}
              onClick={() => void readAll()}
            >
              <Icon name="check" />
            </IconButton>
            <IconButton
              size="small"
              variant="plain"
              title={t('清除已读')}
              disabled={!!bulk || !anyCleared}
              onClick={() => void clearRead()}
            >
              <Icon name="trash" />
            </IconButton>
          </>
        ) : null}
        <IconButton
          size="small"
          variant="plain"
          title={t('通知设置')}
          onClick={() => openSettings('notifications')}
        >
          <Icon name="gear" />
        </IconButton>
      </div>
      <div className="activity__filter">
        <Tabs
          size="sm"
          aria-label={t('筛选动态')}
          value={filter}
          onChange={setFilter}
          items={[
            { value: 'all', label: t('全部#activity') },
            { value: 'mentions', label: t('@我') },
            { value: 'pending', label: t('待处理') },
          ]}
        />
      </div>
      <div className="sidebar__scroll activity__list" data-testid="notification-list" ref={glide}>
        {failed ? (
          <div className="notif__empty">
            <Alert variant="error" title={t('动态加载失败')} onRetry={load} />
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
                onOpen={() => openThread(it.thread)}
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
                  !groups.some((g) => g.id === it.n.payload.groupId)
                }
                onOpen={() => openNote(it.n)}
                onRemove={() => void remove(it.n)}
              />
            ),
          )
        )}
      </div>
    </div>
  )
}

/** Newest first; an unread @ in a listed thread is shown by its card, not on its own. */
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
  return out.sort((a, b) => b.at.localeCompare(a.at))
}

function shows(it: Item, filter: Filter) {
  if (filter === 'all') return true
  if (it.kind === 't') return filter === 'mentions' && (it.thread.state.mentioned || it.mentions.length > 0)
  if (filter === 'mentions') return it.n.type === 'mention'
  return awaitsAction(it.n) || (it.n.type === 'reminder' && !it.n.readAt)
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
  onRemove,
}: {
  n: NotificationDto
  leaving: boolean
  arrived: boolean
  outside: boolean
  onOpen: () => void
  onRemove: () => void
}) {
  const v = notificationView(n, t.text)
  const { icon, color } = ICON[n.type]
  return (
    <div data-id={n.id} data-new={arrived || undefined} className={cx('notif__row', leaving && 'ui-leaving')}>
      <div className="notif__row-inner">
        <button
          type="button"
          className={cx(
            'notif__item',
            !n.readAt && 'notif__item--unread',
            n.resolvedAt && 'notif__item--resolved',
          )}
          onClick={onOpen}
        >
          <span className="notif__icon" style={{ color }}>
            <Icon name={icon} />
          </span>
          <div className="notif__body">
            <div className="notif__line">
              <span className="notif__type">{v.label}</span>
              {n.resolvedAt ? <Tag>{t('已处理')}</Tag> : null}
              <span className="spacer" />
              <span className="notif__time">{listTime(n.createdAt)}</span>
            </div>
            <div className="notif__text" title={v.text}>
              {v.text}
            </div>
            {v.group ? <div className="notif__group">{v.group}</div> : null}
          </div>
        </button>
        {outside ? <ApprovalActions n={n} /> : null}
        {DECIDED_HERE.has(n.type) && !n.resolvedAt ? <DecideActions n={n} /> : null}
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
  )
}

function ThreadRow({
  item,
  mentioned,
  current,
  onOpen,
}: {
  item: ThreadInboxItemDto
  mentioned: boolean
  current: boolean
  onOpen: () => void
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
          className={cx('notif__item', unread && 'notif__item--unread', current && 'notif__item--current')}
          aria-current={current || undefined}
          onClick={onOpen}
        >
          <span className="notif__icon" style={{ color: 'var(--system-blue)' }}>
            <Icon name="thread" />
          </span>
          <div className="notif__body">
            <div className="notif__line">
              <span className="notif__type">{item.root.threadTitle || item.groupName}</span>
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
      </div>
    </div>
  )
}
