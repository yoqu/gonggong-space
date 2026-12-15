import type { RunDto } from '@gonggong/protocol'
import { Mascot } from '../../ui'
import { hasRig } from '../bots/agentFigures'
import { useBotCostume } from '../bots/avatars'
import { AgentCanvas } from '../bots/rig/AgentCanvas'
import { runMascot, taskAction } from '../runs/mascot'

export function useRunFigure(run: RunDto, streaming: boolean) {
  const mascot = runMascot(run.status, streaming)
  const costume = useBotCostume(run.botId)
  const performer = costume?.figure && hasRig(costume.figure) ? costume.figure : undefined
  const task =
    mascot && performer
      ? taskAction(
          mascot.action,
          run.step,
          !!(run.delegation?.subagentsRunning || run.delegation?.tasksRunning),
        )
      : undefined
  const figure =
    task && performer ? (
      <AgentCanvas
        kind={performer}
        active
        className="run-card__mascot"
        aria-hidden="true"
        size={64}
        action={task}
      />
    ) : mascot ? (
      <Mascot className="run-card__mascot" action={mascot.action} costume={costume} size={32} />
    ) : null
  return { mascot, costume, task, figure } as const
}
