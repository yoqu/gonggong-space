import type { BotDto, GroupBotStateDto, GroupDto, RepoAccessReason } from '@gonggong/protocol'
import { useState } from 'react'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { toastError } from '../../lib/errors'
import { Button, Dialog, GroupBox, Icon, Presence, Tag, toast } from '../../ui'
import { groupsApi } from '../groups/api'
import { IsolatedWorkspaces } from '../workspaces/IsolatedWorkspaces'
import { WorkspacePicker } from '../workspaces/WorkspacePicker'
import { BotWorkspaces, RepoGit } from './BotWorkspaces'
import { repoPath } from './RepoPicker'
import { middle, repoIcon } from './repo-access'

const PAUSING: Partial<Record<RepoAccessReason, string>> = {
  denied: t('无权限'),
  network: t('网络或证书'),
  timeout: t('超时'),
}

export const botOnline = (b: BotDto) => b.presence !== 'offline' && b.binding === 'bound'

export const isPaused = (s: GroupBotStateDto | undefined) =>
  s?.state === 'failed' && !!s.reason && !!PAUSING[s.reason]

/** What keeps the bot from working in this group until someone acts; reported states only, so unloaded ones stay quiet. */
export function blocker(s: GroupBotStateDto | undefined): string | null {
  if (!s) return null
  if (s.state === 'unbound') return t('未选择工作区')
  if (s.state === 'confirm') return t('待主人确认')
  if (s.state !== 'failed') return null
  const paused = s.reason && PAUSING[s.reason]
  return paused ? t('已暂停 · {reason}', { reason: paused }) : (s.error ?? t('失败'))
}

/** Where the bot's main workspace stands. */
export function workspaceText(s: GroupBotStateDto | undefined, online: boolean) {
  if (!s) return t('未选择工作区')
  const blocked = blocker(s)
  if (blocked) return blocked
  if (s.workspace === 'cd' && s.path) return <span className="rw-path">{middle(s.path)}</span>
  if (s.state === 'ready') {
    if (s.activeWorkspaceId) return t('独立工作区 · 就绪')
    if (s.git?.backing === 'worktree') return t('托管工作树 · 就绪')
    if (s.git?.backing === 'clone') return t('独立克隆 · 就绪')
    return t('自动克隆 · 就绪')
  }
  if (s.state === 'pending' && !online) return t('等待上线')
  return t('克隆中…')
}

