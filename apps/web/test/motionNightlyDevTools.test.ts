import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(`src/${p}`, 'utf8')
const ruleOf = (css: string, selector: string) => {
  const start = css.search(new RegExp(`(^|\\n)${selector.replace(/[.[\]()*+?^$|\\]/g, '\\$&')} \\{`))
  expect(start, selector).toBeGreaterThan(-1)
  return css.slice(start, css.indexOf('}', start))
}
const LAYOUT = /transition:[^;]*\b(width|height|top|left|margin|padding|grid-template-rows)\b/

describe('nightly motion 2026-11-28: developer tools', () => {
  it('hover and selection fills in git, diff, files and the workbench ease on --fade-fast', () => {
    const fills: [string, string[]][] = [
      ['features/git/git.css', ['.git-bar__branch-btn', '.git-refs__item', '.git-change', '.git-tree__row']],
      [
        'features/git/log.css',
        ['.glog-tool', '.glf-btn', '.glf-option', '.glog-row', '.glb-row', '.gcmp__swap'],
      ],
      ['features/git/changes.css', ['.gt-file,\n.gt-folder']],
      ['features/git/branches.css', ['.gb-trigger', '.gb__star', '.gb__back']],
      ['features/git/git-tool.css', ['.gtb-btn', '.gc-tool', '.gc-history__item', '.gs-row__main']],
      ['features/git/dialogs.css', ['.git-push__commit', '.git-push__target', '.git-push__tool']],
      ['features/git/merge.css', ['.gm3-act']],
      ['features/diff/diff.css', ['.diff__file', '.diff__fold', '.diff__revert']],
      ['features/files/files.css', ['.fv-outline__item', '.ft__row', '.open-with__main,\n.open-with__more']],
      ['features/repos/repos.css', ['.repo-picker__trigger', '.repo-panel__action']],
      ['features/group-tabs/group-tabs.css', ['.gtab', '.gtabs__more', '.gtabs__add,\n.gtabs__manage']],
      [
        'features/workbench/workbench.css',
        ['.bench__btn', '.bench-tab', '.bench-tab__close', '.bench__back'],
      ],
      ['features/plugins/plugins.css', ['.plg-step', '.plg-card']],
    ]
    for (const [file, selectors] of fills) {
      const css = read(file)
      expect(css, file).not.toMatch(LAYOUT)
      for (const s of selectors) expect(ruleOf(css, s), s).toContain('background-color var(--fade-fast)')
    }
    // Rows whose own text colour changes on hover or selection ease it too.
    expect(ruleOf(read('features/group-tabs/group-tabs.css'), '.gtab')).toContain('color var(--fade-fast)')
    expect(ruleOf(read('features/workbench/workbench.css'), '.bench__btn')).toContain(
      'color var(--fade-fast)',
    )
  })

  it("a git log node's ring follows its row's fill instead of jumping ahead of it", () => {
    const node = ruleOf(read('features/git/graph.css'), '.git-graph__node')
    expect(node).toContain('fill var(--fade-fast)')
    expect(node).toContain('stroke var(--fade-fast)')
  })

  it('hover-revealed actions fade in rather than pop', () => {
    expect(ruleOf(read('features/git/git.css'), '.git-tree__act')).toContain('opacity var(--fade-fast)')
    expect(ruleOf(read('features/diff/diff.css'), '.diff__revert')).toContain('opacity var(--fade-fast)')
    expect(ruleOf(read('features/diff/diff.css'), '.diff__locate')).toContain('opacity var(--fade-fast)')
    expect(ruleOf(read('features/workbench/workbench.css'), '.bench-tab__close')).toContain(
      'opacity var(--fade-fast)',
    )
  })

  it('the files tab folder chevron rotates instead of swapping icons', () => {
    const tsx = read('features/workbench/tabs/FilesTab.tsx')
    expect(tsx).not.toContain("'chevron-down'")
    const css = read('features/files/files.css')
    expect(ruleOf(css, '.ft__chevron')).toContain('transition: rotate var(--spring-interactive)')
    expect(ruleOf(css, '.ft__row[aria-expanded="true"] .ft__chevron')).toContain('rotate: 90deg')
  })

  it('view swaps and loaded content fade once on the container, never per line', () => {
    const tool = read('features/git/git-tool.css')
    const swap = ruleOf(tool, '.wb-git__main > .glog,\n.gc,\n.gs')
    expect(swap).toContain('--enter-y: 4px')
    expect(swap).toMatch(/var\(--fade-in\) ui-fade-in,\s*var\(--spring-snappy\) ui-enter/)
    expect(ruleOf(read('features/git/changes.css'), '.gt')).toContain('animation: ui-fade-in var(--fade-in)')
    const diff = read('features/diff/diff.css')
    expect(ruleOf(diff, '.diff__lines')).toContain('animation: ui-fade-in var(--fade-in)')
    expect(ruleOf(diff, '.diff__line')).not.toContain('animation')
    // Document tabs fade without a shift; a hidden pane replays it when shown again.
    const pane = ruleOf(read('features/workbench/workbench.css'), '.bench__pane')
    expect(pane).toContain('animation: ui-fade-in var(--fade-in)')
    expect(pane).not.toContain('ui-enter')
  })

  it('the diff stat bar grows on the data token with the capped stagger step', () => {
    const cell = ruleOf(read('features/diff/diff.css'), '.diff-bar__cell')
    expect(cell).toContain('animation: diff-bar-grow var(--motion-data) backwards')
    expect(cell).toContain('animation-delay: calc(var(--i) * var(--stagger-step))')
  })

  it('reaction chips pop in from .92 on the fades, ease mine-state colours, and press as a whole', () => {
    const tsx = read('features/reactions/ReactionBar.tsx')
    expect(tsx).toContain('const POP = { opacity: 0, scale: 0.92 }')
    expect(tsx).toContain('opacity: TRANSITION.fadeIn')
    expect(tsx).toContain('opacity: TRANSITION.fadeOut')
    expect(tsx).toContain('<AnimatePresence initial={false}')
    const css = read('features/reactions/reactions.css')
    const pill = ruleOf(css, '.reaction-pill')
    for (const p of ['background-color', 'color', 'box-shadow'])
      expect(pill).toContain(`${p} var(--fade-fast)`)
    expect(pill).toContain('scale var(--spring-interactive)')
    expect(ruleOf(css, '.reaction-pill:has(> .reaction-pill__emoji:active)')).toContain(
      'scale: var(--press-button)',
    )
    expect(ruleOf(css, '.reaction-pill__user')).toContain('color var(--fade-fast)')
  })
})
