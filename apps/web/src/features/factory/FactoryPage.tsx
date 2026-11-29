import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import { useShallow } from 'zustand/shallow'
import { useSession } from '../../app/session'
import { useIsMobile } from '../../app/viewport'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { EmptyState, SegmentedControl } from '../../ui'
import { TeamSwitcher } from '../teams/TeamSwitcher'
import { buildFactory, stationHref } from './adapter'
import type { FactoryTarget } from './engine/controller'
import { FactoryFallbackList, stationTitle } from './FactoryFallbackList'
import { FactoryStage } from './FactoryStage'
import { useFactoryData, useFactoryLive } from './store'
import './factory.css'

type View = '3d' | '2d'

const subscribeTheme = (cb: () => void) => {
  const mo = new MutationObserver(cb)
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => mo.disconnect()
}
const currentTheme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')

function hrefOf(target: FactoryTarget) {
  switch (target.kind) {
    case 'figure':
      return stationHref(target.figure.groupId, target.figure.threadRootId, target.figure.runId)
    case 'desk':
      return stationHref(
        target.station.groupId,
        target.station.threadRootId,
        target.station.figures[0]?.runId ?? null,
      )
    case 'lounge':
      return `/bot/${target.botId}`
    default:
      return `/g/${target.groupId}`
  }
}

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

/** 工厂: the team's groups, threads and bots as a read-only 3D campus (or a card list where 3D can't run). */
export function FactoryPage() {
  const navigate = useNavigate()
  const me = useSession((s) => s.user?.id ?? '')
  const { groups, bots, loaded } = useWorkspace(
    useShallow((s) => ({ groups: s.groups, bots: s.bots, loaded: s.loaded })),
  )
  const { runs, threads, botStates } = useFactoryData()
  useFactoryLive()
  const model = useMemo(
    () => buildFactory({ groups, bots, runs, threads, botStates }, me),
    [groups, bots, runs, threads, botStates, me],
  )
  const mobile = useIsMobile()
  const [picked, setPicked] = useState<View | null>(null)
  const [glFailed, setGlFailed] = useState(false)
  const theme = useSyncExternalStore(subscribeTheme, currentTheme)
  const view: View = glFailed ? '2d' : (picked ?? (mobile ? '2d' : '3d'))
  const open = useCallback((href: string) => navigate(href), [navigate])
  const onPick = useCallback((target: FactoryTarget) => navigate(hrefOf(target)), [navigate])
  const onUnavailable = useCallback(() => setGlFailed(true), [])
  const empty = !model.workshops.length && !model.lounge.length && !model.folded.length

  return (
    <section className="factory" aria-label={t('工厂')}>
      <header className="factory__head">
        <TeamSwitcher redirectPath="/factory" />
        <h1 className="factory__title">{t('工厂')}</h1>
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
      ) : view === '3d' ? (
        <FactoryStage
          model={model}
          theme={theme}
          onPick={onPick}
          label={labelOf}
          onUnavailable={onUnavailable}
        />
      ) : (
        <FactoryFallbackList model={model} onOpen={open} />
      )}
    </section>
  )
}