/** Everywhere one bot works in this group: the main workspace, extra repos and directories. Only its owner edits. */
export function BotWorkspaceDialog({
  group,
  bot,
  onClose,
}: {
  group: GroupDto
  bot: BotDto
  onClose: () => void
}) {
  const me = useSession((s) => s.user)
  const s = useWorkspace((st) => st.botStates[group.id]?.[bot.id])
  const machine = useWorkspace((st) =>
    bot.machineId ? st.machines.find((m) => m.id === bot.machineId) : undefined,
  )
  const [picking, setPicking] = useState(false)
  const [repairing, setRepairing] = useState(false)
  const [migrating, setMigrating] = useState(false)
  const [rechecking, setRechecking] = useState(false)
  const mine = bot.ownerId === me?.id
  const isAdmin = group.members.some((m) => m.userId === me?.id && m.isAdmin)
  const online = botOnline(bot)
  const worktreeBroken = s?.state === 'failed' && s.reason === 'worktree_broken'
  const canRecheck =
    s?.state === 'failed' && s.workspace === 'managed' && !worktreeBroken && (mine || isAdmin)
  const guardBlocked = !!machine && !machine.features.includes('worktreeSubmoduleGuard')
  const hasSubmodules = s?.git?.repos.some((r) => r.kind === 'submodule') ?? false
  const canMigrate =
    mine &&
    !!group.repo &&
    !s?.activeWorkspaceId &&
    !guardBlocked &&
    !hasSubmodules &&
    s?.workspace === 'managed' &&
    s.state === 'ready' &&
    s.git?.backing === 'clone'
  const repair = () => {
    if (repairing) return
    setRepairing(true)
    void groupsApi
      .repairBot(group.id, bot.id)
      .then(() => toast({ type: 'success', message: t('已修复 {name} 的工作区', { name: bot.name }) }))
      .catch(toastError)
      .finally(() => setRepairing(false))
  }
  const migrate = () => {
    if (migrating) return
    setMigrating(true)
    void groupsApi
      .migrateBotWorktree(group.id, bot.id)
      .then(() => toast({ type: 'success', message: t('已将 {name} 转为工作树', { name: bot.name }) }))
      .catch(toastError)
      .finally(() => setMigrating(false))
  }
  const recheck = () => {
    if (rechecking) return
    setRechecking(true)
    void groupsApi
      .recheckBot(group.id, bot.id)
      .then(() => toast({ type: 'info', message: t('正在重新检查 {name} 的工作区…', { name: bot.name }) }))
      .catch(toastError)
      .finally(() => setRechecking(false))
  }
  return (
    <Dialog
      open
      width={560}
      title={t('{bot} 的工作区', { bot: bot.name })}
      onClose={onClose}
      footer={
        <>
          <span className="gs-desc">
            {!mine
              ? t('仅 Bot 主人 {owner} 可修改', { owner: bot.ownerName })
              : online
                ? t('改动从下一轮起生效并开始新会话')
                : t('电脑离线，上线后可更改')}
          </span>
          <span className="spacer" />
          <Button onClick={onClose}>{t('完成')}</Button>
        </>
      }
    >
      <GroupBox>
        <div className="rw-ws rw-ws--main" data-testid={`rw-bot-${bot.id}`}>
          <Icon name={group.repo ? repoIcon(group.repo.url) : 'folder'} size={14} />
          <span className="rw-ws__main">
            <span className="rw-ws__name">
              {group.repo ? repoPath(group.repo.url) : t('主目录')}
              <Tag tone="blue">{t('主#repo')}</Tag>
              {s?.activeWorkspaceId ? <Tag tone="blue">{t('独立工作区')}</Tag> : null}
              {s?.extraDirsSuspended ? <Tag tone="orange">{t('个人附加目录已暂停')}</Tag> : null}
              <RepoGit s={s?.git} />
            </span>
            <span className="rw-ws__sub">{workspaceText(s, online)}</span>
          </span>
          <span className="gs-value-line">
            {worktreeBroken && (mine || isAdmin) ? (
              <Button
                size="small"
                variant="primary"
                disabled={!online || !bot.machineId || repairing}
                loading={repairing}
                onClick={repair}
              >
                {t('修复工作区')}
              </Button>
            ) : null}
            {canRecheck ? (
              <Button
                size="small"
                disabled={!online || !bot.machineId || rechecking}
                loading={rechecking}
                onClick={recheck}
              >
                {t('重新检查')}
              </Button>
            ) : null}
            {canMigrate ? (
              <Button
                size="small"
                disabled={!online || !bot.machineId || migrating}
                loading={migrating}
                onClick={migrate}
              >
                {t('转为工作树')}
              </Button>
            ) : null}
            {mine ? (
              <Button size="small" disabled={!online || !bot.machineId} onClick={() => setPicking(true)}>
                {s?.state === 'confirm' ? t('确认…') : t('更改…')}
              </Button>
            ) : null}
          </span>
        </div>
        <BotWorkspaces group={group} bot={bot} state={s} mine={mine} online={online} />
      </GroupBox>
      {group.mode === 'partition' ? (
        <IsolatedWorkspaces group={group} bot={bot} mine={mine} online={online} />
      ) : null}
      <Presence>
        {picking && bot.machineId ? (
          <WorkspacePicker
            group={group}
            bot={{ ...bot, machineId: bot.machineId }}
            onClose={() => setPicking(false)}
          />
        ) : null}
      </Presence>
    </Dialog>
  )
}
