import type { CSSProperties, ReactNode } from 'react'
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

const INK = 'var(--brand-ink)'
const HEAD_BOX = '24 10 72 72'
const GUMDROP_D =
  'M36 100L84 100Q90 100 90 91.3C91.2 62.8 81.6 38 60 38C38.4 38 28.8 62.8 30 91.3Q30 100 36 100Z'
const GONG_MARK = [
  'M7 3h3v13H7zM14 3h3v13h-3z',
  'M3 6.4h18v3H3zM2 13.6h20v3H2z',
  'M7.6 18h2.8l-3.1 4.8H4.5zM13.6 18h2.8l3.1 4.8h-2.8z',
]
const EDGE = 'rgba(16,32,58,.14)'

/**
 * A limb pivots at (ox, oy); `rest` is its drawn angle measured from hanging straight down, so every action's keyframes
 * name absolute poses and the same animation drives arms, legs and strokes alike.
 */
function Limb({
  part,
  ox,
  oy,
  rest,
  children,
}: {
  part: string
  ox: number
  oy: number
  rest: number
  children: ReactNode
}) {
  return (
    <g
      className={`ui-mascot__${part}`}
      style={{ transformOrigin: `${ox}px ${oy}px`, '--rest': `${rest}deg` } as CSSProperties}
    >
      {children}
    </g>
  )
}

const EYES = [51, 69]

function Face() {
  return (
    <>
      <g className="ui-mascot__eyes ui-mascot__eyes--open" fill={INK}>
        {EYES.map((x) => (
          <circle key={x} className="ui-mascot__eye" cx={x} cy="55.5" r="2.7" />
        ))}
      </g>
      <g fill="none" stroke={INK} strokeWidth="2.1" strokeLinecap="round">
        <g className="ui-mascot__eyes ui-mascot__eyes--happy">
          {EYES.map((x) => (
            <path key={x} d={`M${x - 3} 56.5q3-4.6 6 0`} />
          ))}
        </g>
        <g className="ui-mascot__eyes ui-mascot__eyes--closed">
          {EYES.map((x) => (
            <path key={x} d={`M${x - 3} 55.5q3 3.4 6 0`} />
          ))}
        </g>
        <g className="ui-mascot__eyes ui-mascot__eyes--x">
          {EYES.map((x) => (
            <path key={x} d={`M${x - 2.4} 53.2l4.8 4.8m0-4.8-4.8 4.8`} />
          ))}
        </g>
        <path
          className="ui-mascot__mouth ui-mascot__mouth--smile"
          d="M56.8 61.2q3.2 2.4 6.4 0"
          strokeWidth="1.8"
        />
        <path
          className="ui-mascot__mouth ui-mascot__mouth--wobble"
          d="M55.6 62.2l2.2-1.4 2.2 1.4 2.2-1.4 2.2 1.4"
          strokeWidth="1.6"
        />
      </g>
      <path
        className="ui-mascot__mouth ui-mascot__mouth--open"
        d="M56.4 60.4h7.2a3.6 3.6 0 0 1-7.2 0Z"
        fill={INK}
      />
      <ellipse cx="43.8" cy="59.6" rx="3.6" ry="2.4" fill="rgba(255,128,150,.55)" />
      <ellipse cx="76.2" cy="59.6" rx="3.6" ry="2.4" fill="rgba(255,128,150,.55)" />
    </>
  )
}

const CONFETTI: [number, number, string][] = [
  [-34, -26, 'var(--system-blue)'],
  [30, -34, 'var(--system-teal)'],
  [-42, 6, 'var(--system-orange)'],
  [42, -4, 'var(--system-green)'],
  [-16, -42, 'var(--system-pink, #FF8FB1)'],
  [18, -46, 'var(--system-blue)'],
  [44, 22, 'var(--system-orange)'],
  [-44, 24, 'var(--system-teal)'],
]

function Bubble({ kind, children }: { kind: string; children: ReactNode }) {
  return (
    <g className={`ui-mascot__prop ui-mascot__prop--${kind}`}>
      <circle className="ui-mascot__bubble" cx="82" cy="27" r="2.2" />
      <circle className="ui-mascot__bubble" cx="86.5" cy="21.5" r="3.2" />
      <rect className="ui-mascot__bubble" x="84" y="2" width="32" height="18" rx="9" />
      {children}
    </g>
  )
}

