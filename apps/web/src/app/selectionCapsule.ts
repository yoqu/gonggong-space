import { useLayoutEffect, useRef } from 'react'

/** Layout offset of `item` within `root` (immune to WAAPI `list-glide` and CSS transforms), or null if detached. */
function layoutOffset(item: HTMLElement, root: HTMLElement): { y: number; h: number } | null {
  let y = 0
  let node: HTMLElement | null = item
  while (node && node !== root) {
    y += node.offsetTop
    const parent = node.offsetParent as HTMLElement | null
    if (parent && parent !== root) y += parent.clientTop
    node = parent
  }
  return node === root ? { y, h: item.offsetHeight } : null
}

/**
 * Positions the selection capsule under the current conversation so it slides between rows.
 * `at` is the current row's place in the list: rows reordering around it move it without resizing anything.
 * `layoutKey` covers filter/section changes where the active row keeps its index (`at`) while rows above shift.
 */
export function useSelectionCapsule(pathname: string, at: number, layoutKey = '') {
  const scroll = useRef<HTMLDivElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when route, row index or list layout changes
  useLayoutEffect(() => {
    const el = scroll.current
    if (!el) return
    let disposed = false
    const watched = new WeakSet<Animation>()
    const measure = () => {
      if (disposed) return
      const item = el.querySelector<HTMLElement>('.pn-conv[aria-current="page"]')
      if (!item) {
        el.style.setProperty('--capsule-y', '0px')
        el.style.setProperty('--capsule-h', '0px')
        return
      }
      const layout = layoutOffset(item, el)
      if (layout) {
        el.style.setProperty('--capsule-y', `${layout.y}px`)
        el.style.setProperty('--capsule-h', `${layout.h}px`)
        return
      }
      // Fallback when `el` is not an offsetParent (e.g. jsdom): measure visual rect and re-check after WAAPI settles.
      const box = item.getBoundingClientRect()
      const y = box.top - el.getBoundingClientRect().top + el.scrollTop
      el.style.setProperty('--capsule-y', `${y}px`)
      el.style.setProperty('--capsule-h', `${box.height}px`)
      for (const anim of item.getAnimations?.() ?? []) {
        if (watched.has(anim)) continue
        watched.add(anim)
        void anim.finished.then(
          () => measure(),
          () => measure(),
        )
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    // The content box resizes whenever rows above the current one appear or go (setup guide, filter, 已完成 fold).
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    // An unfolded section's rows ease in from above; measured mid-way, the capsule would stay offset.
    el.addEventListener('animationend', measure)
    return () => {
      disposed = true
      ro.disconnect()
      el.removeEventListener('animationend', measure)
    }
  }, [pathname, at, layoutKey])
  return scroll
}
