import {
  type BotWorkspacesDto,
  CreateWorkspaceInstanceReq,
  RemoveWorkspaceInstanceReq,
  RetryWorkspaceInstanceReq,
  SwitchWorkspaceReq,
  type WorkspaceInstanceDto,
} from '@gonggong/protocol'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { requireUser } from '../auth/session.js'
import { requireMember } from '../groups/service.js'
import {
  cancelWorkspaceInstance,
  createWorkspaceInstance,
  listBotWorkspaces,
  removeWorkspaceInstance,
  retryWorkspaceInstance,
  switchWorkspace,
} from './instances.js'

/** Web endpoints for managing isolated workspace instances and switching bot workspace bindings. */
export function workspaceInstanceRoutes(ctx: Ctx) {
  return async (app: FastifyInstance) => {
    app.get<{ Params: { id: string; botId: string } }>(
      '/api/groups/:id/bots/:botId/workspaces',
      async (req): Promise<BotWorkspacesDto> => {
        const me = await requireUser(ctx, req)
        const { group } = await requireMember(ctx, req.params.id, me.id)
        return listBotWorkspaces(ctx, group, req.params.botId, me.id)
      },
    )

    app.post<{ Params: { id: string; botId: string } }>(
      '/api/groups/:id/bots/:botId/workspaces',
      async (req): Promise<WorkspaceInstanceDto> => {
        const me = await requireUser(ctx, req)
        const { group } = await requireMember(ctx, req.params.id, me.id)
        const body = CreateWorkspaceInstanceReq.parse(req.body)
        return createWorkspaceInstance(ctx, { userId: me.id, group, rawBotId: req.params.botId, body })
      },
    )

    app.post<{ Params: { id: string; botId: string; workspaceId: string } }>(
      '/api/groups/:id/bots/:botId/workspaces/:workspaceId/retry',
      async (req): Promise<WorkspaceInstanceDto> => {
        const me = await requireUser(ctx, req)
        const { group } = await requireMember(ctx, req.params.id, me.id)
        const body = RetryWorkspaceInstanceReq.parse(req.body ?? {})
        return retryWorkspaceInstance(ctx, {
          userId: me.id,
          group,
          rawBotId: req.params.botId,
          workspaceId: req.params.workspaceId,
          body,
        })
      },
    )

    app.post<{ Params: { id: string; botId: string; workspaceId: string } }>(
      '/api/groups/:id/bots/:botId/workspaces/:workspaceId/cancel',
      async (req): Promise<WorkspaceInstanceDto> => {
        const me = await requireUser(ctx, req)
        const { group } = await requireMember(ctx, req.params.id, me.id)
        return cancelWorkspaceInstance(ctx, {
          userId: me.id,
          group,
          rawBotId: req.params.botId,
          workspaceId: req.params.workspaceId,
        })
      },
    )

    app.post<{ Params: { id: string; botId: string } }>(
      '/api/groups/:id/bots/:botId/workspaces/switch',
      async (req): Promise<BotWorkspacesDto> => {
        const me = await requireUser(ctx, req)
        const { group } = await requireMember(ctx, req.params.id, me.id)
        const body = SwitchWorkspaceReq.parse(req.body)
        return switchWorkspace(ctx, { userId: me.id, group, rawBotId: req.params.botId, body })
      },
    )

    app.post<{ Params: { id: string; botId: string; workspaceId: string } }>(
      '/api/groups/:id/bots/:botId/workspaces/:workspaceId/remove',
      async (req): Promise<WorkspaceInstanceDto> => {
        const me = await requireUser(ctx, req)
        const { group } = await requireMember(ctx, req.params.id, me.id)
        const body = RemoveWorkspaceInstanceReq.parse(req.body ?? {})
        return removeWorkspaceInstance(ctx, {
          userId: me.id,
          group,
          rawBotId: req.params.botId,
          workspaceId: req.params.workspaceId,
          restore: Boolean(body.restore),
        })
      },
    )
  }
}
