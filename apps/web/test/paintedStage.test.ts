import { afterEach, expect, it, vi } from 'vitest'
import * as drawing from '../src/features/bots/rig/draw'
import { type ActorSpec, StageEngine } from '../src/features/home/stage/scene'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('draws joint poses immediately on a stationary stage, including state and character changes', () => {
  const render = vi.spyOn(drawing, 'drawAgent').mockImplementation(() => {})
  vi.stubGlobal('Path2D', class {})
  const drawImage = vi.fn()
  const ctx = new Proxy(
    {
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
