import type { BotDto } from '@gonggong/protocol'
import { AnimatePresence, m, useReducedMotion } from 'motion/react'
import { SPRING } from '../../lib/motion'
import { botMood, faceOf } from '../bots/avatars'
import { IpPerch } from '../bots/IpFigure'
import { figureOfFace } from '../home/stage/looks'

export function ComposerPerch({
  bots,
  gaze,
  drafting,
}: {
  bots: Pick<BotDto, 'id' | 'name' | 'avatar' | 'followAgent' | 'agentKind' | 'presence'>[]
  gaze?: [number, number]
  drafting?: boolean
}) {
  const reduced = useReducedMotion()
  if (!bots.length) return null
  const width = Math.min(44, 316 / bots.length)
  const step = width * 0.72
  return (
    <div className="composer-perch" aria-hidden="true" data-testid="composer-perch">
      <AnimatePresence>
        {bots.map((b, i) => {
          const rank = bots.length - 1 - i
          const raised = rank % 2 === 1
          return (
            <m.div
              key={b.id}
              className="composer-perch__member"
              style={{ zIndex: raised ? 1 : 2 }}
              initial={reduced ? false : { opacity: 0, x: 14, y: 12, scale: 0.18 }}
              animate={{
                opacity: 1,
                x: -rank * step,
                y: raised ? -9 : 0,
                rotate: raised ? -8 : 5,
                scale: raised ? 0.83 : 1,
              }}
              exit={{ opacity: 0, y: 10, scale: 0.35, transition: { duration: reduced ? 0 : 0.14 } }}
              transition={reduced ? { duration: 0 } : { ...SPRING.bouncy, delay: Math.min(5, i) * 0.025 }}
            >
              <IpPerch
                kind={figureOfFace(faceOf(b))}
                mood={botMood(b)}
                gaze={gaze}
                listening={drafting}
                width={width}
                className="composer-perch__fig"
              />
            </m.div>
          )
        })}
      </AnimatePresence>
    </div>
  )
}
