import type { ArtifactCollaboratorDto } from '@gonggong/protocol'
import { avatarUrl } from '../users/dto.js'

/** Collaborator presence expires after 45s without a heartbeat (clients ping every 20s). */
export const PRESENCE_TTL_MS = 45_000

type PresenceEntry = {
  userId: string
  sessionId: string
  name: string
  avatar: string | null
  since: string
  expiresAt: number
}

/** artifactId → `${userId}:${sessionId}` → active editor entry (in-memory, single server process). */
const active = new Map<string, Map<string, PresenceEntry>>()

function prune(artifactId: string, nowMs: number) {
  const map = active.get(artifactId)
  if (!map) return undefined
  for (const [k, v] of map) if (v.expiresAt <= nowMs) map.delete(k)
  if (!map.size) {
    active.delete(artifactId)
    return undefined
  }
  return map
}

export function touchArtifactPresence(
  artifactId: string,
  user: { id: string; name: string; avatar: string | null },
  sessionId: string,
  isActive: boolean,
  now: Date,
) {
  const nowMs = now.getTime()
  const key = `${user.id}:${sessionId}`
  if (!isActive) {
    const map = active.get(artifactId)
    if (!map) return
    map.delete(key)
    if (!map.size) active.delete(artifactId)
    return
  }
  const map = prune(artifactId, nowMs) ?? new Map<string, PresenceEntry>()
  const prev = map.get(key)
  map.set(key, {
    userId: user.id,
    sessionId,
    name: user.name,
    avatar: avatarUrl(user.avatar),
    since: prev?.since ?? now.toISOString(),
    expiresAt: nowMs + PRESENCE_TTL_MS,
  })
  active.set(artifactId, map)
}

/** Active collaborators currently editing `artifactId`, deduplicated by userId and excluding `excludeUserId`. */
export function listActiveCollaborators(
  artifactId: string,
  excludeUserId: string,
  now: Date,
): ArtifactCollaboratorDto[] {
  const map = prune(artifactId, now.getTime())
  if (!map) return []
  const byUser = new Map<string, ArtifactCollaboratorDto>()
  for (const e of map.values()) {
    if (e.userId === excludeUserId) continue
    const existing = byUser.get(e.userId)
    if (!existing || e.since < existing.since) {
      byUser.set(e.userId, { userId: e.userId, name: e.name, avatar: e.avatar, since: e.since })
    }
  }
  return [...byUser.values()].sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0))
}

export function resetArtifactPresence() {
  active.clear()
}
