import type { ArtifactShareDto, ArtifactVisibility, TeamMemberDto, WorkDto } from '@gonggong/protocol'
import { QRCodeSVG } from 'qrcode.react'
import { useCallback, useEffect, useState } from 'react'
import { create } from 'zustand'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api, errorText } from '../../lib/api'
import { copyWithToast } from '../../lib/clipboard'
import { toastError } from '../../lib/errors'
import { localDate } from '../../lib/time'
import { useGet } from '../../lib/useGet'
import {
  Alert,
  Avatar,
  Button,
  Checkbox,
  ConfirmActionDialog,
  Dialog,
  Icon,
  Presence,
  SegmentedControl,
  Select,
  Spinner,
  Switch,
  toast,
  useDiscardGuard,
} from '../../ui'
import { isGroupAdmin } from '../groups/GroupNotice'
import { ArtifactMembers } from './ArtifactMembers'
import { useArtifactPage } from './host'
import { moveArtifact, setArtifactVisibility, transferArtifactOwner, useArtifactEntry } from './store'

// Stitch's Share (capability list §9) on 共工's preview shares: one public link to the artifact's head, read-only.

interface ShareEntry {
  share: ArtifactShareDto | null
  loading: boolean
  error: string
}

const useShares = create<Record<string, ShareEntry | undefined>>()(() => ({}))
const inflightShares = new Set<string>()

async function loadShare(artifactId: string, force = false) {
  if (inflightShares.has(artifactId)) return
  const cur = useShares.getState()[artifactId]
  if (!force && cur && (cur.share || cur.error)) return
  inflightShares.add(artifactId)
  useShares.setState((s) => ({
    [artifactId]: {
      share: s[artifactId]?.share ?? null,
      loading: true,
      error: s[artifactId]?.error ?? '',
    },
  }))
  try {
    const share = await api.get<ArtifactShareDto>(`/artifacts/${artifactId}/share`)
    useShares.setState({ [artifactId]: { share, loading: false, error: '' } })
  } catch (e) {
    useShares.setState((s) => ({
      [artifactId]: {
        share: s[artifactId]?.share ?? null,
        loading: false,
        error: errorText(e),
      },
    }))
  } finally {
    inflightShares.delete(artifactId)
  }
}

/**
 * The artifact's share link, loaded on first use; `set` turns it on or off (managers only, the server checks), with
 * `follow` makes it follow the latest version or locks it to the newest one, with `locked` gives it a fresh password
 * or drops it.
 */
export function useArtifactShare(artifactId: string) {
  const entry = useShares((s) => s[artifactId])
  const share = entry?.share ?? null
  const loading = entry ? entry.loading : true
  const error = entry?.error ?? ''
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const cur = useShares.getState()[artifactId]
    if (!cur || (cur.error && !cur.share)) void loadShare(artifactId, Boolean(cur?.error))
  }, [artifactId])
  const reload = useCallback(() => {
    void loadShare(artifactId, true)
  }, [artifactId])
  const set = useCallback(
    async (enabled: boolean, opts: { follow?: boolean; locked?: boolean } = {}) => {
      setBusy(true)
      try {
        const s = await api.post<ArtifactShareDto>(`/artifacts/${artifactId}/share`, { enabled, ...opts })
        useShares.setState({ [artifactId]: { share: s, loading: false, error: '' } })
        return s
      } catch (e) {
        toastError(e)
        return null
      } finally {
        setBusy(false)
      }
    },
    [artifactId],
  )
  return { share, error, loading, reload, busy, set }
}

/** Tests: forget loaded shares. */
export const resetShares = () => {
  inflightShares.clear()
  useShares.setState({}, true)
}

/** Who may turn the link on or off: the server-computed `canManage` (owner or work admin), never in demo mode. */
export function useShareAccess(
  groupId: string,
  botId: string | null | undefined,
  createdBy?: string | null,
  canManage?: boolean,
): string | null {
  const me = useSession((s) => s.user?.id)
  const demo = useSession((s) => !!s.tenancy?.demoMode)
  const group = useWorkspace((s) => s.groups.find((g) => g.id === groupId))
  const owner = useWorkspace((s) => s.bots.find((b) => b.id === botId)?.ownerId)
  if (demo) return t('演示模式下不能开启分享')
  if (canManage !== undefined) return canManage ? null : t('只有作品所有者或文档管理员能开关分享')
  if (me && (createdBy === me || (!createdBy && (owner === me || (group && isGroupAdmin(group, me))))))
    return null
  return t('只有作品所有者或文档管理员能开关分享')
}

