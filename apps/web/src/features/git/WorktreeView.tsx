import type { GitBranchHolder, GitWorktreeDto } from '@gonggong/protocol'
import { useState } from 'react'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { copyWithToast } from '../../lib/clipboard'
import { toastError } from '../../lib/errors'
import { Alert, Button, EmptyState, Icon, Spinner, Tag, toast } from '../../ui'
import { openTab } from '../workbench/open'
import type { GitTarget } from './api'
import { gitCommands } from './commands'
import { useOwner } from './owner'

const shortHash = (head: string | null) => (head ? head.slice(0, 7) : null)

const pathBase = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

/** Human-readable holder tag for a branch checked out in another linked worktree. */
export function branchHolderLabel(holder?: GitBranchHolder | null): string {
  if (holder?.sameGroup && holder.botName) return t('{name} 占用', { name: holder.botName })
  if (holder?.groupName && holder.botName) return `${holder.groupName} · ${holder.botName}`
  if (holder?.path) return pathBase(holder.path)
  return t('其他工作区占用')
}

function ownerSummary(wt: GitWorktreeDto): string {
  if (wt.redacted) return wt.origin === 'external' ? t('其他本机工作区') : t('其他群工作区')
  if (wt.sameGroup && wt.botName) return wt.botName
  if (wt.groupName && wt.botName) return `${wt.groupName} · ${wt.botName}`
  if (wt.main) return t('主工作树')
  return wt.origin === 'managed' ? t('托管工作树') : t('本机工作树')
}

function worktreeTitle(wt: GitWorktreeDto): string {
  if (wt.branch) return wt.branch
  const hash = shortHash(wt.head)
  return hash ? t('{hash}（游离）', { hash }) : t('游离 HEAD#title')
}

