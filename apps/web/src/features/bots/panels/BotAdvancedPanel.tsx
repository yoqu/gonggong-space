import type { BotDto, MachineDto, ProviderStoreView } from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { t } from '../../../i18n'
import { toastError } from '../../../lib/errors'
import { Button, Form, FormRow, Stepper, TextField, toast } from '../../../ui'
import { BotAgentSettingRows, cleanOverrides } from '../BotAgentSettings'
import { DefaultWorkspaceRow } from '../DefaultWorkspaceField'
import { MachineLink } from '../MachineLink'
import { type BotPatch, botsApi } from '../model'

const MAX_CONCURRENCY = 8

const sameMap = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v)

export function BotAdvancedPanel({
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
  const [workspace, setWorkspace] = useState(bot.defaultWorkspace)
  const [concurrency, setConcurrency] = useState(bot.concurrency)
  const [gitName, setGitName] = useState(bot.gitName ?? '')
  const [gitEmail, setGitEmail] = useState(bot.gitEmail ?? '')
  const [overrides, setOverrides] = useState(bot.agentSettings)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setWorkspace(bot.defaultWorkspace)
    setConcurrency(bot.concurrency)
    setGitName(bot.gitName ?? '')
    setGitEmail(bot.gitEmail ?? '')
    setOverrides(bot.agentSettings)
  }, [bot.defaultWorkspace, bot.concurrency, bot.gitName, bot.gitEmail, bot.agentSettings])

  const patch: BotPatch = {
    ...(concurrency !== bot.concurrency && { concurrency }),
    ...(owner && (gitName.trim() || null) !== bot.gitName && { gitName: gitName.trim() || null }),
    ...(owner && (gitEmail.trim() || null) !== bot.gitEmail && { gitEmail: gitEmail.trim() || null }),
    ...(owner &&
      !sameMap(cleanOverrides(overrides), bot.agentSettings) && {
        agentSettings: cleanOverrides(overrides),
      }),
  }
  const workspaceChanged = owner && workspace !== bot.defaultWorkspace
  const dirty = Object.keys(patch).length > 0 || workspaceChanged

  useEffect(() => {
    onDirtyChange?.(canEdit && dirty)
  }, [canEdit, dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const save = async () => {
    if (!dirty || saving) return
    setSaving(true)
    try {
      if (Object.keys(patch).length) await botsApi.update(bot.id, patch)
      if (workspaceChanged) await botsApi.setDefaultWorkspace(bot.id, workspace)
      toast({ type: 'success', message: t('{name} 已保存 · 下一次新开会话时生效', { name: bot.name }) })
      onChanged?.()
    } catch (e) {
      toastError(e)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="bot-panel">
      <Form onSubmit={() => void save()}>
        <FormRow label={t('运行电脑')}>
          <span className="bots-detail__mono">
            <MachineLink id={bot.machineId} name={bot.machineName} />
          </span>
        </FormRow>
        {owner && bot.machineId ? (
          <DefaultWorkspaceRow machineId={bot.machineId} value={workspace} onChange={setWorkspace} />
        ) : null}
        <FormRow label={t('并发上限')}>
          {canEdit ? (
            <Stepper
              live
              aria-label={t('并发上限')}
              min={1}
              max={Math.max(MAX_CONCURRENCY, bot.concurrency)}
              value={concurrency}
              onChange={setConcurrency}
              width={48}
            />
          ) : (
            t('{n} 个群并行', { n: bot.concurrency })
          )}
        </FormRow>
        {owner ? (
          <FormRow label={t('Git 提交身份')} align="top">
            <div className="bots-detail__git">
              <TextField
                aria-label={t('Git 提交名')}
                value={gitName}
                placeholder={bot.name}
                onChange={(e) => setGitName(e.target.value)}
              />
              <TextField
                aria-label={t('Git 提交邮箱')}
                type="email"
                value={gitEmail}
                placeholder={bot.gitDefaultEmail}
                onChange={(e) => setGitEmail(e.target.value)}
              />
            </div>
          </FormRow>
        ) : (
          <FormRow label={t('Git 提交身份')}>
            <span className="bots-detail__mono">
              {`${bot.gitName ?? bot.name} <${bot.gitEmail ?? bot.gitDefaultEmail}>`}
            </span>
          </FormRow>
        )}
        <BotAgentSettingRows
          agent={bot.agentKind}
          value={overrides}
          machine={
            providerView && !providerBlockedReason
              ? (providerView.agentSettings[bot.agentKind]?.values ?? {})
              : undefined
          }
          outdated={!!machine?.online && !machine.features.includes('agentSettings')}
          editable={owner}
          onChange={setOverrides}
        />
      </Form>
      {canEdit ? (
        <div className="bot-panel__footer">
          <Button variant="primary" disabled={!dirty || saving} loading={saving} onClick={() => void save()}>
            {t('保存')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
