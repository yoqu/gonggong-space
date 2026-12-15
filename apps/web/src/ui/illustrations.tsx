import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Mascot, type MascotAction, type MascotCostume } from './mascot'
import './illustrations.css'

function Sparkle({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <path
      className="art-accent-soft"
      transform={`translate(${x} ${y}) scale(${s})`}
      d="M0-7C.8-2 2-.8 7 0 2 .8.8 2 0 7-.8 2-2 .8-7 0-2-.8-.8-2 0-7Z"
    />
  )
}

/** Every empty state is 共字君 (or the contextual bot's costume) on the left acting out the situation, next to one prop on the right. */
function Scene({
  action,
  costume,
  children,
}: {
  action: MascotAction
  costume?: MascotCostume
  children: ReactNode
}) {
  const [poked, setPoked] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )
  const poke = () => {
    setPoked(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setPoked(false), 440)
  }
  return (
    <svg className="ui-art" viewBox="0 0 160 120" aria-hidden="true">
      <ellipse className="art-wash" cx="80" cy="62" rx="66" ry="52" />
      {children}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: decorative aria-hidden illustration easter egg */}
      <g className="ui-art__actor" data-poked={poked ? 'true' : undefined} onClick={poke}>
        {costume?.render ? (
          <foreignObject x="2" y="14" width="92" height="92" data-role={costume.role}>
            {costume.render(poked ? 'hop' : action, 92)}
          </foreignObject>
        ) : costume ? (
          <image
            href={costume.scene(poked ? 'hop' : action, false)}
            x="2"
            y="14"
            width="92"
            height="92"
            data-role={costume.role}
          />
        ) : (
          <foreignObject x="0" y="14" width="96" height="96">
            <Mascot action={poked ? 'hop' : action} size={96} />
          </foreignObject>
        )}
      </g>
    </svg>
  )
}

export function EmptyChatArt({ costume }: { costume?: MascotCostume } = {}) {
  return (
    <Scene action="wave" costume={costume}>
      <rect className="art-frame" x="94" y="44" width="54" height="40" rx="12" />
      <rect className="art-muted" x="104" y="56" width="28" height="6" rx="3" />
      <rect className="art-accent-soft" x="104" y="68" width="34" height="6" rx="3" />
      <circle className="art-accent" cx="144" cy="42" r="10" />
      <text className="art-ink art-glyph" x="144" y="46.5" textAnchor="middle">
        @
      </text>
    </Scene>
  )
}

export function PickChatArt() {
  return (
    <Scene action="think">
      <rect className="art-frame" x="96" y="38" width="52" height="62" rx="12" />
      {[52, 69, 86].map((y, i) => (
        <g key={y}>
          {i === 1 ? (
            <rect className="art-accent-soft" x="100" y={y - 7} width="44" height="14" rx="6" />
          ) : null}
          <circle className={i === 1 ? 'art-accent' : 'art-muted'} cx="108" cy={y} r="4.5" />
          <rect className="art-muted" x="116" y={y - 2.5} width={i === 1 ? 22 : 18} height="5" rx="2.5" />
        </g>
      ))}
    </Scene>
  )
}

export function DeniedArt() {
  return (
    <Scene action="raise">
      <path className="art-stroke-accent art-stroke-muted art-shackle" d="M112 66v-8a10 10 0 0 1 20 0v8" />
      <rect className="art-frame" x="102" y="64" width="40" height="34" rx="9" />
      <circle className="art-accent" cx="122" cy="78" r="4.5" />
      <rect className="art-accent" x="120" y="80" width="4" height="9" rx="2" />
    </Scene>
  )
}

export function FailedArt({ costume }: { costume?: MascotCostume } = {}) {
  return (
    <Scene action="error" costume={costume}>
      <path className="art-frame" d="M100 92h34a13 13 0 0 0 1-26 18 18 0 0 0-34-4 15 15 0 0 0-1 30Z" />
      <path className="art-stroke-muted" d="M118 92v6m0 5v4" />
      <rect className="art-muted" x="108" y="74" width="22" height="5" rx="2.5" />
    </Scene>
  )
}

