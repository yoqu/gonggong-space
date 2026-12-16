import type { GroupDto, GroupThreadItemDto, GroupThreadsDto } from '@gonggong/protocol'
import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { toastError } from '../../lib/errors'
import { realtime } from '../../lib/realtime'
import { ago } from '../../lib/time'
import {
  AvatarGroup,
  Badge,
  Button,
  EmptyChatArt,
  EmptyState,
  FailedArt,
  Mascot,
  PanelHead,
  paletteColor,
  SearchField,
  Spinner,
  Tag,
  useEscape,
} from '../../ui'
import { openThread } from './thread'
import { useThreadLayout, useThreadSideFits } from './threadLayout'
import { useThreadLive, useThreadPeople } from './threadSummary'
import './group-threads.css'
import { messageSnippet } from './snippet'

const REFRESH_MS = 300
const NEAR_END_PX = 80
/** A group's search while one of its results is open: back from the thread finds it again. */
const keptQuery = new Map<string, string>()

function Row({ item, live, onOpen }: { item: GroupThreadItemDto; live: boolean; onOpen: () => void }) {
  const { root, state } = item
  const people = useThreadPeople(root.groupId, root.thread?.participants)
  const mentioned = state.mentioned
  return (
    <button
      type="button"
      className="group-threads__row"
      data-testid="group-thread"
      data-unread={state.unread > 0 || undefined}
      style={{ '--thread-hue': paletteColor(root.id) } as CSSProperties}
      onClick={() => {
        onOpen()
        openThread(root.id, true)
      }}
    >
      <span className="group-threads__top">
        {mentioned ? <span className="group-threads__at">{t('[有人@我] ')}</span> : null}
        <b>{root.authorName}</b>
        {root.thread ? <time dateTime={root.thread.lastReplyAt}>{ago(root.thread.lastReplyAt)}</time> : null}
      </span>
      {root.threadTitle ? <span className="group-threads__title">{root.threadTitle}</span> : null}
      <span className="group-threads__text">{messageSnippet(root)}</span>
      <span className="group-threads__meta">
        <AvatarGroup people={people} size={20} max={3} />
        <span>{t('{n} 条回复', { n: root.thread?.replyCount ?? 0 })}</span>
        {live ? (
          <Tag tone="blue" icon="bolt">
            {t('Bot 回复中')}
          </Tag>
        ) : null}
        <Badge count={state.unread} />
      </span>
    </button>
  )
}

type ThreadsView = 'failed' | 'loading' | 'none' | 'empty' | 'list'
const rowsView = (rows: GroupThreadItemDto[], query: string): ThreadsView =>
  rows.length ? 'list' : query ? 'none' : 'empty'

