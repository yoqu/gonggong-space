import type { TeamDto } from '@gonggong/protocol'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { dateLocale } from '../../lib/time'
import { useGet } from '../../lib/useGet'
import { RollingNumber, Tag } from '../../ui'
import { ROLE_LABEL } from './store'
import { TeamAvatar } from './TeamAvatar'

/** 概览 head: who the team is and how big, each count opening its tab. */
export function TeamHero({
  team,
  members,
  onOpen,
}: {
  team: TeamDto
  members: number | null
  onOpen: (tab: 'members' | 'groups') => void
}) {
  const admin = team.role !== 'member'
  const groups = useGet<unknown[]>(admin ? `/teams/${team.id}/groups` : null).data
  const bots = useWorkspace((s) => s.bots.filter((b) => b.teamId === team.id).length)
  const stats: { label: string; value: number | null; tab?: 'members' | 'groups' }[] = [
    { label: t('成员'), value: members, tab: 'members' },
    ...(admin ? [{ label: t('群'), value: groups?.length ?? null, tab: 'groups' as const }] : []),
    { label: 'Bot', value: bots },
  ]
  return (
    <section className="team-hero" aria-label={team.name}>
      <div className="team-hero__id">
        <TeamAvatar team={team} size={52} />
        <div className="team-hero__text">
          <div className="team-hero__name">{team.name}</div>
          <div className="team-hero__meta">
            <Tag tone={team.role === 'member' ? 'gray' : 'blue'}>{ROLE_LABEL[team.role]}</Tag>
            <span>
              {t('创建于 {date}', {
                date: new Date(team.createdAt).toLocaleDateString(dateLocale, { dateStyle: 'medium' }),
              })}
            </span>
          </div>
        </div>
      </div>
      <div className="team-hero__stats">
        {stats.map((x) => {
          const body = (
            <>
              <span className="team-hero__value">
                {x.value === null ? '–' : <RollingNumber value={x.value} />}
              </span>
              <span className="team-hero__label">{x.label}</span>
            </>
          )
          return x.tab ? (
            <button
              key={x.label}
              type="button"
              className="team-hero__stat team-hero__stat--link"
              onClick={() => x.tab && onOpen(x.tab)}
            >
              {body}
            </button>
          ) : (
            <div key={x.label} className="team-hero__stat">
              {body}
            </div>
          )
        })}
      </div>
    </section>
  )
}
