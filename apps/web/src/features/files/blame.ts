import type { GitBlameDto } from '@gonggong/protocol'
import { t } from '../../i18n'
import { ago, fullTime } from '../../lib/time'

/** One line's annotation: its commit (null = not committed yet), whether it starts a run, the run's band. */
export interface BlameLine {
  hash: string
  shortHash: string
  label: string
  title: string
  first: boolean
  band: number
  age: number | null
}

/** Git blame per line: runs of lines from one commit, labelled on their first line, banded alternately. */
export function blameLines(b: GitBlameDto): BlameLine[] {
  const commits = new Map(b.commits.map((c) => [c.hash, c]))
  const times = b.commits.map((c) => Date.parse(c.at)).sort((a, b) => a - b)
  const out: BlameLine[] = []
  b.ranges.forEach((r, band) => {
    const c = commits.get(r.commit)
    const label = c ? `${c.shortHash} ${c.author} ${ago(c.at)}` : t('未提交')
    const title = c
      ? `${c.subject}\n${c.author} <${c.email}> · ${fullTime(c.at)}\n${c.hash}`
      : t('尚未提交的改动')
    const at = c ? Date.parse(c.at) : 0
    const age = c ? (at - (times[0] ?? at)) / Math.max(1, (times.at(-1) ?? at) - (times[0] ?? at)) : null
    for (let i = 0; i < r.count; i++)
      out[r.start - 1 + i] = {
        hash: r.commit,
        shortHash: c?.shortHash ?? '',
        label,
        title,
        first: i === 0,
        band,
        age,
      }
  })
  return out
}
