import { type LiveBoardDto, type WebEvent, withRunStep } from '@gonggong/protocol'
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

/** The latest load in flight and the events that came since it started, replayed over its result. */
let loading: { events: WebEvent[] } | null = null

/** GET /api/runs/live: the team's live runs with their threads and bot states. Only the latest load lands. */
export async function loadLiveRuns(signal?: AbortSignal) {
  const mine = { events: [] as WebEvent[] }
  loading = mine
  try {
    const board = await api.get<LiveBoardDto>('/runs/live', signal)
    if (loading !== mine) return
    useFactoryData.setState(board)
    for (const e of mine.events) apply(e)
  } finally {
    if (loading === mine) loading = null
  }
}

export function applyFactoryEvent(e: WebEvent) {
  loading?.events.push(e)
  apply(e)
}

function apply(e: WebEvent) {
  const s = useFactoryData.getState()
  if (e.t === 'run.updated') {
    const runs = mergeRun(s.runs, e.run)
    if (runs !== s.runs) useFactoryData.setState({ runs })
  } else if (e.t === 'run.step') {
    if (s.runs.some((r) => r.id === e.runId))
      useFactoryData.setState({ runs: s.runs.map((r) => (r.id === e.runId ? withRunStep(r, e) : r)) })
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
