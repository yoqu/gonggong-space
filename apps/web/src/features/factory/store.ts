import type { LiveBoardDto, WebEvent } from '@gonggong/protocol'
import { useEffect } from 'react'
import { create } from 'zustand'
import { api } from '../../lib/api'
import { realtime } from '../../lib/realtime'
import { mergeRun } from './adapter'

/** The campus beyond what the group list carries: full runs, thread titles, workspace and context states. */
export const useFactoryData = create<LiveBoardDto>()(() => ({
  runs: [],
  threads: {},
  botStates: {},
  liveContexts: {},
}))

/** GET /api/runs/live: the team's live and just-ended runs with their threads and bot states. */
export async function loadLiveRuns(signal?: AbortSignal) {
  useFactoryData.setState(await api.get<LiveBoardDto>('/runs/live', signal))
}

export function applyFactoryEvent(e: WebEvent) {
  const s = useFactoryData.getState()
  if (e.t === 'run.updated') {
    const runs = mergeRun(s.runs, e.run)
    if (runs !== s.runs) useFactoryData.setState({ runs })
  } else if (e.t === 'group.botState') {
    const list = s.botStates[e.groupId] ?? []
    const i = list.findIndex((b) => b.botId === e.state.botId)
    const next = i < 0 ? [...list, e.state] : list.map((b, j) => (j === i ? e.state : b))
    useFactoryData.setState({ botStates: { ...s.botStates, [e.groupId]: next } })
  }
}

/** Loads the board while the page is open, follows realtime events and reloads after a reconnect lost some. */
export function useFactoryLive() {
  useEffect(() => {
    const ctl = new AbortController()
    const load = () => void loadLiveRuns(ctl.signal).catch(() => {})
    load()
    const off = realtime.subscribe(applyFactoryEvent)
    const offReconnect = realtime.onReconnect(load)
    return () => {
      ctl.abort()
      off()
      offReconnect()
    }
  }, [])
}
