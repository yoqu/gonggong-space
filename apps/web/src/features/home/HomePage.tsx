import type { BotDto, GroupDto, MessageDto } from '@gonggong/protocol'
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useShallow } from 'zustand/react/shallow'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { api } from '../../lib/api'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { prefersReducedMotion } from '../../lib/motion'
import { Button, Icon } from '../../ui'
import { botMood, faceOf } from '../bots/avatars'
import { MessageComposer } from '../chat/MessageComposer'
import { ThreadView } from '../chat/ThreadView'
import { openTeamOf } from '../teams/store'
import { ContextShelf, type ShelfMenu } from './ContextShelf'
import { GuideCard } from './GuideCard'
import { type HomeMemory, loadMemory, type Recent, remember, saveMemory } from './memory'
import { availableBots, type HomeTarget, resolveTarget, stageBots, targetForBot, targetKey } from './resolve'
import { bodyColor } from './stage/figure'
import { figureOfFace } from './stage/looks'
import { Stage, type StageActor, type StageHandle } from './stage/Stage'
import './home.css'

const STAGE_MAX = 6
/** How long the stage takes to fold away after a send, before the thread takes its place. */
const LEAVE_MS = 340
const GHOSTS = ['claude', 'codex', 'gemini', 'antigravity'] as const
const INTRO_KEY = 'gg.home.intro'

/**
 * The stage's entrance (the logo writing itself, the figures hopping in) plays on the first visit of a session only:
 * coming back from a thread or another page finds everything in place. A second mount right after the first (React's
 * strict mode) still counts as the first.
 */
function useIntro(away: boolean) {
  const [intro, setIntro] = useState(() => {
    const now = Date.now()
    const at = Number(sessionStorage.getItem(INTRO_KEY)) || 0
    if (at && now - at > 1000) return false
    if (!at) sessionStorage.setItem(INTRO_KEY, String(now))
    return true
  })
  // A thread opened in place: coming back from it is a later visit too.
  if (away && intro) setIntro(false)
  return intro
}

const presenceText = (b: BotDto) =>
  b.presence === 'agent_missing'
    ? t('Agent 缺失')
    : b.presence === 'running'
      ? t('运行中')
      : b.presence === 'online'
        ? t('在线')
        : t('离线')
/** A thread's name in 最近继续: its first line, without the @ 主页 put in front. */
const firstLine = (body: string, bot: BotDto | null) =>
  (bot && body.startsWith(`@${bot.name} `) ? body.slice(bot.name.length + 2) : body)
    .split('\n')[0]
    ?.slice(0, 40) ?? ''

/** A bot on the stage wears its face: its personality, else its agent's figure, or 共字君. */
const figure = (b: BotDto) => {
  const kind = figureOfFace(faceOf(b))
  return { kind, tint: bodyColor(kind) }
}

/** Only real bots take the stage once the workspace has been set up. */
function useActors(
  available: BotDto[],
  target: HomeTarget,
  memory: HomeMemory,
  meId: string,
  ghost: boolean,
): StageActor[] {
  const { group, bot } = target
  return useMemo(() => {
    if (ghost)
      return GHOSTS.map((k) => ({
        id: `ghost:${k}`,
        kind: k,
        tint: bodyColor(k),
        state: 'offline' as const,
        pickable: false,
        ghost: true,
      }))
    return stageBots(available, { group, bot }, memory, meId, STAGE_MAX).map((b) => ({
      id: b.id,
      ...figure(b),
      state: botMood(b),
      pickable: true,
      label: b.name,
      detail: [b.machineName, presenceText(b)].filter(Boolean).join(' · '),
    }))
  }, [available, group, bot, memory, meId, ghost])
}

/**
 * 主页 (plan 默认对话主页): a quiet place to start work. Pick a chat and a bot (both remembered), type, and the task
 * runs in a thread of its own that opens right here, so the chat's other messages stay out of the way.
 */
