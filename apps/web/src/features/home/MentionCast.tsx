import type { BotDto } from '@gonggong/protocol'
import { AnimatePresence, m, useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { SPRING } from '../../lib/motion'
import { hasRig } from '../bots/agentFigures'
import { botMood, faceOf } from '../bots/avatars'
import { IpFigure } from '../bots/IpFigure'
import type { Action } from '../bots/rig/motion'
import { figureOfFace } from './stage/looks'

const size = 108

const poses = [
  [
    [0.41, 0.08, 1, -6],
    [-0.41, -0.07, 0.92, 6],
  ],
  [
    [0, 0.22, 1, 0],
    [-0.68, -0.09, 0.8, 8],
    [0.68, -0.12, 0.81, -8],
  ],
  [
    [0.34, 0.23, 1, -4],
    [-0.37, 0.18, 0.94, 5],
    [1, -0.15, 0.74, -10],
    [-1, -0.2, 0.73, 9],
  ],
  [
    [0, 0.23, 1, 0],
    [-0.69, 0.13, 0.86, 6],
    [0.69, 0.13, 0.86, -6],
    [-1.22, -0.3, 0.64, 12],
    [1.22, -0.3, 0.64, -12],
  ],
] as const

// The newest bot lands in front. The second row sits in the gaps between shoulders.
function place(index: number, count: number, width: number) {
  if (count <= 1) return { x: 0, y: 0, scale: 1.1, rotate: 0, zIndex: 3 }
  const order = count - index - 1
  const pose = poses[count - 2]?.[order]
  if (pose) {
    const [x, y, scale, rotate] = pose
    const unit = Math.min(104, width / (count * 0.63 + 0.4))
    return { x: x * unit, y: y * unit, scale: (scale * unit) / size, rotate, zIndex: count - order }
  }
  const front = Math.ceil(count / 2)
  const back = order >= front
  const n = back ? count - front : front
  const slot = (back ? order - front : order) - (n - 1) / 2
  const unit = Math.min(81, width / (front * 0.78 + 0.4))
  const distance = Math.abs(slot) / Math.max(1, n / 2)
  return {
    x: slot * unit * 0.78 + (back && front === n ? unit * 0.29 : 0),
    y: (back ? -25 : 24) - distance * 15,
    scale: (unit / size) * (back ? 0.81 : 1) * (1 - distance * 0.2),
    rotate: -slot * 3,
    zIndex: back ? 1 : 3,
  }
}

export function MentionCast({
  bots,
  ledge,
  caret,
  gesture,
}: {
  bots: BotDto[]
  ledge: HTMLElement | null
  caret?: number
  gesture?: Action
}) {
  const root = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion()
  const [bounds, setBounds] = useState({ width: 600, edge: 0 })
  const ids = bots.map((b) => b.id).join(',')
  const [settled, setSettled] = useState('')
  const gathering = !reduced && settled !== ids
  useEffect(() => {
    if (reduced) return
    const timer = setTimeout(() => setSettled(ids), 920)
    return () => clearTimeout(timer)
  }, [ids, reduced])
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const shelf = el.parentElement?.querySelector('.home-shelf')
    const measure = () => {
      const r = el.getBoundingClientRect()
      setBounds({
        width: r.width || 600,
        edge: shelf ? shelf.getBoundingClientRect().top - r.top - r.height / 2 : 0,
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    if (el.parentElement) observer.observe(el.parentElement)
    if (shelf) observer.observe(shelf)
    return () => observer.disconnect()
  }, [])
  const last = bots.at(-1)
  const dock = !!(
    ledge &&
    bounds.edge &&
    last &&
    botMood(last) === 'online' &&
    hasRig(figureOfFace(faceOf(last))) &&
    !last.avatarUrl &&
    !gathering &&
    !gesture
  )
  const count = bots.length - Number(dock)
  const target = place(bots.length - 1, bots.length, bounds.width)
  return (
    <div
      className="mention-cast"
      ref={root}
      data-testid="mention-cast"
      data-docked={!!ledge}
      data-gathering={gathering || undefined}
      aria-label={bots.map((b) => b.name).join('、')}
      role="img"
    >
      <m.span
        className="mention-cast__pool"
        animate={{ opacity: count ? 1 : 0, scaleX: Math.min(1.9, 0.7 + 0.25 * count) }}
        transition={reduced ? { duration: 0 } : SPRING.smooth}
      />
      <AnimatePresence>
        {bots.map((bot, i) => {
          const lead = bot === last
          const hang = lead && dock
          const slot = hang ? target : place(i, count, bounds.width)
          const side = slot.x < 0 ? -1 : 1
          const x = hang ? bounds.width / 2 - 132 : slot.x
          const y = hang ? bounds.edge - 7 : slot.y
          const look: [number, number] | undefined =
            gathering && !lead
              ? [Math.sign(target.x - slot.x) * 0.9, Math.sign(target.y - slot.y) * 0.35]
              : dock && !lead
                ? [0.84, 0.67]
                : caret === undefined
                  ? undefined
                  : [caret * 2 - 1, 0.72]
          const action = hang ? 'perch' : (gesture ?? (gathering ? (lead ? 'wave' : 'idle') : 'idle'))
          return (
            <m.div
              key={bot.id}
              className="mention-cast__actor"
              data-bot={bot.id}
              data-lead={lead || undefined}
              style={{ zIndex: hang ? 5 : slot.zIndex }}
              initial={
                reduced
                  ? false
                  : {
                      x: side * Math.min(220, bounds.width * 0.4),
                      y: 78,
                      scale: 0.16,
                      rotate: side * 30,
                      opacity: 0,
                    }
              }
              animate={{ x, y, rotate: hang ? 0 : slot.rotate, scale: hang ? 0.64 : slot.scale, opacity: 1 }}
              exit={{ scale: 0.12, opacity: 0, y: 56, transition: { duration: reduced ? 0 : 0.18 } }}
              transition={
                reduced
                  ? { duration: 0 }
                  : hang
                    ? {
                        x: { duration: 0.45, ease: [0.25, 0, 0.18, 1] },
                        y: { duration: 0.58, ease: [0.67, 0, 0.45, 1] },
                        default: SPRING.smooth,
                      }
                    : { ...SPRING.bouncy, delay: gathering ? Math.min(i, 5) * 0.045 : 0 }
              }
            >
              <m.div
                initial={reduced ? false : { y: 0 }}
                animate={{ y: reduced ? 0 : gathering ? (lead ? [0, -48, 4, 0] : [0, -16, 2, 0]) : 0 }}
                transition={{ duration: 0.54, times: [0, 0.43, 0.82, 1], delay: Math.min(i, 5) * 0.045 }}
              >
                {bot.avatarUrl ? (
                  <img src={bot.avatarUrl} width={size} height={size} alt="" />
                ) : (
                  <IpFigure
                    kind={figureOfFace(faceOf(bot))}
                    size={size}
                    phaseSeed={bot.id}
                    mood={botMood(bot)}
                    action={action}
                    gaze={look}
                    backdrop="none"
                    live
                  />
                )}
              </m.div>
            </m.div>
          )
        })}
      </AnimatePresence>
    </div>
  )
}
