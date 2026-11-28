import { readFileSync } from 'node:fs'
import type { BotDto, GroupDto, UserDto } from '@gonggong/protocol'
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../src/app/session'
import { RunConfigChips } from '../src/features/chat/RunConfigChips'
import { type CheckEntry, ReadyChecklist } from '../src/features/market/ReadyChecklist'
import { mockApi } from './mockApi'

const read = (p: string) => readFileSync(`src/${p}`, 'utf8')
const ruleOf = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`)
  expect(start, selector).toBeGreaterThan(-1)
  return css.slice(start, css.indexOf('}', start))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('nightly motion 2026-11-28: layout-free leaves', () => {
  it('a deleted notification and a folded run card never animate their height', () => {
    const notif = read('features/notifications/notifications.css')
    expect(notif).not.toContain('grid-template-rows')
    expect(read('features/notifications/NotificationPanel.tsx')).toContain(
      "leaving.has(n.id) && 'ui-leaving'",
    )
    const tl = read('features/chat/timeline.css')
    expect(tl).not.toMatch(/run-card-(expand|collapse)/)
    expect(ruleOf(tl, '.run-card__body[data-state="open"]')).toContain('animation: var(--fade-in) ui-fade-in')
  })
})

describe('nightly motion 2026-11-28: name ↔ field swaps fade in place', () => {
  it('thread title and canvas project name: the field and the returning name fade in, the text does not shift', () => {
    const tl = read('features/chat/timeline.css')
    expect(ruleOf(tl, '.thread-title__input')).toContain('padding: 0 calc(var(--space-4) - 1px)')
    expect(tl).toMatch(
      /\.thread-title__input,\s*\.thread-title--editable\[data-swap\] \{\s*animation: var\(--fade-in\) ui-fade-in;/,
    )
    expect(read('features/chat/ThreadTitle.tsx')).toContain('data-swap={swapped.current || undefined}')
    const bar = read('features/artifacts/art-bar-narrow.css')
    expect(bar).toMatch(
      /\.art-bar__rename,\s*\.art-bar__title\[data-swap\] \{\s*animation: var\(--fade-in\) ui-fade-in;/,
    )
    expect(ruleOf(bar, '.art-bar:not(.art-shell__bar) .art-bar__rename')).toContain('padding: 0 7px')
  })
})

describe('RunConfigChips: a chip whose bot left shrinks away', () => {
  const group = { id: 'g1', kind: 'dm', members: [] } as unknown as GroupDto
  const bot = (id: string, name: string) => ({ id, name, ownerId: 'u1', catalog: null }) as unknown as BotDto
  const a = bot('b1', '共字君')
  const b = bot('b2', '小周')
  const chips = (bots: BotDto[]) => (
    <RunConfigChips group={group} bots={bots} picks={{}} onChange={() => {}} bare={bots.length === 1} />
  )
  const chip = (name: string) => screen.queryByRole('button', { name: `${name} 的模型与推理强度` })

  beforeEach(() => {
    useSession.setState({ user: { id: 'u1', name: 'me' } as UserDto, status: 'ready' })
    mockApi({ 'GET /bots/b1/catalog': { catalog: null }, 'GET /bots/b2/catalog': { catalog: null } })
  })

  it('keeps the removed chip with .ui-pop-out until the exit ends, then drops it', () => {
    const { rerender, container } = render(chips([a, b]))
    rerender(chips([b]))
    expect(chip('共字君')?.classList.contains('ui-pop-out')).toBe(true)
    expect(chip('小周')?.classList.contains('ui-pop-out')).toBe(false)
    act(() => vi.advanceTimersByTime(130))
    expect(chip('共字君')).toBeNull()

    rerender(chips([]))
    expect(chip('小周')?.classList.contains('ui-pop-out')).toBe(true)
    act(() => vi.advanceTimersByTime(130))
    expect(container.querySelector('.run-config')).toBeNull()
  })

  it('a bot swapped for another: the newcomer pops in alone', () => {
    const { rerender } = render(chips([a]))
    rerender(chips([b]))
    expect(chip('共字君')).toBeNull()
    expect(chip('小周')?.classList.contains('ui-pop-in')).toBe(true)
  })

  it('keeps the short fade under reduced motion', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' }))
    const { rerender } = render(chips([a]))
    rerender(chips([]))
    expect(chip('共字君')?.classList.contains('ui-pop-out')).toBe(true)
    act(() => vi.advanceTimersByTime(130))
    expect(chip('共字君')).toBeNull()
  })
})

describe('ReadyChecklist: a step done ticks off in place, then leaves', () => {
  const entry = (key: string): CheckEntry => ({ key, icon: 'lock', body: <span>{key}</span> })
  const list = (entries: CheckEntry[]) => <ReadyChecklist first={<div>已添加</div>} entries={entries} />
  const row = (key: string) =>
    (screen.queryByText(key)?.closest('.mkt-check-item') ?? null) as HTMLElement | null

  it('a re-check with nothing changed leaves the rows alone', () => {
    const { rerender } = render(list([entry('secret'), entry('trusts')]))
    const before = row('trusts')
    rerender(list([entry('secret'), entry('trusts')]))
    expect(row('trusts')).toBe(before)
    expect(document.querySelector('.mkt-check-item--done, .ui-check-pop')).toBeNull()
  })

  it('only the finished step swaps its icon for a popping tick, then slides out', () => {
    const { rerender } = render(list([entry('secret'), entry('trusts')]))
    const kept = row('trusts')
    rerender(list([entry('trusts')]))
    const done = row('secret') as HTMLElement
    expect(done.classList.contains('mkt-check-item--done')).toBe(true)
    expect(done.querySelector('.mkt-check-dot--ok > .ui-check-pop')).toBeTruthy()
    expect(row('trusts')).toBe(kept)
    expect(kept?.querySelector('.ui-check-pop')).toBeNull()

    act(() => vi.advanceTimersByTime(700))
    expect(row('secret')?.classList.contains('ui-leaving')).toBe(true)
    act(() => vi.advanceTimersByTime(130))
    expect(row('secret')).toBeNull()
    expect(row('trusts')).toBe(kept)
  })

  it('a step back to pending before it left stays put', () => {
    const { rerender } = render(list([entry('secret'), entry('trusts')]))
    rerender(list([entry('trusts')]))
    rerender(list([entry('secret'), entry('trusts')]))
    act(() => vi.advanceTimersByTime(1000))
    expect(row('secret')?.classList.contains('mkt-check-item--done')).toBe(false)
    expect(row('secret')?.classList.contains('ui-leaving')).toBe(false)
  })

  it('done, back to pending, done again: the first timer does not cut the second tick short', () => {
    const { rerender } = render(list([entry('secret'), entry('trusts')]))
    rerender(list([entry('trusts')]))
    act(() => vi.advanceTimersByTime(400))
    rerender(list([entry('secret'), entry('trusts')]))
    rerender(list([entry('trusts')]))
    // 700ms after the first drop-out, only 300ms into the second tick: it still shows, not leaving.
    act(() => vi.advanceTimersByTime(300))
    expect(row('secret')?.classList.contains('mkt-check-item--done')).toBe(true)
    expect(row('secret')?.classList.contains('ui-leaving')).toBe(false)
    act(() => vi.advanceTimersByTime(400))
    expect(row('secret')?.classList.contains('ui-leaving')).toBe(true)
  })
})