/** Who manages it (sets visibility, members, bound group, transfer): server `canManage` when known. */
export function useArtifactManager(
  groupId: string,
  botId: string | null | undefined,
  createdBy: string | null,
  canManage?: boolean,
) {
  const me = useSession((s) => s.user?.id)
  const group = useWorkspace((s) => s.groups.find((g) => g.id === groupId))
  const owner = useWorkspace((s) => s.bots.find((b) => b.id === botId)?.ownerId)
  if (canManage !== undefined) return canManage
  return !!me && (createdBy === me || (!createdBy && (owner === me || (!!group && isGroupAdmin(group, me)))))
}

const VISIBILITY_NOTE: Record<ArtifactVisibility, string> = {
  private: t('仅所有者、文档管理员和已授权成员能打开'),
  group: t('本群成员默认可只读查看，所有者、文档管理员和协作者可修改'),
  team: t('本团队成员都能查看和演示，所有者、文档管理员和协作者可修改'),
}

const DM_VISIBILITY_NOTE: Record<'private' | 'team', string> = {
  private: t('仅所有者、文档管理员和已授权成员能打开'),
  team: t('本团队成员都能只读查看和演示，所有者、文档管理员和协作者可修改'),
}

const WORKS_VISIBILITY_NOTE: Record<'private' | 'team', string> = {
  private: t('仅所有者、文档管理员和已授权成员能打开'),
  team: t('本团队成员都能查看和演示，所有者、文档管理员和协作者可修改'),
}

const expiry = (at: string | null) => (at ? t('链接 {date} 到期', { date: localDate(at) }) : '')

/** The share link to a screen of the prototype (the shell plays `#play:<id>`). */
export const screenLink = (url: string, screen?: string) => (screen ? `${url}#play:${screen}` : url)

/** What to send someone: the link, and its password when it has one. */
export const shareText = (url: string, password: string | null) =>
  password ? `${url}\n${t('访问密码：{password}', { password })}` : url

export const copiedToast = (password: string | null) => (password ? t('链接和密码已复制') : t('链接已复制'))

/** A locked link's 4 digits, large enough to read out. */
function Password({ value }: { value: string }) {
  return (
    <span className="art-share__digits" role="img" aria-label={t('访问密码 {password}', { password: value })}>
      {value.split('').map((d, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: digits repeat and never move
        <span key={i}>{d}</span>
      ))}
    </span>
  )
}

