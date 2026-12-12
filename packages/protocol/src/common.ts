import { z } from 'zod'

export { compareVersions } from './version.js'

export const AgentKind = z.enum([
  'claude',
  'codex',
  'gemini',
  'codebuddy',
  'pi',
  'deepseek',
  'antigravity',
  'opencode',
  'qwen',
  'kimi',
  'goose',
  'copilot',
])
export type AgentKind = z.infer<typeof AgentKind>

export const Tier = z.enum(['full', 'workspace', 'read-only'])
export type Tier = z.infer<typeof Tier>

/** 命令审批: what happens to permission requests beyond the bot's tier; set by the bot owner only. */
export const Approval = z.enum(['ask', 'allowlist', 'all'])
export type Approval = z.infer<typeof Approval>
/** Command prefixes auto-approved in `allowlist` mode, e.g. `go build`. */
/** The AI pre-review's risk estimate, from daemons before its removal and on old approvals. */
export const ReviewRisk = z.enum(['low', 'medium', 'high', 'critical'])
export type ReviewRisk = z.infer<typeof ReviewRisk>
/** Why the AI pre-review left a request to the owner: its risk estimate and reasoning. */
export const AiReview = z.object({ risk: ReviewRisk, rationale: z.string().max(500) })
export type AiReview = z.infer<typeof AiReview>

/** The MCP tool an approval asks for: its call and what the tool's own `tools/list` entry says (MCP spec); the
 *  annotations are the tool's claims, shown as declared, never guessed when absent. */
export const ApprovalMcp = z.object({
  server: z.string(),
  tool: z.string(),
  /** The call's arguments as JSON. */
  input: z.string().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  annotations: z
    .object({
      readOnlyHint: z.boolean().optional(),
      destructiveHint: z.boolean().optional(),
      idempotentHint: z.boolean().optional(),
      openWorldHint: z.boolean().optional(),
    })
    .optional(),
})
export type ApprovalMcp = z.infer<typeof ApprovalMcp>
export const Allowlist = z.array(z.string().trim().min(1).max(200)).max(100)

export const TriggerScope = z.enum(['all', 'list', 'self'])
export type TriggerScope = z.infer<typeof TriggerScope>

/**
 * How a bot runs for someone other than its owner: full / workspace with 帮我审批 (of what its rules leave, red lines
 * — high_risk, protected_base — are rejected, the rest asked) / workspace asking the owner / read-only. Who may trigger at all stays `triggerScope`.
 */
export const AccessLevel = z.enum(['full', 'auto', 'ask', 'read-only'])
export type AccessLevel = z.infer<typeof AccessLevel>
/** Levels for the trigger list's members and for everyone else; the owner keeps `tier` + `aiReview`. */
export const BotAccess = z.object({ trusted: AccessLevel, others: AccessLevel })
export type BotAccess = z.infer<typeof BotAccess>
/** Whose level a run uses: its chain's human initiator's (a shared bot's DM counts as trusted). */
export const RunAudience = z.enum(['owner', 'trusted', 'others'])
export type RunAudience = z.infer<typeof RunAudience>

/** Run card states (plan D2). */
export const RunStatus = z.enum([
  'queued',
  'offline_wait',
  'forbidden',
  'running',
  'awaiting_approval',
  'awaiting_answer',
  'completed',
  'interrupted',
  'expired',
])
export type RunStatus = z.infer<typeof RunStatus>
export const TERMINAL_RUN_STATUS: readonly RunStatus[] = ['forbidden', 'completed', 'interrupted', 'expired']
/** Minutes a request for an offline bot waits before it expires (spec §4.8); groups override via params.offlineWaitMin. */
export const DEFAULT_OFFLINE_WAIT_MIN = 30

export const Usage = z.object({
  inputTokens: z.number().int().optional(),
  outputTokens: z.number().int().optional(),
  totalTokens: z.number().int().optional(),
  cachedReadTokens: z.number().int().nonnegative().optional(),
  cachedWriteTokens: z.number().int().nonnegative().optional(),
  costUsd: z.number().optional(),
})
export type Usage = z.infer<typeof Usage>

