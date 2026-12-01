import { forwardRef, type Ref } from 'react'
import { t } from '../../../i18n'

/*
 * 「共工空间」wordmark, traced stroke by stroke from the chosen concept (direction B, 共字君Codex 2026-12-01): 共工 in
 * the brand blue, 空间 in the amber, matching the two g's; round caps, one stroke weight; an orbit arc, two sparks and
 * two dots around it. The dot inside 间 is a pupil that looks where the mark's eyes look. Units: the concept image's
 * 2000-wide frame.
 */

const BLUE = [
  // 共
  'M476 216V372',
  'M600 216V372',
  'M420 268H655',
  'M405 372H670',
  'M474 432Q450 456 420 476',
  'M600 432Q628 456 655 476',
  // 工
  'M750 243H950',
  'M850 243V460',
  'M730 460H970',
]
const AMBER = [
  // 空
  'M1166 214V238',
  'M1046 292V276Q1046 256 1066 256H1270Q1290 256 1290 276V292',
  'M1114 300Q1084 322 1050 340',
  'M1212 300Q1246 322 1286 340',
  'M1086 380H1250',
  'M1166 380V466',
  'M1046 466H1290',
  // 间
  'M1392 214L1414 238',
  'M1370 290V474',
  'M1470 236H1576Q1614 236 1614 274V440Q1614 474 1576 474H1560',
  'M1462 320Q1462 302 1480 302H1528Q1546 302 1546 320V408Q1546 426 1528 426H1480Q1462 426 1462 408Z',
]
const STROKES = [...BLUE.map((d) => ({ d, c: 'blue' })), ...AMBER.map((d) => ({ d, c: 'amber' }))]
const SPARK = (x: number, y: number, r: number) =>
  `M${x} ${y - r}Q${x + r * 0.18} ${y - r * 0.18} ${x + r} ${y}Q${x + r * 0.18} ${y + r * 0.18} ${x} ${y + r}Q${x - r * 0.18} ${y + r * 0.18} ${x - r} ${y}Q${x - r * 0.18} ${y - r * 0.18} ${x} ${y - r}Z`

/** The pupil's rest point and how far it may travel inside 间's inner box. */
export const PUPIL = { x: 1504, y: 364, dx: 20, dy: 34 }

export const Wordmark = forwardRef(function Wordmark(
  { flash }: { flash: number },
  pupil: Ref<SVGCircleElement>,
) {
  return (
    <svg className="home-wordmark" viewBox="290 120 1440 470" role="img" aria-label={t('共工空间')}>
      <g className="home-wordmark__orbit" fill="none" strokeLinecap="round">
        <path pathLength={1} d="M852 188Q1300 66 1570 186" strokeWidth={6} />
        <path pathLength={1} d="M356 396C282 468 330 556 462 557Q790 575 1040 514" strokeWidth={6} />
      </g>
      <g strokeLinecap="round" strokeLinejoin="round" fill="none" strokeWidth={48}>
        {STROKES.map((s, i) => (
          <path
            key={s.d}
            className={`home-wordmark__stroke is-${s.c}`}
            pathLength={1}
            d={s.d}
            style={{ animationDelay: `${180 + i * 34}ms` }}
          />
        ))}
      </g>
      <circle ref={pupil} className="home-wordmark__pupil" cx={PUPIL.x} cy={PUPIL.y} r={17} />
      <g className="home-wordmark__sparks" key={flash} data-flash={flash > 0 || undefined}>
        <path className="home-wordmark__spark is-amber" d={SPARK(376, 168, 34)} />
        <path className="home-wordmark__spark is-amber" d={SPARK(1680, 514, 30)} />
        <circle className="home-wordmark__dot is-blue" cx={1626} cy={152} r={11} />
        <circle className="home-wordmark__dot is-blue" cx={462} cy={557} r={17} />
      </g>
    </svg>
  )
})
