import type { MascotAction } from '../../ui'
import type { FigureKind } from '../home/stage/looks'

export type Face = 'open' | 'happy' | 'closed' | 'x' | 'wink'

export interface ActExtra {
  face?: Face
  css?: string
  fx?: string
  z?: string
}

/** What the persona does for an action: a caption, the word or style its prop carries, and any twists. */
export type Act = [caption: string, prop?: string, extra?: ActExtra]

export interface Persona {
  key: string
  /** IP 2.0 figure id in `home/stage/looks.ts`. */
  figure: FigureKind
  name: string
  mix: string
  /** One line on how it works. */
  line: string
  /** Multiplies every loop: above 1 is slower. */
  tempo: number
  /** Brand palette for action props, bubbles and accents. */
  from: string
  to: string
  acts: Record<MascotAction, Act>
}
