import type { BotDto, BotPlaceDto, UserBriefDto, UserDto } from '@gonggong/protocol'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { t } from '../../i18n'
import { api, errorText } from '../../lib/api'
import { cx } from '../../lib/cx'
import { realtime } from '../../lib/realtime'
import { ago } from '../../lib/time'
import { useGet } from '../../lib/useGet'
import { Alert, Button, ChatHeader, DiscardChangesDialog, SegmentedControl, Spinner, Tag } from '../../ui'
import { RUN_STATUS } from '../chat/TimelineItems'
import { figureOfFace } from '../home/stage/looks'
import { stepText } from '../runs/mcp'
import { UsageWorkspace } from '../usage/UsageWorkspace'
import { BotAvatar, botMood, botRole, faceOf, roleOf } from './avatars'
import { BotDetail, type BotTab, BotWarning } from './BotSettings'
import { IpFigure } from './IpFigure'
import { agentLine, PRESENCE } from './model'
import { ShareRequestAction, useDm } from './ShareRequest'
import './bots.css'

/** Coalesces a burst of run updates into one refetch. */
const REFETCH_MS = 300

/** Groups the bot is in; refetched whenever one of its runs changes, a live turn's step moves in place. */
function usePlaces(botId: string, enabled: boolean) {
  const [places, setPlaces] = useState<BotPlaceDto[] | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [prevBotId, setPrevBotId] = useState(botId)
  if (prevBotId !== botId) {
    setPrevBotId(botId)
    setPlaces(null)
    setError('')
  }
  const loadRef = useRef<() => void>(() => {})
  const reload = useCallback(() => loadRef.current(), [])

  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let seq = 0
    const load = () => {
      clearTimeout(timer)
      const mine = ++seq
      setLoading(true)
      api.get<BotPlaceDto[]>(`/bots/${botId}/activity`).then(
        (p) => {
          if (mine !== seq) return
          setPlaces(p)
          setError('')
          setLoading(false)
        },
        (e) => {
          if (mine !== seq) return
          // Keep previously loaded places visible if a background refresh fails.
          setError(errorText(e))
          setLoading(false)
        },
      )
    }
    loadRef.current = load
    load()
    const off = realtime.subscribe((e) => {
      if (e.t === 'run.step' && e.botId === botId)
        setPlaces(
          (ps) =>
            ps?.map((p) =>
              p.run?.id === e.runId ? { ...p, run: { ...p.run, step: e.step, stepI18n: e.stepI18n } } : p,
            ) ?? null,
        )
      if (e.t !== 'run.updated' || e.run.botId !== botId) return
      clearTimeout(timer)
      timer = setTimeout(load, REFETCH_MS)
    })
    return () => {
      seq++
      loadRef.current = () => {}
      clearTimeout(timer)
      off()
    }
  }, [botId, enabled])

  return { places, error, loading, reload }
}

/** `~` for the home dir; the daemon's managed dir (<home>/workspaces/<groupId>/…) gets a name instead of its ids. */
export function workspaceText(path: string, groupId?: string) {
  if (groupId && path.includes(`/workspaces/${groupId}/`)) return t('托管工作区')
  return path.replace(/^(\/Users|\/home)\/[^/]+(?=\/|$)/, '~')
}

function WorkspacePath({ path, groupId }: { path: string; groupId?: string }) {
  return (
    <span className="bot-page__path" title={path}>
      {workspaceText(path, groupId)}
    </span>
  )
}

function idleText(bot: BotDto) {
  if (bot.presence === 'online') return t('空闲，在群里 @ 它即可开工')
  if (bot.presence === 'offline')
    return t('{machine} 离线，被 @ 的请求会等待电脑上线', { machine: bot.machineName ?? t('电脑') })
  return PRESENCE[bot.presence].label
}

