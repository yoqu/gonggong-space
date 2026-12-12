/** Remote git URL forms accepted for group repos; file:// is kept for local and test repos. */
export const REPO_URL = /^(git@|https?:\/\/|ssh:\/\/|file:\/\/)\S+$/

/** `git@host:path`, also user-less `host:path` (ssh config aliases); a one-letter host would be a Windows drive. */
const SCP = /^(?:[^@/\s]+@)?([^:/\s\\]{2,}):(?!\/\/)(.+)$/
const SCHEME = /^(?:ssh|https?):\/\/(?:[^@/\s]*@)?([^:/\s]+)(?::\d+)?\/(.+)$/

function parts(url: string): { host: string; path: string } | null {
  const m = SCHEME.exec(url.trim()) ?? SCP.exec(url.trim())
  const path = m?.[2]?.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
  return m?.[1] && path ? { host: m[1], path } : null
}

/**
 * Identity of a remote repo regardless of protocol, port and credentials: `host/path`, lowercased. The port is left
 * out on purpose — a self-hosted GitLab often serves ssh on 2222 and https on 443 for the same repo. Mirrors
 * `normalize_remote` in the Rust daemon (cases/repo-keys.json).
 */
export function repoKey(url: string): string | null {
  const p = parts(url)
  return p && `${p.host}/${p.path}`.toLowerCase()
}

/** Last path segment in its original case, e.g. `MyApp`. */
export function repoName(url: string): string {
  return parts(url)?.path.split('/').pop() ?? url.trim()
}

/** The URL without secrets, for history, events and audits: https userinfo and ssh passwords are dropped. */
export function publicRepoUrl(url: string): string {
  const u = url.trim()
  return u.replace(/^(https?:\/\/)[^@/\s]*@/, '$1').replace(/^(ssh:\/\/[^:@/\s]+):[^@/\s]*@/, '$1@')
}

const hasControl = (s: string) => [...s].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)

/**
 * A short branch or tag name as `git check-ref-format --branch` takes it, never `HEAD` nor `refs/…`: nothing a refspec
 * would read as more (`+a:b`, `:b`, `HEAD`), so a push or delete only ever names the branch it says.
 */
export function isGitRefName(s: string): boolean {
  return (
    s !== 'HEAD' &&
    s !== '@' &&
    !s.startsWith('refs/') &&
    !/^[-+/]/.test(s) &&
    !/[/.]$/.test(s) &&
    !/[ ~^:?*[\\]/.test(s) &&
    !hasControl(s) &&
    !s.includes('..') &&
    !s.includes('@{') &&
    s.split('/').every((p) => p !== '' && !p.startsWith('.') && !p.endsWith('.lock'))
  )
}

/**
 * Validates a group's configured work branch (primary repo only): must be a valid short git branch ref, distinct from
 * `baseBranch` (prevents base monopoly and `protectBase` bypass), and outside the daemon-reserved `gg/` namespace.
 * Returns a localized Chinese error key (present in `protocolEn`) or `null` when valid.
 */
export function validateWorkBranch(workBranch: string, baseBranch: string): string | null {
  if (workBranch.length > 255 || /\s/.test(workBranch) || !isGitRefName(workBranch))
    return '工作分支名格式无效'
  if (workBranch === baseBranch.trim()) return '工作分支不能与基准分支相同'
  if (workBranch === 'gg' || workBranch.startsWith('gg/')) return '工作分支不能使用保留前缀 gg/'
  return null
}
