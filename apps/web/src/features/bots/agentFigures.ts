import { AGENT_KINDS, AGENT_META, type AgentKind } from '@gonggong/protocol'
import { t } from '../../i18n'
import type { Persona } from './personas'

/*
 * Each agent's IP 2.0 figure, cast as a persona so it acts out every mascot state like the twelve personalities.
 * Marks and colours come from the agent registry + `home/stage/looks.ts` (trademarks of their owners, see NOTICE).
 */

/** One script for all of them: the IP 2.0 look differs, the work does not. */
const ACTS: Persona['acts'] = {
  idle: ['轻轻晃着，等你派活'],
  wave: ['挥手打招呼'],
  think: ['气泡里冒出省略号：在想', '…'],
  ask: ['歪头问一句', '?'],
  raise: ['举牌等你拍板', 'OK?'],
  wait: ['原地轻轻晃，等你回复', 'calm'],
  type: ['敲键盘，代码一行行冒出来', '{ }'],
  carry: ['扛着一个代码块', '代码'],
  run: ['小跑着去干活'],
  done: ['跳起来：搞定', '✓'],
  error: ['冒出感叹号，直冒汗', '!'],
  sleep: ['打个盹'],
}

const TEMPO: Partial<Record<AgentKind, number>> = {
  codex: 0.9,
  codebuddy: 0.9,
  pi: 0.8,
  deepseek: 1.1,
}

export const AGENT_FIGURES = Object.fromEntries(
  AGENT_KINDS.map((kind) => [
    kind,
    {
      ...AGENT_META[kind].color,
      key: `agent-${kind}`,
      figure: kind,
      name: AGENT_META[kind].name,
      mix: t('官方形象'),
      line: t('按 Bot 的 Agent 出图，一眼看出用的是哪家'),
      tempo: TEMPO[kind] ?? 1,
      acts: ACTS,
    } satisfies Persona,
  ]),
) as Record<AgentKind, Persona>
