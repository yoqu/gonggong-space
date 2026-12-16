import type { RunDto } from '@gonggong/protocol'
import { t } from '../../i18n'
import { splitBasis } from '../chat/basis'

const BASIS_HEADING = /^(?:\*\*(?:依据|Basis)\*\*|#{2,3}\s*(?:依据|Basis))\s*[:：]?\s*/
const FENCE = /^\s*(`{3,}|~{3,})/
const HAS_CJK = /[\u3400-\u9fff]/
const FILE_EXT = /\.(?:html?|css|scss|less|tsx?|jsx?|json|md|svg|png|jpe?g|webp|sh|yml|yaml|sql|rs|py)\b/i
const TECH_PATH =
  /(?:^|[\s(（【「,:：、])(?:(?:design|screens|rules|docs|assets|_gg|apps|packages|src)\/[a-z0-9_./-]+|gg-artifact\.json|tokens\.css|DESIGN\.md|index\.html|data-gg-[a-z0-9-]+(?:="[^"]*")?)/gi
const MACHINE_LINE =
  /^\s*(?:\$\s|>\s?\$\s|diff --git\b|@@\s|---\s[ab]?\/|\+\+\+\s[ab]?\/|<!doctype\b|<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?>\s*$|[{}[\]]\s*,?\s*$|"(?:[a-zA-Z0-9_-]+)"\s*:\s|--[a-z0-9-]+\s*:)/i
const INLINE_CODE = /`([^`\n]+)`/g
const HTML_COMMENT = /<!--[\s\S]*?-->/g

/** True when an inline backtick span is code, a file path, or a machine identifier rather than a UI label. */
function isTechnicalCode(token: string) {
  const s = token.trim()
  if (!s) return true
  if (HAS_CJK.test(s)) return false
  if (FILE_EXT.test(s)) return true
  if (/^(?:--|\$|\/|\.\/|\.\.\/|design\/|screens\/|rules\/|docs\/|assets\/|_gg\/|data-gg-)/i.test(s))
    return true
  if (/[<>{};=$\\]/.test(s)) return true
  if (/[/:]/.test(s) && !/^https?:\/\//i.test(s)) return true
  if (/^[a-z0-9_.-]+\([^)]*\)$/i.test(s)) return true
  if (/^[a-z0-9]+(?:[-_][a-z0-9]+)+$/i.test(s)) return true
  return false
}

/** Strips auto-prepended `@BotName ` from canvas command user messages so the user's own words read cleanly. */
export function formatCanvasUserMessage(body: string) {
  return body.replace(/^@\S+\s+/, '').trim() || body.trim()
}

/**
 * Strips fenced code blocks, trailing 依据/Basis sections, shell/diff/HTML lines, and technical file/attribute tokens
 * from an AI reply so prototype canvas chat shows only natural-language explanations.
 */
export function formatCanvasReply(body: string): string {
  const withoutBasis = splitBasis(body)?.main ?? stripTrailingBasis(body)
  const noComments = withoutBasis.replace(HTML_COMMENT, '')
  const kept: string[] = []
  let fence: string | null = null

  for (const raw of noComments.split('\n')) {
    const mark = FENCE.exec(raw)?.[1]
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) {
      fence = fence ? null : mark
      continue
    }
    if (fence) continue
    if (MACHINE_LINE.test(raw)) continue

    let line = raw.replace(INLINE_CODE, (_m, inner: string) => (isTechnicalCode(inner) ? '' : inner))
    line = line.replace(TECH_PATH, (match) => {
      const lead = match[0]
      return lead && /[\s(（【「,:：、]/.test(lead) ? lead : ''
    })
    // Clean up empty wrappers and dangling punctuation left behind after stripping code tokens.
    line = line
      .replace(/[（(]\s*[、,，;；·\s]*[)）]/g, '')
      .replace(/[、,，]{2,}/g, '、')
      .replace(/([（(])\s*[、,，]+\s*/g, '$1')
      .replace(/\s*[、,，]+\s*([)）])/g, '$1')
      .replace(/[（(]\s*[)）]/g, '')
      .replace(/ {2,}/g, ' ')
      .trimEnd()

    // Drop list items that became empty after removing technical paths.
    if (/^\s*(?:[-*•]|\d+\.)\s*[:：、,，;-]*\s*$/.test(line)) continue
    kept.push(line)
  }

  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function stripTrailingBasis(body: string) {
  const lines = body.split('\n')
  let fence: string | null = null
  let cut = -1
  lines.forEach((line, i) => {
    const mark = FENCE.exec(line)?.[1]
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) fence = fence ? null : mark
    else if (!fence && BASIS_HEADING.test(line)) cut = i
  })
  return cut >= 0 ? lines.slice(0, cut).join('\n') : body
}

/** Plain-language status for an active or failed run inside the prototype canvas chat. */
export function canvasRunStatusText(run: RunDto) {
  switch (run.status) {
    case 'queued':
      return t('已收到，正在排队处理…')
    case 'running':
      return t('正在理解你的需求并更新原型…')
    case 'awaiting_approval':
      return t('需要你确认后继续')
    case 'awaiting_answer':
      return t('有几个细节需要你确认')
    case 'offline_wait':
      return t('AI 当前离线，上线后会自动继续')
    case 'interrupted':
      return t('已停止本次处理')
    case 'forbidden':
      return t('当前无法执行，请稍后再试')
    case 'expired':
      return t('本次处理已超时，请重新发送')
    case 'completed':
      return t('已完成调整，请在画布中查看最新效果')
  }
}
