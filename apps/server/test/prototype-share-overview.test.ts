import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'

const KIT = join(import.meta.dirname, '../plugins/official/web-prototype/skills/web-prototype/kit')

const MANIFEST = {
  title: '点位权益中心',
  device: 'miniprogram',
  entry: 'home',
  groups: [
    { id: 'g-1', title: '核心流程' },
    { id: 'g-2', title: '券详情', parent: 'g-1' },
  ],
  screens: [
    { id: 'home', title: '点位首页', file: 'screens/home.html', group: 'g-1' },
    { id: 'benefits', title: '本店权益', file: 'screens/benefits.html', parent: 'home' },
    { id: 'coupon', title: '优惠券详情', file: 'screens/coupon.html', group: 'g-2' },
    { id: 'empty', title: '空白页', file: 'screens/empty.html' },
  ],
}

const DOCS: Record<string, string> = {
  'docs/home.md':
    '<h2>首页说明</h2><p>展示<strong>门店权益</strong>。<img src="/api/artifacts/art-1/files/_blob/0123456789abcdef0123456789abcdef" alt="示意图"></p><script>window.__xss = 1</script>',
  'rules/home.md': [
    '# 点位首页',
    '',
    '1. **福利 Tab** `#tab-welfare`：四块都没数据时<b>隐藏</b>，详见 S1',
    '2. **券包入口** `#coupon-card` [待确认]：<span style="color:#e5484d">未登录</span>先引导授权',
    '3. 整页支持下拉刷新，刷新间隔 ~~5秒~~ <u>3秒</u>',
  ].join('\n'),
  'rules/shared.md': [
    '# 共享规则',
    '',
    '## S1 隐藏策略',
    '当模块内所有数据为空时，整个模块收起不占位。',
  ].join('\n'),
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

function openShell(
  hash: string,
  options: { width?: number; files?: Record<string, string>; inlineDocs?: boolean } = {},
) {
  const { width = 1440, files = DOCS, inlineDocs = false } = options
  const fileList = Object.keys(files)
  const meta = { version: 81, ...(fileList.length && { files: fileList }) }
  const shell = readFileSync(join(KIT, 'index.html'), 'utf8')
    .replace(
      '</head>',
      `<script type="application/json" id="gg-meta">${JSON.stringify(meta)}</script></head>`,
    )
    .replace(
      '<script>',
      `<script type="application/json" id="gg-manifest">${JSON.stringify(MANIFEST)}</script>${
        inlineDocs
          ? `<script type="application/json" id="gg-docs">${JSON.stringify(files).replace(/</g, '\\u003c')}</script>`
          : ''
      }<script>`,
    )
  const fetched: string[] = []
  const { window: w } = new JSDOM(shell, {
    url: `https://p.test/${hash}`,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(win) {
      win.matchMedia = ((q: string) => ({
        matches: q.includes('reduce') || (q.includes('max-width') && width <= 520),
        addEventListener() {},
      })) as never
      Object.defineProperty(win, 'innerWidth', { value: width })
      win.fetch = (async (input: RequestInfo | URL) => {
        const path = String(input).replace(/^\/+/, '')
        fetched.push(path)
        if (path in files) {
          return { ok: true, status: 200, text: async () => files[path] } as Response
        }
        return { ok: false, status: 404, text: async () => '' } as Response
      }) as typeof win.fetch
    },
  })
  const $ = (sel: string) => w.document.querySelector(sel) as HTMLElement | null
  const $$ = (sel: string) => [...w.document.querySelectorAll(sel)] as HTMLElement[]
  return { w, $, $$, fetched }
}

describe('shared prototype overview layout and rules', () => {
  it('shows a read-only left page rail with 全部页面, nested folders and subpages, and hides rules on 全部页面', async () => {
    const { w, $, $$, fetched } = openShell('#canvas')
    await tick()

    // Left rail is present and starts on 全部页面 with all screens visible and no rules card.
    const rail = $('.rail')
    expect(rail).not.toBeNull()
    expect($('.rail-item[data-page="all"]')?.getAttribute('aria-current')).toBe('page')
    expect($('.rail-item[data-page="all"]')?.textContent).toContain('全部页面')
    expect($('.rail-item[data-page="all"]')?.textContent).toContain('4')

    // Folders and subpages are rendered in tree order.
    const labels = $$('.rail-item').map((el) => el.dataset.page)
    expect(labels).toEqual([
      'all',
      'group:g-1',
      'group:g-2',
      'screen:coupon',
      'screen:home',
      'screen:benefits',
      'screen:empty',
    ])

    // Subpages can be folded and unfolded.
    const twisty = $('.rail-twisty[data-for="home"]') as HTMLButtonElement
    expect(twisty).not.toBeNull()
    expect(twisty.getAttribute('aria-expanded')).toBe('true')
    twisty.click()
    expect(twisty.getAttribute('aria-expanded')).toBe('false')
    expect($('.rail-row[data-page-row="screen:benefits"]')?.hidden).toBe(true)
    twisty.click()
    expect($('.rail-row[data-page-row="screen:benefits"]')?.hidden).toBe(false)

    // All screens are visible on 全部页面, and NO rules panel or rule marks are shown.
    const visibleFrames = $$('.frame').filter((f) => !f.hidden)
    expect(visibleFrames).toHaveLength(4)
    expect($('.doc-card')?.hidden).toBe(true)
    expect($$('.rule-mark')).toHaveLength(0)
    expect(fetched).toEqual([])
    expect(w.location.hash).toBe('#canvas')
  })

  it('shows only a folder’s screens without rules when a folder is picked in the left rail', async () => {
    const { $, $$ } = openShell('#canvas')
    await tick()

    ;($('.rail-item[data-page="group:g-1"]') as HTMLButtonElement).click()
    await tick()

    const visibleFrames = $$('.frame').filter((f) => !f.hidden)
    expect(visibleFrames.map((f) => f.dataset.screen)).toEqual(['home', 'benefits'])
    expect($('.doc-card')?.hidden).toBe(true)
    expect($$('.rule-mark')).toHaveLength(0)
  })

  it('shows only the selected page on the left and its read-only doc & rules on the right, with rich formatting and shared rule refs', async () => {
    const { w, $, $$, fetched } = openShell('#canvas')
    await tick()

    ;($('.rail-item[data-page="screen:home"]') as HTMLButtonElement).click()
    await tick(10)

    // Only the selected screen is visible, and hash points to #canvas:home.
    const visibleFrames = $$('.frame').filter((f) => !f.hidden)
    expect(visibleFrames.map((f) => f.dataset.screen)).toEqual(['home'])
    expect(w.location.hash).toBe('#canvas:home')
    expect(fetched).toContain('docs/home.md')
    expect(fetched).toContain('rules/home.md')

    // Rules/doc card is visible on the right (read-only, no inputs/contenteditable).
    const card = $('.doc-card')!
    expect(card.hidden).toBe(false)
    expect(card.querySelectorAll('textarea, [contenteditable="true"]')).toHaveLength(0)

    // Page document is sanitized and rewrites /api/artifacts/.../_blob/... to _blob/...
    expect((w as unknown as { __xss?: number }).__xss).toBeUndefined()
    expect(card.querySelector('.doc-prose')?.textContent).toContain('门店权益')
    expect(card.querySelector('.doc-prose img')?.getAttribute('src')).toBe(
      '_blob/0123456789abcdef0123456789abcdef',
    )

    // Rules are parsed with rich formatting, pending badge, and S1 link.
    const items = $$('.rule-item')
    expect(items).toHaveLength(3)
    expect(items[0]?.textContent).toContain('福利 Tab')
    expect(items[0]?.querySelector('strong, b')?.textContent).toBe('隐藏')
    expect(items[1]?.textContent).toContain('待确认')
    expect((items[1]?.querySelector('span[style]') as HTMLElement | null)?.style.color).toBe(
      'rgb(229, 72, 77)',
    )
    expect(items[2]?.textContent).toContain('整页')
    expect(items[2]?.querySelector('s')?.textContent).toBe('5秒')
    expect(items[2]?.querySelector('u')?.textContent).toBe('3秒')

    // Whole-page rule mark renders on the screen frame; clicking selects the rule.
    const pageMark = $('.rule-mark[data-rule-index="2"]') as HTMLButtonElement
    expect(pageMark).not.toBeNull()
    pageMark.click()
    expect(items[2]?.classList.contains('is-selected')).toBe(true)

    // Clicking S1 opens the shared rules panel with rules/shared.md content.
    const refBtn = items[0]?.querySelector('.rule-ref') as HTMLButtonElement
    expect(refBtn?.textContent).toBe('S1')
    refBtn.click()
    await tick(10)
    expect(fetched).toContain('rules/shared.md')
    const shared = $('.shared-panel')!
    expect(shared.hidden).toBe(false)
    expect(shared.textContent).toContain('隐藏策略')
    expect(shared.textContent).toContain('整个模块收起不占位')

    // Switching back to 全部页面 hides the rules card and shows all screens again.
    ;($('.rail-item[data-page="all"]') as HTMLButtonElement).click()
    await tick()
    expect(card.hidden).toBe(true)
    expect(shared.hidden).toBe(true)
    expect($$('.frame').filter((f) => !f.hidden)).toHaveLength(4)
    expect(w.location.hash).toBe('#canvas')
  })

  it('opens #canvas:<screenId> directly on that page with rules, and shows empty state when a page has none', async () => {
    const { $, $$, fetched } = openShell('#canvas:empty')
    await tick(10)

    expect(
      $$('.frame')
        .filter((f) => !f.hidden)
        .map((f) => f.dataset.screen),
    ).toEqual(['empty'])
    expect($('.doc-card')?.hidden).toBe(false)
    expect($('.doc-card')?.textContent).toContain('暂无规则说明')
    // No 404 fetches because gg-meta.files did not list rules/empty.md or docs/empty.md.
    expect(fetched).toEqual([])
  })

  it('supports inline gg-docs for offline exported zip bundles and toggling the left rail', async () => {
    const { $, fetched } = openShell('#canvas:home', { inlineDocs: true })
    await tick(10)

    expect(fetched).toEqual([])
    expect($('.doc-card')?.hidden).toBe(false)
    expect($('.doc-card')?.textContent).toContain('福利 Tab')

    // Toggling the rail collapses and re-opens it.
    const rail = $('.rail')!
    expect(rail.classList.contains('closed')).toBe(false)
    ;($('[data-rail-toggle]') as HTMLButtonElement).click()
    expect(rail.classList.contains('closed')).toBe(true)
    ;($('[data-rail-toggle]') as HTMLButtonElement).click()
    expect(rail.classList.contains('closed')).toBe(false)
  })
})
