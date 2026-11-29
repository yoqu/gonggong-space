import type { I18nText } from '@gonggong/protocol'
import type { FigurineKey } from './engine/glbLoader'

/** The campus as the 3D view and its 2D fallback draw it: workshops (groups), stations (threads), figures (bots). */

export type FigureStatus =
  | 'working'
  | 'subagents'
  | 'queued'
  | 'offline_wait'
  | 'approval'
  | 'question'
  | 'auth'

export type Attention = 'error' | 'approval' | 'question'

/** One bot at one station; a bot working in several places appears once per place. */
export interface FactoryFigure {
  id: string
  botId: string
  name: string
  figurine: FigurineKey
  ownerId: string
  mine: boolean
  status: FigureStatus
  runId: string
  groupId: string
  threadRootId: string | null
  subagents: number
  /** Context occupancy of the bot's session, 0–100; null when unknown. */
  ctxPercent: number | null
  /** What the run does now (its card's step); empty while unknown. */
  step: string
  stepI18n?: I18nText
  /** The agent's plan: entries done of all; 0 / 0 without one. */
  planDone: number
  planTotal: number
  /** The viewer has to decide its approval or answer its question. */
  needsMe: boolean
  /** Latest activity of the run; null for a group-list entry not loaded in full. */
  lastActivityAt: string | null
}

/** A thread with live work, or one main-timeline run (threadRootId null). */
export interface FactoryStation {
  id: string
  groupId: string
  threadRootId: string | null
  /** Thread title; null for the main timeline or a thread not loaded yet. */
  title: string | null
  figures: FactoryFigure[]
}

export interface FactoryWorkshop {
  id: string
  name: string
  kind: 'group' | 'dm'
  force: boolean
  stations: FactoryStation[]
  attention: Attention | null
}

export interface FactoryIdleBot {
  botId: string
  name: string
  figurine: FigurineKey
  ownerId: string
  mine: boolean
}

export interface FactoryModel {
  workshops: FactoryWorkshop[]
  /** Groups without work, folded into small bricks at the campus edge. */
  folded: { id: string; name: string }[]
  /** Idle bots seated in the lounge (at most LOUNGE_SEATS). */
  lounge: FactoryIdleBot[]
  /** Idle bots beyond the lounge seats. */
  idleOverflow: number
  /** Owner ids in ring-color order, the viewer first. */
  owners: string[]
}

export const figureAttention = (s: FigureStatus): Attention | null =>
  s === 'auth' ? 'error' : s === 'approval' ? 'approval' : s === 'question' ? 'question' : null
