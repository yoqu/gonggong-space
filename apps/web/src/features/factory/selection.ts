import { stationHref } from './adapter'
import type { FactoryTarget } from './engine/controller'
import type { FactoryFigure, FactoryModel, FactoryStation } from './model'

/** What the drawer shows; a run stays selected after it ends and leaves the campus. */
export type FactorySelection =
  | { kind: 'run'; runId: string; groupId: string; botId: string; threadRootId: string | null; back?: string }
  | { kind: 'group'; groupId: string }
  | { kind: 'bot'; botId: string }

/** The engine's id of a selection: `run:` / `bot:` / `group:` + id. */
export const selectionKey = (s: FactorySelection) =>
  s.kind === 'run' ? `run:${s.runId}` : s.kind === 'bot' ? `bot:${s.botId}` : `group:${s.groupId}`

export const runSelection = (f: FactoryFigure, back?: string): FactorySelection => ({
  kind: 'run',
  runId: f.runId,
  groupId: f.groupId,
  botId: f.botId,
  threadRootId: f.threadRootId,
  ...(back && { back }),
})

export const stationSelection = (s: FactoryStation): FactorySelection => {
  const [first] = s.figures
  return first ? runSelection(first) : { kind: 'group', groupId: s.groupId }
}

export function selectionOf(t: FactoryTarget): FactorySelection {
  switch (t.kind) {
    case 'figure':
      return runSelection(t.figure)
    case 'desk':
      return stationSelection(t.station)
    case 'lounge':
      return { kind: 'bot', botId: t.botId }
    default:
      return { kind: 'group', groupId: t.groupId }
  }
}

/** Where the explicit button of the drawer leads. */
export const selectionHref = (s: FactorySelection) =>
  s.kind === 'run'
    ? stationHref(s.groupId, s.threadRootId, s.runId)
    : s.kind === 'bot'
      ? `/bot/${s.botId}`
      : `/g/${s.groupId}`

export const allFigures = (m: FactoryModel) =>
  m.workshops.flatMap((ws) => ws.stations.flatMap((s) => s.figures))
