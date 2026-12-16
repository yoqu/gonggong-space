import type { BotDto } from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { t } from '../../../i18n'
import { toastError } from '../../../lib/errors'
import { browserTimeZone } from '../../../lib/time'
import { Button, Form, FormRow, PopUpButton, Switch, TextField, toast } from '../../../ui'
import { botsApi } from '../model'

const NIGHTLY_CRON = '0 3 * * *'
const WEEKLY_CRON = '0 3 * * 0'

export const INACTIVITY_OPTIONS = [
  { value: '3', label: t('3 天') },
  { value: '5', label: t('5 天') },
  { value: '7', label: t('7 天#inactivity') },
  { value: '14', label: t('14 天') },
  { value: '30', label: t('30 天#inactivity') },
  { value: '0', label: t('从不') },
]

export function memoryScheduleSummary(
  bot: Pick<BotDto, 'memoryMaintenanceEnabled' | 'memoryMaintenanceCron'>,
) {
  if (!bot.memoryMaintenanceEnabled) return t('关闭')
  if (bot.memoryMaintenanceCron === NIGHTLY_CRON) return t('每晚')
  if (bot.memoryMaintenanceCron === WEEKLY_CRON) return t('每周')
  return t('自定义')
}

type Preset = 'nightly' | 'weekly' | 'custom'

function presetOf(cron: string): Preset {
  if (cron === NIGHTLY_CRON) return 'nightly'
  if (cron === WEEKLY_CRON) return 'weekly'
  return 'custom'
}

export function BotSchedulePanel({
  bot,
  canEdit,
  onDirtyChange,
  onChanged,
}: {
  bot: BotDto
  canEdit: boolean
  onDirtyChange?: (dirty: boolean) => void
  onChanged?: () => void
}) {
  const [enabled, setEnabled] = useState(bot.memoryMaintenanceEnabled)
  const [cron, setCron] = useState(bot.memoryMaintenanceCron || NIGHTLY_CRON)
  const [tz, setTz] = useState(bot.memoryMaintenanceTz || browserTimeZone || 'Asia/Shanghai')
  const [preset, setPreset] = useState<Preset>(presetOf(bot.memoryMaintenanceCron || NIGHTLY_CRON))
  const [inactivityDays, setInactivityDays] = useState(String(bot.inactivityDays))
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const nextCron = bot.memoryMaintenanceCron || NIGHTLY_CRON
    setEnabled(bot.memoryMaintenanceEnabled)
    setCron(nextCron)
    setTz(bot.memoryMaintenanceTz || browserTimeZone || 'Asia/Shanghai')
    setPreset(presetOf(nextCron))
    setInactivityDays(String(bot.inactivityDays))
  }, [bot.memoryMaintenanceEnabled, bot.memoryMaintenanceCron, bot.memoryMaintenanceTz, bot.inactivityDays])

  const dirty =
    enabled !== bot.memoryMaintenanceEnabled ||
    cron.trim() !== bot.memoryMaintenanceCron ||
    tz.trim() !== bot.memoryMaintenanceTz ||
    Number(inactivityDays) !== bot.inactivityDays

  useEffect(() => {
    onDirtyChange?.(canEdit && dirty)
  }, [canEdit, dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const save = async () => {
    if (!dirty || saving || !cron.trim() || !tz.trim()) return
    setSaving(true)
    try {
      await botsApi.update(bot.id, {
        memoryMaintenanceEnabled: enabled,
        memoryMaintenanceCron: cron.trim(),
        memoryMaintenanceTz: tz.trim(),
        ...(Number(inactivityDays) !== bot.inactivityDays && { inactivityDays: Number(inactivityDays) }),
      })
      toast({ type: 'success', message: t('{name} 已保存', { name: bot.name }) })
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
        <FormRow label={t('记忆维护')}>
          <Switch aria-label={t('记忆维护')} checked={enabled} disabled={!canEdit} onChange={setEnabled} />
        </FormRow>
        {enabled ? (
          <>
            <FormRow label={t('维护频率')}>
              <PopUpButton<Preset>
                aria-label={t('维护频率')}
                value={preset}
                disabled={!canEdit}
                options={[
                  { value: 'nightly', label: t('每晚（03:00）') },
                  { value: 'weekly', label: t('每周（周日 03:00）') },
                  { value: 'custom', label: t('自定义 Cron') },
                ]}
                onChange={(next) => {
                  setPreset(next)
                  if (next === 'nightly') setCron(NIGHTLY_CRON)
                  else if (next === 'weekly') setCron(WEEKLY_CRON)
                }}
              />
            </FormRow>
            {preset === 'custom' ? (
              <FormRow label="Cron">
                <TextField
                  aria-label="Cron"
                  value={cron}
                  disabled={!canEdit}
                  placeholder="0 3 * * *"
                  onChange={(e) => setCron(e.target.value)}
                />
              </FormRow>
            ) : null}
            <FormRow label={t('时区')}>
              <TextField
                aria-label={t('时区')}
                value={tz}
                disabled={!canEdit}
                placeholder="Asia/Shanghai"
                onChange={(e) => setTz(e.target.value)}
              />
            </FormRow>
          </>
        ) : null}
        <FormRow label={t('多久算长期无活动')}>
          <PopUpButton
            aria-label={t('多久算长期无活动')}
            value={inactivityDays}
            disabled={!canEdit}
            options={INACTIVITY_OPTIONS}
            onChange={setInactivityDays}
          />
        </FormRow>
      </Form>
      {canEdit ? (
        <div className="bot-panel__footer">
          <Button
            variant="primary"
            disabled={!dirty || saving || !cron.trim() || !tz.trim()}
            loading={saving}
            onClick={() => void save()}
          >
            {t('保存')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
