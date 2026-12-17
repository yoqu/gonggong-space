import { ARTIFACT_BOT_NAMES, type BotDto } from '@gonggong/protocol'
import { useEffect, useMemo, useState } from 'react'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { Icon, MenuButton, type MenuItem } from '../../ui'
import '../chat/run-config.css'
import './chips.css'

const storeKey = (artifactId: string) => `gg.canvasBot.${artifactId}`

function stored(artifactId: string) {
  try {
    return localStorage.getItem(storeKey(artifactId))
  } catch {
    return null
  }
}

export type BotUnavailableCode =
  | 'billing'
  | 'suspended'
  | 'auth'
  | 'unbound'
  | 'agent_missing'
  | 'forbidden'
  | 'offline'

export interface BotUnavailableReason {
  code: BotUnavailableCode
  label: string
  /** Hard faults that prevent triggering; offline bots can still queue once back online. */
  blocked: boolean
}

const UNAVAILABLE_ORDER: Record<BotUnavailableCode, number> = {
  offline: 0,
  billing: 1,
  suspended: 2,
  agent_missing: 2,
  auth: 3,
  unbound: 4,
  forbidden: 5,
}

/** Why `bot` is unavailable right now for `meId`, or null when ready to run. */
export function botUnavailableReason(bot: BotDto, meId?: string | null): BotUnavailableReason | null {
  if (bot.healthError === 'billing') return { code: 'billing', label: t('欠费'), blocked: true }
  if (bot.healthError === 'suspended') return { code: 'suspended', label: t('停用#status'), blocked: true }
  if (bot.healthError === 'auth') return { code: 'auth', label: t('登录失效'), blocked: true }
  if ((bot.binding ?? 'bound') !== 'bound') {
    return { code: 'unbound', label: t('未绑定#status'), blocked: true }
  }
  if (bot.presence === 'agent_missing') {
    return { code: 'agent_missing', label: t('停用#status'), blocked: true }
  }
  if (meId && bot.ownerId && bot.ownerId !== meId) {
    const scope = bot.triggerScope ?? 'all'
    if (scope === 'self' || (scope === 'list' && !(bot.triggerList ?? []).includes(meId))) {
      return { code: 'forbidden', label: t('无权限'), blocked: true }
    }
  }
  if (bot.presence === 'offline') return { code: 'offline', label: t('离线'), blocked: false }
  return null
}

function botSortKey(bot: BotDto, meId?: string | null): [number, number, number] {
  const reason = botUnavailableReason(bot, meId)
  const pref = ARTIFACT_BOT_NAMES.indexOf(bot.name)
  const prefRank = pref >= 0 ? pref : ARTIFACT_BOT_NAMES.length
  if (!reason) {
    // Available bots first: idle before busy, familiar team defaults first.
    return [0, bot.presence === 'running' ? 1 : 0, prefRank]
  }
  return [1, UNAVAILABLE_ORDER[reason.code], prefRank]
}

/** Sorts all team Bots with available ones first, followed by offline and faulted/blocked ones. */
export function sortArtifactBots(bots: BotDto[], meId?: string | null): BotDto[] {
  return bots
    .map((bot, index) => ({ bot, index, key: botSortKey(bot, meId) }))
    .sort((a, b) => {
      for (let i = 0; i < 3; i++) {
        if (a.key[i]! !== b.key[i]!) return a.key[i]! - b.key[i]!
      }
      return a.index - b.index
    })
    .map((x) => x.bot)
}

/**
 * Whether a Bot belongs to the system/platform pool offered on the prototype canvas.
 * Keeps platform-owned (sysadmin) Bots and built-in ARTIFACT_BOT_NAMES while excluding regular members' personal Bots.
 */
export function isPlatformCanvasBot(bot: BotDto, meId?: string | null): boolean {
  const platform = bot.ownerRole === 'sysadmin' || ARTIFACT_BOT_NAMES.includes(bot.name)
  if (!platform) return false
  if (meId && bot.ownerId && bot.ownerId !== meId && bot.triggerScope === 'self') return false
  return true
}

/** Platform/system Bots ordered with available ones first, whatever the group. */
export function useArtifactBots() {
  const all = useWorkspace((s) => s.bots)
  const meId = useSession((s) => s.user?.id ?? null)
  return useMemo(
    () =>
      sortArtifactBots(
        all.filter((b) => isPlatformCanvasBot(b, meId)),
        meId,
      ),
    [all, meId],
  )
}

