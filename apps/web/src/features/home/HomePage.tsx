import { AGENT_META, type BotDto, type GroupDto, type MessageDto } from '@gonggong/protocol'
import { type FormEvent, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useShallow } from 'zustand/react/shallow'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { toastError } from '../../lib/errors'
import { Button, Composer, Icon } from '../../ui'
import { avatarSrc, botFace, faceOf, ROLES } from '../bots/avatars'
import { MessageComposer, uuid } from '../chat/MessageComposer'
import { postMessage } from '../chat/pending'
import { ThreadView } from '../chat/ThreadView'
import { ContextShelf } from './ContextShelf'
import { GuideCard } from './GuideCard'
import { type HomeMemory, loadMemory, type Recent, remember, saveMemory } from './memory'
import {
  availableBots,
  dmOf,
  type HomeTarget,
  rankBots,
  resolveTarget,
  targetForBot,
  targetKey,
} from './resolve'
import { Stage, type StageActor, type StageHandle } from './stage/Stage'
import './home.css'

const STAGE_MAX = 6
/** How long the stage takes to fold away after a send, before the thread takes its place. */
const LEAVE_MS = 340
const GHOSTS = ['claude', 'codex', 'gemini', 'antigravity'] as const

const stateOf = (b: BotDto): StageActor['state'] =>
  b.presence === 'running' ? 'running' : b.presence === 'online' ? 'online' : 'offline'
const presenceText = (b: BotDto) =>
  b.presence === 'running' ? t('运行中') : b.presence === 'online' ? t('在线') : t('离线')
/** A thread's name in 最近继续: its first line, without the @ 主页 put in front. */
const firstLine = (body: string, bot: BotDto | null) =>
  (bot && body.startsWith(`@${bot.name} `) ? body.slice(bot.name.length + 2) : body)
    .split('\n')[0]
    ?.slice(0, 40) ?? ''

/** The figures on the stage: the bots I can ask, the hero first; 共字君 keeps one or two bots company. */
function useActors(available: BotDto[], meId: string, ghost: boolean): StageActor[] {
  return useMemo(() => {
    if (ghost)
      return GHOSTS.map((k) => ({
        id: `ghost:${k}`,
        src: '',
        tint: AGENT_META[k].color.to,
        state: 'offline' as const,
        pickable: false,
        ghost: true,
      }))
    const list: StageActor[] = rankBots(available, meId)
      .slice(0, STAGE_MAX)
      .map((b) => ({
        id: b.id,
        src: botFace(b),
        tint: ROLES[faceOf(b)].to,
        state: stateOf(b),
        pickable: true,
        label: b.name,
        detail: [b.machineName, presenceText(b)].filter(Boolean).join(' · '),
      }))
    if (list.length && list.length < 3)
      list.push({
        id: 'role-gong',
        src: avatarSrc('role-gong'),
        tint: ROLES['role-gong'].to,
        state: 'online',
        pickable: false,
      })
    return list
  }, [available, meId, ghost])
}

/**
 * 主页 (plan 默认对话主页): a quiet place to start work. Pick a chat and a bot (both remembered), type, and the task
 * runs in a thread of its own that opens right here, so the chat's other messages stay out of the way.
 */
