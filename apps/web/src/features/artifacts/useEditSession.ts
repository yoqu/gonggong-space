import type { ArtifactEditOp } from '@gonggong/protocol'
import { useCallback, useEffect, useRef } from 'react'
import { editArtifact, sealEditSession, sendArtifactPresence } from './store'

/** Split continuous editing sessions into a new auto-saved version every 30 minutes. */
export const EDIT_AUTO_SPLIT_MS = 30 * 60_000
/** Heartbeat interval for active collaborator detection (server TTL is 45s). */
const PRESENCE_INTERVAL_MS = 20_000
/** Check cadence for the 30-minute continuous editing auto-split. */
const SPLIT_CHECK_MS = 60_000

const newSessionId = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

/**
 * Manages one prototype editing session:
 * - attaches a stable `sessionId` to every per-step edit
 * - auto-splits into an `'auto'` version after 30 minutes of continuous editing
 * - seals the session into an `'auto'` version on manual exit or page unload
 * - heartbeats active collaborator presence while editable and active
 */
export function useEditSession({
  artifactId,
  enabled,
  active,
  readOnly,
}: {
  artifactId: string
  /** True for editable prototype artifacts (false for sites or view-only users). */
  enabled: boolean
  active: boolean
  readOnly: boolean
}) {
  const sessionIdRef = useRef<string>(newSessionId())
  const dirtyRef = useRef(false)
  const firstEditAtRef = useRef<number | null>(null)
  const artifactRef = useRef(artifactId)

  // Reset session state if the tab ever switches artifactId.
  if (artifactRef.current !== artifactId) {
    artifactRef.current = artifactId
    sessionIdRef.current = newSessionId()
    dirtyRef.current = false
    firstEditAtRef.current = null
  }

  const rotateSession = useCallback(() => {
    sessionIdRef.current = newSessionId()
    dirtyRef.current = false
    firstEditAtRef.current = null
  }, [])

  const sealNow = useCallback(
    async (opts?: { keepalive?: boolean; reload?: boolean }) => {
      if (!dirtyRef.current) return
      const sid = sessionIdRef.current
      rotateSession()
      try {
        await sealEditSession(artifactId, sid, opts)
      } catch {
        // Unsealed actions are already persisted in the DB and will still display in the timeline.
      }
    },
    [artifactId, rotateSession],
  )

  const editWithSession = useCallback(
    async (baseVersionId: string, ops: ArtifactEditOp[]) => {
      if (
        dirtyRef.current &&
        firstEditAtRef.current &&
        Date.now() - firstEditAtRef.current >= EDIT_AUTO_SPLIT_MS
      ) {
        await sealNow({ reload: false })
      }
      const sid = sessionIdRef.current
      await editArtifact(artifactId, baseVersionId, ops, sid)
      dirtyRef.current = true
      if (firstEditAtRef.current === null) firstEditAtRef.current = Date.now()
    },
    [artifactId, sealNow],
  )

  // Periodic 30-minute auto-split while the editor stays open with edits.
  useEffect(() => {
    if (!enabled) return
    const timer = window.setInterval(() => {
      if (
        dirtyRef.current &&
        firstEditAtRef.current &&
        Date.now() - firstEditAtRef.current >= EDIT_AUTO_SPLIT_MS
      ) {
        void sealNow({ reload: true })
      }
    }, SPLIT_CHECK_MS)
    return () => window.clearInterval(timer)
  }, [enabled, sealNow])

  // Seal on unmount or page unload (manual exit auto-saves as an auto version).
  useEffect(() => {
    if (!enabled) return
    const onUnload = () => {
      if (dirtyRef.current) void sealNow({ keepalive: true })
    }
    window.addEventListener('pagehide', onUnload)
    return () => {
      window.removeEventListener('pagehide', onUnload)
      if (dirtyRef.current) void sealNow({ keepalive: true })
    }
  }, [enabled, sealNow])

  // Presence heartbeat for Modao-style collaborator conflict detection before restoring.
  useEffect(() => {
    if (!enabled || !active || readOnly) return
    const sid = sessionIdRef.current
    sendArtifactPresence(artifactId, sid, true)
    const timer = window.setInterval(() => {
      sendArtifactPresence(artifactId, sessionIdRef.current, true)
    }, PRESENCE_INTERVAL_MS)
    const onUnload = () => sendArtifactPresence(artifactId, sessionIdRef.current, false, { keepalive: true })
    window.addEventListener('pagehide', onUnload)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('pagehide', onUnload)
      sendArtifactPresence(artifactId, sessionIdRef.current, false, { keepalive: true })
    }
  }, [artifactId, enabled, active, readOnly])

  return {
    getSessionId: () => sessionIdRef.current,
    editWithSession,
    sealNow,
    onManualSaved: rotateSession,
  }
}
