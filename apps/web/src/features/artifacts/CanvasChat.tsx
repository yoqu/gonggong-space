import type { GroupDto, MessageDto, RunDto } from '@gonggong/protocol'
import { useLayoutEffect, useMemo, useRef } from 'react'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { pad } from '../../lib/time'
import { Button, Icon, Spinner } from '../../ui'
import { MessageAttachments } from '../attachments/MessageAttachments'
import { BotAvatar } from '../bots/avatars'
import { runReplies } from '../chat/EventCard'
import { Markdown } from '../chat/Markdown'
import { ActiveRunsContext, startedRunIds } from '../chat/MessageActions'
import { type CanvasChatTarget, MessageComposer } from '../chat/MessageComposer'
import { PendingMessages } from '../chat/PendingMessages'
import { RecallRow, UserMessage } from '../chat/TimelineItems'
import { ThreadScope } from '../chat/threadSummary'
import { useTimeline } from '../chat/useTimeline'
import { ApprovalBlock } from '../runs/ApprovalBlock'
import { QuestionBlock } from '../runs/QuestionBlock'
import { RunActions } from '../runs/RunActions'
import { canvasRunStatusText, formatCanvasReply, formatCanvasUserMessage } from './canvasChatText'
import { useArtifactChatRoot, useChatGroup } from './chatRoot'
import { runArtifacts } from './runContext'
import { focusArtifact } from './store'

const STICK_PX = 80
const LOAD_OLDER_PX = 40
const LIVE_STATUS = new Set<RunDto['status']>(['queued', 'running', 'awaiting_approval', 'awaiting_answer'])

function fmtShortTime(iso: string) {
  const d = new Date(iso)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return d.toDateString() === new Date().toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

/**
 * 画布 AI 对话: shows only user requests and AI's plain-language outcome feedback (no system events, code blocks,
 * or machine execution metadata).
 */
export function CanvasChat({ artifactId, groupId }: { artifactId: string; groupId: string }) {
  const rootId = useArtifactChatRoot(artifactId)
  const group = useChatGroup(groupId, artifactId)
  if (!rootId || !group)
    return (
      <p className="art-log__empty">
        <Spinner size={12} />
      </p>
    )
  return <ChatList artifactId={artifactId} group={group} rootId={rootId} />
}

function ChatList({ artifactId, group, rootId }: { artifactId: string; group: GroupDto; rootId: string }) {
  const tl = useTimeline(group.id, rootId)
  const me = useSession((s) => s.user)
  const bots = useWorkspace((s) => s.bots)
  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots])
  const runList = useMemo(() => Object.values(tl.runs), [tl.runs])
  const liveRuns = useRef(runList)
  liveRuns.current = runList
  const startedRuns = useMemo(() => (messageId: string) => startedRunIds(liveRuns.current, messageId), [])
  const targets = useMemo(
    () => [
      ...bots.map((b) => ({ id: b.id, name: b.name })),
      ...group.members.map((m) => ({ id: m.userId, name: m.name })),
    ],
    [bots, group.members],
  )

  const { visible, runsByTrigger, replyRuns } = useMemo(() => {
    const repliesMap = runReplies(tl.messages, tl.runs)
    const replyRuns = new Map<string, RunDto>()
    for (const [runId, m] of repliesMap) {
      const r = tl.runs[runId]
      if (r) replyRuns.set(m.id, r)
    }
    const runsByTrigger = new Map<string, RunDto[]>()
    for (const r of Object.values(tl.runs).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt))) {
      if (!repliesMap.has(r.id))
        runsByTrigger.set(r.triggerMessageId, [...(runsByTrigger.get(r.triggerMessageId) ?? []), r])
    }
    const visible = tl.messages.filter(
      (m) => m.id !== rootId && m.kind !== 'event' && !m.hidden && !m.progress?.runId,
    )
    return { visible, runsByTrigger, replyRuns }
  }, [tl.messages, tl.runs, rootId])

  const scroll = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const olderAnchor = useRef<number | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: new replies and run updates re-pin scroll
  useLayoutEffect(() => {
    const el = scroll.current
    if (!el) return
    if (olderAnchor.current !== null) {
      el.scrollTop += el.scrollHeight - olderAnchor.current
      olderAnchor.current = null
    } else if (stick.current) el.scrollTop = el.scrollHeight
  }, [tl.messages, tl.runs])

  const onScroll = () => {
    const el = scroll.current
    if (!el) return
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX
    if (el.scrollTop < LOAD_OLDER_PX && tl.hasMore && tl.older === 'idle') {
      olderAnchor.current = el.scrollHeight
      tl.loadOlder().catch(() => {
        olderAnchor.current = null
      })
    }
  }

  return (
    <ActiveRunsContext.Provider value={liveRuns}>
      <ThreadScope.Provider value={rootId}>
        <div
          className="art-rail__scroll art-chat ui-panel-swap"
          ref={scroll}
          onScroll={onScroll}
          data-testid="art-chat"
        >
          {tl.failed ? (
            <p className="art-log__empty">
              {t('对话加载失败')}{' '}
              <Button size="small" variant="plain" onClick={tl.retry}>
                {t('重试')}
              </Button>
            </p>
          ) : !tl.loaded ? (
            <p className="art-log__empty">
              <Spinner size={12} />
            </p>
          ) : (
            <>
              {tl.older === 'loading' ? <Spinner /> : null}
              {visible.length ? null : (
                <p className="art-log__empty">{t('在下方输入框描述要怎么改，AI 的回复显示在这里')}</p>
              )}
              {visible.map((m) => (
                <div key={m.clientId || m.id} className="art-chat__turn" data-msg-id={m.id}>
                  {m.recalled ? (
                    <RecallRow m={m} mine={m.authorId === me?.id} />
                  ) : m.kind === 'user' ? (
                    <UserMessage
                      m={{ ...m, body: formatCanvasUserMessage(m.body) }}
                      targets={targets}
                      meId={me?.id}
                      mine={m.authorId === me?.id}
                      startedRuns={startedRuns}
                    />
                  ) : (
                    <BotTurn
                      artifactId={artifactId}
                      m={m}
                      run={replyRuns.get(m.id)}
                      botName={botsById.get(m.authorId ?? '')?.name ?? m.authorName}
                    />
                  )}
                  {runsByTrigger.get(m.id)?.map((r) => (
                    <RunStatusTurn
                      key={r.id}
                      artifactId={artifactId}
                      run={r}
                      botName={botsById.get(r.botId)?.name ?? 'AI'}
                    />
                  ))}
                </div>
              ))}
              <PendingMessages
                groupId={group.id}
                thread={rootId}
                messages={tl.messages}
                onSent={tl.addMessage}
              />
            </>
          )}
        </div>
      </ThreadScope.Provider>
    </ActiveRunsContext.Provider>
  )
}

