import {
  type CreateDesignSystemReq,
  type CreateGroupDesignSystemReq,
  type CreationStep,
  createsArtifacts,
  type DesignSystemCatalogDto,
  type DesignSystemDto,
  type GroupDesignSystemDto,
  type GroupPluginDto,
  type MessageDto,
  type UpdateDesignSystemReq,
} from '@gonggong/protocol'
import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { ApiError, api, errorText } from '../../lib/api'
import type { CreationDraft } from './model'

/**
 * Each group's plugins (GET /groups/:id/plugins), loaded on first use. Empty while the master switch is off, and
 * also on 404 (an older server without the endpoint): the chat then looks exactly as without plugins.
 */
export const usePluginStore = create<{
  lists: Record<string, GroupPluginDto[]>
  errors: Record<string, string | null>
}>()(() => ({ lists: {}, errors: {} }))
const loading = new Set<string>()

export function loadPlugins(groupId: string) {
  if (loading.has(groupId)) return
  loading.add(groupId)
  usePluginStore.setState((s) => ({ errors: { ...s.errors, [groupId]: null } }))
  api
    .get<GroupPluginDto[]>(`/groups/${groupId}/plugins`)
    .then(
      (list) =>
        usePluginStore.setState((s) => ({
          lists: { ...s.lists, [groupId]: list },
          errors: { ...s.errors, [groupId]: null },
        })),
      (e) =>
        usePluginStore.setState((s) =>
          // Older servers lack this endpoint (404): degrade silently to an empty list.
          e instanceof ApiError && e.status === 404
            ? {
                lists: { ...s.lists, [groupId]: [] },
                errors: { ...s.errors, [groupId]: null },
              }
            : { errors: { ...s.errors, [groupId]: errorText(e) } },
        ),
    )
    .finally(() => loading.delete(groupId))
}

/** Undefined until loaded. */
export function useGroupPlugins(groupId: string) {
  const list = usePluginStore((s) => s.lists[groupId])
  const error = usePluginStore((s) => s.errors[groupId] ?? null)
  useEffect(() => {
    if (list === undefined && !error) loadPlugins(groupId)
  }, [groupId, list, error])
  return list
}

export function useGroupPluginsError(groupId: string) {
  return usePluginStore((s) => s.errors[groupId] ?? null)
}

/**
 * Plugins turned on in the group, connectors aside (on everywhere by default, they have the composer's own menu).
 * Reads what the chat view (useGroupPlugins) loaded.
 */
export function useEnabledPlugins(groupId: string) {
  const list = usePluginStore((s) => s.lists[groupId])
  return useMemo(
    () => list?.filter((p) => p.enabledInGroup && p.manifest.category !== 'connector') ?? [],
    [list],
  )
}

/** What 创作 offers: enabled plugins with a creation skill (tool-only plugins have none). */
export function useCreationPlugins(groupId: string) {
  const list = usePluginStore((s) => s.lists[groupId])
  return useMemo(() => list?.filter((p) => p.enabledInGroup && createsArtifacts(p.manifest)) ?? [], [list])
}

function putPlugin(groupId: string, p: GroupPluginDto) {
  usePluginStore.setState((s) => ({
    lists: { ...s.lists, [groupId]: (s.lists[groupId] ?? []).map((x) => (x.id === p.id ? p : x)) },
  }))
}

export async function togglePlugin(groupId: string, pluginId: string, enabled: boolean) {
  putPlugin(groupId, await api.put<GroupPluginDto>(`/groups/${groupId}/plugins/${pluginId}`, { enabled }))
}

export const createInGroup = (groupId: string, body: unknown) =>
  api.post<MessageDto>(`/groups/${groupId}/creations`, body)

export const dismissDraft = (groupId: string, messageId: string) =>
  api.post<void>(`/groups/${groupId}/creation-drafts/${messageId}/dismiss`, {})

/** The open 创作 panel: a plugin to preselect, or a whole draft to start from (改参数重做, a bot's 创作确认卡). */
export interface CreationOpen {
  groupId: string
  pluginId?: string
  draft?: CreationDraft
  step?: CreationStep
}
export const useCreation = create<{ open: CreationOpen | null }>()(() => ({ open: null }))
export const openCreation = (open: CreationOpen) => useCreation.setState({ open })
export const closeCreation = () => useCreation.setState({ open: null })

/** Design systems the group imported (「导入我的设计」), loaded when a prompt-first composer opens. */
const useDesignSystems = create<{ lists: Record<string, GroupDesignSystemDto[]> }>()(() => ({
  lists: {},
}))
const setDesignSystems = (groupId: string, list: GroupDesignSystemDto[]) =>
  useDesignSystems.setState((s) => ({ lists: { ...s.lists, [groupId]: list } }))

