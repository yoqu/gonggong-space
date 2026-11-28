import type { MessageDto, SavedListDto, SavedMessageDto } from '@gonggong/protocol'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { ago, fullTime } from '../../lib/time'
import { useRealtimeRefresh } from '../../lib/useRealtimeRefresh'
import {
  Button,
  EmptyState,
  FailedArt,
  Icon,
  Mascot,
  MenuButton,
  NoLaterArt,
  Presence,
  SegmentedControl,
  toast,
  useLeaving,
} from '../../ui'
import { RemindDialog } from './SaveMenu'
import { remindLabel, remindPresets, savedApi } from './store'
import '../chat/thread-inbox.css'
import './later.css'
import { messageSnippet } from '../chat/snippet'

type Tab = 'open' | 'done'
const PAGE = 30

/** Where 跳到原消息 goes: a thread reply opens its thread. */
const messageHref = (m: MessageDto) =>
  m.threadRootId ? `/g/${m.groupId}?thread=${m.threadRootId}&msg=${m.id}` : `/g/${m.groupId}?msg=${m.id}`

const isDue = (item: SavedMessageDto) => !!item.remindedAt && !item.doneAt

function Item({
  item,
  tab,
  leaving,
  onLeave,
}: {
  item: SavedMessageDto
  tab: Tab
  leaving: boolean
  /** Takes the item off this tab at once; 撤销 in the toast runs `undo`. */
  onLeave: (message: string, act: Promise<boolean>, undo: () => Promise<boolean>) => void
}) {
  const navigate = useNavigate()
  const [custom, setCustom] = useState(false)
  const m = item.message
  const due = isDue(item)
  const id = m.id
  const updateRemind = (at: Date | null) =>
    void savedApi.save(id, at).then((ok) => {
      if (ok) toast({ type: 'success', message: t('已更新提醒') })
    })
  return (
    <article
      className={cx('thread-inbox__card later__item', leaving && 'ui-leaving')}
      data-due={due || undefined}
      data-testid={`later-${id}`}
    >
      <span className="thread-inbox__where">
        <Icon name="bookmark" size={12} />
        {item.groupName}
        {item.remindAt && tab === 'open' ? (
          <span className="later__remind" data-due={due || undefined}>
            <Icon name="clock" size={12} />
            {due ? t('提醒已到期') : remindLabel(item.remindAt)}
          </span>
        ) : null}
      </span>
      <button type="button" className="later__body" onClick={() => navigate(messageHref(m))}>
        <span className="thread-inbox__line">
          <b>{m.authorName}</b>
          <span>{messageSnippet(m)}</span>
          <time dateTime={m.createdAt} title={t('消息发于 {time}', { time: fullTime(m.createdAt) })}>
            {ago(m.createdAt)}
          </time>
        </span>
      </button>
      <span className="later__actions">
        {tab === 'open' ? (
          <>
            <Button
              size="small"
              icon="check"
              disabled={leaving}
              onClick={() => onLeave(t('已完成'), savedApi.done(id, true), () => savedApi.done(id, false))}
            >
              {t('完成')}
            </Button>
            <MenuButton
              className="ui-btn ui-btn--small"
              portal
              disabled={leaving}
              items={remindPresets().map((p) => ({ value: p.value, label: p.label }))}
              onSelect={(v) => {
                if (v === 'remind:custom') setCustom(true)
                else updateRemind(remindPresets().find((p) => p.value === v)?.at ?? null)
              }}
            >
              {t('修改提醒')}
            </MenuButton>
          </>
        ) : (
          <Button
            size="small"
            icon="undo"
            disabled={leaving}
            onClick={() =>
              onLeave(t('已移回进行中'), savedApi.done(id, false), () => savedApi.done(id, true))
            }
          >
            {t('移回进行中')}
          </Button>
        )}
        <Button size="small" variant="plain" onClick={() => navigate(messageHref(m))}>
          {t('跳到原消息#later')}
        </Button>
        <Button
          size="small"
          variant="plain"
          disabled={leaving}
          onClick={() =>
            onLeave(t('已移除#later'), savedApi.remove(id), async () => {
              const back = await savedApi.save(id, item.remindAt ? new Date(item.remindAt) : null)
              if (back && item.doneAt) await savedApi.done(id, true)
              return back
            })
          }
        >
          {t('移除')}
        </Button>
      </span>
      <Presence>
        {custom ? <RemindDialog onPick={(at) => updateRemind(at)} onClose={() => setCustom(false)} /> : null}
      </Presence>
    </article>
  )
}

