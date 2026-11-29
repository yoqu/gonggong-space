import { holdTab, useWorkbench } from '../../../app/workbench'
import { useWorkspace } from '../../../app/workspace'
import { t } from '../../../i18n'
import { RunInspector, useRunInfo, waiting } from '../../runs/RunInspector'
import { locateFile, openFileAt, openTab } from '../open'
import type { TabMeta, TabProps } from '../types'

const FAILED = ['forbidden', 'interrupted', 'expired']

/** One run in the workbench: the inspector, its view and file kept in the tab, its links opening tabs. */
export function RunTab({ tab, tabKey, active }: TabProps<'run'>) {
  const patch = useWorkbench((s) => s.patch)
  return (
    <RunInspector
      runId={tab.runId}
      view={tab.view}
      file={tab.file}
      active={active}
      onChange={(change) => patch(tabKey, change)}
      onHeld={(held) => holdTab(tabKey, held)}
      onLocateFile={locateFile}
      onOpenLine={openFileAt}
      onOpenRunDiff={(runId, path) => openTab({ kind: 'run', runId, view: 'diff', file: path })}
    />
  )
}

export function useRunTabMeta(tab: TabProps<'run'>['tab']): TabMeta {
  const run = useRunInfo((s) => s.runs[tab.runId])
  const round = useRunInfo((s) => s.rounds[tab.runId])
  const name = useWorkspace((s) => s.bots.find((b) => b.id === run?.botId)?.name) ?? 'Bot'
  return {
    icon: 'square-terminal',
    title: round ? t('{name} · 第 {round} 轮', { name, round }) : t('{name} · 运行', { name }),
    badge: run && waiting(run) ? t('待处理') : undefined,
    status: !run
      ? undefined
      : run.status === 'completed'
        ? 'done'
        : FAILED.includes(run.status)
          ? 'failed'
          : 'running',
  }
}
