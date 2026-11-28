import { useRef } from 'react'
import { useListGlide } from '../ui/glide'

/** While `held` (the pointer is over the list) rows keep their places so a click lands where it aimed; newcomers go last. */
export function useHeldOrder<R extends { id: string }>(list: R[], held: boolean) {
  const shown = useRef<string[]>([])
  if (!held) {
    shown.current = list.map((g) => g.id)
    return list
  }
  const at = new Map(shown.current.map((id, i) => [id, i]))
  const place = (r: R) => at.get(r.id) ?? at.size
  return [...list].sort((a, b) => place(a) - place(b))
}

/** Conversation rows a new message re-sorted glide from where they were (shared `useListGlide`). */
export const useReorderGlide = (order: string) => useListGlide(order, '.pn-conv[data-id]', '.sidebar__scroll')
