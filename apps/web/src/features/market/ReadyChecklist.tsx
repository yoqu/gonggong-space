import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cx } from '../../lib/cx'
import { Icon, type IconName, useLeaving } from '../../ui'

export type CheckEntry = { key: string; icon: IconName; body: ReactNode }

/** How long a step that just got done shows its tick before it goes. */
const DONE_MS = 700

/**
 * The setup steps still to do. A step that drops out (finished here, or elsewhere and seen on a re-check) ticks off in
 * place (`.ui-check-pop`), then leaves (`.ui-leaving`); the steps that stayed keep still.
 */
export function ReadyChecklist({ first, entries }: { first: ReactNode; entries: CheckEntry[] }) {
  const [done, setDone] = useState<{ entry: CheckEntry; at: number }[]>([])
  const last = useRef(entries)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  // Each drop-out of a key gets a new generation, so a timer from an earlier drop-out can't cut a later tick short.
  const gens = useRef(new Map<string, number>())
  const { leaving, leave } = useLeaving()
  useEffect(() => {
    const pending = timers.current
    return () => {
      for (const timer of pending) clearTimeout(timer)
    }
  }, [])
  // Before paint, so a finished step never blinks out for a frame before it ticks off.
  useLayoutEffect(() => {
    const keys = new Set(entries.map((e) => e.key))
    const left = last.current.flatMap((entry, at) => (keys.has(entry.key) ? [] : [{ entry, at }]))
    last.current = entries
    setDone((d) => {
      const kept = d.filter((x) => !keys.has(x.entry.key))
      return left.length || kept.length !== d.length ? [...kept, ...left] : d
    })
    for (const { entry } of left) {
      const gen = (gens.current.get(entry.key) ?? 0) + 1
      gens.current.set(entry.key, gen)
      const timer = setTimeout(() => {
        timers.current.delete(timer)
        // Back to pending on a later re-check: it stays as it is.
        if (gens.current.get(entry.key) !== gen || last.current.some((e) => e.key === entry.key)) return
        leave(entry.key, () => setDone((d) => d.filter((x) => x.entry !== entry)))
      }, DONE_MS)
      timers.current.add(timer)
    }
  }, [entries, leave])

  const shown = entries.map((entry) => ({ entry, done: false }))
  for (const { entry, at } of done) shown.splice(Math.min(at, shown.length), 0, { entry, done: true })
  return (
    <div className="mkt-checklist">
      {first}
      {shown.map(({ entry, done }) => (
        <div
          key={entry.key}
          className={cx(
            'mkt-check-item',
            done && 'mkt-check-item--done',
            done && leaving.has(entry.key) && 'ui-leaving',
          )}
          inert={done || undefined}
        >
          <span className={cx('mkt-check-dot', done && 'mkt-check-dot--ok')} aria-hidden="true">
            {done ? (
              <span className="ui-check-pop">
                <Icon name="check" size={13} weight={2} />
              </span>
            ) : (
              <Icon name={entry.icon} size={13} />
            )}
          </span>
          <div>{entry.body}</div>
        </div>
      ))}
    </div>
  )
}
