import type { BotDto } from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { t } from '../../../i18n'
import { toastError } from '../../../lib/errors'
import { Avatar, AvatarEditor, Button, Form, FormRow, TextField, toast } from '../../../ui'
import { avatarSrc, botRole, RolePicker, roleFace } from '../avatars'
import { botsApi } from '../model'

export function BotIdentityPanel({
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
  const [name, setName] = useState(bot.name)
  const [avatar, setAvatar] = useState(botRole(bot))
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setName(bot.name)
    setAvatar(botRole(bot))
  }, [bot.id, bot.name, bot.avatar, bot.followAgent, bot])

  const dirty = name.trim() !== bot.name || avatar !== botRole(bot)
  useEffect(() => {
    onDirtyChange?.(canEdit && dirty)
  }, [canEdit, dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const save = async () => {
    const trimmed = name.trim()
    if (!trimmed || !dirty || saving) return
    setSaving(true)
    try {
      await botsApi.update(bot.id, {
        ...(trimmed !== bot.name && { name: trimmed }),
        ...(avatar !== botRole(bot) && { avatar }),
      })
      toast({ type: 'success', message: t('{name} 已保存', { name: trimmed }) })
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
        <FormRow label={t('名称')}>
          {canEdit ? (
            <TextField
              aria-label={t('名称')}
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
            />
          ) : (
            <span>{bot.name}</span>
          )}
        </FormRow>
        {canEdit ? (
          <FormRow label={t('头像')}>
            <AvatarEditor
              name={bot.name}
              shape="square"
              src={bot.avatarUrl ?? undefined}
              preview={
                <Avatar
                  name={bot.name}
                  shape="square"
                  size={40}
                  src={bot.avatarUrl ?? avatarSrc(roleFace(avatar, bot.agentKind))}
                />
              }
              onUpload={async (image) => {
                await botsApi.uploadAvatar(bot.id, image)
                onChanged?.()
              }}
              onRemove={async () => {
                await botsApi.removeAvatar(bot.id)
                onChanged?.()
              }}
            />
          </FormRow>
        ) : null}
        {canEdit ? (
          <FormRow label={t('角色')} align="top">
            <RolePicker value={avatar} agent={bot.agentKind} onChange={setAvatar} />
          </FormRow>
        ) : null}
      </Form>
      {canEdit ? (
        <div className="bot-panel__footer">
          <Button
            variant="primary"
            disabled={!dirty || saving || !name.trim()}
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
