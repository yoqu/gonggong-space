import type { AgentKind, BotDto, BotAvatar as BuiltInRole, BotRole as RoleKey } from '@gonggong/protocol'
import { useEffect, useId, useRef, useState } from 'react'
import { useWorkspace } from '../../app/workspace'
import { t } from '../../i18n'
import { Avatar, type AvatarProps, type MascotCostume } from '../../ui'
import { figureOfFace } from '../home/stage/looks'
import { AGENT_FIGURES, actionPose, agentArt } from './agentFigures'
import { IpFigure } from './IpFigure'
import type { IpMood } from './ip2Svg'
import { presenceBadge } from './model'
import { PERSONAS, type Persona, roleAlias } from './personas'
import { AgentCanvas } from './rig/AgentCanvas'

interface Role {
  name: string
  /** The traits it blends, e.g. 沉静 × 细致. */
  mix: string
  /** One line on how it works. */
  line: string
}

const GONG = {
  figure: 'gong' as const,
  name: t('共字君'),
  mix: t('默认角色'),
  line: t('头顶一簇浪花的小水龙，喜欢把大家召集起来一起动手。'),
}

/** The art a bot can wear: a built-in character or an agent's figure. */
export type FaceKey = (typeof roleAlias)[BuiltInRole] | `agent-${AgentKind}`

const choices = ['role-agent', 'role-gong', ...PERSONAS.map((p) => `role-${p.key}` as const)] as const

const asRole = (ip: Role): Role => ({
  name: ip.name,
  mix: ip.mix,
  line: ip.line,
})

const FIGURES = new Map<string, Persona | typeof GONG | (typeof AGENT_FIGURES)[AgentKind]>([
  ['role-gong', GONG],
  ...PERSONAS.map((ip) => [`role-${ip.key}`, ip] as const),
  ...Object.values(AGENT_FIGURES).map((ip) => [ip.key, ip] as const),
])

export const ROLES = Object.fromEntries([...[...FIGURES].map(([k, ip]) => [k, asRole(ip)])]) as Record<
  FaceKey,
  Role
>

/** The art for a role: `role-agent` resolves to the figure of the bot's agent. */
export const roleFace = (role: RoleKey, agent: AgentKind): FaceKey =>
  role === 'role-agent' ? `agent-${agent}` : roleAlias[role]

export const botRole = (bot: Pick<BotDto, 'avatar' | 'followAgent'>): RoleKey =>
  bot.followAgent ? 'role-agent' : bot.avatar

export const faceOf = (bot: Pick<BotDto, 'avatar' | 'followAgent' | 'agentKind'>) =>
  roleFace(botRole(bot), bot.agentKind)

/** A direct image URL for surfaces that cannot render an inline figure. */
export function avatarSrc(face: FaceKey | BuiltInRole, live = false) {
  const key = face in roleAlias ? roleAlias[face as BuiltInRole] : (face as FaceKey)
  const kind = figureOfFace(key)
  return agentArt(kind, live ? 'work' : 'idle')
}

/** A bot's uploaded image, else its role's face. */
export const botFace = (
  bot: Pick<BotDto, 'avatar' | 'followAgent' | 'agentKind' | 'avatarUrl'>,
  live = false,
) => bot.avatarUrl ?? avatarSrc(faceOf(bot), live)

export type PersonaRole = FaceKey

const costumes = new Map<PersonaRole, MascotCostume>()

/** Maps a bot's live presence to the IP 2.0 visual mood (offline bots sleep + desaturate even without dots). */
export function botMood(bot: Pick<BotDto, 'presence'> | undefined): IpMood {
  if (!bot) return 'online'
  if (bot.presence === 'running') return 'running'
  if (bot.presence === 'offline' || bot.presence === 'pending_bind' || bot.presence === 'pending_confirm')
    return 'offline'
  if (bot.presence === 'agent_missing') return 'error'
  return 'online'
}

