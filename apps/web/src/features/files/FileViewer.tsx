import { FILE_TEXT_MAX_BYTES, type FileTextDto, type GitBlameDto, type GitShowDto } from '@gonggong/protocol'
import {
  type CSSProperties,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { type LineRange, useWorkbench } from '../../app/workbench'
import { useWorkspace } from '../../app/workspace'
import { api, errorText } from '../../lib/api'
import { copyWithToast } from '../../lib/clipboard'
import { cx } from '../../lib/cx'
import { ago, fullTime } from '../../lib/time'
import {
  Button,
  EmptyState,
  FileIcon,
  type FileType,
  fileType,
  GroupBox,
  GroupRow,
  Icon,
  type IconName,
  type Lang,
  Lightbox,
  langOf,
  MenuButton,
  type MenuItem,
  Popover,
  SegmentedControl,
  Spinner,
  Tabs,
  Tokens,
  useHighlight,
  VideoPlayer,
  VoiceNote,
} from '../../ui'
import { fmtSize } from '../attachments/api'
import { citeInChat } from '../chat/cite'
import { jumpTo, Markdown, type MdDoc } from '../chat/Markdown'
import { revertChange, useGitDiff } from '../diff/GitFileDiff'
import { type LineMark, lineMarks } from '../diff/hunk'
import { useWide } from '../diff/useWide'
import { useGitStamp } from '../diff/useWorkspaceDiff'
import { gitBase, gitUrls } from '../git/api'
import { gitCommands } from '../git/commands'
import { openTab } from '../workbench/open'
import { arrowsFree, clearEntering, enteringOf, type FileNav, scrollerAt } from './nav'
import { type OfficeKind, OfficeView } from './OfficeView'
import { PdfView } from './PdfView'
import './files.css'
import { t } from '../../i18n'

/** How the viewer shows a file (design §4.6); `unknown` is decided by what the text read reports. */
export type ViewKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | OfficeKind
  | 'md'
  | 'html'
  | 'text'
  | 'binary'
  | 'unknown'

export type TextRead = Pick<FileTextDto, 'text' | 'binary' | 'size'>

const BY_TYPE: Partial<Record<FileType, ViewKind>> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  pdf: 'pdf',
  md: 'md',
  code: 'text',
  text: 'text',
  other: 'unknown',
}

/** By extension: html shows its source, csv/tsv are text though their icon is a sheet; of office only OOXML renders. */
export function viewKind(name: string): ViewKind {
  const ext = name.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : ''
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'csv' || ext === 'tsv') return 'text'
  if (ext === 'docx' || ext === 'xlsx' || ext === 'pptx') return ext
  return BY_TYPE[fileType(name)] ?? 'binary'
}

const ICON: Record<FileType, IconName> = {
  pdf: 'doc-text',
  word: 'doc-text',
  excel: 'sheet',
  ppt: 'slides',
  archive: 'archive',
  audio: 'speaker',
  image: 'image',
  video: 'video',
  md: 'doc-text',
  code: 'doc-code',
  text: 'doc-text',
  other: 'doc',
}
export const fileIconName = (name: string, mime?: string) => ICON[fileType(name, mime)]

export const baseName = (path: string) => path.split('/').pop() ?? path

const TYPE_WORD: Record<FileType, string> = {
  pdf: t('文档'),
  word: t('文档'),
  excel: t('表格'),
  ppt: t('演示文稿'),
  archive: t('压缩包'),
  audio: t('音频'),
  image: t('图片'),
  video: t('视频'),
  md: t('文档'),
  code: t('代码'),
  text: t('文本'),
  other: t('文件#item'),
}
/** Quick Look's kind line: the extension, then what it is ("PNG 图片"). */
function typeLabel(name: string) {
  const ext = name.includes('.') ? (name.split('.').pop() ?? '').toUpperCase() : ''
  const word = TYPE_WORD[fileType(name)]
  return ext ? `${ext} ${word}` : word
}

/** Below this the bar keeps the name, the view switch and download; the rest folds into 更多. */
const BAR_WIDE_PX = 520

/** A whole 2 MB file as line nodes is too heavy; the rest is a download away. */
const LINES_MAX = 5000
const TEXTUAL: ViewKind[] = ['md', 'html', 'text', 'unknown']

/** 自动换行: phones and narrow panels wrap unless the reader said otherwise; one choice for every file. */
const WRAP_KEY = 'gg.fv.wrap'
const storedWrap = () => {
  const v = localStorage.getItem(WRAP_KEY)
  return v === 'on' ? true : v === 'off' ? false : null
}

/** Below this many headings a document is short enough to scroll through. */
const OUTLINE_MIN = 3
interface Heading {
  id: string
  text: string
  level: number
}

const level = (line: string) => (/ERROR|FAIL/.test(line) ? 'error' : /WARN/.test(line) ? 'warn' : null)

