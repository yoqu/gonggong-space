import {
  type ArtifactDto,
  type ArtifactMemberDto,
  ArtifactMemberReq,
  ArtifactOwnerReq,
  ArtifactVisibilityReq,
  NewWorkReq,
  type NewWorkRes,
  type TrashWorkDto,
  type WorkDto,
  type WorkGroupDto,
  type WorkStarterDto,
  type WorkViewerDto,
} from '@gonggong/protocol'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { requireUser } from '../auth/session.js'
import { currentTeam } from '../teams/service.js'
import { newWork, workStarters } from './new-work.js'
import { artifactAccess, artifactDetail, viewArtifact } from './service.js'
import {
  archiveWork,
  deleteWorkPermanently,
  listArtifactMembers,
  listArtifactViewers,
  listTrashWorks,
  listWorks,
  setArtifactMember,
  setArtifactOwner,
  setVisibility,
  unarchiveWork,
  workGroups,
} from './works.js'

/** Works listing, creation, governance, ownership transfer, and recycle bin routes. */
export function registerWorkRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/works', async (req): Promise<WorkDto[]> => {
    const me = await requireUser(ctx, req)
    return listWorks(ctx, me.id, await currentTeam(ctx, req, me.id))
  })
  app.get('/api/works/trash', async (req): Promise<TrashWorkDto[]> => {
    const me = await requireUser(ctx, req)
    return listTrashWorks(ctx, me.id, await currentTeam(ctx, req, me.id))
  })
  app.post('/api/works', async (req): Promise<NewWorkRes> => {
    const me = await requireUser(ctx, req)
    return newWork(ctx, me, await currentTeam(ctx, req, me.id), NewWorkReq.parse(req.body))
  })
  app.get('/api/works/starters', async (req): Promise<WorkStarterDto[]> => {
    const me = await requireUser(ctx, req)
    return workStarters(ctx, me, await currentTeam(ctx, req, me.id))
  })
  app.get('/api/works/groups', async (req): Promise<WorkGroupDto[]> => {
    const me = await requireUser(ctx, req)
    return workGroups(ctx, me.id, await currentTeam(ctx, req, me.id))
  })

  app.get<{ Params: { id: string } }>(
    '/api/artifacts/:id/members',
    async (req): Promise<ArtifactMemberDto[]> => {
      const me = await requireUser(ctx, req)
      return listArtifactMembers(ctx, (await viewArtifact(ctx, req.params.id, me.id)).a)
    },
  )

  app.get<{ Params: { id: string } }>('/api/artifacts/:id/viewers', async (req): Promise<WorkViewerDto[]> => {
    const me = await requireUser(ctx, req)
    const view = await viewArtifact(ctx, req.params.id, me.id)
    return listArtifactViewers(ctx, view.a, view.teamId)
  })

  app.put<{ Params: { id: string; userId: string } }>(
    '/api/artifacts/:id/members/:userId',
    async (req): Promise<ArtifactMemberDto[]> => {
      const me = await requireUser(ctx, req)
      const { role } = ArtifactMemberReq.parse(req.body)
      return setArtifactMember(
        ctx,
        me.id,
        await viewArtifact(ctx, req.params.id, me.id),
        req.params.userId,
        role,
      )
    },
  )

  app.delete<{ Params: { id: string; userId: string } }>(
    '/api/artifacts/:id/members/:userId',
    async (req): Promise<ArtifactMemberDto[]> => {
      const me = await requireUser(ctx, req)
      return setArtifactMember(
        ctx,
        me.id,
        await viewArtifact(ctx, req.params.id, me.id),
        req.params.userId,
        null,
      )
    },
  )

  app.put<{ Params: { id: string } }>('/api/artifacts/:id/visibility', async (req): Promise<ArtifactDto> => {
    const me = await requireUser(ctx, req)
    const { visibility } = ArtifactVisibilityReq.parse(req.body)
    const view = await viewArtifact(ctx, req.params.id, me.id)
    const updated = await setVisibility(ctx, me, view, visibility)
    return {
      ...(await artifactDetail(ctx, updated, me.id)),
      access: view.access,
      canManage: view.manager,
      teamId: view.teamId,
    }
  })

  app.put<{ Params: { id: string } }>('/api/artifacts/:id/owner', async (req): Promise<ArtifactDto> => {
    const me = await requireUser(ctx, req)
    const { userId, keepCollaborator } = ArtifactOwnerReq.parse(req.body)
    const view = await viewArtifact(ctx, req.params.id, me.id)
    const updated = await setArtifactOwner(ctx, me, view, userId, keepCollaborator ?? true)
    const after = await artifactAccess(ctx, updated, me.id)
    const detail = await artifactDetail(ctx, updated, me.id)
    return after && after !== 'private'
      ? { ...detail, access: after.access, canManage: after.manager, teamId: after.teamId }
      : { ...detail, access: 'view', canManage: false, teamId: view.teamId }
  })

  app.post<{ Params: { id: string } }>('/api/artifacts/:id/archive', async (req): Promise<ArtifactDto> => {
    const me = await requireUser(ctx, req)
    return artifactDetail(ctx, await archiveWork(ctx, me, req.params.id), me.id)
  })

  app.post<{ Params: { id: string } }>('/api/artifacts/:id/unarchive', async (req): Promise<ArtifactDto> => {
    const me = await requireUser(ctx, req)
    return artifactDetail(ctx, await unarchiveWork(ctx, me, req.params.id), me.id)
  })

  app.delete<{ Params: { id: string } }>('/api/artifacts/:id', async (req, reply) => {
    const me = await requireUser(ctx, req)
    await deleteWorkPermanently(ctx, me, req.params.id)
    return reply.status(204).send()
  })
}
