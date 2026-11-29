import { t } from '../../i18n'
import { Tag, type TagTone } from '../../ui'
import { BotAvatar } from '../bots/avatars'
import { stationHref } from './adapter'
import type { FactoryModel, FactoryStation, FigureStatus } from './model'

const STATUS: Record<FigureStatus, { label: () => string; tone: TagTone }> = {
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

/** The campus as cards: where 3D is unavailable, on narrow screens, or when picked. Same links as the 3D view. */
export function FactoryFallbackList({
  model,
  onOpen,
}: {
  model: FactoryModel
  onOpen: (href: string) => void
}) {
  return (
    <div className="factory-list">
      {model.workshops.map((ws) => (
        <section key={ws.id} className="factory-list__card" aria-label={ws.name}>
          <button type="button" className="factory-list__head" onClick={() => onOpen(`/g/${ws.id}`)}>
            <span className="factory-list__name">{ws.name}</span>
          </button>
          {ws.stations.map((s) => (
            <div key={s.id} className="factory-list__station">
              <button
                type="button"
                className="factory-list__title"
                onClick={() => onOpen(stationHref(s.groupId, s.threadRootId, s.figures[0]?.runId ?? null))}
              >
                {stationTitle(s)}
              </button>
              <ul className="factory-list__bots">
                {s.figures.map((f) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      className="factory-list__bot"
                      onClick={() => onOpen(stationHref(f.groupId, f.threadRootId, f.runId))}
                    >
                      <BotAvatar id={f.botId} name={f.name} size={20} />
                      <span className="factory-list__botname">{f.name}</span>
                      <Tag tone={STATUS[f.status].tone}>{STATUS[f.status].label()}</Tag>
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
                <button type="button" className="factory-list__bot" onClick={() => onOpen(`/bot/${b.botId}`)}>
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
                <button type="button" className="factory-list__folded" onClick={() => onOpen(`/g/${g.id}`)}>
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