function Props() {
  return (
    <>
      <line
        className="ui-mascot__prop ui-mascot__prop--ground"
        x1="-10"
        x2="130"
        y1="112"
        y2="112"
        strokeDasharray="6 8"
      />
      <Bubble kind="think">
        {[93, 100, 107].map((x, i) => (
          <circle
            key={x}
            className="ui-mascot__fx"
            cx={x}
            cy="11"
            r="2.1"
            fill="var(--system-blue)"
            style={{ '--dd': `${i * 0.15}s` } as CSSProperties}
          />
        ))}
      </Bubble>
      <Bubble kind="ask">
        <text className="ui-mascot__glyph" x="100" y="15.5" textAnchor="middle">
          ?
        </text>
      </Bubble>
      <Bubble kind="raise">
        <path
          className="ui-mascot__fx"
          d="M100 4.6l5.6 2.1v4.4c0 3.5-2.4 6-5.6 7.2-3.2-1.2-5.6-3.7-5.6-7.2V6.7z"
          fill="var(--system-orange)"
        />
        <path d="M100 8v4M100 14.6v.1" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
      </Bubble>
      <Bubble kind="wait">
        <path
          className="ui-mascot__fx ui-mascot__hourglass"
          d="M95.5 5h9M95.5 17h9M96.8 5c0 4.2 3.2 4.4 3.2 6s-3.2 1.8-3.2 6M103.2 5c0 4.2-3.2 4.4-3.2 6s3.2 1.8 3.2 6"
          fill="none"
          stroke="var(--label)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </Bubble>
      <g
        className="ui-mascot__prop ui-mascot__prop--run"
        stroke="var(--separator)"
        strokeWidth="2.5"
        strokeLinecap="round"
      >
        {[
          [6, 20, 46, 0],
          [2, 14, 62, -0.15],
          [8, 18, 78, -0.28],
        ].map(([x1, x2, y, d]) => (
          <line
            key={y}
            className="ui-mascot__fx"
            x1={x1}
            x2={x2}
            y1={y}
            y2={y}
            style={{ '--dd': `${d}s` } as CSSProperties}
          />
        ))}
      </g>
      <g className="ui-mascot__prop ui-mascot__prop--carry">
        <g className="ui-mascot__brick">
          <rect x="40" y="7" width="40" height="15" rx="3.5" fill="var(--system-orange)" />
          <rect x="40" y="7" width="40" height="4" rx="2" fill="#fff" opacity=".25" />
          <text className="ui-mascot__code" x="60" y="18" textAnchor="middle" fill="#fff">
            {'</>'}
          </text>
        </g>
        <path className="ui-mascot__fx ui-mascot__sweat" d="M89 30q3 4 0 6q-3-2 0-6Z" fill="#6FC3FF" />
      </g>
      <g className="ui-mascot__prop ui-mascot__prop--type">
        <rect className="ui-mascot__laptop" x="34" y="78" width="52" height="28" rx="5" />
        <circle className="ui-mascot__glow" cx="60" cy="92" r="6" fill="var(--brand-amber)" />
        <rect className="ui-mascot__laptop-base" x="28" y="104" width="64" height="5" rx="2.5" />
        {(
          [
            ['{ }', 40, 0, 'var(--system-blue)'],
            ['</>', 60, -0.6, 'var(--system-teal)'],
            ['01', 80, -1.2, 'var(--system-orange)'],
          ] as const
        ).map(([t, x, d, c]) => (
          <text
            key={t}
            className="ui-mascot__fx ui-mascot__code"
            x={x}
            y="76"
            textAnchor="middle"
            fill={c}
            style={{ '--dd': `${d}s` } as CSSProperties}
          >
            {t}
          </text>
        ))}
      </g>
      <g className="ui-mascot__prop ui-mascot__prop--done">
        {CONFETTI.map(([x, y, c], i) => {
          const style = { '--x': `${x}px`, '--y': `${y}px`, '--dd': `${-i * 0.06}s` } as CSSProperties
          return i % 2 ? (
            <path
              key={`${x}${y}`}
              className="ui-mascot__fx"
              d="M60 38 63 41 60 44 57 41Z"
              fill={c}
              style={style}
            />
          ) : (
            <rect
              key={`${x}${y}`}
              className="ui-mascot__fx"
              x="58.5"
              y="38"
              width="3"
              height="6"
              rx="1"
              fill={c}
              style={style}
            />
          )
        })}
      </g>
      <g className="ui-mascot__prop ui-mascot__prop--error">
        <g className="ui-mascot__fx ui-mascot__bang">
          <circle cx="94" cy="20" r="8" fill="var(--system-red)" />
          <rect x="92.8" y="15" width="2.4" height="6.5" rx="1.2" fill="#fff" />
          <circle cx="94" cy="24" r="1.3" fill="#fff" />
        </g>
        <path
          className="ui-mascot__fx ui-mascot__sweat"
          d="M27 34q3 4 0 6q-3-2 0-6Z"
          fill="#6FC3FF"
          style={{ '--dd': '-.4s' } as CSSProperties}
        />
      </g>
      <g className="ui-mascot__prop ui-mascot__prop--sleep">
        {[0, 1, 2].map((i) => (
          <text
            key={i}
            className="ui-mascot__fx ui-mascot__z"
            x="84"
            y="28"
            fontSize={9 + i * 2}
            style={{ '--dd': `${-i}s` } as CSSProperties}
          >
            z
          </text>
        ))}
      </g>
    </>
  )
}

