import { type BotDto, fitEffort, type GroupDto, parseMentions, type RunConfigPick } from '@gonggong/protocol'
import { useLayoutEffect, useRef, useState } from 'react'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { Icon, MenuButton, type MenuItem, useLeaving } from '../../ui'
import { agentLabel, effortOptions, modelOptions, useBotCatalog, withModel } from '../bots/AgentConfig'
import { BotAvatar } from '../bots/avatars'
import { PRESENCE } from '../bots/model'
import { DeviceArt } from './DeviceArt'
import './run-config.css'

export type Picks = Record<string, RunConfigPick>

const READ_ONLY = t('只有 Bot 主人或群管理员可以切换')

/** Bots mentioned in `draft`, in order of appearance. */
export function mentionedBots(draft: string, bots: BotDto[]) {
  const byId = new Map(bots.map((bot) => [bot.id, bot]))
  return parseMentions(draft, bots).flatMap((id) => {
    const bot = byId.get(id)
    return bot ? [bot] : []
  })
}

/** Plan M1: the bot owner or a group admin; anyone in a DM, personal task, or unstaged personal prompt. */
export function useCanConfigure(group: GroupDto | undefined) {
  const me = useSession((s) => s.user)
  const admin =
    !group ||
    group.kind === 'dm' ||
    group.kind === 'task' ||
    !!group.members.find((m) => m.userId === me?.id)?.isAdmin
  return (bot: BotDto) => admin || bot.ownerId === me?.id
}

/** Compact Bot selector for personal tasks (owned + shared bots with live presence dot; no auto/smart routing). */
export function TaskBotPicker({
  bot,
  options,
  onPick,
}: {
  bot: BotDto | null
  options: BotDto[]
  onPick: (id: string) => void
}) {
  const machines = useWorkspace((s) => s.machines)
  if (!options.length) {
    return (
      <span className="run-config">
        <button type="button" className="run-config__chip" aria-label={t('执行的 Bot')} disabled>
          <span className="run-config__label">{t('暂无可用 Bot')}</span>
        </button>
      </span>
    )
  }
  const label = bot?.name ?? t('选择 Bot')
  const state = bot ? PRESENCE[bot.presence] : null
  const groups = new Map<string | null, BotDto[]>()
  for (const option of options) {
    const key = option.machineId ?? (option.machineName && `name:${option.machineName}`)
    const group = groups.get(key)
    if (group) group.push(option)
    else groups.set(key, [option])
  }
  const items: MenuItem[] = [{ header: t('执行的 Bot') }]
  for (const [id, bots] of groups) {
    const machine = machines.find((m) => m.id === id)
    const name = bots[0]?.machineName || machine?.name || t('未知设备')
    items.push({
      header: (
        <span className="task-device">
          <DeviceArt name={`${name} ${machine?.hostname ?? ''}`} />
          <span title={name}>{name}</span>
          <small>{bots.length}</small>
        </span>
      ),
    })
    for (const b of bots) {
      const presence = PRESENCE[b.presence]
      items.push({
        icon: <BotAvatar id={b.id} name={b.name} size={22} />,
        label: (
          <span className="task-bot-row">
            <span>{b.name}</span>
            <i className="task-bot-dot" style={{ background: presence.color }} />
            <small>{presence.label}</small>
          </span>
        ),
        title: `${b.name} · ${name}`,
        value: b.id,
        checked: b.id === bot?.id,
        radio: true,
      })
    }
  }
  return (
    <span className="run-config">
      <MenuButton
        className="run-config__chip"
        aria-label={t('执行的 Bot')}
        align="end"
        portal
        placement="above"
        title={state ? `${label} · ${state.label}` : label}
        items={items}
        onSelect={onPick}
      >
        {state ? (
          <span
            className="task-bot-dot"
            style={{ background: state.color }}
            role="img"
            aria-label={state.label}
          />
        ) : null}
        <span className="run-config__label">{label}</span>
        <Icon name="chevron-updown" size={10} weight={2.2} />
      </MenuButton>
    </span>
  )
}

/**
 * Model and thought level of each mentioned bot, under the input (plan M2): a pick applies to this message only;
 * 设为本群默认 saves it for the group.
 */
export function RunConfigChips({
  group,
  bots,
  picks,
  onChange,
  bare = false,
}: {
  group: GroupDto
  bots: BotDto[]
  picks: Picks
  onChange: (picks: Picks) => void
  /** The model only, without the bot's name (the canvas's composer, always to its bot). */
  bare?: boolean
}) {
  const canConfigure = useCanConfigure(group)
  const set = (botId: string, next: Picks[string] | null) => {
    const rest = { ...picks }
    delete rest[botId]
    onChange(next ? { ...rest, [botId]: next } : rest)
  }
  const { shown, leaving } = useDeparting(bots)
  if (!shown.length) return null
  return (
    <span className="run-config">
      {shown.map((bot) => (
        <RunConfigChip
          key={bot.id}
          group={group}
          bot={bot}
          pick={picks[bot.id]}
          editable={canConfigure(bot)}
          onPick={(next) => set(bot.id, next)}
          bare={bare}
          leaving={leaving.has(bot.id)}
        />
      ))}
    </span>
  )
}

/**
 * A chip whose bot is no longer mentioned stays in its place a moment, shrinking away (`.ui-pop-out`). Only on a pure
 * removal: when another bot takes its place, the newcomer pops in alone instead of both sharing the row.
 */
