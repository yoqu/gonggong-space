import type { BotDto, GitStatus, GroupBotStateDto, GroupDto } from '@gonggong/protocol'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useSession } from '../../app/session'
import { loadBotStates, loadGitOperations, useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { copyWithToast } from '../../lib/clipboard'
import { toastError } from '../../lib/errors'
import { realtime } from '../../lib/realtime'
import { Icon, type IconName, Popover, Presence, Tag, toast } from '../../ui'
import { PRESENCE } from '../bots/model'
import { refreshGitQuietly } from '../git/api'
import { ongoingLabel } from '../git/commands'
import { BranchLabel } from '../git/GitControls'
import { PendingBadge } from '../git/GitOperations'
import { groupsApi } from '../groups/api'
import { botOnline } from '../repos/BotWorkspaceDialog'
import { openTab } from '../workbench/open'
import { NewIsolatedWorkspaceDialog } from '../workspaces/NewIsolatedWorkspaceDialog'
import { WorkspacePicker } from '../workspaces/WorkspacePicker'
import { ContextMeter } from './ContextMeter'
import { contextGauge } from './ContextRing'
import { startNewSession } from './newSession'

const WORKSPACE_LABEL = { managed: t('托管工作区'), cd: t('本机目录') }
const FOCUS_REFRESH_MS = 30_000
const POLL_REFRESH_MS = 30_000
const NO_STATES: Record<string, GroupBotStateDto> = {}

function Commits({ icon, name, n }: { icon: IconName; name: string; n: number }) {
  return (
    <span className="git-bar__ab" role="img" aria-label={name} title={name}>
      <Icon name={icon} size={12} />
      {n}
    </span>
  )
}

function Count({ n }: { n: number }) {
  return n > 99 ? (
    <>
      99<span className="git-bar__over">+</span>
    </>
  ) : (
    n
  )
}

/** Uncommitted lines when known (binary-only changes have none), clicking through to review them in the Git panel. */
function Changes({ git, onClick }: { git: NonNullable<GroupBotStateDto['git']>; onClick: () => void }) {
  const add = git.additions ?? 0
  const del = git.deletions ?? 0
  const lines = add || del
  const label = lines ? t('审查改动：新增 {add} 行，删除 {del} 行', { add, del }) : t('审查未提交的改动')
  return (
    <button
      type="button"
      className="git-bar__changes"
      aria-label={label}
      title={`${label} · ${t('在 Git 面板中审查')}`}
      onClick={onClick}
    >
      {lines ? (
        <>
          {add ? (
            <span className="git-bar__add">
              +<Count n={add} />
            </span>
          ) : null}
          {del ? (
            <span className="git-bar__del">
              −<Count n={del} />
            </span>
          ) : null}
        </>
      ) : (
        <span className="git-bar__dirty">{t('未提交')}</span>
      )}
    </button>
  )
}

function BotMenuItem({
  icon,
  label,
  note,
  disabled,
  aria,
  onClick,
}: {
  icon: IconName
  label: string
  note?: string | null
  disabled?: boolean
  aria?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className="git-subs__item"
      aria-label={aria}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="git-menu__icon">
        <Icon name={icon} size={13} />
      </span>
      {label}
      {note ? <span className="git-menu__note">{note}</span> : null}
    </button>
  )
}

function BotWorkspaceMenu({
  botId,
  name,
  git,
  head,
  showDiff,
  defaultManaged,
  onDiff,
  onFiles,
  onMigrate,
  migrating,
  onNewIsolated,
  onChange,
  onNewSession,
}: {
  botId: string
  name: string
  git: GitStatus | null
  head: ReactNode
  showDiff: boolean
  /** Non-repo bot running on default managed workspace: label the action as picking a local folder. */
  defaultManaged: boolean
  onDiff?: () => void
  onFiles?: () => void
  onMigrate?: () => void
  migrating?: boolean
  onNewIsolated?: () => void
  onChange?: () => void
  onNewSession?: () => void
}) {
  const label = t('{name} 的工作区', { name })
  return (
    <Popover
      portal
      placement="bottom-end"
      width={320}
      aria-label={label}
      trigger={
        <button type="button" className="git-bar__act" aria-label={label} title={t('工作区')}>
          <Icon name="more" size={13} />
        </button>
      }
    >
      {(close) => {
        const then = (run: () => void) => () => {
          close()
          run()
        }
        return (
          <div
            className="git-subs"
            role="menu"
            aria-label={label}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
              const items = [
                ...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
              ]
              if (!items.length) return
              e.preventDefault()
              const i = items.indexOf(document.activeElement as HTMLButtonElement)
              const next =
                e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length
              items[next]?.focus()
            }}
          >
            <div className="git-menu__head">{head}</div>
            {onNewSession ? (
              <BotMenuItem
                icon="arrow-clockwise"
                label={t('新会话')}
                note={t('下一轮不带之前的上下文')}
                aria={t('让 {name} 开始新会话', { name })}
                onClick={then(onNewSession)}
              />
            ) : null}
            {showDiff ? (
              <BotMenuItem
                icon="doc-text"
                label={t('查看改动')}
                aria={t('查看 {name} 的改动', { name })}
                disabled={!onDiff}
                onClick={then(() => onDiff?.())}
              />
            ) : null}
            <BotMenuItem
              icon="folder"
              label={t('浏览文件')}
              aria={t('浏览 {name} 的文件', { name })}
              disabled={!onFiles}
              onClick={then(() => onFiles?.())}
            />
            {onMigrate ? (
              <BotMenuItem
                icon="git-fork"
                label={migrating ? t('正在转为工作树…') : t('转为工作树')}
                note={t('接入共享缓存')}
                disabled={migrating}
                onClick={then(onMigrate)}
              />
            ) : null}
            {onNewIsolated ? (
              <BotMenuItem icon="git-branch" label={t('新建独立工作区…')} onClick={then(onNewIsolated)} />
            ) : null}
            {onChange ? (
              <BotMenuItem
                icon="folder-open"
                label={defaultManaged ? t('更换本机目录…') : t('更换工作区…')}
                aria={defaultManaged ? undefined : t('更换 {name} 的工作区', { name })}
                onClick={then(onChange)}
              />
            ) : null}
            {git ? (
              <BotMenuItem
                icon="git-branch"
                label={t('Git 面板')}
                aria={t('打开 {name} 的 Git', { name })}
                onClick={then(() => openTab({ kind: 'git', botId }))}
              />
            ) : null}
          </div>
        )
      }}
    </Popover>
  )
}

