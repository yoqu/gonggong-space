import { describe, expect, it } from 'vitest'
import { SpringCamera } from '../src/features/factory/engine/camera'
import { twoFinger } from '../src/features/factory/engine/gesture'
import { projectWorldToScreen } from '../src/features/factory/engine/math'

const settle = (cam: SpringCamera, w: number, h: number) => {
  for (let i = 0; i < 200; i++) cam.update(0.05, w, h)
}

describe('SpringCamera.fit', () => {
  it('frames the campus so it fills most of the view without leaving it', () => {
    const cam = new SpringCamera()
    cam.update(0.016, 1360, 850)
    const b = { minX: -20, maxX: 20, minZ: -10, maxZ: 10 }
    cam.fit(b, true)
    settle(cam, 1360, 850)
    const corners = [
      [b.minX, 0, b.minZ],
      [b.maxX, 0, b.minZ],
      [b.minX, 0, b.maxZ],
      [b.maxX, 0, b.maxZ],
    ].map((p) => projectWorldToScreen(p as [number, number, number], cam.vp, cam.width, cam.height))
    const xs = corners.map((c) => c?.x ?? Number.NaN)
    const ys = corners.map((c) => c?.y ?? Number.NaN)
    for (const x of xs) expect(x).toBeGreaterThanOrEqual(0)
    for (const x of xs) expect(x).toBeLessThanOrEqual(1360)
    for (const y of ys) expect(y).toBeGreaterThanOrEqual(0)
    for (const y of ys) expect(y).toBeLessThanOrEqual(850)
    const spanX = (Math.max(...xs) - Math.min(...xs)) / 1360
    const spanY = (Math.max(...ys) - Math.min(...ys)) / 850
    expect(Math.max(spanX, spanY)).toBeGreaterThan(0.75)
  })
})

describe('twoFinger', () => {
  it('reads pinch scale, twist and midpoint travel between two touch frames', () => {
    const g = twoFinger(
      [
        { x: 100, y: 100 },
        { x: 200, y: 100 },
      ],
      [
        { x: 60, y: 110 },
        { x: 260, y: 110 },
      ],
    )
    expect(g.scale).toBeCloseTo(2)
    expect(g.rotate).toBeCloseTo(0)
    expect(g.from).toEqual({ x: 150, y: 100 })
    expect(g.to).toEqual({ x: 160, y: 110 })
    const twist = twoFinger(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      [
        { x: 50, y: -50 },
        { x: 50, y: 50 },
      ],
    )
    expect(twist.rotate).toBeCloseTo(Math.PI / 2)
    expect(twist.scale).toBeCloseTo(1)
  })
})

describe('SpringCamera.pinch', () => {
  it('zooms by the pinch ratio within limits', () => {
    const cam = new SpringCamera()
    cam.update(0.016, 800, 600)
    const before = cam.goalDist
    cam.pinch(2, 400, 300)
    expect(cam.goalDist).toBeCloseTo(before / 2)
    cam.pinch(1000, 400, 300)
    expect(cam.goalDist).toBe(cam.minDist)
  })
})