function Card({ title, meta, children }: { title: string; meta?: ReactNode; children: ReactNode }) {
  return (
    <section className="usage-card" aria-label={title}>
      <div className="usage-card__head">
        <span className="usage-card__title">{title}</span>
        {meta ? <span className="usage-card__meta">{meta}</span> : null}
      </div>
      {children}
    </section>
  )
}

function Live({ bot, places }: { bot: BotDto; places: BotPlaceDto[] | null }) {
  if (!places) return <Spinner />
  const live = places.filter((p) => p.run)
  if (!live.length) return <p className="bot-page__idle">{idleText(bot)}</p>
  return (
    <ul className="bot-page__list" aria-label={t('正在工作')}>
      {live.map((p) => {
        const run = p.run as NonNullable<BotPlaceDto['run']>
        return (
          <li key={p.groupId} className="bot-page__live">
            <div className="bot-page__line">
              <Link to={`/g/${p.groupId}`} className="bot-page__group">
                {p.groupName}
              </Link>
              <Tag tone={RUN_STATUS[run.status].tone}>{RUN_STATUS[run.status].label}</Tag>
              {run.startedAt ? (
                <span className="bot-page__muted">{t('{ago}开始', { ago: ago(run.startedAt) })}</span>
              ) : null}
            </div>
            {run.step ? <span className="bot-page__step">{stepText(run)}</span> : null}
            {p.workspacePath ? <WorkspacePath path={p.workspacePath} groupId={p.groupId} /> : null}
          </li>
        )
      })}
    </ul>
  )
}

const PLACES_PREVIEW = 5

function Places({ places }: { places: BotPlaceDto[] }) {
  const [expanded, setExpanded] = useState(false)
  if (!places.length) return <p className="bot-page__idle">{t('还没有加入任何群，把它拉进群后即可 @ 它')}</p>
  const overflow = places.length > PLACES_PREVIEW
  const shown = overflow && !expanded ? places.slice(0, PLACES_PREVIEW) : places
  return (
    <>
      <ul
        className={cx('bot-page__list', overflow && expanded && 'bot-page__list--scroll')}
        aria-label={t('工作位置')}
      >
        {shown.map((p) => (
          <li key={p.groupId}>
            <Link to={`/g/${p.groupId}`} className="bot-page__place">
              <span className="bot-page__line">
                <span className="bot-page__group">{p.groupName}</span>
                {p.groupKind === 'dm' ? <Tag tone="gray">{t('私聊')}</Tag> : null}
                <span className="spacer" />
                <span className="bot-page__muted">{p.lastRunAt ? ago(p.lastRunAt) : t('尚未运行')}</span>
              </span>
              {p.workspacePath ? (
                <WorkspacePath path={p.workspacePath} groupId={p.groupId} />
              ) : (
                <span className="bot-page__muted">{t('工作区未就绪')}</span>
              )}
              {p.dirs.map((d) => (
                <WorkspacePath key={d} path={d} />
              ))}
            </Link>
          </li>
        ))}
      </ul>
      {overflow ? (
        <div className="bot-page__places-more">
          <Button size="small" variant="plain" onClick={() => setExpanded((v) => !v)}>
            {expanded ? t('收起') : t('展开全部 {n} 个群', { n: places.length })}
          </Button>
        </div>
      ) : null}
    </>
  )
}

type BotPageMode = 'settings' | 'activity'

/**
 * A bot opened from the sidebar: embeds unified BotDetail settings with a Settings | Activity & Usage toggle.
 */
