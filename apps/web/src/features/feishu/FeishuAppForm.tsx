import type { FeishuAppView } from '@gonggong/protocol'
import { lazy, Suspense, useEffect, useState } from 'react'
import { locale, t } from '../../i18n'
import { api, errorText } from '../../lib/api'
import {
  Alert,
  Button,
  ConfirmActionDialog,
  Presence,
  SecureField,
  Spinner,
  TextField,
  toast,
} from '../../ui'
import { FeishuAppSteps, useFeishuApp } from './FeishuAppSteps'
import { FeishuAppTag } from './FeishuAppTag'
import './feishu.css'

// The QR code library is only needed once someone scans.
const FeishuScanDialog = lazy(() =>
  import('./FeishuScanDialog').then((m) => ({ default: m.FeishuScanDialog })),
)

const GUIDE = `https://yoqu.github.io/gonggong-space/${locale === 'en' ? 'en/' : ''}admin/feishu`

/**
 * App ID / App Secret of one Feishu app at `path` (GET/PUT/DELETE FeishuAppView). The secret is write-only:
 * leaving it empty keeps showing the saved app, filling both replaces it. `blocked` says why scanning must wait. A saved
 * app folds the scan and manual fields behind 更换应用…: scanning again replaces it, so it must not be the first thing seen.
 */
export function FeishuAppForm({
  path,
  removeLabel,
  blocked,
  onChange,
  onDirtyChange,
}: {
  path: string
  removeLabel: string
  blocked?: string
  /** After the app was saved, removed, scanned or its config retried. */
  onChange?: () => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  const feishu = useFeishuApp(path)
  const { app, error: loadError, loading: loadPending, retrying } = feishu
  const reload = () => {
    feishu.reload()
    onChange?.()
  }
  const retry = () => feishu.retry().then(onChange)
  const [appId, setAppId] = useState('')
  const [appSecret, setAppSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState(false)
  const [scan, setScan] = useState<'create' | 'update' | 'media' | null>(null)
  const [replacing, setReplacing] = useState(false)
  const isBot = path.startsWith('/bots/')
  const dirty = (!app || replacing) && Boolean(appId.trim() || appSecret.trim())

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const save = async () => {
    setBusy(true)
    setError('')
    try {
      await api.put<FeishuAppView>(path, { appId: appId.trim(), appSecret: appSecret.trim() })
      setAppId('')
      setAppSecret('')
      setReplacing(false)
      reload()
      toast({ type: 'success', message: t('飞书应用已保存') })
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  if (loadError)
    return (
      <div className="feishu-app">
        <Alert
          variant="error"
          title={t('飞书应用加载失败')}
          description={loadError}
          retrying={loadPending}
          onRetry={feishu.reload}
        />
      </div>
    )
  if (!feishu.data && loadPending)
    return (
      <div className="feishu-app">
        <Spinner />
      </div>
    )

  return (
    <div className="feishu-app">
      <div className="feishu-app__status">
        <FeishuAppTag app={app} />
        {app ? <span className="feishu-app__id">{app.appId}</span> : null}
      </div>
      {app ? <FeishuAppSteps app={app} retrying={retrying} onRetry={() => void retry()} /> : null}
      {app && !replacing ? (
        <div className="feishu-app__actions">
          <Button size="small" disabled={!!blocked} onClick={() => setScan('update')}>
            {t('更新权限')}
          </Button>
          {isBot && app.review !== 'pending' ? (
            <Button size="small" variant="plain" disabled={!!blocked} onClick={() => setScan('media')}>
              {t('开通附件上传')}
            </Button>
          ) : null}
          <Button size="small" variant="plain" onClick={() => setReplacing(true)}>
            {t('更换应用…')}
          </Button>
          <Button
            size="small"
            variant="plain"
            className="feishu-app__danger"
            onClick={() => setRemoving(true)}
          >
            {removeLabel}
          </Button>
          {blocked ? <span className="feishu-app__blocked">{blocked}</span> : null}
          <a className="feishu-app__guide" href={GUIDE} target="_blank" rel="noreferrer">
            {t('飞书后台配置说明')}
          </a>
        </div>
      ) : (
        <>
          <div className="feishu-app__actions">
            <Button
              size="small"
              variant={app || blocked ? undefined : 'primary'}
              disabled={!!blocked}
              onClick={() => setScan('create')}
            >
              {t('扫码创建或接入')}
            </Button>
            {blocked ? <span className="feishu-app__blocked">{blocked}</span> : null}
            <span className="feishu-app__or">{t('或手动填写已有应用的凭证')}</span>
            <a className="feishu-app__guide" href={GUIDE} target="_blank" rel="noreferrer">
              {t('飞书后台配置说明')}
            </a>
          </div>
          <div className="feishu-app__fields">
            <TextField
              aria-label="App ID"
              placeholder={app ? app.appId : 'cli_…'}
              autoComplete="off"
              value={appId}
              onChange={(e) => {
                setAppId(e.target.value)
                setError('')
              }}
            />
            <SecureField
              aria-label="App Secret"
              placeholder="App Secret"
              autoComplete="new-password"
              value={appSecret}
              onChange={(e) => {
                setAppSecret(e.target.value)
                setError('')
              }}
            />
          </div>
          {error ? <Alert variant="error" description={error} /> : null}
          <div className="feishu-app__actions">
            {app ? (
              <Button
                size="small"
                variant="plain"
                disabled={busy}
                onClick={() => {
                  setReplacing(false)
                  setAppId('')
                  setAppSecret('')
                  setError('')
                }}
              >
                {t('取消')}
              </Button>
            ) : null}
            <Button
              size="small"
              disabled={busy || !appId.trim() || !appSecret.trim()}
              loading={busy}
              onClick={() => void save()}
            >
              {app ? t('更换') : t('接入#verb')}
            </Button>
          </div>
        </>
      )}
      <Presence>
        {scan ? (
          <Suspense fallback={null}>
            <FeishuScanDialog
              path={path}
              update={scan !== 'create'}
              media={scan === 'media'}
              onClose={() => setScan(null)}
              onDone={() => {
                setReplacing(false)
                reload()
              }}
            />
          </Suspense>
        ) : null}
      </Presence>
      <Presence>
        {removing ? (
          <ConfirmActionDialog
            title={t('要{action} {appId} 吗？', { action: removeLabel, appId: app?.appId ?? '' })}
            message=""
            consequences={[
              t('断开该应用的长连接，飞书里将无法再使用它'),
              t('飞书开发者后台中的应用不受影响'),
            ]}
            label={t('移除')}
            done={t('已移除飞书应用')}
            run={() => api.del(path).then(reload)}
            onClose={() => setRemoving(false)}
          />
        ) : null}
      </Presence>
    </div>
  )
}
