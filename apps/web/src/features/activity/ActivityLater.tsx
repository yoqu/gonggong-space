import type { MessageDto, SavedListDto, SavedMessageDto } from '@gonggong/protocol'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { useRealtimeRefresh } from '../../lib/useRealtimeRefresh'
import {
  Alert,
  Button,
  EmptyState,
  Icon,
  IconButton,
  listTime,
  MenuButton,
  NoLaterArt,
  Presence,
  Spinner,
  toast,
  useLeaving,
} from '../../ui'
import { messageSnippet } from '../chat/snippet'
import { RemindDialog } from '../saved/SaveMenu'
import { remindLabel, remindPresets, savedApi } from '../saved/store'

type Tab = 'open' | 'done'
const PAGE = 30

const messageHref = (m: MessageDto) =>
  m.threadRootId ? `/g/${m.groupId}?thread=${m.threadRootId}&msg=${m.id}` : `/g/${m.groupId}?msg=${m.id}`

const isDue = (item: SavedMessageDto) => !!item.remindedAt && !item.doneAt

function LaterItem({
  item,
  tab,
  leaving,
  onLeave,
}: {
  item: SavedMessageDto
  tab: Tab
  leaving: boolean
  onLeave: (message: string, act: Promise<boolean>, undo: () => Promise<boolean>) => void
}) {
  const navigate = useNavigate()
  const [custom, setCustom] = useState(false)
  const [updatingRemind, setUpdatingRemind] = useState(false)
  const m = item.message
  const due = isDue(item)
  const id = m.id
  const updateRemind = async (at: Date | null) => {
    if (updatingRemind) return
    setUpdatingRemind(true)
    try {
      const ok = await savedApi.save(id, at)
      if (ok) toast({ type: 'success', message: t('已更新提醒') })
    } finally {
      setUpdatingRemind(false)
    }
  }
  return (
    <div
      data-id={`later:${id}`}
      data-due={due || undefined}
      data-testid={`later-${id}`}
      className={cx(
        'notif__row activity-later__row',
        due && 'activity-later__row--due',
        leaving && 'ui-leaving',
      )}
    >
      <div className="notif__row-inner">
        <button
          type="button"
          className={cx('notif__item', due && 'notif__item--unread')}
          onClick={() => navigate(messageHref(m))}
        >
          <span
            className="notif__icon"
            style={{ color: due ? 'var(--system-orange)' : 'var(--system-indigo)' }}
          >
            <Icon name="bookmark" />
          </span>
          <div className="notif__body">
            <div className="notif__line">
              <span className="notif__type">{item.groupName}</span>
              <span className="spacer" />
              <span className="notif__time">{listTime(m.createdAt)}</span>
            </div>
            <div className="notif__text">
              {t('{name}：{line}', { name: m.authorName, line: messageSnippet(m) })}
            </div>
            {item.remindAt && tab === 'open' ? (
              <div
                className={cx('notif__group activity-later__remind', due && 'activity-later__remind--due')}
              >
                <Icon name="clock" size={11} />
                <span>{due ? t('提醒已到期') : remindLabel(item.remindAt)}</span>
              </div>
            ) : null}
          </div>
        </button>
        <div className="notif__actions">
          {tab === 'open' ? (
            <>
              <Button
                size="small"
                variant={due ? 'primary' : 'default'}
                disabled={leaving || updatingRemind}
                onClick={() => onLeave(t('已完成'), savedApi.done(id, true), () => savedApi.done(id, false))}
              >
                {t('完成')}
              </Button>
              <MenuButton
                className="ui-btn ui-btn--small"
                portal
                disabled={leaving || updatingRemind}
                items={remindPresets().map((p) => ({ value: p.value, label: p.label }))}
                onSelect={(v) => {
                  if (v === 'remind:custom') setCustom(true)
                  else void updateRemind(remindPresets().find((p) => p.value === v)?.at ?? null)
                }}
              >
                {t('改期')}
              </MenuButton>
            </>
          ) : (
            <Button
              size="small"
              disabled={leaving || updatingRemind}
              onClick={() =>
                onLeave(t('已移回进行中'), savedApi.done(id, false), () => savedApi.done(id, true))
              }
            >
              {t('移回进行中')}
            </Button>
          )}
        </div>
        <IconButton
          size="small"
          variant="plain"
          title={t('移除')}
          className="notif__delete"
          disabled={leaving || updatingRemind}
          onClick={() =>
            onLeave(t('已移除#later'), savedApi.remove(id), () =>
              savedApi.save(id, item.remindAt ? new Date(item.remindAt) : null),
            )
          }
        >
          <Icon name="xmark" />
        </IconButton>
      </div>
      <Presence>
        {custom ? (
          <RemindDialog
            onPick={(at) => {
              setCustom(false)
              void updateRemind(at)
            }}
            onClose={() => setCustom(false)}
          />
        ) : null}
      </Presence>
    </div>
  )
}

