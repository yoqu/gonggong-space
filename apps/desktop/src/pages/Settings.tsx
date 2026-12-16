import type { Locale } from '@gonggong/protocol'
import { type GlassPreference, getGlass, setGlass } from '@web/app/glass'
import { MirrorRows } from '@web/features/machines/MirrorRows'
import { SaveStatus, useSaves } from '@web/features/machines/save'
import {
  Alert,
  AlertDialog,
  Button,
  GroupBox,
  GroupRow,
  HelpButton,
  SegmentedControl,
  Skeleton,
  Switch,
  TextField,
} from '@web/ui'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import logo from '../assets/logo.svg'
import { locale, setLocale, t } from '../i18n'
import { ipc, type Mirror, type Settings } from '../ipc'
import { formatEnv, parseEnv } from '../lib/env'
import { host } from '../lib/labels'
import { fail, PathValue } from '../lib/ui'
import { useUnbind } from '../lib/unbind'
import { useIpc } from '../lib/useIpc'
import { ConnectionDiagnosticsDialog } from '../shell/ConnectionDiagnosticsDialog'
import { UpdateAction } from '../shell/UpdateBanner'
import { useDaemon } from '../store'
import { getTheme, setTheme, type ThemePreference } from '../theme'
import { checkForUpdate, type UpdatePhase, useUpdate } from '../updater'
import type { PageProps } from '.'

const LANGUAGES: { value: Locale; label: string }[] = [
  { value: 'zh', label: '中文' },
  { value: 'en', label: 'English' },
]

const APPEARANCE: { value: ThemePreference; label: string }[] = [
  { value: 'light', label: t('浅色') },
  { value: 'dark', label: t('深色') },
  { value: 'system', label: t('跟随系统') },
]

const GLASS: { value: GlassPreference; label: string }[] = [
  { value: 'clear', label: t('清透') },
  { value: 'standard', label: t('标准') },
  { value: 'tinted', label: t('着色') },
]

/**
 * 环境变量 the agents start with, edited as `KEY=VALUE` lines and saved like 镜像源 on blur and when leaving the page,
 * never while typing (a half-typed `KEY=` would reach the agents). Emptying a non-empty list is confirmed on blur and
 * not saved when leaving.
 */
function EnvRows({
  env,
  status,
  onSave,
  onRefuse,
  onAccept,
}: {
  env: Record<string, string>
  status: ReactNode
  onSave: (e: Record<string, string>) => Promise<boolean>
  onRefuse: (error: string) => void
  onAccept: () => void
}) {
  const [text, setText] = useState(() => formatEnv(env))
  const [confirmEmpty, setConfirmEmpty] = useState(false)
  const saved = useRef<Record<string, string>>(env)
  const sent = useRef(JSON.stringify(env))
  const inflight = useRef<string | null>(null)
  const queued = useRef<{ key: string; value: Record<string, string> } | null>(null)
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave
  const latest = useRef(text)
  const flush = (key: string, parsed: Record<string, string>) => {
    inflight.current = key
    void onSaveRef
      .current(parsed)
      .then((ok) => {
        if (ok) {
          saved.current = parsed
          sent.current = key
        }
      })
      .catch(() => {})
      .finally(() => {
        if (inflight.current === key) inflight.current = null
        const next = queued.current
        queued.current = null
        if (next && next.key !== sent.current) flush(next.key, next.value)
      })
  }
  const send = (parsed: Record<string, string>) => {
    const key = JSON.stringify(parsed)
    const effective = queued.current?.key ?? inflight.current ?? sent.current
    if (key === effective) return
    if (inflight.current !== null) {
      queued.current = key === inflight.current ? null : { key, value: parsed }
      return
    }
    flush(key, parsed)
  }
  const commit = (value: string, leaving: boolean) => {
    let parsed: Record<string, string>
    try {
      parsed = parseEnv(value)
    } catch (e) {
      if (!leaving) onRefuse((e as Error).message)
      return
    }
    onAccept()
    const effective = queued.current?.key ?? inflight.current ?? sent.current
    if (Object.keys(parsed).length === 0 && effective !== '{}') {
      if (!leaving) setConfirmEmpty(true)
      return
    }
    send(parsed)
  }
  const commitRef = useRef(commit)
  commitRef.current = commit
  useEffect(() => () => commitRef.current(latest.current, true), [])
  const dirty = confirmEmpty || text !== formatEnv(saved.current)
  return (
    <GroupRow
      label={t('环境变量')}
      description={t('启动 Agent 时附加，每行一个 KEY=VALUE；新启动的 Agent 进程生效')}
    >
      <span className="dk-inline" data-dirty={dirty ? 'true' : undefined}>
        {confirmEmpty ? (
          <>
            <span className="dk-sub">{t('环境变量已清空，确认保存？')}</span>
            <Button
              size="small"
              onClick={() => {
                const restored = formatEnv(saved.current)
                latest.current = restored
                setText(restored)
                setConfirmEmpty(false)
                onAccept()
              }}
            >
              {t('取消')}
            </Button>
            <Button
              size="small"
              onClick={() => {
                setConfirmEmpty(false)
                send({})
              }}
            >
              {t('保存')}
            </Button>
          </>
        ) : (
          status
        )}
        <TextField
          multiline
          rows={3}
          aria-label={t('环境变量')}
          style={{ width: 320 }}
          placeholder="KEY=VALUE"
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            latest.current = e.target.value
            setConfirmEmpty(false)
          }}
          onBlur={() => commit(text, false)}
        />
      </span>
    </GroupRow>
  )
}

