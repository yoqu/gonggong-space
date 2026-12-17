import type {
  ArtifactDto,
  ArtifactEditOp,
  ArtifactLink,
  ArtifactRestoreCheckRes,
  ArtifactSealSessionRes,
  ArtifactVersionDetail,
  ArtifactVersionDto,
  ArtifactVersionSummary,
  ArtifactVisibility,
  WebEvent,
} from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { api, errorText } from '../../lib/api'
import { realtime } from '../../lib/realtime'
import { openTab } from '../workbench/open'
import { setActivity } from './activity'
import { resetArtifactPages } from './page'

/** An artifact's details and versions (oldest first), loaded per open tab and refreshed when its card changes. */
export interface ArtifactEntry {
  artifact: ArtifactDto | null
  versions: ArtifactVersionDto[]
  error: string
}

const useStore = create<Record<string, ArtifactEntry>>()(() => ({}))

export async function loadArtifact(id: string) {
  try {
    const [artifact, versions] = await Promise.all([
      api.get<ArtifactDto>(`/artifacts/${id}`),
      api.get<ArtifactVersionDto[]>(`/artifacts/${id}/versions`),
    ])
    useStore.setState({ [id]: { artifact, versions: [...versions].sort((a, b) => a.n - b.n), error: '' } })
    setActivity(id, artifact.activity ?? [])
  } catch (e) {
    useStore.setState((s) => ({
      [id]: { artifact: s[id]?.artifact ?? null, versions: s[id]?.versions ?? [], error: errorText(e) },
    }))
  }
}

/** The artifact a card or message event names. */
const artifactOf = (e: WebEvent) =>
  (e.t === 'message.new' || e.t === 'message.edited') && e.message.card?.type === 'artifact'
    ? e.message.card.artifactId
    : null

/** What is loaded of the artifact, without loading it (tab titles). */
export const useArtifactEntry = (id: string): ArtifactEntry | undefined => useStore((s) => s[id])

/** Loads the artifact and keeps it fresh while mounted. */
export function useArtifact(id: string): ArtifactEntry | undefined {
  const entry = useArtifactEntry(id)
  useEffect(() => {
    void loadArtifact(id)
    // The card is updated in place as versions arrive (plan §5 S2.6), and `artifact.files` fires on publish/restore.
    const off = realtime.subscribe((e) => {
      if (artifactOf(e) === id || (e.t === 'artifact.files' && e.artifactId === id)) void loadArtifact(id)
    })
    const offReconnect = realtime.onReconnect(() => void loadArtifact(id))
    return () => {
      off()
      offReconnect()
    }
  }, [id])
  return entry
}

/** Makes `versionId` the head (Undo/Redo step, or safe restore with auto-backup when `backup: true`). */
export async function restoreVersion(artifactId: string, versionId: string, opts?: { backup?: boolean }) {
  await api.post(
    `/artifacts/${artifactId}/versions/${versionId}/restore`,
    opts?.backup ? { backup: true } : undefined,
  )
  await loadArtifact(artifactId)
}

/** GET /api/artifacts/:id/versions/:vid/restore-check — checks online collaborators and later edits before restoring. */
export const checkRestoreVersion = (artifactId: string, versionId: string) =>
  api.get<ArtifactRestoreCheckRes>(`/artifacts/${artifactId}/versions/${versionId}/restore-check`)

/** POST /api/artifacts/:id/versions/manual — saves a named manual milestone version. */
export async function saveManualVersion(
  artifactId: string,
  label: string,
  opts?: { versionId?: string; sessionId?: string },
) {
  const saved = await api.post<ArtifactVersionSummary>(`/artifacts/${artifactId}/versions/manual`, {
    label,
    ...(opts?.versionId ? { versionId: opts.versionId } : {}),
    ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}),
  })
  await loadArtifact(artifactId)
  return saved
}

/** PATCH /api/artifacts/:id/versions/:vid — renames a manual version milestone. */
export async function renameVersion(artifactId: string, versionId: string, label: string) {
  const updated = await api.patch<ArtifactVersionSummary>(`/artifacts/${artifactId}/versions/${versionId}`, {
    label,
  })
  await loadArtifact(artifactId)
  return updated
}

/** DELETE /api/artifacts/:id/versions/:vid — deletes a manual version milestone. */
export async function deleteVersion(artifactId: string, versionId: string) {
  await api.del<void>(`/artifacts/${artifactId}/versions/${versionId}`)
  await loadArtifact(artifactId)
}

/** POST /api/artifacts/:id/versions/seal — seals an editing session's latest action into an auto-saved version. */
export async function sealEditSession(
  artifactId: string,
  sessionId: string,
  opts?: { keepalive?: boolean; reload?: boolean },
) {
  if (opts?.keepalive) {
    void fetch(`/api/artifacts/${artifactId}/versions/seal`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId }),
      keepalive: true,
    }).catch(() => {})
    return null
  }
  const res = await api.post<ArtifactSealSessionRes>(`/artifacts/${artifactId}/versions/seal`, { sessionId })
  if (opts?.reload && res.sealed) await loadArtifact(artifactId)
  return res
}

