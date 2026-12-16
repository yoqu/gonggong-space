import { type AgentCatalog, type BotCatalogDto, type BotDto, modelName } from '@gonggong/protocol'
import { useEffect, useMemo, useState } from 'react'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { Icon, MenuButton, type MenuItem, PopUpButton } from '../../ui'

const isLiveBot = (b: BotDto) => b.presence === 'online' || b.presence === 'running'

/** Owned and shared bots ordered by availability, narrowed to `localMachineId`'s own bots when bound locally. */
export function availablePersonalBots(
  bots: BotDto[],
  meId: string,
  localMachineId?: string | null,
): BotDto[] {
  const list = localMachineId
    ? bots.filter((b) => b.ownerId === meId && b.machineId === localMachineId)
    : bots.filter((b) => b.ownerId === meId || b.sharedWith.includes(meId))
  const score = (b: BotDto) => (isLiveBot(b) ? 2 : 0) + (b.ownerId === meId ? 1 : 0)
  return list
    .map((b, i) => ({ b, i }))
    .sort((x, y) => score(y.b) - score(x.b) || x.i - y.i)
    .map((x) => x.b)
}

/** Fetches the bot's model catalog safely when a bot is selected; falls back to `bot.catalog`. */
export function useSafeBotCatalog(bot: BotDto | null): AgentCatalog | null {
  const [loaded, setLoaded] = useState<{ botId: string; catalog: AgentCatalog | null } | null>(null)
  const botId = bot?.id ?? null

  useEffect(() => {
    if (!botId) return
    let live = true
    api.get<BotCatalogDto>(`/bots/${botId}/catalog`).then(
      ({ catalog }) => {
        if (live) setLoaded({ botId, catalog })
      },
      () => {
        if (live) setLoaded({ botId, catalog: null })
      },
    )
    return () => {
      live = false
    }
  }, [botId])

  if (!bot) return null
  if (loaded && loaded.botId === bot.id && loaded.catalog) return loaded.catalog
  return bot.catalog ?? null
}

/** Pure model options list with zero auto-routing or fast-mode entries. */
export function buildModelOptions(catalog: AgentCatalog | null, bot: BotDto | null, value: string | null) {
  const models = catalog?.models ?? []
  const defaultLabel = catalog?.current
    ? modelName(catalog, catalog.current)
    : bot?.model
      ? modelName(catalog, bot.model)
      : t('默认模型')
  const stale =
    value && !models.some((m) => m.value === value) ? [{ value, label: modelName(catalog, value) }] : []
  return [
    { value: '', label: defaultLabel },
    ...models.map((m) => ({ value: m.value, label: m.name })),
    ...stale,
  ]
}

export function StageBotPicker({
  bots,
  selectedBot,
  onSelect,
}: {
  bots: BotDto[]
  selectedBot: BotDto | null
  onSelect: (botId: string) => void
}) {
  const items: MenuItem[] = useMemo(
    () =>
      bots.map((b) => ({
        value: b.id,
        label: b.machineName ? `${b.name} · ${b.machineName}` : b.name,
        checked: b.id === selectedBot?.id,
        icon: <span className="personal-bot-dot" data-presence={b.presence} />,
      })),
    [bots, selectedBot?.id],
  )

  return (
    <MenuButton
      className="personal-picker-btn"
      aria-label={t('选择执行电脑与Bot')}
      placement="above"
      portal
      disabled={!bots.length}
      items={items}
      onSelect={onSelect}
    >
      {selectedBot ? (
        <span className="personal-bot-dot" data-presence={selectedBot.presence} aria-hidden="true" />
      ) : (
        <Icon name="bot" size={13} />
      )}
      <span className="personal-picker-btn__label">
        {selectedBot
          ? selectedBot.machineName
            ? `${selectedBot.name} · ${selectedBot.machineName}`
            : selectedBot.name
          : t('还没有 Bot')}
      </span>
      <Icon name="chevron-updown" size={10} weight={2.2} />
    </MenuButton>
  )
}

export function StageModelPicker({
  bot,
  value,
  onSelect,
}: {
  bot: BotDto | null
  value: string | null
  onSelect: (model: string | null) => void
}) {
  const catalog = useSafeBotCatalog(bot)
  const options = useMemo(() => buildModelOptions(catalog, bot, value), [catalog, bot, value])
  const current = options.find((o) => o.value === (value ?? '')) ?? options[0]
  const items: MenuItem[] = useMemo(
    () =>
      options.map((o) => ({
        value: o.value,
        label: o.label,
        checked: (value ?? '') === o.value,
      })),
    [options, value],
  )

  return (
    <MenuButton
      className="personal-picker-btn"
      aria-label={t('选择模型')}
      placement="above"
      portal
      disabled={!bot}
      items={items}
      onSelect={(v) => onSelect(v || null)}
    >
      <Icon name="cpu" size={13} />
      <span className="personal-picker-btn__label">{current?.label ?? t('默认模型')}</span>
      <Icon name="chevron-updown" size={10} weight={2.2} />
    </MenuButton>
  )
}

export function ProjectBotModelFields({
  bots,
  botId,
  model,
  onBotChange,
  onModelChange,
}: {
  bots: BotDto[]
  botId: string | null
  model: string | null
  onBotChange: (botId: string | null) => void
  onModelChange: (model: string | null) => void
}) {
  const selectedBot = bots.find((b) => b.id === botId) ?? null
  const catalog = useSafeBotCatalog(selectedBot)
  const botOptions = useMemo(
    () => [
      { value: '', label: t('未指定') },
      ...bots.map((b) => ({
        value: b.id,
        label: b.machineName ? `${b.name} · ${b.machineName}` : b.name,
      })),
    ],
    [bots],
  )
  const modelOpts = useMemo(
    () =>
      selectedBot ? buildModelOptions(catalog, selectedBot, model) : [{ value: '', label: t('请先选择Bot') }],
    [catalog, selectedBot, model],
  )

  return (
    <div className="personal-proj__dual">
      <div className="ui-field">
        <span className="ui-field__label">{t('默认Bot')}</span>
        <PopUpButton
          aria-label={t('默认Bot')}
          value={botId ?? ''}
          options={botOptions}
          onChange={(v) => onBotChange(v || null)}
        />
      </div>
      <div className="ui-field">
        <span className="ui-field__label">{t('默认模型')}</span>
        <PopUpButton
          aria-label={t('默认模型')}
          value={selectedBot ? (model ?? '') : ''}
          disabled={!selectedBot}
          options={modelOpts}
          onChange={(v) => onModelChange(v || null)}
        />
      </div>
    </div>
  )
}
