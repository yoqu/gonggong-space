import { afterEach, expect, it, vi } from 'vitest'
import * as drawing from '../src/features/bots/rig/draw'
import * as figureModule from '../src/features/home/stage/figure'
import { type ActorSpec, StageEngine } from '../src/features/home/stage/scene'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function stubCanvas() {
  const drawImage = vi.fn()
  const ctx = new Proxy(
    {
      canvas: { width: 1440, height: 400 },
      drawImage,
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
    },
    {
      get(target, key) {
        return Reflect.get(target, key) ?? vi.fn()
      },
    },
  )
  return { ctx, drawImage }
}

it('draws joint poses immediately on a stationary stage, including state and character changes', () => {
  const render = vi.spyOn(drawing, 'drawAgent').mockImplementation(() => {})
  vi.stubGlobal('Path2D', class {})
  const { ctx, drawImage } = stubCanvas()
  const engine = new StageEngine({ getContext: () => ctx } as unknown as HTMLCanvasElement, {
    reduced: true,
    intro: false,
  })
  const bot: ActorSpec = { id: 'a', kind: 'codex', tint: '#123456', state: 'running', pickable: true }

  engine.resize(720, 200)
  engine.setActors([bot], bot.id)
  expect(render.mock.lastCall?.[1]).toBe('codex')
  expect(render.mock.lastCall?.[2].work).toBe(1)
  engine.setActors([{ ...bot, state: 'offline' }], bot.id)
  expect(render.mock.lastCall?.[2].lid).toBe(0)
  engine.setActors([{ ...bot, kind: 'claude' }], bot.id)
  expect(render.mock.lastCall?.[1]).toBe('claude')
  expect(render.mock.lastCall?.[2].work).toBe(1)
  expect(drawImage).not.toHaveBeenCalled()
  engine.destroy()
})

it('renders zero-bot ghost slots with each agent rig outline and cross-fades lit ghosts', () => {
  vi.stubGlobal(
    'Path2D',
    class {
      rect() {}
      addPath() {}
      roundRect() {}
      ellipse() {}
      moveTo() {}
      quadraticCurveTo() {}
    },
  )
  const ghostLegacy = vi.spyOn(figureModule, 'drawGhostFigure')
  const ghostRig = vi.spyOn(drawing, 'drawGhostAgent')
  const painted = vi.spyOn(drawing, 'drawAgent').mockImplementation(() => {})

  const ghosts: ActorSpec[] = (['claude', 'codex', 'gemini', 'antigravity'] as const).map((kind) => ({
    id: `ghost:${kind}`,
    kind,
    tint: '#3b7bff',
    state: 'offline',
    pickable: false,
    ghost: true,
  }))

  const { ctx } = stubCanvas()
  const stationary = new StageEngine({ getContext: () => ctx } as unknown as HTMLCanvasElement, {
    reduced: true,
    intro: false,
  })
  stationary.resize(720, 200)
  stationary.setActors(ghosts, null)

  expect(ghostLegacy).not.toHaveBeenCalled()
  expect(ghostRig.mock.calls.map((c) => c[1]).sort()).toEqual(['antigravity', 'claude', 'codex', 'gemini'])
  for (const call of ghostRig.mock.calls) {
    expect(call[2].sleep).toBe(1)
    expect(call[3]).toBeGreaterThan(50)
  }
  stationary.destroy()

  vi.useFakeTimers()
  ghostRig.mockClear()
  painted.mockClear()
  const { ctx: animCtx } = stubCanvas()
  const animated = new StageEngine({ getContext: () => animCtx } as unknown as HTMLCanvasElement, {
    reduced: false,
    intro: false,
  })
  animated.resize(720, 200)
  animated.setActors(ghosts, null)
  vi.advanceTimersByTime(320)

  expect(ghostLegacy).not.toHaveBeenCalled()
  expect(painted.mock.calls.some((call) => call[2].action === 'wave')).toBe(true)
  animated.destroy()
})
