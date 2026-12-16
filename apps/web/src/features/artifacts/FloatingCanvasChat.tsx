import { type AnimationEvent, type PointerEvent, useCallback, useRef, useState } from 'react'
import { t } from '../../i18n'
import { cx } from '../../lib/cx'
import { Icon, type PresenceState } from '../../ui'
import { CanvasChat } from './CanvasChat'
import { CommandLog } from './CommandLog'

const FLOAT_KEY = 'gg.art.chatFloat'
const LOG_KEY = 'gg.art.railLog'
const LOG_TABS = ['chat', 'log'] as const
type LogTab = (typeof LOG_TABS)[number]

const MARGIN = 16
const MIN_W = 240
const MAX_W = 640
const DEFAULT_W = 320
const MIN_H = 220
const MAX_H = 920
const DEFAULT_H = 500

export interface FloatRect {
  open: boolean
  x: number
  y: number
  width: number
  height: number
}

const DEFAULT_RECT: FloatRect = {
  open: false,
  x: MARGIN,
  y: MARGIN,
  width: DEFAULT_W,
  height: DEFAULT_H,
}

function readRect(): FloatRect {
  try {
    const raw = localStorage.getItem(FLOAT_KEY)
    if (!raw) return DEFAULT_RECT
    const parsed = JSON.parse(raw) as Partial<FloatRect>
    return {
      open: !!parsed.open,
      x:
        typeof parsed.x === 'number' && Number.isFinite(parsed.x)
          ? Math.max(0, Math.round(parsed.x))
          : MARGIN,
      y:
        typeof parsed.y === 'number' && Number.isFinite(parsed.y)
          ? Math.max(0, Math.round(parsed.y))
          : MARGIN,
      width:
        typeof parsed.width === 'number' && Number.isFinite(parsed.width)
          ? Math.min(MAX_W, Math.max(MIN_W, Math.round(parsed.width)))
          : DEFAULT_W,
      height:
        typeof parsed.height === 'number' && Number.isFinite(parsed.height)
          ? Math.min(MAX_H, Math.max(MIN_H, Math.round(parsed.height)))
          : DEFAULT_H,
    }
  } catch {
    return DEFAULT_RECT
  }
}

function saveRect(r: FloatRect) {
  try {
    localStorage.setItem(FLOAT_KEY, JSON.stringify(r))
  } catch {
    // ignore storage quota errors
  }
}

function clampToStage(r: FloatRect, stageW: number, stageH: number): FloatRect {
  const maxW = stageW > 0 ? Math.max(MIN_W, Math.min(MAX_W, Math.round(stageW - MARGIN * 2))) : MAX_W
  const maxH = stageH > 0 ? Math.max(MIN_H, Math.min(MAX_H, Math.round(stageH - MARGIN * 2))) : MAX_H
  const width = Math.min(maxW, Math.max(MIN_W, Math.round(r.width)))
  const height = Math.min(maxH, Math.max(MIN_H, Math.round(r.height)))
  const maxX = stageW > 0 ? Math.max(0, Math.round(stageW - width - 8)) : 9999
  const maxY = stageH > 0 ? Math.max(0, Math.round(stageH - height - 8)) : 9999
  const x = Math.min(maxX, Math.max(0, Math.round(r.x)))
  const y = Math.min(maxY, Math.max(0, Math.round(r.y)))
  return { ...r, x, y, width, height }
}

/** Manages the detachable, resizable floating AI chat window across the workspace (rail + canvas). */
export function useFloatingChat() {
  const [rect, setRectState] = useState<FloatRect>(readRect)
  const [detached, setDetached] = useState(false)
  const stageElRef = useRef<HTMLDivElement | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)

  const stageRef = useCallback((el: HTMLDivElement | null) => {
    observerRef.current?.disconnect()
    observerRef.current = null
    stageElRef.current = el
    if (!el || typeof ResizeObserver === 'undefined') return
    observerRef.current = new ResizeObserver(([e]) => {
      const w = e?.contentRect.width ?? 0
      const h = e?.contentRect.height ?? 0
      if (w > 0 && h > 0) setRectState((prev) => (prev.open ? clampToStage(prev, w, h) : prev))
    })
    observerRef.current.observe(el)
  }, [])

  const stageSize = useCallback(() => {
    const r = stageElRef.current?.getBoundingClientRect()
    return { w: r?.width ?? 0, h: r?.height ?? 0 }
  }, [])

  const defaultDetachX = useCallback(() => {
    const railW =
      stageElRef.current?.querySelector<HTMLElement>('.art-rail')?.getBoundingClientRect().width ?? 0
    return Math.round(railW) + MARGIN
  }, [])

  const update = useCallback(
    (next: FloatRect, persist = false) => {
      const { w, h } = stageSize()
      const clamped = clampToStage(next, w, h)
      setRectState(clamped)
      if (persist) saveRect(clamped)
      return clamped
    },
    [stageSize],
  )

  const detach = useCallback(() => {
    setDetached(true)
    setRectState((prev) => {
      const { w, h } = stageSize()
      const next = clampToStage(
        {
          ...prev,
          open: true,
          x: prev.open ? prev.x : defaultDetachX(),
          y: prev.open ? prev.y : MARGIN,
        },
        w,
        h,
      )
      saveRect(next)
      return next
    })
  }, [stageSize, defaultDetachX])

  const dock = useCallback(() => {
    setDetached(false)
    setRectState((prev) => {
      const next = { ...prev, open: false }
      saveRect(next)
      return next
    })
  }, [])

  return { ...rect, detached, stageRef, detach, dock, update, stageSize }
}