/** 话题 of one group in the chat's right rail: bots at work first, then the latest reply first. */
export function GroupThreads({ group, onClose }: { group: GroupDto; onClose: () => void }) {
  useEscape(onClose)
  const [first, setFirst] = useState<GroupThreadsDto | null>(null)
  // Pages loaded further down stay while the first page refreshes.
  const [rest, setRest] = useState<{ threads: GroupThreadItemDto[]; next: number | null } | null>(null)
  const [failed, setFailed] = useState(false)
  const [moreFailed, setMoreFailed] = useState(false)
  const loadingMore = useRef(false)
  const shown = useRef(new Set<string>())
  const liveRoots = useThreadLive((s) => s.roots)
  const [q, setQ] = useState(() => keptQuery.get(group.id) ?? '')
  const qRef = useRef(q)
  qRef.current = q
  const keep = useRef(false)
  useEffect(() => {
    keptQuery.delete(group.id)
    return () => {
      if (keep.current) keptQuery.set(group.id, qRef.current)
    }
  }, [group.id])
  // Esc clears a search before it closes the panel.
  useEscape(() => setQ(''), q !== '')
  const query = q.trim()
  const url = `/groups/${group.id}/threads${query ? `?q=${encodeURIComponent(query)}` : ''}`
  const urlRef = useRef(url)
  urlRef.current = url

  // Another search (or clearing it) starts over from its own first page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset whenever the query changes
  useEffect(() => {
    setFirst(null)
    setRest(null)
    setFailed(false)
    setMoreFailed(false)
  }, [url])

  const firstRef = useRef(first)
  firstRef.current = first
  const refresh = useCallback(async () => {
    try {
      const page = await api.get<GroupThreadsDto>(url)
      if (urlRef.current !== url) return
      // Threads pushed off the first page by newer ones stay among the pages loaded further down.
      const old = firstRef.current?.threads ?? []
      setRest(
        (r) =>
          r && { ...r, threads: [...new Map([...r.threads, ...old].map((x) => [x.root.id, x])).values()] },
      )
      setFirst(page)
      setFailed(false)
    } catch {
      if (urlRef.current === url) setFailed(true)
    }
  }, [url])
  const list =
    first &&
    [...new Map([...(rest?.threads ?? []), ...first.threads].map((x) => [x.root.id, x])).values()].sort(
      (a, b) => (b.root.thread?.lastReplyAt ?? '').localeCompare(a.root.thread?.lastReplyAt ?? ''),
    )
  const next = rest ? rest.next : (first?.next ?? null)
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  // biome-ignore lint/correctness/useExhaustiveDependencies: liveRoots changing (a bot starts or ends) re-orders the list
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const later = () => {
      clearTimeout(timer)
      timer = setTimeout(() => void refreshRef.current(), REFRESH_MS)
    }
    later()
    const off = realtime.subscribe((e) => {
      if (e.t === 'thread.state' && e.groupId === group.id) later()
      else if (e.t === 'thread.updated' && e.groupId === group.id) later()
      // A rename of a listed thread.
      else if (e.t === 'message.edited' && shown.current.has(e.message.id)) later()
    })
    const offReconnect = realtime.onReconnect(later)
    return () => {
      clearTimeout(timer)
      off()
      offReconnect()
    }
  }, [group.id, liveRoots, url])

  const more = async () => {
    if (next === null || loadingMore.current) return
    loadingMore.current = true
    setMoreFailed(false)
    const from = url
    try {
      const page = await api.get<GroupThreadsDto>(`${url}${query ? '&' : '?'}cursor=${next}`)
      if (urlRef.current !== from) return
      setRest((r) => ({ threads: [...(r?.threads ?? []), ...page.threads], next: page.next }))
    } catch {
      if (urlRef.current === from) setMoreFailed(true)
    } finally {
      loadingMore.current = false
    }
  }

  const isLive = (x: GroupThreadItemDto) => x.live || liveRoots.has(x.root.id)
  const rows = list && [
    ...list.filter(isLive),
    ...list.filter((x) => !isLive(x) && x.state.unread > 0),
    ...list.filter((x) => !isLive(x) && x.state.unread <= 0),
  ]
  shown.current = new Set(rows?.map((x) => x.root.id))
  // While another query loads, the last settled view stays (dimmed) so typing doesn't flash the list away and back.
  const settled: ThreadsView = failed && !list ? 'failed' : !rows ? 'loading' : rowsView(rows, query)
  const lastSettled = useRef<{ groupId: string; view: ThreadsView; rows: GroupThreadItemDto[] } | null>(null)
  if (lastSettled.current?.groupId !== group.id || settled === 'failed') lastSettled.current = null
  const stale = settled === 'loading' ? lastSettled.current : null
  if (rows && settled !== 'failed') lastSettled.current = { groupId: group.id, view: settled, rows }
  const busy = !!stale
  const view = stale ? stale.view : settled
  const shownRows = (stale ? stale.rows : rows) ?? []
  const unreadRows = shownRows.filter((x) => x.state.unread > 0)
  const [markingAll, setMarkingAll] = useState(false)
  const readAllThreads = async () => {
    const ids = unreadRows.map((x) => x.root.id)
    if (!ids.length || markingAll) return
    setMarkingAll(true)
    const idSet = new Set(ids)
    const clear = (items: GroupThreadItemDto[]) =>
      items.map((x) =>
        idSet.has(x.root.id) ? { ...x, state: { ...x.state, unread: 0, mentioned: false } } : x,
      )
    setFirst((f) => f && { ...f, threads: clear(f.threads) })
    setRest((r) => r && { ...r, threads: clear(r.threads) })
    try {
      await Promise.all(ids.map((id) => api.put(`/messages/${id}/thread/read`, {})))
    } catch (e) {
      toastError(e)
      void refresh()
    } finally {
      setMarkingAll(false)
    }
  }
  const mobile = useIsMobile()
  const layout = useThreadLayout()
  const sideFits = useThreadSideFits()
  const inChatsPlace = !mobile && (layout === 'replace' || !sideFits)

  return (
    <aside className="pn-threadpanel group-threads" aria-label={t('本群话题')}>
      <PanelHead
        onClose={inChatsPlace ? undefined : onClose}
        onBack={inChatsPlace ? onClose : undefined}
        backLabel={t('返回群聊')}
        closeLabel={t('关闭话题')}
      >
        <div className="pn-threadpanel__titles">
          <span>{t('话题#inbox')}</span>
          <span className="pn-threadpanel__sub">{`# ${group.name}`}</span>
        </div>
      </PanelHead>
      <SearchField className="group-threads__search" placeholder={t('搜索话题')} value={q} onChange={setQ} />
      {view === 'list' && unreadRows.length > 0 ? (
        <div className="group-threads__unreadbar">
          <span>{t('{n} 个未读', { n: unreadRows.length })}</span>
          <span className="sidebar__unread-actions">
            <button
              type="button"
              className="sidebar__readall"
              onClick={() => {
                const first = unreadRows[0]
                if (!first) return
                keep.current = true
                openThread(first.root.id, true)
              }}
            >
              {t('定位未读')}
            </button>
            <button
              type="button"
              className="sidebar__readall"
              disabled={markingAll}
              onClick={() => void readAllThreads()}
            >
              {t('全部已读#action')}
            </button>
          </span>
        </div>
      ) : null}
      {view === 'failed' ? (
        <div key="failed" className="group-threads__center ui-panel-swap">
          <EmptyState
            bare
            illustration={<FailedArt />}
            title={t('话题加载失败')}
            actions={
              <Button size="small" onClick={() => void refresh()}>
                {t('重试')}
              </Button>
            }
          />
        </div>
      ) : view === 'loading' ? (
        <div key="loading" className="group-threads__center ui-panel-swap">
          <Mascot action="wait" size={56} label={t('加载中')} />
        </div>
      ) : view === 'none' ? (
        <div key="none" className="group-threads__center ui-panel-swap">
          <EmptyState bare illustration={<EmptyChatArt />} title={t('没有匹配的话题')} />
        </div>
      ) : view === 'empty' ? (
        <div key="empty" className="group-threads__center ui-panel-swap">
          <EmptyState
            bare
            illustration={<EmptyChatArt />}
            title={t('还没有话题')}
            description={t('在任意消息上选择「回复话题」即可开始')}
          />
        </div>
      ) : (
        <div
          key="list"
          className="group-threads__list"
          aria-busy={busy || undefined}
          onScroll={(e) => {
            if (moreFailed) return
            const el = e.currentTarget
            if (el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END_PX) void more()
          }}
        >
          {shownRows.map((x) => (
            <Row
              key={x.root.id}
              item={x}
              live={isLive(x)}
              onOpen={() => {
                keep.current = true
              }}
            />
          ))}
          {moreFailed ? (
            <div className="group-threads__more-err">
              <span>{t('加载更多失败')}</span>
              <Button size="small" variant="plain" onClick={() => void more()}>
                {t('重试')}
              </Button>
            </div>
          ) : next !== null ? (
            <Spinner />
          ) : null}
        </div>
      )}
    </aside>
  )
}
