import { REPO_URL, repoKey, validateWorkBranch, type WorkBranchConflict } from '@gonggong/protocol'
import { and, eq, isNull, ne } from 'drizzle-orm'
import type { Ctx } from '../../context.js'
import { groupRepos, groups } from '../../db/schema.js'
import type { MessageKey } from '../../i18n/index.js'
import { fail } from '../../lib/errors.js'

const BRANCH = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/

export function repoProblem(url: string, branch: string) {
  if (!REPO_URL.test(url)) return '地址格式不正确，支持 git@ / https:// / http:// / ssh://'
  if (!BRANCH.test(branch)) return '基准分支名格式不正确（只能包含字母、数字、. _ / -，且不能以 / 或 - 开头）'
  return null
}

/** Trims a group's work branch (empty/null -> null) and validates it against `baseBranch` (HTTP 400 on error). */
export function normalizeWorkBranch(raw: string | null | undefined, baseBranch: string): string | null {
  const trimmed = raw?.trim()
  if (!trimmed) return null
  const problem = validateWorkBranch(trimmed, baseBranch)
  if (problem) fail('invalid', problem as MessageKey)
  return trimmed
}

const sameRepo = (a: string, b: string) => {
  const ka = repoKey(a)
  const kb = repoKey(b)
  return ka && kb ? ka === kb : a.trim() === b.trim()
}

/**
 * Active groups in the same team whose primary repo shares the same repo identity and `workBranch`.
 * Note: this warning is team-scoped and exact/case-sensitive; cross-team caches on the same machine,
 * case-insensitive macOS loose refs, and ref-path prefix collisions (e.g. `feat` vs `feat/x`) are caught
 * at runtime by the daemon's `branch_in_use_by_worktree` error.
 */
export async function findWorkBranchConflicts(
  ctx: Pick<Ctx, 'db'>,
  teamId: string,
  url: string,
  workBranch: string | null,
  excludeGroupId?: string,
): Promise<WorkBranchConflict[]> {
  if (!workBranch) return []
  const rows = await ctx.db
    .select({ groupId: groups.id, groupName: groups.name, url: groupRepos.url })
    .from(groupRepos)
    .innerJoin(groups, eq(groups.id, groupRepos.groupId))
    .where(
      and(
        eq(groups.teamId, teamId),
        isNull(groups.archivedAt),
        eq(groupRepos.isPrimary, true),
        eq(groupRepos.workBranch, workBranch),
        excludeGroupId ? ne(groups.id, excludeGroupId) : undefined,
      ),
    )
  return rows.filter((r) => sameRepo(r.url, url)).map(({ groupId, groupName }) => ({ groupId, groupName }))
}

/**
 * Env for the server process's own git credentials, used only by the base-branch mirrors (plan D14), e.g.
 * `GIT_SSH_COMMAND="ssh -i /etc/gonggong/deploy_key -o IdentitiesOnly=yes"` or a credential helper. Prompts are
 * disabled so a missing credential fails fast instead of hanging.
 */
export const gitEnv = () => ({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
})
