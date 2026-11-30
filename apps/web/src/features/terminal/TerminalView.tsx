import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Terminal } from '@xterm/xterm'
import { useEffect, useRef, useState } from 'react'
import { useSession } from '../../app/session'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { ApiError, errorText } from '../../lib/api'
import { toastError } from '../../lib/errors'
import { Button, Dialog, EmptyState, Presence, Spinner, toast } from '../../ui'
import { openFileAt } from '../workbench/open'
import { createTerminal, endTerminal, openSpaceSession, resolveTerminalLink, terminalSocketUrl } from './api'
import { attachTerminalKeyboard } from './keyboard'
import { createTerminalLinkProvider } from './links'
import { TerminalOutputWriter } from './output'
import '@xterm/xterm/css/xterm.css'
import './terminal.css'
import type { TerminalViewProps } from './view'

type Phase = 'loading' | 'running' | 'exited' | 'error'
type Exit = { code: number | null; reason: string | null } | null
type Message = { type: 'head' | 'reset' | 'exit'; value: Record<string, unknown> }
const pendingCreates = new Map<string, Promise<string>>()
const MAX_MISSING_ATTEMPTS = 5
const RESET_SCREEN = new TextEncoder().encode('\x1bc')

export type { TerminalViewProps } from './view'

function colors() {
  const css = getComputedStyle(document.documentElement)
  return {
    background: css.getPropertyValue('--content-bg').trim(),
    foreground: css.getPropertyValue('--label').trim(),
    cursor: css.getPropertyValue('--label').trim(),
    cursorAccent: css.getPropertyValue('--content-bg').trim(),
    selectionBackground: css.getPropertyValue('--selection-inactive').trim(),
  }
}

function control(e: MessageEvent): Message | null {
  if (typeof e.data !== 'string') return null
  const value = JSON.parse(e.data) as Record<string, unknown>
  const type = value.op === 'reset' ? 'reset' : value.op === 'exit' ? 'exit' : 'head'
  return { type, value }
}

function sessionFor(key: string, create: () => Promise<string>) {
  let pending = pendingCreates.get(key)
  if (pending) return pending
  const request = create()
  pending = request.finally(() => pendingCreates.delete(key))
  pendingCreates.set(key, pending)
  return pending
}

function bytes(data: unknown): Promise<Uint8Array> {
  if (data instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(data))
  if (data instanceof Blob) return data.arrayBuffer().then((b) => new Uint8Array(b))
  return Promise.resolve(new Uint8Array(data as ArrayBufferLike))
}

function reasonText(reason: string | null) {
  switch (reason) {
    case 'idle_timeout':
      return t('终端因长时间闲置已结束')
    case 'revoked':
      return t('电脑权限已收回，终端已结束')
    case 'daemon_restart':
      return t('共工客户端已重启，原终端无法恢复')
    case 'user':
      return t('终端已结束')
    default:
      return null
  }
}