function BotTurn({
  artifactId,
  m,
  run,
  botName,
}: {
  artifactId: string
  m: MessageDto
  run?: RunDto
  botName: string
}) {
  const version = run ? runArtifacts(run).find((x) => x.artifactId === artifactId) : undefined
  const cleaned = useMemo(() => formatCanvasReply(m.body), [m.body])
  const fallback = version
    ? t('已更新到 v{n}，可以直接在画布上查看最新效果。', { n: version.n })
    : t('已完成调整，可以直接在画布上查看最新效果。')

  return (
    <div className="art-chat__msg art-chat__msg--bot" data-testid="art-chat-bot">
      <div className="art-chat__head">
        <BotAvatar id={m.authorId ?? undefined} name={botName} size={18} />
        <span className="art-chat__who">{botName}</span>
        <time className="art-chat__time" dateTime={m.createdAt}>
          {fmtShortTime(m.createdAt)}
        </time>
      </div>
      <div className="art-chat__bubble">
        {cleaned ? (
          <Markdown text={cleaned} botId={m.authorId ?? undefined} />
        ) : (
          <p className="art-chat__text">{fallback}</p>
        )}
        {m.attachments.length ? <MessageAttachments list={m.attachments} from={botName} /> : null}
        {version ? (
          <div className="art-chat__foot">
            <button
              type="button"
              className="art-chat__ver"
              onClick={() => focusArtifact(artifactId, { versionId: version.versionId })}
            >
              <Icon name="check" size={11} />
              {t('已更新到 v{n}', { n: version.n })}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

function RunStatusTurn({ artifactId, run, botName }: { artifactId: string; run: RunDto; botName: string }) {
  const live = LIVE_STATUS.has(run.status)
  const version = runArtifacts(run).find((x) => x.artifactId === artifactId)
  return (
    <div className="art-chat__msg art-chat__msg--bot" data-testid="art-chat-status" data-status={run.status}>
      <div className="art-chat__head">
        <BotAvatar id={run.botId} name={botName} size={18} />
        <span className="art-chat__who">{botName}</span>
      </div>
      <div className="art-chat__bubble art-chat__bubble--status">
        <div className="art-chat__status">
          {live ? (
            <Spinner size={12} />
          ) : (
            <Icon name={run.status === 'completed' ? 'check' : 'clock'} size={12} />
          )}
          <span>{canvasRunStatusText(run)}</span>
        </div>
        <ApprovalBlock run={run} />
        <QuestionBlock run={run} />
        {live ? (
          <div className="art-chat__actions">
            <RunActions run={run} />
          </div>
        ) : version ? (
          <div className="art-chat__foot">
            <button
              type="button"
              className="art-chat__ver"
              onClick={() => focusArtifact(artifactId, { versionId: version.versionId })}
            >
              <Icon name="check" size={11} />
              {t('已更新到 v{n}', { n: version.n })}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

const ignoreSent = () => {}

/** The canvas's own input box: what is typed here goes to its 画布 AI 对话 (shown in the rail or floating window). */
export function CanvasComposer({ groupId, chat }: { groupId: string; chat: CanvasChatTarget }) {
  const group = useChatGroup(groupId, chat.artifactId)
  if (!group) return null
  return (
    <div className="art-composer" data-testid="art-composer">
      {/* The rail's AI 对话 picks its own copy up from realtime. */}
      <MessageComposer group={group} onSent={ignoreSent} canvasChat={chat} />
    </div>
  )
}
