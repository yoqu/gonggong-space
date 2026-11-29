import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import { useShallow } from 'zustand/shallow'
import { useSession } from '../../app/session'
import { useIsMobile } from '../../app/viewport'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { EmptyState, SegmentedControl } from '../../ui'
import { TeamSwitcher } from '../teams/TeamSwitcher'
import { buildFactory } from './adapter'
import type { FactoryController, FactoryTarget } from './engine/controller'
import { FactoryDrawer } from './FactoryDrawer'
import { FactoryFallbackList, stationTitle } from './FactoryFallbackList'
import { FactoryStage } from './FactoryStage'
import { type FactorySelection, selectionKey, selectionOf } from './selection'
import { useFactoryData, useFactoryLive } from './store'
import './factory.css'

type View = '3d' | '2d'

const subscribeTheme = (cb: () => void) => {
  const mo = new MutationObserver(cb)
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => mo.disconnect()
}
const currentTheme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')

function labelOf(target: FactoryTarget) {
  switch (target.kind) {
    case 'figure':
      return target.figure.name
    case 'desk':
      return stationTitle(target.station)
    default:
      return target.name
  }
}

/**
 * 沙盘: the team's groups, threads and bots as a 3D campus (or a card list where 3D can't run). A click selects and
 * opens the drawer; only its explicit button leaves the page.
 */
export function FactoryPage() {
  const navigate = useNavigate()
  const me = useSession((s) => s.user?.id ?? '')
  const { groups, bots, loaded } = useWorkspace(
    useShallow((s) => ({ groups: s.groups, bots: s.bots, loaded: s.loaded })),
  )
  const board = useFactoryData()
  useFactoryLive()
  const model = useMemo(() => buildFactory({ ...board, groups, bots }, me), [board, groups, bots, me])
  const mobile = useIsMobile()
  const [picked, setPicked] = useState<View | null>(null)
  const [glFailed, setGlFailed] = useState(false)
  const theme = useSyncExternalStore(subscribeTheme, currentTheme)
  const view: View = glFailed ? '2d' : (picked ?? (mobile ? '2d' : '3d'))
  const open = useCallback((href: string) => navigate(href), [navigate])
  const [selection, setSelection] = useState<FactorySelection | null>(null)
  const selected = selection && selectionKey(selection)
  const onPick = useCallback(
    (target: FactoryTarget | null) => setSelection(target && selectionOf(target)),
    [],
  )
  const controller = useRef<FactoryController | null>(null)
  useEffect(() => {
    if (!selection) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) setSelection(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selection])
  const onUnavailable = useCallback(() => setGlFailed(true), [])
  const empty = !model.workshops.length && !model.lounge.length && !model.folded.length

  return (
    <section className="factory" aria-label={t('沙盘')}>
      <header className="factory__head">
        <TeamSwitcher redirectPath="/sandbox" />
        <h1 className="factory__title">{t('沙盘')}</h1>
        <span className="spacer" />
        {glFailed ? null : (
          <SegmentedControl<View>
            aria-label={t('视图')}
            size="small"
            value={view}
            onChange={setPicked}
            items={[
              { value: '3d', icon: 'layers', 'aria-label': t('3D 视图') },
              { value: '2d', icon: 'list', 'aria-label': t('列表') },
            ]}
          />
        )}
      </header>
      {!loaded ? null : empty ? (
        <div className="factory__center">
          <EmptyState icon="layers" title={t('还没有群和 Bot')} />
        </div>
      ) : (
        <div className="factory__body">
          {view === '3d' ? (
            <FactoryStage
              model={model}
              selected={selected}
              controllerRef={controller}
              theme={theme}
              onPick={onPick}
              label={labelOf}
              onUnavailable={onUnavailable}
            />
          ) : (
            <FactoryFallbackList model={model} selected={selected} onSelect={setSelection} />
          )}
          {selection ? (
            <FactoryDrawer
              selection={selection}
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