/** Context window occupancy of an ACP session (usage_update): tokens in context now vs the model's window. */
/** `compactAt`: tokens at which the agent compacts by itself, when the daemon knows it. */
/** `blockAt`: auto-compaction is off; the agent stops here until compacted by hand (/compact or /new). */
export const ContextUsage = z.object({
  used: z.number().int(),
  size: z.number().int(),
  compactAt: z.number().int().optional(),
  blockAt: z.number().int().optional(),
})
export type ContextUsage = z.infer<typeof ContextUsage>

/**
 * Estimated make-up of a session's context at the end of a run (daemon's guess from text length): tool calls by
 * tool, each turn's prompts and replies, oldest first. The rest of `ContextUsage.used` is the agent's own (system
 * prompt, tool definitions…). `partial`: earlier parts were not seen (resumed after a daemon restart, or the agent
 * compacted or cleared some). `cache`: `read` of the last prompt's `total` input tokens came from the prompt cache.
 * `live`: a snapshot sent while the run goes on (at most every 2 s); `pending`: tokens estimated added since the
 * agent last reported its occupancy, not yet in `ContextUsage.used`.
 */
export const ContextBreakdown = z.object({
  tools: z.array(
    z.object({
      /** The agent's tool name when known; else only the ACP ToolKind tells it. */
      name: z.string().optional(),
      kind: z.string(),
      count: z.number().int(),
      tokens: z.number().int(),
    }),
  ),
  turns: z.array(z.number().int()),
  partial: z.boolean().optional(),
  cache: z.object({ read: z.number().int(), total: z.number().int() }).optional(),
  live: z.boolean().optional(),
  pending: z.number().int().optional(),
})
export type ContextBreakdown = z.infer<typeof ContextBreakdown>

/** Where a repo sits in a workspace: the root itself, a git submodule, or an independent repo found below a non-git root. */
/** `extra`: an additional directory of the session (its repo's `path` is the directory's absolute path). */
export const RepoKind = z.enum(['root', 'submodule', 'nested', 'extra'])
export type RepoKind = z.infer<typeof RepoKind>

/** Git state of one repo inside a workspace other than the root; `path` is relative to the workspace root. */
export const RepoStatus = z.object({
  path: z.string(),
  kind: RepoKind,
  branch: z.string().nullable(),
  ahead: z.number().int().nullable(),
  behind: z.number().int().nullable(),
  dirty: z.boolean(),
})
export type RepoStatus = z.infer<typeof RepoStatus>

/** One repo's share of a workspace patch; its files are the patch paths under `path/` ('' = the root repo). */
export const DiffRepo = z.object({
  path: z.string(),
  kind: RepoKind,
  branch: z.string().nullable(),
  /** Main branch this repo is compared against (scope base); null when it is on it or the scope has no base. */
  base: z.string().nullable(),
  /** The workspace patch hit its size cap before (all of) this repo's changes. */
  truncated: z.boolean(),
})
export type DiffRepo = z.infer<typeof DiffRepo>

/** A merge, rebase, cherry-pick or revert that stopped midway (conflicts, or a commit left to make). */
export const GitOngoingKind = z.enum(['merge', 'rebase', 'cherry-pick', 'revert'])
export type GitOngoingKind = z.infer<typeof GitOngoingKind>

/** How a managed git workspace is backed on disk: standalone clone or linked worktree of a shared bare cache. */
export const WorkspaceBacking = z.enum(['clone', 'worktree'])
export type WorkspaceBacking = z.infer<typeof WorkspaceBacking>