/** 执行位置 at the head of a bot's menu: where it works in this group, to tell which code it is changing (郑晓佳 #1488). */
function Where({
  s,
  repo,
  machine,
}: {
  s: GroupBotStateDto
  repo: GroupDto['repo']
  machine: string | null
}) {
  const current = s.git?.branch ?? null
  const isWorktree = s.git?.backing === 'worktree'
  const defaultManaged = !repo && s.workspace === 'managed'
  const expectedBranch = repo?.workBranch ?? repo?.branch ?? null
  const offTarget =
    !s.activeWorkspaceId &&
    !!current &&
    !!expectedBranch &&
    current !== expectedBranch &&
    !(isWorktree && !repo?.workBranch && current.startsWith('gg/'))
  return (
    <>
      {defaultManaged ? <div className="git-loc__ws">{t('工作区：托管工作区')}</div> : null}
      <dl className="git-loc">
        <dt>{t('电脑')}</dt>
        <dd>{machine ?? t('未绑定电脑')}</dd>
        <dt>{t('目录#one')}</dt>
        <dd className="git-loc__dir">
          <span className="git-loc__mono">
            {s.path ?? '—'}
            <span className="git-loc__kind">{WORKSPACE_LABEL[s.workspace]}</span>
            {s.activeWorkspaceId ? <Tag tone="blue">{t('独立工作区')}</Tag> : null}
            {s.extraDirsSuspended ? <Tag tone="orange">{t('个人附加目录已暂停')}</Tag> : null}
            {isWorktree ? (
              <Tag tone="blue">{t('工作树')}</Tag>
            ) : s.workspace === 'managed' && s.git?.backing === 'clone' ? (
              <Tag tone="gray">{t('独立克隆')}</Tag>
            ) : null}
          </span>
          {s.path ? (
            <button
              type="button"
              className="git-bar__act"
              aria-label={t('复制目录')}
              onClick={() => void copyWithToast(s.path ?? '', t('已复制目录'))}
            >
              <Icon name="copy" size={13} />
            </button>
          ) : null}
        </dd>
        <dt>{t('仓库')}</dt>
        {repo ? <dd className="git-loc__mono">{repo.url}</dd> : <dd>{t('未绑定仓库')}</dd>}
        {repo ? (
          <>
            <dt>{t('基准')}</dt>
            <dd>
              <span className="git-loc__mono">{repo.branch}</span>
              {!repo.workBranch && offTarget ? (
                <span className="git-loc__warn">{t('当前在 {branch}', { branch: current })}</span>
              ) : null}
            </dd>
            {repo.workBranch ? (
              <>
                <dt>{t('工作分支')}</dt>
                <dd>
                  <span className="git-loc__mono">{repo.workBranch}</span>
                  {offTarget ? (
                    <span className="git-loc__warn">{t('当前在 {branch}', { branch: current })}</span>
                  ) : null}
                </dd>
              </>
            ) : null}
          </>
        ) : null}
        {s.extraDirs.length ? (
          <>
            <dt>{t('附加目录')}</dt>
            <dd>
              {s.extraDirs.map((d) => (
                <div key={d} className="git-loc__mono">
                  {d}
                </div>
              ))}
            </dd>
          </>
        ) : null}
      </dl>
    </>
  )
}

