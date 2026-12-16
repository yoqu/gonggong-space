import type { FeishuAppDto, FeishuAppView } from '@gonggong/protocol'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { toastError } from '../../lib/errors'
import { useGet } from '../../lib/useGet'
import { Button, Icon } from '../../ui'
import './feishu.css'

const FEISHU_ADMIN = 'https://www.feishu.cn/admin'
/** The server re-applies a pending dev config every minute; seeing that land is enough. */
const REVIEW_POLL_MS = 10_000

/** The Feishu app at `path`, refreshed while its long connection comes up or its approval is pending, with 立即检查 of its dev config. */
export function useFeishuApp(path: string) {
  const { data, error, loading, reload } = useGet<FeishuAppView>(path)
  const app = data?.app ?? null
  const [retrying, setRetrying] = useState(false)

  // A fresh connection reports in within seconds; an approval lands whenever the admin gets to it.
  useEffect(() => {
    const wait = app?.status === 'connecting' ? 3000 : app?.review === 'pending' ? REVIEW_POLL_MS : 0
    if (!wait) return
    const timer = setTimeout(reload, wait)
    return () => clearTimeout(timer)
  }, [app, reload])

  const retry = useCallback(async () => {
    setRetrying(true)
    try {
      await api.post<FeishuAppView>(`${path}/configure`, {})
      reload()
    } catch (e) {
      toastError(e)
    } finally {
      setRetrying(false)
    }
  }, [path, reload])

  return { data, app, error, loading, reload, retry, retrying }
}

type State = 'done' | 'wait' | 'warn' | 'fail' | 'note'

const LABEL: Record<State, string> = {
  done: t('已完成'),
  wait: t('等待中'),
  warn: t('待确认'),
  fail: t('未完成'),
  note: t('提醒'),
}

/**
 * A ring that keeps turning while waiting, then closes and draws its check when the step completes in view. Marks that
 * mount already done just sit there; warn/fail/note use the plain icons.
 */
function Mark({ state, land }: { state: State; land?: boolean }) {
  const first = useRef(state)
  const landed = state === 'done' && (land || first.current !== 'done')
  if (state !== 'done' && state !== 'wait')
    return (
      <Icon
        name={state === 'fail' ? 'xmark-circle' : 'exclamation-circle'}
        size={16}
        label={LABEL[state]}
        className="feishu-steps__mark"
      />
    )
  return (
    <svg
      viewBox="0 0 16 16"
      width={16}
      height={16}
      role="img"
      aria-label={LABEL[state]}
      className={`feishu-steps__mark feishu-mark feishu-mark--${state}${landed ? ' feishu-mark--landed' : ''}`}
    >
      <circle className="feishu-mark__track" cx="8" cy="8" r="6.5" pathLength={100} />
      <circle className="feishu-mark__ring" cx="8" cy="8" r="6.5" pathLength={100} />
      <path className="feishu-mark__check" d="M5.2 8.3 7.1 10.1 10.9 6.1" pathLength={100} />
    </svg>
  )
}

function Step({ state, title, children }: { state: State; title: string; children?: ReactNode }) {
  return (
    <li className={`feishu-steps__item feishu-steps__item--${state}`}>
      <Mark state={state} />
      <div className="feishu-steps__body">
        {/* A new title is a new fact: it fades in rather than flipping. */}
        <span key={title} className="feishu-steps__title ui-fade-swap">
          {title}
        </span>
        {children}
      </div>
    </li>
  )
}

/** Feishu's raw reason, for whoever needs to debug it; it never leads the step. */
function Detail({ text }: { text: string | null }) {
  if (!text) return null
  return (
    <details className="feishu-steps__more">
      <summary>{t('详情')}</summary>
      <span className="feishu-steps__detail">{text}</span>
    </details>
  )
}

/** Feishu cannot tell 共工 who may use the app: a new one is the creator's only until its range is widened. */
function RangeNote() {
  return (
    <span className="feishu-steps__desc">
      {t('新应用默认只有创建者可用。请在飞书管理后台把可用范围改为需要的成员')}{' '}
      <a href={FEISHU_ADMIN} target="_blank" rel="noreferrer">
        {t('打开飞书管理后台')}
      </a>
    </span>
  )
}

/**
 * What is left after an app is saved: its long connection, the Feishu admin's approval of its first version (the dev
 * config goes through only after), and its availability range, which Feishu does not report. Each title says where
 * things stand now, never where they will be. Folds into 已接通 once connected and approved; `full` (right after
 * scanning) keeps the range reminder then.
 */
export function FeishuAppSteps({
  app,
  retrying,
  onRetry,
  full,
  showRangeNote = true,
}: {
  app: FeishuAppDto
  retrying: boolean
  onRetry: () => void
  full?: boolean
  showRangeNote?: boolean
}) {
  const ready = app.status === 'connected' && app.review === 'approved'
  // Approved while the dialog is open: the summary's check draws in, so the change is seen, not just found.
  const arrived = !useRef(ready).current && ready
  // The status tag beside already says 已接通; only right after scanning is the range still worth a reminder.
  if (ready)
    return full ? (
      <div className="feishu-steps__done ui-fade-swap">
        <span className="feishu-steps__ok">
          <Mark state="done" land={arrived} />
          {t('已接通')}
        </span>
        {showRangeNote ? <RangeNote /> : null}
      </div>
    ) : null
  const link = app.status === 'connected' ? 'done' : app.status === 'connecting' ? 'wait' : 'fail'
  return (
    <ul className="feishu-steps" aria-label={t('接入进度')}>
      <Step
        state={link}
        title={link === 'done' ? t('已连上飞书') : link === 'wait' ? t('正在连接飞书') : t('连接飞书失败')}
      >
        {app.error ? <span className="feishu-steps__detail">{app.error}</span> : null}
      </Step>
      {app.review === 'approved' ? (
        <Step state="done" title={t('飞书管理员已审核通过')} />
      ) : app.review === 'pending' ? (
        <Step state="wait" title={t('等待飞书管理员审核')}>
          <span className="feishu-steps__desc">
            {t('管理员通过后自动生效，无需回来操作')}{' '}
            <a href={FEISHU_ADMIN} target="_blank" rel="noreferrer">
              {t('去审核')}
            </a>
          </span>
          <span className="feishu-steps__actions">
            <Button size="small" variant="plain" loading={retrying} disabled={retrying} onClick={onRetry}>
              {t('立即检查')}
            </Button>
            <Detail text={app.configError} />
          </span>
        </Step>
      ) : (
        <Step state="warn" title={t('确认应用已发布')}>
          <span className="feishu-steps__desc">{t('请在飞书开发者后台确认已发布')}</span>
          {app.configError ? <span className="feishu-steps__detail">{app.configError}</span> : null}
        </Step>
      )}
      {showRangeNote ? (
        <Step state="note" title={t('开放给成员')}>
          <RangeNote />
        </Step>
      ) : null}
    </ul>
  )
}
