import { describe, expect, it } from 'vitest'
import { approach, descend, retreat } from '../src/features/home/stage/entrance'
import { spring } from '../src/features/home/stage/spring'

const body = (x: number, y: number, size: number) => {
  const b = { x: spring(0), y: spring(0), size: spring(0), alpha: spring(0), jy: 0, jv: 0, enterAt: 0 }
  b.x.to = x
  b.y.to = y
  b.size.to = size
  b.alpha.to = 1
  return b
}

describe('主页 stage entrances', () => {
  it('runs in from the horizon, small and nearer the middle, keeping its place as the target', () => {
    const a = body(500, 180, 56)
    approach(a, 360, 120, 1000, 2)
    expect([a.x.x, a.y.x, a.alpha.x]).toEqual([360 + 140 * 0.45, 120, 0])
    expect(a.size.x).toBeLessThan(56 * 0.5)
    expect([a.x.to, a.y.to, a.size.to]).toEqual([500, 180, 56])
    expect(a.jv).toBeGreaterThan(0)
    expect(a.enterAt).toBe(1160)
  })

  it('leaves toward the horizon, shrinking and fading', () => {
    const a = body(200, 180, 46)
    retreat(a, 360, 120)
    expect(a.y.to).toBe(120)
    expect(Math.abs(a.x.to - 360)).toBeLessThan(160)
    expect(a.size.to).toBeLessThan(46 * 0.5)
    expect(a.alpha.to).toBe(0)
  })

  it('is summoned by dropping into its own place from above, after the ring opens', () => {
    const a = body(300, 240, 46)
    const lands = descend(a, 1000)
    expect([a.x.x, a.y.x, a.alpha.x]).toEqual([300, 240, 1])
    expect(a.jy).toBeGreaterThan(100)
    expect(a.enterAt).toBeGreaterThan(1000)
    expect(lands).toBeGreaterThan(a.enterAt - 1000)
  })
})