function Item({
  group,
  bot,
  name,
  s,
  showGit,
  machine,
  onMigrate,
  migrating,
  onNewIsolated,
  onChange,
}: {
  group: GroupDto
  bot?: BotDto
  name: string
  s: GroupBotStateDto
  /** Partition groups with a repo, where the bar shows each bot's git status. */
  showGit: boolean
  machine: string | null
  onMigrate?: () => void
  migrating?: boolean
  onNewIsolated?: () => void
  onChange?: () => void
}) {
  const groupId = group.id
  const git = s.git
  const isWorktree = git?.backing === 'worktree'
  const defaultManaged = !group.repo && s.workspace === 'managed'
  const hint = migrating ? (
    <span className="git-bar__hint">{t('正在转为工作树…')}</span>
  ) : s.state === 'confirm' ? (
    <span className="git-bar__hint">{t('待主人确认')}</span>
  ) : s.state === 'pending' && !git ? (
    <span className="git-bar__hint">{t('待创建')}</span>
  ) : s.state === 'cloning' ? (
    <span className="git-bar__hint">{t('克隆中…')}</span>
  ) : s.state === 'failed' ? (
    <span className="git-bar__error" title={s.error ?? undefined}>
      {t('工作区创建失败')}
    </span>
  ) : null
  const presence = bot ? PRESENCE[bot.presence] : null
  const itemLabel = presence ? t('{name}（{status}）', { name, status: presence.label }) : name
  // Uncommitted work first; a clean feature branch shows what it holds against main.
  const diff = git
    ? () => openTab({ kind: 'diff', botId: s.botId, scope: git.dirty ? 'uncommitted' : 'base', file: null })
    : undefined
  const files =
    git || s.state === 'ready'
      ? () => openTab({ kind: 'files', botId: s.botId, dir: '', selected: null })
      : undefined
  return (
    <div className="git-bar__item" data-testid={`git-${s.botId}`} title={itemLabel}>
      {presence && bot ? (
        <span
          className="git-bar__dot"
          role="img"
          aria-label={itemLabel}
          data-ring={bot.presence === 'offline' ? 'true' : undefined}
          style={{ '--dot-color': presence.color } as React.CSSProperties}
        />
      ) : null}
      <span className="git-bar__name">{name}</span>
      {showGit && s.activeWorkspaceId ? <Tag tone="blue">{t('独立工作区')}</Tag> : null}
      {showGit ? (
        <>
          {hint ?? (
            <>
              {git ? (
                <button
                  type="button"
                  className="git-bar__branch git-bar__branch-btn"
                  data-worktree={isWorktree ? 'true' : undefined}
                  aria-label={t('打开 {name} 的 Git', { name })}
                  title={isWorktree ? t('工作树 · Git 面板') : t('Git 面板')}
                  onClick={() => openTab({ kind: 'git', botId: s.botId })}
                >
                  {isWorktree ? <Icon name="git-fork" size={11} className="git-bar__wt-icon" /> : null}
                  <BranchLabel git={git} />
                </button>
              ) : (
                <span className="git-bar__branch">—</span>
              )}
              {git?.behind ? (
                <Commits icon="arrow-down" name={t('落后 {n} 个提交', { n: git.behind })} n={git.behind} />
              ) : null}
              {git?.ahead ? (
                <Commits icon="arrow-up" name={t('领先 {n} 个提交', { n: git.ahead })} n={git.ahead} />
              ) : null}
              {git?.dirty ? (
                <Changes git={git} onClick={() => openTab({ kind: 'git', botId: s.botId, view: 'commit' })} />
              ) : null}
              {git?.ongoing || git?.conflicts ? (
                <button
                  type="button"
                  className="git-bar__ongoing"
                  onClick={() => openTab({ kind: 'git', botId: s.botId, view: 'commit' })}
                >
                  {git.ongoing ? t('{op}中', { op: ongoingLabel(git.ongoing) }) : null}
                  {git.ongoing && git.conflicts ? ' · ' : null}
                  {git.conflicts ? t('{n} 个冲突', { n: git.conflicts }) : null}
                </button>
              ) : null}
            </>
          )}
          <PendingBadge groupId={groupId} botId={s.botId} />
        </>
      ) : null}
      {s.context && contextGauge(s.context).level !== 'normal' ? (
        <ContextMeter groupId={groupId} bot={name} context={s.context} />
      ) : null}
      <span className="git-bar__actions">
        <BotWorkspaceMenu
          botId={s.botId}
          name={name}
          git={showGit && !hint ? git : null}
          head={<Where s={s} repo={group.repo} machine={machine} />}
          showDiff={showGit}
          defaultManaged={defaultManaged}
          onDiff={hint ? undefined : diff}
          onFiles={files}
          onMigrate={onMigrate}
          migrating={migrating}
          onNewIsolated={onNewIsolated}
          onChange={onChange}
          onNewSession={() => startNewSession(groupId, name).catch(toastError)}
        />
      </span>
    </div>
  )
}

