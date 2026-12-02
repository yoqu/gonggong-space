import { useEffect, useState } from 'react'
import type { WorkbenchTab } from '../../app/workbench'
import { Drawer } from '../../ui'
import { RunInspector } from '../runs/RunInspector'
import { hostRuns } from '../workbench/open'
import { useRunTabMeta } from '../workbench/tabs/RunTab'

type Shown = Extract<WorkbenchTab, { kind: 'run' }>

/** 查看过程 on the 作品 page, which has no workbench: the run in a side panel, its file links staying in it. */
export function WorkRunDrawer() {
  const [shown, setShown] = useState<Shown | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(
    () =>
      hostRuns((tab) => {
        setShown(tab)
        setOpen(true)
      }),
    [],
  )
  if (!shown) return null
  return <RunDrawer tab={shown} open={open} onChange={setShown} onClose={() => setOpen(false)} />
}

function RunDrawer({
  tab,
  open,
  onChange,
  onClose,
}: {
  tab: Shown
  open: boolean
  onChange: (tab: Shown) => void
  onClose: () => void
}) {
  const { title } = useRunTabMeta(tab)
  const toDiff = (runId: string, file: string) => onChange({ kind: 'run', runId, view: 'diff', file })
  return (
    <Drawer open={open} title={title} onClose={onClose} width={720}>
      <div className="works__run">
        <RunInspector
          runId={tab.runId}
          view={tab.view}
          file={tab.file}
          active={open}
          onChange={(change) => onChange({ ...tab, ...change })}
          onLocateFile={(_, path) => toDiff(tab.runId, path)}
          onOpenLine={(_, path) => toDiff(tab.runId, path)}
          onOpenRunDiff={toDiff}
        />
      </div>
    </Drawer>
  )
}
