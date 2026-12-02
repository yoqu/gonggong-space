import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import { GIT_LOG_FORMAT, parseGitLog, type VersionInfo } from './src/features/updates/notes.ts'

// Same certificate as the server: LAN daemons can bind to this origin, and Secure cookies need https.
const { GONGGONG_TLS_CERT: cert, GONGGONG_TLS_KEY: key } = process.env
const https = cert && key ? { cert: readFileSync(cert), key: readFileSync(key) } : undefined
const server = process.env.GONGGONG_SERVER ?? `${https ? 'https' : 'http'}://127.0.0.1:8787`

const git = (...args: string[]) => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    // Docker builds have no .git: the build time stands in for the commit and there are no notes.
    return ''
  }
}

/** Builds name their commit; pages poll /version.json to learn a newer one is deployed. */
function buildInfo(): Plugin {
  const head = git('log', '-1', '--format=%H%x1f%cI')
  const [id, at] = head ? head.split('\x1f') : []
  const now = new Date().toISOString()
  const info: VersionInfo = { id: id || `build-${now}`, at: at || now }
  return {
    name: 'gg-build-info',
    apply: 'build',
    config: () => ({ define: { __GG_BUILD__: JSON.stringify(info) } }),
    generateBundle() {
      const notes = parseGitLog(git('log', '-400', `--format=${GIT_LOG_FORMAT}`))
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(info) })
      this.emitFile({ type: 'asset', fileName: 'release-notes.json', source: JSON.stringify(notes) })
    },
  }
}

export default defineConfig({
  plugins: [react(), buildInfo()],
  build: {
    rolldownOptions: {
      output: {
        // One chunk for the first load; otherwise each module it shares with a lazy chunk gets its own.
        codeSplitting: { groups: [{ name: 'app', tags: ['$initial'] }] },
      },
    },
  },
  server: {
    host: process.env.WEB_HOST ?? '127.0.0.1',
    port: Number(process.env.WEB_PORT ?? 5173),
    https,
    // The upstream is our own loopback server with a self-signed certificate.
    proxy: {
      '/api': { target: server, secure: false },
      '/ws': { target: server, ws: true, secure: false },
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: ['./test/setup.ts'],
    // Most tests render the whole app and await several steps, each allowed the 5s asyncUtilTimeout from setup.ts;
    // with the default 5s test timeout, one slow step under parallel load kills the test before the query can report.
    testTimeout: 15_000,
  },
})