/** 权限与分享: ownership transfer, bound group, visibility, collaborators, and public share link in one dialog. */
export function ShareDialog({
  title,
  artifactId,
  groupId,
  botId,
  visibility,
  createdBy,
  canManage,
  teamId: teamIdProp,
  groupKind: groupKindProp,
  creatorName,
  creatorAvatar,
  onChanged,
  onClose,
}: {
  title?: string
  artifactId: string
  groupId: string
  botId: string | null | undefined
  visibility: ArtifactVisibility
  createdBy: string | null
  canManage?: boolean
  teamId?: string
  groupKind?: WorkDto['groupKind']
  creatorName?: string | null
  creatorAvatar?: string | null
  onChanged?: () => void
  onClose: () => void
}) {
  const { share, error: loadError, loading, reload, busy, set } = useArtifactShare(artifactId)
  const detail = useArtifactEntry(artifactId)?.artifact
  const groups = useWorkspace((s) => s.groups)
  const managed = canManage ?? detail?.canManage
  const resolvedTeamId = teamIdProp ?? detail?.teamId ?? groups.find((g) => g.id === groupId)?.teamId
  const denied = useShareAccess(groupId, botId, createdBy, managed)
  const canScope = useArtifactManager(groupId, botId, createdBy, managed)
  const page = useArtifactPage()
  const resolvedGroupKind =
    groupKindProp ??
    page?.groupKind ??
    (groups.find((g) => g.id === groupId)?.kind as WorkDto['groupKind'] | undefined)
  const [curGroupId, setCurGroupId] = useState(groupId)
  const [curGroupKind, setCurGroupKind] = useState<WorkDto['groupKind'] | undefined>(resolvedGroupKind)
  const [curOwnerId, setCurOwnerId] = useState<string | null>(createdBy)
  const [curOwnerName, setCurOwnerName] = useState<string | null>(creatorName ?? detail?.creatorName ?? null)
  const [curOwnerAvatar, setCurOwnerAvatar] = useState<string | null>(creatorAvatar ?? null)
  const teamMembersRes = useGet<TeamMemberDto[]>(
    canScope && resolvedTeamId ? `/teams/${resolvedTeamId}/members` : null,
  )

  const dm = curGroupKind === 'dm'
  const standalone = curGroupKind === 'works'
  const task = curGroupKind === 'task'
  const noGroup = dm || standalone || task
  const [scope, setScope] = useState(visibility)
  const [saving, setSaving] = useState(false)
  const [transferring, setTransferring] = useState(false)
  const [nextOwner, setNextOwner] = useState<string | null>(null)
  const [keepCollaborator, setKeepCollaborator] = useState(true)
  const [confirmTransfer, setConfirmTransfer] = useState(false)
  const [transferBusy, setTransferBusy] = useState(false)
  const [moveBusy, setMoveBusy] = useState(false)
  const UNBIND = '__standalone__'
  const [pickedGroup, setPickedGroup] = useState<string>(standalone || task ? UNBIND : curGroupId)

  const effectiveScope: ArtifactVisibility = noGroup && scope === 'group' ? 'private' : scope
  const changeScope = async (next: ArtifactVisibility) => {
    const was = scope
    setScope(next)
    setSaving(true)
    try {
      await setArtifactVisibility(artifactId, next)
      onChanged?.()
    } catch (e) {
      setScope(was)
      toastError(e)
    } finally {
      setSaving(false)
    }
  }

  const ownerCandidate = teamMembersRes.data?.find((m) => m.userId === curOwnerId)
  const displayOwnerName = curOwnerName ?? ownerCandidate?.name ?? null
  const displayOwnerAvatar = curOwnerAvatar ?? ownerCandidate?.avatar ?? null
  const transferOptions = (teamMembersRes.data ?? [])
    .filter((m) => m.userId !== curOwnerId)
    .map((m) => ({ value: m.userId, label: m.name }))
  const nextOwnerName = teamMembersRes.data?.find((m) => m.userId === nextOwner)?.name ?? ''

  const doTransfer = async () => {
    if (!nextOwner) return
    setTransferBusy(true)
    try {
      const updated = await transferArtifactOwner(artifactId, nextOwner, keepCollaborator)
      const pickedMember = teamMembersRes.data?.find((m) => m.userId === nextOwner)
      setCurOwnerId(updated.createdBy ?? nextOwner)
      setCurOwnerName(pickedMember?.name ?? updated.creatorName ?? null)
      setCurOwnerAvatar(pickedMember?.avatar ?? null)
      onChanged?.()
    } finally {
      setTransferBusy(false)
    }
  }

  const groupOptions = [
    { value: UNBIND, label: t('不关联群（独立作品）') },
    ...groups
      .filter((g) => g.kind === 'group' && (!resolvedTeamId || g.teamId === resolvedTeamId))
      .map((g) => ({ value: g.id, label: g.name })),
  ]
  const currentGroupKey = standalone || task ? UNBIND : curGroupId
  const groupDirty = !dm && !task && pickedGroup !== currentGroupKey

  const doMove = async () => {
    if (!groupDirty) return
    setMoveBusy(true)
    try {
      const targetId = pickedGroup === UNBIND ? null : pickedGroup
      const moved = await moveArtifact(artifactId, targetId)
      setCurGroupId(moved.groupId)
      setCurGroupKind(targetId === null ? 'works' : 'group')
      setScope(moved.visibility)
      toast({
        type: 'success',
        message: targetId === null ? t('已取消关联群') : t('已更新关联群'),
      })
      onChanged?.()
    } catch (e) {
      toastError(e)
    } finally {
      setMoveBusy(false)
    }
  }

  const on = !!share?.enabled
  // Before the link exists the password switch is an option of turning it on, so no unlocked link ever goes out.
  const [lockFirst, setLockFirst] = useState(false)
  const locked = on ? !!share?.password : lockFirst
  const turnOn = async () => {
    const s = await set(true, lockFirst ? { locked: true } : {})
    if (s?.url) await copyWithToast(shareText(s.url, s.password), copiedToast(s.password))
  }
  const scopeItems = noGroup
    ? [
        { value: 'private' as const, label: t('部分人员'), disabled: !canScope || saving },
        { value: 'team' as const, label: t('公开#scope'), disabled: !canScope || saving },
      ]
    : [
        { value: 'private' as const, label: t('部分人员'), disabled: !canScope || saving },
        { value: 'group' as const, label: t('项目组'), disabled: !canScope || saving },
        { value: 'team' as const, label: t('公开#scope'), disabled: !canScope || saving },
      ]
  const scopeNote = standalone
    ? WORKS_VISIBILITY_NOTE[effectiveScope === 'team' ? 'team' : 'private']
    : dm || task
      ? DM_VISIBILITY_NOTE[effectiveScope === 'team' ? 'team' : 'private']
      : VISIBILITY_NOTE[scope]
  const anyBusy = saving || moveBusy || transferBusy || busy
  const guard = useDiscardGuard(Boolean(groupDirty || transferring) && !anyBusy, onClose)
  const handleClose = () => {
    if (!anyBusy) guard.requestClose()
  }

  return (
    <>
      <Dialog open onClose={handleClose} closeOnScrim={false} title={title ?? t('分享产物')} width={460}>
        <div className="art-share">
          {displayOwnerName || canScope ? (
            <div className="art-share__scope art-owner">
              <div className="art-owner__row">
                <div className="art-owner__who">
                  <strong>{t('所有者')}</strong>
                  {displayOwnerName ? (
                    <span className="art-owner__person">
                      <Avatar name={displayOwnerName} src={displayOwnerAvatar ?? undefined} size={22} />
                      <span>{displayOwnerName}</span>
                    </span>
                  ) : (
                    <small>{t('未指定所有者')}</small>
                  )}
                </div>
                {canScope && !transferring ? (
                  <Button size="small" onClick={() => setTransferring(true)}>
                    {t('移交所有权')}
                  </Button>
                ) : null}
              </div>
              {canScope && transferring ? (
                <div className="art-owner__transfer">
                  {teamMembersRes.error ? (
                    <Alert
                      variant="error"
                      description={teamMembersRes.error}
                      retrying={teamMembersRes.loading}
                      onRetry={teamMembersRes.reload}
                    />
                  ) : null}
                  <Select
                    label={t('新所有者')}
                    placeholder={t('选择新所有者')}
                    options={transferOptions}
                    value={nextOwner}
                    disabled={transferBusy || !transferOptions.length}
                    onChange={setNextOwner}
                  />
                  <Checkbox
                    checked={keepCollaborator}
                    disabled={transferBusy}
                    onChange={setKeepCollaborator}
                    label={t('保留原所有者为协作者')}
                  />
                  <div className="art-owner__actions">
                    <Button
                      size="small"
                      disabled={transferBusy}
                      onClick={() => {
                        setTransferring(false)
                        setNextOwner(null)
                      }}
                    >
                      {t('取消')}
                    </Button>
                    <Button
                      size="small"
                      variant="primary"
                      loading={transferBusy}
                      disabled={!nextOwner || transferBusy}
                      onClick={() => setConfirmTransfer(true)}
                    >
                      {t('确认移交')}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
          {canScope && !dm && !task ? (
            <div className="art-share__scope">
              <strong>{t('关联群')}</strong>
              <div className="art-members__add">
                <Select
                  label={t('关联群')}
                  options={groupOptions}
                  value={pickedGroup}
                  disabled={moveBusy}
                  onChange={(v) => v && setPickedGroup(v)}
                />
                {groupDirty ? (
                  <Button size="small" variant="primary" loading={moveBusy} onClick={() => void doMove()}>
                    {t('应用')}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          <div className="art-share__scope">
            <strong>{t('可见范围')}</strong>
            <SegmentedControl<ArtifactVisibility>
              aria-label={t('可见范围')}
              size="small"
              value={effectiveScope}
              onChange={(v) => void changeScope(v)}
              items={scopeItems}
            />
            <small>{canScope ? scopeNote : t('只有作品所有者或文档管理员能修改可见范围')}</small>
          </div>
          <ArtifactMembers
            artifactId={artifactId}
            teamId={resolvedTeamId}
            createdBy={curOwnerId}
            canManage={canScope}
          />
          {!share && !loadError ? (
            <Spinner />
          ) : loadError && !share ? (
            <Alert
              variant="error"
              title={t('分享状态加载失败')}
              description={loadError}
              retrying={loading}
              onRetry={reload}
            />
          ) : (
            <>
              <div className="art-share__row">
                <div>
                  <strong>{t('开启分享')}</strong>
                  <small>
                    {on ? t('任何拿到链接的人都能查看') : t('未开启，仅上方可见范围内成员可打开')}
                  </small>
                </div>
                <Switch
                  aria-label={t('开启分享')}
                  checked={on}
                  disabled={!share || !!denied}
                  loading={busy}
                  onChange={(v) => void set(v)}
                />
              </div>
              {denied ? (
                <p className="art-share__denied" role="note">
                  <Icon name="lock" size={13} />
                  {denied}
                </p>
              ) : null}
              {on && share?.latest ? (
                <div className="art-share__scope">
                  <strong>{t('链接内容')}</strong>
                  <SegmentedControl<'pin' | 'follow'>
                    aria-label={t('链接内容')}
                    size="small"
                    value={share.version ? 'pin' : 'follow'}
                    onChange={(v) => void set(true, { follow: v === 'follow' })}
                    items={[
                      {
                        value: 'pin',
                        label: t('锁定 v{n}', { n: share.version ?? share.latest }),
                        disabled: busy || !!denied,
                      },
                      { value: 'follow', label: t('始终最新'), disabled: busy || !!denied },
                    ]}
                  />
                  {share.version && share.version < share.latest ? (
                    <div className="art-share__stale">
                      <small>
                        {t('已有更新的 v{n}，对方仍看到 v{m}', { n: share.latest, m: share.version })}
                      </small>
                      <Button
                        size="small"
                        loading={busy}
                        disabled={busy || !!denied}
                        onClick={() => void set(true, { follow: false })}
                      >
                        {t('更新到 v{n}', { n: share.latest })}
                      </Button>
                    </div>
                  ) : (
                    <small>
                      {share.version
                        ? t('Bot 再修改，对方看到的内容也不变')
                        : t('Bot 修改后，对方看到的内容随之更新')}
                    </small>
                  )}
                </div>
              ) : null}
              <div className="art-share__lock">
                <div className="art-share__row">
                  <div>
                    <strong>{t('密码访问')}</strong>
                    <small>
                      {locked ? t('打开链接后需输入 4 位数字密码') : t('开启后自动生成 4 位数字密码')}
                    </small>
                  </div>
                  <Switch
                    aria-label={t('密码访问')}
                    checked={locked}
                    disabled={!share || busy || !!denied}
                    onChange={(v) => (on ? void set(true, { locked: v }) : setLockFirst(v))}
                  />
                </div>
                {on && share?.password ? (
                  <div className="art-share__password">
                    <Password value={share.password} />
                    <Button
                      size="small"
                      variant="plain"
                      icon="arrow-clockwise"
                      loading={busy}
                      disabled={busy || !!denied}
                      onClick={() => void set(true, { locked: true })}
                    >
                      {t('换一个')}
                    </Button>
                  </div>
                ) : null}
              </div>
              {on && share?.url ? (
                <div className="art-share__link">
                  <code title={share.url}>{share.url}</code>
                  <small>{expiry(share.expiresAt)}</small>
                </div>
              ) : null}
              {on ? (
                <Button
                  variant="primary"
                  icon="link"
                  disabled={!share?.url}
                  onClick={() =>
                    share?.url &&
                    void copyWithToast(shareText(share.url, share.password), copiedToast(share.password))
                  }
                >
                  {share?.password ? t('复制链接和密码') : t('复制链接')}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  icon="link"
                  loading={busy}
                  disabled={!share || busy || !!denied}
                  onClick={() => void turnOn()}
                >
                  {lockFirst ? t('开启并复制链接和密码') : t('开启并复制链接')}
                </Button>
              )}
            </>
          )}
        </div>
      </Dialog>
      <Presence>
        {confirmTransfer && nextOwner ? (
          <ConfirmActionDialog
            title={t('要将所有权移交给 {name} 吗？', { name: nextOwnerName })}
            consequences={[
              keepCollaborator
                ? t('移交后你将保留协作者编辑权限')
                : t('移交后你不再保留协作者权限，若作品未公开或你不在其所属群，可能无法继续访问'),
              t('新所有者可以管理权限、分享链接或再次移交'),
            ]}
            variant={keepCollaborator ? 'primary' : 'destructive'}
            label={t('确认移交')}
            done={t('已将所有权移交给 {name}', { name: nextOwnerName })}
            run={doTransfer}
            onDone={() => {
              setConfirmTransfer(false)
              setTransferring(false)
              setNextOwner(null)
            }}
            onClose={() => setConfirmTransfer(false)}
          />
        ) : null}
      </Presence>
      {guard.dialog}
    </>
  )
}

/** Show QR Code: the share link (to `screen` when given) for a phone to scan; turns sharing on in place. */
export function QrDialog({
  artifactId,
  groupId,
  botId,
  createdBy,
  canManage,
  screen,
  onClose,
}: {
  artifactId: string
  groupId: string
  botId: string | null | undefined
  createdBy?: string | null
  canManage?: boolean
  screen?: string
  onClose: () => void
}) {
  const { share, error: loadError, loading, reload, busy, set } = useArtifactShare(artifactId)
  const detail = useArtifactEntry(artifactId)?.artifact
  const denied = useShareAccess(
    groupId,
    botId,
    createdBy ?? detail?.createdBy,
    canManage ?? detail?.canManage,
  )
  const url = share?.enabled && share.url ? screenLink(share.url, screen) : null
  return (
    <Dialog open onClose={busy ? () => {} : onClose} closeOnScrim={!busy} title={t('扫码查看')} width={340}>
      {!share && !loadError ? (
        <div className="art-qr art-qr--off">
          <Spinner />
        </div>
      ) : loadError && !share ? (
        <Alert
          variant="error"
          title={t('分享状态加载失败')}
          description={loadError}
          retrying={loading}
          onRetry={reload}
        />
      ) : url ? (
        <div className="art-qr">
          <div className="art-qr__code" data-testid="art-qr">
            <QRCodeSVG value={url} size={196} marginSize={2} />
          </div>
          <small>{t('用手机扫码打开原型')}</small>
          {share?.password ? (
            <div className="art-share__password">
              <small>{t('访问密码')}</small>
              <Password value={share.password} />
            </div>
          ) : null}
          <small>{expiry(share?.expiresAt ?? null)}</small>
          <Button
            size="small"
            icon="link"
            onClick={() =>
              void copyWithToast(
                shareText(url, share?.password ?? null),
                copiedToast(share?.password ?? null),
              )
            }
          >
            {share?.password ? t('复制链接和密码') : t('复制链接')}
          </Button>
        </div>
      ) : (
        <div className="art-qr art-qr--off">
          <Icon name="qrcode" size={36} />
          <small>{t('二维码打开分享链接，开启后任何拿到链接的人都能查看')}</small>
          {denied ? <small className="art-share__denied">{denied}</small> : null}
          <Button
            variant="primary"
            size="small"
            loading={busy}
            disabled={!share || busy || !!denied}
            onClick={() => void set(true)}
          >
            {t('开启分享并生成二维码')}
          </Button>
        </div>
      )}
    </Dialog>
  )
}
