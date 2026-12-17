import type { ArtifactEditOp, ArtifactFile, GgArtifactManifest } from '@gonggong/protocol'
import { screenIdOf } from './files.js'

const MAX_SNIPPET = 12
const MAX_PROMPT = 28

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function screenIdFromPath(fileOrId: string): string {
  if (fileOrId.startsWith('screens/')) return screenIdOf(fileOrId) ?? fileOrId
  if (fileOrId.startsWith('rules/') && fileOrId.endsWith('.md')) return fileOrId.slice('rules/'.length, -3)
  if (fileOrId.startsWith('docs/') && fileOrId.endsWith('.md')) return fileOrId.slice('docs/'.length, -3)
  return fileOrId
}

function screenName(
  manifest: GgArtifactManifest | null,
  prevManifest: GgArtifactManifest | null,
  fileOrId: string,
): string {
  const id = screenIdFromPath(fileOrId)
  const title =
    manifest?.screens.find((s) => s.id === id)?.title ?? prevManifest?.screens.find((s) => s.id === id)?.title
  return title ? `「${title}」` : ''
}

function refTitle(
  manifest: GgArtifactManifest | null,
  prevManifest: GgArtifactManifest | null,
  id: string,
): string {
  const title =
    manifest?.refs?.find((r) => r.id === id)?.title ?? prevManifest?.refs?.find((r) => r.id === id)?.title
  return title ? `「${clip(title, MAX_SNIPPET)}」` : ''
}

function linkTitle(
  manifest: GgArtifactManifest | null,
  prevManifest: GgArtifactManifest | null,
  id: string,
): string {
  const title =
    manifest?.links?.find((l) => l.id === id)?.title ?? prevManifest?.links?.find((l) => l.id === id)?.title
  return title ? `「${clip(title, MAX_SNIPPET)}」` : ''
}

const STYLE_LABELS: Record<string, string> = {
  color: '文字颜色',
  background: '背景色',
  'background-color': '背景色',
  'font-size': '字号',
  'font-weight': '字重',
  'font-family': '字体',
  'line-height': '行高',
  'letter-spacing': '字距',
  'text-align': '对齐',
  padding: '内边距',
  'padding-top': '内边距',
  'padding-right': '内边距',
  'padding-bottom': '内边距',
  'padding-left': '内边距',
  margin: '外边距',
  'margin-top': '外边距',
  'margin-right': '外边距',
  'margin-bottom': '外边距',
  'margin-left': '外边距',
  width: '宽度',
  'min-width': '宽度',
  'max-width': '宽度',
  height: '高度',
  'min-height': '高度',
  'max-height': '高度',
  'border-radius': '圆角',
  border: '边框',
  'border-color': '边框色',
  'border-width': '边框粗细',
  gap: '间距',
  opacity: '透明度',
  'box-shadow': '阴影',
  display: '布局',
  'flex-direction': '布局',
  'justify-content': '对齐',
  'align-items': '对齐',
}

function describeStyleProps(props: Record<string, string | undefined>): string {
  const names: string[] = []
  for (const key of Object.keys(props)) {
    const label = STYLE_LABELS[key] ?? '样式'
    if (!names.includes(label)) names.push(label)
  }
  if (!names.length) return '样式'
  if (names.length <= 2) return names.join('、')
  return `${names[0]}等 ${names.length} 项样式`
}

function describeToken(name: string, value: string): string {
  const shortVal = clip(value, 14)
  const suffix = shortVal ? `（${shortVal}）` : ''
  if (name.startsWith('--color-')) return `调整主题色彩${suffix}`
  if (name.startsWith('--font-')) return `调整主题字体${suffix}`
  if (name.startsWith('--radius-')) return `调整主题圆角${suffix}`
  if (name.startsWith('--space-')) return `调整主题间距${suffix}`
  return `调整样式变量 ${name}`
}