/** Picks the preferred selectable Bot when present, else prefers an available Bot before an offline fallback. */
export function pickDefaultBot(
  options: BotDto[],
  preferredId?: string | null,
  meId?: string | null,
): BotDto | null {
  if (preferredId) {
    const picked = options.find((b) => b.id === preferredId)
    if (picked && !botUnavailableReason(picked, meId)?.blocked) return picked
  }
  return (
    options.find((b) => !botUnavailableReason(b, meId)) ??
    options.find((b) => !botUnavailableReason(b, meId)?.blocked) ??
    null
  )
}

const LAST_KEY = 'gg.works.newBot'

/** The Bot last picked on any canvas: a new work starts with it. */
export function lastWorkBot() {
  try {
    return localStorage.getItem(LAST_KEY)
  } catch {
    return null
  }
}

export function rememberCanvasBot(artifactId: string, botId: string) {
  try {
    localStorage.setItem(storeKey(artifactId), botId)
    localStorage.setItem(LAST_KEY, botId)
  } catch {}
}

/**
 * The Bot the canvas's composer sends to: the member's last pick on this artifact (when still usable),
 * else the first available team Bot.
 */
export function useCanvasBot(artifactId: string) {
  const options = useArtifactBots()
  const meId = useSession((s) => s.user?.id ?? null)
  const [picked, setPicked] = useState(() => stored(artifactId))
  useEffect(() => {
    setPicked(stored(artifactId))
  }, [artifactId])
  const bot = pickDefaultBot(options, picked, meId)
  const pick = (id: string) => {
    setPicked(id)
    rememberCanvasBot(artifactId, id)
  }
  return { bot, options, pick }
}

export function CanvasBotPicker({
  bot,
  options,
  onPick,
}: {
  bot: BotDto | null
  options: BotDto[]
  onPick: (id: string) => void
}) {
  const meId = useSession((s) => s.user?.id ?? null)
  const sorted = useMemo(() => sortArtifactBots(options, meId), [options, meId])

  if (!sorted.length) {
    return (
      <span className="run-config">
        <button
          type="button"
          className="run-config__chip"
          aria-label={t('执行的 Bot')}
          disabled
          title={t('当前团队暂无可用于创作作品的 Bot')}
        >
          <span className="run-config__label">{t('暂无可用 Bot')}</span>
        </button>
      </span>
    )
  }

  const available: BotDto[] = []
  const unavailable: { bot: BotDto; reason: BotUnavailableReason }[] = []
  for (const b of sorted) {
    const reason = botUnavailableReason(b, meId)
    if (reason) unavailable.push({ bot: b, reason })
    else available.push(b)
  }

  const items: MenuItem[] = []
  if (available.length) {
    items.push({ header: unavailable.length ? t('可用') : t('执行的 Bot') })
    for (const b of available) {
      items.push({
        label: b.name,
        value: b.id,
        checked: b.id === bot?.id,
        radio: true,
        shortcut: b.presence === 'running' ? t('运行中') : undefined,
      })
    }
  }
  if (unavailable.length) {
    if (available.length) items.push({ separator: true })
    items.push({ header: t('不可用') })
    for (const { bot: b, reason } of unavailable) {
      items.push({
        label: b.name,
        value: b.id,
        checked: b.id === bot?.id,
        radio: true,
        disabled: reason.blocked,
        shortcut: reason.label,
        title: `${b.name}（${reason.label}）`,
      })
    }
  }

  const activeReason = bot ? botUnavailableReason(bot, meId) : null
  const label = bot ? bot.name : t('暂无可用 Bot')
  const dotClass =
    !bot || activeReason?.blocked ? 'art-bot-dot--error' : activeReason ? 'art-bot-dot--offline' : null
  const dotLabel = activeReason?.label ?? t('不可用')
  const title = !bot
    ? t('当前团队暂无可用于创作作品的 Bot')
    : activeReason
      ? `${label}（${activeReason.label}）`
      : label

  return (
    <span className="run-config">
      <MenuButton
        className="run-config__chip"
        aria-label={t('执行的 Bot')}
        align="end"
        portal
        placement="above"
        title={title}
        items={items}
        onSelect={onPick}
      >
        {dotClass ? <span className={dotClass} role="img" aria-label={dotLabel} /> : null}
        <span className="run-config__label">{label}</span>
        <Icon name="chevron-updown" size={10} weight={2.2} />
      </MenuButton>
    </span>
  )
}
