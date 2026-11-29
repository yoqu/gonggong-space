import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FactoryController } from '../src/features/factory/engine/controller'
import type { FactoryModel } from '../src/features/factory/model'

vi.mock('../src/features/factory/engine/renderer', () => ({
  LIGHTING: { light: { night: 0, background: [1, 1, 1] }, dark: { night: 1, background: [0, 0, 0] } },
  CleanroomRenderer: class {
    gl = { getExtension: () => null }
    uploadMesh() {}
    beginFrame() {}
    draw() {}
    dispose() {}
  },
}))
vi.mock('../src/features/factory/engine/scene', () => ({
  FAR: 22,
  drawCampus: () => {},
  pickId: () => 'f1',
  pickFigure: () => ({ kind: 'lounge', botId: 'b1', name: 'Claude', x: 0, z: 0 }),
}))

const model: FactoryModel = { workshops: [], folded: [], lounge: [], idleOverflow: 0, owners: [] }

let stage: HTMLDivElement
let onPick: ReturnType<typeof vi.fn<(target: unknown) => void>>
let c: FactoryController

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  HTMLCanvasElement.prototype.setPointerCapture = () => {}
  stage = document.createElement('div')
  const overlay = document.createElement('div')
  stage.appendChild(overlay)
  onPick = vi.fn()
  c = new FactoryController(stage, overlay, { onPick, onLost: () => {}, label: () => '', theme: 'light' })
  c.setModel(model)
})

afterEach(() => {
  c.dispose()
  vi.unstubAllGlobals()
})

const fire = (type: string, x: number, y = 100, pointerId = 1) => {
  const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true })
  Object.assign(e, { pointerId })
  stage.querySelector('canvas')?.dispatchEvent(e)
}

describe('FactoryController taps', () => {
  it('picks on a tap', () => {
    fire('pointerdown', 100)
    fire('pointerup', 102)
    expect(onPick).toHaveBeenCalledWith({ kind: 'lounge', botId: 'b1', name: 'Claude' })
  })

  it('does not pick after a drag that came back to where it started', () => {
    fire('pointerdown', 100)
    fire('pointermove', 200)
    fire('pointermove', 101)
    fire('pointerup', 101)
    expect(onPick).not.toHaveBeenCalled()
  })
})
