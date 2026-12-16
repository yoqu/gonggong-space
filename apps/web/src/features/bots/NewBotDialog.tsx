import {
  AGENT_KINDS,
  AGENT_META,
  type AgentKind,
  type BotDto,
  type BotOwnerDto,
  type BotRole,
  type FeishuAppView,
  INHERIT_PROVIDER,
  type MachineDto,
  type UserDto,
} from '@gonggong/protocol'
import { lazy, type ReactNode, Suspense, useEffect, useId, useMemo, useState } from 'react'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { toastError } from '../../lib/errors'
import { ago } from '../../lib/time'
import { useGet } from '../../lib/useGet'
import {
  Alert,
  Avatar,
  Button,
  Dialog,
  Form,
  FormRow,
  GroupBox,
  GroupRow,
  type ModalAction,
  PopUpButton,
  Presence,
  RadioGroup,
  Spinner,
  Tag,
  TextField,
  toast,
  useDiscardGuard,
} from '../../ui'
import { FeishuAppTag } from '../feishu/FeishuAppTag'
import { BindCodePanel, useBindCode } from '../machines/BindCodePanel'
import { OS_LABEL } from '../machines/model'
import { providerBlocked } from '../machines/providers'
import { avatarSrc, RolePicker, roleFace } from './avatars'
import { BotEnginePicker, BotEngineTrigger, type BotEngineValue, buildAgentOptions } from './BotEnginePicker'
import { choiceProvider, useMachineProviders, useProviderCatalog } from './BotProvider'
import { DefaultWorkspaceRow } from './DefaultWorkspaceField'
import { agentUnavailableText, botsApi, reportedAgent } from './model'
import { useDm } from './ShareRequest'
import './bots.css'

const FeishuScanDialog = lazy(() =>
  import('../feishu/FeishuScanDialog').then((m) => ({ default: m.FeishuScanDialog })),
)

interface Props {
  me: UserDto
  /** Preselected when it is one of the first owner's machines (opened right after binding it). */
  machineId?: string
  onClose: () => void
  onCreated?: (bot: BotDto) => void
}

interface Draft {
  ownerId: string
  machineId: string | null
  engine: BotEngineValue
  name: string
  touched: boolean
  avatar: BotRole
  prompt: string
  workspace: string | null
}

const autoName = (owner: BotOwnerDto, agent: AgentKind) =>
  t('{owner}的 {agent}', { owner: owner.name, agent: AGENT_META[agent].name })

function draftFor(owner: BotOwnerDto, machines: MachineDto[], prompt = '', pickedId?: string): Draft {
  const m = machines.find((x) => x.id === pickedId) ?? machines.find((x) => x.online) ?? machines[0]
  const agent = (m && AGENT_KINDS.find((k) => reportedAgent(m, k))) || 'claude'
  return {
    ownerId: owner.id,
    machineId: m?.id ?? null,
    engine: { agent, provider: INHERIT_PROVIDER, model: null, effort: null },
    name: autoName(owner, agent),
    touched: false,
    avatar: 'role-agent',
    prompt,
    workspace: null,
  }
}