function updateLabel(s: UpdatePhase) {
  switch (s.phase) {
    case 'idle':
      return null
    case 'checking':
      return t('正在检查更新…')
    case 'latest':
      return t('已是最新版本')
    case 'downloading':
      return t('正在下载 v{v}…', { v: s.version })
    case 'ready':
      return t('v{v} 已下载，重启以更新', { v: s.version })
    case 'installing':
      return t('正在安装 v{v}…', { v: s.version })
    case 'error':
      return t('检查更新失败：{message}', { message: s.message })
  }
}

/** 版本: this app's version, the update status and 检查更新 / 立即重启. */
function VersionRow({ version }: { version: string | undefined }) {
  const state = useUpdate((s) => s.state)
  return (
    <GroupRow label={t('版本')} description={updateLabel(state) ?? undefined}>
      <span className="dk-inline">
        <span className="dk-value">{version ? `v${version}` : ''}</span>
        <UpdateAction />
      </span>
    </GroupRow>
  )
}

export function SettingsPage(_: PageProps) {
  const info = useDaemon((s) => s.info)
  const snapshot = useDaemon((s) => s.snapshot)
  const settingsQ = useIpc(ipc.settings)
  const [patch, setPatch] = useState<Partial<Settings>>({})
  const settings: Settings | null = settingsQ.data ? { ...settingsQ.data, ...patch } : null
  const [theme, setThemeState] = useState<ThemePreference>(() => getTheme())
  const [glass, setGlassState] = useState<GlassPreference>(() => getGlass())
  const [diagOpen, setDiagOpen] = useState(false)
  const [retryingReg, setRetryingReg] = useState(false)
  const [adoptOpen, setAdoptOpen] = useState(false)
  const [adoptError, setAdoptError] = useState('')
  const [adopting, setAdopting] = useState(false)
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [cleaningUp, setCleaningUp] = useState(false)
  const [cleanupError, setCleanupError] = useState('')
  const [savingToggles, setSavingToggles] = useState<Record<string, boolean>>({})

  const toggle =
    (
      key: 'autoUpgrade' | 'keepAliveOnQuit' | 'autoConnectAtLogin' | 'hideDockOnClose',
      save: (on: boolean) => Promise<void>,
    ) =>
    async (on: boolean) => {
      if (savingToggles[key]) return
      setSavingToggles((s) => ({ ...s, [key]: true }))
      try {
        await save(on)
        setPatch((p) => ({
          ...p,
          [key]: on,
          ...(key === 'autoConnectAtLogin' ? { registrationError: null, autostartPendingVerify: false } : {}),
        }))
        if (key === 'autoUpgrade') {
          useUpdate.setState({ auto: on })
          if (on) void checkForUpdate()
        }
      } catch (e) {
        fail(e)
      } finally {
        setSavingToggles((s) => ({ ...s, [key]: false }))
      }
    }

  const externalOrigin =
    snapshot.phase === 'running' && snapshot.origin && snapshot.origin !== 'desktopManaged'
      ? snapshot.origin
      : null
  const externalBlocked = Boolean(externalOrigin || settings?.externalServiceDetected)
  const autostartAvailable = settings?.autostartAvailable ?? true

  const retryRegistration = async () => {
    if (retryingReg) return
    setRetryingReg(true)
    try {
      await ipc.retryAutostartRegistration()
      setPatch((p) => ({ ...p, registrationError: null, autostartPendingVerify: false }))
      await settingsQ.reload()
    } catch (e) {
      fail(e)
    } finally {
      setRetryingReg(false)
    }
  }

  const adoptExternal = async () => {
    if (adopting) return
    setAdopting(true)
    setAdoptError('')
    try {
      await ipc.adoptExternalService()
      setPatch((p) => ({
        ...p,
        externalServiceDetected: false,
        keepAliveOnQuit: true,
        autoConnectAtLogin: true,
        registrationError: null,
      }))
      setAdoptOpen(false)
      await settingsQ.reload()
    } catch (e) {
      setAdoptError(e instanceof Error ? e.message : String(e))
    } finally {
      setAdopting(false)
    }
  }

  const runCleanup = async () => {
    if (cleaningUp) return
    setCleaningUp(true)
    setCleanupError('')
    try {
      await ipc.uninstallCleanup(true)
      setCleanupOpen(false)
    } catch (e) {
      setCleanupError(e instanceof Error ? e.message : String(e))
    } finally {
      setCleaningUp(false)
    }
  }

  const unbind = useUnbind()

  const saves = useSaves()
  const saveMirror = (mirror: Mirror) =>
    saves.save('mirror', async () => {
      await ipc.setMirror(mirror).catch((e) => {
        throw new Error(String(e))
      })
      setPatch((p) => ({ ...p, mirror }))
      return undefined
    })

  const saveEnv = (env: Record<string, string>) =>
    saves.save('env', async () => {
      await ipc.setEnv(env).catch((e) => {
        throw new Error(String(e))
      })
      setPatch((p) => ({ ...p, env }))
      return undefined
    })

  return (
    <>
      <GroupBox>
        <GroupRow label={t('语言')}>
          <SegmentedControl
            aria-label={t('语言')}
            items={LANGUAGES}
            value={locale}
            onChange={(v) => {
              if (v !== locale) setLocale(v)
            }}
          />
        </GroupRow>
        <GroupRow label={t('主题')}>
          <SegmentedControl
            aria-label={t('主题')}
            items={APPEARANCE}
            value={theme}
            onChange={(v) => {
              setTheme(v)
              setThemeState(v)
            }}
          />
        </GroupRow>
        <GroupRow label={t('玻璃效果')} description={t('调节侧栏、菜单和浮层的透明程度')}>
          <SegmentedControl
            aria-label={t('玻璃效果')}
            items={GLASS}
            value={glass}
            onChange={(v) => {
              setGlass(v)
              setGlassState(v)
            }}
          />
        </GroupRow>
      </GroupBox>
      {!settings && settingsQ.error ? (
        <Alert
          variant="error"
          description={settingsQ.error}
          retrying={settingsQ.loading}
          onRetry={() => void settingsQ.reload()}
        />
      ) : null}
      <GroupBox>
        <VersionRow version={info?.version} />
        <GroupRow label={t('自动升级')} description={t('自动下载新版本，本机任务结束后自动重启生效')}>
          <span className="dk-inline">
            <HelpButton help={t('发现不兼容的旧版本时，会提示你升级后再连接。')} />
            <Switch
              aria-label={t('自动升级')}
              checked={settings?.autoUpgrade ?? false}
              disabled={!settings}
              loading={Boolean(savingToggles.autoUpgrade)}
              onChange={toggle('autoUpgrade', ipc.setAutoUpgrade)}
            />
          </span>
        </GroupRow>
        <GroupRow
          label={t('退出客户端后保持连接')}
          description={t('关闭或退出客户端窗口后，后台服务继续保持在线')}
        >
          <Switch
            aria-label={t('退出客户端后保持连接')}
            checked={settings?.keepAliveOnQuit ?? true}
            disabled={!settings || Boolean(externalOrigin)}
            loading={Boolean(savingToggles.keepAliveOnQuit)}
            onChange={toggle('keepAliveOnQuit', ipc.setKeepAliveOnQuit)}
          />
        </GroupRow>
        <GroupRow
          label={t('登录系统后自动连接')}
          description={
            !autostartAvailable
              ? t('当前环境不支持用户级后台自启')
              : (settings?.keepAliveOnQuit ?? true)
                ? t('系统登录后静默启动后台服务，不弹出客户端窗口')
                : t('需先开启「退出客户端后保持连接」')
          }
        >
          <Switch
            aria-label={t('登录系统后自动连接')}
            checked={Boolean((settings?.keepAliveOnQuit ?? true) && settings?.autoConnectAtLogin)}
            disabled={
              !settings || !(settings.keepAliveOnQuit ?? true) || externalBlocked || !autostartAvailable
            }
            loading={Boolean(savingToggles.autoConnectAtLogin)}
            onChange={toggle('autoConnectAtLogin', ipc.setAutoConnectAtLogin)}
          />
        </GroupRow>
        {settings && (settings.registrationError || settings.autostartPendingVerify) ? (
          <Alert
            variant="warning"
            description={settings.registrationError ?? t('无法确认旧版自启设置，请手动开启或点击重试注册')}
            retrying={retryingReg}
            retryLabel={t('重试注册')}
            onRetry={() => void retryRegistration()}
          />
        ) : null}
        {externalBlocked ? (
          <Alert
            variant="info"
            description={
              externalOrigin === 'cliService' || settings?.externalServiceDetected
                ? t('当前由外部终端服务（gg service）管理运行与自启，退出客户端不会中断它')
                : t('当前由外部终端（gg run）运行，退出客户端不会中断它')
            }
            retrying={adopting}
            retryLabel={t('切换为客户端管理')}
            onRetry={
              settings?.externalServiceDetected
                ? () => {
                    setAdoptError('')
                    setAdoptOpen(true)
                  }
                : undefined
            }
          />
        ) : null}
        {info?.machine.os === 'macos' ? (
          <GroupRow
            label={t('关闭窗口后隐藏程序坞图标')}
            description={t('保留菜单栏图标，可从菜单栏重新打开；后台服务继续运行')}
          >
            <Switch
              aria-label={t('关闭窗口后隐藏程序坞图标')}
              checked={settings?.hideDockOnClose ?? false}
              disabled={!settings}
              loading={Boolean(savingToggles.hideDockOnClose)}
              onChange={toggle('hideDockOnClose', ipc.setHideDockOnClose)}
            />
          </GroupRow>
        ) : null}
      </GroupBox>
      {settings || !settingsQ.error ? (
        <GroupBox>
          {settings ? (
            <MirrorRows
              key={JSON.stringify(settings.mirror)}
              mirror={settings.mirror}
              status={<SaveStatus state={saves.status('mirror')} />}
              onSave={saveMirror}
            />
          ) : (
            <GroupRow label={t('镜像源')}>
              <Skeleton count={1} width={160} />
            </GroupRow>
          )}
        </GroupBox>
      ) : null}
      {settings ? (
        <GroupBox>
          <EnvRows
            env={settings.env}
            status={<SaveStatus state={saves.status('env')} />}
            onSave={saveEnv}
            onRefuse={(error) => saves.refuse('env', error)}
            onAccept={() => saves.accept('env')}
          />
        </GroupBox>
      ) : null}
      <GroupBox>
        <GroupRow label={t('工作区根目录')} description={t('托管工作区与附件目录')}>
          {info ? <PathValue path={info.workspacesDir} /> : <Skeleton count={1} width={160} />}
        </GroupRow>
        <GroupRow label={t('备份目录')} description={t('被覆盖的本地修改、中断的半成品')}>
          {info ? <PathValue path={info.backupsDir} /> : <Skeleton count={1} width={160} />}
        </GroupRow>
        <GroupRow
          label={t('服务器')}
          description={
            !info?.server || info.server.startsWith('https://')
              ? t('由本机主动加密连接服务器')
              : t('由本机主动连接服务器（当前为未加密 HTTP）')
          }
        >
          <span className="dk-value">{host(info?.server)}</span>
        </GroupRow>
        <GroupRow label={t('连接诊断')} onClick={() => setDiagOpen(true)} />
      </GroupBox>
      <GroupBox>
        <GroupRow label={t('卸载前清理后台服务…')} onClick={() => setCleanupOpen(true)} />
        <GroupRow label={t('解除绑定…')} destructive onClick={unbind.request} />
      </GroupBox>
      <p className="dk-footnote">{t('解除绑定后清除团队密钥与托管工作区，本机备份保留。')}</p>
      <ConnectionDiagnosticsDialog open={diagOpen} onClose={() => setDiagOpen(false)} />
      <AlertDialog
        open={adoptOpen}
        onClose={() => !adopting && setAdoptOpen(false)}
        icon={<img src={logo} alt="" width={48} height={48} />}
        title={t('要改为由客户端管理后台服务吗？')}
        message={t('将卸载外部终端服务，改由共工桌面端统一管理后台连接与开机自启。')}
        detail={adoptError ? <Alert variant="error" description={adoptError} /> : null}
        actions={[
          { label: t('取消'), disabled: adopting, onClick: () => setAdoptOpen(false) },
          {
            label: t('确认接管'),
            variant: 'primary',
            disabled: adopting,
            loading: adopting,
            onClick: () => void adoptExternal(),
          },
        ]}
      />
      <AlertDialog
        open={cleanupOpen}
        onClose={() => !cleaningUp && setCleanupOpen(false)}
        icon={<img src={logo} alt="" width={48} height={48} />}
        title={t('要清理桌面端后台服务吗？')}
        message={t('将停止桌面端托管的后台服务并取消登录自动连接，保留登录凭据、托管工作区与本地备份。')}
        detail={cleanupError ? <Alert variant="error" description={cleanupError} /> : null}
        actions={[
          { label: t('取消'), disabled: cleaningUp, onClick: () => setCleanupOpen(false) },
          {
            label: t('清理后台服务'),
            variant: 'destructive',
            disabled: cleaningUp,
            loading: cleaningUp,
            onClick: () => void runCleanup(),
          },
        ]}
      />
      {unbind.dialog}
    </>
  )
}
