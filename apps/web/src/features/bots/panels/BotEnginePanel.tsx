import {
  AGENT_META,
  type BotDto,
  INHERIT_PROVIDER,
  type MachineDto,
  OFFICIAL_PROVIDER,
  type ProviderStoreView,
} from '@gonggong/protocol'
import { useEffect, useMemo, useState } from 'react'
import { t } from '../../../i18n'
import { toastError } from '../../../lib/errors'
import { AlertDialog, Button, toast } from '../../../ui'
import { effectiveProvider } from '../../machines/providers'
import { useBotCatalog } from '../AgentConfig'
import { BotEnginePicker, type BotEngineValue, buildAgentOptions } from '../BotEnginePicker'
import { choiceProvider, useProviderCatalog } from '../BotProvider'
import { type BotPatch, botsApi, reportedAgent } from '../model'

export function BotEnginePanel({
  bot,
  owner,
  canEdit,
  machine,
  providerView,
  providerBlockedReason,
  onDirtyChange,
  onChanged,
}: {
  bot: BotDto
  owner: boolean
  canEdit: boolean
  machine?: MachineDto
  providerView: ProviderStoreView | null
  providerBlockedReason: string | null
  onDirtyChange?: (dirty: boolean) => void
  onChanged?: () => void
}) {
  const savedProvider = providerView?.bots[bot.id] ?? INHERIT_PROVIDER
  const [value, setValue] = useState<BotEngineValue>({
    agent: bot.agentKind,
    provider: savedProvider,
    model: bot.model,
    effort: bot.effort,
  })
  const [saving, setSaving] = useState(false)
  const [confirmSwitch, setConfirmSwitch] = useState(false)

  useEffect(() => {
    setValue({
      agent: bot.agentKind,
      provider: savedProvider,
      model: bot.model,
      effort: bot.effort,
    })
  }, [bot.agentKind, bot.model, bot.effort, savedProvider])

  const agentChanged = value.agent !== bot.agentKind
  const providerChanged = !providerBlockedReason && !!providerView && value.provider !== savedProvider
  const modelChanged = agentChanged ? value.model !== null : value.model !== bot.model
  const effortChanged = agentChanged ? value.effort !== null : value.effort !== bot.effort
  const dirty = (owner && agentChanged) || providerChanged || modelChanged || effortChanged

  useEffect(() => {
    onDirtyChange?.(canEdit && dirty)
  }, [canEdit, dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const effective =
    providerView && !providerBlockedReason
      ? effectiveProvider(providerView, value.agent, bot.id).provider
      : OFFICIAL_PROVIDER
  const live = useBotCatalog(bot.id, effective)
  const picked = agentChanged ? value.provider : providerChanged ? value.provider : null
  const pickedCatalog = useProviderCatalog(
    bot.machineId,
    value.agent,
    picked && providerView && !providerBlockedReason
      ? choiceProvider(providerView, value.agent, picked)
      : null,
  )
  const catalog = agentChanged
    ? (pickedCatalog ?? (machine ? reportedAgent(machine, value.agent)?.catalog : null) ?? null)
    : picked
      ? pickedCatalog
      : (live?.catalog ?? bot.catalog)

  const refresh =
    !picked && !agentChanged && machine?.online && machine.features.includes('reprobe')
      ? live?.refresh
      : undefined
  const agents = useMemo(() => buildAgentOptions(machine), [machine])

  const commit = async () => {
    if (!dirty || saving) return
    setSaving(true)
    try {
      const patch: BotPatch = {
        ...(owner && agentChanged && { agentKind: value.agent }),
        ...(owner &&
          !providerBlockedReason &&
          (providerChanged || (agentChanged && value.provider !== INHERIT_PROVIDER)) && {
            provider: value.provider,
          }),
        ...((modelChanged || agentChanged) && { model: value.model }),
        ...((effortChanged || agentChanged) && { effort: value.effort }),
      }
      await botsApi.update(bot.id, patch)
      toast({
        type: 'success',
        message: agentChanged
          ? t('{name} 已保存 · 下一轮运行起切换为 {agent}', {
              name: bot.name,
              agent: AGENT_META[value.agent].name,
            })
          : t('{name} 已保存 · 下一次新开会话时生效', { name: bot.name }),
      })
      onChanged?.()
    } catch (e) {
      toastError(e)
    } finally {
      setSaving(false)
    }
  }

  const onSaveClick = () => {
    if (agentChanged) {
      setConfirmSwitch(true)
      return
    }
    void commit()
  }

  return (
    <div className="bot-panel">
      <BotEnginePicker
        value={value}
        onChange={setValue}
        agents={agents}
        catalog={catalog}
        providerView={providerView}
        providerDisabledReason={providerBlockedReason}
        agentDisabled={!owner}
        disabled={!canEdit}
        refresh={refresh}
      />
      {canEdit ? (
        <div className="bot-panel__footer">
          <span />
          <Button variant="primary" disabled={!dirty || saving} loading={saving} onClick={onSaveClick}>
            {t('保存')}
          </Button>
        </div>
      ) : null}
      <AlertDialog
        open={confirmSwitch}
        title={t('要切换为 {agent} 吗？', { agent: AGENT_META[value.agent].name })}
        message={t(
          '切换后将重置该 Bot 在所有群和话题中的当前会话及模型设置；正在运行的任务会继续完成，下一轮起使用新 Agent。',
        )}
        onClose={() => {
          if (!saving) setConfirmSwitch(false)
        }}
        actions={[
          { label: t('取消'), disabled: saving, onClick: () => setConfirmSwitch(false) },
          {
            label: t('确认切换'),
            variant: 'primary',
            disabled: saving,
            loading: saving,
            onClick: () => {
              setConfirmSwitch(false)
              void commit()
            },
          },
        ]}
      />
    </div>
  )
}
