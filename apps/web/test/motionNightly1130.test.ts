import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(`src/${p}`, 'utf8')
const ruleOf = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`)
  expect(start, selector).toBeGreaterThan(-1)
  return css.slice(start, css.indexOf('}', start))
}

describe('nightly motion 2026-11-30', () => {
  it('.ui-fade-swap fades only, so it moves nothing and survives reduced motion', () => {
    const rule = ruleOf(read('ui/motion.css'), '.ui-fade-swap')
    expect(rule).toContain('var(--fade-in) ui-fade-in')
    expect(rule).not.toContain('ui-enter')
  })

  it('the notification bulk buttons fade in without changing the header height', () => {
    const css = read('features/notifications/notifications.css')
    expect(ruleOf(css, '.notif__head > .ui-btn')).toContain('ui-fade-in')
    expect(ruleOf(css, '.notif__head')).toContain('min-height')
  })

  it('the sandbox centre leaves its spinner and empty state their own motion', () => {
    // A blanket animation here would replace the spinner's ui-spin (it stops) and EmptyState's own rise.
    expect(read('features/factory/factory.css')).not.toContain('.factory__center > *')
  })
})