export function NoBotsArt() {
  return (
    <Scene action="wave">
      <rect className="art-frame art-dash" x="96" y="46" width="50" height="50" rx="12" />
      <circle className="art-accent" cx="121" cy="71" r="12" />
      <path className="art-stroke-ink" d="M121 65v12m-6-6h12" />
      <Sparkle x={148} y={40} s={0.7} />
    </Scene>
  )
}

export function NoMembersArt() {
  return (
    <Scene action="wave">
      {[
        [110, 58],
        [134, 58],
        [110, 84],
      ].map(([cx, cy]) => (
        <circle key={`${cx}${cy}`} className="art-muted" cx={cx} cy={cy} r="10" />
      ))}
      <circle className="art-accent" cx="134" cy="84" r="10" />
      <path className="art-stroke-ink art-thin" d="M134 79v10m-5-5h10" />
    </Scene>
  )
}

export function NoNotificationsArt() {
  return (
    <Scene action="sleep">
      <path className="art-frame" d="M104 88h40c-4-4-6-8-6-16v-8a14 14 0 0 0-28 0v8c0 8-2 12-6 16Z" />
      <path className="art-stroke-muted" d="M118 94a6 6 0 0 0 12 0" />
      <circle className="art-muted" cx="124" cy="48" r="3" />
    </Scene>
  )
}

export function NoResultsArt() {
  return (
    <Scene action="ask">
      <path className="art-stroke-accent art-handle" d="M132 84l12 12" />
      <circle className="art-lens" cx="120" cy="72" r="16" />
      <rect className="art-muted" x="112" y="70" width="16" height="4" rx="2" />
    </Scene>
  )
}

export function NoDataArt({ costume }: { costume?: MascotCostume } = {}) {
  return (
    <Scene action="idle" costume={costume}>
      <rect className="art-frame" x="94" y="44" width="54" height="54" rx="12" />
      {[
        [104, 14],
        [116, 24],
        [128, 18],
      ].map(([x, h]) => (
        <rect key={x} className="art-muted" x={x} y={86 - (h ?? 0)} width="8" height={h} rx="2.5" />
      ))}
      <path className="art-stroke-muted art-dash art-thin" d="M102 90h38" />
    </Scene>
  )
}

export function NoMachinesArt() {
  return (
    <Scene action="wait">
      <rect className="art-frame" x="98" y="54" width="46" height="32" rx="6" />
      <rect className="art-muted art-dash" x="104" y="60" width="34" height="20" rx="3" />
      <rect className="art-muted" x="92" y="88" width="58" height="6" rx="3" />
    </Scene>
  )
}

export function NoGroupsArt() {
  return (
    <Scene action="wave">
      <rect className="art-frame" x="94" y="42" width="46" height="30" rx="10" />
      <rect className="art-muted" x="102" y="52" width="26" height="5" rx="2.5" />
      <rect className="art-accent" x="108" y="68" width="42" height="28" rx="10" />
      {[120, 129, 138].map((x) => (
        <circle key={x} className="art-ink" cx={x} cy="82" r="2.4" />
      ))}
    </Scene>
  )
}

export function NoChangesArt() {
  return (
    <Scene action="idle">
      <rect className="art-frame" x="98" y="40" width="44" height="58" rx="10" />
      {[52, 62, 72].map((y, i) => (
        <rect key={y} className="art-muted" x="106" y={y} width={[26, 20, 24][i]} height="5" rx="2.5" />
      ))}
      <circle className="art-accent" cx="140" cy="90" r="11" />
      <path className="art-stroke-ink art-thin" d="M135 90l3.5 3.5 6-7" />
    </Scene>
  )
}

export function ComingSoonArt() {
  return (
    <Scene action="carry">
      <rect className="art-accent-soft" x="100" y="84" width="22" height="12" rx="3" />
      <rect className="art-accent-soft" x="124" y="84" width="22" height="12" rx="3" />
      <rect className="art-accent" x="112" y="70" width="22" height="12" rx="3" />
      <path className="art-stroke-muted art-dash" d="M112 62h22" />
      <Sparkle x={146} y={58} s={0.7} />
    </Scene>
  )
}