/** Memoized: a file can hold up to 2 MB of text, split, highlighted and drawn line by line. */
/** One line's annotation: its commit (null = not committed yet), whether it starts a run, the run's band. */
interface BlameLine {
  hash: string
  shortHash: string
  label: string
  title: string
  first: boolean
  band: number
  age: number | null
}

/** Git blame per line: runs of lines from one commit, labelled on their first line, banded alternately. */
function blameLines(b: GitBlameDto): BlameLine[] {
  const commits = new Map(b.commits.map((c) => [c.hash, c]))
  const times = b.commits.map((c) => Date.parse(c.at)).sort((a, b) => a - b)
  const out: BlameLine[] = []
  b.ranges.forEach((r, band) => {
    const c = commits.get(r.commit)
    const label = c ? `${c.shortHash} ${c.author} ${ago(c.at)}` : t('未提交')
    const title = c
      ? `${c.subject}\n${c.author} <${c.email}> · ${fullTime(c.at)}\n${c.hash}`
      : t('尚未提交的改动')
    const at = c ? Date.parse(c.at) : 0
    const age = c ? (at - (times[0] ?? at)) / Math.max(1, (times.at(-1) ?? at) - (times[0] ?? at)) : null
    for (let i = 0; i < r.count; i++)
      out[r.start - 1 + i] = {
        hash: r.commit,
        shortHash: c?.shortHash ?? '',
        label,
        title,
        first: i === 0,
        band,
        age,
      }
  })
  return out
}

/** The work tree's changes against HEAD, marked beside the line numbers as in IDEA's editor; each rolls back alone. */
export interface FileChanges {
  marks: LineMark[]
  revert: (m: LineMark) => void
  showDiff: () => void
}

function markLabel(m: LineMark) {
  if (m.kind === 'deleted') return t('删除：{n} 行', { n: m.old.length })
  const lines = { range: m.to > m.from ? `${m.from}–${m.to}` : `${m.from}`, n: m.to - m.from + 1 }
  return m.kind === 'added' ? t('新增：第 {range} 行', lines) : t('修改：第 {range} 行', lines)
}

/**
 * A line's place in the change markers' column: the marker of the change starting there (a deletion past the last of
 * the `count` lines is drawn under it), which opens what the change replaced, to roll it back or see the diff.
 */
function ChangeMark({ mark, count, changes }: { mark?: LineMark; count: number; changes: FileChanges }) {
  if (!mark) return <span className="pv-line__mark" />
  const label = markLabel(mark)
  return (
    <span
      className="pv-line__mark"
      data-kind={mark.kind}
      data-end={mark.from > count || undefined}
      style={{ '--lines': mark.to - mark.from + 1 } as CSSProperties}
    >
      <Popover
        className="pv-mark"
        portal
        aria-label={label}
        trigger={<button type="button" className="pv-mark__bar" aria-label={label} title={label} />}
      >
        {(close) => (
          <div className="pv-change">
            {mark.old.length ? <pre className="pv-change__old">{mark.old.join('\n')}</pre> : null}
            <div className="pv-change__actions">
              <Button
                size="small"
                icon="undo"
                onClick={() => {
                  close()
                  changes.revert(mark)
                }}
              >
                {t('回滚')}
              </Button>
              <Button
                size="small"
                variant="plain"
                icon="doc-text"
                onClick={() => {
                  close()
                  changes.showDiff()
                }}
              >
                {t('显示差异')}
              </Button>
            </div>
          </div>
        )}
      </Popover>
    </span>
  )
}

const inRange = (r: LineRange | null | undefined, n: number) => !!r && n >= r.from && n <= r.to
const numberOf = (target: EventTarget) =>
  target instanceof Element && target.classList.contains('pv-line__n') ? Number(target.textContent) : 0
const pickTitle = t('复制带行号的引用，按住 Shift 选范围')

