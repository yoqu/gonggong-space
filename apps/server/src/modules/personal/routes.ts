import {
  CreatePersonalProjectReq,
  CreateTaskReq,
  ReorderPersonalProjectsReq,
  ShareTaskReq,
  UpdatePersonalProjectReq,
  UpdateTaskReq,
} from '@gonggong/protocol'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { requireUser } from '../auth/session.js'
import { currentTeam } from '../teams/service.js'
import { createProject, deleteProject, getBootstrap, reorderProjects, updateProject } from './projects.js'
import { shareTask } from './share.js'
import { createTask, deleteTask, updateTask } from './tasks.js'

type IdParams = { Params: { id: string } }

export function personalRoutes(ctx: Ctx) {
  return async (app: FastifyInstance) => {
    app.get<{ Querystring: { includeArchived?: string } }>('/api/personal/bootstrap', async (req) => {
      const me = await requireUser(ctx, req)
      const teamId = await currentTeam(ctx, req, me.id)
      return getBootstrap(ctx, me.id, teamId, req.query.includeArchived === '1')
    })

    app.post('/api/personal-projects', async (req) => {
      const me = await requireUser(ctx, req)
      const teamId = await currentTeam(ctx, req, me.id)
      return createProject(ctx, me.id, teamId, CreatePersonalProjectReq.parse(req.body))
    })

    app.patch<IdParams>('/api/personal-projects/:id', async (req) => {
      const me = await requireUser(ctx, req)
      return updateProject(ctx, me.id, req.params.id, UpdatePersonalProjectReq.parse(req.body))
    })

    app.put('/api/personal-projects/order', async (req) => {
      const me = await requireUser(ctx, req)
      const teamId = await currentTeam(ctx, req, me.id)
      return reorderProjects(ctx, me.id, teamId, ReorderPersonalProjectsReq.parse(req.body).ids)
    })

    app.delete<IdParams>('/api/personal-projects/:id', async (req, reply) => {
      const me = await requireUser(ctx, req)
      await deleteProject(ctx, me.id, req.params.id)
      return reply.status(204).send()
    })

    app.post('/api/tasks', async (req) => {
      const me = await requireUser(ctx, req)
      const teamId = await currentTeam(ctx, req, me.id)
      return createTask(ctx, me, teamId, CreateTaskReq.parse(req.body))
    })

    app.patch<IdParams>('/api/tasks/:id', async (req) => {
      const me = await requireUser(ctx, req)
      return updateTask(ctx, me, req.params.id, UpdateTaskReq.parse(req.body))
    })

    app.delete<IdParams>('/api/tasks/:id', async (req, reply) => {
      const me = await requireUser(ctx, req)
      await deleteTask(ctx, me, req.params.id)
      return reply.status(204).send()
    })

    app.post<IdParams>('/api/tasks/:id/share', async (req) => {
      const me = await requireUser(ctx, req)
      return shareTask(ctx, me, req.params.id, ShareTaskReq.parse(req.body))
    })
  }
}
