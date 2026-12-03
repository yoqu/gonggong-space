/**
 * A rule's text with inline formatting, kept in its Markdown file as inline HTML (`<b>`, `<i>`, `<u>`, `<s>`,
 * `<span style="color:…">`): Markdown's `**` does not hold next to CJK punctuation (「…」), tags always do, and
 * agents read either. `**`, `*`, `~~` and `` ` `` an agent wrote still read as formatting.
 */

export const RULE_COLORS = ['#e5484d', '#f76b15', '#30a46c', '#0090ff', '#8e4ec6'] as const

export interface RuleRun {
  text: string
  b: boolean
  i: boolean
  u: boolean
  s: boolean
  code: boolean
  color: string | null
}

type Flag = 'b' | 'i' | 'u' | 's' | 'code'

const TAGS: Record<string, Flag> = {
  b: 'b',
  strong: 'b',
  i: 'i',
  em: 'i',
  u: 'u',
  s: 's',
  del: 's',
  strike: 's',
  code: 'code',
}
const MARKS: Record<string, Flag> = { '**': 'b', '*': 'i', '~~': 's' }

const TOKEN =
  /<(\/?)(b|strong|i|em|u|s|del|strike|code)>|<span style="color:\s*([^";]+);?">|<\/span>|\\([*~`\\])|\*\*|~~|\*|`|&(lt|gt|amp);|[^<\\*~`&]+|[\s\S]/g
const ENTITY: Record<string, string> = { lt: '<', gt: '>', amp: '&' }

function rgbOf(color: string) {
  const c = color.trim().toLowerCase()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(c)?.[1]
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((h) => h + h).join('') : hex
    return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16)).join(',')
  }
  return /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*1)?\)$/.exec(c)?.slice(1, 4).join(',') ?? null
}

/** One of the palette's colors, as written in the file; any other color reads as the text's own. */
export function paletteColor(color: string | null | undefined) {
  const rgb = color ? rgbOf(color) : null
  return (rgb && RULE_COLORS.find((c) => rgbOf(c) === rgb)) || null
}

/** The text as runs of one look each; a `**` (or `*`, `~~`, `` ` ``) without its pair stays as written. */
export function parseRuleText(md: string): RuleRun[] {
  const tokens = [...md.matchAll(TOKEN)]
  const paired = new Set<number>()
  for (const mark of [...Object.keys(MARKS), '`']) {
    const at = tokens.flatMap((m, i) => (m[0] === mark ? [i] : []))
    for (let k = 0; k + 1 < at.length; k += 2) {
      paired.add(at[k] as number)
      paired.add(at[k + 1] as number)
    }
  }
  const runs: RuleRun[] = []
  const depth: Record<Flag, number> = { b: 0, i: 0, u: 0, s: 0, code: 0 }
  const colors: (string | null)[] = []
  let tick = false
  const push = (text: string) => {
    const look = {
      b: depth.b > 0,
      i: depth.i > 0,
      u: depth.u > 0,
      s: depth.s > 0,
      code: depth.code > 0,
      color: colors.at(-1) ?? null,
    }
    const last = runs.at(-1)
    if (last && sameLook(last, look)) last.text += text
    else runs.push({ text, ...look })
  }
  for (const [i, m] of tokens.entries()) {
    const [all, close, tag, color, escaped, entity] = m
    if (tick && all !== '`') push(all)
    else if (tag) depth[TAGS[tag] as Flag] = Math.max(0, depth[TAGS[tag] as Flag] + (close ? -1 : 1))
    else if (color !== undefined) colors.push(paletteColor(color) ?? colors.at(-1) ?? null)
    else if (all === '</span>') colors.pop()
    else if (escaped) push(escaped)
    else if (entity) push(ENTITY[entity] as string)
    else if (all === '`' && paired.has(i)) {
      tick = !tick
      depth.code += tick ? 1 : -1
    } else if (MARKS[all] && paired.has(i)) {
      const flag = MARKS[all] as Flag
      depth[flag] = depth[flag] ? 0 : 1
    } else push(all)
  }
  return runs
}

const sameLook = (a: Omit<RuleRun, 'text'>, b: Omit<RuleRun, 'text'>) =>
  a.b === b.b && a.i === b.i && a.u === b.u && a.s === b.s && a.code === b.code && a.color === b.color

