import {
  type BotDto,
  type GroupDto,
  isGitRefName,
  type WorkspaceInstanceDto,
  type WorkspaceInstanceSourceKind,
} from '@gonggong/protocol'
import { useState } from 'react'
import { putWorkspaceInstance, useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { errorText } from '../../lib/api'
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  Presence,
  SegmentedControl,
  TextField,
  useDiscardGuard,
} from '../../ui'
import { botWorkspacesApi } from './api'
import { DirPicker } from './DirPicker'

export interface NewIsolatedWorkspaceDialogProps {
  group: GroupDto
  bot: BotDto & { machineId: string }
  hasSubmodules?: boolean
  capabilities?: { isolatedWorkspace: boolean }
  initialSource?: WorkspaceInstanceSourceKind
  initialLocalPath?: string
  initialBaseRef?: string
  onCreated?: (inst: WorkspaceInstanceDto) => void
  onClose: () => void
}

/**
 * Unified isolated workspace creation dialog: picks the repo source (`group_repo` or `local_path`),
 * base ref, target branch, and submodule options; backend + daemon choose worktree or full clone.
 */
export function NewIsolatedWorkspaceDialog({
  group,
  bot,
  hasSubmodules = false,
  capabilities,
  initialSource,
  initialLocalPath,
  initialBaseRef,
  onCreated,
  onClose,
}: NewIsolatedWorkspaceDialogProps) {
  const machine = useWorkspace((s) => s.machines.find((m) => m.id === bot.machineId))
  const machineSupported = machine ? machine.features.includes('isolatedWorkspace') : true
  const supported = (capabilities?.isolatedWorkspace ?? true) && machineSupported

  const initialSourceKind: WorkspaceInstanceSourceKind =
    initialSource ?? (group.repo ? 'group_repo' : 'local_path')
  const initialPath = initialLocalPath ?? bot.defaultWorkspace ?? ''
  const initialBase = initialBaseRef ?? group.repo?.branch ?? 'HEAD'

  const [sourceKind, setSourceKind] = useState<WorkspaceInstanceSourceKind>(initialSourceKind)
  const [localPath, setLocalPath] = useState(initialPath)
  const [pickingDir, setPickingDir] = useState(false)
  const [baseRef, setBaseRef] = useState(initialBase)
  const [branch, setBranch] = useState('')
  const [newBranch, setNewBranch] = useState(true)
  const [autoSwitch, setAutoSwitch] = useState(true)
  const [allowNetwork, setAllowNetwork] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const trimmedBranch = branch.trim()
  const trimmedBase = baseRef.trim()
  const trimmedPath = localPath.trim()
  const branchInvalid = !!trimmedBranch && !isGitRefName(trimmedBranch)
  const canSubmit =
    supported &&
    !busy &&
    !!trimmedBranch &&
    !branchInvalid &&
    (!newBranch || !!trimmedBase) &&
    (sourceKind === 'group_repo' ? !!group.repo : !!trimmedPath)
  const dirty =
    !!trimmedBranch ||
    sourceKind !== initialSourceKind ||
    localPath !== initialPath ||
    (newBranch && baseRef !== initialBase) ||
    !newBranch ||
    !autoSwitch ||
    !allowNetwork
  const guard = useDiscardGuard(dirty && !busy, onClose)

  const submit = async () => {
    if (!canSubmit) return
    setBusy(true)
    setError(null)
    try {
      const created = await botWorkspacesApi.create(group.id, bot.id, {
        sourceKind,
        ...(sourceKind === 'local_path' ? { localPath: trimmedPath } : {}),
        baseRef: newBranch ? trimmedBase : trimmedBase || 'HEAD',
        branch: trimmedBranch,
        newBranch,
        allowNetwork,
        autoSwitch,
        requestId: crypto.randomUUID(),
      })
      putWorkspaceInstance(created)
      onCreated?.(created)
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return (
    <>
      <Dialog
        open
        title={t('新建独立工作区')}
        width={460}
        onClose={busy ? () => {} : guard.requestClose}
        closeOnBackdrop={false}
        actions={[
          { label: t('取消'), disabled: busy, onClick: guard.requestClose },
          {
            label: t('创建'),
            variant: 'primary',
            loading: busy,
            disabled: !canSubmit,
            onClick: () => void submit(),
          },
        ]}
      >
        <div className="iso-ws__form">
          {!supported ? (
            <Alert variant="warning" description={t('客户端版本过旧，请升级后再创建独立工作区')} />
          ) : null}
          {hasSubmodules ? (
            <Alert variant="info" description={t('含 Git 子模块 · 将创建独立克隆并完整校验')} />
          ) : null}
          {group.repo ? (
            <SegmentedControl<WorkspaceInstanceSourceKind>
              aria-label={t('工作区来源')}
              size="small"
              value={sourceKind}
              onChange={setSourceKind}
              items={[
                { value: 'group_repo', label: t('群绑定仓库') },
                { value: 'local_path', label: t('本机已有目录') },
              ]}
            />
          ) : null}
          {sourceKind === 'local_path' ? (
            <div className="iso-ws__path-row">
              <TextField
                label={t('目录路径')}
                mono
                value={localPath}
                placeholder="/Users/..."
                onChange={(e) => setLocalPath(e.target.value)}
              />
              <Button size="small" disabled={busy} onClick={() => setPickingDir(true)}>
                {t('浏览…')}
              </Button>
            </div>
          ) : null}
          <TextField
            label={newBranch ? t('新分支名称') : t('已有分支名称')}
            mono
            value={branch}
            placeholder={newBranch ? 'feat/my-task' : 'main'}
            error={branchInvalid ? t('分支名格式无效') : undefined}
            autoFocus
            onChange={(e) => setBranch(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter' && canSubmit) void submit()
            }}
          />
          {newBranch ? (
            <TextField
              label={t('基于分支或提交')}
              mono
              value={baseRef}
              onChange={(e) => setBaseRef(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && canSubmit) void submit()
              }}
            />
          ) : null}
          <Checkbox checked={newBranch} onChange={setNewBranch} label={t('创建新分支')} />
          <Checkbox checked={autoSwitch} onChange={setAutoSwitch} label={t('创建完成后自动切换')} />
          {hasSubmodules ? (
            <Checkbox checked={allowNetwork} onChange={setAllowNetwork} label={t('允许子模块联网拉取')} />
          ) : null}
          {error ? <Alert variant="error" description={error} /> : null}
        </div>
      </Dialog>
      {guard.dialog}
      <Presence>
        {pickingDir ? (
          <DirPicker
            machineId={bot.machineId}
            title={t('目录路径')}
            start={trimmedPath || bot.defaultWorkspace}
            onPick={(path) => {
              setLocalPath(path)
              setPickingDir(false)
            }}
            onClose={() => setPickingDir(false)}
          />
        ) : null}
      </Presence>
    </>
  )
}
