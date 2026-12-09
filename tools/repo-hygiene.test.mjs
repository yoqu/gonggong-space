import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function walk(dir, filter) {
  const out = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.vitepress' || entry.name === 'dist') continue
      out.push(...walk(full, filter))
    } else if (!filter || filter(full)) {
      out.push(full)
    }
  }
  return out.sort()
}

test('all Drizzle pgTable definitions live exclusively in apps/server/src/db/schema.ts', () => {
  const offenders = []
  for (const file of walk(join(ROOT, 'apps/server/src'), (f) => f.endsWith('.ts'))) {
    const rel = relative(ROOT, file)
    if (rel === 'apps/server/src/db/schema.ts') continue
    if (/\bpgTable\s*\(/.test(readFileSync(file, 'utf8'))) offenders.push(rel)
  }
  assert.deepEqual(
    offenders,
    [],
    `Move pgTable(...) definitions into apps/server/src/db/schema.ts: ${offenders.join(', ')}`,
  )
})

test('Drizzle migrations have unique monotonic sequence prefixes and match meta/_journal.json', () => {
  const dir = join(ROOT, 'apps/server/drizzle')
  const sqlTags = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => f.slice(0, -4))
    .sort()

  const prefixes = new Map()
  const duplicates = []
  for (const tag of sqlTags) {
    const m = /^(\d{4})_/.exec(tag)
    assert.ok(m, `Migration filename must start with 4 digits: ${tag}.sql`)
    const num = m[1]
    if (prefixes.has(num)) duplicates.push(`${prefixes.get(num)} vs ${tag}`)
    prefixes.set(num, tag)
  }
  assert.deepEqual(
    duplicates,
    [],
    `Drizzle migration sequence conflict (merge schema.ts and regenerate): ${duplicates.join('; ')}`,
  )

  const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8'))
  const journalTags = journal.entries.map((e) => e.tag)
  assert.deepEqual(
    [...journalTags].sort(),
    sqlTags,
    'apps/server/drizzle/*.sql and meta/_journal.json entries must match 1-to-1',
  )
})