/** A live xterm view. Detaching its socket never terminates the daemon-owned PTY. */
export function TerminalView({
  sessionId,
  groupId,
  botId,
  spaceId,
  active,
  onSession,
  onExit,
  onError,
  onRestart,
}: TerminalViewProps) {
  const host = useRef<HTMLDivElement>(null)
  const terminal = useRef<Terminal>(null)
  const fitter = useRef<FitAddon>(null)
  const connect = useRef<(() => void) | null>(null)
  const started = useRef(false)
  const socket = useRef<WebSocket>(null)
  const settledRef = useRef(false)
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const sessionGone = useRef(false)
  const shown = useRef(active)
  const callbacks = useRef({ onSession, onExit, onError })
  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState<string | null>(null)
  const [exit, setExit] = useState<Exit>(null)
  const [confirming, setConfirming] = useState(false)
  const [ending, setEnding] = useState(false)
  const [reconnecting, setReconnecting] = useState(false)
  const [activeSessionId, setActiveSessionId] = useState(sessionId)
  const [currentSession, setCurrentSession] = useState(sessionId)
  const [attempt, setAttempt] = useState(0)
  shown.current = active
  callbacks.current = { onSession, onExit, onError }

  useEffect(() => {
    setActiveSessionId(sessionId)
    setCurrentSession(sessionId)
  }, [sessionId])

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt triggers reconnect/new shell
  useEffect(() => {
    const el = host.current
    if (!el) return
    let disposed = false
    let attachedSession = activeSessionId
    settledRef.current = false
    sessionGone.current = false
    let attempts = 0
    const clearReconnect = () => {
      if (reconnectRef.current) {
        clearTimeout(reconnectRef.current)
        reconnectRef.current = undefined
      }
    }
    const term = new Terminal({
      allowProposedApi: true,
      fontFamily: 'var(--font-mono)',
      fontSize: 13,
      lineHeight: 1.4,
      letterSpacing: 0,
      cursorBlink: true,
      scrollback: 5000,
      theme: colors(),
    })
    const fit = new FitAddon()
    const search = new SearchAddon()
    const searchBar = document.createElement('input')
    searchBar.className = 'wt-terminal__search'
    searchBar.setAttribute('aria-label', t('搜索终端输出'))
    searchBar.hidden = true
    searchBar.addEventListener('input', () => search.findNext(searchBar.value, { incremental: true }))
    searchBar.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        searchBar.hidden = true
        search.clearDecorations()
        term.focus()
      }
    })
    el.append(searchBar)
    terminal.current = term
    fitter.current = fit
    term.loadAddon(fit)
    term.loadAddon(search)
    const output = new TerminalOutputWriter(term)
    let after = 0
    term.open(el)
    const keyboard = attachTerminalKeyboard(term, {
      host: el,
      active: () => shown.current,
      onSearch: () => {
        searchBar.hidden = !searchBar.hidden
        if (searchBar.hidden) search.clearDecorations()
        else searchBar.focus()
      },
      onError: () => toast({ type: 'error', message: t('剪贴板不可用，请检查浏览器权限') }),
    })
    term.registerLinkProvider(
      createTerminalLinkProvider(term, {
        openUrl: (url) => window.open(url, '_blank', 'noopener,noreferrer'),
        resolveFile: async (path, line) => {
          if (!groupId || !botId) return
          const target = await resolveTerminalLink(groupId, botId, path, line)
          if (target.exists) openFileAt(botId, target.path, target.line)
        },
      }),
    )

    const send = (data: string | Uint8Array) => {
      if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(data)
    }
    const encoder = new TextEncoder()
    const input = term.onData((data) => send(encoder.encode(data)))
    const binary = term.onBinary((data) => send(Uint8Array.from(data, (c) => c.charCodeAt(0))))
    const resize = term.onResize(({ cols, rows }) => {
      if (socket.current?.readyState === WebSocket.OPEN)
        send(JSON.stringify({ op: 'resize', sessionId: attachedSession, cols, rows }))
    })
    const finish = (code: number | null, reason: string | null) => {
      settledRef.current = true
      clearReconnect()
      setPhase('exited')
      setExit({ code, reason })
      callbacks.current.onExit?.(code, reason)
    }
    const fail = (message: string) => {
      settledRef.current = true
      clearReconnect()
      setPhase('error')
      setError(message)
      callbacks.current.onError?.(message)
    }
    let serverReset = false
    const onMessage = (event: MessageEvent) => {
      if (disposed) return
      let message: Message | null
      try {
        message = control(event)
      } catch {
        fail(t('终端连接失败，请稍后重试'))
        return
      }
      if (message) {
        const value = message.value
        if (value.code === 'forbidden' || value.status === 403) {
          fail(t('没有权限使用此终端，仅电脑主人可访问'))
        } else if (message.type === 'reset') {
          serverReset = true
          // The socket closes right after a reset and reconnects from `after`; only a session that stays missing ends.
          if (value.code === 'not_found' && attempts >= MAX_MISSING_ATTEMPTS) {
            sessionGone.current = true
            fail(t('终端不存在或已结束'))
          }
        } else if (message.type === 'exit' || (value.status && value.status !== 'running')) {
          finish(
            typeof value.exitCode === 'number' ? value.exitCode : null,
            typeof value.reason === 'string' ? value.reason : null,
          )
        } else {
          attempts = 0
          setReconnecting(false)
          setPhase('running')
        }
        return
      }
      void bytes(event.data).then((data) => {
        if (disposed || data.byteLength < 4) return
        const seq = new DataView(data.buffer, data.byteOffset, 4).getUint32(0)
        // A cursor older than the daemon's retained output resumes past a gap: redraw from what is left.
        if (after && seq > after + 1) output.write(RESET_SCREEN)
        after = seq
        output.write(data.subarray(4))
      })
    }
    const attach = (id: string) => {
      attachedSession = id
      const ws = new WebSocket(terminalSocketUrl(id, after))
      ws.binaryType = 'arraybuffer'
      socket.current = ws
      ws.onmessage = onMessage
      ws.onopen = () => {
        if (!disposed && shown.current) fit.fit()
      }
      const retry = () => {
        if (disposed || settledRef.current || reconnectRef.current) return
        // A server reset reconnects at once by design; anything else is a dropped connection, said as such.
        setReconnecting(!serverReset)
        serverReset = false
        setPhase('loading')
        reconnectRef.current = setTimeout(
          () => {
            reconnectRef.current = undefined
            if (!disposed && !settledRef.current) attach(id)
          },
          Math.min(5_000, 500 * 2 ** attempts++),
        )
      }
      ws.onerror = () => {
        retry()
      }
      ws.onclose = (event) => {
        if (!disposed && !settledRef.current && event.code !== 1000) retry()
      }
      return ws
    }
    connect.current = () => {
      if (started.current || disposed) return
      started.current = true
      fit.fit()
      const size = { cols: term.cols, rows: term.rows }
      const open = () =>
        spaceId
          ? sessionFor(`space:${spaceId}`, () => openSpaceSession(spaceId, size).then((dto) => dto.sessionId))
          : groupId && botId
            ? sessionFor(`bot:${groupId}:${botId}`, () =>
                createTerminal(groupId, botId, size).then((dto) => dto.sessionId),
              )
            : null
      if (activeSessionId) attach(activeSessionId)
      else {
        open()?.then(
          (id) => {
            if (disposed) return
            setCurrentSession(id)
            callbacks.current.onSession?.(id)
            attach(id)
          },
          (e: unknown) => {
            if (!disposed)
              fail(
                e instanceof ApiError && e.status === 403
                  ? t('没有权限使用此终端，仅电脑主人可访问')
                  : errorText(e),
              )
          },
        )
      }
    }
    if (shown.current) connect.current()

    const observer = new ResizeObserver(() => {
      if (shown.current && el.clientWidth && el.clientHeight) fit.fit()
    })
    observer.observe(el)
    const theme = new MutationObserver(() => {
      term.options.theme = colors()
    })
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      disposed = true
      clearReconnect()
      observer.disconnect()
      theme.disconnect()
      input.dispose()
      binary.dispose()
      resize.dispose()
      keyboard()
      output.dispose()
      search.dispose()
      searchBar.remove()
      socket.current?.close()
      socket.current = null
      term.dispose()
      terminal.current = null
      fitter.current = null
      connect.current = null
      started.current = false
    }
  }, [activeSessionId, groupId, botId, spaceId, attempt])

  useEffect(() => {
    if (!active) return
    connect.current?.()
    fitter.current?.fit()
    terminal.current?.focus()
  }, [active])

  const end = async () => {
    if (!currentSession || ending) return
    setEnding(true)
    try {
      await endTerminal(currentSession)
      setConfirming(false)
      settledRef.current = true
      if (reconnectRef.current) {
        clearTimeout(reconnectRef.current)
        reconnectRef.current = undefined
      }
      setPhase('exited')
      setExit({ code: null, reason: 'user' })
      onExit?.(null, 'user')
      socket.current?.close(1000)
    } catch (e) {
      toastError(e)
    } finally {
      setEnding(false)
    }
  }

  const restart = () => {
    if (onRestart) {
      onRestart()
      return
    }
    setPhase('loading')
    setReconnecting(false)
    setError(null)
    setExit(null)
    const canCreate = Boolean(spaceId || (groupId && botId))
    if (phase === 'exited' || (sessionGone.current && canCreate)) {
      sessionGone.current = false
      setActiveSessionId(undefined)
      setCurrentSession(undefined)
    }
    setAttempt((n) => n + 1)
  }

  return (
    <section className="wt-terminal" aria-label={t('终端')} data-phase={phase}>
      <div className="wt-terminal__bar">
        <span className="wt-terminal__status" role="status">
          {phase === 'loading' ? <Spinner size={12} /> : <span className="wt-terminal__dot" />}
          {phase === 'loading'
            ? reconnecting
              ? t('连接已断开，正在重连…')
              : t('正在连接终端…')
            : phase === 'running'
              ? t('终端运行中')
              : phase === 'exited'
                ? t('终端已结束')
                : t('终端连接失败')}
        </span>
        <Button
          size="small"
          variant="plain"
          icon="stop"
          disabled={!currentSession || phase === 'exited' || ending}
          onClick={() => setConfirming(true)}
        >
          {t('结束终端…')}
        </Button>
      </div>
      <div className="wt-terminal__screen">
        <div ref={host} className="wt-terminal__host" />
        {phase === 'loading' ? (
          <div className="wt-terminal__notice" role="status">
            <Spinner />
          </div>
        ) : null}
        {phase === 'error' || phase === 'exited' ? (
          <div className="wt-terminal__notice">
            <EmptyState
              compact
              icon={phase === 'error' ? 'exclamation-circle' : 'terminal'}
              title={phase === 'error' ? t('无法使用终端') : t('终端已结束')}
              description={
                phase === 'error'
                  ? error
                  : (reasonText(exit?.reason ?? null) ??
                    (exit?.code !== null && exit?.code !== undefined
                      ? t('Shell 已退出，退出码 {code}', { code: exit.code })
                      : null))
              }
              action={
                onRestart || spaceId || (groupId && botId) || activeSessionId ? (
                  <Button size="small" variant="primary" onClick={restart}>
                    {phase === 'error' ? t('重新连接') : t('新开 Shell')}
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : null}
      </div>
      <Presence>
        {confirming ? (
          <Dialog
            open
            role="alertdialog"
            title={t('要结束终端吗？')}
            message={t('这会终止 Shell 及其中正在运行的进程。仅关闭标签页会保留终端。')}
            onClose={() => {
              if (!ending) setConfirming(false)
            }}
            actions={[
              {
                label: t('取消'),
                disabled: ending,
                onClick: () => setConfirming(false),
                autoFocus: true,
              },
              {
                label: t('结束终端'),
                variant: 'destructive',
                loading: ending,
                disabled: ending,
                onClick: () => void end(),
              },
            ]}
          />
        ) : null}
      </Presence>
    </section>
  )
}

export function TerminalViewGuard(props: TerminalViewProps) {
  const me = useSession((s) => s.user)
  const bot = useWorkspace((s) => s.bots.find((b) => b.id === props.botId))
  if (bot && bot.ownerId !== me?.id)
    return (
      <EmptyState
        icon="shield-warning"
        title={t('没有权限使用此终端')}
        description={t('仅电脑主人可访问终端')}
      />
    )
  return <TerminalView {...props} />
}
