import { type LiveBoardDto, type WebEvent, withRunStep } from '@gonggong/protocol'
import { useCallback, useEffect, useRef } from 'react'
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

/** Whether the latest load of the board failed: the campus then shows only what the group list carries. */
export const useFactoryLoad = create<{ failed: boolean }>()(() => ({ failed: false }))

/** While the board fails to load, it is tried again this often (a reconnect or coming online tries at once). */
export const RETRY_MS = 15_000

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
    useFactoryLoad.setState({ failed: false })
    for (const e of mine.events) apply(e)
  } catch (err) {
    if (loading === mine && !signal?.aborted) useFactoryLoad.setState({ failed: true })
    throw err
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

/**
 * Loads the board while the page is open, follows realtime events and reloads after a reconnect lost some. A failed
 * load is retried on its own until it lands; `retry` tries at once.
 */
export function useFactoryLive() {
  const failed = useFactoryLoad((s) => s.failed)
  const loader = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    const ctl = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      clearTimeout(timer)
      return loadLiveRuns(ctl.signal).catch(() => {
        if (!ctl.signal.aborted && useFactoryLoad.getState().failed) timer = setTimeout(load, RETRY_MS)
      })
    }
    loader.current = load
    void load()
    const off = realtime.subscribe(applyFactoryEvent)
    const offReconnect = realtime.onReconnect(load)
    const online = () => void load()
    window.addEventListener('online', online)
    return () => {
      ctl.abort()
      clearTimeout(timer)
      off()
      offReconnect()
      window.removeEventListener('online', online)
      useFactoryLoad.setState({ failed: false })
    }
  }, [])
  const retry = useCallback(() => loader.current(), [])
  return { failed, retry }
}
