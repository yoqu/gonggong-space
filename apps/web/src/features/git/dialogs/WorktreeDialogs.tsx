import type { GitWorktreeDto } from '@gonggong/protocol'
import { useState } from 'react'
import { t } from '../../../i18n'
import { api } from '../../../lib/api'
import { toastError } from '../../../lib/errors'
import { Alert, Checkbox, Dialog, TextField, useDiscardGuard } from '../../../ui'
import type { GitTarget } from '../api'
import { useOwner } from '../owner'
import { badRefName, GitError, OwnerNote, RefCombo, useActionLabel, useGitRun, useRepoStatus } from './common'

interface Props {
  target: GitTarget
  onClose: () => void
}

export function NewWorktreeDialog({ target, from, onClose }: Props & { from: string | null }) {
  const status = useRepoStatus(target)
  const { owner } = useOwner(target.botId)
  const initialStart = from ?? status?.branch ?? ''
  const initialSwitchAfter = owner && !target.repo
  const [branch, setBranch] = useState('')
  const [start, setStart] = useState(initialStart)
  const [newBranch, setNewBranch] = useState(true)
  const [detach, setDetach] = useState(false)
  const [switchAfter, setSwitchAfter] = useState(initialSwitchAfter)
  const { busy, error, submit } = useGitRun(target, onClose)
  const label = useActionLabel(target.botId)

  const trimmed = branch.trim()
  const nameErr = !detach && newBranch ? badRefName(trimmed) : null
  const canSubmit = !busy && (detach || (!!trimmed && !nameErr))
  const dirty =
    !!trimmed || start !== initialStart || !newBranch || detach || switchAfter !== initialSwitchAfter
  const guard = useDiscardGuard(dirty && !busy, onClose)

  const create = () =>
    void submit(
      {
        action: 'worktree-add',
        ...(trimmed && !detach && { branch: trimmed }),
        ...(start.trim() && { from: start.trim() }),
        newBranch: !detach && newBranch,
        detach,
      },
      async (op) => {
        const created = op.detail?.worktreePath
        if (switchAfter && owner && !target.repo && created && op.status === 'succeeded') {
          try {
            await api.put(`/groups/${target.groupId}/bots/${target.botId}/workspace`, { path: created })
          } catch (e) {
            toastError(e)
          }
        }
      },
    )

  return (
    <>
      <Dialog
        open
        title={t('新建工作树')}
        width={460}
        onClose={busy ? () => {} : guard.requestClose}
        closeOnBackdrop={false}
        actions={[
          { label: t('取消'), disabled: busy, onClick: guard.requestClose },
          {
            label: label(t('创建')),
            variant: 'primary',
            loading: busy,
            disabled: !canSubmit,
            onClick: create,
          },
        ]}
      >
        <div className="git-form">
          <OwnerNote botId={target.botId} />
          {!detach ? (
            <TextField
              label={t('分支名称')}
              value={branch}
              placeholder={newBranch ? 'feat/my-task' : t('已有分支名称')}
              error={nameErr ?? undefined}
              autoFocus
              onChange={(e) => setBranch(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && canSubmit) create()
              }}
            />
          ) : null}
          {detach || newBranch ? (
            <RefCombo
              target={target}
              label={t('起点（留空为当前 HEAD）')}
              value={start}
              onChange={setStart}
            />
          ) : null}
          {!detach ? <Checkbox checked={newBranch} onChange={setNewBranch} label={t('创建新分支')} /> : null}
          <Checkbox checked={detach} onChange={setDetach} label={t('游离 HEAD#title')} />
          {owner && !target.repo ? (
            <Checkbox
              checked={switchAfter}
              onChange={setSwitchAfter}
              label={t('创建后切换 Bot 到此工作树')}
            />
          ) : null}
          <GitError error={error} />
        </div>
      </Dialog>
      {guard.dialog}
    </>
  )
}

export function RemoveWorktreeDialog({ target, worktree, onClose }: Props & { worktree: GitWorktreeDto }) {
  const { busy, error, submit } = useGitRun(target, onClose)
  const dirty = worktree.dirtyCount ?? 0
  const unpushed = worktree.unpushedCount ?? 0
  const hasRisk = dirty > 0 || unpushed > 0
  const [confirmed, setConfirmed] = useState(false)
  const label = worktree.branch ?? worktree.head?.slice(0, 7) ?? t('工作树')

  return (
    <Dialog
      open
      title={t('要移除工作树「{name}」吗？', { name: label })}
      message={t('将移除工作树「{name}」及其目录', { name: label })}
      width={460}
      onClose={busy ? () => {} : onClose}
      closeOnBackdrop={false}
      actions={[
        { label: t('取消'), disabled: busy, onClick: onClose },
        {
          label: hasRisk ? t('强制移除') : t('移除'),
          variant: 'destructive',
          loading: busy,
          disabled: busy || !worktree.path || (hasRisk && !confirmed),
          onClick: () => {
            if (!worktree.path) return
            void submit({ action: 'worktree-remove', path: worktree.path, force: hasRisk })
          },
        },
      ]}
    >
      <div className="git-form">
        {worktree.path ? <p className="git-form__summary wt-mono">{worktree.path}</p> : null}
        {hasRisk ? (
          <>
            <Alert
              variant="warning"
              description={t(
                '该工作树包含 {dirty} 个未提交改动、{unpushed} 个未推送提交，强制移除后无法恢复',
                {
                  dirty,
                  unpushed,
                },
              )}
            />
            <Checkbox
              checked={confirmed}
              onChange={setConfirmed}
              label={t('我确认放弃未提交或未推送的改动')}
            />
          </>
        ) : null}
        <GitError error={error} />
      </div>
    </Dialog>
  )
}
