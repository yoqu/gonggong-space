import type { BotAccess, BotDto, MachineDto, Tier, UserBriefDto, UserDto } from '@gonggong/protocol'
import { useEffect, useState } from 'react'
import { useSession } from '../../../app/session'
import { loadBotStates, useWorkspace } from '../../../app/workspace'
import { t } from '../../../i18n'
import { toastError } from '../../../lib/errors'
import { Alert, Button, Form, Tag, toast } from '../../../ui'
import { groupsApi } from '../../groups/api'
import { graduateApprovalGuide } from '../../runs/approvalGuide'
import { APPROVAL_MODE_LABEL, ApprovalFields, type ApprovalValue, approvalMode } from '../ApprovalFields'
import { AudienceFields, type AudienceValue, audiencePatch, audienceValue } from '../AudienceFields'
import type { AccessFocus } from '../accessScope'
import { type BotPatch, botsApi } from '../model'

const sameList = (a: string[], b: string[]) => a.join('\n') === b.join('\n')
const sameAccess = (a: BotAccess, b: BotAccess) => a.trusted === b.trusted && a.others === b.others
const scrollIntoViewRef = (el: HTMLDivElement | null) => el?.scrollIntoView?.({ block: 'nearest' })

const GROUP_TIER_LABEL = (tier: Tier, aiReview: boolean, focus?: AccessFocus) =>
  tier === 'full'
    ? t('完全允许')
    : tier === 'read-only'
      ? t('只读')
      : focus === 'trusted' || focus === 'others'
        ? t('需要审批')
        : APPROVAL_MODE_LABEL[approvalMode({ tier, aiReview })]

export function accessSummary(bot: Pick<BotDto, 'triggerScope' | 'triggerList' | 'access'>): string {
  const v = audienceValue(bot)
  if (v.others !== 'deny') return t('所有人')
  if (v.trusted !== 'deny') return t('信任名单（{n}）', { n: bot.triggerList.length })
  return t('仅你')
}

