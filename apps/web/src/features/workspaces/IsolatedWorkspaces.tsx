import type { BotDto, BotWorkspacesDto, GroupDto, WorkspaceInstanceDto } from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { putWorkspaceInstance, setWorkspaceInstances, useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { toastError } from '../../lib/errors'
import { AlertDialog, Button, Presence, Tag } from '../../ui'
import { botWorkspacesApi } from './api'
import { NewIsolatedWorkspaceDialog } from './NewIsolatedWorkspaceDialog'
import './workspaces.css'

/**
 * Isolated workspaces panel embedded in BotWorkspaceDialog for partition groups: lists non-removed
 * instances, verification progress, owner-only submodule failure details, cancel/retry/remove,
 * and atomic binding switch (with shared extra-repo confirmation).
 */
export function IsolatedWorkspaces({
  group,
  bot,
  mine,
  online,
}: {
  group: GroupDto
  bot: BotDto
  mine: boolean
  online: boolean
}) {
  const wsInstances = useWorkspace((s) => s.workspaceInstances[`${group.id}:${bot.id}`])
  const botState = useWorkspace((s) => s.botStates[group.id]?.[bot.id])
  const [data, setData] = useState<BotWorkspacesDto | null>(null)
  const [creating, setCreating] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  const [confirmSwitch, setConfirmSwitch] = useState<WorkspaceInstanceDto | null>(null)

  useEffect(() => {
    let stale = false
    botWorkspacesApi
      .list(group.id, bot.id)
      .then((res) => {
        if (stale) return
        setData(res)
        setWorkspaceInstances(group.id, bot.id, res.instances)
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [group.id, bot.id])

  const instances = (wsInstances ?? data?.instances ?? []).filter((x) => x.state !== 'removed')
  const activeId = botState?.activeWorkspaceId ?? data?.activeWorkspaceId ?? null
  const bindingVersion = botState?.bindingVersion ?? data?.bindingVersion ?? 1
  const extraDirsSuspended = botState?.extraDirsSuspended ?? data?.extraDirsSuspended ?? false
  const sharedExtraRepos = data?.sharedExtraRepos ?? []
  const hasSubmodules = botState?.git?.repos.some((r) => r.kind === 'submodule') ?? false

  const runAction = async (id: string, fn: () => Promise<WorkspaceInstanceDto>) => {
    if (busyId) return
    setBusyId(id)
    try {
      const updated = await fn()
      putWorkspaceInstance(updated)
    } catch (e) {
      toastError(e)
    } finally {
      setBusyId((cur) => (cur === id ? null : cur))
    }
  }

  const doSwitch = async (
    targetKind: 'isolated' | 'managed' | 'cd',
    workspaceId: string | null,
    confirmSharedExtraRepos: boolean,
  ) => {
    if (switching) return
    setSwitching(true)
    try {
      const res = await botWorkspacesApi.switchWorkspace(group.id, bot.id, {
        targetKind,
        workspaceId,
        expectedBindingVersion: bindingVersion,
        ...(confirmSharedExtraRepos ? { confirmSharedExtraRepos: true } : {}),
        requestId: crypto.randomUUID(),
      })
      setData((prev) => ({
        ...(prev ?? res),
        ...res,
        instances: res.instances.length ? res.instances : (prev?.instances ?? res.instances),
      }))
      if (res.instances.length > 0) {
        setWorkspaceInstances(group.id, bot.id, res.instances)
      }
      setConfirmSwitch(null)
    } catch (e) {
      toastError(e)
    } finally {
      setSwitching(false)
    }
  }

  const requestSwitch = (inst: WorkspaceInstanceDto) => {
    if (sharedExtraRepos.length > 0) {
      setConfirmSwitch(inst)
      return
    }
    void doSwitch('isolated', inst.id, false)
  }

  if (!data && instances.length === 0 && !mine) return null

  return (
    <div className="iso-ws" data-testid={`iso-ws-${bot.id}`}>
      <div className="iso-ws__head">
        <span className="iso-ws__title">{t('独立工作区')}</span>
        {extraDirsSuspended ? <Tag tone="orange">{t('个人附加目录已暂停')}</Tag> : null}
        <span className="spacer" />
        {mine && activeId && group.repo ? (
          <Button
            size="small"
            disabled={!online || switching}
            onClick={() => void doSwitch('managed', null, false)}
          >
            {t('切回托管工作区')}
          </Button>
        ) : null}
        {mine && activeId && data?.hasSavedCd ? (
          <Button
            size="small"
            disabled={!online || switching}
            onClick={() => void doSwitch('cd', null, false)}
          >
            {t('切回原目录')}
          </Button>
        ) : null}
        {mine && bot.machineId ? (
          <Button size="small" disabled={!online} onClick={() => setCreating(true)}>
            {t('新建独立工作区…')}
          </Button>
        ) : null}
      </div>

      {instances.length > 0 ? (
        <ul className="iso-ws__list">
          {instances.map((inst) => {
            const isActive = activeId ? inst.id === activeId : inst.active
            const isBusy = busyId === inst.id
            const showFailures = !!expanded[inst.id]
            const statusText =
              inst.state === 'preparing' || inst.state === 'verifying'
                ? inst.totalTop > 0
                  ? t('校验中 {done}/{total}', { done: inst.verifiedTop, total: inst.totalTop })
                  : t('工作区准备中')
                : inst.state === 'attention'
                  ? inst.totalTop > 0
                    ? t('需处理 · 已校验 {done}/{total}', { done: inst.verifiedTop, total: inst.totalTop })
                    : (inst.error ?? t('失败'))
                  : t('已就绪')

            return (
              <li key={inst.id} className="iso-ws__item" data-testid={`iso-inst-${inst.id}`}>
                <div className="iso-ws__row">
                  <div className="iso-ws__info">
                    <div className="iso-ws__name">
                      <span className="iso-ws__branch">{inst.branch}</span>
                      {inst.backing === 'worktree' ? (
                        <Tag tone="blue">{t('工作树')}</Tag>
                      ) : inst.backing === 'clone' ? (
                        <Tag tone="gray">{t('独立克隆')}</Tag>
                      ) : null}
                      {isActive ? <Tag tone="blue">{t('当前')}</Tag> : null}
                    </div>
                    <div className="iso-ws__sub">
                      <span>{statusText}</span>
                      {inst.state === 'attention' && inst.redacted && inst.failureCount > 0 ? (
                        <span>{t('{n} 个子模块异常（详情仅 Bot 主人可见）', { n: inst.failureCount })}</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="iso-ws__actions">
                    {!inst.redacted && inst.failures.length > 0 ? (
                      <Button
                        size="small"
                        onClick={() => setExpanded((prev) => ({ ...prev, [inst.id]: !prev[inst.id] }))}
                      >
                        {showFailures
                          ? t('收起异常子模块')
                          : t('查看 {n} 个异常子模块', { n: inst.failures.length })}
                      </Button>
                    ) : null}
                    {mine && (inst.state === 'preparing' || inst.state === 'verifying') ? (
                      <Button
                        size="small"
                        disabled={!online || isBusy}
                        loading={isBusy}
                        onClick={() =>
                          void runAction(inst.id, () => botWorkspacesApi.cancel(group.id, bot.id, inst.id))
                        }
                      >
                        {t('取消')}
                      </Button>
                    ) : null}
                    {mine && inst.state === 'attention' ? (
                      <Button
                        size="small"
                        variant="primary"
                        disabled={!online || isBusy}
                        loading={isBusy}
                        onClick={() =>
                          void runAction(inst.id, () =>
                            botWorkspacesApi.retry(group.id, bot.id, inst.id, {
                              allowNetwork: true,
                              requestId: crypto.randomUUID(),
                            }),
                          )
                        }
                      >
                        {t('重试')}
                      </Button>
                    ) : null}
                    {mine && inst.state === 'ready' && !isActive ? (
                      <Button
                        size="small"
                        variant="primary"
                        disabled={!online || switching}
                        loading={switching}
                        onClick={() => requestSwitch(inst)}
                      >
                        {t('切换')}
                      </Button>
                    ) : null}
                    {mine &&
                    inst.removable &&
                    !isActive &&
                    inst.state !== 'preparing' &&
                    inst.state !== 'verifying' ? (
                      <Button
                        size="small"
                        disabled={isBusy}
                        loading={isBusy}
                        onClick={() =>
                          void runAction(inst.id, () =>
                            botWorkspacesApi.remove(group.id, bot.id, inst.id, { restore: false }),
                          )
                        }
                      >
                        {t('从列表移除（保留磁盘文件）')}
                      </Button>
                    ) : null}
                  </div>
                </div>
                {!inst.redacted && showFailures && inst.failures.length > 0 ? (
                  <ul className="iso-ws__failures">
                    {inst.failures.map((f) => (
                      <li key={`${f.path}:${f.reason}`} className="iso-ws__failure">
                        <span className="rw-path">{f.path}</span>
                        <span>{f.reason}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}

      <Presence>
        {creating && bot.machineId ? (
          <NewIsolatedWorkspaceDialog
            group={group}
            bot={{ ...bot, machineId: bot.machineId }}
            hasSubmodules={hasSubmodules}
            capabilities={data?.capabilities}
            onClose={() => setCreating(false)}
          />
        ) : null}
        {confirmSwitch ? (
          <AlertDialog
            open
            title={t('切换到独立工作区')}
            message={t('切换到分支 {branch}（将重置会话，并保留群共享附加仓库映射）', {
              branch: confirmSwitch.branch,
            })}
            detail={
              <ul className="ui-consequences">
                {sharedExtraRepos.map((r) => (
                  <li key={r.id} className="rw-path">
                    {r.url} ({r.branch})
                  </li>
                ))}
              </ul>
            }
            onClose={() => {
              if (!switching) setConfirmSwitch(null)
            }}
            actions={[
              { label: t('取消'), disabled: switching, onClick: () => setConfirmSwitch(null) },
              {
                label: t('确认切换#isolated'),
                variant: 'primary',
                disabled: switching,
                loading: switching,
                onClick: () => void doSwitch('isolated', confirmSwitch.id, true),
              },
            ]}
          />
        ) : null}
      </Presence>
    </div>
  )
}
