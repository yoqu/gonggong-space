/** The build a page runs: its commit and that commit's time (the build time without git). */
export interface VersionInfo {
  id: string
  at: string
}

export interface ReleaseNote {
  sha: string
  at: string
  kind: 'feat' | 'fix'
  text: string
}

/** `git log` format parseGitLog reads: hash, committer date, subject, `Release-Note:` trailer, NUL-terminated. */
export const GIT_LOG_FORMAT = '%H%x1f%cI%x1f%s%x1f%(trailers:key=Release-Note,valueonly)%x00'

const SUBJECT = /^(feat|fix|perf)(?:\(([^)]*)\))?!?:\s*(.+)$/
/** Shipped with the daemon, desktop app or tooling rather than the web page. */
const OFF_PAGE = new Set([
  'daemon',
  'desktop',
  'cli',
  'gg',
  'ci',
  'release',
  'docs',
  'test',
  'e2e',
  'deps',
  'ops',
  'website',
])
const SKIP = /^(none|无|-)$/i

/** The user-facing feat/fix commits of a `git log --format=GIT_LOG_FORMAT`, newest first. */
export function parseGitLog(out: string): ReleaseNote[] {
  const notes: ReleaseNote[] = []
  for (const record of out.split('\0')) {
    const [sha, at, subject, trailer] = record.trim().split('\x1f')
    const m = subject ? SUBJECT.exec(subject) : null
    if (!sha || !at || !m) continue
    const override = trailer?.trim().split('\n')[0]?.trim()
    if (override && SKIP.test(override)) continue
    const scopes = m[2]?.split(',').map((s) => s.trim()) ?? []
    if (!override && scopes.length && scopes.every((s) => OFF_PAGE.has(s))) continue
    // Subjects put the change first and details after an em dash.
    const text = override || m[3]!.split('——')[0]!.trim()
    notes.push({ sha, at, kind: m[1] === 'feat' ? 'feat' : 'fix', text })
  }
  return notes
}

/** What shipped after `prev` up to the running build: every deploy the page skipped, features first. */
export function notesSince(notes: ReleaseNote[], prev: VersionInfo, current: VersionInfo): ReleaseNote[] {
  const from = Date.parse(prev.at)
  const to = Date.parse(current.at)
  const fresh = notes.filter((n) => {
    const at = Date.parse(n.at)
    return at > from && at <= to
  })
  return [...fresh.filter((n) => n.kind === 'feat'), ...fresh.filter((n) => n.kind === 'fix')]
}
