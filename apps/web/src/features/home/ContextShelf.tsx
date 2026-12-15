import type { BotDto, GroupDto } from '@gonggong/protocol'
import { useRef } from 'react'
import { t } from '../../i18n'
import { cx } from '../../lib/cx'
import { Icon } from '../../ui'
import { BotAvatar } from '../bots/avatars'
import { GroupAvatar } from '../groups/GroupAvatar'
import { Picker, type PickItem } from './Picker'
import { rankBots } from './resolve'

const live = (b: BotDto) => b.presence === 'online' || b.presence === 'running'
const stateText = (b: BotDto) =>
  b.presence === 'running' ? t('运行中') : b.presence === 'online' ? t('在线') : t('离线')
const recent = (a: GroupDto, b: GroupDto) => (b.lastAt ?? '').localeCompare(a.lastAt ?? '')

function Dot({ bot }: { bot: BotDto }) {
  return (
    <span
      className={cx('home-shelf__dot', bot.presence === 'running' && 'is-running', !live(bot) && 'is-off')}
      aria-hidden="true"
    />
  )
}

export type ShelfMenu = 'chat' | 'bot' | null

/** True once `value` differs from what the shelf mounted with: only a change made here animates, not what was there. */
function useChanged(value: unknown) {
  const first = useRef(value)
  const changed = useRef(false)
  if (value !== first.current) changed.current = true
  return changed.current
}

/**
 * The strip on top of 主页's composer: which chat, which bot, and whether the task gets a thread of its own. It is the
 * one place the target changes; nothing here shows unread counts, so picking a chat does not pull you into it. The
 * bot's name is where its figure perches (`data-perch`), so the one you talk to sits right above its name.
 */
export function ContextShelf({
  groups,
  available,
  group,
  bot,
  meId,
  addressed,
  pinned,
  thread,
  menu,
  onMenu,
  onGroup,
  onBot,
  onNoBot,
  onPin,
  onThread,
  onNewBot,
}: {
  groups: GroupDto[]
  available: BotDto[]
  group: GroupDto | null
  bot: BotDto | null
  meId: string
  addressed?: BotDto[]
  pinned: boolean
  thread: boolean
  menu: ShelfMenu
  onMenu: (menu: ShelfMenu) => void
  onGroup: (id: string) => void
  onBot: (id: string) => void
  onNoBot: () => void
  onPin: (on: boolean) => void
  onThread: (on: boolean) => void
  onNewBot: () => void
}) {
  const offline = addressed?.length ? addressed.some((b) => !live(b)) : !!bot && !live(bot)
  const pinChanged = useChanged(pinned)
  const threadChanged = useChanged(thread)
  const offlineChanged = useChanged(offline)
  const chats: PickItem[] = [
    ...groups
      .filter((g) => g.kind === 'dm')
      .sort(recent)
      .map((g) => ({ g, section: t('私聊#chat') })),
    ...groups
      .filter((g) => g.kind !== 'dm')
      .sort(recent)
      .map((g) => ({ g, section: t('群聊') })),
  ].map(({ g, section }) => ({
    key: g.id,
    section,
    label: g.kind === 'dm' ? g.name : `# ${g.name}`,
    icon: <GroupAvatar group={g} size={22} />,
    selected: g.id === group?.id,
    onPick: () => onGroup(g.id),
  }))

  const inChat = group
    ? rankBots(
        available.filter((b) => group.botIds.includes(b.id)),
        meId,
      )
    : []
  const others = rankBots(
    available.filter((b) => !inChat.includes(b)),
    meId,
  )
  const botRow = (b: BotDto, section: string): PickItem => ({
    key: b.id,
    section,
    label: b.name,
    detail: [b.machineName, stateText(b)].filter(Boolean).join(' · '),
    keywords: b.agentKind,
    icon: <BotAvatar id={b.id} name={b.name} size={22} />,
    selected: b.id === bot?.id,
    onPick: () => onBot(b.id),
  })
  const botItems: PickItem[] = [
    ...inChat.map((b) => botRow(b, group?.kind === 'dm' ? t('私聊#chat') : t('本群'))),
    ...others.map((b) => botRow(b, group ? t('私聊其他 Bot') : t('我的 Bot'))),
  ]

  return (
    <div className="home-shelf" data-testid="home-shelf">
      <Picker
        label={t('选择会话')}
        items={chats}
        open={menu === 'chat'}
        onOpenChange={(o) => onMenu(o ? 'chat' : null)}
        trigger={
          <button type="button" className="home-shelf__trigger" aria-label={t('选择会话')}>
            <span className="home-shelf__label">
              {group
                ? group.kind === 'dm'
                  ? t('私聊 · {name}', { name: group.name })
                  : `# ${group.name}`
                : t('私聊')}
            </span>
            <Icon name="chevron-down" size={10} />
          </button>
        }
      />
      <Picker
        label={t('选择 Bot')}
        items={botItems}
        open={menu === 'bot'}
        onOpenChange={(o) => onMenu(o ? 'bot' : null)}
        trigger={
          <button type="button" className="home-shelf__trigger" data-perch aria-label={t('选择 Bot')}>
            {addressed?.length ? (
              <span className="home-shelf__label">
                {addressed.length === 1
                  ? addressed[0]?.name
                  : t('已 @ {count} 个 Bot', { count: addressed.length })}
              </span>
            ) : bot ? (
              <span className="home-shelf__label">
                <Dot bot={bot} />
                {bot.name}
                {pinned ? (
                  <Icon name="star" size={11} className={cx('home-shelf__pin', pinChanged && 'ui-pop-in')} />
                ) : null}
              </span>
            ) : (
              <span className="home-shelf__label home-shelf__label--muted">{t('仅发群消息')}</span>
            )}
            <Icon name="chevron-down" size={10} />
          </button>
        }
        footer={(close) => (
          <>
            {bot ? (
              <button
                type="button"
                className="home-picker__action"
                aria-pressed={pinned}
                onClick={() => {
                  onPin(!pinned)
                  close()
                }}
              >
                <Icon name="star" size={13} />
                {pinned ? t('取消默认 Agent') : t('设为默认 Agent')}
              </button>
            ) : null}
            {group && group.kind !== 'dm' && bot ? (
              <button
                type="button"
                className="home-picker__action"
                onClick={() => {
                  onNoBot()
                  close()
                }}
              >
                <Icon name="bubble" size={13} />
                {t('不 @ Bot，仅发群消息')}
              </button>
            ) : null}
            <button
              type="button"
              className="home-picker__action"
              onClick={() => {
                onNewBot()
                close()
              }}
            >
              <Icon name="plus" size={13} />
              {t('接入新的 Bot')}
            </button>
          </>
        )}
      />
      {offline ? (
        <span className={cx('home-shelf__note', offlineChanged && 'ui-fade-swap')}>
          {t('离线 · 上线后执行')}
        </span>
      ) : null}
      {bot && group && group.kind !== 'dm' ? (
        <button
          type="button"
          className="home-shelf__mode"
          aria-pressed={thread}
          title={thread ? t('每个任务单独开一个话题') : t('发到群主线')}
          onClick={() => onThread(!thread)}
        >
          <Icon name="thread" size={12} />
          <span key={String(thread)} className={threadChanged ? 'ui-fade-swap' : undefined}>
            {thread ? t('话题#home') : t('群主线')}
          </span>
        </button>
      ) : null}
    </div>
  )
}
