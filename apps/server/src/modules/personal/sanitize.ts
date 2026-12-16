const PATH_PLACEHOLDER = '<path>'

const UNIX_ROOTS = 'Users|home|var|private|tmp|Volumes|opt|etc|usr|srv|mnt|root'

const HTTP_URL_RE = /https?:\/\/(?:[^\s"'`<>()（）[\]，。；：！？]|\([^\s"'`<>()]*\)|（[^\s"'`<>（）]*）)+/gi
const PAREN_GROUP = `(?:\\([^()\\\\/\\r\\n"'\`<>]{1,60}\\)|（[^（）\\\\/\\r\\n"'\`<>]{1,60}）)`

// Exclude delimiters, whitespace, and punctuation that never live inside bare path segments.
const SEG_CHAR = `[^\\s"'\`<>()（）[\\]{},，。；：！？\\\\/|:.]`
const SEG_ATOM = `(?:${SEG_CHAR}|${PAREN_GROUP})`
const SEG_CORE = `(?:${SEG_ATOM}|\\.(?=[A-Za-z0-9_-]))+`
const TOKEN_END = `(?=[\\s/\\\\"'\`<>()（）[\\]{},，。；：！？|:]|$)`
const NO_EXT_CORE = `(?!${SEG_ATOM}*\\.[A-Za-z0-9]{1,8}${TOKEN_END})${SEG_CORE}`
const NEXT_PATH = `(?:file:\\/\\/|~\\/|[A-Za-z]:[\\\\/]|\\\\\\\\|\\/(?:${UNIX_ROOTS})\\/)`

const UNIX_DIR = `(?:(?:${NO_EXT_CORE}(?:[ ]+(?!${NEXT_PATH})${NO_EXT_CORE}){1,3}|${SEG_CORE})\\/)`
const UNIX_FILE_WITH_SPACE = `(?:(?:${NO_EXT_CORE}[ ]+){1,2}${SEG_CORE}\\.[A-Za-z0-9]{1,8})`
const UNIX_TAIL = `(?:${UNIX_DIR}*(?:${UNIX_FILE_WITH_SPACE}|${SEG_CORE})|\\/?)`

const WIN_DIR = `(?:(?:${NO_EXT_CORE}(?:[ ]+(?!${NEXT_PATH})${NO_EXT_CORE}){1,3}|${SEG_CORE})[\\\\/])`
const WIN_TAIL = `(?:${WIN_DIR}*(?:${UNIX_FILE_WITH_SPACE}|${SEG_CORE})|[\\\\/]?)`

const FILE_URI_RE = new RegExp(
  `file:\\/\\/(?:localhost\\/|\\/?[A-Za-z]:[\\\\/]|\\/)(?:${WIN_TAIL}|${UNIX_TAIL})`,
  'gi',
)
const QUOTED_PATH_RE = new RegExp(
  `(["'\`])(?:file:\\/\\/[^"'\\n\`]+|~\\/[^"'\\n\`]+|\\/(?:${UNIX_ROOTS})\\/[^"'\\n\`]+|[A-Za-z]:[\\\\/][^"'\\n\`]+|\\\\\\\\[^\\s"'\\n\`\\\\/]+\\\\[^"'\\n\`]+)\\1`,
  'g',
)
const UNC_PATH_RE = new RegExp(
  `\\\\\\\\[A-Za-z0-9._-]+\\\\${WIN_DIR}+${UNIX_FILE_WITH_SPACE}|\\\\\\\\[A-Za-z0-9._-]+\\\\${WIN_TAIL}`,
  'g',
)
// Match C:\..., C:/..., while rejecting URI schemes like https://, http://, mailto:, and x://.
const WIN_PATH_RE = new RegExp(`(?<![A-Za-z0-9_./-])[A-Za-z]:(?:\\\\|\\/(?!\\/))${WIN_TAIL}`, 'g')
const TILDE_PATH_RE = new RegExp(`(?<![\\w~./-])~\\/${UNIX_TAIL}`, 'g')
const UNIX_PATH_RE = new RegExp(`(?<![/\\w.-])\\/(?:${UNIX_ROOTS})\\/${UNIX_TAIL}`, 'g')

/**
 * Strips local filesystem paths (file://, ~/, Unix system roots, Windows backslash/forward-slash drive paths, UNC paths)
 * including spaces, balanced parenthesized segments, and Unicode segments before any slicing or sharing across groups.
 */
export function sanitizeForShare(text: string): string {
  if (!text) return text
  // Protect web URLs (including parenthesized segments in Markdown links) with a collision-free sentinel.
  let tag = '__GG_URL_'
  while (text.includes(tag)) tag += '_'
  const urls: string[] = []
  const stashed = text.replace(HTTP_URL_RE, (u) => {
    const id = urls.length
    urls.push(u)
    return `${tag}${id}__`
  })
  const cleaned = stashed
    .replace(QUOTED_PATH_RE, (full, quote: string) => {
      const inner = full.slice(1, -1)
      // If a quoted string holds multiple paths or non-path prose after spaces, let the bare rules clean it.
      if (new RegExp(`[ ]${NEXT_PATH}`).test(inner)) return full
      return `${quote}${PATH_PLACEHOLDER}${quote}`
    })
    .replace(FILE_URI_RE, PATH_PLACEHOLDER)
    .replace(UNC_PATH_RE, PATH_PLACEHOLDER)
    .replace(WIN_PATH_RE, PATH_PLACEHOLDER)
    .replace(TILDE_PATH_RE, PATH_PLACEHOLDER)
    .replace(UNIX_PATH_RE, PATH_PLACEHOLDER)
  if (!urls.length) return cleaned
  return cleaned.replace(new RegExp(`${tag}(\\d+)__`, 'g'), (_, n: string) => urls[Number(n)] ?? '')
}
