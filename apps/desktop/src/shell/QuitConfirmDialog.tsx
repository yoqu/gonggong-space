import { Alert, AlertDialog } from '@web/ui'
import { useEffect, useState } from 'react'
import logo from '../assets/logo.svg'
import { t } from '../i18n'
import { ipc, onQuitConfirm, type QuitConfirmPayload, type QuitWorkload } from '../ipc'

function workloadSummaryText(w: QuitWorkload): string {
  const parts: string[] = []
  if (w.runs > 0) parts.push(t('{n} 个任务', { n: w.runs }))
  if (w.terminals > 0) parts.push(t('{n} 个网页终端', { n: w.terminals }))
  if (w.services > 0) parts.push(t('{n} 个托管服务', { n: w.services }))
  if (w.previews > 0) parts.push(t('{n} 个预览', { n: w.previews }))
  return parts.join(' · ')
}

export function QuitConfirmDialog({
  payload: controlledPayload,
  onClose,
}: {
  payload?: QuitConfirmPayload | null
  onClose?: () => void
}) {
  const [eventPayload, setEventPayload] = useState<QuitConfirmPayload | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reconfirmPayload, setReconfirmPayload] = useState<QuitConfirmPayload | null>(null)

  useEffect(() => {
    if (controlledPayload !== undefined) return
    let mounted = true
    const stop = onQuitConfirm((next) => {
      if (mounted) {
        setError('')
        setReconfirmPayload(null)
        setEventPayload(next)
      }
    })
    return () => {
      mounted = false
      void stop.then((fn) => fn())
    }
  }, [controlledPayload])

  const active = reconfirmPayload ?? (controlledPayload !== undefined ? controlledPayload : eventPayload)
  const close = async () => {
    if (busy) return
    setError('')
    setReconfirmPayload(null)
    if (controlledPayload === undefined) setEventPayload(null)
    await ipc.cancelCompanionQuit().catch(() => {})
    onClose?.()
  }

  const confirm = async () => {
    if (!active || busy) return
    setBusy(true)
    setError('')
    try {
      const updated = await ipc.confirmCompanionQuit(active.instanceId ?? '', true)
      if (updated) {
        setReconfirmPayload(updated)
      } else {
        if (controlledPayload === undefined) setEventPayload(null)
        setReconfirmPayload(null)
        onClose?.()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const message = !active
    ? ''
    : active.unknown || !active.workload
      ? t('当前无法连接后台服务，停机状态未确认。退出界面后，后台若仍在运行将在超时后尝试停止。')
      : t('当前仍有工作在运行（{summary}），退出并断开连接将中断这些任务或服务。', {
          summary: workloadSummaryText(active.workload),
        })

  return (
    <AlertDialog
      open={Boolean(active)}
      onClose={() => void close()}
      icon={<img src={logo} alt="" width={48} height={48} />}
      title={active?.unknown ? t('要退出客户端吗？') : t('要退出并断开后台连接吗？')}
      message={message}
      detail={
        error ? (
          <Alert variant="error" description={error} />
        ) : reconfirmPayload?.workload ? (
          <Alert variant="warning" description={t('刚才又有新的工作开始运行，请再次确认是否全部中断。')} />
        ) : null
      }
      actions={[
        { label: t('取消'), disabled: busy, onClick: () => void close() },
        {
          label: active?.unknown ? t('仍然退出界面') : t('退出并断开'),
          variant: 'destructive',
          disabled: busy,
          loading: busy,
          onClick: () => void confirm(),
        },
      ]}
    />
  )
}