/** A run's tags, outermost first; one order everywhere, so runs next to each other share their opening tags. */
function tagsOf(r: Omit<RuleRun, 'text'>) {
  return [
    r.color ? `<span style="color:${r.color}">` : '',
    r.u ? '<u>' : '',
    r.s ? '<s>' : '',
    r.b ? '<b>' : '',
    r.i ? '<i>' : '',
    r.code ? '<code>' : '',
  ].filter(Boolean)
}
const closing = (open: string) => `</${/^<(\w+)/.exec(open)?.[1]}>`

/** Runs back to the file's text; a line break closes what is open, so each line of the item reads on its own. */
export function formatRuleText(runs: readonly RuleRun[], esc = escapeMd) {
  let out = ''
  let open: string[] = []
  const to = (next: string[]) => {
    let k = 0
    while (k < open.length && open[k] === next[k]) k++
    out += open.slice(k).reverse().map(closing).join('') + next.slice(k).join('')
    open = next
  }
  for (const r of runs) {
    for (const [j, line] of r.text.split('\n').entries()) {
      if (j) {
        to([])
        out += '\n'
      }
      if (line) {
        to(tagsOf(r))
        out += esc(line)
      }
    }
  }
  to([])
  return out
}

const escapeMd = (s: string) =>
  s
    .replace(/&(?=(?:lt|gt|amp);)/g, '&amp;')
    .replace(/<(?=[A-Za-z/])/g, '&lt;')
    .replace(/[\\*`]|~~/g, (c) => [...c].map((ch) => `\\${ch}`).join(''))
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The rule's text as the rich editor's starting content. */
export const ruleHtml = (md: string) => formatRuleText(parseRuleText(md), escapeHtml).replace(/\n/g, '<br>')

const BLOCK = /^(DIV|P|LI|H[1-6]|BLOCKQUOTE|PRE|TR)$/

/** What the rich editor holds, as runs: the browser's own markup (`<b>`, `<font color>`, styles) read by its look. */
export function readRuleDom(root: Node): RuleRun[] {
  const runs: RuleRun[] = []
  const add = (text: string, look: Omit<RuleRun, 'text'>) => {
    const last = runs.at(-1)
    if (last && sameLook(last, look)) last.text += text
    else runs.push({ text, ...look })
  }
  const endsLine = () => !runs.length || (runs.at(-1) as RuleRun).text.endsWith('\n')
  const plain = { b: false, i: false, u: false, s: false, code: false, color: null }
  const walk = (node: Node, look: Omit<RuleRun, 'text'>) => {
    if (node.nodeType === 3) {
      if (node.nodeValue) add(node.nodeValue.replace(/\u00a0/g, ' '), look)
      return
    }
    if (!(node instanceof HTMLElement)) return
    const tag = node.tagName
    if (tag === 'BR') return add('\n', plain)
    const st = node.style
    const deco = `${st.textDecoration} ${st.textDecorationLine}`
    const weight = st.fontWeight
    const color = tag === 'FONT' ? node.getAttribute('color') : st.color
    const next = {
      b:
        (look.b || tag === 'B' || tag === 'STRONG' || weight === 'bold' || Number(weight) >= 600) &&
        weight !== 'normal',
      i: (look.i || tag === 'I' || tag === 'EM' || st.fontStyle === 'italic') && st.fontStyle !== 'normal',
      u: look.u || tag === 'U' || deco.includes('underline'),
      s: look.s || tag === 'S' || tag === 'STRIKE' || tag === 'DEL' || deco.includes('line-through'),
      code: look.code || tag === 'CODE',
      color: color ? paletteColor(color) : look.color,
    }
    const block = BLOCK.test(tag)
    if (block && !endsLine()) add('\n', plain)
    for (const child of node.childNodes) walk(child, next)
    if (block && !endsLine()) add('\n', plain)
  }
  for (const child of root.childNodes) walk(child, plain)
  return runs
}

/** The editor's content as the rule's text: lines trimmed, blank ones gone (a blank line would end the item). */
export function ruleTextOf(root: Node) {
  return formatRuleText(readRuleDom(root))
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
}

/** The rule's words without their formatting, for a tooltip or a screen reader's line. */
export const ruleWords = (md: string) =>
  parseRuleText(md)
    .map((r) => r.text)
    .join('')
    .replace(/\s*\n\s*/g, ' ')
