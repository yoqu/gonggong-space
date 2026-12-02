import { useEffect } from 'react'

let unsaved = 0

/** Some screen holds changes a reload would lose. */
export const hasUnsaved = () => unsaved > 0

/** Warns before leaving or refreshing the page while unsaved changes exist. */
export function useUnsavedWarn(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    unsaved++
    window.addEventListener('beforeunload', warn)
    return () => {
      unsaved--
      window.removeEventListener('beforeunload', warn)
    }
  }, [dirty])
}