function useDeparting(bots: BotDto[]) {
  const [lingering, setLingering] = useState<{ bot: BotDto; at: number }[]>([])
  const last = useRef(bots)
  const { leave } = useLeaving()
  // Before paint, so the chip never blinks out for a frame before it starts leaving.
  useLayoutEffect(() => {
    const was = last.current
    last.current = bots
    const ids = new Set(bots.map((b) => b.id))
    if (bots.some((b) => !was.some((w) => w.id === b.id))) {
      setLingering((l) => (l.length ? [] : l))
      return
    }
    const left = was.flatMap((bot, at) => (ids.has(bot.id) ? [] : [{ bot, at }]))
    if (!left.length) return
    setLingering((l) => [...l, ...left])
    for (const { bot } of left) leave(bot.id, () => setLingering((l) => l.filter((x) => x.bot !== bot)))
  }, [bots, leave])
  const shown = [...bots]
  for (const { bot, at } of lingering) shown.splice(Math.min(at, shown.length), 0, bot)
  return { shown, leaving: new Set(lingering.map((x) => x.bot.id)) }
}

/**
 * The picks offered are those of the bot's next session, asked of its machine (its provider's models). A message
 * pick may be saved as the group default; a scheduled task keeps its own.
 */
export function RunConfigChip({
  group,
  bot,
  pick,
  editable = true,
  onPick,
  scope = 'message',
  bare = false,
  leaving = false,
}: {
  group?: GroupDto
  bot: BotDto
  pick: RunConfigPick | undefined
  editable?: boolean
  onPick: (next: RunConfigPick | null) => void
  scope?: 'message' | 'schedule' | 'webhook'
  bare?: boolean
  /** On its way out (RunConfigChips): shrinks away in place. */
  leaving?: boolean
}) {
  const message = scope === 'message'
  const state = useWorkspace((s) => (group ? s.botStates[group.id]?.[bot.id] : undefined))
  const live = useBotCatalog(bot.id)
  const catalog = live ? live.catalog : bot.catalog
  const saved = { model: state?.model ?? bot.model, effort: state?.effort ?? bot.effort }
  const model = pick?.model !== undefined ? pick.model : saved.model
  const effort = fitEffort(catalog, model, pick?.effort !== undefined ? pick.effort : saved.effort)
  const label = agentLabel(catalog, model ?? catalog?.current ?? null, effort)
  const text = message && !bare ? `${bot.name} · ${label}` : label
  const name = t('{name} 的模型与推理强度', { name: bot.name })
  if (!editable || !live)
    return (
      <MenuButton
        className={cx('run-config__chip', leaving ? 'ui-pop-out' : 'ui-pop-in')}
        aria-label={name}
        title={
          !editable ? READ_ONLY : !live ? t('正在读取可选模型…') : (live.error ?? t('电脑尚未上报可选模型'))
        }
        disabled
        items={[]}
        onSelect={() => {}}
      >
        <span className="run-config__label">{text}</span>
      </MenuButton>
    )
  const available = live.catalog
  const set = (next: RunConfigPick) => {
    const same =
      (next.model === undefined || next.model === saved.model) &&
      (next.effort === undefined || next.effort === saved.effort)
    onPick(same ? null : next)
  }
  const save = () => {
    if (!group) return
    void api
      .put(`/groups/${group.id}/bots/${bot.id}/config`, { model, effort })
      .then(() => set({}))
      .catch(toastError)
  }
  const efforts = effortOptions(available, model)
  const items: MenuItem[] = [
    { header: t('模型') },
    ...(available ? modelOptions(available, model) : []).map((o) => ({
      label: o.label,
      value: `m:${o.value}`,
      checked: (model ?? '') === o.value,
    })),
    ...(!available
      ? [{ label: live.error ?? t('电脑尚未上报可选模型'), value: 'unavailable', disabled: true }]
      : []),
    { label: t('刷新模型'), value: 'refresh', disabled: live.refresh.busy },
    ...(efforts.length
      ? [
          { separator: true as const },
          { header: t('推理强度') },
          ...efforts
            .slice(1)
            .map((o) => ({ label: o.label, value: `e:${o.value}`, checked: effort === o.value })),
        ]
      : []),
    ...(pick && message && group && group.kind !== 'task'
      ? [{ separator: true as const }, { label: t('设为本群默认'), value: 'save' }]
      : pick && message && group?.kind === 'task' && group.botIds.includes(bot.id)
        ? [{ separator: true as const }, { label: t('设为当前对话默认'), value: 'save' }]
        : []),
    ...(pick && !message ? [{ separator: true as const }, { label: t('跟随默认'), value: 'reset' }] : []),
  ]
  return (
    <MenuButton
      className={cx('run-config__chip', leaving ? 'ui-pop-out' : 'ui-pop-in')}
      aria-label={name}
      align="end"
      portal
      placement={message ? 'above' : undefined}
      title={text}
      items={items}
      onSelect={(v) => {
        if (v === 'refresh') return void live.refresh.run()
        if (v === 'save') return void save()
        if (v === 'reset') return onPick(null)
        if (v.startsWith('m:')) {
          const next = withModel(available, pick?.effort ?? null, v.slice(2) || null)
          return set({ model: next.model, ...(next.effort && { effort: next.effort }) })
        }
        set({ ...pick, effort: v.slice(2) })
      }}
    >
      <span className="run-config__label">{text}</span>
      {pick && (!message || group) ? (
        <span className="run-config__once">
          {message ? t('仅本条') : scope === 'webhook' ? t('本 Webhook') : t('本任务')}
        </span>
      ) : null}
      <Icon name="chevron-updown" size={10} weight={2.2} />
    </MenuButton>
  )
}