function opLabel(
  op: ArtifactEditOp,
  manifest: GgArtifactManifest | null,
  prevManifest: GgArtifactManifest | null,
): string {
  switch (op.kind) {
    case 'text': {
      const page = screenName(manifest, prevManifest, op.file)
      const snippet = clip(op.text, MAX_SNIPPET)
      return snippet ? `修改${page}文字为「${snippet}」` : `清空${page}文字`
    }
    case 'style':
      return `调整${screenName(manifest, prevManifest, op.file)}${describeStyleProps(op.props)}`
    case 'attr': {
      const page = screenName(manifest, prevManifest, op.file)
      if (op.name === 'data-gg-link') {
        if (!op.value) return `移除${page}页面跳转`
        const to = screenName(manifest, prevManifest, op.value)
        return to ? `设置${page}跳转到${to}` : `设置${page}页面跳转`
      }
      if (op.name === 'data-gg-transition') return `调整${page}转场动效`
      if (op.name === 'src' || op.name === 'alt') return `修改${page}图片`
      return `调整${page}属性`
    }
    case 'delete':
      return `删除${screenName(manifest, prevManifest, op.file)}元素`
    case 'hotspot': {
      const page = screenName(manifest, prevManifest, op.file)
      const to = screenName(manifest, prevManifest, op.to)
      return to ? `添加${page}到${to}热区` : `添加${page}跳转热区`
    }
    case 'asset':
      return `替换${screenName(manifest, prevManifest, op.file)}图片`
    case 'token':
      return describeToken(op.name, op.value)
    case 'design-system':
      return '切换设计系统'
    case 'file': {
      if (op.path === 'DESIGN.md') return '更新设计规范'
      if (op.path === 'tokens.css') return '更新设计样式变量'
      if (op.path.startsWith('rules/')) {
        const page = screenName(manifest, prevManifest, op.path)
        return op.content.trim() ? `更新${page}业务规则` : `清空${page}业务规则`
      }
      if (op.path.startsWith('docs/')) {
        const page = screenName(manifest, prevManifest, op.path)
        return op.content.trim() ? `更新${page}页面文档` : `清空${page}页面文档`
      }
      return `更新「${op.path}」`
    }
    case 'manifest': {
      const page = screenName(manifest, prevManifest, op.screenId)
      if (op.op === 'rename') return `重命名页面为「${clip(op.title ?? '', MAX_SNIPPET)}」`
      if (op.op === 'duplicate') return `复制页面${page}`
      if (op.op === 'delete') return `删除页面${page}`
      return `调整${page}页面顺序`
    }
    case 'pages':
      return '调整页面分组与顺序'
    case 'screen-move':
      return `移动${screenName(manifest, prevManifest, op.screenId)}位置`
    case 'ref':
      return `添加参考「${clip(op.title, MAX_SNIPPET)}」`
    case 'ref-rename':
      return `重命名参考为「${clip(op.title, MAX_SNIPPET)}」`
    case 'ref-move':
      return `移动参考${refTitle(manifest, prevManifest, op.id)}位置`
    case 'ref-delete':
      return `删除参考${refTitle(manifest, prevManifest, op.id)}`
    case 'link':
      return `添加链接「${clip(op.title, MAX_SNIPPET)}」`
    case 'link-update':
      return `更新链接${linkTitle(manifest, prevManifest, op.id)}`
    case 'link-move':
      return `移动链接${linkTitle(manifest, prevManifest, op.id)}位置`
    case 'link-delete':
      return `删除链接${linkTitle(manifest, prevManifest, op.id)}`
  }
}

/** Generates a concise, plain-language summary for one batch of direct prototype edits. */
export function summarizeEditOps(
  ops: readonly ArtifactEditOp[],
  manifest: GgArtifactManifest | null,
  prevManifest: GgArtifactManifest | null = null,
): string {
  const unique: string[] = []
  for (const op of ops) {
    const label = opLabel(op, manifest, prevManifest)
    if (!unique.includes(label)) unique.push(label)
  }
  if (!unique.length) return '编辑画布'
  if (unique.length <= 2) return unique.join('、')
  return `${unique[0]} 等 ${unique.length} 项改动`
}

