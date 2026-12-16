import type { HtmlRenderRef } from '@gonggong/protocol'
import { t } from '../../i18n/index.js'
import { summarizeBlocks } from '../../lib/text.js'
import { sanitizeForShare } from './sanitize.js'

const TITLE_MAX = 28

/** Truncates cleanly on Unicode codepoint boundaries to <= `maxLen` UTF-16 code units. */
function truncateTitle(text: string, maxLen = TITLE_MAX): string {
  if (text.length <= maxLen) return text
  let out = ''
  for (const ch of text) {
    if (out.length + ch.length > maxLen - 1) break
    out += ch
  }
  return out ? `${out}…` : ''
}

function stripMarkdownLine(line: string): string {
  let cleaned = line
    .replace(/<path>/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .trim()
  // Strip repeated heading / blockquote / list prefixes (e.g. `> # - item`).
  let prev = ''
  while (cleaned !== prev) {
    prev = cleaned
    cleaned = cleaned.replace(/^(?:#{1,6}\s+|(?:>\s*)+|(?:[-*+]|\d+\.)\s+|\[[ xX]\]\s+)/, '').trim()
  }
  return cleaned
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Sanitizes raw text by stripping local paths first, then markdown syntax, keeping the first meaningful line. */
export function sanitizeTitleSource(raw: string): string {
  if (!raw.trim()) return ''
  // Redact paths BEFORE splitting or truncating so partial path segments never survive.
  const redacted = sanitizeForShare(raw)
  for (const line of redacted.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('```')) continue
    const cleaned = stripMarkdownLine(trimmed)
    if (cleaned) return cleaned
  }
  return ''
}

/** Stage-1 auto-title from the initial user prompt, falling back to '新对话'. */
export function deriveStage1Title(body: string): string {
  const cleaned = sanitizeTitleSource(body)
  return cleaned ? truncateTitle(cleaned, TITLE_MAX) : t('新对话')
}

/** Stage-2 auto-title summarizing the first bot reply; returns null when nothing meaningful remains. */
export function deriveStage2Title(replyBody: string, pages?: HtmlRenderRef[]): string | null {
  const summarized = summarizeBlocks(replyBody, pages)
  const cleaned = sanitizeTitleSource(summarized)
  if (!cleaned) return null
  const sentenceEnd = cleaned.search(/[。！？]/)
  const candidate = sentenceEnd >= 6 && sentenceEnd <= TITLE_MAX ? cleaned.slice(0, sentenceEnd) : cleaned
  return truncateTitle(candidate, TITLE_MAX) || null
}