/** PUT /api/artifacts/:id/presence — heartbeats active collaborative editing on this artifact. */
export function sendArtifactPresence(
  artifactId: string,
  sessionId: string,
  active: boolean,
  opts?: { keepalive?: boolean },
) {
  if (opts?.keepalive) {
    void fetch(`/api/artifacts/${artifactId}/presence`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, active }),
      keepalive: true,
    }).catch(() => {})
    return
  }
  void api.put(`/artifacts/${artifactId}/presence`, { sessionId, active }).catch(() => {})
}

/** POST /api/artifacts/:id/edits: one new version from `ops` on top of `baseVersionId` (409 when it is not the head). */
export async function editArtifact(
  artifactId: string,
  baseVersionId: string,
  ops: ArtifactEditOp[],
  sessionId?: string,
) {
  try {
    await api.post(
      `/artifacts/${artifactId}/edits`,
      { baseVersionId, ops },
      sessionId ? { 'x-edit-session': sessionId } : undefined,
    )
  } finally {
    await loadArtifact(artifactId)
  }
}

/** PUT /api/artifacts/:id/design-system: sets the design system chosen for an artifact (used before v1). */
export async function setArtifactDesignSystem(artifactId: string, designSystemId: string | null) {
  const artifact = await api.put<ArtifactDto>(`/artifacts/${artifactId}/design-system`, { designSystemId })
  useStore.setState((s) => (s[artifactId] ? { [artifactId]: { ...s[artifactId], artifact } } : {}))
  return artifact
}

/** PUT /api/artifacts/:id/favorites — the member's starred screens. */
export async function setFavorites(artifactId: string, screenIds: string[]) {
  useStore.setState((s) => {
    const e = s[artifactId]
    return e?.artifact ? { [artifactId]: { ...e, artifact: { ...e.artifact, favorites: screenIds } } } : {}
  })
  try {
    const artifact = await api.put<ArtifactDto>(`/artifacts/${artifactId}/favorites`, { screenIds })
    useStore.setState((s) => (s[artifactId] ? { [artifactId]: { ...s[artifactId], artifact } } : {}))
  } catch (e) {
    await loadArtifact(artifactId)
    throw e
  }
}

export type { ArtifactLink }

/** A version's files and links (GET …/versions/:vid), the version's tokens.css when it has one. */
export function useVersionDetail(artifactId: string, versionId: string | null) {
  const [state, setState] = useState<{ detail: ArtifactVersionDetail | null; tokens: string | null }>({
    detail: null,
    tokens: null,
  })
  useEffect(() => {
    if (!versionId) return
    let live = true
    api.get<ArtifactVersionDetail>(`/artifacts/${artifactId}/versions/${versionId}`).then(
      async (detail) => {
        const tokens = detail.files.some((f) => f.path === 'tokens.css')
          ? await readArtifactFile(artifactId, 'tokens.css', versionId).catch(() => null)
          : null
        if (live) setState({ detail, tokens })
      },
      () => live && setState({ detail: null, tokens: null }),
    )
    return () => {
      live = false
    }
  }, [artifactId, versionId])
  return state
}

/** A file of a version as a URL the page can load (images on the canvas; the session cookie goes along). */
export const artifactFileUrl = (artifactId: string, path: string, versionId: string) =>
  `/api/artifacts/${artifactId}/files/${path}?version=${encodeURIComponent(versionId)}`

/** A file of a version as text (the source view; never rendered on the main site). */
export const readArtifactFile = (artifactId: string, path: string, versionId: string) =>
  api.text(`/artifacts/${artifactId}/files/${path}?version=${encodeURIComponent(versionId)}`)

export interface ArtifactPreview {
  previewId: string
  /** The preview site's origin: screens' bridge messages must come from it. */
  origin: string
  url: string
}

/** The artifact's preview site: the head's (`versionId` null) or a past version's, read-only. */
export function useArtifactPreview(artifactId: string, versionId: string | null, enabled: boolean) {
  const [state, setState] = useState<{ preview: ArtifactPreview | null; error: string }>({
    preview: null,
    error: '',
  })
  const [nonce, setNonce] = useState(0)
  const retry = () => setNonce((n) => n + 1)
  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce forces a manual retry
  useEffect(() => {
    if (!enabled) return
    let live = true
    setState({ preview: null, error: '' })
    api.post<ArtifactPreview>(`/artifacts/${artifactId}/preview`, versionId ? { versionId } : {}).then(
      (preview) => live && setState({ preview, error: '' }),
      (e) => live && setState({ preview: null, error: errorText(e) }),
    )
    return () => {
      live = false
    }
  }, [artifactId, versionId, enabled, nonce])
  return { ...state, retry }
}

/** PATCH /api/artifacts/:id — renames the artifact (its card follows). */
export async function renameArtifact(artifactId: string, title: string) {
  const artifact = await api.patch<ArtifactDto>(`/artifacts/${artifactId}`, { title })
  useStore.setState((s) => (s[artifactId] ? { [artifactId]: { ...s[artifactId], artifact } } : {}))
  return artifact
}

