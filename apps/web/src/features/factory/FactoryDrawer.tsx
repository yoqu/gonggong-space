import { type AnimationEvent, useEffect, useState } from 'react'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { realtime } from '../../lib/realtime'
import { Button, CloseButton, type PresenceState, Tabs, Tag } from '../../ui'
import { BotAvatar } from '../bots/avatars'
import { botStateText } from '../bots/model'
import { stepText } from '../runs/mcp'
import { RunInspector, type RunView } from '../runs/RunInspector'
import { stationHref } from './adapter'
import { stationTitle } from './FactoryFallbackList'
import type { FactoryModel } from './model'
import { allFigures, type FactorySelection, runSelection, selectionHref, selectionKey } from './selection'
import { FIGURE_STATUS } from './summary'

interface Props {
  selection: FactorySelection
  /** Closed while it plays its exit (usePresence). */
  state: PresenceState
  onAnimationEnd: (e: AnimationEvent) => void
  model: FactoryModel
  onSelect: (s: FactorySelection) => void
  onClose: () => void
  onOpen: (href: string) => void
  /** Whether the run shown holds an answer not yet sent. */
  onDraft: (has: boolean) => void
}

/** The selection's side panel: a run's live process, a group's work or an idle bot, and one explicit way out. */
export function FactoryDrawer({
  selection,
  state,
  onAnimationEnd,
  model,
  onSelect,
  onClose,
  onOpen,
  onDraft,
}: Props) {
  const bot = useWorkspace((s) =>
    selection.kind === 'group' ? undefined : s.bots.find((b) => b.id === selection.botId),
  )
  const group = useWorkspace((s) =>
    selection.kind === 'bot' ? undefined : s.groups.find((g) => g.id === selection.groupId),
  )
  const title = selection.kind === 'group' ? (group?.name ?? '') : (bot?.name ?? 'Bot')
  // Content cross-fades on a switch inside the open drawer, not on the drawer's own entrance.
  const key = selectionKey(selection)
  const [first] = useState(key)
  const [switched, setSwitched] = useState(false)
  if (!switched && key !== first) setSwitched(true)
  const swap = switched ? ' ui-panel-swap' : ''
  const closed = state === 'closed'
  return (
    <aside
      className="factory-drawer"
      aria-label={title}
      data-state={state}
      aria-hidden={closed || undefined}
      inert={closed}
      onAnimationEnd={onAnimationEnd}
    >
      <header className="factory-drawer__head">
        {selection.kind === 'run' && selection.back ? (
          <Button
            size="small"
            variant="plain"
            icon="chevron-left"
            onClick={() => onSelect({ kind: 'group', groupId: selection.back ?? '' })}
          >
            {t('返回群')}
          </Button>
        ) : null}
        {selection.kind === 'group' ? null : <BotAvatar id={bot?.id} name={title} size={24} />}
        <h2 className="factory-drawer__title">{title}</h2>
        <CloseButton onClick={onClose} />
      </header>
      {selection.kind === 'run' ? (
        <RunPanel
          key={selection.runId}
          className={swap}
          live={!closed}
          selection={selection}
          model={model}
          onSelect={onSelect}
          onOpen={onOpen}
          onDraft={onDraft}
        />
      ) : (
        <div key={key} className={`factory-drawer__body${swap && ' factory-drawer__fade'}`}>
          {selection.kind === 'group' ? (
            <GroupSummary model={model} groupId={selection.groupId} onSelect={onSelect} />
          ) : bot ? (
            <Tag tone="gray">{[t('空闲'), botStateText(bot)].filter(Boolean).join(' · ')}</Tag>
          ) : null}
        </div>
      )}
      <footer className="factory-drawer__foot">
        <Button variant="primary" icon="external" onClick={() => onOpen(selectionHref(selection))}>
          {selection.kind === 'bot' ? t('查看 Bot') : t('进入群聊')}
        </Button>
      </footer>
    </aside>
  )
}

/**
 * A run's process, live: its group streams to this connection while shown (and stops when it goes, whatever made it
 * go). The bot's other places of work sit above it; files open in the group.
 */
