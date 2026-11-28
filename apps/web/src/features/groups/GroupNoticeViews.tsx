import type { GroupDto, GroupNoticeDto } from '@gonggong/protocol'
import { useCallback, useEffect, useState } from 'react'
import { t } from '../../i18n'
import { attempt } from '../../lib/errors'
import { localDateTime } from '../../lib/time'
import { Button, EmptyState, GroupBox, Presence, Spinner, Tag, TextField, toast } from '../../ui'
import { groupsApi } from './api'
import { hideNotice, RemoveNoticeDialog } from './GroupNotice'

/** Inline replacement for a failed load: one line plus 重试. */
export function LoadError({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <span className="gs-error">
      {text}
      <Button size="small" onClick={onRetry}>
        {t('重试')}
      </Button>
    </span>
  )
}

/** Every published notice, newest first; the current one can be hidden (members) or removed (admins). */
export function NoticesView({
  group,
  isAdmin,
  onEdit,
}: {
  group: GroupDto
  isAdmin: boolean
  onEdit: () => void
}) {
  const [list, setList] = useState<GroupNoticeDto[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [removing, setRemoving] = useState(false)
  const load = useCallback(() => {
    setFailed(false)
    groupsApi.notices(group.id).then(setList, () => setFailed(true))
  }, [group.id])
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload when the current notice changes
  useEffect(load, [load, group.notice])
  return (
    <>
      {isAdmin ? (
        <div className="gs-toolbar">
          <span className="spacer" />
          <Button size="small" onClick={onEdit}>
            {group.notice ? t('编辑公告') : t('发布公告')}
          </Button>
        </div>
      ) : null}
      {failed ? <LoadError text={t('群公告加载失败')} onRetry={load} /> : null}
      {!list && !failed ? <Spinner /> : null}
      {list && !list.length ? <EmptyState compact title={t('暂无群公告')} /> : null}
      {list?.length ? (
        <GroupBox>
          {list.map((n) => {
            const current = !n.removedAt
            return (
              <div key={n.id} className="gs-notice">
                <p className="gs-notice__body">{n.body}</p>
                <div className="gs-bot__meta gs-notice__meta">
                  <span>
                    {n.authorName} · {localDateTime(n.createdAt)}
                  </span>
                  {current ? (
                    <Tag tone="blue">{group.noticeHidden ? t('当前 · 已隐藏') : t('当前')}</Tag>
                  ) : null}
                  <span className="spacer" />
                  {current ? (
                    <Button
                      variant="plain"
                      size="small"
                      onClick={() => void hideNotice(group.id, !group.noticeHidden)}
                    >
                      {group.noticeHidden ? t('在对话顶部显示') : t('不再显示')}
                    </Button>
                  ) : null}
                  {current && isAdmin ? (
                    <Button variant="plain" size="small" onClick={() => setRemoving(true)}>
                      {t('移除群公告')}
                    </Button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </GroupBox>
      ) : null}
      <div className="gs-foot">
        {t('群管理员移除的公告对所有人隐藏；「不再显示」只对自己生效，发布新公告后重新显示。')}
      </div>
      <Presence>
        {removing ? <RemoveNoticeDialog groupId={group.id} onClose={() => setRemoving(false)} /> : null}
      </Presence>
    </>
  )
}

export function NoticeForm({
  group,
  onDirtyChange,
  onSavingChange,
  onSaved,
}: {
  group: GroupDto
  onDirtyChange: (dirty: boolean) => void
  onSavingChange: (saving: boolean) => void
  onSaved: () => void
}) {
  const [notice, setNotice] = useState(group.notice)
  const [saving, setSaving] = useState(false)
  const unchanged = notice.trim() === group.notice.trim()
  useEffect(() => onDirtyChange(!unchanged), [unchanged, onDirtyChange])
  useEffect(() => () => onDirtyChange(false), [onDirtyChange])
  useEffect(() => onSavingChange(saving), [saving, onSavingChange])
  useEffect(() => () => onSavingChange(false), [onSavingChange])
  const save = async () => {
    setSaving(true)
    if (await attempt(() => groupsApi.update(group.id, { notice }))) {
      toast({ type: 'success', message: notice.trim() ? t('群公告已发布') : t('群公告已清空') })
      onSaved()
    }
    setSaving(false)
  }
  return (
    <div className="gs-form">
      <TextField
        multiline
        label={t('群公告 · 置顶展示在对话顶部')}
        rows={4}
        value={notice}
        maxLength={500}
        placeholder={t('如：每个 Bot 独立分支，走 PR；退款 v1 下周一下线')}
        onChange={(e) => setNotice(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !saving && !unchanged) void save()
        }}
      />
      <div className="gs-form__foot">
        <Button variant="primary" disabled={unchanged} loading={saving} onClick={() => void save()}>
          {t('保存')}
        </Button>
      </div>
    </div>
  )
}
