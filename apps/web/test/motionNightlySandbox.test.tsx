import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PlatePool } from '../src/features/factory/engine/plates'

const read = (p: string) => readFileSync(`src/${p}`, 'utf8')
const ruleOf = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`)
  expect(start, selector).toBeGreaterThan(-1)
  return css.slice(start, css.indexOf('}', start))
}
const css = read('features/factory/factory.css')

describe('nightly motion 2026-11-29: sandbox', () => {
  let overlay: HTMLDivElement
  let pool: PlatePool
  beforeEach(() => {
    overlay = document.createElement('div')
    pool = new PlatePool(overlay, () => {})
  })
  afterEach(() => pool.dispose())

  const frame = (keys: string[]) => {
    pool.begin()
    for (const k of keys) pool.put(k, { kind: 'lounge', idle: 1, overflow: 0 }, null, 10, 10)
    pool.end()
  }
  const plate = (key: string) => overlay.querySelector<HTMLElement>(`[data-plate="${key}"]`)

  it('plates fade in and out instead of popping: is-off, never hidden', () => {
    frame(['a'])
    const a = plate('a')
    expect(a?.hidden).toBe(false)
    expect(a?.classList.contains('is-off')).toBe(false)
    frame([])
    expect(a?.hidden).toBe(false)
    expect(a?.classList.contains('is-off')).toBe(true)
    // Dropped from the frame: nothing tracks it any more, so it goes at once rather than trailing.
    expect(a?.classList.contains('is-cut')).toBe(true)
    frame(['a'])
    expect(a?.classList.contains('is-off')).toBe(false)
    expect(a?.classList.contains('is-cut')).toBe(false)
  })

  it('a covered plate fades out while still following its anchor', () => {
    pool.begin()
    pool.put(
      'w',
      {
        kind: 'workshop',
        name: 'W',
        tally: { working: 0, waiting: 0, failing: 0, idle: 0, planDone: 0, planTotal: 0 },
        selected: false,
      } as never,
      null,
      50,
      50,
    )
    pool.put('b', { kind: 'lounge', idle: 1, overflow: 0 }, null, 50, 50)
    // jsdom has no layout: give both plates a size so they overlap.
    for (const n of overlay.querySelectorAll<HTMLElement>('[data-plate]')) {
      Object.defineProperty(n, 'offsetWidth', { value: 40 })
      Object.defineProperty(n, 'offsetHeight', { value: 20 })
    }
    pool.end()
    pool.begin()
    pool.put(
      'w',
      {
        kind: 'workshop',
        name: 'W2',
        tally: { working: 0, waiting: 0, failing: 0, idle: 0, planDone: 0, planTotal: 0 },
        selected: false,
      } as never,
      null,
      50,
      50,
    )
    pool.put(
      'b',
      {
        kind: 'bot',
        level: 'mid',
        figure: { name: 'x', status: 'working', planTotal: 0 },
        selected: false,
      } as never,
      null,
      60,
      50,
    )
    pool.end()
    const b = plate('b')
    expect(b?.classList.contains('is-off')).toBe(true)
    expect(b?.classList.contains('is-cut')).toBe(false)
    expect(b?.style.transform).toContain('translate(60.0px, 50.0px)')
  })

  it('a plate whose content changes while off stays off until shown', () => {
    frame(['a'])
    frame([])
    pool.begin()
    pool.put('a', { kind: 'lounge', idle: 2, overflow: 0 }, null, 0, 0)
    // Content rebuilt (className reset) while still off from the last frame, before end() places it.
    expect(plate('a')?.classList.contains('is-off')).toBe(true)
    pool.end()
    expect(plate('a')?.classList.contains('is-off')).toBe(false)
  })

  it('plate css: opacity and colour on tokens, off plates take no clicks, breathing on --pulse', () => {
    const base = ruleOf(css, '.factory-plate')
    expect(base).toContain('opacity var(--fade-in)')
    expect(base).toContain('background-color var(--fade-fast)')
    const off = ruleOf(css, '.factory-plate.is-off')
    expect(off).toContain('opacity: 0')
    expect(off).toContain('pointer-events: none')
    expect(off).toContain('opacity var(--fade-out)')
    expect(css).toContain('animation: factory-breathe var(--pulse) infinite')
    expect(ruleOf(css, '.factory__stage')).toContain('isolation: isolate')
    expect(css).not.toMatch(/factory-breathe 1\.[26]s/)
  })

  it('drawer slides in from the right, leaves out of flow without holding the canvas narrow', () => {
    const open = ruleOf(css, '.factory-drawer[data-state="open"]')
    expect(open).toContain('--enter-x: 8px')
    expect(open).toMatch(/ui-fade-in/)
    expect(open).toMatch(/var\(--spring-smooth\) ui-enter/)
    const closed = ruleOf(css, '.factory-drawer[data-state="closed"]')
    expect(closed).toContain('position: absolute')
    expect(closed).toContain('pointer-events: none')
    expect(closed).toMatch(/var\(--fade-out\) ui-exit forwards/)
    // Inside the open drawer: a run slides up into place, going back to a group or bot only fades.
    const tsx = read('features/factory/FactoryDrawer.tsx')
    expect(tsx).toContain("switched ? ' ui-panel-swap' : ''")
    expect(tsx).toContain("swap && ' factory-drawer__fade'")
    expect(ruleOf(css, '.factory-drawer__fade')).toContain('animation: ui-fade-in var(--fade-in)')
  })

  it('rows hover on --fade-fast and press; the latest-activity strip fades in when it changes', () => {
    for (const sel of ['.factory-drawer__row', '.factory-list__head', '.factory-bar__latest'])
      expect(css).toMatch(
        new RegExp(`${sel.replace(/[.[\]]/g, '\\$&')}[^{]*\\{[^}]*background-color var\\(--fade-fast\\)`),
      )
    expect(ruleOf(css, '.factory-bar__latest')).toContain('animation: ui-fade-in var(--fade-in)')
    expect(css).toContain('animation: factory-breathe var(--pulse) 3')
    expect(css).toMatch(/prefers-reduced-motion: no-preference\) \{[^@]*\.factory-drawer__row:active/)
  })
})
