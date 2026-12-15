import { type ComponentPropsWithoutRef, useLayoutEffect, useRef } from 'react'
import { phaseDelaySec } from '../ip2Svg'
import { drawAgent } from './draw'
import type { RigKind } from './motion'
import { type Action, Rig } from './motion'

type Tick = (now: number) => void
const active = new Set<Tick>()
let frame = 0
function animate(now: number) {
  for (const tick of active) tick(now)
  frame = active.size ? requestAnimationFrame(animate) : 0
}
function subscribe(tick: Tick, on: boolean) {
  if (on) {
    active.add(tick)
    if (!frame) frame = requestAnimationFrame(animate)
  } else {
    active.delete(tick)
    if (!active.size && frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
  }
}

export type TravelEffect = (canvas: HTMLCanvasElement, progress: number) => void

type Props = ComponentPropsWithoutRef<'canvas'> & {
  kind: RigKind
  action: Action
  size: number
  still?: boolean
  gaze?: [number, number]
  active?: boolean
  phase?: number
  onTravel?: TravelEffect
}
export function AgentCanvas({
  kind,
  action,
  size,
  still = false,
  active = false,
  gaze,
  phase = phaseDelaySec(kind),
  onTravel,
  style,
  ...props
}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const update = useRef<(action: Action, gaze?: [number, number]) => void>(undefined)
  const pixels = Math.round(size * Math.min(3, Math.max(2, window.devicePixelRatio || 1)))
  useLayoutEffect(() => {
    const el = canvas.current
    if (!el || typeof CanvasRenderingContext2D === 'undefined') return
    const ctx = el.getContext('2d')
    if (!ctx) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const rig = new Rig(kind, phase)
    let visible = true
    let last = 0
    let current: Action | undefined
    let eyes: [number, number] | undefined
    let celebrateUntil = 0
    let pointer: [number, number] | undefined
    let pointed = 0
    let previousTravel = 0
    let cursor: [number, number] | undefined
    let needsTracking = false
    const track = () => {
      if (!cursor) return
      const r = el.getBoundingClientRect()
      const dx = cursor[0] - r.left - r.width / 2,
        dy = cursor[1] - r.top - r.height / 2
      const d = Math.max(r.width, Math.hypot(dx, dy))
      pointer = [dx / d, dy / d]
    }
    const stillFrame = () => still || motion.matches
    const paint = (now: number) => {
      if (!current) return
      const pose = now < celebrateUntil && !stillFrame() ? 'done' : current
      if (needsTracking) {
        track()
        needsTracking = false
      }
      const look =
        pose === 'perch'
          ? !stillFrame() && pointer
            ? pointer
            : (eyes ?? [0, 0.55])
          : (eyes ?? (now < pointed + 1700 && !stillFrame() ? pointer : undefined))
      const f = rig.step(pose, last ? (now - last) / 1000 : 0, stillFrame(), look?.[0], look?.[1])
      last = now
      if (previousTravel !== f.travel) {
        previousTravel = f.travel
        onTravel?.(el, f.travel)
        if (f.travel === 1 || f.travel === 0) needsTracking = true
      }
      ctx.resetTransform()
      ctx.clearRect(0, 0, pixels, pixels)
      ctx.setTransform(pixels / size, 0, 0, pixels / size, pixels / 2, pixels / 2)
      drawAgent(ctx, kind, f, size)
    }
    const tick: Tick = (now) => {
      if (now > last && (onTravel || active || now - last >= (size <= 40 ? 80 : size < 68 ? 32 : 15)))
        paint(now)
    }
    const sync = () => {
      const show = visible && !document.hidden
      subscribe(tick, show && !stillFrame())
      if (show) paint(performance.now())
    }
    update.current = (next, look) => {
      if (next === current && eyes?.[0] === look?.[0] && eyes?.[1] === look?.[1]) return
      if (next !== current) {
        celebrateUntil = current === 'type' && next === 'idle' ? performance.now() + 1450 : 0
        current = next
      }
      eyes = look
      sync()
    }
    const onPoint = (e: PointerEvent) => {
      if (!visible || stillFrame() || e.pointerType === 'touch') return
      cursor = [e.clientX, e.clientY]
      needsTracking = true
      pointed = performance.now()
    }
    if (size >= 80) window.addEventListener('pointermove', onPoint, { passive: true })
    const observer = new IntersectionObserver((entries) => {
      visible = !!entries.at(-1)?.isIntersecting
      sync()
    })
    observer.observe(el)
    motion.addEventListener('change', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      update.current = undefined
      subscribe(tick, false)
      observer.disconnect()
      motion.removeEventListener('change', sync)
      document.removeEventListener('visibilitychange', sync)
      if (size >= 80) window.removeEventListener('pointermove', onPoint)
    }
  }, [kind, phase, size, pixels, still, active, onTravel])
  useLayoutEffect(() => {
    update.current?.(action, gaze)
  })
  return (
    <canvas
      {...props}
      data-kind={kind}
      data-action={action}
      ref={canvas}
      width={pixels}
      height={pixels}
      style={{ width: size, height: size, ...style }}
    />
  )
}
