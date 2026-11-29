import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useShallow } from 'zustand/shallow'
import { useIsBuilder } from '../../app/builder'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { Button, EmptyState, Icon, Spinner, usePresence } from '../../ui'
import { TeamSwitcher } from '../teams/TeamSwitcher'
import { buildFactory } from './adapter'
import type { FactoryController, FactoryTarget } from './engine/controller'
import { FactoryDrawer } from './FactoryDrawer'
import { FactoryFallbackList } from './FactoryFallbackList'
import { FactoryStage } from './FactoryStage'
import { FactoryStatusBar } from './FactoryStatusBar'
import { type FactorySelection, runSelection, selectionKey, selectionOf } from './selection'
import { useFactoryData, useFactoryLive } from './store'
import { campusStats, onlyMine, pendingFigures } from './summary'
import './factory.css'

const subscribeTheme = (cb: () => void) => {
  const mo = new MutationObserver(cb)
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => mo.disconnect()
}
const currentTheme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))

/** What the page leaves in its history entry on the way out, so coming back lands on it again. */
interface FactoryView {
  selection: FactorySelection | null
  mineOnly: boolean
}

/**
 * 沙盘: the team's groups, threads and bots as a 3D campus (or a card list where 3D can't run). A click selects and
 * opens the drawer; only its explicit button leaves the page.
 */
export function FactoryPage({ onBack }: { onBack?: () => void } = {}) {
  const navigate = useNavigate()
  const location = useLocation()
  const back = location.state as Partial<FactoryView> | null
  const builder = useIsBuilder()
  const me = useSession((s) => s.user?.id ?? '')
  const { groups, bots, loaded } = useWorkspace(
    useShallow((s) => ({ groups: s.groups, bots: s.bots, loaded: s.loaded })),
  )
  const board = useFactoryData()
  useFactoryLive()
  const [mineToggle, setMineOnly] = useState(back?.mineOnly ?? false)
  const hasMine = bots.some((b) => b.ownerId === me)
  const mineOnly = mineToggle && hasMine
  const model = useMemo(() => {
    const all = buildFactory({ ...board, groups, bots }, me)
    return mineOnly ? onlyMine(all) : all
  }, [board, groups, bots, me, mineOnly])
  const [glFailed, setGlFailed] = useState(false)
  const theme = useSyncExternalStore(subscribeTheme, currentTheme)
  const [selection, setSelection] = useState<FactorySelection | null>(back?.selection ?? null)
  const selected = selection && selectionKey(selection)
  // The drawer leaves showing what it showed last.
  const drawer = usePresence(!!selection, { timeout: 200 })
  const [shown, setShown] = useState(selection)
  if (selection && selection !== shown) setShown(selection)
  const open = (href: string) => {
    const view: FactoryView = { selection, mineOnly }
    navigate(location, { replace: true, state: view })
    navigate(href)
  }
  const onPick = useCallback(
    (target: FactoryTarget | null) => setSelection(target && selectionOf(target)),
    [],
  )
  const toggle = (s: FactorySelection) =>
    setSelection((cur) => (cur && selectionKey(cur) === selectionKey(s) ? null : s))
  const controller = useRef<FactoryController | null>(null)
  useEffect(() => {
    if (!selection) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !typing(e.target)) setSelection(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selection])
  const onUnavailable = useCallback(() => setGlFailed(true), [])
  const empty = !model.workshops.length && !model.lounge.length
  const stats = campusStats(model)
  const pending = pendingFigures(model)
  const tour = useRef(0)
  const nextPending = () => {
    const f = pending[tour.current++ % pending.length]
    if (f) setSelection(runSelection(f))
  }

  return (
    <section className="factory" aria-label={t('沙盘')}>
      <header className="factory__head">
        {onBack ? (
          <button type="button" className="pn-chathead__back" aria-label={t('返回')} onClick={onBack}>
            <Icon name="chevron-left" size={20} weight={1.8} />
          </button>
        ) : null}
        <TeamSwitcher redirectPath="/sandbox" />
        <h1 className="factory__title">{t('沙盘')}</h1>
        <span className="factory__stats">{t('{working} 工作中 · {idle} 空闲 · {groups} 活跃群', stats)}</span>
        <span className="spacer" />
        {pending.length ? (
          <Button size="small" variant="primary" icon="bell" className="ui-pop-in" onClick={nextPending}>
            {t('待处理 {n} 项', { n: pending.length })}
          </Button>
        ) : null}
        {hasMine ? (
          <Button
            size="small"
            variant={mineOnly ? 'default' : 'plain'}
            icon="person"
            aria-pressed={mineOnly}
            onClick={() => setMineOnly(!mineOnly)}
          >
            {t('只看我的 Bot')}
          </Button>
        ) : null}
      </header>
      {!loaded ? (
        <div className="factory__center">
          <Spinner size={18} />
        </div>
      ) : empty ? (
        <div className="factory__center">
          {mineOnly ? (
            <EmptyState
              icon="person"
              title={t('我的 Bot 暂无动态')}
              action={<Button onClick={() => setMineOnly(false)}>{t('显示全部')}</Button>}
            />
          ) : (
            <EmptyState
              icon="layers"
              title={t('还没有 Bot')}
              action={builder ? <Button onClick={() => navigate('/machines')}>{t('新建 Bot')}</Button> : null}
            />
          )}
        </div>
      ) : (
        <div className="factory__body">
          <div className="factory__main">
            {!glFailed ? (
              <FactoryStage
                model={model}
                selected={selected}
                controllerRef={controller}
                theme={theme}
                onPick={onPick}
                onUnavailable={onUnavailable}
              />
            ) : (
              <FactoryFallbackList model={model} selected={selected} onSelect={toggle} />
            )}
            <FactoryStatusBar model={model} onSelect={setSelection} camera={glFailed ? null : controller} />
          </div>
          {drawer.mounted && shown ? (
            <FactoryDrawer
              selection={shown}
              state={drawer.state}
              onAnimationEnd={drawer.onAnimationEnd}
              model={model}
              onSelect={setSelection}
              onClose={() => setSelection(null)}
              onOpen={open}
            />
          ) : null}
        </div>
      )}
    </section>
  )
}