export type FloatingChatState = ReturnType<typeof useFloatingChat>

function startPointerDrag(
  e: PointerEvent<HTMLElement>,
  move: (ev: globalThis.PointerEvent) => void,
  done: (ev: globalThis.PointerEvent) => void,
) {
  e.preventDefault()
  e.stopPropagation()
  e.currentTarget.setPointerCapture(e.pointerId)
  const finish = (ev: globalThis.PointerEvent) => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', finish)
    window.removeEventListener('pointercancel', finish)
    done(ev)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', finish)
  window.addEventListener('pointercancel', finish)
}

/** Independent vertical AI chat window floating on the canvas (bias-left, draggable, horizontally & vertically resizable). */
export function FloatingCanvasChat({
  artifactId,
  groupId,
  refreshKey,
  presenceState = 'open',
  onAnimationEnd,
  state,
}: {
  artifactId: string
  groupId: string
  refreshKey: string
  presenceState?: PresenceState
  onAnimationEnd?: (e: AnimationEvent<HTMLElement>) => void
  state: FloatingChatState
}) {
  const [tab, setTab] = useState<LogTab>(() => (localStorage.getItem(LOG_KEY) === 'log' ? 'log' : 'chat'))
  const [dragging, setDragging] = useState(false)
  const [resizing, setResizing] = useState<'x' | 'y' | 'xy' | null>(null)
  const pickTab = (k: LogTab) => {
    setTab(k)
    localStorage.setItem(LOG_KEY, k)
  }

  const onDragHead = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return
    const x0 = e.clientX
    const y0 = e.clientY
    const start: FloatRect = { open: true, x: state.x, y: state.y, width: state.width, height: state.height }
    let latest = start
    setDragging(true)
    startPointerDrag(
      e,
      (ev) => {
        latest = state.update({ ...start, x: start.x + (ev.clientX - x0), y: start.y + (ev.clientY - y0) })
      },
      () => {
        setDragging(false)
        state.update(latest, true)
      },
    )
  }

  const onResize = (axis: 'x' | 'y' | 'xy') => (e: PointerEvent<HTMLDivElement>) => {
    const x0 = e.clientX
    const y0 = e.clientY
    const start: FloatRect = { open: true, x: state.x, y: state.y, width: state.width, height: state.height }
    let latest = start
    setResizing(axis)
    startPointerDrag(
      e,
      (ev) => {
        const nextWidth = axis === 'y' ? start.width : start.width + (ev.clientX - x0)
        const nextHeight = axis === 'x' ? start.height : start.height + (ev.clientY - y0)
        latest = state.update({ ...start, width: nextWidth, height: nextHeight })
      },
      () => {
        setResizing(null)
        state.update(latest, true)
      },
    )
  }

  const closing = presenceState === 'closed'
  return (
    <section
      className={cx('art-chat-float', dragging && 'is-dragging', resizing && 'is-resizing')}
      aria-label={t('AI 对话')}
      data-testid="art-chat-float"
      data-state={presenceState}
      data-detached={state.detached ? 'true' : undefined}
      data-resizing={resizing ?? undefined}
      aria-hidden={closing || undefined}
      inert={closing}
      onAnimationEnd={onAnimationEnd}
      style={{ left: state.x, top: state.y, width: state.width, height: state.height }}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="art-chat-float__head" data-testid="art-chat-float-head" onPointerDown={onDragHead}>
        <div className="art-rail__tabs" role="tablist">
          {LOG_TABS.map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              className={cx('art-rail__tab', tab === k && 'is-current')}
              onClick={() => pickTab(k)}
            >
              {k === 'chat' ? t('AI 对话') : t('命令记录')}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="art-rail__icon"
          aria-label={t('收回左侧栏')}
          title={t('收回左侧栏')}
          onClick={state.dock}
        >
          <Icon name="sidebar" size={14} />
        </button>
      </div>
      <div className="art-chat-float__body">
        {tab === 'chat' ? (
          <CanvasChat artifactId={artifactId} groupId={groupId} />
        ) : (
          <div className="art-rail__scroll ui-panel-swap">
            <CommandLog artifactId={artifactId} groupId={groupId} refreshKey={refreshKey} />
          </div>
        )}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: interactive resize handle, not a static rule */}
      <div
        className="art-chat-float__resize art-chat-float__resize--x"
        role="separator"
        aria-orientation="vertical"
        aria-label={t('调整对话栏宽度')}
        aria-valuenow={state.width}
        tabIndex={-1}
        onPointerDown={onResize('x')}
      />
      {/* biome-ignore lint/a11y/useSemanticElements: interactive resize handle, not a static rule */}
      <div
        className="art-chat-float__resize art-chat-float__resize--y"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t('调整对话栏高度')}
        aria-valuenow={state.height}
        tabIndex={-1}
        onPointerDown={onResize('y')}
      />
      {/* biome-ignore lint/a11y/useSemanticElements: interactive resize handle, not a static rule */}
      <div
        className="art-chat-float__resize art-chat-float__resize--xy"
        role="separator"
        aria-label={t('调整对话栏大小')}
        aria-valuenow={state.width}
        tabIndex={-1}
        onPointerDown={onResize('xy')}
      />
    </section>
  )
}