/** A bot's character playing the mascot: one self-contained animated scene per action or move. */
export interface MascotCostume {
  role: string
  /** `words` is false when too small to read the props' captions; a `still` scene holds its pose. */
  scene: (action: MascotAction | MascotMove, words: boolean, still?: boolean) => string
}

/**
 * 共字君 (IP 2.0 matte gumdrop): brand-blue gumdrop body with the white 共 chest mark, floating amber status orb,
 * stubby arms with white mittens and white oval feet. `crop="head"` frames the head and orb for compact badges;
 * a `costume` puts a bot's character in its place, acting out the same states its own way.
 */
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
  if (costume)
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
  const full = crop !== 'head'
  const compact = size < 48
  return (
    <svg
      className={cx(
        'ui-mascot',
        !full && 'ui-mascot--head',
        compact && 'ui-mascot--compact',
        still && 'ui-mascot--still',
        className,
      )}
      data-action={action}
      width={size}
      height={size}
      viewBox={full ? '0 0 120 120' : HEAD_BOX}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {full ? <ellipse className="ui-mascot__shadow" cx="60" cy="108.5" rx="26" ry="3" /> : null}
      <g className="ui-mascot__fig">
        <g className="ui-mascot__bob" fill="var(--brand-blue)">
          <Limb part="la" ox={36} oy={72} rest={72}>
            <path
              d="M36 72L21 77"
              fill="none"
              stroke="var(--brand-blue)"
              strokeWidth="10"
              strokeLinecap="round"
            />
            <circle cx="24.5" cy="74.2" r="2.8" fill="#fff" stroke={EDGE} strokeWidth="1.1" />
            <circle cx="19.5" cy="77.2" r="6.4" fill="#fff" stroke={EDGE} strokeWidth="1.1" />
          </Limb>
          <Limb part="ra" ox={84} oy={72} rest={-72}>
            <path
              d="M84 72L99 77"
              fill="none"
              stroke="var(--brand-blue)"
              strokeWidth="10"
              strokeLinecap="round"
            />
            <circle cx="95.5" cy="74.2" r="2.8" fill="#fff" stroke={EDGE} strokeWidth="1.1" />
            <circle cx="100.5" cy="77.2" r="6.4" fill="#fff" stroke={EDGE} strokeWidth="1.1" />
          </Limb>
          <path d={GUMDROP_D} fill="var(--brand-blue)" stroke="rgba(16,32,58,.1)" strokeWidth="1.2" />
          <path
            d="M66 39C82.4 41.2 91 63.4 90 91.3Q90 100 84 100H68C76 86 78 58 66 39Z"
            fill="rgba(16,32,58,.1)"
          />
          <g transform="translate(48.6 67.5) scale(.95)" fill="#fff" fillRule="evenodd">
            {GONG_MARK.map((d) => (
              <path key={d} d={d} />
            ))}
          </g>
          <Face />
          <Limb part="lf" ox={48} oy={96} rest={8}>
            <ellipse cx="48" cy="101.5" rx="10.2" ry="5.1" fill="#fff" stroke={EDGE} strokeWidth="1.1" />
          </Limb>
          <Limb part="rf" ox={72} oy={96} rest={-8}>
            <ellipse cx="72" cy="101.5" rx="10.2" ry="5.1" fill="#fff" stroke={EDGE} strokeWidth="1.1" />
          </Limb>
          <g className="ui-mascot__dot">
            <circle cx="60" cy="24" r="8" fill="rgba(255,178,36,.24)" />
            <circle className="ui-mascot__lamp" cx="60" cy="24" r="4.8" fill="var(--brand-amber)" />
          </g>
        </g>
      </g>
      {full ? <Props /> : null}
    </svg>
  )
}
