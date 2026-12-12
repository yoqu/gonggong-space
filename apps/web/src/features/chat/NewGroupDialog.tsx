import {
  AGENT_META,
  type BotDto,
  type BotProbeDto,
  type FeishuIdentityView,
  type GroupDto,
  type UserBriefDto,
  type UserDto,
} from '@gonggong/protocol'
import { type ReactElement, type ReactNode, useId, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useWorkspace } from '../../app/workspace'
import { api, errorText } from '../../lib/api'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { useGet } from '../../lib/useGet'
import {
  Avatar,
  Button,
  Dialog,
  Disclosure,
  GroupBox,
  GroupRow,
  Icon,
  Input,
  MenuButton,
  Presence,
  Switch,
  Tabs,
  Tooltip,
  toast,
} from '../../ui'
import { useAuthOptions } from '../auth/options'
import { BotAvatar } from '../bots/avatars'
import { FeishuMark } from '../feishu/FeishuChatLink'
import { BotPicker, MemberPicker } from '../groups/pickers'
import { RepoPicker, repoPath } from '../repos/RepoPicker'
import {
  AccessResult,
  branchMissing,
  emptyRepo,
  type RepoDraft,
  repoBody,
  repoUnavailable,
  repoValidated,
  workBranchError,
} from '../repos/repo-access'
import { useSettings } from '../settings/store'
import { TerminalFormBody, useTerminalForm } from '../terminal/NewTerminalDialog'
import { DirPicker } from '../workspaces/DirPicker'
import { repoName } from './repo'
import './chat.css'
import { t } from '../../i18n'

export type GroupKind = GroupDto['kind']
type NewTab = 'group' | 'dm' | 'terminal'

const toggle = (list: string[], id: string) =>
  list.includes(id) ? list.filter((x) => x !== id) : [...list, id]

type NewProps = {
  me: UserDto
  onClose: () => void
  /** 从飞书群创建 instead (offered once the main Feishu app is configured). */
  onFromFeishu?: () => void
}

function repoResults(repo: RepoDraft) {
  return new Map<string, BotProbeDto>(
    repo.check && repo.check !== 'checking' ? repo.check.results.map((r) => [r.botId, r]) : [],
  )
}

function repoMissingReason(repo: RepoDraft) {
  if (!repo.url.trim()) return ''
  const wbErr = workBranchError(repo)
  if (wbErr) return t(wbErr as Parameters<typeof t>[0])
  if (repo.check === 'checking') return t('正在检查仓库访问权限…')
  if (branchMissing(repo)) return t('分支 {branch} 不存在', { branch: repo.branch.trim() || 'main' })
  if (!repoValidated(repo)) return t('请等待仓库访问检查完成')
  return ''
}

const baseName = (path: string) =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || path

const MORE_KEY = 'gg.newGroup.more'

/** A labelled line of the form: the label column keeps 群名称 / Bot / 成员 aligned like Feishu's dialog. */
function Line({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="ng-line">
      <span className="ng-line__label">{label}</span>
      <div className="ng-line__body">{children}</div>
    </div>
  )
}

/** What used to be an on-screen description, now a hover / focus help tag. */
function Hint({ text }: { text: string }) {
  return (
    <Tooltip content={text} delay={400}>
      <button type="button" className="ng-hint-btn" aria-label={text}>
        <Icon name="info" size={13} />
      </button>
    </Tooltip>
  )
}

function Chip({
  avatar,
  name,
  tip,
  auto,
  trail,
  onRemove,
  face,
  children,
}: {
  avatar: ReactNode
  name: string
  tip?: string
  /** Joined on its own (a bot's owner): arrives with a brief tint. */
  auto?: boolean
  trail?: ReactNode
  onRemove?: () => void
  /** A focusable face to use instead of the plain one (my bot's directory menu). */
  face?: ReactElement
  children?: ReactNode
}) {
  const body = face ?? (
    <span className="ng-chip__face" tabIndex={tip ? 0 : undefined}>
      {avatar}
      <span className="ng-chip__name">{name}</span>
      {trail}
    </span>
  )
  return (
    <span className={cx('ng-chip', auto && 'ng-chip--auto', onRemove && 'ng-chip--removable')}>
      {tip ? (
        <Tooltip content={tip} delay={400}>
          {body}
        </Tooltip>
      ) : (
        body
      )}
      {onRemove ? (
        <button
          type="button"
          className="ng-chip__x"
          aria-label={t('移除 {name}', { name })}
          onClick={onRemove}
        >
          <Icon name="xmark" size={8} weight={2.4} />
        </button>
      ) : null}
      {children}
    </span>
  )
}

