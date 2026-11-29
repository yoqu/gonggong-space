import { z } from 'zod'
import { ContextUsage } from '../common.js'
import { RunDto } from './runs.js'
import { GroupBotStateDto } from './ws.js'

/**
 * GET /api/runs/live — what the 工厂 view starts from, over the current team's groups the caller is a member of;
 * it then follows run.updated and group.botState. Kept apart from runs.ts, which ws.ts imports.
 */
export const LiveBoardDto = z.object({
  /** Unfinished runs, offline_wait included, oldest queued first. */
  runs: z.array(RunDto),
  /** Threads the runs answer in: threadRootId → its group and title (the root's first line when unnamed). */
  threads: z.record(z.string(), z.object({ groupId: z.string(), title: z.string() })),
  /** Bot workspace states of the runs' groups, by group id. */
  botStates: z.record(z.string(), z.array(GroupBotStateDto)),
  /** Live context occupancy of running runs at load, by run id; absent before the run's first report. */
  liveContexts: z.record(z.string(), ContextUsage),
})
export type LiveBoardDto = z.infer<typeof LiveBoardDto>