/** Saved messages & reminders inside 动态 → 稍后: 进行中 / 已完成, due items pinned at top. */
export function ActivityLater() {
  const [tab, setTab] = useState<Tab>('open')
  const [list, setList] = useState<SavedMessageDto[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [more, setMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const { leaving, leave } = useLeaving()
  const seq = useRef(0)
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    const my = ++seq.current
    setLoading(true)
    try {
      const { items } = await api.get<SavedListDto>(`/saved?state=${tab}`)
      if (my !== seq.current) return
      setList(items)
      setMore(items.length === PAGE)
      setFailed(false)
    } catch {
      if (my === seq.current) setFailed(true)
    } finally {
      if (my === seq.current) setLoading(false)
    }
  }, [tab])

  useRealtimeRefresh(load, (e) => e.t === 'saved.changed')
  useEffect(() => {
    setList(null)
    setFailed(false)
    void load()
  }, [load])

  const older = async () => {
    const tail = list?.at(-1)
    const last = tail ? (tab === 'done' ? (tail.doneAt ?? tail.createdAt) : tail.createdAt) : null
    if (!last || loadingMore) return
    setLoadingMore(true)
    try {
      const { items } = await api.get<SavedListDto>(`/saved?state=${tab}&before=${encodeURIComponent(last)}`)
      setList((l) => [...(l ?? []), ...items])
      setMore(items.length === PAGE)
    } catch (e) {
      toastError(e)
    } finally {
      setLoadingMore(false)
    }
  }

  const leaveItem = (id: string, message: string, act: Promise<boolean>, undo: () => Promise<boolean>) => {
    leave(id, () => setList((l) => l?.filter((x) => x.message.id !== id) ?? null))
    void act.then((ok) => {
      if (!ok) return void load()
      toast({ type: 'success', message, action: { label: t('撤销#undo'), onClick: () => void undo() } })
    })
  }

  const ordered =
    tab === 'open' && list ? [...list].sort((a, b) => Number(isDue(b)) - Number(isDue(a))) : list

  return (
    <>
      <div className="activity-later__bar" role="tablist" aria-label={t('筛选稍后')}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'open'}
          className={cx('activity-later__chip', tab === 'open' && 'activity-later__chip--active')}
          onClick={() => setTab('open')}
        >
          {t('进行中')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'done'}
          className={cx('activity-later__chip', tab === 'done' && 'activity-later__chip--active')}
          onClick={() => setTab('done')}
        >
          {t('已完成')}
        </button>
      </div>
      {failed && !ordered ? (
        <div className="notif__empty">
          <Alert variant="error" title={t('稍后加载失败')} retrying={loading} onRetry={() => void load()} />
        </div>
      ) : !ordered ? (
        <div className="notif__empty">
          <Spinner />
        </div>
      ) : !ordered.length ? (
        <EmptyState
          compact
          illustration={<NoLaterArt />}
          title={tab === 'open' ? t('没有待处理的消息') : t('还没有完成的消息')}
          description={tab === 'open' ? t('在消息的更多菜单里点「稍后处理」，可以设置提醒。') : undefined}
        />
      ) : (
        <>
          {ordered.map((item) => (
            <LaterItem
              key={item.message.id}
              item={item}
              tab={tab}
              leaving={leaving.has(item.message.id)}
              onLeave={(msg, act, undo) => leaveItem(item.message.id, msg, act, undo)}
            />
          ))}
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
      )}
    </>
  )
}