const Lines = memo(function Lines({
  text,
  colored,
  lang,
  line,
  picked,
  onPickLine,
  wrap,
  download,
  blame,
  onCommit,
  onPrevious,
  previousRevision,
  changes,
}: {
  text: string
  colored: boolean
  lang: Lang | null
  line?: LineRange
  /** Lines picked by their numbers: marked, not scrolled to. */
  picked?: LineRange | null
  onPickLine?: (n: number, extend: boolean) => void
  wrap: boolean
  /** Offered beside the note when the file is cut. */
  download?: ReactNode
  blame?: BlameLine[]
  onCommit?: (hash: string) => void
  onPrevious?: (revision: string) => void
  previousRevision?: (hash: string) => Promise<string | null>
  changes?: FileChanges
}) {
  const { count, shown, code } = useMemo(() => {
    const lines = text.replace(/\n$/, '').split('\n')
    const shown = lines.slice(0, LINES_MAX)
    return { count: lines.length, shown, code: shown.join('\n') }
  }, [text])
  // Each change by the line it starts on; a deletion at the end of the file goes under the last line.
  const marks = useMemo(
    () => new Map(changes?.marks.map((m) => [Math.min(m.from, count), m] as const)),
    [changes, count],
  )
  const tokens = useHighlight(code, lang)
  const first = useRef<HTMLDivElement>(null)
  const from = line?.from
  const to = line?.to
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new range scrolls again, the ref is read on purpose
  useEffect(() => {
    first.current?.scrollIntoView({ block: 'center' })
  }, [from, to])
  return (
    <>
      {count > shown.length ? (
        <div className="fv__note fv__note--cut">
          <span>{t('仅显示前 {max} 行，共 {n} 行，完整内容请下载', { max: LINES_MAX, n: count })}</span>
          {download}
        </div>
      ) : null}
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a pointer shortcut; keys have 复制路径 */}
      <div
        className="pv-lines"
        data-wrap={wrap || undefined}
        data-pick={onPickLine ? '' : undefined}
        onMouseDown={(e) => {
          // Shift-click picks a range of lines, not a text selection.
          if (onPickLine && e.shiftKey && numberOf(e.target)) e.preventDefault()
        }}
        onClick={(e) => {
          const n = onPickLine && numberOf(e.target)
          if (n) onPickLine(n, e.shiftKey)
        }}
      >
        {shown.map((l, i) => {
          const lv = colored ? level(l) : null
          const lineTokens = tokens?.[i]
          const hit = inRange(line, i + 1) || inRange(picked, i + 1)
          return (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
              key={i}
              ref={hit && i + 1 === from ? first : undefined}
              className={hit ? 'pv-line pv-line--hit' : 'pv-line'}
            >
              {blame ? (
                <BlameCell
                  b={blame[i]}
                  onCommit={onCommit}
                  onPrevious={onPrevious}
                  previousRevision={previousRevision}
                />
              ) : null}
              <span className="pv-line__n" title={onPickLine ? pickTitle : undefined}>
                {i + 1}
              </span>
              {changes ? <ChangeMark mark={marks.get(i + 1)} count={count} changes={changes} /> : null}
              <span className={lv ? `pv-line__t pv-line--${lv}` : 'pv-line__t'}>
                {lineTokens?.length ? <Tokens tokens={lineTokens} /> : l || ' '}
              </span>
            </div>
          )
        })}
      </div>
    </>
  )
})

function BlameCell({
  b,
  onCommit,
  onPrevious,
  previousRevision,
}: {
  b: BlameLine | undefined
  onCommit?: (hash: string) => void
  onPrevious?: (revision: string) => void
  previousRevision?: (hash: string) => Promise<string | null>
}) {
  const hash = b?.first ? b.hash : ''
  const [previous, setPrevious] = useState<{
    hash: string
    revision: string | null | undefined
    failed?: boolean
  }>()
  useEffect(() => {
    let live = true
    if (hash && previousRevision)
      previousRevision(hash).then(
        (revision) => live && setPrevious({ hash, revision }),
        () => live && setPrevious({ hash, revision: undefined, failed: true }),
      )
    return () => {
      live = false
    }
  }, [hash, previousRevision])
  if (!b) return <span className="pv-line__blame" />
  const parent = previous?.hash === b.hash ? previous.revision : undefined
  return (
    <span
      className="pv-line__blame"
      data-band={b.band % 2}
      data-mine={!b.hash || undefined}
      style={{ '--blame-age': b.age } as CSSProperties}
      title={b.title}
    >
      {b.first ? (
        b.hash ? (
          <>
            <button type="button" className="pv-blame__btn" onClick={() => onCommit?.(b.hash)}>
              {b.label}
            </button>
            <button
              type="button"
              className="pv-blame__previous"
              aria-label={t('注解上一修订：{hash}', { hash: b.shortHash })}
              title={
                previous?.failed
                  ? t('无法读取上一修订')
                  : parent === null
                    ? t('根提交没有上一修订')
                    : t('注解上一修订')
              }
              disabled={!parent || previous?.failed}
              onClick={() => parent && onPrevious?.(parent)}
            >
              <Icon name="arrow-up" size={11} />
            </button>
          </>
        ) : (
          b.label
        )
      ) : null}
    </span>
  )
}

/** Git for a bot's file: who changed each line (IDEA's Annotate) and the file's history. */
export interface FileGit {
  blame: () => Promise<GitBlameDto>
  previousRevision: (hash: string) => Promise<string | null>
  openRevision: (path: string, revision: string) => void
  onCommit: (hash: string) => void
  onHistory: () => void
}

/** What a browser that cannot decode the file (mkv, heic…) or is served it as a download shows instead. */
const MEDIA_FAILED: Partial<Record<ViewKind, string>> = {
  image: t('浏览器无法显示此图片，可下载查看'),
  video: t('浏览器无法播放此视频，可下载查看'),
  audio: t('浏览器无法播放此音频，可下载查看'),
}

