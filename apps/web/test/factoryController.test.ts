import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FactoryController } from '../src/features/factory/engine/controller'
import type { FactoryModel } from '../src/features/factory/model'

const gpu = vi.hoisted(() => ({ fail: false, miss: false, draws: 0 }))

vi.mock('../src/features/factory/engine/renderer', () => ({
  LIGHTING: { light: { night: 0, background: [1, 1, 1] }, dark: { night: 1, background: [0, 0, 0] } },
  CleanroomRenderer: class {
    gl = { getExtension: () => null }
    uploadMesh() {}
    beginFrame() {}
    draw() {
      if (gpu.fail) throw new Error('framebuffer incomplete')
      gpu.draws++
    }
    dispose() {}
  },
}))
vi.mock('../src/features/factory/engine/props', () => ({ loadProps: () => () => {} }))
vi.mock('../src/features/factory/engine/scene', () => ({
  FAR: 22,
  drawCampus: () => {},
  pickId: () => 'f1',
  pickFigure: () => (gpu.miss ? null : { kind: 'lounge', botId: 'b1', name: 'Claude', x: 0, z: 0 }),
}))

const model: FactoryModel = { workshops: [], lounge: [], idleOverflow: 0, owners: [] }

let stage: HTMLDivElement
let onPick: ReturnType<typeof vi.fn<(target: unknown) => void>>
let onLost: ReturnType<typeof vi.fn<() => void>>
let c: FactoryController
let frame: FrameRequestCallback | null

beforeEach(() => {
  gpu.fail = false
  gpu.miss = false
  gpu.draws = 0
  frame = null
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frame = cb
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', () => {
    frame = null
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  HTMLCanvasElement.prototype.setPointerCapture = () => {}
  stage = document.createElement('div')
  const overlay = document.createElement('div')
  stage.appendChild(overlay)
  onPick = vi.fn()
  onLost = vi.fn()
  c = new FactoryController(stage, overlay, { onPick, onLost, theme: 'light' })
  c.setModel(model)
})

afterEach(() => {
  c.dispose()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const fire = (type: string, x: number, y = 100, pointerId = 1, button = 0, mods: MouseEventInit = {}) => {
  const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button, ...mods })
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

  it('does not pick on a right click, which orbits', () => {
    fire('pointerdown', 100, 100, 1, 2)
    fire('pointerup', 100, 100, 1, 2)
    expect(onPick).not.toHaveBeenCalled()
  })
})

describe('FactoryController empty taps', () => {
  it('reports a tap on nothing as null so the page can clear its selection', () => {
    gpu.miss = true
    fire('pointerdown', 100)
    fire('pointerup', 100)
    expect(onPick).toHaveBeenCalledWith(null)
  })

  it('does not report a drag over nothing', () => {
    gpu.miss = true
    fire('pointerdown', 100)
    fire('pointermove', 160)
    fire('pointerup', 160)
    expect(onPick).not.toHaveBeenCalled()
  })
})

describe('FactoryController modified clicks', () => {
  it.each([{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }])(
    'does not pick with %o held',
    (mods) => {
      fire('pointerdown', 100, 100, 1, 0, mods)
      fire('pointerup', 100, 100, 1, 0, mods)
      expect(onPick).not.toHaveBeenCalled()
    },
  )
})

describe('FactoryController GPU failure', () => {
  it('stops drawing and falls back when a frame cannot be drawn', () => {
    frame?.(16)
    expect(onLost).not.toHaveBeenCalled()
    gpu.fail = true
    frame?.(32)
    expect(onLost).toHaveBeenCalledOnce()
    expect(frame).toBeNull()
  })
})

describe('FactoryController plates', () => {
  const figure = {
    id: 'f1',
    botId: 'b1',
    name: 'Claude',
    figurine: 'claude',
    ownerId: 'u1',
    mine: true,
    status: 'working',
    runId: 'r1',
    groupId: 'g1',
    threadRootId: null,
    subagents: 0,
    ctxPercent: 40,
    step: '读取 a.ts',
    planDone: 1,
    planTotal: 2,
    needsMe: false,
    lastActivityAt: null,
  } as const
  const busy: FactoryModel = {
    ...model,
    workshops: [
      {
        id: 'g1',
        name: '支付重构',
        kind: 'group',
        force: false,
        attention: null,
        stations: [{ id: 's1', groupId: 'g1', threadRootId: null, title: null, figures: [figure] }],
      },
    ],
  }

  it('keeps one element per plate across frames and picks the workshop from its plate', () => {
    c.setModel(busy)
    frame?.(16)
    const plate = stage.querySelector<HTMLElement>('[data-plate="w:g1"]')
    expect(plate?.textContent).toContain('支付重构')
    expect(plate?.textContent).toContain('1 工作中')
    frame?.(32)
    expect(stage.querySelector('[data-plate="w:g1"]')).toBe(plate)
    plate?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onPick).toHaveBeenCalledWith({ kind: 'workshop', groupId: 'g1', name: '支付重构' })
  })

  it('does not pick when the press on a plate moved before it was let go', () => {
    c.setModel(busy)
    frame?.(16)
    const plate = stage.querySelector<HTMLElement>('[data-plate="w:g1"]')
    plate?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    plate?.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 40, clientY: 10 }))
    expect(onPick).not.toHaveBeenCalled()
    plate?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }))
    plate?.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 12, clientY: 11 }))
    expect(onPick).toHaveBeenCalledOnce()
  })

  it('shows the selected bot’s step and context', () => {
    c.setModel(busy)
    c.setSelected('run:r1')
    frame?.(16)
    const plate = stage.querySelector<HTMLElement>('[data-plate="f:f1"]')
    expect(plate?.textContent).toContain('读取 a.ts')
    expect(plate?.textContent).toContain('40%')
  })

  it('jumps the camera instead of flying it under reduced motion', () => {
    const camera = (c as unknown as { camera: { flyTo: (t: unknown, o: unknown) => void } }).camera
    const fly = vi.spyOn(camera, 'flyTo')
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') }))
    c.setModel({ ...model, lounge: [{ botId: 'b1', name: 'Claude' }] } as unknown as FactoryModel)
    frame?.(16)
    c.focus('lounge')
    expect(fly).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ instant: true }))
  })
})

describe('FactoryController frame pacing', () => {
  /** Runs `seconds` of a 120 Hz display from `from` ms and returns the frames drawn. */
  const run = (from: number, seconds: number) => {
    const before = gpu.draws
    for (let i = 1; i <= seconds * 120; i++) frame?.(from + (i * 1000) / 120)
    return gpu.draws - before
  }

  it('draws at most 60 frames a second in use and 30 once the view has been still a while', () => {
    expect(run(0, 1)).toBe(60)
    run(1000, 1)
    expect(run(2000, 1)).toBe(30)
    fire('pointermove', 300)
    expect(run(3000, 1)).toBe(60)
  })
})