/** 稍后处理: messages I saved, 进行中 newest first and 已完成 (plan 未读与通知). */
export function LaterPage({ onBack }: { onBack?: () => void }) {
  const [tab, setTab] = useState<Tab>('open')
  const [list, setList] = useState<SavedMessageDto[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [more, setMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const { leaving, leave } = useLeaving()
  // A response for the tab just left must not land on the new one.
  const seq = useRef(0)

  const load = useCallback(async () => {
    const mine = ++seq.current
    try {
      const { items } = await api.get<SavedListDto>(`/saved?state=${tab}`)
      if (mine !== seq.current) return
      setList(items)
      setMore(items.length === PAGE)
      setFailed(false)
    } catch {
      if (mine === seq.current) setFailed(true)
    }
  }, [tab])
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new tab starts from the loading view
  useEffect(() => {
    setList(null)
    setFailed(false)
  }, [tab])
  useRealtimeRefresh(load, (e) => e.t === 'saved.changed')

  const older = async () => {
    const last = list?.at(-1)
    const cursor = tab === 'done' ? last?.doneAt : last?.createdAt
    if (!cursor || loadingMore) return
    setLoadingMore(true)
    try {
      const { items } = await api.get<SavedListDto>(
        `/saved?state=${tab}&before=${encodeURIComponent(cursor)}`,
      )
      setList((l) => [...(l ?? []), ...items])
      setMore(items.length === PAGE)
    } catch (e) {
      toastError(e)
    } finally {
      setLoadingMore(false)
    }
  }

  const onLeave = (id: string) => (message: string, act: Promise<boolean>, undo: () => Promise<boolean>) => {
    leave(id, () => setList((l) => l?.filter((x) => x.message.id !== id) ?? null))
    void act.then((ok) => {
      if (!ok) return void load()
      toast({
        type: 'success',
        message,
        action: { label: t('撤销#undo'), onClick: () => void undo().then(() => load()) },
      })
    })
  }
  // Fired reminders come first: they are what needs doing now.
  const shown = list && tab === 'open' ? [...list.filter(isDue), ...list.filter((x) => !isDue(x))] : list

  return (
    <section className="works thread-inbox" aria-label={t('稍后处理')}>
      <header className="works__head">
        {onBack ? (
          <button type="button" className="pn-chathead__back" aria-label={t('返回')} onClick={onBack}>
            <Icon name="chevron-left" size={20} weight={1.8} />
          </button>
        ) : null}
        <h1 className="works__title">{t('稍后处理')}</h1>
        <SegmentedControl<Tab>
          aria-label={t('稍后处理')}
          size="small"
          value={tab}
          onChange={setTab}
          items={[
            { value: 'open', label: t('进行中') },
            { value: 'done', label: t('已完成') },
          ]}
        />
      </header>
      {failed && !list ? (
        <div className="works__center">
          <EmptyState
            illustration={<FailedArt />}
            title={t('稍后处理加载失败')}
            actions={
              <Button size="small" onClick={() => void load()}>
                {t('重试')}
              </Button>
            }
          />
        </div>
      ) : !list ? (
        <div className="works__center">
          <Mascot action="wait" size={72} label={t('加载中')} />
        </div>
      ) : !list.length ? (
        <div className="works__center">
          <EmptyState
            illustration={<NoLaterArt />}
            title={tab === 'open' ? t('没有待处理的消息') : t('还没有完成的消息')}
            description={tab === 'open' ? t('在消息的更多菜单里点「稍后处理」，可以设置提醒。') : undefined}
          />
        </div>
      ) : (
        <div className="thread-inbox__list">
          {shown?.map((item) => (
            <Item
              key={item.message.id}
              item={item}
              tab={tab}
              leaving={leaving.has(item.message.id)}
              onLeave={onLeave(item.message.id)}
            />
          ))}
          {more ? (
            <Button
              size="small"
              variant="plain"
              loading={loadingMore}
              disabled={loadingMore}
              onClick={() => void older()}
            >
              {t('加载更多')}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  )
}