function DownloadLink({ url, name }: { url: string; name: string }) {
  return (
    <a className="ui-btn ui-btn--small" href={url} download={name}>
      {t('下载')}
    </a>
  )
}

function Download({ url, name, message }: { url?: string; name: string; message: string }) {
  return (
    <div className="fv__none">
      <span>{message}</span>
      {url ? <DownloadLink url={url} name={name} /> : null}
    </div>
  )
}

interface BarAction {
  key: string
  label: string
  icon: IconName
  run: () => void
  pressed?: boolean
  busy?: boolean
}

export interface FileViewerProps {
  name: string
  /** Copied by 复制路径; relative to the workspace root. */
  path: string
  /** The bytes: media source and download link; absent for a version read from git (text only). */
  url?: string
  kind: ViewKind
  /** Text content for the textual kinds; must be stable across renders. */
  read: () => Promise<TextRead>
  /** Bytes, when the caller knows them; a text read's own count wins, being fresher. */
  size?: number
  /** Extra facts shown under the content (attachments). */
  details?: [string, string][]
  /** Lines to highlight and scroll to; a line range only means something in the source view. */
  line?: LineRange
  onOpenTab?: () => void
  onCite?: () => void
  /** A bot's file in a repo: annotate and history in the bar. */
  git?: FileGit
  /** Shows the annotations, on opening and anew whenever it changes (IDEA's Annotate from elsewhere). */
  annotate?: number
  /** Reads the text again in place whenever it changes (the work tree did). */
  stamp?: string
  changes?: FileChanges
  /** Where a markdown file's relative images and links lead; must be stable across renders. */
  links?: Omit<MdDoc, 'path'>
  /** The other files of its folder, paged with the bar's buttons and ←/→. */
  nav?: FileNav | null
  /** Not in any workspace yet (a file picked in the composer): no path to copy or cite lines by. */
  local?: boolean
}

