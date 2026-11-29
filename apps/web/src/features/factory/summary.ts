import { t } from '../../i18n'
import type { TagTone } from '../../ui'
import type { FactoryFigure, FactoryModel, FactoryWorkshop, FigureStatus } from './model'
import { allFigures } from './selection'

export const FIGURE_STATUS: Record<FigureStatus, { label: () => string; tone: TagTone }> = {
  working: { label: () => t('工作中'), tone: 'blue' },
  subagents: { label: () => t('子代理协同'), tone: 'blue' },
  queued: { label: () => t('排队中'), tone: 'gray' },
  offline_wait: { label: () => t('等待上线'), tone: 'gray' },
  approval: { label: () => t('待审批'), tone: 'orange' },
  question: { label: () => t('待回答'), tone: 'purple' },
  auth: { label: () => t('登录过期'), tone: 'red' },
}

export interface WorkshopTally {
  working: number
  /** Waiting on a person: an approval or a question. */
  waiting: number
  failing: number
  planDone: number
  planTotal: number
}

export function tallyWorkshop(ws: FactoryWorkshop): WorkshopTally {
  const tally: WorkshopTally = { working: 0, waiting: 0, failing: 0, planDone: 0, planTotal: 0 }
  for (const f of ws.stations.flatMap((s) => s.figures)) {
    if (f.status === 'auth') tally.failing++
    else if (f.status === 'approval' || f.status === 'question') tally.waiting++
    else tally.working++
    tally.planDone += f.planDone
    tally.planTotal += f.planTotal
  }
  return tally
}

export const tallyText = (x: WorkshopTally) =>
  [
    x.working ? t('{n} 施工', { n: x.working }) : '',
    x.waiting ? t('{n} 待审', { n: x.waiting }) : '',
    x.failing ? t('{n} 异常', { n: x.failing }) : '',
  ]
    .filter(Boolean)
    .join(' · ')

export const campusStats = (m: FactoryModel) => ({
  working: allFigures(m).length,
  idle: m.lounge.length + m.idleOverflow,
  groups: m.workshops.filter((w) => w.stations.length > 0).length,
})

/** The campus with only the viewer's bots; groups left without any fold away. */
export function onlyMine(m: FactoryModel): FactoryModel {
  const workshops: FactoryWorkshop[] = []
  const folded = [...m.folded]
  for (const ws of m.workshops) {
    const stations = ws.stations
      .map((s) => ({ ...s, figures: s.figures.filter((f) => f.mine) }))
      .filter((s) => s.figures.length > 0)
    if (stations.length) workshops.push({ ...ws, stations })
    else if (ws.stations.length) folded.push({ id: ws.id, name: ws.name })
  }
  return { ...m, workshops, folded, lounge: m.lounge.filter((b) => b.mine), idleOverflow: 0 }
}

export const pendingFigures = (m: FactoryModel) => allFigures(m).filter((f) => f.needsMe)

export function latestFigure(m: FactoryModel): FactoryFigure | null {
  let best: FactoryFigure | null = null
  for (const f of allFigures(m))
    if (f.lastActivityAt && (!best?.lastActivityAt || f.lastActivityAt > best.lastActivityAt)) best = f
  return best
}

/** Camera distances where bot plates gain detail. */
export const NEAR = 11
export const MID = 22

/** How much a bot plate shows: far only alerts, mid the name and progress, near (or selected) the step too. */
export const plateLevel = (dist: number, selected: boolean): 'far' | 'mid' | 'near' =>
  selected || dist < NEAR ? 'near' : dist < MID ? 'mid' : 'far'
