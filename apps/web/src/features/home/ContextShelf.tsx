import type { BotDto, GroupDto } from '@gonggong/protocol'
import { t } from '../../i18n'
import { cx } from '../../lib/cx'
import { Icon, type MenuItem, PullDownButton } from '../../ui'
import { rankBots } from './resolve'

const live = (b: BotDto) => b.presence === 'online' || b.presence === 'running'

const chatName = (g: GroupDto) => (g.kind === 'dm' ? t('私聊 · {name}', { name: g.name }) : `# ${g.name}`)

function Dot({ bot }: { bot: BotDto }) {
  return (
    <span
      className={cx('home-shelf__dot', bot.presence === 'running' && 'is-running', !live(bot) && 'is-off')}
      aria-hidden="true"
    />
  )
}

/**
 * The strip on top of 主页's composer: which chat, which bot, and whether the task gets a thread of its own. It is the
 * one place the target changes; nothing here shows unread counts, so picking a chat does not pull you into it.
 */
export function ContextShelf({
  groups,
  available,
  group,
  bot,
  meId,
  pinned,
  thread,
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
  pinned: boolean
  thread: boolean
  onGroup: (id: string) => void
  onBot: (id: string) => void
  onNoBot: () => void
  onPin: (on: boolean) => void
  onThread: (on: boolean) => void
  onNewBot: () => void
}) {
  const chats = groups.filter((g) => g.kind !== 'dm')
  const dms = groups.filter((g) => g.kind === 'dm')
  const groupItems: MenuItem[] = [
    ...(chats.length ? [{ header: t('群聊') }] : []),
    ...chats.map((g) => ({ label: `# ${g.name}`, value: g.id, checked: g.id === group?.id, radio: true })),
    ...(dms.length ? [{ header: t('私聊#chat') }] : []),
    ...dms.map((g) => ({ label: g.name, value: g.id, checked: g.id === group?.id, radio: true })),
  ]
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
  const botItem = (b: BotDto): MenuItem => ({
    label: (
      <span className="home-shelf__bot">
        <Dot bot={b} />
        <span>{b.name}</span>
        {b.machineName ? <span className="home-shelf__machine">{b.machineName}</span> : null}
      </span>
    ),
    value: `bot:${b.id}`,
    checked: b.id === bot?.id,
    radio: true,
  })
  const botItems: MenuItem[] = [
    ...(inChat.length && group?.kind !== 'dm' ? [{ header: t('本群') }] : []),
    ...inChat.map(botItem),
    ...(others.length ? [{ header: group ? t('私聊其他 Bot') : t('我的 Bot') }] : []),
    ...others.map(botItem),
    { separator: true as const },
    ...(bot ? [{ label: t('设为默认 Agent'), value: 'pin', checked: pinned }] : []),
    ...(group && group.kind !== 'dm'
      ? [{ label: t('不 @ Bot，仅发群消息'), value: 'none', checked: !bot }]
      : []),
    { label: t('接入新的 Bot'), value: 'new', icon: 'plus' as const },
  ]
  return (
    <div className="home-shelf" data-testid="home-shelf">
      <PullDownButton
        size="small"
        variant="plain"
        aria-label={t('选择会话')}
        label={<span className="home-shelf__label">{group ? chatName(group) : t('私聊')}</span>}
        items={groupItems.length ? groupItems : [{ label: t('还没有会话'), disabled: true }]}
        onSelect={onGroup}
      />
      <PullDownButton
        size="small"
        variant="plain"
        aria-label={t('选择 Bot')}
        label={
          bot ? (
            <span className="home-shelf__label">
              <Dot bot={bot} />
              {bot.name}
              {pinned ? <Icon name="star" size={11} className="home-shelf__pin" /> : null}
            </span>
          ) : (
            <span className="home-shelf__label home-shelf__label--muted">{t('仅发群消息')}</span>
          )
        }
        items={botItems}
        onSelect={(v) => {
          if (v === 'pin') onPin(!pinned)
          else if (v === 'none') onNoBot()
          else if (v === 'new') onNewBot()
          else if (v.startsWith('bot:')) onBot(v.slice(4))
        }}
      />
      {bot && !live(bot) ? <span className="home-shelf__note">{t('离线 · 上线后执行')}</span> : null}
      {bot && group?.kind !== 'dm' && group ? (
        <button
          type="button"
          className="home-shelf__mode"
          aria-pressed={thread}
          title={thread ? t('每个任务单独开一个话题') : t('发到群主线')}
          onClick={() => onThread(!thread)}
        >
          <Icon name="thread" size={12} />
          {thread ? t('话题#home') : t('群主线')}
        </button>
      ) : null}
    </div>
  )
}