/** One file by type (design §4.6): shared by the files tab, file tabs and attachments. */
export function FileViewer({
  name,
  path,
  url,
  kind,
  read,
  size,
  details,
  line,
  onOpenTab,
  onCite,
  git,
  annotate: annotateAsked,
  stamp,
  changes,
  links,
  nav,
  local,
}: FileViewerProps) {
  const root = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const wide = useWide(bar, BAR_WIDE_PX)
  const [enter] = useState(() => enteringOf(path))
  const title = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    // The pager that was pressed went with the file paged from; the new name tells a screen reader where it is now.
    if (enter) title.current?.focus({ preventScroll: true })
    clearEntering()
  }, [enter])
  const navRef = useRef(nav)
  navRef.current = nav
  const paged = !!nav
  useEffect(() => {
    if (!paged) return
    let held: Element | null = null
    const onPress = (e: PointerEvent) => {
      held = scrollerAt(e.target)
    }
    const onKey = (e: KeyboardEvent) => {
      const n = navRef.current
      if (!n || !root.current || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
        return
      const to = e.key === 'ArrowLeft' ? n.prev : e.key === 'ArrowRight' ? n.next : null
      if (!to || !arrowsFree(root.current, e.target, held)) return
      e.preventDefault()
      n.go(to)
    }
    document.addEventListener('pointerdown', onPress)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPress)
      document.removeEventListener('keydown', onKey)
    }
  }, [paged])
  const [picked, setPicked] = useState<LineRange | null>(null)
  const anchor = useRef(0)
  const pickLine = useCallback(
    (n: number, extend: boolean) => {
      const from = extend && anchor.current ? anchor.current : n
      if (!extend) anchor.current = n
      const r = { from: Math.min(from, n), to: Math.max(from, n) }
      setPicked(r)
      const ref = `${path}:${r.from === r.to ? r.from : `${r.from}-${r.to}`}`
      copyWithToast(ref, t('已复制 {ref}', { ref }))
    },
    [path],
  )
  const textual = TEXTUAL.includes(kind)
  const [annotate, setAnnotate] = useState<{ lines: BlameLine[] | null; error: string | null } | null>(null)
  const previousRevisions = useRef<{
    git: FileGit | undefined
    requests: Map<string, Promise<string | null>>
  }>({
    git: undefined,
    requests: new Map(),
  })
  if (previousRevisions.current.git !== git) previousRevisions.current = { git, requests: new Map() }
  const previousRevision = useCallback(
    (hash: string) => {
      if (!git) return Promise.resolve(null)
      let request = previousRevisions.current.requests.get(hash)
      if (!request) {
        request = git.previousRevision(hash)
        previousRevisions.current.requests.set(hash, request)
      }
      return request
    },
    [git],
  )
  const showAnnotations = (g: FileGit) => {
    setAnnotate({ lines: null, error: null })
    g.blame().then(
      (b) => setAnnotate((a) => a && { lines: blameLines(b), error: null }),
      (e: unknown) => setAnnotate((a) => a && { lines: null, error: errorText(e) }),
    )
  }
  const toggleAnnotate = () => {
    if (annotate || !git) return setAnnotate(null)
    showAnnotations(git)
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new request shows them, even after they were hidden
  useEffect(() => {
    if (annotateAsked && git) showAnnotations(git)
  }, [annotateAsked, git])
  // Kept per read: a new stamp keeps the text shown until the fresh one arrives, another file starts empty.
  const [got, setGot] = useState<{
    read: FileViewerProps['read']
    text: TextRead | null
    error: string | null
  }>()
  const [attempt, setAttempt] = useState(0)
  const [md, setMd] = useState<'preview' | 'source'>(line || annotateAsked ? 'source' : 'preview')
  const [wrapPref, setWrapPref] = useState(storedWrap)
  const wrap = wrapPref ?? !wide
  const toggleWrap = () => {
    localStorage.setItem(WRAP_KEY, wrap ? 'off' : 'on')
    setWrapPref(!wrap)
  }
  const [fit, setFit] = useState<'fit' | 'actual'>('fit')
  const [dim, setDim] = useState<string | null>(null)
  // An SVG often has only a viewBox: no size of its own (browsers report 300×150), so it is drawn to the panel.
  const vector = kind === 'image' && /\.svg$/i.test(name)
  const [zoom, setZoom] = useState(false)
  // Keyed by the source so another file starts fresh.
  const [failed, setFailed] = useState<string>()
  const fail = () => setFailed(url)

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt re-runs the read for 重试, a new stamp reads anew
  useEffect(() => {
    if (!textual) return
    let live = true
    read().then(
      (r) => live && setGot({ read, text: r, error: null }),
      (e: unknown) =>
        live && setGot({ read, text: null, error: e instanceof Error ? e.message : t('读取失败') }),
    )
    return () => {
      live = false
    }
  }, [textual, read, attempt, stamp])
  const mine = got?.read === read
  const text = mine ? got.text : null
  const error = mine ? got.error : null

  // Kept stable: Lines is memoized, a fresh node would redraw every line on each render.
  const cutDownload = useMemo(() => (url ? <DownloadLink url={url} name={name} /> : undefined), [url, name])
  const doc = useMemo(() => (links ? { path, ...links } : undefined), [path, links])
  const mdBox = useRef<HTMLDivElement>(null)
  const [outline, setOutline] = useState<Heading[]>([])
  const mdShown = kind === 'md' && md === 'preview' ? text?.text : undefined
  // Read from the drawn headings, so the ids are the ones Markdown gave them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: redrawn markdown is read anew
  useLayoutEffect(() => {
    const hs = mdBox.current?.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id]') ?? []
    setOutline([...hs].map((h) => ({ id: h.id, text: h.textContent ?? '', level: Number(h.tagName[1]) })))
  }, [mdShown])
  const copy = () => copyWithToast(path, t('已复制路径'))
  const copyText = () => text?.text != null && copyWithToast(text.text, t('已复制全文'))

  // Known for a PDF from its HEAD when nothing else told it (a path opened from chat).
  const [headSize, setHeadSize] = useState<{ url?: string; size: number }>()
  const onHeadSize = useCallback((n: number) => setHeadSize({ url, size: n }), [url])
  const shownSize = text?.size ?? size ?? (headSize?.url === url ? headSize?.size : undefined)
  const shownDim = vector ? null : dim
  const meta = [typeLabel(name), shownSize == null ? null : fmtSize(shownSize), shownDim]
    .filter(Boolean)
    .join(' · ')

  const body = (() => {
    const failedText = url && failed === url ? MEDIA_FAILED[kind] : undefined
    if (failedText) return <Download url={url} name={name} message={failedText} />
    switch (kind) {
      case 'image':
        return (
          <div className="fv__media fv__media--checker">
            <button
              type="button"
              className={cx('fv-img-open', vector && 'fv-img-open--svg')}
              aria-label={t('全屏查看 {name}', { name })}
              title={t('全屏查看')}
              onClick={() => setZoom(true)}
            >
              <img
                className={cx('fv-img', fit === 'fit' && 'fv-img--fit', vector && 'fv-img--svg')}
                data-loaded={dim ? '' : undefined}
                src={url}
                alt={name}
                onLoad={(e) => setDim(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)}
                onError={fail}
              />
            </button>
          </div>
        )
      case 'video':
        return (
          <div className="fv__media fv__media--video">
            {url && (
              <VideoPlayer
                key={url}
                src={url}
                label={name}
                onLoadedMetadata={(v) => setDim(`${v.videoWidth}×${v.videoHeight}`)}
                onError={fail}
              />
            )}
          </div>
        )
      case 'audio':
        return (
          <div className="fv__audio">
            <FileIcon name={name} size={64} />
            <span className="fv__audio-name">{name}</span>
            {url && <VoiceNote size="lg" className="fv__audio-note" src={url} seed={name} onError={fail} />}
          </div>
        )
      case 'pdf':
      case 'docx':
      case 'xlsx':
      case 'pptx': {
        const dl = (message: string) => <Download url={url} name={name} message={message} />
        if (!url) return dl(t('历史版本暂不支持预览此文件'))
        if (kind === 'pdf') return <PdfView url={url} name={name} meta={meta} onSize={onHeadSize} />
        return <OfficeView kind={kind} url={url} name={name} download={dl} />
      }
      case 'binary':
        return <Download url={url} name={name} message={t('该类型暂不支持预览，可下载查看')} />
    }
    if (error)
      return (
        <EmptyState
          compact
          icon="warning"
          title={t('无法读取文件')}
          description={error}
          action={
            <Button
              onClick={() => {
                setGot(undefined)
                setAttempt((n) => n + 1)
              }}
            >
              {t('重试')}
            </Button>
          }
        />
      )
    if (!text)
      return (
        <div className="fv__state">
          <Spinner />
        </div>
      )
    if (text.text === null)
      return (
        <Download
          url={url}
          name={name}
          message={
            text.binary
              ? t('二进制文件（{size}），无法预览，可下载查看', { size: fmtSize(text.size) })
              : t('文件过大（{size}，超过 {max}），可下载查看', {
                  size: fmtSize(text.size),
                  max: fmtSize(FILE_TEXT_MAX_BYTES),
                })
          }
        />
      )
    if (kind === 'md' && md === 'preview')
      return (
        <div ref={mdBox} className="fv__md">
          <Markdown text={text.text} doc={doc} />
        </div>
      )
    return (
      <>
        {annotate?.error ? (
          <div className="fv__note fv__note--cut">
            <span>{t('无法读取注解：{error}', { error: annotate.error })}</span>
            {git ? (
              <Button size="small" onClick={() => showAnnotations(git)}>
                {t('重试')}
              </Button>
            ) : null}
          </div>
        ) : null}
        <Lines
          text={text.text}
          colored={fileType(name) === 'text'}
          lang={langOf(name)}
          line={line}
          picked={picked}
          onPickLine={local ? undefined : pickLine}
          wrap={wrap}
          download={cutDownload}
          blame={annotate?.lines ?? undefined}
          onCommit={git?.onCommit}
          onPrevious={git ? (revision) => git.openRevision(path, revision) : undefined}
          previousRevision={git ? previousRevision : undefined}
          changes={changes}
        />
      </>
    )
  })()
  const source = textual && text?.text != null && !(kind === 'md' && md === 'preview')

  const actions: BarAction[] = [
    ...(source
      ? [
          {
            key: 'wrap',
            label: t('自动换行'),
            icon: 'arrow-turn-down-right' as const,
            run: toggleWrap,
            pressed: wrap,
          },
        ]
      : []),
    ...(text?.text != null
      ? [{ key: 'copyText', label: t('复制全文'), icon: 'copy' as const, run: copyText }]
      : []),
    ...(git && source
      ? [
          {
            key: 'annotate',
            label: t('注解（Git Blame）'),
            icon: 'person' as const,
            run: toggleAnnotate,
            pressed: !!annotate,
            busy: !!annotate && !annotate.lines && !annotate.error,
          },
        ]
      : []),
    ...(git ? [{ key: 'history', label: t('显示历史'), icon: 'clock' as const, run: git.onHistory }] : []),
    ...(local ? [] : [{ key: 'copy', label: t('复制路径'), icon: 'link' as const, run: copy }]),
    ...(onOpenTab
      ? [{ key: 'tab', label: t('在新标签页打开'), icon: 'external' as const, run: onOpenTab }]
      : []),
    ...(onCite ? [{ key: 'cite', label: t('在聊天中引用'), icon: 'at' as const, run: onCite }] : []),
  ]
  const menu: MenuItem[] = [
    ...(kind === 'image'
      ? [
          { label: t('原始大小（1:1）'), value: 'actual', checked: fit === 'actual' },
          { separator: true as const },
        ]
      : []),
    ...actions.map((a) => ({
      label: a.label,
      value: a.key,
      icon: a.icon,
      ...(a.pressed === undefined ? {} : { checked: a.pressed }),
    })),
  ]
  const rows =
    details && shownDim
      ? [...details, [kind === 'video' ? t('分辨率') : t('尺寸'), shownDim] as [string, string]]
      : details
  return (
    <div ref={root} className="fv">
      <div ref={bar} className="fv__bar">
        {nav && wide ? (
          <div className="fv-nav">
            <NavButton nav={nav} dir="prev" />
            <NavButton nav={nav} dir="next" />
          </div>
        ) : null}
        <FileIcon name={name} size={24} />
        <div className="fv__title">
          <span ref={title} className="fv__name" title={path} tabIndex={-1}>
            {name}
          </span>
          <span className="fv__meta">{meta}</span>
        </div>
        <span className="spacer" />
        {kind === 'md' && text?.text != null && !wide ? (
          // Two tabs would take a third of a phone's bar from the name; one toggle says the same.
          <Button
            size="small"
            variant="plain"
            icon="doc-code"
            aria-label={t('源码')}
            aria-pressed={md === 'source'}
            title={t('源码')}
            onClick={() => setMd(md === 'source' ? 'preview' : 'source')}
          />
        ) : null}
        {kind === 'md' && text?.text != null && wide ? (
          <Tabs
            size="sm"
            value={md}
            onChange={setMd}
            items={[
              { value: 'preview', label: t('预览') },
              { value: 'source', label: t('源码') },
            ]}
          />
        ) : null}
        {mdShown != null && outline.length >= OUTLINE_MIN ? (
          <Popover
            portal
            placement="bottom-end"
            aria-label={t('大纲')}
            trigger={
              <Button size="small" variant="plain" icon="list" aria-label={t('大纲')} title={t('大纲')} />
            }
          >
            {(close) => (
              <nav className="fv-outline" aria-label={t('大纲')}>
                {outline.map((h, i) => (
                  <button
                    // biome-ignore lint/suspicious/noArrayIndexKey: headings are positional
                    key={i}
                    type="button"
                    className="fv-outline__item"
                    data-level={h.level}
                    onClick={() => {
                      close()
                      jumpTo(mdBox.current, h.id)
                    }}
                  >
                    {h.text}
                  </button>
                ))}
              </nav>
            )}
          </Popover>
        ) : null}
        {kind === 'image' && wide ? (
          <SegmentedControl
            size="small"
            aria-label={t('显示尺寸')}
            value={fit}
            onChange={setFit}
            items={[
              { value: 'fit', label: t('适应') },
              { value: 'actual', label: '1:1' },
            ]}
          />
        ) : null}
        {wide
          ? actions.map((a) => (
              <Button
                key={a.key}
                size="small"
                variant="plain"
                icon={a.icon}
                aria-label={a.label}
                aria-pressed={a.pressed}
                title={a.label}
                onClick={a.run}
              >
                {a.busy ? <Spinner size={12} /> : null}
              </Button>
            ))
          : null}
        {kind === 'pdf' && url ? (
          // Phones' frames show only a PDF's first page; the browser's own viewer pages through it.
          <a
            className="ui-btn ui-btn--small ui-btn--plain ui-btn--icon"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t('在浏览器中打开')}
            title={t('在浏览器中打开')}
          >
            <Icon name="globe" size={14} />
          </a>
        ) : null}
        {url ? (
          <a
            className="ui-btn ui-btn--small ui-btn--plain ui-btn--icon"
            href={url}
            download={name}
            aria-label={t('下载')}
            title={t('下载')}
          >
            <Icon name="download" size={14} />
          </a>
        ) : null}
        {wide ? null : (
          <MenuButton
            className="ui-btn ui-btn--small ui-btn--plain ui-btn--icon"
            aria-label={t('更多')}
            title={t('更多')}
            align="end"
            items={menu}
            onSelect={(v) =>
              v === 'actual'
                ? setFit(fit === 'fit' ? 'actual' : 'fit')
                : actions.find((a) => a.key === v)?.run()
            }
          >
            <Icon name="more" size={14} />
          </MenuButton>
        )}
      </div>
      <div className="fv__body" data-enter={enter}>
        {body}
        {rows ? (
          <GroupBox>
            {rows.map(([k, v]) => (
              <GroupRow key={k} label={k}>
                <span className="fv__val">{v}</span>
              </GroupRow>
            ))}
          </GroupBox>
        ) : null}
      </div>
      {nav && !wide ? (
        <nav className="fv-pager" aria-label={t('同目录文件')}>
          <NavButton nav={nav} dir="prev" text />
          <span className="fv-pager__at">{`${nav.index + 1} / ${nav.total}`}</span>
          <NavButton nav={nav} dir="next" text />
        </nav>
      ) : null}
      {zoom && url ? (
        <Lightbox
          src={url}
          alt={name}
          origin={() => root.current?.querySelector('.fv-img')}
          onClose={() => setZoom(false)}
          actions={
            <a className="ui-btn ui-btn--small" href={url} download={name}>
              {t('下载')}
            </a>
          }
        />
      ) : null}
    </div>
  )
}