export function WorktreeList({
  target,
  worktrees,
  error,
  loading,
  online = true,
  selectedId,
  submoduleBlocked = false,
  onNewIsolated,
  onSelect,
  onReload,
}: {
  target: GitTarget
  worktrees: GitWorktreeDto[] | null
  error: string | null
  loading: boolean
  online?: boolean
  selectedId: string | null
  submoduleBlocked?: boolean
  onNewIsolated?: () => void
  onSelect: (wt: GitWorktreeDto) => void
  onReload: () => void
}) {
  const cmd = gitCommands(target)
  const [pruning, setPruning] = useState(false)
  const prune = async () => {
    if (pruning) return
    setPruning(true)
    try {
      await cmd.pruneWorktrees()
    } finally {
      setPruning(false)
    }
  }
  if (!worktrees) {
    if (error) return <Alert variant="error" description={error} retrying={loading} onRetry={onReload} />
    return (
      <div className="git-refs__note">
        <Spinner size={14} />
      </div>
    )
  }
  const current = worktrees.filter((w) => w.current)
  const others = worktrees.filter((w) => !w.current)
  const hasPrunable = worktrees.some((w) => w.prunable)

  const renderRow = (wt: GitWorktreeDto) => {
    const active = wt.id === selectedId
    const title = worktreeTitle(wt)
    return (
      <li key={wt.id} className="wt-item">
        <button
          type="button"
          className="wt-row"
          data-selected={active || undefined}
          data-current={wt.current || undefined}
          onClick={() => onSelect(wt)}
        >
          <span className="wt-row__icon">
            <Icon name={wt.main ? 'folder-git' : 'git-fork'} size={14} />
          </span>
          <span className="wt-row__body">
            <span className="wt-row__top">
              <span className="wt-row__branch">{title}</span>
              {wt.current ? <Tag tone="blue">{t('当前')}</Tag> : null}
              {wt.main ? <Tag>{t('主工作树')}</Tag> : null}
              {wt.running ? <Tag tone="green">{t('运行中')}</Tag> : null}
              {wt.locked ? <Tag tone="orange">{t('已锁定')}</Tag> : null}
              {wt.prunable ? <Tag tone="orange">{t('失效')}</Tag> : null}
            </span>
            <span className="wt-row__meta">
              <span className="wt-row__owner">{ownerSummary(wt)}</span>
              {wt.dirtyCount != null && wt.dirtyCount > 0 ? (
                <span className="wt-row__dirty">{t('{n} 个改动', { n: wt.dirtyCount })}</span>
              ) : wt.dirtyCount === 0 && !wt.prunable ? (
                <span className="wt-row__clean">{t('干净')}</span>
              ) : null}
              {wt.ahead ? <span className="gb__out">↑{wt.ahead}</span> : null}
              {wt.behind ? <span className="gb__in">↓{wt.behind}</span> : null}
            </span>
          </span>
        </button>
      </li>
    )
  }

  return (
    <div className="wt-pane">
      <div className="gc-bar">
        <Button
          size="small"
          variant="plain"
          icon="git-fork"
          disabled={submoduleBlocked}
          onClick={() => cmd.newWorktree()}
        >
          {t('新建工作树…')}
        </Button>
        {submoduleBlocked && onNewIsolated ? (
          <Button size="small" variant="primary" icon="git-branch" disabled={!online} onClick={onNewIsolated}>
            {t('新建独立工作区…')}
          </Button>
        ) : null}
        <span className="spacer" />
        {hasPrunable ? (
          <Button
            size="small"
            variant="plain"
            loading={pruning}
            disabled={pruning}
            onClick={() => void prune()}
          >
            {t('清理失效引用')}
          </Button>
        ) : null}
        <button
          type="button"
          className="gc-tool"
          aria-label={t('刷新工作树')}
          title={t('刷新工作树')}
          disabled={loading}
          onClick={onReload}
        >
          <Icon name="arrow-clockwise" size={13} />
        </button>
      </div>
      {error ? <Alert variant="error" description={error} retrying={loading} onRetry={onReload} /> : null}
      {worktrees.length ? (
        <div className="wt-groups">
          {current.length ? (
            <section className="wt-group">
              <div className="wt-group__head">{t('当前工作区')}</div>
              <ul className="wt-list">{current.map(renderRow)}</ul>
            </section>
          ) : null}
          {others.length ? (
            <section className="wt-group">
              <div className="wt-group__head">{t('同仓其他工作树')}</div>
              <ul className="wt-list">{others.map(renderRow)}</ul>
            </section>
          ) : null}
        </div>
      ) : (
        <EmptyState
          compact
          icon="git-fork"
          title={t('暂无工作树')}
          action={
            <div className="wt-empty-actions">
              <Button
                variant="primary"
                icon="git-fork"
                disabled={submoduleBlocked}
                onClick={() => cmd.newWorktree()}
              >
                {t('新建工作树…')}
              </Button>
              {submoduleBlocked && onNewIsolated ? (
                <Button variant="primary" icon="git-branch" disabled={!online} onClick={onNewIsolated}>
                  {t('新建独立工作区…')}
                </Button>
              ) : null}
            </div>
          }
        />
      )}
    </div>
  )
}