function NewBotEngineRow({
  machine,
  meId,
  ownerId,
  value,
  onChange,
}: {
  machine?: MachineDto
  meId: string
  ownerId: string
  value: BotEngineValue
  onChange: (next: BotEngineValue) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const reason = machine ? providerBlocked(meId, ownerId, machine) : null
  const [view] = useMachineProviders(machine?.id ?? null, !machine || !!reason)
  const pickedCatalog = useProviderCatalog(
    machine?.id ?? null,
    value.agent,
    !machine || reason || !view ? null : choiceProvider(view, value.agent, value.provider),
  )
  const catalog = pickedCatalog ?? (machine ? reportedAgent(machine, value.agent)?.catalog : null) ?? null
  const agents = useMemo(() => buildAgentOptions(machine), [machine])

  return (
    <div className="newbot__engine">
      <BotEngineTrigger
        agent={value.agent}
        catalog={catalog}
        model={value.model}
        effort={value.effort}
        expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      />
      {expanded ? (
        <BotEnginePicker
          value={value}
          onChange={onChange}
          agents={agents}
          catalog={catalog}
          providerView={view}
          providerDisabledReason={reason}
          compact
        />
      ) : null}
    </div>
  )
}

function Shell({
  onClose,
  busy,
  cta,
  actions,
  children,
}: {
  onClose: () => void
  busy?: boolean
  cta?: ModalAction
  actions?: ModalAction[]
  children: ReactNode
}) {
  const close = () => {
    if (!busy) onClose()
  }
  return (
    <Dialog
      open
      width={540}
      title={t('新建 Bot')}
      onClose={close}
      closeOnBackdrop={false}
      actions={
        actions ?? [
          { label: t('取消'), disabled: busy, onClick: close },
          cta ?? { label: t('创建'), variant: 'primary', disabled: true },
        ]
      }
    >
      {children}
    </Dialog>
  )
}

const RESULT_VARIANT = {
  pending: 'info',
  warn: 'warning',
  ok: 'success',
  offline: 'info',
  confirm: 'info',
} as const

/** What to do after creating: follows the live bot, so binding a machine or bringing it online updates it. */
function NextStep({ bot, self, canManage }: { bot: BotDto; self: boolean; canManage: boolean }) {
  const bindHere = self && bot.binding === 'pending_bind'
  const bind = useBindCode(bindHere)
  const [scanning, setScanning] = useState(false)
  const [feishuBound, setFeishuBound] = useState(false)
  const feishuReq = useGet<FeishuAppView>(feishuBound ? `/bots/${bot.id}/feishu` : null)
  const feishuApp = feishuReq.data?.app ?? null
  const feishuReady = feishuApp?.status === 'connected' && feishuApp.review === 'approved'
  const machine = useWorkspace((s) => s.machines.find((m) => m.id === bot.machineId))
  const agent = AGENT_META[bot.agentKind].name
  const next: { tone: keyof typeof RESULT_VARIANT; desc: string } =
    bot.binding === 'pending_confirm'
      ? { tone: 'confirm', desc: t('已发送确认通知给 {name}', { name: bot.ownerName }) }
      : bot.binding === 'pending_bind'
        ? {
            tone: 'pending',
            desc: self
              ? t('在要运行 Bot 的电脑上用共工空间客户端打开接入链接，绑定并上报 {agent} 后自动可用。', {
                  agent,
                })
              : t('{owner} 绑定第一台电脑并上报 {agent} 后自动可用。', { owner: bot.ownerName, agent }),
          }
        : bot.presence === 'offline'
          ? {
              tone: 'warn',
              desc: t('电脑 {machine} 当前离线，打开这台电脑上的共工空间客户端后即可使用', {
                machine: bot.machineName ?? '',
              }),
            }
          : bot.presence === 'agent_missing'
            ? {
                tone: 'warn',
                desc: agentUnavailableText(machine, agent, bot.machineName ?? ''),
              }
            : { tone: 'ok', desc: t('已就绪，可以在群里 @ 它了') }
  return (
    <>
      <Alert
        variant={RESULT_VARIANT[next.tone]}
        title={t('{name} 已创建', { name: bot.name })}
        description={next.desc}
      />
      {bindHere ? <BindCodePanel bind={bind} /> : null}
      {canManage ? (
        <GroupBox>
          <GroupRow label={t('飞书机器人')}>
            {feishuBound ? (
              feishuReq.data ? (
                feishuReady ? (
                  <Tag tone="green">{t('已接入飞书')}</Tag>
                ) : (
                  <FeishuAppTag app={feishuApp} />
                )
              ) : feishuReq.error ? (
                <Button size="small" variant="plain" onClick={feishuReq.reload}>
                  {t('重试')}
                </Button>
              ) : (
                <Spinner size={14} />
              )
            ) : (
              <Button size="small" onClick={() => setScanning(true)}>
                {t('扫码创建飞书机器人')}
              </Button>
            )}
          </GroupRow>
        </GroupBox>
      ) : null}
      <Presence>
        {scanning ? (
          <Suspense fallback={null}>
            <FeishuScanDialog
              path={`/bots/${bot.id}/feishu`}
              update={false}
              onClose={() => setScanning(false)}
              onDone={() => {
                if (feishuBound) feishuReq.reload()
                else setFeishuBound(true)
              }}
            />
          </Suspense>
        ) : null}
      </Presence>
    </>
  )
}

/** 新建 Bot: simplified form powered by unified BotEnginePicker. */
export function NewBotDialog({ me, machineId, onClose, onCreated }: Props) {
  const ownersReq = useGet<BotOwnerDto[]>('/bots/owners')
  const owners = useMemo(
    () =>
      ownersReq.data
        ? [...ownersReq.data].sort((a, b) => Number(b.id === me.id) - Number(a.id === me.id))
        : null,
    [ownersReq.data, me.id],
  )
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<BotDto | null>(null)
  const [roles, setRoles] = useState(false)
  const liveMachines = useWorkspace((s) => s.machines)
  const live = useWorkspace((s) => s.bots.find((b) => b.id === created?.id)) ?? created
  const openDm = useDm(live)
  const formId = useId()
  const dirty =
    !created &&
    !!draft &&
    (draft.touched ||
      !!draft.prompt.trim() ||
      !!draft.workspace ||
      draft.engine.provider !== INHERIT_PROVIDER ||
      draft.avatar !== 'role-agent' ||
      !!draft.engine.model ||
      !!draft.engine.effort)
  const guard = useDiscardGuard(dirty, onClose)

  const machinesOf = (o: BotOwnerDto) => {
    const byId = new Map(o.machines.map((m) => [m.id, m]))
    for (const m of liveMachines) if (m.ownerId === o.id) byId.set(m.id, m)
    return [...byId.values()]
  }

  useEffect(() => {
    const first = owners?.[0]
    if (!first) return
    setDraft((prev) => prev ?? draftFor(first, first.machines, '', machineId))
  }, [owners, machineId])

  const owner = owners?.find((o) => o.id === draft?.ownerId)
  if (created && live) {
    const self = created.ownerId === me.id
    const done: ModalAction = { label: t('完成'), disabled: openDm.opening, onClick: onClose }
    const chat: ModalAction = {
      label: t('和它聊一句'),
      loading: openDm.opening,
      disabled: openDm.opening,
      onClick: () =>
        void openDm().then((ok) => {
          if (ok) onClose()
        }),
    }
    const ready = live.presence !== 'offline' && live.presence !== 'agent_missing'
    return (
      <Shell
        busy={openDm.opening}
        onClose={onClose}
        actions={
          !self || live.binding === 'pending_bind'
            ? [{ ...done, variant: 'primary' }]
            : ready
              ? [done, { ...chat, variant: 'primary' }]
              : [chat, { ...done, variant: 'primary' }]
        }
      >
        <NextStep bot={live} self={self} canManage={self || me.role === 'sysadmin'} />
      </Shell>
    )
  }
  if (ownersReq.error && !owners)
    return (
      <Shell onClose={onClose}>
        <Alert
          variant="error"
          title={t('加载失败')}
          description={ownersReq.error}
          retrying={ownersReq.loading}
          onRetry={ownersReq.reload}
        />
      </Shell>
    )
  if (!owners || !draft || !owner)
    return (
      <Shell onClose={onClose}>
        <div className="newbot__loading">
          <Spinner />
        </div>
      </Shell>
    )

  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch })
  const named = (agent: AgentKind) => (draft.touched ? {} : { name: autoName(owner, agent) })
  const machines = machinesOf(owner)
  const m = machines.find((x) => x.id === draft.machineId)
  const self = owner.id === me.id
  const ver = m && reportedAgent(m, draft.engine.agent)
  const agentName = AGENT_META[draft.engine.agent].name
  const result: { tone: keyof typeof RESULT_VARIANT; title: string; desc: string } = !m
    ? {
        tone: 'pending',
        title: t('待绑定'),
        desc: t('{owner} 绑定第一台电脑并上报 {agent} 后会自动绑定；此前还不能被触发。', {
          owner: owner.name,
          agent: agentName,
        }),
      }
    : !ver
      ? {
          tone: 'warn',
          title: t('绑定后暂不可用'),
          desc: agentUnavailableText(m, agentName),
        }
      : self
        ? {
            tone: m.online ? 'ok' : 'offline',
            title: m.online ? t('创建后立即可用') : t('创建后可拉入群'),
            desc: t(
              m.online
                ? '绑定到 {machine} · {agent} {version}，可直接拉入群触发。'
                : '绑定到 {machine} · {agent} {version}，可直接拉入群触发。电脑当前离线，上线后开始执行。',
              { machine: m.name, agent: agentName, version: ver.version ?? '' },
            ),
          }
        : {
            tone: 'confirm',
            title: t('等待 {owner} 确认', { owner: owner.name }),
            desc: t('已绑定到 {machine}。电脑上的操作由主人负责，{owner} 在通知里确认后即可触发。', {
              machine: m.name,
              owner: owner.name,
            }),
          }

  const create = async () => {
    if (!draft.name.trim() || busy) return
    setBusy(true)
    try {
      const bot = await botsApi.create({
        name: draft.name.trim(),
        ownerId: owner.id,
        agentKind: draft.engine.agent,
        machineId: m?.id ?? null,
        systemPrompt: draft.prompt,
        avatar: draft.avatar,
        model: draft.engine.model,
        effort: draft.engine.effort,
        ...(draft.engine.provider !== INHERIT_PROVIDER && { provider: draft.engine.provider }),
      })
      if (draft.workspace)
        await botsApi
          .setDefaultWorkspace(bot.id, draft.workspace)
          .catch((e: Error) =>
            toast({ type: 'error', message: t('默认工作区未设置：{error}', { error: e.message }) }),
          )
      onCreated?.(bot)
      setCreated(bot)
    } catch (e) {
      toastError(e)
      setBusy(false)
    }
  }

  return (
    <>
      <Shell
        busy={busy}
        onClose={guard.requestClose}
        cta={{
          label: !m ? t('创建') : self ? t('创建并绑定') : t('创建并发送确认'),
          variant: 'primary',
          type: 'submit',
          form: formId,
          loading: busy,
          disabled: !draft.name.trim() || busy,
        }}
      >
        <Form id={formId} onSubmit={() => void create()}>
          {owners.length > 1 ? (
            <FormRow label={t('Bot 主人')}>
              <PopUpButton
                aria-label={t('Bot 主人')}
                value={owner.id}
                options={owners.map((o) => ({
                  value: o.id,
                  label:
                    o.id === me.id
                      ? t('{name}（我）', { name: o.name })
                      : t('{name} · {n} 台电脑', { name: o.name, n: machinesOf(o).length }),
                }))}
                onChange={(id) => {
                  const o = owners.find((x) => x.id === id)
                  if (o) setDraft(draftFor(o, machinesOf(o), draft.prompt))
                }}
              />
            </FormRow>
          ) : null}

          <FormRow label={t('名称')}>
            <div className="newbot__inline newbot__name">
              <Avatar
                name={draft.name}
                shape="square"
                size={32}
                src={avatarSrc(roleFace(draft.avatar, draft.engine.agent))}
              />
              <TextField
                aria-label={t('名称')}
                value={draft.name}
                onChange={(e) => set({ name: e.target.value, touched: true })}
              />
              {!roles ? (
                <Button size="small" variant="plain" onClick={() => setRoles(true)}>
                  {t('换角色')}
                </Button>
              ) : null}
            </div>
          </FormRow>

          {roles ? (
            <FormRow label={t('角色')} align="top">
              <RolePicker
                value={draft.avatar}
                agent={draft.engine.agent}
                onChange={(avatar) => set({ avatar })}
              />
            </FormRow>
          ) : null}

          <FormRow label={t('模型')} align="top">
            <NewBotEngineRow
              machine={m}
              meId={me.id}
              ownerId={owner.id}
              value={draft.engine}
              onChange={(engine) => set({ engine, ...named(engine.agent) })}
            />
          </FormRow>

          <FormRow label={t('运行电脑')} align={machines.length > 1 ? 'top' : 'center'}>
            {machines.length > 1 ? (
              <RadioGroup
                aria-label={t('运行电脑')}
                value={m?.id}
                options={(() => {
                  const counts = new Map<string, number>()
                  for (const x of machines) counts.set(x.name, (counts.get(x.name) ?? 0) + 1)
                  return machines.map((x) => {
                    const dup = (counts.get(x.name) ?? 0) > 1
                    const extra = dup
                      ? !x.online && x.lastSeenAt
                        ? ` · ${t('最后在线 {time}', { time: ago(x.lastSeenAt) })}`
                        : ` · #${x.id.slice(0, 4)}`
                      : ''
                    return {
                      value: x.id,
                      label: (
                        <span className="newbot__machine">
                          <span>{x.name}</span>
                          <span className="newbot__muted">
                            {OS_LABEL[x.os]} · {x.online ? t('在线') : t('离线')}
                            {extra}
                          </span>
                        </span>
                      ),
                    }
                  })
                })()}
                onChange={(id) => {
                  const x = machines.find((y) => y.id === id)
                  if (!x) return
                  const agent = reportedAgent(x, draft.engine.agent)
                    ? draft.engine.agent
                    : (AGENT_KINDS.find((k) => reportedAgent(x, k)) ?? draft.engine.agent)
                  set({
                    machineId: x.id,
                    engine: { agent, provider: INHERIT_PROVIDER, model: null, effort: null },
                    workspace: null,
                    ...named(agent),
                  })
                }}
              />
            ) : m ? (
              <span className="newbot__machine">
                <span>{m.name}</span>
                <span className="newbot__muted">
                  {OS_LABEL[m.os]} · {m.online ? t('在线') : t('离线')}
                </span>
              </span>
            ) : (
              <span className="newbot__muted">{t('尚未绑定电脑（创建后待绑定）')}</span>
            )}
          </FormRow>

          <FormRow label={t('灵魂')} align="top">
            <TextField
              multiline
              aria-label={t('灵魂')}
              rows={3}
              value={draft.prompt}
              placeholder={t('后端接口开发，只改 server/ 目录')}
              onChange={(e) => set({ prompt: e.target.value })}
            />
          </FormRow>

          {self && m?.online ? (
            <DefaultWorkspaceRow
              machineId={m.id}
              value={draft.workspace}
              pickLabel={t('选择目录…')}
              onChange={(workspace) => set({ workspace })}
            />
          ) : null}
        </Form>
        <div className={result.tone === 'offline' ? 'newbot__alert--neutral' : undefined}>
          <Alert variant={RESULT_VARIANT[result.tone]} title={result.title} description={result.desc} />
        </div>
      </Shell>
      {guard.dialog}
    </>
  )
}