function RunPanel({
  className,
  live,
  selection,
  model,
  onSelect,
  onOpen,
  onDraft,
}: {
  className: string
  /** False while the drawer plays its exit: the stream stops at close, not when the panel is gone. */
  live: boolean
  selection: Extract<FactorySelection, { kind: 'run' }>
  model: FactoryModel
  onSelect: (s: FactorySelection) => void
  onOpen: (href: string) => void
  onDraft: (has: boolean) => void
}) {
  const { runId, groupId, botId, threadRootId, back } = selection
  useEffect(() => {
    if (!live) return
    realtime.focus(groupId)
    return () => realtime.focus(null)
  }, [groupId, live])
  const [view, setView] = useState<RunView>('process')
  const figure = allFigures(model).find((f) => f.runId === runId)
  const places = model.workshops.flatMap((ws) =>
    ws.stations.flatMap((s) =>
      s.figures
        .filter((f) => f.botId === botId)
        .map((f) => ({
          figure: f,
          label: ws.id === groupId ? stationTitle(s) : `${ws.name} · ${stationTitle(s)}`,
        })),
    ),
  )
  // Several main-timeline runs share a title: number them.
  const seen = new Map<string, number>()
  for (const p of places) seen.set(p.label, (seen.get(p.label) ?? 0) + 1)
  const nth = new Map<string, number>()
  for (const p of places)
    if ((seen.get(p.label) ?? 0) > 1) {
      const n = (nth.get(p.label) ?? 0) + 1
      nth.set(p.label, n)
      p.label = `${p.label} ${n}`
    }
  const openFile = (run: string, path: string) =>
    onOpen(`${stationHref(groupId, threadRootId, run)}&file=${encodeURIComponent(path)}`)
  const step = figure ? stepText(figure) : ''
  return (
    <div className={`factory-drawer__run${className}`}>
      {places.length > 1 ? (
        <div className="factory-drawer__places">
          <Tabs
            size="sm"
            value={runId}
            items={places.map((p) => ({ value: p.figure.runId, label: p.label }))}
            onChange={(id) => {
              const p = places.find((x) => x.figure.runId === id)
              if (p) onSelect(runSelection(p.figure, back))
            }}
          />
        </div>
      ) : null}
      {figure ? (
        <div className="factory-drawer__now">
          <Tag tone={FIGURE_STATUS[figure.status].tone}>{FIGURE_STATUS[figure.status].label()}</Tag>
          {step ? <span className="factory-drawer__step">{step}</span> : null}
        </div>
      ) : null}
      <RunInspector
        runId={runId}
        view={view}
        file={null}
        active={live}
        onDraft={onDraft}
        onChange={(change) => {
          if (change.file) openFile(runId, change.file)
          else if (change.view) setView(change.view)
        }}
        onLocateFile={(_, path) => openFile(runId, path)}
        onOpenLine={(_, path) => openFile(runId, path)}
        onOpenRunDiff={openFile}
      />
    </div>
  )
}

function GroupSummary({
  model,
  groupId,
  onSelect,
}: {
  model: FactoryModel
  groupId: string
  onSelect: (s: FactorySelection) => void
}) {
  const ws = model.workshops.find((w) => w.id === groupId)
  if (!ws?.stations.length) return <p className="factory-drawer__muted">{t('没有进行中的工作')}</p>
  return (
    <>
      {ws.stations.map((s) => (
        <section key={s.id} className="factory-drawer__station" aria-label={stationTitle(s)}>
          <h3 className="factory-drawer__subtitle">{stationTitle(s)}</h3>
          <ul className="factory-drawer__list">
            {s.figures.map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  className="factory-drawer__row"
                  onClick={() => onSelect(runSelection(f, groupId))}
                >
                  <BotAvatar id={f.botId} name={f.name} size={20} />
                  <span className="factory-drawer__name">{f.name}</span>
                  <span className="factory-drawer__rowstep">{stepText(f)}</span>
                  <Tag tone={FIGURE_STATUS[f.status].tone}>{FIGURE_STATUS[f.status].label()}</Tag>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  )
}