function hasIssue(s: GroupBotStateDto, pendingApproval: boolean, hasRepo: boolean) {
  const git = s.git
  return (
    (hasRepo ? ['failed', 'unbound', 'confirm'] : ['failed', 'confirm']).includes(s.state) ||
    pendingApproval ||
    !!git?.dirty ||
    !!git?.behind ||
    !!git?.conflicts ||
    !!git?.ongoing ||
    !!git?.repos.some((r) => !!r.dirty) ||
    !!git?.repos.some((r) => !!r.behind)
  )
}

/**
 * Bot bar under the header: every bot's 执行位置, its context occupancy and detected Git status.
 */
export function GitBar({ group }: { group: GroupDto }) {
  const showGit = group.mode === 'partition'
  const states = useWorkspace((s) => s.botStates[group.id]) ?? NO_STATES
  const bots = useWorkspace((s) => s.bots)
  const machines = useWorkspace((s) => s.machines)
  const me = useSession((s) => s.user?.id)
  const botKey = group.botIds.join()
  const gitOps = useWorkspace((s) => s.gitOps[group.id])
  const [expandedGroupId, setExpandedGroupId] = useState<string | null>(null)
  const [picking, setPicking] = useState<(BotDto & { machineId: string }) | null>(null)
  const [creatingIsolated, setCreatingIsolated] = useState<(BotDto & { machineId: string }) | null>(null)
  const [migratingId, setMigratingId] = useState<string | null>(null)
  const showOthers = expandedGroupId === group.id

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload when the group's bots change
  useEffect(() => {
    const load = () => {
      loadBotStates(group.id).catch(() => {})
      if (showGit) loadGitOperations(group.id).catch(() => {})
    }
    load()
    // Updates pushed while the socket was down are lost: catch up on reconnect.
    return realtime.onReconnect(load)
  }, [group.id, botKey, showGit])

  // The status is only taken after each turn: re-read it when the user comes back, as files may have changed since.
  const focusedAt = useRef(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-bind when the group's bots change
  useEffect(() => {
    if (!showGit) return
    const onFocus = () => {
      const now = Date.now()
      if (now - focusedAt.current < FOCUS_REFRESH_MS) return
      focusedAt.current = now
      const { botStates, bots: allBots } = useWorkspace.getState()
      const shown = botStates[group.id] ?? {}
      for (const id of group.botIds) {
        const b = allBots.find((x) => x.id === id)
        if (b && ['offline', 'pending_bind', 'pending_confirm'].includes(b.presence)) continue
        const s = shown[id]
        if (s?.git || (s?.state === 'ready' && (group.repo || s.workspace === 'cd')))
          refreshGitQuietly(group.id, id)
      }
    }
    window.addEventListener('focus', onFocus)
    const timer = window.setInterval(onFocus, POLL_REFRESH_MS)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.clearInterval(timer)
    }
  }, [group.id, botKey, showGit])

  if (!group.botIds.length) return null
  const stateOf = (id: string) =>
    states[id] ?? {
      botId: id,
      workspace: 'managed',
      state: 'pending',
      path: null,
      git: null,
      error: null,
      reason: null,
      tier: null,
      model: null,
      effort: null,
      context: null,
      extraDirs: [],
      repoPaths: {},
    }
  const operationsFor = (id: string) => gitOps?.filter((op) => op.botId === id) ?? []
  const needsApproval = (id: string) => operationsFor(id).some((op) => op.status === 'pending_approval')
  const owned = group.botIds.filter((id) => bots.find((b) => b.id === id)?.ownerId === me)
  const issues = group.botIds.filter(
    (id) => !owned.includes(id) && hasIssue(stateOf(id), needsApproval(id), !!group.repo),
  )
  const anchor = owned.length ? null : (group.botIds.find((id) => !issues.includes(id)) ?? null)
  const visible = [...owned, ...(anchor ? [anchor] : []), ...issues]
  const others = group.botIds.filter((id) => !visible.includes(id))

  const migrate = (bot: BotDto) => {
    if (migratingId) return
    setMigratingId(bot.id)
    void groupsApi
      .migrateBotWorktree(group.id, bot.id)
      .then(() => toast({ type: 'success', message: t('已将 {name} 转为工作树', { name: bot.name }) }))
      .catch(toastError)
      .finally(() => setMigratingId((cur) => (cur === bot.id ? null : cur)))
  }

  const item = (id: string) => {
    const bot = bots.find((b) => b.id === id)
    const s = stateOf(id)
    const machine = bot?.machineId ? machines.find((m) => m.id === bot.machineId) : undefined
    const guardBlocked = !!machine && !machine.features.includes('worktreeSubmoduleGuard')
    const hasSubmodules = s.git?.repos.some((r) => r.kind === 'submodule') ?? false
    const canMigrate =
      !!bot &&
      bot.ownerId === me &&
      !!bot.machineId &&
      botOnline(bot) &&
      !!group.repo &&
      !s.activeWorkspaceId &&
      !guardBlocked &&
      !hasSubmodules &&
      s.workspace === 'managed' &&
      s.state === 'ready' &&
      s.git?.backing === 'clone'
    const canCreateIsolated = !!bot && bot.ownerId === me && !!bot.machineId && botOnline(bot) && showGit
    return (
      <Item
        key={id}
        group={group}
        bot={bot}
        showGit={showGit && (!!group.repo || !!s.git)}
        machine={bot?.machineName ?? null}
        name={bot?.name ?? 'bot'}
        s={s}
        onMigrate={canMigrate ? () => migrate(bot) : undefined}
        migrating={migratingId === id}
        onNewIsolated={
          canCreateIsolated
            ? () => setCreatingIsolated({ ...bot, machineId: bot.machineId as string })
            : undefined
        }
        onChange={
          // Only the owner picks directories on their own machine; a force-sync group stays on managed clones.
          bot && bot.ownerId === me && bot.machineId && showGit
            ? () => setPicking({ ...bot, machineId: bot.machineId as string })
            : undefined
        }
      />
    )
  }

  return (
    <div className="git-bar" data-testid="git-bar">
      <div className="git-bar__items" data-testid="git-bar-items">
        {visible.map(item)}
      </div>
      {others.length ? (
        <>
          <button
            type="button"
            className="git-bar__more"
            data-testid="git-bar-more"
            aria-expanded={showOthers}
            aria-label={
              showOthers ? t('收起更多工作区') : t('展开其余 {n} 个 Bot 的工作区', { n: others.length })
            }
            onClick={() => setExpandedGroupId(showOthers ? null : group.id)}
          >
            {showOthers ? t('收起') : t('更多工作区')}
            <span className="git-bar__more-count">{others.length}</span>
            <Icon name={showOthers ? 'chevron-up' : 'chevron-down'} size={11} weight={1.8} />
          </button>
          {showOthers ? (
            <div className="git-bar__others" data-testid="git-bar-others">
              {others.map(item)}
            </div>
          ) : null}
        </>
      ) : null}
      <Presence>
        {picking ? <WorkspacePicker group={group} bot={picking} onClose={() => setPicking(null)} /> : null}
        {creatingIsolated ? (
          <NewIsolatedWorkspaceDialog
            group={group}
            bot={creatingIsolated}
            hasSubmodules={
              states[creatingIsolated.id]?.git?.repos.some((r) => r.kind === 'submodule') ?? false
            }
            onClose={() => setCreatingIsolated(null)}
          />
        ) : null}
      </Presence>
    </div>
  )
}