/** Extracts a concise plain-language adjustment description from an AI run's trigger message. */
export function summarizeRunPrompt(body: string | null | undefined, botName?: string | null): string | null {
  if (!body) return null
  const firstLine = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  if (!firstLine) return null

  let text = firstLine
  if (botName) {
    const escaped = botName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    text = text.replace(new RegExp(`^@${escaped}(?:\\s+|[,，:：]\\s*)?`, 'i'), '')
  }
  // Strip any remaining leading @mention token (e.g. `@bot ...`).
  text = text.replace(/^(?:@\S+\s+)+/, '')
  // Strip simple markdown formatting markers so the timeline stays plain text.
  text = text
    .replace(/^[#>*\-\s]+/, '')
    .replace(/[`*_~]/g, '')
    .trim()
  const clipped = clip(text, MAX_PROMPT)
  return clipped || null
}

function formatScreenList(ids: readonly string[], titles: ReadonlyMap<string, string>): string {
  const names = [...new Set(ids.map((id) => titles.get(id) ?? id))]
  if (!names.length) return '页面'
  if (names.length <= 2) return names.map((n) => `「${n}」`).join('')
  return `「${names[0]}」等 ${names.length} 页`
}

/** Fallback concise summary derived from changed file paths (used for legacy null-summary rows). */
export function summarizeFileDiff(
  parentFiles: readonly ArtifactFile[] | null,
  files: readonly ArtifactFile[],
  screenTitles: ReadonlyMap<string, string>,
): string | null {
  if (!parentFiles) {
    const screenCount = files.filter((f) => screenIdOf(f.path) !== null).length
    return screenCount > 0 ? `创建初版原型（${screenCount} 页）` : '创建初版原型'
  }
  const prev = new Map(parentFiles.map((f) => [f.path, f.hash]))
  const next = new Map(files.map((f) => [f.path, f.hash]))

  const addedScreens: string[] = []
  const editedScreens: string[] = []
  const deletedScreens: string[] = []
  const ruleScreens: string[] = []
  const docScreens: string[] = []
  let touchedDesign = false
  let touchedManifest = false

  for (const [path, hash] of next) {
    const old = prev.get(path)
    if (old === hash) continue
    const sid = screenIdOf(path)
    if (sid) {
      if (old === undefined) addedScreens.push(sid)
      else editedScreens.push(sid)
    } else if (path.startsWith('rules/') && path.endsWith('.md')) {
      ruleScreens.push(path.slice('rules/'.length, -3))
    } else if (path.startsWith('docs/') && path.endsWith('.md')) {
      docScreens.push(path.slice('docs/'.length, -3))
    } else if (path === 'tokens.css' || path === 'DESIGN.md') {
      touchedDesign = true
    } else if (path === 'gg-artifact.json') {
      touchedManifest = true
    }
  }
  for (const path of prev.keys()) {
    if (next.has(path)) continue
    const sid = screenIdOf(path)
    if (sid) deletedScreens.push(sid)
    else if (path.startsWith('rules/') && path.endsWith('.md')) {
      ruleScreens.push(path.slice('rules/'.length, -3))
    } else if (path.startsWith('docs/') && path.endsWith('.md')) {
      docScreens.push(path.slice('docs/'.length, -3))
    }
  }

  const parts: string[] = []
  if (addedScreens.length) parts.push(`新增${formatScreenList(addedScreens, screenTitles)}`)
  if (deletedScreens.length) parts.push(`删除${formatScreenList(deletedScreens, screenTitles)}`)
  if (editedScreens.length) parts.push(`调整${formatScreenList(editedScreens, screenTitles)}`)
  if (ruleScreens.length) parts.push(`更新${formatScreenList(ruleScreens, screenTitles)}业务规则`)
  if (docScreens.length) parts.push(`更新${formatScreenList(docScreens, screenTitles)}页面文档`)
  if (touchedDesign) parts.push('调整设计系统样式')
  if (!parts.length && touchedManifest) parts.push('调整页面布局与顺序')

  if (!parts.length) return null
  return parts.length <= 2 ? parts.join('、') : `${parts[0]} 等 ${parts.length} 项改动`
}

/** Resolves a version's display summary: stored summary, AI run prompt, or file-diff fallback. */
export function resolveVersionSummary(input: {
  summary: string | null
  source: string
  triggerBody: string | null
  botName: string | null
  fallback?: string | null
}): string | null {
  return (
    input.summary ??
    (input.source === 'run' ? summarizeRunPrompt(input.triggerBody, input.botName) : null) ??
    input.fallback ??
    null
  )
}

/** Builds screen-id -> title lookup from a manifest and derives file-diff fallback summaries for legacy rows. */
export function buildFallbackSummaries(
  rows: readonly {
    v: {
      id: string
      parentVersionId: string | null
      summary: string | null
      source: string
      files: ArtifactFile[]
    }
    triggerBody: string | null
    bot: string | null
  }[],
  manifest: GgArtifactManifest | null,
): Map<string, string | null> {
  const byId = new Map(rows.map((r) => [r.v.id, r.v]))
  const titles = new Map((manifest?.screens ?? []).map((s) => [s.id, s.title]))
  const out = new Map<string, string | null>()
  for (const r of rows) {
    if (r.v.summary || (r.v.source === 'run' && summarizeRunPrompt(r.triggerBody, r.bot))) continue
    const parent = r.v.parentVersionId ? byId.get(r.v.parentVersionId) : undefined
    out.set(r.v.id, summarizeFileDiff(parent?.files ?? null, r.v.files, titles))
  }
  return out
}