/** Partition-mode git state of one (group, bot) workspace, refreshed after every turn (spec §5.3). */
export const GitStatus = z.object({
  /** null when detached (see `head`) or when the root is not a repo. */
  branch: z.string().nullable(),
  /** null when the branch has no upstream. */
  ahead: z.number().int().nullable(),
  behind: z.number().int().nullable(),
  dirty: z.boolean(),
  /** Uncommitted files of the root work tree; absent from older daemons. */
  dirtyCount: z.number().int().optional(),
  /** Uncommitted added/deleted lines, including untracked files; absent from older daemons. */
  additions: z.number().int().optional(),
  deletions: z.number().int().optional(),
  /** When the daemon took the status; absent from older daemons. */
  checkedAt: z.string().optional(),
  workspace: z.enum(['managed', 'cd']),
  /** Submodules and nested repos (not the root), outermost first; the root fields are null/false when the root is not a repo. */
  repos: z.array(RepoStatus).default([]),
  // The root repo's, from daemons with gitOps3 (absent otherwise):
  /** HEAD's short hash; absent on an unborn branch. */
  head: z.string().optional(),
  /** What stopped midway; absent when nothing is in progress. */
  ongoing: GitOngoingKind.optional(),
  /** Unmerged paths. */
  conflicts: z.number().int().optional(),
  stashes: z.number().int().optional(),
  /** 'clone' or 'worktree' when the root is a git repo; absent from older daemons. */
  backing: WorkspaceBacking.optional(),
})
export type GitStatus = z.infer<typeof GitStatus>

/** A file attached to a message (spec §8.7): ≤ MAX_ATTACHMENT_BYTES each, ≤ MAX_ATTACHMENTS per message. */
export const Attachment = z.object({
  id: z.string(),
  name: z.string(),
  size: z.number().int(),
  mime: z.string(),
  /** Message that carries it; the daemon writes it to `<workspace>/.gonggong/attachments/<messageId>/<name>`. */
  messageId: z.string(),
})
export type Attachment = z.infer<typeof Attachment>
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024
export const MAX_ATTACHMENTS = 10

/** Built-in "向群成员提问" tool (spec §8.8): ≤ 4 questions per card. */
export const Question = z.object({
  id: z.string(),
  type: z.enum(['single', 'multi', 'yesno', 'text']),
  title: z.string(),
  options: z.array(z.string()),
  /** Index into options for choice questions. */
  recommended: z.number().int().nullable(),
  /**
   * Design-enhanced options (plan 插件体系-方案 §5), aligned with `options` by index: a short description, colour
   * swatches, or an image (a workspace-relative path). Absent = plain options, as before.
   */
  optionMeta: z
    .array(
      z.object({
        description: z.string().max(120).nullable().default(null),
        swatch: z
          .array(z.string().regex(/^#[0-9a-fA-F]{6}$/))
          .max(6)
          .default([]),
        image: z.string().max(500).nullable().default(null),
      }),
    )
    .optional(),
  /** Only the listed options count: no 「其他，我来补充」 and no attachments (the daemon's own confirmations). */
  noOther: z.boolean().optional(),
})
export type Question = z.infer<typeof Question>
export const MAX_QUESTIONS = 4

export const Answer = z.object({
  questionId: z.string(),
  /** Selected option indexes (single/multi/yesno). */
  choices: z.array(z.number().int()),
  /** 「其他，我来补充」 for choice questions, or the answer of a text question. */
  text: z.string().nullable(),
})
export type Answer = z.infer<typeof Answer>

/** A one-shot pick for one message or a scheduled task; an absent field follows the defaults, null = the adapter's default. */
export const RunConfigPick = z.object({
  model: z.string().nullable().optional(),
  effort: z.string().nullable().optional(),
})
export type RunConfigPick = z.infer<typeof RunConfigPick>

/** Model / thought level per candidate bot id; absent = the defaults. */
export const BotRunOptions = z.record(z.string(), RunConfigPick)
export type BotRunOptions = z.infer<typeof BotRunOptions>

/** Agent-tool input item selecting a candidate bot's model and reasoning effort. */
export const BotRunOptionArg = z.object({
  bot: z.string().min(1).max(64),
  model: z.string().max(100).optional().describe('e.g. opus, sonnet; default if omitted'),
  effort: z.string().max(40).optional().describe('e.g. low, medium, high; default if omitted'),
})
