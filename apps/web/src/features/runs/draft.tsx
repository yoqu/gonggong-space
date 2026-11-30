import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef } from 'react'

type Report = (key: string, has: boolean) => void

const DraftReport = createContext<Report | null>(null)

/** Collects what the cards inside hold unsent (picks, text, attachments), so a host can ask before throwing it away. */
export function DraftScope({ onDraft, children }: { onDraft?: (has: boolean) => void; children: ReactNode }) {
  const held = useRef(new Set<string>())
  const cb = useRef(onDraft)
  cb.current = onDraft
  const report = useMemo<Report>(
    () => (key, has) => {
      const before = held.current.size > 0
      if (has) held.current.add(key)
      else held.current.delete(key)
      const after = held.current.size > 0
      if (before !== after) cb.current?.(after)
    },
    [],
  )
  return <DraftReport.Provider value={onDraft ? report : null}>{children}</DraftReport.Provider>
}

/** Tells the enclosing DraftScope, if any, whether this card holds something unsent. */
export function useReportDraft(key: string, has: boolean) {
  const report = useContext(DraftReport)
  useEffect(() => {
    if (!report) return
    report(key, has)
    return () => report(key, false)
  }, [report, key, has])
}