test('server tests isolate databases via test/support/db.ts rather than opening raw connections', () => {
  // backup.test.ts exercises scripts/backup.sh and restore.sh against a real pg_dump/psql database.
  const ALLOWED = new Set(['apps/server/test/backup.test.ts'])
  const offenders = []
  for (const file of walk(join(ROOT, 'apps/server/test'), (f) => f.endsWith('.test.ts'))) {
    const rel = relative(ROOT, file)
    if (ALLOWED.has(rel)) continue
    const text = readFileSync(file, 'utf8')
    if (/\bnew\s+Pool\s*\(|\bpostgres\s*\(|\bdrizzle\s*\(/.test(text)) offenders.push(rel)
  }
  assert.deepEqual(
    offenders,
    [],
    `Use createTestDb() / createTestApp() from apps/server/test/support/ instead of raw DB clients: ${offenders.join(', ')}`,
  )
})

test('daemon integration tests live in crates/gonggong/tests/it/ unless explicitly process-isolated', () => {
  // Standalone binaries compile and link separately; only tests mutating process-wide state (PATH, env, locale,
  // global tracing subscriber) or paused-clock global HTTP timeouts belong outside tests/it/.
  const STANDALONE_ALLOWLIST = new Set([
    'artifact_screens.rs',
    'git_calls.rs',
    'html_render.rs',
    'i18n.rs',
    'nofile.rs',
    'provider_logs.rs',
    'snapshot.rs',
    'terminal.rs',
    'terminal_acceptance.rs',
    'tls.rs',
    'workspace_cancel.rs',
    'workspace_submodules.rs',
  ])
  const dir = join(ROOT, 'crates/gonggong/tests')
  const extra = readdirSync(dir)
    .filter((f) => f.endsWith('.rs') && !STANDALONE_ALLOWLIST.has(f))
    .sort()
  assert.deepEqual(
    extra,
    [],
    `Put new daemon integration tests under crates/gonggong/tests/it/ (shared test binary) instead of crates/gonggong/tests/: ${extra.join(', ')}`,
  )
})

test('CLAUDE.md delegates to @AGENTS.md without duplicating instructions', () => {
  const rootClaude = readFileSync(join(ROOT, 'CLAUDE.md'), 'utf8')
  assert.match(rootClaude, /^@AGENTS\.md$/m, 'Root CLAUDE.md must import @AGENTS.md')
  assert.ok(rootClaude.split('\n').length <= 5, 'Keep root CLAUDE.md as a thin @AGENTS.md pointer')

  const agentsBytes = Buffer.byteLength(readFileSync(join(ROOT, 'AGENTS.md'), 'utf8'), 'utf8')
  assert.ok(
    agentsBytes <= 2000,
    `AGENTS.md grew to ${agentsBytes} bytes (limit 2000 B); convert enforceable rules into lints/tests instead of adding prose`,
  )

  const dupes = []
  for (const file of walk(join(ROOT, 'videos'), (f) => f.endsWith('/CLAUDE.md'))) {
    const sibling = join(dirname(file), 'AGENTS.md')
    if (existsSync(sibling) && readFileSync(file, 'utf8') === readFileSync(sibling, 'utf8')) {
      dupes.push(relative(ROOT, file))
    }
  }
  assert.deepEqual(
    dupes,
    [],
    `Replace duplicate CLAUDE.md files with @AGENTS.md pointers: ${dupes.join(', ')}`,
  )
})

test('website/ and website/en/ stay mirrored with valid screenshots, clean links, and no internal dev jargon', () => {
  const site = join(ROOT, 'website')
  if (!existsSync(site)) return
  const SKIP = new Set(['WRITING.md', 'TRANSLATING.md'])
  const zh = new Set()
  const en = new Set()
  const missingShots = []
  const badLinks = []
  const jargon = []
  const JARGON_RE = /\b(?:P1|D1[0-9]|S[0-5])\b|切片|需实测|一期|二期/

  for (const file of walk(site, (f) => f.endsWith('.md'))) {
    const rel = relative(site, file)
    if (SKIP.has(rel)) continue
    const isEn = rel.startsWith('en/')
    if (isEn) en.add(rel.slice(3))
    else zh.add(rel)

    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/\(\/screenshots\/([^)\s]+)\)/g)) {
      const shot = m[1]
      if (!existsSync(join(site, 'public/screenshots', shot))) {
        missingShots.push(`${rel}: /screenshots/${shot}`)
      }
    }
    for (const m of text.matchAll(/\]\((\/[^)\s]+)\)/g)) {
      const href = m[1]
      if (/\.md(?:$|[?#])/.test(href)) badLinks.push(`${rel}: ${href} (drop .md)`)
      if (
        isEn &&
        !href.startsWith('/en/') &&
        !href.startsWith('/screenshots/') &&
        !href.startsWith('/images/')
      ) {
        badLinks.push(`${rel}: ${href} (missing /en prefix)`)
      }
    }
    const stripped = text.replace(/```[\s\S]*?```/g, '')
    for (const [idx, line] of stripped.split('\n').entries()) {
      if (JARGON_RE.test(line)) jargon.push(`${rel}:${idx + 1}: ${line.trim().slice(0, 80)}`)
    }
  }

  assert.deepEqual([...zh].filter((p) => !en.has(p)).sort(), [], 'Pages missing in website/en/')
  assert.deepEqual([...en].filter((p) => !zh.has(p)).sort(), [], 'Orphan pages in website/en/')
  assert.deepEqual(missingShots, [], 'Broken /screenshots/ paths in website/')
  assert.deepEqual(badLinks, [], 'Invalid internal links in website/')
  assert.deepEqual(jargon, [], 'Internal dev jargon leaked into user-facing website/ docs')
})

test('docs/README.md (when present) has no broken paths and indexes every docs/domains/*.md file', () => {
  const readmePath = join(ROOT, 'docs/README.md')
  if (!existsSync(readmePath)) return
  const text = readFileSync(readmePath, 'utf8')
  const broken = []
  for (const m of text.matchAll(/`([^`]+)`/g)) {
    const token = m[1]
    if (!token.includes('/') || /[*<> ]/.test(token)) continue
    if (!token.startsWith('docs/') && !token.startsWith('scripts/') && !token.startsWith('apps/')) continue
    const target = join(ROOT, token.replace(/\/$/, ''))
    if (!existsSync(target)) broken.push(token)
  }
  assert.deepEqual(broken, [], `Broken paths in docs/README.md: ${broken.join(', ')}`)

  const domainsDir = join(ROOT, 'docs/domains')
  if (existsSync(domainsDir)) {
    const unindexed = readdirSync(domainsDir)
      .filter((f) => f.endsWith('.md') && statSync(join(domainsDir, f)).isFile())
      .map((f) => `docs/domains/${f}`)
      .filter((p) => !text.includes(p))
      .sort()
    assert.deepEqual(unindexed, [], `Unindexed docs/domains/*.md in docs/README.md: ${unindexed.join(', ')}`)
  }
})
