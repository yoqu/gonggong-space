import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatePool } from '../src/features/factory/engine/plates'

let overlay: HTMLDivElement
let pool: PlatePool

beforeEach(() => {
  overlay = document.createElement('div')
  vi.spyOn(overlay, 'clientWidth', 'get').mockReturnValue(300)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(20)
  pool = new PlatePool(overlay, () => {})
})

afterEach(() => {
  pool.dispose()
  vi.restoreAllMocks()
})

const lounge = { kind: 'lounge', idle: 6, overflow: 4 } as const
const plate = (key: string) => overlay.querySelector<HTMLElement>(`[data-plate="${key}"]`)

describe('PlatePool', () => {
  it('keeps a new plate off until it is first placed', () => {
    pool.begin()
    pool.put('lounge', lounge, null, 150, 100)
    expect(plate('lounge')?.classList.contains('is-off')).toBe(true)
    pool.end()
    expect(plate('lounge')?.classList.contains('is-off')).toBe(false)
  })

  it('keeps plates inside the view at its edges', () => {
    pool.begin()
    pool.put('lounge', lounge, null, 10, 100)
    pool.end()
    expect(plate('lounge')?.style.transform).toContain('translate(58.0px, 100.0px)')
    pool.begin()
    pool.put('lounge', lounge, null, 295, 100)
    pool.end()
    expect(plate('lounge')?.style.transform).toContain('translate(242.0px, 100.0px)')
  })

  it('counts every idle bot on the lounge plate', () => {
    pool.begin()
    pool.put('lounge', lounge, null, 150, 100)
    expect(plate('lounge')?.textContent).toBe('10 空闲')
  })
})