/** The chat mascot played by a personality or an agent figure: its own scene for every action or move. */
export function roleCostume(key: PersonaRole): MascotCostume {
  let c = costumes.get(key)
  if (!c) {
    const ip = FIGURES.get(key)
    if (!ip) throw new Error(`Unknown character ${key}`)
    c = {
      role: key.replace(/^role-/, ''),
      figure: ip.figure,
      render: (action, size, still) => (
        <AgentCanvas kind={ip.figure} action={action} size={size} still={still} />
      ),
      scene: (action) => agentArt(ip.figure, actionPose[action]),
    }
    costumes.set(key, c)
  }
  return c
}

/** The mascot dressed as a bot's character; undefined when no bot is selected. */
export const botCostume = (bot: Pick<BotDto, 'avatar' | 'followAgent' | 'agentKind'> | undefined) => {
  const face = bot && faceOf(bot)
  return face ? roleCostume(face) : undefined
}

/** The chat mascot dressed as a bot's character, looked up by id. */
export function useBotCostume(id: string | undefined) {
  return botCostume(useWorkspace((s) => s.bots.find((b) => b.id === id)))
}

type BotAvatarProps = Omit<AvatarProps, 'src' | 'shape'> & { id?: string | null }

/** Below this the presence dot would hide the face. */
export const DOT_MIN = 24

/**
 * A bot's role looked up by id, else by (unique) name, moving while it runs, with its presence dot from 24px;
 * deleted bots fall back to initials.
 */
export function BotAvatar({ id, name, size = 32, ...rest }: BotAvatarProps) {
  const bot = useWorkspace((s) => s.bots.find((b) => (id ? b.id === id : b.name === name)))
  const customSrc = bot?.avatarUrl ?? undefined
  const inlineArt =
    bot && !customSrc ? (
      <IpFigure
        kind={figureOfFace(faceOf(bot))}
        size={size}
        mood={botMood(bot)}
        phaseSeed={bot.id}
        backdrop="theme"
      />
    ) : undefined
  return (
    <Avatar
      name={name}
      shape="square"
      size={size}
      src={customSrc}
      art={inlineArt}
      {...(size >= DOT_MIN ? presenceBadge(bot) : {})}
      {...rest}
    />
  )
}

export const roleOf = (k: RoleKey, agent: AgentKind): Role =>
  k === 'role-agent'
    ? { ...ROLES[`agent-${agent}`], name: t('跟随 Agent'), mix: ROLES[`agent-${agent}`].name }
    : ROLES[roleAlias[k]]

export const roleHint = (k: RoleKey, agent: AgentKind) => {
  const r = roleOf(k, agent)
  return t('{name}：{line}', { name: r.name, line: r.line })
}

/** Every bot plays a character: by default the figure of its agent, else 共字君 or one of two personalities. */
export function RolePicker({
  value,
  agent,
  onChange,
  disabled,
}: {
  value: RoleKey
  agent: AgentKind
  onChange: (v: RoleKey) => void
  disabled?: boolean
}) {
  const selected = value === 'role-agent' ? value : roleAlias[value]
  const name = useId()
  const [hopped, setHopped] = useState<RoleKey | null>(null)
  const hopTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (hopTimer.current) clearTimeout(hopTimer.current)
    },
    [],
  )

  const pick = (k: RoleKey) => {
    setHopped(k)
    if (hopTimer.current) clearTimeout(hopTimer.current)
    hopTimer.current = setTimeout(() => setHopped(null), 540)
    onChange(k)
  }

  return (
    <div role="radiogroup" aria-label={t('角色')} className="role-picker">
      {choices.map((k) => {
        const r = roleOf(k, agent)
        const face = roleFace(k, agent)
        return (
          <label key={k} className="role-card" title={r.line}>
            <input
              type="radio"
              name={name}
              aria-label={`${r.name} · ${r.mix}`}
              checked={selected === k}
              disabled={disabled}
              onChange={() => pick(k)}
            />
            <span className="role-card__art">
              <IpFigure
                kind={figureOfFace(face)}
                size={56}
                lod="full"
                live={selected === k}
                reaction={hopped === k ? 'hop' : undefined}
                phaseSeed={k}
                backdrop="theme"
              />
            </span>
            <span className="role-card__name">{r.name}</span>
            <span className="role-card__title">
              {r.mix.split(' × ').map((t) => (
                <span key={t}>{t}</span>
              ))}
            </span>
          </label>
        )
      })}
    </div>
  )
}
