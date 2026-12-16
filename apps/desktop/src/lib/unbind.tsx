import { Alert, AlertDialog } from '@web/ui'
import { useState } from 'react'
import logo from '../assets/logo.svg'
import { t } from '../i18n'
import { ipc, type UnbindPreview } from '../ipc'

/**
 * 解除绑定 behind a confirmation: it clears the team key and the managed workspaces. `rebind` words it as the first
 * step of binding again (概览 · 重新绑定).
 */
export function useUnbind(purpose: 'unbind' | 'rebind' = 'unbind') {
  const [confirming, setConfirming] = useState(false)
  const [unbinding, setUnbinding] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<UnbindPreview | null>(null)

  const close = () => {
    if (!unbinding) {
      setConfirming(false)
      setError('')
      setPreview(null)
    }
  }

  const externalDaemon =
    preview?.runningOrigin === 'cliRun' ||
    preview?.runningOrigin === 'cliService' ||
    Boolean(preview?.externalServiceInstalled)

  const confirm = async () => {
    if (unbinding) return
    setUnbinding(true)
    setError('')
    try {
      await ipc.unbind(externalDaemon ? true : undefined)
      setConfirming(false)
      setPreview(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setUnbinding(false)
    }
  }

  const detail = error ? (
    <Alert variant="error" description={error} />
  ) : externalDaemon ? (
    <Alert
      variant="warning"
      description={t(
        '检测到由命令行或系统服务启动的外部 gg 实例仍在运行，确认解除绑定将一并停止该后台进程。',
      )}
    />
  ) : null

  const dialog = (
    <AlertDialog
      open={confirming}
      onClose={close}
      icon={<img src={logo} alt="" width={48} height={48} />}
      title={
        purpose === 'rebind' ? t('要清除本机数据并重新绑定吗？') : t('要解除这台电脑与团队服务器的绑定吗？')
      }
      message={t(
        '这台电脑将断开连接，团队密钥和托管工作区会被清理，你手动选择的本机目录和本地备份会保留。此操作不可撤销。',
      )}
      detail={detail}
      actions={[
        { label: t('取消'), disabled: unbinding, onClick: close },
        {
          label: purpose === 'rebind' ? t('清除并重新绑定') : t('解除绑定'),
          variant: 'destructive',
          disabled: unbinding,
          loading: unbinding,
          onClick: () => void confirm(),
        },
      ]}
    />
  )
  return {
    request: () => {
      setError('')
      setPreview(null)
      setConfirming(true)
      void ipc.unbindPreview().then(
        (info) => setPreview(info),
        () => {},
      )
    },
    dialog,
  }
}