export function HomePage({
  onBindMachine,
  onNewBot,
  onBrowse,
}: {
  onBindMachine: () => void
  onNewBot: (machineId?: string) => void
  onBrowse?: () => void
}) {
  const me = useSession((s) => s.user)
  const meId = me?.id ?? ''
  const { groups, bots, machines } = useWorkspace(
    useShallow((s) => ({ groups: s.groups, bots: s.bots, machines: s.machines })),
  )
  const available = useMemo(() => availableBots(bots, groups, meId), [bots, groups, meId])
  const [memory, setMemoryState] = useState<HomeMemory>(() => loadMemory(meId))
  const setMemory = (m: HomeMemory) => {
    setMemoryState(m)
    saveMemory(meId, m)
  }
  const target = resolveTarget(groups, bots, memory, meId)
  const ghost = !available.length && !groups.length
  const actors = useActors(available, meId, ghost)
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const focusGroup = groups.find((g) => g.id === params.get('g'))
  const focusRoot = params.get('t')
  const [focused, setFocused] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const stage = useRef<StageHandle>(null)
  const pageRef = useRef<HTMLDivElement>(null)

  const thread = !!target.bot && !(target.group && memory.main.includes(target.group.id))
  const pick = (next: HomeTarget, extra: Partial<HomeMemory> = {}) =>
    setMemory({
      ...memory,
      groupId: targetKey(next),
      byGroup: next.group ? { ...memory.byGroup, [next.group.id]: next.bot?.id ?? 'none' } : memory.byGroup,
      ...extra,
    })
  const pickBot = (id: string) => {
    const bot = available.find((b) => b.id === id)
    if (bot) pick(targetForBot(groups, target.group, bot))
  }

  const openFocus = (groupId: string, rootId: string) => setParams({ g: groupId, t: rootId })
  const closeFocus = () => setParams({})

  const sent = (group: GroupDto, m: MessageDto) => {
    const inThread = thread
    const recent: Recent | undefined = inThread
      ? { groupId: group.id, rootId: m.id, title: firstLine(m.body, target.bot) || t('附件') }
      : undefined
    setMemory(
      remember(
        { ...memory, groupId: group.id },
        { groupId: group.id, botId: target.bot?.id ?? null, recent },
      ),
    )
    stage.current?.send()
    if (!inThread) return navigate(`/g/${group.id}`)
    setLeaving(true)
    setTimeout(() => {
      setLeaving(false)
      openFocus(group.id, m.id)
    }, LEAVE_MS)
  }

  const typed = (e: FormEvent<HTMLDivElement>) => {
    const el = e.target
    if (!(el instanceof HTMLTextAreaElement)) return
    stage.current?.keystroke(el.value.length ? (el.selectionStart ?? 0) / Math.max(40, el.value.length) : 0.5)
  }

  if (focusGroup && focusRoot)
    return (
      <div className="home home--focus" data-testid="home-focus">
        <ThreadView
          key={focusRoot}
          group={focusGroup}
          rootId={focusRoot}
          backLabel={t('新对话')}
          onBack={closeFocus}
          onClose={closeFocus}
          addressRoot
          extraActions={
            <Button
              size="small"
              variant="plain"
              icon="external"
              onClick={() => navigate(`/g/${focusGroup.id}?thread=${focusRoot}`)}
            >
              {focusGroup.kind === 'dm' ? t('在私聊中查看') : t('在群里查看')}
            </Button>
          }
        />
      </div>
    )

  const machine = machines.find((m) => m.ownerId === meId) ?? null
  const title = ghost
    ? machine
      ? t('在 {machine} 上启用第一个 Bot', { machine: machine.name })
      : t('接入你的第一个 Agent')
    : !target.bot
      ? target.group
        ? t('想在 {group} 里说点什么？', { group: target.group.name })
        : t('接入一个 Bot 开始工作')
      : target.group && target.group.kind !== 'dm'
        ? t('在 {group} 里让 {bot} 做什么？', { group: target.group.name, bot: target.bot.name })
        : t('今天让 {bot} 做什么？', { bot: target.bot.name })
  const recents = memory.recent.filter((r) => groups.some((g) => g.id === r.groupId))

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop anywhere attaches to the composer (its own handler); this only animates
    <div
      ref={pageRef}
      className="home"
      data-leaving={leaving || undefined}
      data-testid="home"
      onDragEnter={() => stage.current?.carry(true)}
      onDragLeave={(e) => {
        if (!pageRef.current?.contains(e.relatedTarget as Node | null)) stage.current?.carry(false)
      }}
      onDrop={() => stage.current?.carry(false)}
    >
      <div className="home__center">
        <Stage
          ref={stage}
          actors={actors}
          heroId={target.bot?.id ?? null}
          focused={focused}
          onPick={pickBot}
          className="home-stage"
        />
        <h1 className="home__title" key={title}>
          {title}
        </h1>
        {ghost ? (
          <GuideCard
            machine={machine}
            onBindMachine={onBindMachine}
            onNewBot={onNewBot}
            onBrowse={onBrowse}
          />
        ) : (
          <div
            className="home-card ui-panel-swap"
            onFocusCapture={() => setFocused(true)}
            onBlurCapture={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false)
            }}
            onInput={typed}
          >
            <ContextShelf
              groups={groups}
              available={available}
              group={target.group}
              bot={target.bot}
              meId={meId}
              pinned={!!memory.bot?.pinned && memory.bot.id === target.bot?.id}
              thread={thread}
              onGroup={(id) => {
                const group = groups.find((g) => g.id === id)
                if (group) setMemory({ ...memory, groupId: id })
              }}
              onBot={pickBot}
              onNoBot={() => target.group && pick({ group: target.group, bot: null })}
              onPin={(on) => target.bot && setMemory({ ...memory, bot: { id: target.bot.id, pinned: on } })}
              onThread={(on) =>
                target.group &&
                setMemory({
                  ...memory,
                  main: on
                    ? memory.main.filter((id) => id !== target.group?.id)
                    : [...memory.main, target.group.id],
                })
              }
              onNewBot={() => onNewBot()}
            />
            {target.group ? (
              <MessageComposer
                key={target.group.id}
                group={target.group}
                addressee={target.bot}
                replyInThread={thread}
                onSent={(m) => target.group && sent(target.group, m)}
              />
            ) : target.bot ? (
              <FirstDm bot={target.bot} onSent={sent} />
            ) : null}
          </div>
        )}
        {recents.length && !ghost ? (
          <nav className="home__recent" aria-label={t('最近继续')}>
            {recents.map((r) => {
              const g = groups.find((x) => x.id === r.groupId)
              return (
                <button
                  key={r.rootId}
                  type="button"
                  className="home__recent-item"
                  onClick={() => openFocus(r.groupId, r.rootId)}
                >
                  <Icon name="thread" size={11} />
                  <span className="home__recent-title">{r.title}</span>
                  {g ? (
                    <span className="home__recent-chat">{g.kind === 'dm' ? g.name : `# ${g.name}`}</span>
                  ) : null}
                </button>
              )
            })}
          </nav>
        ) : null}
      </div>
    </div>
  )
}

/** A DM not made yet: the first message makes it (no dialog), then goes to its bot in a thread of its own. */
function FirstDm({ bot, onSent }: { bot: BotDto; onSent: (g: GroupDto, m: MessageDto) => void }) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async () => {
    const body = draft.trim()
    if (!body || busy) return
    setBusy(true)
    try {
      const group =
        dmOf(useWorkspace.getState().groups, bot.id) ??
        (await api.post<GroupDto>('/groups', {
          name: bot.name,
          kind: 'dm',
          memberIds: [],
          botIds: [bot.id],
          repo: null,
        }))
      useWorkspace.getState().applyEvent({ t: 'group.updated', group })
      const m = await postMessage(group.id, {
        body,
        clientId: uuid(),
        attachmentIds: [],
        quote: null,
        appendTo: null,
        replyInThread: true,
      })
      setDraft('')
      onSent(group, m)
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Composer
      value={draft}
      onChange={setDraft}
      onSend={() => void send()}
      canSend={!!draft.trim()}
      busy={busy}
      hint={false}
      tools={[]}
      placeholder={t('输入任务，发给 @{name}', { name: bot.name })}
    />
  )
}
