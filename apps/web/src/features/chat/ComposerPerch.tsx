import type { BotDto } from '@gonggong/protocol'
import { botMood, faceOf } from '../bots/avatars'
import { IpPerch } from '../bots/IpFigure'
import { figureOfFace } from '../home/stage/looks'

const MAX_PERCH = 2

/**
 * Peeking IP 2.0 figures perched on the top-right border of the chat composer.
 * Shows the DM bot (always) or up to 2 @mentioned bots in a group chat, eyes subtly tracking typing progress.
 */
export function ComposerPerch({
  bots,
  gaze,
}: {
  bots: Pick<BotDto, 'id' | 'name' | 'avatar' | 'followAgent' | 'agentKind' | 'presence'>[]
  gaze?: [number, number]
}) {
  if (!bots.length) return null
  const shown = bots.slice(0, MAX_PERCH)
  return (
    <div className="composer-perch" aria-hidden="true" data-testid="composer-perch">
      {shown.map((b) => (
        <IpPerch
          key={b.id}
          kind={figureOfFace(faceOf(b))}
          mood={botMood(b)}
          gaze={gaze}
          width={42}
          className="composer-perch__fig"
        />
      ))}
    </div>
  )
}
