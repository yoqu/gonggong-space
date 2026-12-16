import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
} from 'react'
import { t } from '../i18n'
import { cx } from '../lib/cx'
import { AppFrame } from '../ui'
import { useEscape } from '../ui/overlay'
import { FloatingChat, ShowFloatingChat } from './floatingChat'
import { MOBILE_MAX, RAIL_MIN, useViewportBelow, useViewportWidth } from './viewport'
import { useWorkbench, type WorkbenchMode } from './workbench'
import './dock.css'

/** Rail open state: defaults to open on wide screens and resets whenever the 1100px breakpoint is crossed. */
export function useRailOpen() {
  const narrow = useViewportBelow(RAIL_MIN)
  const [open, setOpen] = useState(!narrow)
  const [wasNarrow, setWasNarrow] = useState(narrow)
  if (narrow !== wasNarrow) {
    setWasNarrow(narrow)
    setOpen(!narrow)
  }
  return [open, setOpen] as const
}

export type RailKind = 'run' | 'info' | 'thread'

const RAIL_DEFAULT: Record<RailKind, number> = { run: 320, info: 320, thread: 400 }
const RAIL_MIN_WIDTH = 280
const RAIL_MAX_SHARE = 0.6
const CHAT_DEFAULT = 380
const CHAT_MIN = 320
const CHAT_MAX = 560
const STEP = 16
/** The workbench is never squeezed under this by a docked rail; the rail takes the chat's place instead. */
const BENCH_MIN = 400
// Laid-out widths (separators included) of the columns left of the content, so the dock is decided in the
// same render instead of a frame later from a ResizeObserver.
const NAV_WIDTH = 77
const SIDEBAR_WIDTH = 281
const STRIP_WIDTH = 57
const CHAT_STRIP_WIDTH = 40

const storedWidth = (key: string, fallback: number) => {
  try {
    return Number(localStorage.getItem(key)) || fallback
  } catch {
    return fallback
  }
}

/**
 * A column width dragged or arrowed on its splitter and kept in this browser under `key`.
 * `grow` is the pointer direction that widens it: -1 for a right-hand rail, 1 for a column left of the splitter.
 * During drag, updates `cssVar` directly on `containerRef` to avoid re-rendering the chat tree per frame.
 */
function useSplitWidth(
  key: string,
  fallback: number,
  min: number,
  max: number,
  grow: 1 | -1,
  containerRef: RefObject<HTMLDivElement | null>,
  cssVar: string,
) {
  const [widths, setWidths] = useState<Record<string, number>>({})
  const clamp = (w: number) => Math.round(Math.min(Math.max(w, min), max))
  const width = clamp(widths[key] ?? storedWidth(key, fallback))
  const show = (w: number) => {
    const next = clamp(w)
    setWidths((all) => ({ ...all, [key]: next }))
    return next
  }
  const store = (w: number) => {
    try {
      localStorage.setItem(key, String(w))
    } catch {
      // storage unavailable (private mode): the width lasts for this page only
    }
  }
  const set = (w: number) => store(show(w))
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    e.preventDefault()
    const handle = e.currentTarget
    // Keeps the move events coming while the pointer crosses the workbench's iframes.
    handle.setPointerCapture?.(e.pointerId)
    const from = e.clientX
    const start = width
    let latest = width
    let frame = 0
    const container = containerRef.current
    document.documentElement.dataset.resizing = ''
    if (container) container.dataset.resizing = ''
    const apply = (w: number) => {
      container?.style.setProperty(cssVar, `${w}px`)
      handle.setAttribute('aria-valuenow', String(w))
    }
    // Mutate only the CSS variable once per frame so heavy chat/workbench subtrees never re-render while dragging.
    const move = (ev: globalThis.PointerEvent) => {
      latest = clamp(start + grow * (ev.clientX - from))
      frame ||= requestAnimationFrame(() => {
        frame = 0
        apply(latest)
      })
    }
    const up = () => {
      cancelAnimationFrame(frame)
      delete document.documentElement.dataset.resizing
      if (container) delete container.dataset.resizing
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      apply(latest)
      store(show(latest))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!dir) return
    e.preventDefault()
    set(width + grow * dir * STEP)
  }
  return { width, min, onPointerDown, onKeyDown }
}

/** The workbench mode as laid out: 分栏 has no room for the full list under 1100px. */
export function useBenchMode(): WorkbenchMode {
  const mode = useWorkbench((s) => s.mode)
  const narrow = useViewportBelow(RAIL_MIN)
  return mode === 'split' && narrow ? 'focus' : mode
}

