import type { ReactNode } from 'react'
import { AgentCanvas } from '../features/bots/rig/AgentCanvas'
import { cx } from '../lib/cx'
import './mascot.css'

export const MASCOT_ACTIONS = [
  'idle',
  'wave',
  'think',
  'ask',
  'raise',
  'wait',
  'type',
  'carry',
  'run',
  'done',
  'error',
  'sleep',
] as const
export type MascotAction = (typeof MASCOT_ACTIONS)[number]
/** Moves between places (walking along a run's stages), driven by events rather than a state. */
export const MASCOT_MOVES = ['walk', 'hop'] as const
export type MascotMove = (typeof MASCOT_MOVES)[number]
export const MASCOT_SCENES = [...MASCOT_ACTIONS, ...MASCOT_MOVES] as const

/** A bot's character playing the mascot: one self-contained animated scene per action or move. */
export interface MascotCostume {
  render?: (action: MascotAction | MascotMove, size: number, still?: boolean) => ReactNode
  role: string
  /** Optional IP 2.0 figure key for inline head-crop rendering. */
  figure?: string
  /** Inline micro head-crop renderer for compact badges (`crop="head"`). */
  head?: (size: number, still?: boolean) => ReactNode
  /** `words` is false when too small to read the props' captions; a `still` scene holds its pose. */
  scene: (action: MascotAction | MascotMove, words: boolean, still?: boolean) => string
}

export function Mascot({
  action = 'idle',
  size = 120,
  crop,
  costume,
  still,
  label,
  className,
}: {
  action?: MascotAction | MascotMove
  size?: number
  crop?: 'head'
  costume?: MascotCostume
  /** Holds the action's pose without moving (beside a figure that does). */
  still?: boolean
  label?: string
  className?: string
}) {
  if (costume) {
    if (costume.render)
      return (
        <span
          className={cx(
            'ui-mascot',
            'ui-mascot--role',
            crop === 'head' && 'ui-mascot--head',
            still && 'ui-mascot--still',
            className,
          )}
          style={{ width: size, height: size }}
          data-role={costume.role}
          data-action={action}
          role="img"
          aria-label={label}
          aria-hidden={label ? undefined : true}
        >
          {costume.render(action, size, still)}
        </span>
      )
    if (crop === 'head' && costume.head) {
      const cls = cx(
        'ui-mascot',
        'ui-mascot--role',
        'ui-mascot--head',
        still && 'ui-mascot--still',
        className,
      )
      const style = {
        width: size,
        height: size,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      } as const
      return label ? (
        <span
          className={cls}
          data-action={action}
          data-role={costume.role}
          style={style}
          role="img"
          aria-label={label}
        >
          {costume.head(size, still)}
        </span>
      ) : (
        <span className={cls} data-action={action} data-role={costume.role} style={style} aria-hidden="true">
          {costume.head(size, still)}
        </span>
      )
    }
    return (
      <img
        className={cx('ui-mascot', 'ui-mascot--role', still && 'ui-mascot--still', className)}
        src={costume.scene(action, size >= 64, still)}
        width={size}
        height={size}
        data-action={action}
        data-role={costume.role}
        alt={label ?? ''}
        role={label ? 'img' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      />
    )
  }
  return (
    <span
      className={cx(
        'ui-mascot',
        crop === 'head' && 'ui-mascot--head',
        size < 48 && 'ui-mascot--compact',
        still && 'ui-mascot--still',
        className,
      )}
      data-action={action}
      style={{ width: size, height: size }}
      role="img"
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <AgentCanvas kind="gong" action={action} size={size} still={still} />
    </span>
  )
}