/** PUT /api/artifacts/:id/visibility — who may open it (its card follows). */
export async function setArtifactVisibility(artifactId: string, visibility: ArtifactVisibility) {
  const artifact = await api.put<ArtifactDto>(`/artifacts/${artifactId}/visibility`, { visibility })
  useStore.setState((s) => (s[artifactId] ? { [artifactId]: { ...s[artifactId], artifact } } : {}))
  return artifact
}

/** POST /api/artifacts/:id/duplicate — a new artifact in the group from the head version. */
export const duplicateArtifact = (artifactId: string) =>
  api.post<ArtifactDto>(`/artifacts/${artifactId}/duplicate`)

/** POST /api/artifacts/:id/move — to another group (or null to unbind to standalone), preserving versions and share link. */
export async function moveArtifact(artifactId: string, groupId: string | null) {
  const artifact = await api.post<ArtifactDto>(`/artifacts/${artifactId}/move`, { groupId })
  useStore.setState((s) => (s[artifactId] ? { [artifactId]: { ...s[artifactId], artifact } } : {}))
  return artifact
}

/** PUT /api/artifacts/:id/owner — transfers work ownership; previous owner optionally stays as collaborator. */
export async function transferArtifactOwner(artifactId: string, userId: string, keepCollaborator = true) {
  const artifact = await api.put<ArtifactDto>(`/artifacts/${artifactId}/owner`, {
    userId,
    keepCollaborator,
  })
  useStore.setState((s) => (s[artifactId] ? { [artifactId]: { ...s[artifactId], artifact } } : {}))
  return artifact
}

/** POST /api/artifacts/:id/archive — moves work to the recycle bin and revokes public share. */
export const archiveArtifact = (artifactId: string) =>
  api.post<ArtifactDto>(`/artifacts/${artifactId}/archive`)

/** POST /api/artifacts/:id/unarchive — restores a work from the recycle bin (work admin only). */
export const unarchiveArtifact = (artifactId: string) =>
  api.post<ArtifactDto>(`/artifacts/${artifactId}/unarchive`)

/** DELETE /api/artifacts/:id — permanently deletes a work already in the recycle bin (work admin only). */
export const deleteArtifactPermanently = (artifactId: string) => api.del<void>(`/artifacts/${artifactId}`)

/** Artifacts shown on their own page (作品 `/works/:id`): their canvas is already open, outside any workbench. */
const hosted = new Map<string, number>()

/** While mounted, the page shows `artifactId` itself: focusing it opens no workbench tab. Returns the cleanup. */
export function hostArtifact(artifactId: string) {
  hosted.set(artifactId, (hosted.get(artifactId) ?? 0) + 1)
  return () => {
    const n = (hosted.get(artifactId) ?? 1) - 1
    if (n) hosted.set(artifactId, n)
    else hosted.delete(artifactId)
  }
}

/** Opens the artifact's canvas in the workbench; false (and a toast) when the workbench is full. */
export const openArtifact = (artifactId: string, title = '') =>
  hosted.has(artifactId) || openTab({ kind: 'artifact', artifactId, title })

/** Where the canvas goes once it shows: these screens selected and in view, on `versionId` (null: the head). */
export interface ArtifactFocus {
  screenIds: string[]
  versionId: string | null
  /** Bumped per request, so asking for the same place again still moves the canvas there. */
  seq: number
}

const useFocus = create<Record<string, ArtifactFocus>>()(() => ({}))
let focusSeq = 0

/** The canvas's pending focus request, if any; it clears it with `takeArtifactFocus` once done. */
export const useArtifactFocus = (artifactId: string) => useFocus((s) => s[artifactId])
export const takeArtifactFocus = (artifactId: string) =>
  useFocus.setState((s) => {
    const { [artifactId]: _, ...rest } = s
    return rest
  }, true)

/**
 * Opens the artifact's canvas on `screenIds` (a deep link, a message's context, a run's changed screens); a past
 * `versionId` is shown read-only.
 */
export function focusArtifact(
  artifactId: string,
  o: { screenIds?: string[]; versionId?: string | null; title?: string } = {},
) {
  useFocus.setState({
    [artifactId]: { screenIds: o.screenIds ?? [], versionId: o.versionId ?? null, seq: ++focusSeq },
  })
  return openArtifact(artifactId, o.title)
}

/** The page link that opens the artifact on these screens: `/g/<group>?artifact=<id>&screens=<a,b>`. */
export const artifactLink = (groupId: string, artifactId: string, screenIds: string[] = []) =>
  `${location.origin}/g/${groupId}?${new URLSearchParams({
    artifact: artifactId,
    ...(screenIds.length ? { screens: screenIds.join(',') } : {}),
  })}`

/** Tests: forget loaded artifacts. */
export function resetArtifacts() {
  useStore.setState({}, true)
  useFocus.setState({}, true)
  resetArtifactPages()
}
