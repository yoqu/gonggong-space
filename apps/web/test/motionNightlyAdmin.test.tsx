import { readFileSync } from 'node:fs'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { UsageKpiIntro, UsageKpiStrip } from '../src/features/usage/UsageKpiStrip'

const read = (p: string) => readFileSync(`src/${p}`, 'utf8')
const ruleOf = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`)
  expect(start, selector).toBeGreaterThan(-1)
  return css.slice(start, css.indexOf('}', start))
}
const settled = () => screen.getByTestId('usage-kpi-strip').classList.contains('usage-kpi-strip--settled')
const cells = [{ key: 'runs', label: '运行', value: '12' }]

describe('nightly motion 2026-11-28: admin, usage, feishu', () => {
  it('usage: the KPI cascade plays on the first data of a visit only; later mounts just fade', () => {
    const intro = { played: false }
    const strip = (
      <UsageKpiIntro.Provider value={intro}>
        <UsageKpiStrip cells={cells} />
      </UsageKpiIntro.Provider>
    )
    const first = render(strip)
    expect(settled()).toBe(false)
    // A re-render (refresh, stale data) keeps the cascade class it mounted with, so nothing restarts.
    first.rerender(strip)
    expect(settled()).toBe(false)
    first.unmount()
    render(strip)
    expect(settled()).toBe(true)

    const css = read('features/usage/usage.css')
    const settledRule = ruleOf(css, '.usage-kpi-strip--settled > .usage-kpi-cell')
    expect(settledRule).toContain('animation: ui-fade-in var(--fade-in) backwards')
    expect(settledRule).toContain('animation-delay: 0ms')
  })

  it('usage: tab panels swap, empty views and results fade in, 清除筛选 pops in, stale results stay dimmed and busy', () => {
    expect(read('features/usage/UsageWorkspace.tsx')).toContain('<div key={tab} className="ui-panel-swap">')
    const css = read('features/usage/usage.css')
    expect(ruleOf(css, '.usage-tab-stack')).toContain('animation: ui-fade-in var(--fade-in)')
    expect(ruleOf(css, '.usage-empty')).toContain('animation: ui-fade-in var(--fade-in)')
    const clear = ruleOf(css, '.usage-filterbar__clear')
    expect(clear).toContain('--enter-scale: 0.92')
    expect(clear).toContain('var(--spring-snappy) ui-enter')
    expect(ruleOf(css, '.usage-pricing-pop__err')).toContain('var(--fade-in) ui-fade-in')
    expect(ruleOf(read('features/usage/usage-charts.css'), '.usage-runs-table-wrap')).toContain(
      'animation: ui-fade-in var(--fade-in)',
    )
    expect(read('features/usage/metrics.tsx')).toContain('className="usage-empty"')
    expect(read('features/usage/UsageFilterBar.tsx')).toContain('className="usage-filterbar__clear"')
    // The overview's empty and result stacks are distinct elements, so clearing filters remounts (and fades) the results.
    const overview = read('features/usage/UsageOverviewTab.tsx')
    expect(overview).toContain('key="empty"')
    expect(overview).toContain('key="results"')
    for (const tab of ['UsageOverviewTab', 'UsageRequestsTab', 'UsageSessionsTab'])
      expect(read(`features/usage/${tab}.tsx`)).toContain('aria-busy={stale || undefined}')
  })

  it('admin: sidebar fills ease and press, pages and loaded tables fade in, the save bar rises', () => {
    const css = read('features/admin/admin.css')
    // Every sidebar (admin, market, works, canvas, desktop) shares the hover fill and press from ui/sidebar.css.
    const sidebar = read('ui/sidebar.css')
    const item = ruleOf(sidebar, '.ui-sidebar__item')
    expect(item).toContain('background-color var(--fade-fast)')
    expect(item).toContain('scale var(--spring-interactive)')
    expect(ruleOf(sidebar, ':is(a, button).ui-sidebar__item:active:not(:disabled)')).toContain(
      'scale: var(--press-button)',
    )
    // Pages only fade: a transform would trap the sticky save bar and fixed menus while it runs.
    const page = ruleOf(css, '.admin__page')
    expect(page).toContain('animation: ui-fade-in var(--fade-in)')
    expect(page).not.toContain('ui-enter')
    expect(ruleOf(css, '.admin-grid')).toContain('animation: ui-fade-in var(--fade-in)')
    expect(ruleOf(css, '.admin-params')).toContain('animation: ui-fade-in var(--fade-in)')
    expect(ruleOf(css, '.admin-dot')).toContain('background-color var(--fade-fast)')
    const bar = ruleOf(css, '.admin-savebar')
    expect(bar).toContain('--enter-y: 8px')
    expect(bar).toContain('var(--spring-smooth) ui-enter')
    expect(read('features/admin/SchedulesPage.tsx')).toContain('<RollingNumber value={n} />')
  })

  it('feishu: the AppLink row fades in place, the hand-setup warning rises in, the chat link presses', () => {
    const css = read('features/feishu/feishu.css')
    const row = ruleOf(css, '.feishu-webapp__applink')
    expect(row).toContain('animation: ui-fade-in var(--fade-in)')
    expect(row).not.toContain('ui-enter')
    const alert = ruleOf(css, '.feishu-webapp > .ui-alert')
    expect(alert).toContain('--enter-y: 4px')
    expect(alert).toContain('var(--spring-snappy) ui-enter')
    expect(ruleOf(css, '.feishu-chat-link')).toContain('background-color var(--fade-fast)')
    expect(ruleOf(css, '.feishu-chat-link:active')).toContain('scale: var(--press-icon)')
    const tsx = read('features/feishu/FeishuAdminPage.tsx')
    expect(tsx).toContain('className="admin-params feishu-webapp"')
    expect(tsx).toContain('className="feishu-webapp__applink"')
  })

  it('back office odds and ends: hovers ease, buttons press, tab and data swaps fade', () => {
    for (const [file, selector] of [
      ['features/schedules/schedules.css', '.sc-tag'],
      ['features/sync/sync.css', '.sync-bar__btn'],
      ['features/teams/teams.css', '.team-switch'],
    ] as const) {
      const css = read(file)
      expect(ruleOf(css, selector)).toContain('scale var(--spring-interactive)')
      expect(ruleOf(css, `${selector}:active`)).toContain('scale: var(--press-button)')
    }
    expect(ruleOf(read('features/schedules/schedules.css'), '.sc-stats')).toContain(
      'animation: ui-fade-in var(--fade-in)',
    )
    expect(ruleOf(read('features/config/config.css'), '.skill-ed__path')).toContain(
      'background-color var(--fade-fast)',
    )
    expect(read('features/config/ConfigPage.tsx')).toContain(
      '<div key={ctype} className="cfg__list ui-panel-swap">',
    )
    expect(ruleOf(read('features/conversation-stats/conversation-stats.css'), '.cstats-in')).toContain(
      'animation: ui-fade-in var(--fade-in)',
    )
    expect(read('features/conversation-stats/ConversationStatsPanel.tsx').match(/cstats-in/g)?.length).toBe(6)
  })

  it('adds no layout-property transitions and no hard-coded durations in the touched styles', () => {
    for (const file of [
      'features/admin/admin.css',
      'features/feishu/feishu.css',
      'features/schedules/schedules.css',
      'features/sync/sync.css',
      'features/teams/teams.css',
      'features/conversation-stats/conversation-stats.css',
    ]) {
      const css = read(file)
      expect(css, file).not.toMatch(
        /transition:[^;]*\b(width|height|top|left|margin|padding|grid-template-rows)\b/,
      )
      expect(css, file).not.toMatch(/(transition|animation):[^;]*\b\d+m?s\b/)
    }
  })
})