const NAV = {
  prev: { icon: 'chevron-left', label: t('上一个文件'), text: t('上一个'), key: '←' },
  next: { icon: 'chevron-right', label: t('下一个文件'), text: t('下一个'), key: '→' },
} as const

/** 上一个/下一个: an icon in a wide bar, labelled in a phone's bottom bar. */
function NavButton({ nav, dir, text }: { nav: FileNav; dir: 'prev' | 'next'; text?: boolean }) {
  const to = nav[dir]
  const d = NAV[dir]
  return (
    <Button
      size="small"
      variant="plain"
      icon={text && dir === 'next' ? undefined : d.icon}
      aria-label={d.label}
      title={
        to
          ? dir === 'prev'
            ? t('上一个：{name}（←）', { name: baseName(to) })
            : t('下一个：{name}（→）', { name: baseName(to) })
          : d.label
      }
      disabled={!to}
      onClick={() => to && nav.go(to)}
    >
      {text ? (
        dir === 'next' ? (
          <>
            {d.text}
            <Icon name={d.icon} size={14} />
          </>
        ) : (
          d.text
        )
      ) : undefined}
    </Button>
  )
}

/**
 * A file of a bot's workspace in the current group, read through the files routes; `rev` (a branch or commit)
 * reads that version through the git routes, which serve text only.
 */