export function HomePage({
  onBindMachine,
  onNewBot,
  onNewGroup,
  onBrowse,
}: {
  onBindMachine: () => void
  onNewBot: (machineId?: string) => void
  onNewGroup?: () => void
  onBrowse?: () => void
}) {
  const me = useSession((s) => s.user)
  const tenancy = useSession((s) => s.tenancy)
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
  const actors = useActors(available, target, memory, meId, ghost)
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const focusGroup = groups.find((g) => g.id === params.get('g'))
  const focusRoot = params.get('t')
  const [mentions, setMentions] = useState<string[]>([])
  const cast = useMemo(
    () =>
      mentions.flatMap((id) => {
        const b = bots.find((item) => item.id === id)
        return b && target.group?.botIds.includes(id) ? [b] : []
      }),
    [mentions, bots, target.group],
  )
  const [focused, setFocused] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [menu, setMenu] = useState<ShelfMenu>(null)
  const [wantDm, setWantDm] = useState(false)
  useFirstDm(target, wantDm)
  const stage = useRef<StageHandle>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const leave = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(leave.current), [])
  const intro = useIntro(!!(focusGroup && focusRoot))
  const firstTitle = useRef<string | null>(null)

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
    if (!bot) return
    stage.current?.summon(id)
    const next = targetForBot(groups, target.group, bot)
    // Picking a bot I have no DM with is asking for one: make it now, so the composer is ready.
    if (!next.group) setWantDm(true)
    pick(next)
  }

  /** The thread was opened from here (a send, 最近继续): it rises into place; opened by its link, it only fades. */
  const arrived = useRef(false)
  const openFocus = (groupId: string, rootId: string) => {
    arrived.current = true
    setParams({ g: groupId, t: rootId })
  }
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
    // The composer fades with the page: nothing more is typed or sent into it on the way out.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    clearTimeout(leave.current)
    leave.current = setTimeout(
      () => {
        setLeaving(false)
        openFocus(group.id, m.id)
      },
      prefersReducedMotion() ? 0 : LEAVE_MS,
    )
  }

  const typed = (e: FormEvent<HTMLDivElement>) => {
    const el = e.target
    if (!(el instanceof HTMLTextAreaElement)) return
    stage.current?.keystroke(el.value.length ? (el.selectionStart ?? 0) / Math.max(40, el.value.length) : 0.5)
  }

  if (focusGroup && focusRoot) {
    firstTitle.current = null
    return (
      <div className="home home--focus" data-arrived={arrived.current || undefined} data-testid="home-focus">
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
  }

  const machine = machines.find((m) => m.ownerId === meId) ?? null
  const multiTeam = !!tenancy && !tenancy.singleTeamMode && tenancy.teams.length > 1
  const switchedTeam = ghost && multiTeam ? (openTeamOf(tenancy.teams) ?? null) : null
  const title =
    cast.length > 1 && target.group
      ? t('在 {group} 里让 {count} 个 Bot 一起做什么？', { group: target.group.name, count: cast.length })
      : cast[0] && target.group
        ? t('在 {group} 里让 {bot} 做什么？', { group: target.group.name, bot: cast[0].name })
        : switchedTeam
          ? switchedTeam.role === 'member'
            ? t('还没有加入 {team} 的群聊', { team: switchedTeam.name })
            : t('在 {team} 还没有会话', { team: switchedTeam.name })
          : ghost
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
  firstTitle.current ??= title
  // Only the title the page opened with comes in with the page; a new chat or bot just swaps the words.
  const titleSwap = title !== firstTitle.current

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop anywhere attaches to the composer (its own handler); this only animates
    <div
      ref={pageRef}
      className="home"
      data-leaving={leaving || undefined}
      data-settled={!intro || undefined}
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
          cast={cast}
          heroId={target.bot?.id ?? null}
          focused={focused}
          intro={intro}
          onPick={(id) => (id === target.bot?.id ? setMenu('bot') : pickBot(id))}
        >
          <h1 className={cx('home__title', titleSwap && 'ui-fade-swap')} key={title}>
            {title}
          </h1>
          {ghost ? (
            <GuideCard
              machine={machine}
              team={switchedTeam}
              onBindMachine={onBindMachine}
              onNewBot={onNewBot}
              onNewGroup={onNewGroup}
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
              onPointerOver={(e) => {
                const chip = (e.target as Element).closest('[data-perch]')
                if (chip && !chip.contains(e.relatedTarget as Node | null)) stage.current?.greet()
              }}
            >
              <ContextShelf
                menu={menu}
                addressed={cast}
                onMenu={setMenu}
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
                  onMentions={setMentions}
                  replyInThread={thread}
                  onSent={(m) => target.group && sent(target.group, m)}
                />
              ) : (
                // No DM with this bot yet: it is made the moment you start, then the full composer takes over.
                <button
                  type="button"
                  className="home-card__pending"
                  aria-busy={wantDm}
                  onClick={() => setWantDm(true)}
                  onFocus={() => setWantDm(true)}
                >
                  {target.bot ? t('输入任务，发给 @{name}', { name: target.bot.name }) : null}
                </button>
              )}
            </div>
          )}
        </Stage>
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

/**
 * A bot I have no DM with yet is the target (no chats at all, or picked from 私聊其他 Bot): its DM is made quietly
 * once I mean to talk to it (picked it, or clicked into the composer), so the full composer (attachments, @, commands,
 * model) is there before the first word. Just visiting 主页 makes nothing.
 */
function useFirstDm(target: HomeTarget, wanted: boolean) {
  const making = useRef<string | null>(null)
  const bot = !target.group && wanted ? target.bot : null
  useEffect(() => {
    if (!bot || making.current === bot.id) return
    making.current = bot.id
    api
      .post<GroupDto>('/groups', { name: bot.name, kind: 'dm', memberIds: [], botIds: [bot.id], repo: null })
      .then((group) => {
        useWorkspace.getState().applyEvent({ t: 'group.updated', group })
        // The composer that replaces the placeholder takes the focus the click gave it.
        requestAnimationFrame(() =>
          document.querySelector<HTMLTextAreaElement>('.home-card textarea')?.focus(),
        )
      })
      .catch((e) => {
        making.current = null
        toastError(e)
      })
  }, [bot])
}
