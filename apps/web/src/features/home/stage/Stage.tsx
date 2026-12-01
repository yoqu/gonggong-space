import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { prefersReducedMotion } from '../../../lib/motion'
import { type ActorBox, type ActorSpec, StageEngine } from './scene'
import { PUPIL, Wordmark } from './Wordmark'

export interface StageHandle {
  keystroke: (caret: number) => void
  carry: (on: boolean) => void
  send: () => void
  celebrate: (id: string) => void
}

export interface StageActor extends ActorSpec {
  /** Read by assistive tech and shown on the name tag. */
  label?: string
  detail?: string
}

const HEIGHT = 204
const HEIGHT_NARROW = 156

function readColors() {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  const dark = document.documentElement.dataset.theme?.includes('dark') ?? false
  return {
    blue: v('--brand-blue', '#3b7bff'),
    amber: v('--brand-amber', '#ffb224'),
    pupil: v('--brand-pupil', '#10203a'),
    ghost: v('--label-tertiary', 'rgba(60,60,67,.3)'),
    label: v('--label-secondary', '#3c3c43'),
    shadow: dark ? 'rgba(0,0,0,.42)' : 'rgba(16,32,58,.12)',
    rim: dark ? 'rgba(255,255,255,.16)' : 'rgba(16,32,58,.06)',
  }
}

/**
 * The canvas stage of 主页 with a layer of buttons over its pickable figures, so they take Tab, screen readers and
 * hover (the canvas itself is decoration and hidden from assistive tech).
 */
export const Stage = forwardRef<
  StageHandle,
  {
    actors: StageActor[]
    heroId: string | null
    focused: boolean
    onPick?: (id: string) => void
    className?: string
  }
>(function Stage({ actors, heroId, focused, onPick, className }, ref) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const engine = useRef<StageEngine | null>(null)
  const pupil = useRef<SVGCircleElement>(null)
  /** Bumped on each send: the wordmark's sparks flash with the hero's dash. */
  const [flash, setFlash] = useState(0)

  useImperativeHandle(
    ref,
    () => ({
      keystroke: (c) => engine.current?.keystroke(c),
      carry: (on) => engine.current?.carry(on),
      send: () => {
        engine.current?.send()
        setFlash((n) => n + 1)
      },
      celebrate: (id) => engine.current?.celebrate(id),
    }),
    [],
  )

  useLayoutEffect(() => {
    const el = canvas.current
    const wrap = box.current
    if (!el || !wrap) return
    const place = (boxes: ActorBox[]) => {
      const root = layer.current
      if (!root) return
      for (const b of boxes) {
        const btn = root.querySelector<HTMLElement>(`[data-actor="${CSS.escape(b.id)}"]`)
        if (!btn) continue
        btn.style.transform = `translate(${b.x - b.size / 2}px, ${b.y - b.size / 2}px)`
        btn.style.width = `${b.size}px`
        btn.style.height = `${b.size}px`
        btn.dataset.shown = b.shown ? 'true' : 'false'
      }
    }
    let e: StageEngine
    try {
      const look = (x: number, y: number) => {
        pupil.current?.setAttribute(
          'transform',
          `translate(${(x * PUPIL.dx).toFixed(1)} ${(y * PUPIL.dy).toFixed(1)})`,
        )
      }
      e = new StageEngine(el, { reduced: prefersReducedMotion(), onLayout: place, onLook: look })
    } catch {
      // No 2d context (jsdom): the stage is decoration, the page works without it.
      return
    }
    engine.current = e
    e.setColors(readColors())
    const size = () => {
      const w = wrap.clientWidth
      e.resize(w, w < 520 ? HEIGHT_NARROW : HEIGHT)
    }
    size()
    const ro = new ResizeObserver(size)
    ro.observe(wrap)
    const io = new IntersectionObserver(([entry]) =>
      e.setVisible(!!entry?.isIntersecting && !document.hidden),
    )
    io.observe(wrap)
    const onVisibility = () => e.setVisible(!document.hidden)
    document.addEventListener('visibilitychange', onVisibility)
    const theme = new MutationObserver(() => e.setColors(readColors()))
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const onMotion = () => e.setReduced(prefersReducedMotion())
    motion?.addEventListener?.('change', onMotion)
    let pending = false
    let last: PointerEvent | null = null
    const onPointer = (ev: PointerEvent) => {
      last = ev
      if (pending) return
      pending = true
      requestAnimationFrame(() => {
        pending = false
        if (!last) return
        const r = el.getBoundingClientRect()
        e.point({ x: last.clientX - r.left, y: last.clientY - r.top })
      })
    }
    window.addEventListener('pointermove', onPointer, { passive: true })
    return () => {
      ro.disconnect()
      io.disconnect()
      theme.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
      motion?.removeEventListener?.('change', onMotion)
      window.removeEventListener('pointermove', onPointer)
      e.destroy()
      engine.current = null
    }
  }, [])

  useEffect(() => {
    engine.current?.setActors(actors, heroId)
  }, [actors, heroId])

  useEffect(() => {
    engine.current?.setFocus(focused)
  }, [focused])

  return (
    <div ref={box} className={className ?? 'home-stage'}>
      <div className="home-stage__canvas" aria-hidden="true">
        <canvas ref={canvas} />
      </div>
      <Wordmark ref={pupil} flash={flash} />
      <div ref={layer} className="home-stage__layer">
        {actors
          .filter((a) => a.pickable)
          .map((a) => (
            <button
              key={a.id}
              type="button"
              data-actor={a.id}
              data-shown="false"
              className="home-stage__actor"
              aria-label={a.label}
              aria-pressed={a.id === heroId}
              onPointerEnter={() => engine.current?.setHover(a.id)}
              onPointerLeave={() => engine.current?.setHover(null)}
              onFocus={() => engine.current?.setHover(a.id)}
              onBlur={() => engine.current?.setHover(null)}
              onClick={() => onPick?.(a.id)}
            >
              {a.label ? (
                <span className="home-stage__tag">
                  <span className="home-stage__tag-name">{a.label}</span>
                  {a.detail ? <span className="home-stage__tag-detail">{a.detail}</span> : null}
                </span>
              ) : null}
            </button>
          ))}
      </div>
    </div>
  )
})