function Splitter({
  label,
  resize,
  className,
}: {
  label: string
  resize: ReturnType<typeof useSplitWidth>
  className: string
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot be focused and dragged; this is the ARIA window splitter pattern
    <div
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuenow={resize.width}
      aria-valuemin={resize.min}
      tabIndex={0}
      className={className}
      onPointerDown={resize.onPointerDown}
      onKeyDown={resize.onKeyDown}
    />
  )
}

export function ChatLayout({
  sidebar,
  sidebarCollapsed = false,
  strip,
  children,
  chatStrip,
  nav,
  rail,
  railOpen = false,
  railKind = 'run',
  railReplace = false,
  workbench,
  mobileView,
  sidebarLabel = t('会话列表'),
}: {
  /** Null on full-width pages: no sidebar column at all. */
  sidebar: ReactNode
  /** Collapses the conversation sidebar on desktop so the content area takes the full width. */
  sidebarCollapsed?: boolean
  /** The sidebar's landmark name: the conversation list, or the machine panel in its place. */
  sidebarLabel?: string
  /** The conversation list folded to icons, shown in the workbench's 专注 mode. */
  strip?: ReactNode
  children: ReactNode
  /** Contents of the 40px bar the chat collapses to in the workbench's 全屏 mode. */
  chatStrip?: ReactNode
  /** App NavRail: a left column on wide windows, a bottom tab bar under the conversation list on phones. */
  nav?: (orientation: 'vertical' | 'horizontal') => ReactNode
  rail?: ReactNode
  railOpen?: boolean
  railKind?: RailKind
  /** A thread rail takes the chat's place instead of sitting beside it; it always does under 1100px. */
  railReplace?: boolean
  /** The workbench column right of the chat; on phones a full-screen page over the chat. */
  workbench?: ReactNode
  /** Under 768px only one column is shown. */
  mobileView: 'list' | 'chat'
}) {
  const frameRef = useRef<HTMLDivElement>(null)
  const width = useViewportWidth()
  const mobile = width < MOBILE_MAX
  const sidebarHidden = !mobile && sidebarCollapsed
  const bench = !mobile && !!workbench
  const phoneBench = mobile && mobileView === 'chat' && !!workbench
  const stored = useBenchMode()
  const railBody = rail && railOpen ? rail : null
  const docked = bench && !!railBody
  // A thread never covers the chat: short of room for both it takes the chat's place, as it does when asked to.
  const replaces = !mobile && !!railBody && railKind === 'thread' && (railReplace || width < RAIL_MIN)
  // Width right of the nav and the conversation list (or its icon strip): chat, docked rail and workbench share it.
  const roomIn = (m: WorkbenchMode) =>
    width -
    (nav ? NAV_WIDTH : 0) -
    (!sidebarHidden && sidebar != null && m === 'split' ? SIDEBAR_WIDTH : 0) -
    (!sidebarHidden && sidebar != null && strip && m === 'focus' ? STRIP_WIDTH : 0)
  const chatKey = (m: WorkbenchMode) => `gonggong.chatWidth.${m === 'split' ? 'split' : 'focus'}`
  const clampTo = (w: number, min: number, max: number) => Math.round(Math.min(Math.max(w, min), max))
  const railNeed = clampTo(
    storedWidth(`gonggong.railWidth.${railKind}`, RAIL_DEFAULT[railKind]),
    RAIL_MIN_WIDTH,
    width * RAIL_MAX_SHARE,
  )
  const fits = (m: WorkbenchMode) =>
    roomIn(m) - (clampTo(storedWidth(chatKey(m), CHAT_DEFAULT), CHAT_MIN, CHAT_MAX) + 1) - railNeed >=
    BENCH_MIN
  // A docked rail that would squeeze the chat away first folds the list to its icon strip; the stored mode is kept.
  const mode: WorkbenchMode =
    !sidebarHidden && docked && stored === 'split' && strip && !fits('split') && fits('focus')
      ? 'focus'
      : stored
  const full = bench && mode === 'full'
  const room = roomIn(mode)
  const resize = useSplitWidth(
    `gonggong.railWidth.${railKind}`,
    RAIL_DEFAULT[railKind],
    RAIL_MIN_WIDTH,
    docked
      ? Math.max(
          RAIL_MIN_WIDTH,
          Math.min(width * RAIL_MAX_SHARE, room - (full ? CHAT_STRIP_WIDTH : 0) - BENCH_MIN),
        )
      : width * RAIL_MAX_SHARE,
    -1,
    frameRef,
    '--rail-width',
  )
  const chat = useSplitWidth(chatKey(mode), CHAT_DEFAULT, CHAT_MIN, CHAT_MAX, 1, frameRef, '--chat-width')
  const [over, setOver] = useState(false)
  if (over && !full) setOver(false)
  useEscape(() => {
    const wb = useWorkbench.getState()
    if (over) setOver(false)
    else wb.setMode(wb.previous)
  }, full)
  const list =
    sidebar == null ? null : (
      <nav
        aria-label={sidebarLabel}
        className="chat__sidebar"
        hidden={sidebarHidden || (bench && mode !== 'split') || (mobile && mobileView !== 'list')}
      >
        {sidebar}
      </nav>
    )
  const railTakesChat = docked && !full && (replaces || room - (chat.width + 1) - resize.width < BENCH_MIN)
  // 全屏 hides the chat but floats its composer over the workbench: one composer, draft and selection kept.
  const floating = full && !over && !phoneBench
  // Short of room the rail opens in the chat's column, at its width, so the workbench keeps its place; in 全屏 it
  // hides with the chat so it never covers the fullscreen workbench until the user expands the chat overlay.
  const dock = (
    <aside
      aria-label={t('侧栏')}
      className={cx('chat__dock', railTakesChat && 'chat__dock--in-chat', full && 'chat__dock--over')}
      data-chat-over={full && over ? '' : undefined}
      hidden={full && !over}
    >
      {railTakesChat ? null : (
        <Splitter label={t('调整侧栏宽度')} resize={resize} className="chat__rail-handle" />
      )}
      {railBody}
    </aside>
  )
  const splitVars = {
    '--rail-width': `${resize.width}px`,
    '--chat-width': `${chat.width}px`,
  } as CSSProperties
  return (
    <AppFrame
      ref={frameRef}
      style={splitVars}
      className={cx(
        'chat',
        mobile && `chat--${mobileView}`,
        bench && `chat--bench chat--${mode}`,
        sidebarHidden && 'chat--sidebar-collapsed',
        replaces && !bench && 'chat--rail-replace',
      )}
      rail={mobile ? undefined : nav?.('vertical')}
      sidebar={
        list ? (
          <>
            {list}
            {!sidebarHidden && bench && mode === 'focus' ? strip : null}
            {mobile && mobileView === 'list' ? nav?.('horizontal') : null}
          </>
        ) : undefined
      }
      inspector={
        // On phones the workbench is the top page: a thread it was opened from waits under it, mounted in its host.
        railBody && !bench && !phoneBench ? (
          <>
            {mobile || replaces ? null : (
              <Splitter label={t('调整侧栏宽度')} resize={resize} className="chat__rail-handle" />
            )}
            {railBody}
          </>
        ) : undefined
      }
      inspectorProps={{
        'aria-label': t('侧栏'),
        className: cx('chat__rail', mobile && 'chat__rail--overlay', replaces && 'chat__rail--replace'),
      }}
    >
      {full ? (
        <button
          type="button"
          className="chat__strip"
          aria-label={over ? t('收起聊天') : t('展开聊天')}
          aria-expanded={over}
          onClick={() => setOver(!over)}
        >
          {over ? null : chatStrip}
        </button>
      ) : null}
      {!mobile || mobileView === 'chat' ? (
        <main
          id="main"
          className={cx(
            'chat__center',
            bench && 'chat__center--narrow',
            over && 'chat__center--over',
            floating && 'chat__center--float',
          )}
          // Kept mounted under the phone workbench so the draft and scroll survive 返回聊天.
          hidden={phoneBench || railTakesChat || (replaces && !bench)}
        >
          <FloatingChat.Provider value={floating}>
            <ShowFloatingChat.Provider value={floating ? () => setOver(true) : null}>
              {children}
            </ShowFloatingChat.Provider>
          </FloatingChat.Provider>
        </main>
      ) : null}
      {railTakesChat ? dock : null}
      {bench && !full ? <Splitter label={t('调整聊天栏宽度')} resize={chat} className="chat__split" /> : null}
      {docked && !railTakesChat ? dock : null}
      {bench || phoneBench ? workbench : null}
    </AppFrame>
  )
}
