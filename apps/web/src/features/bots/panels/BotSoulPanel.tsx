import type { BotDto } from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { t } from '../../../i18n'
import { toastError } from '../../../lib/errors'
import { Button, MarkdownEditor, toast } from '../../../ui'
import { botsApi } from '../model'

export const SOUL_MAX_CHARS = 16_000

export function BotSoulPanel({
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
  const [prompt, setPrompt] = useState(bot.systemPrompt)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setPrompt(bot.systemPrompt)
  }, [bot.systemPrompt])

  const dirty = prompt !== bot.systemPrompt
  useEffect(() => {
    onDirtyChange?.(canEdit && dirty)
  }, [canEdit, dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const save = async () => {
    if (!dirty || saving) return
    setSaving(true)
    try {
      await botsApi.update(bot.id, { systemPrompt: prompt })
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
      <MarkdownEditor
        aria-label={t('灵魂')}
        maxLength={SOUL_MAX_CHARS}
        minHeight={300}
        value={prompt}
        disabled={!canEdit}
        placeholder={t('定义 Bot 的角色、风格与边界（支持 Markdown）')}
        onChange={setPrompt}
      />
      <div className="bot-panel__footer">
        <span />
        {canEdit ? (
          <Button variant="primary" disabled={!dirty || saving} loading={saving} onClick={() => void save()}>
            {t('保存')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