export function useGroupDesignSystems(groupId: string | undefined) {
  const list = useDesignSystems((s) => (groupId ? s.lists[groupId] : undefined))
  useEffect(() => {
    if (!groupId) return
    api.get<GroupDesignSystemDto[]>(`/groups/${groupId}/design-systems`).then(
      (l) => setDesignSystems(groupId, l),
      () => setDesignSystems(groupId, []),
    )
  }, [groupId])
  return list ?? []
}

export async function importDesignSystem(groupId: string, body: CreateGroupDesignSystemReq) {
  const ds = await api.post<GroupDesignSystemDto>(`/groups/${groupId}/design-systems`, body)
  setDesignSystems(groupId, [ds, ...(useDesignSystems.getState().lists[groupId] ?? [])])
  return ds
}

export async function deleteDesignSystem(groupId: string, id: string) {
  await api.del(`/groups/${groupId}/design-systems/${id}`)
  setDesignSystems(
    groupId,
    (useDesignSystems.getState().lists[groupId] ?? []).filter((d) => d.id !== id),
  )
}

// ── Team design systems (GET /api/design-systems) ────────────────────────────

const EMPTY_CATALOG: DesignSystemCatalogDto = { presets: [], team: [], legacyGroups: [] }
const useTeamDsStore = create<{
  catalog: DesignSystemCatalogDto | null
  loading: boolean
  error: string
}>()(() => ({ catalog: null, loading: false, error: '' }))

/** Tests: forget loaded team design systems. */
export const resetTeamDesignSystems = () =>
  useTeamDsStore.setState({ catalog: null, loading: false, error: '' })

export async function loadTeamDesignSystems(force = false) {
  const s = useTeamDsStore.getState()
  if (s.loading || (!force && s.catalog !== null)) return
  useTeamDsStore.setState({ loading: true, error: '' })
  try {
    const catalog = await api.get<DesignSystemCatalogDto>('/design-systems')
    useTeamDsStore.setState({ catalog, loading: false, error: '' })
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      useTeamDsStore.setState({ catalog: EMPTY_CATALOG, loading: false, error: '' })
    } else {
      useTeamDsStore.setState({ loading: false, error: errorText(e) })
    }
  }
}

export function useTeamDesignSystems() {
  const catalog = useTeamDsStore((s) => s.catalog)
  const loading = useTeamDsStore((s) => s.loading)
  const error = useTeamDsStore((s) => s.error)
  useEffect(() => {
    if (catalog === null && !loading && !error) void loadTeamDesignSystems()
  }, [catalog, loading, error])
  return {
    catalog: catalog ?? EMPTY_CATALOG,
    loaded: catalog !== null,
    loading,
    error,
    reload: () => loadTeamDesignSystems(true),
  }
}

export async function createTeamDesignSystem(body: CreateDesignSystemReq) {
  const ds = await api.post<DesignSystemDto>('/design-systems', body)
  useTeamDsStore.setState((s) => ({
    catalog: {
      ...(s.catalog ?? EMPTY_CATALOG),
      team: [ds, ...(s.catalog?.team ?? [])],
    },
  }))
  return ds
}

export async function updateTeamDesignSystem(id: string, body: UpdateDesignSystemReq) {
  const ds = await api.patch<DesignSystemDto>(`/design-systems/${id}`, body)
  useTeamDsStore.setState((s) => ({
    catalog: {
      ...(s.catalog ?? EMPTY_CATALOG),
      team: (s.catalog?.team ?? []).map((x) => (x.id === ds.id ? ds : x)),
    },
  }))
  return ds
}

export async function deleteTeamDesignSystem(id: string) {
  await api.del(`/design-systems/${id}`)
  useTeamDsStore.setState((s) => ({
    catalog: {
      ...(s.catalog ?? EMPTY_CATALOG),
      team: (s.catalog?.team ?? []).filter((x) => x.id !== id),
    },
  }))
}

export async function promoteDesignSystem(id: string) {
  const ds = await api.post<DesignSystemDto>(`/design-systems/${id}/promote`, {})
  useTeamDsStore.setState((s) => ({
    catalog: {
      ...(s.catalog ?? EMPTY_CATALOG),
      team: [ds, ...(s.catalog?.team ?? []).filter((x) => x.id !== ds.id)],
      legacyGroups: (s.catalog?.legacyGroups ?? []).filter((x) => x.id !== ds.id),
    },
  }))
  return ds
}
