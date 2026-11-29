import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { Button, CloseButton, Tag } from '../../ui'
import { BotAvatar } from '../bots/avatars'
import { stepText } from '../runs/mcp'
import { stationTitle } from './FactoryFallbackList'
import type { FactoryFigure, FactoryModel } from './model'
import { allFigures, type FactorySelection, runSelection, selectionHref } from './selection'
import { FIGURE_STATUS } from './summary'

interface Props {
  selection: FactorySelection
  model: FactoryModel
  onSelect: (s: FactorySelection) => void
  onClose: () => void
  onOpen: (href: string) => void
}

/** The selection's side panel: what it does now, and the one explicit way into its chat. */
export function FactoryDrawer({ selection, model, onSelect, onClose, onOpen }: Props) {
  const bot = useWorkspace((s) =>
    selection.kind === 'group' ? undefined : s.bots.find((b) => b.id === selection.botId),
  )
  const group = useWorkspace((s) =>
    selection.kind === 'bot' ? undefined : s.groups.find((g) => g.id === selection.groupId),
  )
  const title = selection.kind === 'group' ? (group?.name ?? '') : (bot?.name ?? 'Bot')
  return (
    <aside className="factory-drawer" aria-label={title}>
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
      <div className="factory-drawer__body">
        {selection.kind === 'run' ? (
          <RunSummary figure={allFigures(model).find((f) => f.runId === selection.runId)} />
        ) : selection.kind === 'group' ? (
          <GroupSummary model={model} groupId={selection.groupId} onSelect={onSelect} />
        ) : null}
      </div>
      <footer className="factory-drawer__foot">
        <Button variant="primary" icon="external" onClick={() => onOpen(selectionHref(selection))}>
          {selection.kind === 'bot' ? t('查看 Bot') : t('进入群聊')}
        </Button>
      </footer>
    </aside>
  )
}

function RunSummary({ figure }: { figure: FactoryFigure | undefined }) {
  if (!figure) return <p className="factory-drawer__muted">{t('已结束')}</p>
  const status = FIGURE_STATUS[figure.status]
  const step = stepText(figure)
  return (
    <div className="factory-drawer__run">
      <Tag tone={status.tone}>{status.label()}</Tag>
      {step ? <p className="factory-drawer__step">{step}</p> : null}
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
