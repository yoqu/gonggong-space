import type { GroupBotStateDto, LiveBoardDto, RunDto } from '@gonggong/protocol'
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyFactoryEvent,
  loadLiveRuns,
  RETRY_MS,
  useFactoryData,
  useFactoryLive,
  useFactoryLoad,
} from '../src/features/factory/store'
import { api } from '../src/lib/api'
import { realtime } from '../src/lib/realtime'

const run = { id: 'r1', groupId: 'g1', botId: 'b1', status: 'running' } as RunDto
const state = (used: number) => ({ botId: 'b1', context: { used, size: 100 } }) as GroupBotStateDto

afterEach(() => {
  vi.restoreAllMocks()
  useFactoryData.setState({ runs: [], threads: {}, botStates: {}, liveContexts: {} })
})

describe('factory store', () => {
  it('loads the live board', async () => {
    const board: LiveBoardDto = {
      runs: [run],
      threads: { m1: { groupId: 'g1', title: '退款对账' } },
      botStates: { g1: [state(10)] },
      liveContexts: { r1: { used: 5, size: 100 } },
    }
    const get = vi.spyOn(api, 'get').mockResolvedValue(board)
    await loadLiveRuns()
    expect(get).toHaveBeenCalledWith('/runs/live', undefined)
    expect(useFactoryData.getState()).toMatchObject(board)
  })

  it('marks a failed load and tries again on its own until the board lands', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(realtime, 'subscribe').mockReturnValue(() => {})
      vi.spyOn(realtime, 'onReconnect').mockReturnValue(() => {})
      const get = vi
        .spyOn(api, 'get')
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue({ runs: [run], threads: {}, botStates: {}, liveContexts: {} })
      const { result, unmount } = renderHook(() => useFactoryLive())
      await vi.waitFor(() => expect(result.current.failed).toBe(true))
      await vi.advanceTimersByTimeAsync(RETRY_MS)
      await vi.waitFor(() => expect(result.current.failed).toBe(false))
      expect(get).toHaveBeenCalledTimes(2)
      expect(useFactoryData.getState().runs).toEqual([run])
      unmount()
      expect(useFactoryLoad.getState().failed).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('replays events that arrive while the board loads', async () => {
    let resolve: (b: LiveBoardDto) => void = () => {}
    vi.spyOn(api, 'get').mockReturnValue(new Promise((r) => (resolve = r)))
    const loading = loadLiveRuns()
    applyFactoryEvent({ t: 'run.updated', run: { ...run, status: 'completed' } })
    applyFactoryEvent({ t: 'group.botState', groupId: 'g1', state: state(30) })
    resolve({ runs: [run], threads: {}, botStates: { g1: [state(10)] }, liveContexts: {} })
    await loading
    expect(useFactoryData.getState()).toMatchObject({ runs: [], botStates: { g1: [state(30)] } })
  })

  it('keeps only the latest load when an older one answers last', async () => {
    const answers: ((b: LiveBoardDto) => void)[] = []
    vi.spyOn(api, 'get').mockImplementation(
      () => new Promise((r) => answers.push(r as (b: LiveBoardDto) => void)),
    )
    const first = loadLiveRuns()
    const second = loadLiveRuns()
    applyFactoryEvent({ t: 'run.updated', run: { ...run, status: 'completed' } })
    answers[1]?.({ runs: [run], threads: {}, botStates: {}, liveContexts: {} })
    await second
    answers[0]?.({ runs: [run, { ...run, id: 'r0' }], threads: {}, botStates: {}, liveContexts: {} })
    await first
    expect(useFactoryData.getState().runs).toEqual([])
  })

  it('replaces a bot state of its group on group.botState', () => {
    useFactoryData.setState({ botStates: { g1: [state(10), { ...state(20), botId: 'b2' }] } })
    applyFactoryEvent({ t: 'group.botState', groupId: 'g1', state: state(30) })
    applyFactoryEvent({ t: 'group.botState', groupId: 'g2', state: state(40) })
    expect(useFactoryData.getState().botStates).toEqual({
      g1: [state(30), { ...state(20), botId: 'b2' }],
      g2: [state(40)],
    })
  })

  it('applies run.step to the loaded run', () => {
    useFactoryData.setState({ runs: [{ ...run, step: '' }] })
    applyFactoryEvent({
      t: 'run.step',
      runId: 'r1',
      groupId: 'g1',
      botId: 'b1',
      step: '编辑 b.ts',
      usage: null,
      lastActivityAt: '2026-11-29T01:00:00.000Z',
    })
    applyFactoryEvent({
      t: 'run.step',
      runId: 'r404',
      groupId: 'g1',
      botId: 'b1',
      step: 'x',
      usage: null,
      lastActivityAt: '2026-11-29T01:00:00.000Z',
    })
    expect(useFactoryData.getState().runs).toEqual([
      {
        ...run,
        step: '编辑 b.ts',
        stepI18n: undefined,
        usage: null,
        lastActivityAt: '2026-11-29T01:00:00.000Z',
      },
    ])
  })
})
