import type {
  GroupDto,
  GroupNoticeDto,
  GroupParams,
  GroupPrefsReq,
  Tier,
  UpdateGroupReq,
} from '@gonggong/protocol'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api, avatarForm } from '../../lib/api'

const apply = (group: GroupDto) => {
  useWorkspace.getState().applyEvent({ t: 'group.updated', group })
  return group
}
const drop = (groupId: string) => useWorkspace.getState().applyEvent({ t: 'group.removed', groupId })

export const groupsApi = {
  update: (id: string, body: UpdateGroupReq) => api.patch<GroupDto>(`/groups/${id}`, body).then(apply),
  uploadAvatar: (id: string, image: Blob) =>
    api.put<GroupDto>(`/groups/${id}/avatar`, avatarForm(image)).then(apply),
  removeAvatar: (id: string) => api.del<GroupDto>(`/groups/${id}/avatar`).then(apply),
  removeNotice: (id: string) => api.del<GroupDto>(`/groups/${id}/notice`).then(apply),
  notices: (id: string) => api.get<GroupNoticeDto[]>(`/groups/${id}/notices`),
  setRepo: (id: string, body: { url: string; branch: string; workBranch?: string | null }) =>
    api.patch<GroupDto>(`/groups/${id}/repo`, body).then(apply),
  repairBot: (id: string, botId: string) => api.post(`/groups/${id}/bots/${botId}/repair`),
  migrateBotWorktree: (id: string, botId: string) => api.post(`/groups/${id}/bots/${botId}/migrate-worktree`),
  addExtraRepo: (id: string, body: { url: string; branch: string }) =>
    api.post<GroupDto>(`/groups/${id}/repos`, body).then(apply),
  /** The branch, or another URL of the same repo. */
  updateExtraRepo: (id: string, repoId: string, body: { url: string; branch: string }) =>
    api.patch<GroupDto>(`/groups/${id}/repos/${repoId}`, body).then(apply),
  removeExtraRepo: (id: string, repoId: string) =>
    api.del<GroupDto>(`/groups/${id}/repos/${repoId}`).then(apply),
  prefs: (id: string, body: GroupPrefsReq) => api.put<GroupDto>(`/groups/${id}/prefs`, body).then(apply),
  params: (id: string) => api.get<GroupParams>(`/groups/${id}/params`),
  saveParams: (id: string, body: GroupParams) => api.put<GroupParams>(`/groups/${id}/params`, body),
  addMembers: (id: string, userIds: string[]) =>
    api.post<GroupDto>(`/groups/${id}/members`, { userIds }).then(apply),
  removeMember: (id: string, userId: string) =>
    api.del<GroupDto>(`/groups/${id}/members/${userId}`).then(apply),
  setAdmin: (id: string, userId: string, on: boolean) =>
    (on ? api.post<GroupDto> : api.del<GroupDto>)(`/groups/${id}/admins/${userId}`).then(apply),
  addBot: (id: string, botId: string) => api.post<GroupDto>(`/groups/${id}/bots`, { botId }).then(apply),
  recheckBot: (id: string, botId: string) => api.post(`/groups/${id}/bots/${botId}/recheck`),
  /** null follows the bot's own tier; the new state arrives as `group.botState`. */
  setBotTier: (id: string, botId: string, tier: Tier | null) =>
    api.put(`/groups/${id}/bots/${botId}/tier`, { tier }),
  setBotExtraDirs: (id: string, botId: string, dirs: string[]) =>
    api.put(`/groups/${id}/bots/${botId}/extra-dirs`, { dirs }),
  /** The bot's main workspace: a local directory, or null for the managed one; validated by its daemon. */
  bindWorkspace: (id: string, botId: string, path: string | null) =>
    api.put(`/groups/${id}/bots/${botId}/workspace`, { path }),
  /** The owner's local clone of an extra repo, or null for a managed clone. */
  setRepoPath: (id: string, botId: string, repoId: string, path: string | null) =>
    api.put(`/groups/${id}/bots/${botId}/repos/${repoId}`, { path }),
  removeBot: (id: string, botId: string) => api.del<GroupDto>(`/groups/${id}/bots/${botId}`).then(apply),
  /** Partition → force with `baseBotId`'s tree as the first version (§3.5). */
  enableSync: (id: string, baseBotId: string) =>
    api.post<GroupDto>(`/groups/${id}/sync/enable`, { baseBotId }).then(apply),
  disableSync: (id: string) => api.post<GroupDto>(`/groups/${id}/sync/disable`).then(apply),
  leave: (id: string) => api.post(`/groups/${id}/leave`).then(() => drop(id)),
  dissolve: (id: string) => api.post(`/groups/${id}/dissolve`).then(() => drop(id)),
}

/** Summary shown on the 群级参数 row, e.g. 「审批 30 分 · 接力 3 跳」. */
export const paramsSummary = (p: GroupParams) =>
  t('审批 {min} 分 · 接力 {hops} 跳', { min: p.approvalTimeoutMin, hops: p.chainMaxHops })