export function UnsupportedArt() {
  return (
    <Scene action="ask">
      <path
        className="art-frame"
        d="M100 58h12a6 6 0 1 1 12 0h12v12a6 6 0 1 1 0 12v12h-36V82a6 6 0 1 0 0-12Z"
      />
      <path className="art-stroke-muted art-dash" d="M106 76h24" />
    </Scene>
  )
}

export function NoWorksArt() {
  return (
    <Scene action="wave">
      <rect className="art-frame" x="96" y="44" width="52" height="44" rx="8" />
      <path className="art-muted" d="M102 82l12-15 9 9 6-6 13 12Z" />
      <circle className="art-accent" cx="134" cy="56" r="5" />
      <Sparkle x={150} y={38} s={0.7} />
    </Scene>
  )
}

export function NoPluginsArt() {
  return (
    <Scene action="carry">
      <path
        className="art-frame"
        d="M100 58h12a6 6 0 1 1 12 0h12v12a6 6 0 1 1 0 12v12h-36V82a6 6 0 1 0 0-12Z"
      />
      <circle className="art-accent" cx="142" cy="50" r="10" />
      <path className="art-stroke-ink art-thin" d="M142 45v10m-5-5h10" />
    </Scene>
  )
}

export function NoSchedulesArt() {
  return (
    <Scene action="wait">
      <circle className="art-frame" cx="122" cy="70" r="24" />
      <path className="art-stroke-accent" d="M122 58v12l8 6" />
      {[0, 90, 180, 270].map((deg) => (
        <rect
          key={deg}
          className="art-muted"
          x="120.5"
          y="49"
          width="3"
          height="5"
          rx="1.5"
          transform={`rotate(${deg} 122 70)`}
        />
      ))}
    </Scene>
  )
}

export function NoKnowledgeArt() {
  return (
    <Scene action="think">
      <path className="art-frame" d="M96 50q13-6 26 2v42q-13-8-26-2Z" />
      <path className="art-frame" d="M148 50q-13-6-26 2v42q13-8 26-2Z" />
      {[62, 71, 80].map((y) => (
        <g key={y}>
          <rect className="art-muted" x="102" y={y} width="14" height="4" rx="2" />
          <rect
            className={y === 62 ? 'art-accent-soft' : 'art-muted'}
            x="128"
            y={y}
            width="14"
            height="4"
            rx="2"
          />
        </g>
      ))}
    </Scene>
  )
}

export function NoSecretsArt() {
  return (
    <Scene action="idle">
      <circle className="art-lens" cx="110" cy="70" r="12" />
      <path className="art-stroke-accent" d="M122 70h24m-8 0v8m-8-8v6" />
      <circle className="art-accent" cx="110" cy="70" r="4" />
      <Sparkle x={146} y={50} s={0.7} />
    </Scene>
  )
}

export function NoTabsArt() {
  return (
    <Scene action="idle">
      <rect className="art-frame" x="94" y="44" width="56" height="48" rx="8" />
      <path className="art-stroke-muted art-thin" d="M94 58h56" />
      {[101, 108, 115].map((x) => (
        <circle key={x} className="art-muted" cx={x} cy="51" r="2.4" />
      ))}
      <circle className="art-accent" cx="122" cy="75" r="10" />
      <path className="art-stroke-ink art-thin" d="M122 70v10m-5-5h10" />
    </Scene>
  )
}

export function NoLaterArt() {
  return (
    <Scene action="idle">
      <path className="art-frame" d="M100 40h34a6 6 0 0 1 6 6v52l-23-14-23 14V46a6 6 0 0 1 6-6Z" />
      <circle className="art-accent" cx="140" cy="44" r="11" />
      <path className="art-stroke-ink art-thin" d="M140 38v6l4 3" />
    </Scene>
  )
}