export function WorktreeDetail({
  target,
  worktree,
  onOpenCommit,
  onSwitched,
}: {
  target: GitTarget
  worktree: GitWorktreeDto | null
  onOpenCommit: () => void
  onSwitched: () => void
}) {
  const { owner } = useOwner(target.botId)
  const [switching, setSwitching] = useState(false)
  const [pruning, setPruning] = useState(false)
  const cmd = gitCommands(target)
  const prune = async () => {
    if (pruning) return
    setPruning(true)
    try {
      await cmd.pruneWorktrees()
    } finally {
      setPruning(false)
    }
  }

  if (!worktree) {
    return <EmptyState compact icon="git-fork" title={t('选择一个工作树查看详情')} />
  }

  const switchTo = async () => {
    if (!worktree.path || switching) return
    setSwitching(true)
    try {
      await api.put(`/groups/${target.groupId}/bots/${target.botId}/workspace`, { path: worktree.path })
      toast({ type: 'success', message: t('已切换工作区到 {branch}', { branch: worktreeTitle(worktree) }) })
      onSwitched()
    } catch (e) {
      toastError(e)
    } finally {
      setSwitching(false)
    }
  }

  const canSwitch = owner && !worktree.current && !!worktree.path && !worktree.prunable && !target.repo
  const canRemove = owner && !worktree.current && !worktree.main && !!worktree.path
  const hash = shortHash(worktree.head)

  return (
    <div className="wt-detail" data-testid="worktree-detail">
      <div className="wt-detail__head">
        <div className="wt-detail__title">
          <Icon name={worktree.main ? 'folder-git' : 'git-fork'} size={16} />
          <span className="wt-detail__branch">{worktreeTitle(worktree)}</span>
          {hash ? <span className="wt-detail__hash">{hash}</span> : null}
        </div>
        <div className="wt-detail__tags">
          {worktree.current ? <Tag tone="blue">{t('当前')}</Tag> : null}
          {worktree.main ? <Tag>{t('主工作树')}</Tag> : null}
          <Tag>{worktree.origin === 'managed' ? t('托管') : t('本机')}</Tag>
          {worktree.running ? <Tag tone="green">{t('运行中')}</Tag> : null}
          {worktree.locked ? <Tag tone="orange">{t('已锁定')}</Tag> : null}
          {worktree.prunable ? <Tag tone="orange">{t('失效')}</Tag> : null}
        </div>
      </div>

      <dl className="wt-detail__meta">
        <dt>{t('归属')}</dt>
        <dd>{ownerSummary(worktree)}</dd>
        {worktree.path ? (
          <>
            <dt>{t('目录#path')}</dt>
            <dd className="wt-detail__path">
              <span title={worktree.path}>{worktree.path}</span>
              <button
                type="button"
                className="gc-tool"
                aria-label={t('复制路径')}
                title={t('复制路径')}
                onClick={() => void copyWithToast(worktree.path ?? '', t('已复制路径'))}
              >
                <Icon name="copy" size={12} />
              </button>
            </dd>
          </>
        ) : null}
        <dt>{t('改动')}</dt>
        <dd>
          {worktree.prunable
            ? t('目录已不存在')
            : worktree.dirtyCount
              ? t('{n} 个未提交改动', { n: worktree.dirtyCount })
              : t('工作区干净')}
        </dd>
        {worktree.unpushedCount != null || worktree.ahead != null || worktree.behind != null ? (
          <>
            <dt>{t('同步')}</dt>
            <dd className="wt-detail__sync">
              {worktree.unpushedCount ? (
                <span>{t('{n} 个未推送提交', { n: worktree.unpushedCount })}</span>
              ) : (
                <span>{t('无未推送提交')}</span>
              )}
              {worktree.ahead ? <span className="gb__out">↑{worktree.ahead}</span> : null}
              {worktree.behind ? <span className="gb__in">↓{worktree.behind}</span> : null}
            </dd>
          </>
        ) : null}
      </dl>

      <div className="wt-detail__actions">
        {worktree.current ? (
          <>
            <Button variant="primary" size="small" onClick={onOpenCommit}>
              {t('查看改动')}
            </Button>
            <Button
              size="small"
              onClick={() => openTab({ kind: 'files', botId: target.botId, dir: '', selected: null })}
            >
              {t('浏览文件')}
            </Button>
          </>
        ) : null}
        {canSwitch ? (
          <Button
            variant="primary"
            size="small"
            loading={switching}
            disabled={switching}
            onClick={() => void switchTo()}
          >
            {t('切换 Bot 到此工作树')}
          </Button>
        ) : null}
        {canRemove ? (
          <Button
            variant="destructive"
            size="small"
            disabled={worktree.running || worktree.locked}
            title={worktree.running ? t('运行中不可移除') : worktree.locked ? t('已锁定不可移除') : undefined}
            onClick={() => cmd.removeWorktree(worktree)}
          >
            {t('移除工作树…')}
          </Button>
        ) : null}
        {worktree.prunable ? (
          <Button size="small" loading={pruning} disabled={pruning} onClick={() => void prune()}>
            {t('清理失效引用')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