export function BotAccessPanel({
  bot,
  me,
  users,
  machine,
  groupId,
  focus,
  onDirtyChange,
  onChanged,
}: {
  bot: BotDto
  me: UserDto
  users: UserBriefDto[]
  machine?: MachineDto
  groupId?: string
  focus?: AccessFocus
  onDirtyChange?: (dirty: boolean) => void
  onChanged?: () => void
}) {
  const owner = me.id === bot.ownerId
  const canEdit = owner || me.role === 'sysadmin'
  const demo = useSession((s) => s.tenancy?.demoMode)
  const group = useWorkspace((s) => (groupId ? s.groups.find((g) => g.id === groupId) : undefined))
  const groupStates = useWorkspace((s) => (groupId ? s.botStates[groupId] : undefined))
  const groupState = groupStates?.[bot.id]
  const groupTier = groupState?.tier ?? null

  useEffect(() => {
    if (groupId && group && !groupStates) void loadBotStates(groupId).catch(() => {})
  }, [groupId, group, groupStates])

  const [audience, setAudience] = useState<AudienceValue>(audienceValue(bot))
  const [list, setList] = useState(bot.triggerList)
  const [approval, setApproval] = useState<ApprovalValue>({
    tier: bot.tier,
    alwaysAllow: bot.alwaysAllow,
    aiReview: bot.aiReview,
  })
  const [saving, setSaving] = useState(false)
  const [resettingGroupTier, setResettingGroupTier] = useState(false)

  useEffect(() => {
    setAudience(audienceValue(bot))
    setList(bot.triggerList)
    setApproval({ tier: bot.tier, alwaysAllow: bot.alwaysAllow, aiReview: bot.aiReview })
  }, [bot.id, bot.tier, bot.alwaysAllow, bot.aiReview, bot.triggerScope, bot.triggerList, bot.access, bot])

  const scoped = audiencePatch(audience, bot.access, !!demo)
  const patch: BotPatch = {
    ...(approval.tier !== bot.tier && { tier: approval.tier }),
    ...(scoped.triggerScope !== bot.triggerScope && { triggerScope: scoped.triggerScope }),
    ...(!sameAccess(scoped.access, bot.access) && { access: scoped.access }),
    ...(!sameList(list, bot.triggerList) && { triggerList: list }),
    ...(owner && !sameList(approval.alwaysAllow, bot.alwaysAllow) && { alwaysAllow: approval.alwaysAllow }),
    ...(owner && approval.aiReview !== bot.aiReview && { aiReview: approval.aiReview }),
  }
  const dirty = Object.keys(patch).length > 0

  useEffect(() => {
    onDirtyChange?.(canEdit && dirty)
  }, [canEdit, dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  const save = async () => {
    if (!dirty || saving) return
    setSaving(true)
    try {
      await botsApi.update(bot.id, patch)
      graduateApprovalGuide(me.id)
      const hasLive = 'tier' in patch || 'access' in patch
      const hasNextRun =
        ('aiReview' in patch && !('tier' in patch)) ||
        'alwaysAllow' in patch ||
        'triggerScope' in patch ||
        'triggerList' in patch
      toast({
        type: 'success',
        message: hasLive
          ? hasNextRun
            ? t('{name} 已保存 · 权限改动立即生效，其余稍后生效', { name: bot.name })
            : t('{name} 已保存 · 运行中的任务立即生效', { name: bot.name })
          : t('{name} 已保存 · 下一轮运行起生效', { name: bot.name }),
      })
      onChanged?.()
    } catch (e) {
      toastError(e)
    } finally {
      setSaving(false)
    }
  }

  const resetGroupTier = async () => {
    if (!groupId) return
    setResettingGroupTier(true)
    const previous = groupTier
    const apply = async (tier: Tier | null) => {
      await groupsApi.setBotTier(groupId, bot.id, tier)
      if (groupState)
        useWorkspace.getState().applyEvent({ t: 'group.botState', groupId, state: { ...groupState, tier } })
    }
    try {
      await apply(null)
      graduateApprovalGuide(me.id)
      toast({
        type: 'success',
        message: t('已恢复本群跟随全局审批方式'),
        action: {
          label: t('撤销#undo'),
          onClick: () =>
            void apply(previous)
              .then(() => toast({ type: 'success', message: t('已撤销') }))
              .catch(toastError),
        },
      })
    } catch (e) {
      toastError(e)
    } finally {
      setResettingGroupTier(false)
    }
  }

  const groupOverride = !!groupId && groupTier !== null
  const overrideApplies = groupOverride && focus === 'owner'

  return (
    <div className="bot-panel">
      <Form onSubmit={() => void save()}>
        {groupOverride ? (
          <div
            ref={overrideApplies ? scrollIntoViewRef : undefined}
            className="bot-settings__banner"
            data-focus-row={overrideApplies ? 'owner' : undefined}
          >
            <Alert
              variant="warning"
              title={
                group?.name
                  ? t('当前群「{group}」已单独设为「{tier}」', {
                      group: group.name,
                      tier: GROUP_TIER_LABEL(groupTier, bot.aiReview, focus),
                    })
                  : t('当前群已单独设为「{tier}」', {
                      tier: GROUP_TIER_LABEL(groupTier, bot.aiReview, focus),
                    })
              }
              description={
                focus === 'trusted' || focus === 'others'
                  ? t(
                      '本群审批方式会作为信任名单和其他成员的权限上限覆盖全局设置；恢复跟随全局会立即生效，不用保存。',
                    )
                  : t(
                      '本群单独设置了审批方式，下方全局「审批方式」在本群不生效；恢复跟随全局会立即生效，不用保存。',
                    )
              }
            >
              {canEdit || overrideApplies ? (
                <div className="bot-settings__banner-actions">
                  {overrideApplies ? <Tag tone="blue">{t('本次请求适用')}</Tag> : null}
                  {canEdit ? (
                    <Button size="small" loading={resettingGroupTier} onClick={() => void resetGroupTier()}>
                      {t('恢复跟随全局')}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </Alert>
          </div>
        ) : null}
        <ApprovalFields
          owner={owner}
          canEdit={canEdit}
          demo={demo}
          value={approval}
          focus={overrideApplies ? undefined : focus}
          outdated={
            machine?.online && !machine.features.includes('approvalGates')
              ? (bot.machineName ?? '')
              : undefined
          }
          builtin={
            (bot.agentKind === 'claude' || bot.agentKind === 'codex') &&
            !!machine?.features.includes('builtinReview')
          }
          onChange={setApproval}
        />
        <AudienceFields
          canEdit={canEdit}
          demo={demo}
          value={audience}
          onChange={setAudience}
          list={list}
          users={users}
          ownerId={bot.ownerId}
          focus={focus}
          onListChange={setList}
        />
      </Form>
      {canEdit ? (
        <div className="bot-panel__footer">
          <Button variant="primary" disabled={!dirty || saving} loading={saving} onClick={() => void save()}>
            {t('保存')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