/** A bot in the new chat. My own bots open a menu to pick their working directory on their machine. */
function BotChip({
  bot,
  mine,
  repoBound,
  workdir,
  result,
  onWorkdir,
  onRemove,
}: {
  bot: BotDto
  mine: boolean
  repoBound: boolean
  workdir: string | null
  result?: BotProbeDto
  onWorkdir: (path: string | null) => void
  onRemove: () => void
}) {
  const [picking, setPicking] = useState(false)
  const avatar = <BotAvatar id={bot.id} name={bot.name} size={20} />
  const canPick = mine && !!bot.machineId
  const shown = workdir ?? (repoBound ? null : bot.defaultWorkspace)
  const dir = shown ? baseName(shown) : t('自动创建')
  const tip = [
    AGENT_META[bot.agentKind].name,
    bot.ownerName,
    ...(canPick ? [t('目录 {dir}', { dir })] : []),
  ].join(' · ')
  const trail = (
    <>
      {workdir ? <Icon name="folder" size={11} className="ng-chip__dir" /> : null}
      {result ? <AccessResult result={result} /> : null}
    </>
  )
  return (
    <Chip
      avatar={avatar}
      name={bot.name}
      tip={tip}
      trail={trail}
      onRemove={onRemove}
      face={
        canPick ? (
          <MenuButton
            className="ng-chip__face"
            aria-label={t('{name} 的工作目录', { name: bot.name })}
            items={[
              { header: t('工作目录：{dir}', { dir }) },
              { label: t('选择目录…'), value: 'pick', icon: 'folder' },
              ...(workdir ? [{ label: t('改回自动创建'), value: 'reset' }] : []),
            ]}
            onSelect={(v) => (v === 'pick' ? setPicking(true) : onWorkdir(null))}
          >
            {avatar}
            <span className="ng-chip__name">{bot.name}</span>
            {trail}
          </MenuButton>
        ) : undefined
      }
    >
      <Presence>
        {picking && bot.machineId ? (
          <DirPicker
            machineId={bot.machineId}
            title={t('{name} 的工作目录', { name: bot.name })}
            start={shown}
            onPick={(path) => {
              onWorkdir(path)
              setPicking(false)
            }}
            onClose={() => setPicking(false)}
          />
        ) : null}
      </Presence>
    </Chip>
  )
}

const plus = (label: string) => (
  <button type="button" className="ng-plus" aria-label={label}>
    <Icon name="plus" size={12} weight={2} />
  </button>
)