export function BotPage({
  bot,
  me,
  onSettings: _onSettings,
  onBack,
}: {
  bot: BotDto
  me: UserDto
  onSettings?: (tab?: BotTab) => void
  onBack?: () => void
}) {
  const owner = me.id === bot.ownerId
  const canView = owner || me.role === 'sysadmin'
  const shared = bot.sharedWith.includes(me.id)
  const [mode, setMode] = useState<BotPageMode>('settings')
  const [dirty, setDirty] = useState(false)
  const [pendingMode, setPendingMode] = useState<BotPageMode | null>(null)
  const {
    places,
    error: placesError,
    loading: placesLoading,
    reload: reloadPlaces,
  } = usePlaces(bot.id, canView && mode === 'activity')
  const users = useGet<UserBriefDto[]>('/users').data ?? []
  const openDm = useDm(bot)
  const role = roleOf(botRole(bot), bot.agentKind)
  const presence = PRESENCE[bot.presence]

  const switchMode = (next: BotPageMode) => {
    if (next === mode) return
    if (mode === 'settings' && dirty) {
      setPendingMode(next)
      return
    }
    setMode(next)
  }

  return (
    <section className="bot-page" aria-label={t('Bot 概况')}>
      <ChatHeader
        avatar={<BotAvatar id={bot.id} name={bot.name} size={32} />}
        title={bot.name}
        subtitle={[agentLine(bot), bot.machineName, bot.ownerName].filter(Boolean).join(' · ')}
        onBack={onBack}
        trailing={owner || shared ? undefined : <ShareRequestAction bot={bot} toolbar />}
        actions={
          owner || shared
            ? [
                {
                  icon: 'bubble' as const,
                  label: t('私聊#chat'),
                  text: t('私聊#chat'),
                  disabled: openDm.opening,
                  onClick: () => void openDm(),
                },
              ]
            : []
        }
      />
      <div className="bot-page__body">
        <div className="bot-page__top">
          <div className="bot-page__hero">
            {bot.avatarUrl ? (
              <BotAvatar id={bot.id} name={bot.name} size={56} />
            ) : (
              <div className="bot-page__stage" title={t('点一下互动')}>
                <IpFigure
                  kind={figureOfFace(faceOf(bot))}
                  size={76}
                  lod="stage"
                  mood={botMood(bot)}
                  interactive
                  phaseSeed={bot.id}
                  label={bot.name}
                />
              </div>
            )}
            <div className="bot-page__intro">
              <div className="bot-page__line">
                <span className="bot-page__role">
                  {role.name} · {role.mix}
                </span>
                <span className="bot-page__presence">
                  <span
                    className="bot-page__dot"
                    data-presence={bot.presence}
                    style={{ color: presence.color }}
                  />
                  {presence.label}
                </span>
                {shared ? <Tag tone="blue">{t('{owner} 共享给你', { owner: bot.ownerName })}</Tag> : null}
              </div>
            </div>
          </div>
          {canView || shared ? (
            <SegmentedControl<BotPageMode>
              aria-label={t('视图')}
              value={mode}
              items={[
                { value: 'settings', label: t('设置') },
                { value: 'activity', label: t('动态与用量') },
              ]}
              onChange={switchMode}
            />
          ) : null}
        </div>

        {mode === 'settings' ? (
          <BotDetail
            key={bot.id}
            bot={bot}
            me={me}
            users={users}
            plain
            layout="split"
            onDirtyChange={setDirty}
          />
        ) : (
          <div className="bot-page__main">
            <BotWarning bot={bot} users={users} owner={owner} />
            {canView ? (
              placesError && !places ? (
                <Alert
                  variant="error"
                  title={t('动态加载失败')}
                  description={placesError}
                  retrying={placesLoading}
                  onRetry={reloadPlaces}
                />
              ) : (
                <>
                  <Card title={t('正在工作')}>
                    <Live bot={bot} places={places} />
                  </Card>
                  {places ? (
                    <Card title={t('工作位置')} meta={t('{n} 个群', { n: places.length })}>
                      <Places places={places} />
                    </Card>
                  ) : null}
                </>
              )
            ) : null}
            <UsageWorkspace key={bot.id} base="/usage" botId={bot.id} showTeamFilter={false} />
          </div>
        )}
      </div>
      <DiscardChangesDialog
        open={!!pendingMode}
        onCancel={() => setPendingMode(null)}
        onDiscard={() => {
          const next = pendingMode
          setPendingMode(null)
          setDirty(false)
          if (next) setMode(next)
        }}
      />
    </section>
  )
}
