import { type RefObject, useEffect } from 'react'

/** On phones the menu is a horizontal scroll strip: center the active item (`aria-current="page"`) after layout. */
export function useActiveNavScroll(ref: RefObject<HTMLElement | null>, active: unknown) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-centers whenever the active item changes
  useEffect(() => {
    const scrollActive = () => {
      const nav = ref.current
      const item = nav?.querySelector<HTMLElement>('[aria-current="page"]')
      if (!nav || !item) return
      if (nav.scrollWidth > nav.clientWidth && typeof nav.scrollTo === 'function') {
        const left = Math.max(0, item.offsetLeft - (nav.clientWidth - item.offsetWidth) / 2)
        nav.scrollTo({ left, behavior: 'instant' })
      } else {
        item.scrollIntoView?.({ block: 'nearest', inline: 'center' })
      }
    }
    scrollActive()
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(scrollActive) : 0
    return () => {
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
    }
  }, [active])
}
