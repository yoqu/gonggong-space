import type { FeishuRegisterDto } from '@gonggong/protocol'
import { QRCodeSVG } from 'qrcode.react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '../../i18n'
import { api, errorText } from '../../lib/api'
import { copyWithToast } from '../../lib/clipboard'
import { Alert, Button, Dialog, Spinner } from '../../ui'
import { FeishuAppSteps, useFeishuApp } from './FeishuAppSteps'

const POLL_MS = 1500
const FEISHU_ADMIN = 'https://www.feishu.cn/admin'

/** Saved is not done: what is left (approval, availability range), live from the app itself. */
function Saved({
  path,
  update,
  media,
  onChange,
}: {
  path: string
  update: boolean
  media?: boolean
  onChange: () => void
}) {
  const { app, error, loading, reload, retry, retrying } = useFeishuApp(path)
  if (media)
    return (
      <Alert
        variant="info"
        title={t('已提交附件上传权限申请')}
        description={
          <>
            {t('企业管理员在飞书管理后台审核通过后自动生效')}{' '}
            <a href={FEISHU_ADMIN} target="_blank" rel="noreferrer">
              {t('打开飞书管理后台')}
            </a>
          </>
        }
      />
    )
  if (error)
    return (
      <Alert
        variant="error"
        title={t('飞书应用加载失败')}
        description={error}
        retrying={loading}
        onRetry={reload}
      />
    )
  if (!app) return <Spinner />
  return (
    <FeishuAppSteps
      app={app}
      retrying={retrying}
      full
      showRangeNote={!update}
      onRetry={() => void retry().then(onChange)}
    />
  )
}

/**
 * 扫码创建或绑定 / 更新权限 of the Feishu app at `path`: the admin scans the QR in Feishu and confirms there; the server
 * saves the app and sets the long connection (and the main app's redirect URL) by itself. Once saved the dialog stays,
 * listing the steps Feishu still needs.
 */
export function FeishuScanDialog({
  path,
  update,
  media,
  onClose,
  onDone,
}: {
  path: string
  update: boolean
  /** Bot apps only: requests `im:resource` in addition to the approval-free L1 scopes. */
  media?: boolean
  onClose: () => void
  onDone: () => void
}) {
  const [session, setSession] = useState<FeishuRegisterDto | null>(null)
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(false)
  const [now, setNow] = useState(Date.now())
  const handled = useRef<string | null>(null)
  const startingRef = useRef(false)

  const start = useCallback(() => {
    if (startingRef.current) return
    startingRef.current = true
    setStarting(true)
    api
      .post<FeishuRegisterDto>(`${path}/register`, { update, ...(media && { media: true }) })
      .then((next) => {
        setSession(next)
        setError('')
      })
      .catch((e) => {
        setSession(null)
        setError(errorText(e))
      })
      .finally(() => {
        startingRef.current = false
        setStarting(false)
      })
  }, [path, update, media])

  useEffect(start, [start])

  const id = session?.status === 'waiting' ? session.id : null
  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      setNow(Date.now())
      try {
        const next = await api.get<FeishuRegisterDto>(`/feishu/register/${id}`, controller.signal)
        if (controller.signal.aborted) return
        setSession(next)
        if (next.status !== 'waiting') return
      } catch {
        if (controller.signal.aborted) return
      }
      timer = setTimeout(poll, POLL_MS)
    }
    timer = setTimeout(poll, POLL_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [id])

  const succeeded = session?.status === 'succeeded'
  useEffect(() => {
    if (!succeeded || !session || handled.current === session.id) return
    // Record completion before refreshing the parent, which may replace callbacks.
    handled.current = session.id
    onDone()
  }, [succeeded, session, onDone])

  const cancel = () => {
    if (id) void api.del(`/feishu/register/${id}`).catch(() => {})
    onClose()
  }

  const ended = session && (session.status === 'expired' || session.status === 'failed')
  const left = session ? Math.max(0, Math.round((Date.parse(session.expiresAt) - now) / 1000)) : 0

  return (
    <Dialog
      open
      width={420}
      title={media ? t('开通飞书附件上传权限') : update ? t('更新飞书应用权限') : t('扫码创建或接入飞书应用')}
      message={
        succeeded
          ? undefined
          : media
            ? t('用飞书扫码补开图片与文件上传权限，提交后需企业管理员审核')
            : update
              ? t('用飞书扫码，确认后自动完成配置')
              : t('用飞书扫码，可新建应用或选择已有应用，确认后自动完成配置')
      }
      onClose={cancel}
      closeOnBackdrop={false}
      actions={[
        ...(ended ? [{ label: t('重新生成'), loading: starting, disabled: starting, onClick: start }] : []),
        {
          label: succeeded ? t('完成') : t('取消'),
          variant: succeeded ? 'primary' : undefined,
          onClick: cancel,
        },
      ]}
    >
      <div className="feishu-scan">
        {!session && !error ? <Spinner /> : null}
        {error ? <Alert variant="error" description={error} retrying={starting} onRetry={start} /> : null}
        {session?.status === 'waiting' ? (
          <>
            <QRCodeSVG value={session.url} size={196} marginSize={2} title={t('飞书扫码')} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <a href={session.url} target="_blank" rel="noreferrer">
                {t('在飞书中打开')}
              </a>
              <Button
                size="small"
                variant="plain"
                onClick={() => void copyWithToast(session.url, t('已复制链接'))}
              >
                {t('复制链接')}
              </Button>
            </div>
            <span className="feishu-scan__hint">
              {t('{time} 后过期', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` })}
            </span>
          </>
        ) : null}
        {session?.status === 'expired' ? <Alert variant="warning" description={t('二维码已过期')} /> : null}
        {session?.status === 'failed' ? (
          <Alert variant="error" description={session.error ?? ''} retrying={starting} onRetry={start} />
        ) : null}
        {succeeded ? <Saved path={path} update={update} media={media} onChange={onDone} /> : null}
      </div>
    </Dialog>
  )
}
