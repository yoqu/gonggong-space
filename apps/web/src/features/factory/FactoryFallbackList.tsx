import { t } from '../../i18n'
import { Tag, type TagTone } from '../../ui'
import { BotAvatar } from '../bots/avatars'
import type { FactoryModel, FactoryStation, FigureStatus } from './model'
import { type FactorySelection, runSelection, selectionKey, stationSelection } from './selection'

export const FIGURE_STATUS: Record<FigureStatus, { label: () => string; tone: TagTone }> = {
  working: { label: () => t('工作中'), tone: 'blue' },
  subagents: { label: () => t('子代理协同'), tone: 'blue' },
  queued: { label: () => t('排队中'), tone: 'gray' },
  offline_wait: { label: () => t('等待上线'), tone: 'gray' },
  approval: { label: () => t('待审批'), tone: 'orange' },
  question: { label: () => t('待回答'), tone: 'purple' },
  auth: { label: () => t('登录过期'), tone: 'red' },
}

export const stationTitle = (s: Pick<FactoryStation, 'title' | 'threadRootId'>) =>
  s.title ?? (s.threadRootId ? t('话题') : t('主线'))

/** The campus as cards: where 3D is unavailable, on narrow screens, or when picked. Selects like the 3D view. */
export function FactoryFallbackList({
  model,
  selected,
  onSelect,
}: {
  model: FactoryModel
  selected: string | null
  onSelect: (s: FactorySelection) => void
}) {
  const pick = (s: FactorySelection) => ({
    'aria-pressed': selected === selectionKey(s),
    onClick: () => onSelect(s),
  })
  return (
    <div className="factory-list">
      {model.workshops.map((ws) => (
        <section key={ws.id} className="factory-list__card" aria-label={ws.name}>
          <button type="button" className="factory-list__head" {...pick({ kind: 'group', groupId: ws.id })}>
            <span className="factory-list__name">{ws.name}</span>
          </button>
          {ws.stations.map((s) => (
            <div key={s.id} className="factory-list__station">
              <button type="button" className="factory-list__title" {...pick(stationSelection(s))}>
                {stationTitle(s)}
              </button>
              <ul className="factory-list__bots">
                {s.figures.map((f) => (
                  <li key={f.id}>
                    <button type="button" className="factory-list__bot" {...pick(runSelection(f))}>
                      <BotAvatar id={f.botId} name={f.name} size={20} />
                      <span className="factory-list__botname">{f.name}</span>
                      <Tag tone={FIGURE_STATUS[f.status].tone}>{FIGURE_STATUS[f.status].label()}</Tag>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}
      {model.lounge.length > 0 ? (
        <section className="factory-list__card" aria-label={t('休闲区')}>
          <h2 className="factory-list__name factory-list__section">{t('休闲区')}</h2>
          <ul className="factory-list__chips">
            {model.lounge.map((b) => (
              <li key={b.botId}>
                <button
                  type="button"
                  className="factory-list__bot"
                  {...pick({ kind: 'bot', botId: b.botId })}
                >
                  <BotAvatar id={b.botId} name={b.name} size={20} />
                  <span className="factory-list__botname">{b.name}</span>
                </button>
              </li>
            ))}
            {model.idleOverflow > 0 ? (
              <li className="factory-list__more">{t('另有 {n} 个空闲', { n: model.idleOverflow })}</li>
            ) : null}
          </ul>
        </section>
      ) : null}
      {model.folded.length > 0 ? (
        <section className="factory-list__card" aria-label={t('静默群')}>
          <h2 className="factory-list__name factory-list__section">{t('静默群')}</h2>
          <ul className="factory-list__chips">
            {model.folded.map((g) => (
              <li key={g.id}>
                <button
                  type="button"
                  className="factory-list__folded"
                  {...pick({ kind: 'group', groupId: g.id })}
                >
                  {g.name}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
