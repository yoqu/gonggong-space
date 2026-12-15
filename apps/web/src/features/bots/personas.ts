import type { BotAvatar } from '@gonggong/protocol'
import { t } from '../../i18n'

export const PERSONAS = [
  {
    key: 'hammock',
    figure: 'hammock',
    name: t('慢想'),
    mix: t('沉静 × 细致'),
    line: t('喜欢先理清线索，再和你一起推敲细节。'),
    from: '#8e9eff',
  },
  {
    key: 'steps',
    figure: 'steps',
    name: t('小步'),
    mix: t('活泼 × 务实'),
    line: t('喜欢把难题拆成小步，每走一步都和你确认结果。'),
    from: '#20bc97',
  },
] as const
export type Persona = (typeof PERSONAS)[number]

// Preserve stored IDs on older bots while keeping only three designs in the UI.
export const roleAlias = {
  'role-gong': 'role-gong',
  'role-hammock': 'role-hammock',
  'role-steps': 'role-steps',
  'role-braces': 'role-steps',
  'role-focus': 'role-hammock',
  'role-blank': 'role-hammock',
  'role-no': 'role-steps',
  'role-abacus': 'role-hammock',
  'role-invert': 'role-hammock',
  'role-sentry': 'role-hammock',
  'role-spring': 'role-steps',
  'role-compass': 'role-steps',
  'role-loop': 'role-hammock',
} as const satisfies Record<BotAvatar, 'role-gong' | `role-${Persona['key']}`>
