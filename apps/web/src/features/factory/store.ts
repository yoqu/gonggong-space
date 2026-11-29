import type { GroupBotStateDto, RunDto, WebEvent } from '@gonggong/protocol'
import { useEffect } from 'react'
import { create } from 'zustand'
import { api } from '../../lib/api'
import { realtime } from '../../lib/realtime'
import { mergeRun } from './adapter'

/** Runs of the campus beyond what the group list carries: threads, delegation, context. */
interface FactoryData {
  runs: RunDto[]
  threads: Record<string, { groupId: string; title: string }>
  botStates: GroupBotStateDto[]
}

export const useFactoryData = create<FactoryData>()(() => ({ runs: [], threads: {}, botStates: [] }))

interface LiveRunsDto extends FactoryData {
  liveContexts?: unknown
}

/**
 * GET /api/runs/live: every live run of the team with its thread titles and bot states.
 * TODO: call from useFactoryLive once the endpoint ships; until then figures come from the group list's liveRuns.
 */
export async function loadLiveRuns(signal?: AbortSignal) {
  const { runs, threads, botStates } = await api.get<LiveRunsDto>('/runs/live', signal)
  useFactoryData.setState({ runs, threads, botStates })
}

export function applyFactoryEvent(e: WebEvent) {
  if (e.t !== 'run.updated') return
  const s = useFactoryData.getState()
  const runs = mergeRun(s.runs, e.run)
  if (runs !== s.runs) useFactoryData.setState({ runs })
}

/** Keeps the campus runs fresh from run.updated while the page is open. */
export function useFactoryLive() {
  useEffect(() => realtime.subscribe(applyFactoryEvent), [])
}
