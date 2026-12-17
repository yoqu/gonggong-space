import { AGENT_KINDS, type AgentKind } from '@gonggong/protocol'
import { Toaster, toast } from '@web/ui'
import { useEffect, useState } from 'react'
import { t } from './i18n'
import { onOpenLinks } from './ipc'
import { host } from './lib/labels'
import { Onboarding } from './onboarding/Onboarding'
import { QuitConfirmDialog } from './shell/QuitConfirmDialog'
import { Shell } from './shell/Shell'
import { TitleBar } from './shell/TitleBar'
import { UpdateBanner } from './shell/UpdateBanner'
import { connectDaemon, refreshInfo, useDaemon } from './store'
import { startUpdater } from './updater'

let intentSeq = 0

/** Parses `gonggong://agents?kind=<kind>&action=login` deep links. */
export function parseAgentsDeepLink(url: string): { kind: AgentKind; action?: 'login' } | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'gonggong:') return null
    const target = parsed.hostname || parsed.pathname.replace(/^\/+/, '')
    if (target !== 'agents') return null
    const kind = parsed.searchParams.get('kind')
    if (!kind || !(AGENT_KINDS as readonly string[]).includes(kind)) return null
    const action = parsed.searchParams.get('action') === 'login' ? 'login' : undefined
    return { kind: kind as AgentKind, action }
  } catch {
    return null
  }
}

export function App() {
  const info = useDaemon((s) => s.info)
  const phase = useDaemon((s) => s.snapshot.phase)
  const [onboarding, setOnboarding] = useState(false)
  // The latest 接入链接 opened while unbound, for the onboarding to prefill (plan J3: never bound by itself).
  const [link, setLink] = useState<{ url: string } | null>(null)

  useEffect(() => {
    const open = (urls: string[]) => {
      const url = urls[urls.length - 1]
      const server = useDaemon.getState().info?.server
      if (!url) return
      if (server) {
        const agentIntent = parseAgentsDeepLink(url)
        if (agentIntent) {
          intentSeq += 1
          useDaemon.setState({ pendingAgentIntent: { ...agentIntent, seq: intentSeq } })
          return
        }
        toast({
          type: 'warning',
          message: t('本机已绑定到 {host}，请先在设置中解绑', { host: host(server) }),
        })
      } else setLink({ url })
    }
    // Links are handled once the binding is known.
    const unlisten = connectDaemon().then(async (stopDaemon) => {
      const stopLinks = await onOpenLinks(open)
      return () => {
        stopDaemon()
        stopLinks()
      }
    })
    return () => {
      unlisten.then((f) => f())
    }
  }, [])

  useEffect(startUpdater, [])

  // Unbinding (or rebinding after a revocation) stops the daemon: re-read the binding.
  useEffect(() => {
    if (phase === 'unbound') {
      useDaemon.setState({ botGuideDismissed: false })
      refreshInfo()
    }
  }, [phase])

  // Not bound and not running → first-run flow, kept until its last step even once the daemon is up.
  useEffect(() => {
    if (info && !info.server && phase === 'unbound') setOnboarding(true)
  }, [info, phase])

  return (
    <div className="dk-window">
      {!info ? (
        <TitleBar lights scrolled={false} />
      ) : onboarding ? (
        <Onboarding
          link={link}
          onDone={() => {
            setOnboarding(false)
            setLink(null)
            useDaemon.setState({ botGuideDismissed: false })
          }}
        />
      ) : (
        <Shell />
      )}
      <UpdateBanner />
      <QuitConfirmDialog />
      <Toaster />
    </div>
  )
}
