import { useLayoutEffect, useState } from 'react'

const revealed = new Set<string>()

/** Rows stagger in only the first time a list arrives in this page session; coming back to the tab just fades. */
export function useFirstReveal(key: string, ready: boolean) {
  const [intro] = useState(() => !revealed.has(key))
  useLayoutEffect(() => {
    if (ready) revealed.add(key)
  }, [key, ready])
  return intro
}
