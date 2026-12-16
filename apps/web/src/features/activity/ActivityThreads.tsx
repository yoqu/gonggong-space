import type { ThreadInboxDto, ThreadInboxItemDto } from '@gonggong/protocol'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { realtime } from '../../lib/realtime'
import { useRealtimeRefresh } from '../../lib/useRealtimeRefresh'
import {
  Alert,
  Button,
  EmptyChatArt,
  EmptyState,
  Icon,
  IconButton,
  listTime,
  Spinner,
  toast,
  useLeaving,
} from '../../ui'
import { messageSnippet } from '../chat/snippet'

const threadAt = (x: ThreadInboxItemDto) => x.latest.at(-1)?.createdAt ?? x.root.createdAt

export interface ThreadUnreadState {
  unreadCount: number
  locate: () => void
  readAll: () => Promise<void>
}

/** All followed threads inside 动态 → 话题: latest reply first, with pagination and inline read / unfollow. */
export function ActivityThreads({
  onReadAllReady,
  onUnreadStateChange,
}: {
  onReadAllReady?: (fn: (() => Promise<void>) | null) => void
  onUnreadStateChange?: (state: ThreadUnreadState | null) => void
}) {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const [list, setList] = useState<ThreadInboxItemDto[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [more, setMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set())
  const seq = useRef(0)
  const busyRef = useRef<Set<string>>(new Set())
  const { leaving, leave } = useLeaving()

  const load = useCallback(async () => {
    const my = ++seq.current
    setLoading(true)
    try {
      const { threads } = await api.get<ThreadInboxDto>('/threads')
      if (my !== seq.current) return
      setList(threads)
      setMore(threads.length === 20)
      setFailed(false)
    } catch {
      if (my === seq.current) setFailed(true)
    } finally {
      if (my === seq.current) setLoading(false)
    }
  }, [])

  useEffect(
    () =>
      realtime.subscribe((e) => {
        if (e.t !== 'thread.state') return
        const { t: _, ...state } = e
        setList((l) =>
          !l
            ? l
            : state.following
              ? l.map((x) => (x.root.id === state.rootId ? { ...x, state } : x))
              : l.filter((x) => x.root.id !== state.rootId),
        )
      }),
    [],
  )

  useRealtimeRefresh(
    load,
    (e) =>
      (e.t === 'thread.state' &&
        e.following &&
        (e.unread > 0 || !list?.some((x) => x.root.id === e.rootId))) ||
      (e.t === 'message.edited' && !!list?.some((x) => x.root.id === e.message.id)),
  )

  const setItemBusy = useCallback((ids: string[], on: boolean) => {
    for (const id of ids) {
      if (on) busyRef.current.add(id)
      else busyRef.current.delete(id)
    }
    setBusyIds(new Set(busyRef.current))
  }, [])

  const markRead = useCallback(
    async (ids: string[]) => {
      const pending = ids.filter((id) => !busyRef.current.has(id))
      if (!pending.length) return
      setItemBusy(pending, true)
      const read = new Set(pending)
      setList(
        (l) =>
          l?.map((x) =>
            read.has(x.root.id) ? { ...x, state: { ...x.state, unread: 0, mentioned: false } } : x,
          ) ?? null,
      )
      try {
        await Promise.all(pending.map((id) => api.put(`/messages/${id}/thread/read`, {})))
      } catch (e) {
        toastError(e)
        void load()
      } finally {
        setItemBusy(pending, false)
      }
    },
    [load, setItemBusy],
  )

  const [readingAll, setReadingAll] = useState(false)
  const readingAllRef = useRef(false)
  const here = `${pathname}${search}`
  const unreadThreads = list?.filter((x) => x.state.unread > 0) ?? []
  const unreadIds = unreadThreads.map((x) => x.root.id)
  const unreadKey = unreadIds.join(',')

  const locateRef = useRef<() => void>(() => {})
  locateRef.current = () => {
    const target =
      unreadThreads.find((x) => `/g/${x.groupId}?thread=${x.root.id}` !== here) ?? unreadThreads[0]
    if (target) navigate(`/g/${target.groupId}?thread=${target.root.id}`)
  }
  const locate = useCallback(() => locateRef.current(), [])

  const readAllRef = useRef<() => Promise<void>>(async () => {})
  readAllRef.current = async () => {
    if (!unreadIds.length || readingAllRef.current) return
    readingAllRef.current = true
    setReadingAll(true)
    try {
      await markRead(unreadIds)
    } finally {
      readingAllRef.current = false
      setReadingAll(false)
    }
  }
  const readAll = useCallback(() => readAllRef.current(), [])

  useEffect(() => {
    const count = unreadKey ? unreadKey.split(',').length : 0
    onReadAllReady?.(unreadKey ? () => markRead(unreadKey.split(',')) : null)
    onUnreadStateChange?.(count > 0 ? { unreadCount: count, locate, readAll } : null)
    return () => {
      onReadAllReady?.(null)
      onUnreadStateChange?.(null)
    }
  }, [unreadKey, markRead, onReadAllReady, onUnreadStateChange, locate, readAll])

  const older = async () => {
    const tail = list?.at(-1)
    const last = tail ? (tail.latest.at(-1)?.seq ?? tail.root.seq) : undefined
    if (!last || loadingMore) return
    setLoadingMore(true)
    try {
      const { threads } = await api.get<ThreadInboxDto>(`/threads?before=${last}`)
      setList((l) => [...(l ?? []), ...threads])
      setMore(threads.length === 20)
    } catch (e) {
      toastError(e)
    } finally {
      setLoadingMore(false)
    }
  }

  const follow = (id: string, following: boolean) =>
    api.put(`/messages/${id}/thread/follow`, { following }).then(
      () => true,
      (e) => {
        toastError(e)
        return false
      },
    )

  const unfollow = async (id: string) => {
    if (busyRef.current.has(id)) return
    setItemBusy([id], true)
    try {
      leave(id, () => setList((l) => l?.filter((x) => x.root.id !== id) ?? null))
      if (!(await follow(id, false))) return void load()
      toast({
        type: 'success',
        message: t('已取消关注，新回复不会再出现在这里'),
        action: { label: t('撤销#undo'), onClick: () => void follow(id, true).then(() => load()) },
      })
    } finally {
      setItemBusy([id], false)
    }
  }

  if (failed && !list)
    return (
      <div className="notif__empty">
        <Alert variant="error" title={t('话题加载失败')} retrying={loading} onRetry={() => void load()} />
      </div>
    )
  if (!list)
    return (
      <div className="notif__empty">
        <Spinner />
      </div>
    )
  if (!list.length)
    return (
      <EmptyState
        compact
        illustration={<EmptyChatArt />}
        title={t('还没有关注的话题')}
        description={t('在消息上点「回复话题」，或在话题里被 @，就会出现在这里。')}
      />
    )

  return (
    <>
      {!onUnreadStateChange && unreadThreads.length > 0 ? (
        <div className="sidebar__unreadbar">
          <span>{t('未读 · {n}', { n: unreadThreads.length })}</span>
          <span className="sidebar__unread-actions">
            <button type="button" className="sidebar__readall" onClick={locate}>
              {t('定位未读')}
            </button>
            <button
              type="button"
              className="sidebar__readall"
              disabled={readingAll}
              onClick={() => void readAll()}
            >
              {t('全部已读#action')}
            </button>
          </span>
        </div>
      ) : null}
      {list.map((item) => {
        const last = item.latest.at(-1)
        const unread = item.state.unread > 0
        const current = here === `/g/${item.groupId}?thread=${item.root.id}`
        return (
          <div
            key={item.root.id}
            data-id={`thread:${item.root.id}`}
            data-unread={unread || undefined}
            className={cx('notif__row', leaving.has(item.root.id) && 'ui-leaving')}
          >
            <div className="notif__row-inner">
              <button
                type="button"
                className={cx(
                  'notif__item',
                  unread && 'notif__item--unread',
                  current && 'notif__item--current',
                )}
                aria-current={current || undefined}
                onClick={() => navigate(`/g/${item.groupId}?thread=${item.root.id}`)}
              >
                <span className="notif__icon" style={{ color: 'var(--system-blue)' }}>
                  <Icon name="thread" />
                </span>
                <div className="notif__body">
                  <div className="notif__line">
                    <span className="notif__type">
                      {item.root.threadTitle || messageSnippet(item.root) || item.groupName}
                    </span>
                    {item.state.mentioned && unread ? <span className="activity__at">{t('@我')}</span> : null}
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
              <div className="notif__hover-actions">
                {unread ? (
                  <IconButton
                    size="small"
                    variant="plain"
                    title={t('标为已读')}
                    disabled={busyIds.has(item.root.id)}
                    onClick={() => void markRead([item.root.id])}
                  >
                    <Icon name="check" />
                  </IconButton>
                ) : null}
                <IconButton
                  size="small"
                  variant="plain"
                  title={t('取消关注#thread')}
                  disabled={busyIds.has(item.root.id)}
                  onClick={() => void unfollow(item.root.id)}
                >
                  <Icon name="bell-slash" />
                </IconButton>
              </div>
            </div>
          </div>
        )
      })}
      {more ? (
        <div className="activity__more">
          <Button
            size="small"
            variant="plain"
            loading={loadingMore}
            disabled={loadingMore}
            onClick={() => void older()}
          >
            {t('加载更多')}
          </Button>
        </div>
      ) : null}
    </>
  )
}
