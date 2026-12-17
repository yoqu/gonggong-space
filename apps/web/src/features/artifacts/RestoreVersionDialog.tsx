import type { ArtifactRestoreCheckRes, ArtifactVersionDto } from '@gonggong/protocol'
import { useCallback, useEffect, useState } from 'react'
import { t } from '../../i18n'
import { errorText } from '../../lib/api'
import { ago } from '../../lib/time'
import { Alert, Avatar, Dialog, Spinner, toast } from '../../ui'
import { checkRestoreVersion, restoreVersion } from './store'
import { localizeVersionText, versionTargetRef } from './versionTimeline'

const MAX_SHOWN_CHANGES = 6

/**
 * Safe version restore modal:
 * Checks live collaborators, active AI run, and subsequent updates first; opens single-step final confirmation when
 * conflict-free, or walks through the 2-step conflict warning flow when active edits or other changes exist.
 */
export function RestoreVersionDialog({
  artifactId,
  target,
  onRestored,
  onClose,
}: {
  artifactId: string
  target: ArtifactVersionDto
  onRestored: () => void
  onClose: () => void
}) {
  const [step, setStep] = useState<1 | 2>(1)
  const [check, setCheck] = useState<ArtifactRestoreCheckRes | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState('')

  const refName = versionTargetRef(target)

  const loadCheck = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      setCheck(await checkRestoreVersion(artifactId, target.id))
    } catch (e) {
      setLoadError(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [artifactId, target.id])

  useEffect(() => {
    void loadCheck()
  }, [loadCheck])

  const close = () => {
    if (!busy) onClose()
  }

  const executeRestore = async () => {
    if (busy) return
    setBusy(true)
    setSubmitError('')
    try {
      await restoreVersion(artifactId, target.id, { backup: true })
      toast({ type: 'success', message: t('已还原到 {name}（当前版本已自动备份）', { name: refName }) })
      onRestored()
      onClose()
    } catch (e) {
      setSubmitError(errorText(e))
      setBusy(false)
    }
  }

  const collabs = check?.activeCollaborators ?? []
  const bot = check?.activeBot ?? null
  const otherChanges = check?.otherChanges ?? []
  const hasActivePeople = collabs.length > 0
  const hasOtherUpdates = otherChanges.length > 0
  const hasConflict = hasActivePeople || Boolean(bot) || hasOtherUpdates
  const directConfirm = !loading && !loadError && Boolean(check) && !hasConflict

  if (directConfirm || step === 2) {
    const activeCount = check?.activeCollaborators.length ?? 0
    return (
      <Dialog
        open
        role="alertdialog"
        width={440}
        closeOnBackdrop={false}
        title={t('要还原到{name}吗？', { name: refName })}
        onClose={close}
        actions={[
          directConfirm
            ? { label: t('取消'), disabled: busy, onClick: close }
            : { label: t('上一步'), disabled: busy, onClick: () => setStep(1) },
          {
            label: t('确认还原'),
            variant: 'primary',
            disabled: busy,
            loading: busy,
            onClick: () => void executeRestore(),
          },
        ]}
      >
        <ul className="ui-consequences">
          <li>{t('还原前会自动备份当前版本，可在版本记录中随时找回')}</li>
          {activeCount > 0 ? <li>{t('{n} 位正在协作的成员画布将同步更新', { n: activeCount })}</li> : null}
          {check?.activeBot ? (
            <li>{t('AI 助手 {name} 正在编辑，还原后将以新版本为准', { name: check.activeBot.name })}</li>
          ) : null}
        </ul>
        {submitError ? <Alert variant="error" description={submitError} /> : null}
      </Dialog>
    )
  }

  const step1Title = loading
    ? t('正在检测协作状态…')
    : loadError
      ? t('无法检测协作状态')
      : hasActivePeople
        ? t('{n} 个项目成员正在协作中，是否继续还原？', { n: collabs.length })
        : bot
          ? t('AI 助手正在协作中，是否继续还原？')
          : t('该版本之后有其他协作者的更新，是否继续还原？')

  const step1Message =
    loading || loadError
      ? undefined
      : hasActivePeople || bot
        ? t('继续还原，会造成协作成员当前工作区中的内容被覆盖，请与以下协作者沟通确认后操作。')
        : t('以下协作者在此版本之后提交了更新，还原前会自动备份当前版本以便找回。')

  const shownChanges = otherChanges.slice(0, MAX_SHOWN_CHANGES)
  const hiddenCount = Math.max(0, otherChanges.length - shownChanges.length)

  return (
    <Dialog
      open
      role="alertdialog"
      width={460}
      closeOnBackdrop={false}
      title={step1Title}
      message={step1Message}
      onClose={close}
      actions={
        loadError
          ? [
              { label: t('取消'), onClick: close },
              { label: t('重试'), variant: 'primary', onClick: () => void loadCheck() },
            ]
          : loading
            ? [
                { label: t('取消'), onClick: close },
                { label: t('检测中…'), variant: 'primary', disabled: true, loading: true },
              ]
            : [
                { label: t('取消'), onClick: close },
                {
                  label: t('继续还原'),
                  variant: 'primary',
                  onClick: () => setStep(2),
                },
              ]
      }
    >
      {loading ? (
        <div className="art-restore__loading">
          <Spinner />
        </div>
      ) : loadError ? (
        <Alert variant="error" description={loadError} />
      ) : (
        <>
          {hasActivePeople || bot ? (
            <div className="art-restore__collabs">
              {collabs.map((c) => (
                <div key={c.userId} className="art-restore__person">
                  <Avatar name={c.name} src={c.avatar ?? undefined} size={42} />
                  <span className="art-restore__person-name" title={c.name}>
                    {c.name}
                  </span>
                </div>
              ))}
              {bot ? (
                <div className="art-restore__person">
                  <Avatar name={bot.name} src={bot.avatar ?? undefined} size={42} />
                  <span className="art-restore__person-name" title={bot.name}>
                    {bot.name}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
          {hasOtherUpdates ? (
            <div className="art-restore__changes">
              <p className="art-restore__changes-title">
                {t('此版本之后其他协作者的更新（{n} 条）', { n: otherChanges.length })}
              </p>
              <ul className="art-restore__changes-list">
                {shownChanges.map((ch) => (
                  <li key={ch.versionId} className="art-restore__change">
                    <Avatar name={ch.authorName ?? t('系统')} src={ch.authorAvatar ?? undefined} size={20} />
                    <span className="art-restore__change-text">
                      <strong>{ch.authorName ?? t('系统')}</strong>
                      {' · '}
                      {ch.label
                        ? localizeVersionText(ch.label)
                        : ch.summary
                          ? localizeVersionText(ch.summary)
                          : `v${ch.n}`}
                    </span>
                    <span className="art-restore__change-time">{ago(ch.createdAt)}</span>
                  </li>
                ))}
              </ul>
              {hiddenCount > 0 ? (
                <p className="art-restore__more">{t('另有 {n} 条更新', { n: hiddenCount })}</p>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </Dialog>
  )
}
