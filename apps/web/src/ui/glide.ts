import { useLayoutEffect, useRef } from 'react'
import { motionTiming } from '../lib/motion'
import { reducedMotion } from './presence'

const GLIDE = 'list-glide'

/** Each row's top within `root`, so scrolling between two reads doesn't count as moving. */
const rowTops = (root: HTMLElement, row: string): Map<string | undefined, number> => {
  const top = root.getBoundingClientRect().top
  return new Map(
    [...root.querySelectorAll<HTMLElement>(row)].map((el) => [
      el.dataset.id,
      el.getBoundingClientRect().top - top,
    ]),
  )
}

/**
 * Rows (`row` selector, keyed by `data-id`) glide from where they were when `order` changes (FLIP): a re-sort, or the
 * rows below one that left closing the gap. Old places are read while the old order is still on screen, then each row
 * whose old or new place is within `view` (its scroller selector) slides over with the smooth spring. Reduced motion: none.
 */
export function useListGlide<T extends HTMLElement = HTMLElement>(
  order: string,
  row: string,
  view?: string,
  groupKey?: string,
) {
  const list = useRef<T>(null)
  const seen = useRef(order)
  const seenGroup = useRef(groupKey)
  const before = useRef<Map<string | undefined, number> | null>(null)
  if (seenGroup.current !== groupKey) {
    seenGroup.current = groupKey
    seen.current = order
    before.current = null
  } else if (seen.current !== order) {
    seen.current = order
    // Skip DOM geometry reads completely when reduced motion is active.
    before.current = list.current && !reducedMotion() ? rowTops(list.current, row) : null
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per new order, after it commits
  useLayoutEffect(() => {
    const was = before.current
    before.current = null
    const root = list.current
    if (!was || !root || reducedMotion()) return
    const timing = motionTiming('--spring-smooth')
    if (!timing) return
    const rows = [...root.querySelectorAll<HTMLElement>(row)]
    // Separate cancel -> batch geometry reads -> batch WAAPI writes to prevent layout thrashing on large lists.
    for (const el of rows) for (const a of el.getAnimations?.() ?? []) if (a.id === GLIDE) a.cancel()
    const box = view ? root.closest(view)?.getBoundingClientRect() : undefined
    const top = root.getBoundingClientRect().top
    const moves: { el: HTMLElement; dy: number }[] = []
    for (const el of rows) {
      const from = was.get(el.dataset.id)
      if (from === undefined || !el.animate) continue
      const r = el.getBoundingClientRect()
      const dy = from - (r.top - top)
      if (!dy) continue
      const shown = (y: number) => !box || (y + r.height > box.top && y < box.bottom)
      if (shown(r.top) || shown(r.top + dy)) moves.push({ el, dy })
    }
    for (const { el, dy } of moves) {
      el.animate([{ translate: `0 ${dy}px` }, { translate: '0 0' }], { ...timing, id: GLIDE })
    }
  }, [order])
  return list
}
