import type { BotDto } from '@gonggong/protocol'
import { useMemo } from 'react'
import { t } from '../../i18n'
import { PopUpButton } from '../../ui'
import { modelOptions, useBotCatalog } from '../bots/AgentConfig'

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

export function ProjectBotModelFields({
  bots,
  botId,
  model,
  disabled,
  onBotChange,
  onModelChange,
}: {
  bots: BotDto[]
  botId: string | null
  model: string | null
  disabled?: boolean
  onBotChange: (botId: string | null) => void
  onModelChange: (model: string | null) => void
}) {
  const selectedBot = bots.find((b) => b.id === botId) ?? null
  const live = useBotCatalog(selectedBot?.id)
  const catalog = live?.catalog ?? selectedBot?.catalog ?? null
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
    () => (selectedBot ? modelOptions(catalog, model) : [{ value: '', label: t('请先选择Bot') }]),
    [catalog, selectedBot, model],
  )

  return (
    <div className="personal-proj__dual">
      <div className="ui-field">
        <span className="ui-field__label">{t('默认Bot')}</span>
        <PopUpButton
          aria-label={t('默认Bot')}
          value={botId ?? ''}
          disabled={disabled}
          options={botOptions}
          onChange={(v) => onBotChange(v || null)}
        />
      </div>
      <div className="ui-field">
        <span className="ui-field__label">{t('默认模型')}</span>
        <PopUpButton
          aria-label={t('默认模型')}
          value={selectedBot ? (model ?? '') : ''}
          disabled={disabled || !selectedBot}
          options={modelOpts}
          onChange={(v) => onModelChange(v || null)}
        />
      </div>
    </div>
  )
}
