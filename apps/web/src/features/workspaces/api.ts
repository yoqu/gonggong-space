import type {
  BotWorkspacesDto,
  CreateWorkspaceInstanceReq,
  RemoveWorkspaceInstanceReq,
  RetryWorkspaceInstanceReq,
  SwitchWorkspaceReq,
  WorkspaceInstanceDto,
} from '@gonggong/protocol'
import { api } from '../../lib/api'

const base = (groupId: string, botId: string) => `/groups/${groupId}/bots/${botId}/workspaces`

/** API helpers for isolated workspace instances and atomic workspace binding switches. */
export const botWorkspacesApi = {
  list: (groupId: string, botId: string) => api.get<BotWorkspacesDto>(base(groupId, botId)),

  create: (groupId: string, botId: string, body: CreateWorkspaceInstanceReq) =>
    api.post<WorkspaceInstanceDto>(base(groupId, botId), body),

  retry: (groupId: string, botId: string, workspaceId: string, body: RetryWorkspaceInstanceReq = {}) =>
    api.post<WorkspaceInstanceDto>(`${base(groupId, botId)}/${workspaceId}/retry`, body),

  cancel: (groupId: string, botId: string, workspaceId: string) =>
    api.post<WorkspaceInstanceDto>(`${base(groupId, botId)}/${workspaceId}/cancel`, {}),

  switchWorkspace: (groupId: string, botId: string, body: SwitchWorkspaceReq) =>
    api.post<BotWorkspacesDto>(`${base(groupId, botId)}/switch`, body),

  remove: (groupId: string, botId: string, workspaceId: string, body: RemoveWorkspaceInstanceReq = {}) =>
    api.post<WorkspaceInstanceDto>(`${base(groupId, botId)}/${workspaceId}/remove`, body),
}
