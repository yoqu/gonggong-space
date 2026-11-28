import { AnimatePresence, m } from 'motion/react'
import { Fragment } from 'react'
import { TRANSITION } from '../../lib/motion'
import { Emoji } from '../../ui'
import { UserCardTrigger } from '../users'
import { type ReactionTarget, toggleReaction, useReactions } from './store'
import './reactions.css'
import { t } from '../../i18n'

// As `.ui-pop-in`: grows from .92 without overshoot; opacity rides the fades so it survives reduced motion.
const POP = { opacity: 0, scale: 0.92 }
const SHOW = { opacity: 1, scale: 1, transition: { ...TRANSITION.snappy, opacity: TRANSITION.fadeIn } }
const HIDE = { ...POP, transition: { ...TRANSITION.snappy, opacity: TRANSITION.fadeOut } }
/** Feishu shows up to three reactor names, then the total. */
const SHOWN = 3

/** Emoji pills under a message with who reacted; clicking the emoji toggles mine. Renders nothing without reactions. */
export function ReactionBar({ message }: { message: ReactionTarget }) {
  const reactions = useReactions(message)
  return (
    <AnimatePresence initial={false}>
      {reactions.length ? (
        <m.div
          key="bar"
          className="pn-reactions reaction-bar"
          role="group"
          aria-label={t('表情回应')}
          initial={POP}
          animate={SHOW}
          exit={HIDE}
        >
          <AnimatePresence initial={false} mode="popLayout">
            {reactions.map((r) => (
              <m.div
                key={r.emoji}
                layout
                className="pn-reaction reaction-pill"
                data-mine={r.mine || undefined}
                initial={POP}
                animate={SHOW}
                exit={HIDE}
                transition={TRANSITION.snappy}
              >
                <button
                  type="button"
                  className="reaction-pill__emoji"
                  aria-pressed={r.mine}
                  aria-label={`${r.emoji} ${r.count}`}
                  onClick={() => void toggleReaction(message.id, reactions, r.emoji)}
                >
                  <Emoji char={r.emoji} />
                </button>
                <span className="reaction-pill__users">
                  {r.users.slice(0, SHOWN).map((u, i) => (
                    <Fragment key={u.id}>
                      {i ? t('、') : null}
                      <UserCardTrigger
                        userId={u.id}
                        groupId={message.groupId}
                        className="reaction-pill__user"
                      >
                        {u.name}
                      </UserCardTrigger>
                    </Fragment>
                  ))}
                  {r.count > SHOWN ? t(' 等 {n} 人', { n: r.count }) : null}
                </span>
              </m.div>
            ))}
          </AnimatePresence>
        </m.div>
      ) : null}
    </AnimatePresence>
  )
}
