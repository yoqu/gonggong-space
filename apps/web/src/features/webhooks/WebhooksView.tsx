import {
  type GroupDto,
  WEBHOOK_MAX_PER_GROUP,
  type WebhookDto,
  type WebhookTokenDto,
} from '@gonggong/protocol'
import { useState } from 'react'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { attempt, toastError } from '../../lib/errors'
import { localDateTime } from '../../lib/time'
import { Alert, AlertDialog, Button, EmptyState, GroupBox, Spinner, Switch, Tag } from '../../ui'
import { botsText, useBotNames } from '../bots/model'
import { STATUS_LABEL } from '../chat/RunGraphics'
import '../groups/groups.css'
import { useWebhooks, webhooksApi } from './store'
import { WebhookDialog, WebhookUrlDialog } from './WebhookDialog'

function lastCallText(w: WebhookDto) {
  if (!w.lastCalledAt) return t('尚未调用')
  const when = localDateTime(w.lastCalledAt)
  const status = w.lastStatus ? STATUS_LABEL[w.lastStatus] : undefined
  return status ? t('最近调用 {at}（{status}）', { at: when, status }) : t('最近调用 {at}', { at: when })
}

function Row({
  w,
  rotating,
  onEdit,
  onRotate,
}: {
  w: WebhookDto
  rotating: boolean
  onEdit: () => void
  onRotate: () => void
}) {
  const names = useBotNames(w.botIds)
  const [pending, setPending] = useState<boolean | null>(null)
  const toggle = async (enabled: boolean) => {
    setPending(enabled)
    await attempt(() => webhooksApi.update(w.id, { enabled }))
    setPending(null)
  }
  const bots = names.length ? botsText(w, names) : t('仅发消息，不 @ Bot')
  return (
    <div className="gs-row" data-testid={`webhook-${w.id}`}>
      <span className="gs-row__main">
        <span className="gs-row__title">
          {w.name}
          {w.createdByBotId ? <Tag tone="gray">{t('Bot 创建')}</Tag> : null}
          {!w.hasToken ? <Tag tone="orange">{t('待生成令牌')}</Tag> : null}
        </span>
        <span className="gs-muted">
          {bots} · {t('由 {name} 创建', { name: w.ownerName })}
        </span>
        <span className="gs-muted">
          {w.enabled ? t('启用中') : t('已停用')} · {lastCallText(w)}
        </span>
      </span>
      {w.canManage ? (
        <span className="gs-row__ops">
          <Button variant="plain" size="small" loading={rotating} onClick={onRotate}>
            {w.hasToken ? t('重置令牌') : t('生成令牌')}
          </Button>
          <Button variant="plain" size="small" onClick={onEdit}>
            {t('编辑')}
          </Button>
          <Switch
            aria-label={t('启用「{name}」', { name: w.name })}
            checked={pending ?? w.enabled}
            disabled={pending !== null}
            onChange={(v) => void toggle(v)}
          />
        </span>
      ) : null}
    </div>
  )
}

/** Group settings · Webhook tab: members inspect; group admins create, edit, rotate and delete. */
export function WebhooksView({ group, readOnly }: { group: GroupDto; readOnly: boolean }) {
  const list = useWebhooks(group.id)
  const error = useWebhooks.useError(group.id)
  const [editing, setEditing] = useState<WebhookDto | 'new' | null>(null)
  const [confirmRotate, setConfirmRotate] = useState<WebhookDto | null>(null)
  const [rotating, setRotating] = useState<string | null>(null)
  const [revealed, setRevealed] = useState<WebhookTokenDto | null>(null)
  const botIds = useWorkspace((s) => s.groups.find((g) => g.id === group.id)?.botIds) ?? group.botIds

  const doRotate = async (w: WebhookDto) => {
    if (rotating) return
    setRotating(w.id)
    try {
      const res = await webhooksApi.rotate(w.id)
      setConfirmRotate(null)
      setRevealed(res)
    } catch (e) {
      toastError(e)
    } finally {
      setRotating(null)
    }
  }

  if (error && !list)
    return (
      <Alert
        variant="error"
        title={t('加载失败')}
        description={error}
        onRetry={() => useWebhooks.reload(group.id)}
      />
    )
  if (!list) return <Spinner />
  return (
    <>
      {error ? (
        <Alert
          variant="error"
          title={t('加载失败')}
          description={error}
          onRetry={() => useWebhooks.reload(group.id)}
        />
      ) : null}
      {list.length ? (
        <>
          <div className="gs-toolbar">
            <span className="gs-toolbar__text">
              {t('{n} / {max} 个', { n: list.length, max: WEBHOOK_MAX_PER_GROUP })}
            </span>
            {readOnly ? null : (
              <Button
                size="small"
                disabled={list.length >= WEBHOOK_MAX_PER_GROUP}
                onClick={() => setEditing('new')}
              >
                {t('新建 Webhook')}
              </Button>
            )}
          </div>
          <GroupBox>
            {list.map((w) => (
              <Row
                key={w.id}
                w={w}
                rotating={rotating === w.id && !confirmRotate}
                onEdit={() => setEditing(w)}
                onRotate={() => (w.hasToken ? setConfirmRotate(w) : void doRotate(w))}
              />
            ))}
          </GroupBox>
        </>
      ) : (
        <EmptyState
          compact
          title={t('还没有 Webhook')}
          description={t(
            '给 Jenkins 或其他外部系统配置入站链接，构建失败时自动发消息到群并 @ 候选 Bot 排查。',
          )}
          action={
            readOnly ? undefined : (
              <Button size="small" onClick={() => setEditing('new')}>
                {t('新建 Webhook')}
              </Button>
            )
          }
        />
      )}
      {editing ? (
        <WebhookDialog
          groupId={group.id}
          botIds={botIds}
          webhook={editing === 'new' ? undefined : editing}
          onCreated={(token) => setRevealed(token)}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {confirmRotate ? (
        <AlertDialog
          open
          title={t('要重置「{name}」的令牌吗？', { name: confirmRotate.name })}
          message={t('旧的调用地址将立即失效，需要同步更新 Jenkins 等外部系统的配置。')}
          onClose={() => {
            if (!rotating) setConfirmRotate(null)
          }}
          actions={[
            { label: t('取消'), disabled: !!rotating, onClick: () => setConfirmRotate(null) },
            {
              label: t('确认重置'),
              variant: 'destructive',
              disabled: !!rotating,
              loading: !!rotating,
              onClick: () => void doRotate(confirmRotate),
            },
          ]}
        />
      ) : null}
      {revealed ? <WebhookUrlDialog token={revealed} onClose={() => setRevealed(null)} /> : null}
    </>
  )
}