export function BotFileViewer({
  botId,
  path,
  line,
  rev,
  annotate,
  size,
  onOpenTab,
  nav,
}: {
  botId: string
  path: string
  line?: LineRange
  rev?: string | null
  annotate?: number
  /** Known from the tree listing; the text read reports its own. */
  size?: number
  onOpenTab?: () => void
  nav?: FileNav | null
}) {
  const groupId = useWorkbench((s) => s.groupId) ?? ''
  const status = useWorkspace((s) => s.botStates[groupId]?.[botId]?.git ?? null)
  const stamp = useGitStamp(groupId, botId)
  const base = `/groups/${groupId}/bots/${botId}`
  const kind = viewKind(path)
  // The repo holding the file: the deepest sub-repo it sits in, else the root (when that is one).
  const sub = status?.repos
    .filter((r) => r.kind !== 'extra' && path.startsWith(`${r.path}/`))
    .sort((a, b) => b.path.length - a.path.length)[0]
  const inRepo = !!status && (!!sub || status.branch != null || status.head != null)
  const repo = sub?.path ?? null
  const rel = sub ? path.slice(sub.path.length + 1) : path
  const query = `?path=${encodeURIComponent(path)}`
  // A version is read from the repo holding the file.
  const text = rev ? gitUrls.text(gitBase(groupId, botId), rev, rel, repo) : `${base}/files/text${query}`
  const read = useCallback(() => api.get<FileTextDto>(text), [text])
  const git = useMemo<FileGit | undefined>(() => {
    if (!inRepo) return undefined
    const target = { groupId, botId, repo }
    return {
      blame: () => api.get<GitBlameDto>(gitUrls.blame(gitBase(groupId, botId), rel, rev ?? null, repo)),
      previousRevision: (hash) =>
        api
          .get<GitShowDto>(gitUrls.show(gitBase(groupId, botId), hash, repo))
          .then((d) => d.commit.parents[0] ?? null),
      openRevision: (file, revision) => gitCommands(target).openVersion(file, revision, true),
      // In the file's own history: the repo's log keeps its filters and selection.
      onCommit: (hash) => gitCommands(target).openLog({ path: rel, commit: hash, ref: rev ?? null }),
      onHistory: () => gitCommands(target).openLog({ path: rel, ref: rev ?? null }),
    }
  }, [inRepo, groupId, botId, repo, rel, rev])
  // The work tree's file against HEAD, with git's three lines of context: a change's patch needs them to roll back.
  const work = !rev && inRepo && TEXTUAL.includes(kind)
  const diff = useGitDiff(
    work ? `${gitUrls.diff(gitBase(groupId, botId), 'HEAD', null, rel, repo)}&context=3` : null,
    stamp,
  )
  const changes = useMemo<FileChanges | undefined>(() => {
    const file = diff?.files[0]
    // A file new to git has nothing to roll back to; a cut patch may end inside a change.
    if (!file || diff.truncated || file.status !== 'modified' || file.binary) return undefined
    const target = { groupId, botId, repo }
    return {
      marks: lineMarks(file),
      revert: (m) => void revertChange(target, rel, m.patch),
      showDiff: () => gitCommands(target).openChange(rel),
    }
  }, [diff, groupId, botId, repo, rel])
  // Relative images come from the work tree even in an old version: the git routes serve text only.
  const links = useMemo<FileViewerProps['links']>(
    () => ({
      raw: (p) => `/api/groups/${groupId}/bots/${botId}/files/raw?path=${encodeURIComponent(p)}`,
      open: (p) =>
        openTab(
          p.endsWith('/')
            ? { kind: 'files', botId, dir: p.slice(0, -1), selected: null }
            : { kind: 'file', source: { botId, path: p } },
        ),
    }),
    [groupId, botId],
  )
  return (
    <FileViewer
      name={baseName(path)}
      path={path}
      links={links}
      url={rev ? undefined : `/api${base}/files/raw${query}`}
      kind={rev && !TEXTUAL.includes(kind) ? 'unknown' : kind}
      read={read}
      size={size}
      line={line}
      onOpenTab={onOpenTab}
      onCite={() => citeInChat(groupId, `@${path}`)}
      git={git}
      annotate={annotate}
      stamp={rev ? undefined : stamp}
      changes={changes}
      nav={nav}
    />
  )
}
