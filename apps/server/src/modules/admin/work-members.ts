import {
  type AdminWorkMemberDto,
  ALL_WORK_TYPES,
  UpdateWorkMemberReq,
  type UserDto,
} from '@gonggong/protocol'
import { asc, eq, isNull } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { teamMembers, teams, users, workMemberPermissions } from '../../db/schema.js'
import { audit } from '../../lib/audit.js'
import { fail } from '../../lib/errors.js'
import { idParam } from '../../lib/ids.js'
import { normalizeWorkPermission } from '../artifacts/doc-permissions.js'
import { requireSysadmin } from '../auth/session.js'
import { avatarUrl } from '../users/dto.js'

async function listWorkMemberDtos(ctx: Ctx, userId?: string): Promise<AdminWorkMemberDto[]> {
  const [userRows, permRows, memberships] = await Promise.all([
    userId
      ? ctx.db.select().from(users).where(eq(users.id, userId))
      : ctx.db.select().from(users).orderBy(asc(users.createdAt)),
    userId
      ? ctx.db.select().from(workMemberPermissions).where(eq(workMemberPermissions.userId, userId))
      : ctx.db.select().from(workMemberPermissions),
    ctx.db
      .select({ userId: teamMembers.userId, name: teams.name })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(isNull(teams.archivedAt))
      .orderBy(asc(teamMembers.joinedAt)),
  ])
  const allUsers = userId
    ? await ctx.db.select({ id: users.id, name: users.name }).from(users)
    : userRows.map((u) => ({ id: u.id, name: u.name }))
  const nameById = new Map(allUsers.map((u) => [u.id, u.name]))
  const permByUser = new Map(permRows.map((p) => [p.userId, p]))

  return userRows.map((u) => {
    const p = permByUser.get(u.id)
    const effective = p
      ? normalizeWorkPermission(p.role, p.allowedTypes)
      : { role: 'collaborator' as const, allowedTypes: [...ALL_WORK_TYPES] }
    return {
      userId: u.id,
      name: u.name,
      account: u.account,
      avatar: avatarUrl(u.avatar),
      systemRole: u.role as UserDto['role'],
      teams: memberships.filter((m) => m.userId === u.id).map((m) => m.name),
      disabled: u.disabledAt !== null,
      docRole: effective.role,
      allowedTypes: effective.allowedTypes,
      updatedByName: p?.updatedBy ? (nameById.get(p.updatedBy) ?? null) : null,
      updatedAt: p?.updatedAt.toISOString() ?? null,
    }
  })
}

/** 管理后台 · 人员管理 (sysadmin only): assigns member document roles and allowed work types. */
export function adminWorkMemberRoutes(ctx: Ctx) {
  return async (app: FastifyInstance) => {
    app.get('/api/admin/work-members', async (req): Promise<AdminWorkMemberDto[]> => {
      await requireSysadmin(ctx, req)
      return listWorkMemberDtos(ctx)
    })

    app.put<{ Params: { userId: string } }>(
      '/api/admin/work-members/:userId',
      async (req): Promise<AdminWorkMemberDto> => {
        const actor = await requireSysadmin(ctx, req)
        const targetId = idParam(req.params.userId, '账号不存在')
        const [target] = await ctx.db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(eq(users.id, targetId))
        if (!target) return fail('not_found', '账号不存在')

        const body = UpdateWorkMemberReq.parse(req.body)
        const next = normalizeWorkPermission(body.role, body.allowedTypes)
        const now = ctx.now()
        await ctx.db
          .insert(workMemberPermissions)
          .values({
            userId: targetId,
            role: next.role,
            allowedTypes: next.allowedTypes,
            updatedBy: actor.id,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: workMemberPermissions.userId,
            set: {
              role: next.role,
              allowedTypes: next.allowedTypes,
              updatedBy: actor.id,
              updatedAt: now,
            },
          })
        await audit(ctx, {
          category: 'admin',
          actorUserId: actor.id,
          action: 'work_member.update',
          detail: {
            userId: targetId,
            name: target.name,
            role: next.role,
            allowedTypes: next.allowedTypes,
          },
        })
        ctx.bus.publish([targetId], { t: 'work.permission_updated', permission: next })
        const [dto] = await listWorkMemberDtos(ctx, targetId)
        return dto ?? fail('not_found', '账号不存在')
      },
    )
  }
}
