import { AnimatePresence, m } from 'motion/react'
import { useEffect, useState } from 'react'
import { t } from '../../i18n'
import { SPRING, STAGGER, TRANSITION } from '../../lib/motion'
import { Button, Icon } from '../../ui'
import type { ReleaseNote } from './notes'
import { startUpdates, useUpdates } from './watch'
import './updates.css'

const FOLDED = 4

const enter = {
  initial: { opacity: 0, x: 24, scale: 0.96 },
  animate: { opacity: 1, x: 0, scale: 1, transition: SPRING.smooth },
  exit: { opacity: 0, x: 12, scale: 0.98, transition: TRANSITION.fadeOut },
}

function Changes({ notes, onClose }: { notes: ReleaseNote[]; onClose: () => void }) {
  const [open, setOpen] = useState(false)
  const shown = open ? notes : notes.slice(0, FOLDED)
  return (
    <m.section layout className="gg-update" aria-label={t('共工已更新')} {...enter}>
      <header className="gg-update__head">
        <m.span
          className="gg-update__icon gg-update__icon--done"
          initial={{ scale: 0.4, rotate: -30 }}
          animate={{ scale: 1, rotate: 0, transition: { ...SPRING.bouncy, delay: 0.12 } }}
        >
          <Icon name="star" />
        </m.span>
        <h2 className="gg-update__title">{t('共工已更新')}</h2>
        <button type="button" className="gg-update__close" aria-label={t('关闭')} onClick={onClose}>
          <Icon name="xmark" size={10} weight={2.2} />
        </button>
      </header>
      <m.ul layout className="gg-update__list">
        <AnimatePresence initial={true}>
          {shown.map((n, i) => (
            <m.li
              key={n.sha}
              layout
              className="gg-update__item"
              data-kind={n.kind}
              initial={{ opacity: 0, y: 6 }}
              animate={{
                opacity: 1,
                y: 0,
                transition: { ...TRANSITION.data, delay: 0.18 + STAGGER.delay(i % FOLDED) },
              }}
              exit={{ opacity: 0, transition: TRANSITION.fadeOut }}
            >
              <span className="gg-update__kind">{n.kind === 'feat' ? t('新功能') : t('修复')}</span>
              <span className="gg-update__text">{n.text}</span>
            </m.li>
          ))}
        </AnimatePresence>
      </m.ul>
      {notes.length > FOLDED ? (
        <m.div layout className="gg-update__foot">
          <Button variant="plain" size="small" onClick={() => setOpen(!open)}>
            {open ? t('收起') : t('全部 {n} 项', { n: notes.length })}
          </Button>
        </m.div>
      ) : null}
    </m.section>
  )
}

/** Top-right cards (clear of the composer): a newer build waiting for a reload, and what changed after one. */
export function UpdateCards() {
  const { pending, notes, hidePending } = useUpdates()
  useEffect(() => startUpdates(), [])
  return (
    <div className="gg-updates" aria-live="polite">
      <AnimatePresence>
        {pending && !hidePending ? (
          <m.section key="pending" layout className="gg-update" aria-label={t('共工有新版本')} {...enter}>
            <header className="gg-update__head">
              <m.span
                className="gg-update__icon"
                initial={{ rotate: -180 }}
                animate={{ rotate: 0, transition: { ...SPRING.smooth, delay: 0.1 } }}
              >
                <Icon name="arrow-clockwise" />
              </m.span>
              <h2 className="gg-update__title">{t('共工有新版本')}</h2>
              <Button variant="primary" size="small" onClick={() => location.reload()}>
                {t('刷新')}
              </Button>
              <button
                type="button"
                className="gg-update__close"
                aria-label={t('关闭')}
                onClick={() => useUpdates.setState({ hidePending: true })}
              >
                <Icon name="xmark" size={10} weight={2.2} />
              </button>
            </header>
          </m.section>
        ) : null}
        {notes ? (
          <Changes key="notes" notes={notes} onClose={() => useUpdates.setState({ notes: null })} />
        ) : null}
      </AnimatePresence>
    </div>
  )
}
