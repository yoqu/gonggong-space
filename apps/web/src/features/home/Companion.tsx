import { type CSSProperties, useCallback, useLayoutEffect, useRef } from 'react'
import { IpFigure } from '../bots/IpFigure'
import type { IpMood } from '../bots/ip2Svg'
import type { Action } from '../bots/rig/motion'
import { vault } from '../bots/rig/vault'
import { type FigureKind, LOOKS } from './stage/looks'
import { type Trace, wake } from './wake'

const size = 124

export function Companion({
  kind,
  ledge,
  mood,
  action,
  gaze,
  label,
  onClick,
}: {
  kind: FigureKind
  ledge: HTMLElement | null
  mood: IpMood
  action?: Action
  gaze?: [number, number]
  label?: string
  onClick: () => void
}) {
  const origin = useRef<HTMLButtonElement>(null)
  const trail = useRef<HTMLCanvasElement>(null)
  const path = useRef({ dx: 0, dy: 0, progress: 0, trace: [] as Trace[] })
  const move = useCallback(
    (el: HTMLCanvasElement, t: number) => {
      const { dx, dy, progress } = path.current
      const { x, y, scale } = vault(t, dx, dy)
      el.style.transform = t === 0 ? '' : `translate3d(${x}px,${y}px,0) scale(${scale})`
      const ctx = trail.current?.getContext('2d')
      if (ctx) wake(ctx, t, dx, dy, LOOKS[kind].body, t < progress, path.current.trace)
      path.current.progress = t
    },
    [kind],
  )
  useLayoutEffect(() => {
    const root = origin.current
    if (!root || !ledge) return
    const shelf = root.parentElement?.querySelector('.home-shelf')
    const measure = () => {
      const start = root.getBoundingClientRect()
      const end = ledge.getBoundingClientRect()
      const tray = shelf?.getBoundingClientRect()
      const controls = shelf?.querySelectorAll('.home-shelf__trigger,.home-shelf__note')
      const left = Math.max(
        end.left + 16,
        ...Array.from(controls ?? [], (el) => el.getBoundingClientRect().right),
      )
      const right = shelf?.querySelector('.home-shelf__mode')?.getBoundingClientRect().left ?? end.right - 16
      const gap = right - left >= 100
      const x = gap ? right - 55 : end.right - 68
      const y = gap ? end.top : (tray?.top ?? end.top)
      const dx = x - start.left - start.width / 2
      const dy = y - start.top - start.height / 2 + 2 - (10 * size * vault(1, 0, 0).scale) / 120
      const layer = trail.current
      if (layer && typeof CanvasRenderingContext2D !== 'undefined') {
        const ratio = Math.min(2, window.devicePixelRatio || 1)
        const width = Math.ceil(dx + 200),
          height = Math.ceil(dy + 240)
        if (layer.width !== Math.round(width * ratio) || layer.height !== Math.round(height * ratio)) {
          layer.width = Math.round(width * ratio)
          layer.height = Math.round(height * ratio)
          layer.style.width = `${width}px`
          layer.style.height = `${height}px`
          layer.getContext('2d')?.setTransform(ratio, 0, 0, ratio, 100 * ratio, 145 * ratio)
        }
      }
      path.current.dx = dx
      path.current.dy = dy
      const canvas = root.querySelector<HTMLCanvasElement>('canvas.ip2-fig')
      if (canvas && path.current.progress) move(canvas, path.current.progress)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    observer.observe(ledge)
    if (shelf) observer.observe(shelf)
    if (root.parentElement) observer.observe(root.parentElement)
    return () => observer.disconnect()
  }, [ledge, move])
  return (
    <button
      ref={origin}
      data-perched={ledge ? true : undefined}
      type="button"
      className="home-companion"
      aria-label={label}
      onClick={onClick}
      style={{ '--companion-color': LOOKS[kind].body } as CSSProperties}
    >
      <span className="home-companion__water" />
      <IpFigure
        key={kind}
        onTravel={move}
        kind={kind}
        size={size}
        action={ledge ? 'perch' : action}
        gaze={gaze}
        mood={mood}
        backdrop="none"
        live
      />
      <canvas key={`${kind}-wake`} ref={trail} className="home-companion__wake" />
    </button>
  )
}