/** The top bar's「+」: flat 建群 | 私聊 | 新建终端 tabs, preserving drafts across switches. */
export function NewGroupDialog({ me, onClose, onFromFeishu }: NewProps) {
  const [mode, setMode] = useState<NewTab>('group')
  const feishu = useAuthOptions()?.feishuLogin
  const allBots = useWorkspace((s) => s.bots)
  const navigate = useNavigate()
  const reasonId = useId()
  const composing = useRef(false)

  // Group draft
  const [name, setName] = useState('')
  const [isPublic, setPublic] = useState(false)
  const [nameTouched, setNameTouched] = useState(false)
  const [botIds, setBotIds] = useState<string[]>([])
  const [people, setPeople] = useState<string[]>([])
  const [repo, setRepo] = useState<RepoDraft>(() => emptyRepo())
  const [withFeishu, setWithFeishu] = useState(false)
  const [protectBase, setProtectBase] = useState(true)
  /** Directories I picked for my own bots, shared by the group and DM tabs. */
  const [workdirs, setWorkdirs] = useState<Record<string, string>>({})
  const [moreOpen, setMoreOpen] = useState(() => !!localStorage.getItem(MORE_KEY))

  // DM draft
  const [dmBotId, setDmBotId] = useState<string | null>(null)
  const [dmRepo, setDmRepo] = useState<RepoDraft>(() => emptyRepo())

  // Terminal draft (preserved across tab switches)
  const terminal = useTerminalForm({ onClose })

  const [creating, setCreating] = useState(false)
  const busy = creating || terminal.creating
  const usersQ = useGet<UserBriefDto[]>('/users')
  const users = usersQ.data ?? []
  // The Feishu chat is owned by its creator, so it needs their linked Feishu account.
  const feishuId = useGet<FeishuIdentityView>(feishu ? '/me/feishu' : null).data

  const setRepoDraft = (o: Partial<RepoDraft>) => {
    setRepo((r) => ({ ...r, ...o }))
    if (o.url !== undefined && !nameTouched) setName(o.url ? repoName(o.url) : '')
  }
  const setDmRepoDraft = (o: Partial<RepoDraft>) => setDmRepo((r) => ({ ...r, ...o }))

  const picked = botIds.map((id) => allBots.find((b) => b.id === id)).filter((b): b is BotDto => !!b)
  const owners = [...new Set(picked.filter((b) => b.ownerId !== me.id).map((b) => b.ownerId))]
  const manual = people.filter((id) => !owners.includes(id))
  const userName = (id: string) =>
    users.find((u) => u.id === id)?.name ?? allBots.find((b) => b.ownerId === id)?.ownerName ?? ''

  const dmBots = allBots.filter((b) => b.ownerId === me.id || b.sharedWith.includes(me.id))
  const dmBot = dmBotId ? (dmBots.find((b) => b.id === dmBotId) ?? null) : null

  const groupBound = !!repo.url.trim()
  const dmBound = !!dmRepo.url.trim()
  const groupChecking = groupBound && repo.check === 'checking'
  const dmChecking = dmBound && dmRepo.check === 'checking'

  const groupMissing = !name.trim() ? t('请填写群名称') : repoMissingReason(repo)
  const dmMissing = !dmBot ? t('请选择一个 Bot') : repoMissingReason(dmRepo)
  const missingReason = mode === 'group' ? groupMissing : mode === 'dm' ? dmMissing : terminal.missingReason

  const activeRepo = mode === 'group' ? repo : mode === 'dm' ? dmRepo : null
  const activeBound = mode === 'group' ? groupBound : mode === 'dm' ? dmBound : false
  const paused = activeBound && activeRepo && !branchMissing(activeRepo) ? repoUnavailable(activeRepo) : 0
  const pausedNote = paused ? t('{n} 个 Bot 进群后暂停，主人配置凭据后可重新检查', { n: paused }) : ''

  const submitDisabled = mode === 'terminal' ? !terminal.ready : Boolean(missingReason) || busy
  const submitLabel =
    mode === 'terminal'
      ? t('创建')
      : mode === 'dm'
        ? dmChecking
          ? t('检查中…')
          : t('开始私聊')
        : groupChecking
          ? t('检查中…')
          : t('创建群')

  const botChip = (b: BotDto, repoBound: boolean, result: BotProbeDto | undefined, onRemove: () => void) => (
    <BotChip
      key={b.id}
      bot={b}
      mine={b.ownerId === me.id}
      repoBound={repoBound}
      workdir={workdirs[b.id] ?? null}
      result={result}
      onWorkdir={(path) => setWorkdirs(({ [b.id]: _, ...rest }) => (path ? { ...rest, [b.id]: path } : rest))}
      onRemove={onRemove}
    />
  )
  /** My bots get what I picked here (or the system's choice), so none of them waits for a confirmation. */
  const workspacesFor = (ids: string[]) =>
    Object.fromEntries(
      ids
        .filter((id) => allBots.find((b) => b.id === id)?.ownerId === me.id)
        .map((id) => [id, workdirs[id] ?? null]),
    )

  const submitChat = async () => {
    if (submitDisabled || mode === 'terminal') return
    const isDm = mode === 'dm'
    setCreating(true)
    try {
      const group = await api.post<GroupDto>('/groups', {
        name: isDm ? (dmBot?.name ?? '') : name.trim(),
        kind: isDm ? 'dm' : 'group',
        memberIds: isDm ? [] : manual,
        botIds: isDm ? (dmBot ? [dmBot.id] : []) : botIds,
        repo: isDm ? (dmBound ? repoBody(dmRepo, true) : null) : groupBound ? repoBody(repo, true) : null,
        workspaces: workspacesFor(isDm ? (dmBot ? [dmBot.id] : []) : botIds),
        ...((isDm ? dmBound : groupBound) && { protectBase }),
        ...(!isDm && { visibility: isPublic ? 'public' : 'private' }),
      })
      useWorkspace.getState().applyEvent({ t: 'group.updated', group })
      if (group.workBranchConflicts?.length)
        toast({
          type: 'warning',
          message: t('工作分支与其他群重名：{groups}', {
            groups: group.workBranchConflicts.map((c) => c.groupName).join(t('、')),
          }),
        })
      if (!isDm && withFeishu)
        await api.post(`/groups/${group.id}/feishu/chat`, {}).catch((e) =>
          toast({
            type: 'error',
            message: t('群已创建，但没能创建飞书群：{reason}。可在群设置 › 飞书重试', {
              reason: errorText(e),
            }),
          }),
        )
      onClose()
      navigate(`/g/${group.id}`)
    } catch (e) {
      toastError(e)
    } finally {
      setCreating(false)
    }
  }

  const onSubmit = () => (mode === 'terminal' ? terminal.submit() : submitChat())
  const results = repoResults(repo)
  const dmResults = repoResults(dmRepo)

  // Rarely changed, so folded; developers who open it once find it open next time.
  const more = (draft: RepoDraft, set: (o: Partial<RepoDraft>) => void, ids: string[], extra?: ReactNode) => (
    <Disclosure
      className="ng-more"
      title={t('更多设置')}
      summary={draft.url.trim() ? repoPath(draft.url) : undefined}
      open={moreOpen}
      onToggle={(open) => {
        setMoreOpen(open)
        localStorage.setItem(MORE_KEY, open ? '1' : '')
      }}
    >
      <GroupBox>
        {extra}
        <RepoPicker draft={draft} set={set} botIds={ids} clearable showWorkBranch />
        {draft.url.trim() ? (
          <GroupRow label={t('禁止直推基准分支')}>
            <Switch aria-label={t('禁止直推基准分支')} checked={protectBase} onChange={setProtectBase} />
          </GroupRow>
        ) : null}
      </GroupBox>
    </Disclosure>
  )

  const tabs = (
    <Tabs
      aria-label={t('新建')}
      items={[
        { value: 'group' as const, label: t('建群'), disabled: busy },
        { value: 'dm' as const, label: t('私聊#new'), disabled: busy },
        { value: 'terminal' as const, label: t('新建终端'), disabled: busy },
      ]}
      value={mode}
      onChange={(next) => {
        if (!busy) setMode(next)
      }}
    />
  )

  const submit = (
    <Button
      variant="primary"
      disabled={submitDisabled}
      loading={busy}
      aria-describedby={missingReason ? reasonId : undefined}
      onClick={() => void onSubmit()}
    >
      {submitLabel}
    </Button>
  )

  const feishuLine =
    feishu && feishuId ? (
      <div className="ng-feishu">
        <span className="ng-feishu__mark">
          <FeishuMark size={16} />
        </span>
        <span className="ng-feishu__label">{t('同时创建飞书群')}</span>
        {feishuId.identity ? (
          <Hint text={t('用群名称新建飞书群并关联，拉入已绑定飞书的成员和 Bot')} />
        ) : (
          <button
            type="button"
            className="ng-link"
            onClick={() => {
              onClose()
              useSettings.getState().open('account')
            }}
          >
            {t('先绑定飞书 ›')}
          </button>
        )}
        <Switch
          aria-label={t('同时创建飞书群')}
          checked={withFeishu}
          disabled={!feishuId.identity}
          onChange={setWithFeishu}
        />
      </div>
    ) : null

  const memberUser = (id: string) => users.find((u) => u.id === id)

  return (
    <Dialog
      open
      width={520}
      closeOnBackdrop={false}
      title={mode === 'terminal' ? t('新建终端') : t('发起会话')}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <>
          <div className="ng-foot">
            {mode === 'group' && feishu && onFromFeishu ? (
              <Button variant="plain" size="small" disabled={busy} onClick={onFromFeishu}>
                {t('从飞书群创建…')}
              </Button>
            ) : null}
            {pausedNote ? <span className="ng-foot__warn">{pausedNote}</span> : null}
          </div>
          <Button disabled={busy} onClick={onClose}>
            {t('取消')}
          </Button>
          {/* Why it can't be created yet shows on hover instead of a line of text in the footer. */}
          <span className="ng-submit">
            {submit}
            <span id={reasonId} role="tooltip" className="ng-submit__why" aria-live="polite">
              {mode === 'terminal' ? '' : missingReason}
            </span>
          </span>
        </>
      }
    >
      <div className={mode === 'terminal' ? 'nt-form' : 'ng'}>
        {tabs}
        {mode === 'group' ? (
          <>
            <div className="ng-form">
              <Line label={t('群名称')}>
                <Input
                  aria-label={t('群名称')}
                  value={name}
                  maxLength={60}
                  placeholder={t('输入群名称')}
                  autoFocus
                  enterKeyHint="done"
                  onCompositionStart={() => {
                    composing.current = true
                  }}
                  onCompositionEnd={() => {
                    setTimeout(() => {
                      composing.current = false
                    })
                  }}
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' &&
                      !composing.current &&
                      !e.nativeEvent.isComposing &&
                      e.keyCode !== 229
                    )
                      void submitChat()
                  }}
                  onChange={(e) => {
                    setNameTouched(true)
                    setName(e.target.value)
                  }}
                />
              </Line>

              <Line label="Bot">
                <div className="ng-chips">
                  {picked.map((b) =>
                    botChip(b, groupBound, results.get(b.id), () =>
                      setBotIds(botIds.filter((id) => id !== b.id)),
                    ),
                  )}
                  <BotPicker
                    trigger={plus(t('添加 Bot'))}
                    bots={allBots}
                    isOn={(id) => botIds.includes(id)}
                    onPick={(b) => setBotIds(toggle(botIds, b.id))}
                  />
                </div>
              </Line>

              <Line label={t('成员')}>
                <fieldset className="ng-chips" aria-label={t('成员')}>
                  <Chip
                    avatar={<Avatar name={me.name} src={me.avatar ?? undefined} size={20} />}
                    name={me.name}
                    tip={t('群管理员')}
                  />
                  {owners.map((id) => (
                    <Chip
                      key={id}
                      auto
                      avatar={
                        <Avatar name={userName(id)} src={memberUser(id)?.avatar ?? undefined} size={20} />
                      }
                      name={userName(id)}
                      tip={t('Bot 主人，自动加入')}
                    />
                  ))}
                  {manual.map((id) => (
                    <Chip
                      key={id}
                      avatar={
                        <Avatar name={userName(id)} src={memberUser(id)?.avatar ?? undefined} size={20} />
                      }
                      name={userName(id)}
                      onRemove={() => setPeople(people.filter((p) => p !== id))}
                    />
                  ))}
                  <MemberPicker
                    trigger={plus(t('添加成员'))}
                    users={users.filter(
                      (u) => u.id !== me.id && !owners.includes(u.id) && !manual.includes(u.id),
                    )}
                    loading={!usersQ.data && !usersQ.error}
                    status={
                      usersQ.error ? (
                        <span className="ng-error">
                          {t('成员列表加载失败')}
                          <Button size="small" loading={usersQ.loading} onClick={usersQ.reload}>
                            {t('重试')}
                          </Button>
                        </span>
                      ) : undefined
                    }
                    onAdd={(ids) => setPeople([...people, ...ids])}
                  />
                </fieldset>
              </Line>
            </div>

            {feishuLine}

            {more(
              repo,
              setRepoDraft,
              botIds,
              <GroupRow
                label={
                  <span className="ng-label-hint">
                    {t('公开频道')}
                    <Hint text={t('团队成员可在「浏览频道」中找到并自行加入')} />
                  </span>
                }
              >
                <Switch aria-label={t('公开频道')} checked={isPublic} onChange={setPublic} />
              </GroupRow>,
            )}
          </>
        ) : mode === 'dm' ? (
          <>
            <div className="ng-form">
              <Line label="Bot">
                <div className="ng-chips">
                  {dmBot ? botChip(dmBot, dmBound, dmResults.get(dmBot.id), () => setDmBotId(null)) : null}
                  <BotPicker
                    trigger={plus(dmBot ? t('更换 Bot') : t('选择 Bot'))}
                    bots={dmBots}
                    isOn={(id) => dmBotId === id}
                    onPick={(b, close) => {
                      setDmBotId(b.id)
                      close()
                    }}
                  />
                </div>
              </Line>
              {!dmBots.length ? (
                <p className="ng-empty">{t('还没有可用于私聊的 Bot，先新建或请同事共享一个 Bot')}</p>
              ) : null}
            </div>

            {more(dmRepo, setDmRepoDraft, dmBot ? [dmBot.id] : [])}
          </>
        ) : (
          <TerminalFormBody form={terminal} />
        )}
      </div>
    </Dialog>
  )
}
