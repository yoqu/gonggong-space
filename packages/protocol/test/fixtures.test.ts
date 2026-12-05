import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  AGENT_KINDS,
  AGENT_META,
  AGENT_SETTING_FIELDS,
  ArtifactManifestRes,
  ArtifactSubmitReq,
  ArtifactSubmitRes,
  DaemonBotDto,
  DaemonFeature,
  DaemonPluginRes,
  DaemonSkillRes,
  DaemonToServer,
  LinkPollRes,
  LinkRequestReq,
  LinkRequestRes,
  PROTOCOL_VERSION,
  ServerToDaemon,
  SYNC_FILE_MAX_BYTES,
  SYNC_VERSION_MAX_BYTES,
  SyncChangesRes,
  SyncMissingRes,
  TerminalClientControl,
  TerminalDaemonControl,
  TerminalHead,
  TunnelHead,
  TunnelOpen,
  TunnelReset,
} from '../src/index.js'

const dir = join(import.meta.dirname, '../fixtures')
const schemas = { d2s: DaemonToServer, s2d: ServerToDaemon }
const tunnel = { open: TunnelOpen, head: TunnelHead, reset: TunnelReset }
const terminal = {
  head: TerminalHead,
  'client-control': TerminalClientControl,
  'daemon-control': TerminalDaemonControl,
}
/** Machine-token REST bodies the daemon parses. */
const http = {
  'daemon-bots': z.array(DaemonBotDto),
  'daemon-skill': DaemonSkillRes,
  'daemon-plugin': DaemonPluginRes,
  'sync-changes': SyncChangesRes,
  'sync-missing': SyncMissingRes,
  'daemon-artifact-manifest': ArtifactManifestRes,
  'daemon-artifact-submit': ArtifactSubmitReq,
  'daemon-artifact-submitted': ArtifactSubmitRes,
  'link-request': LinkRequestReq,
  'link-requested': LinkRequestRes,
  'link-poll': LinkPollRes,
}
/** Tables the daemon keeps its own copy of: each must equal the contract's. */
const data = {
  'agent-setting-fields': AGENT_SETTING_FIELDS,
  'agent-protocols': Object.fromEntries(AGENT_KINDS.map((k) => [k, AGENT_META[k].protocols])),
}

describe('wire fixtures (shared with the Rust daemon)', () => {
  for (const file of readdirSync(dir)) {
    it(file, () => {
      const [dirn, kind, ...rest] = file.split('.')
      const raw = JSON.parse(readFileSync(join(dir, file), 'utf8'))
      if (dirn === 'data') {
        expect(raw).toEqual(JSON.parse(JSON.stringify(data[kind as keyof typeof data])))
        return
      }
      if (dirn === 'tunnel' || dirn === 'http' || dirn === 'terminal') {
        const schema =
          dirn === 'tunnel'
            ? tunnel[kind as keyof typeof tunnel]
            : dirn === 'terminal'
              ? terminal[kind as keyof typeof terminal]
              : http[kind as keyof typeof http]
        expect(schema.parse(raw)).toEqual(raw)
        return
      }
      const msg = schemas[dirn as keyof typeof schemas].parse(raw)
      expect([kind, ...rest].join('.').startsWith(msg.t)).toBe(true)
    })
  }

  it('covers every DaemonToServer and ServerToDaemon wire variant with a shared fixture', () => {
    const files = readdirSync(dir)
    const covered = (prefix: 'd2s.' | 's2d.') =>
      new Set(
        files
          .filter((f) => f.startsWith(prefix))
          .map((f) => (JSON.parse(readFileSync(join(dir, f), 'utf8')) as { t?: string }).t)
          .filter((t): t is string => typeof t === 'string'),
      )
    const variantTags = (union: { options: readonly { shape: { t: { value: string } } }[] }) =>
      union.options.map((o) => o.shape.t.value)

    const d2sMissing = variantTags(DaemonToServer as never).filter((t) => !covered('d2s.').has(t))
    const s2dMissing = variantTags(ServerToDaemon as never).filter((t) => !covered('s2d.').has(t))
    expect(d2sMissing, 'add packages/protocol/fixtures/d2s.<t>.json for each new d2s message').toEqual([])
    expect(s2dMissing, 'add packages/protocol/fixtures/s2d.<t>.json for each new s2d message').toEqual([])
  })

  it('keeps DaemonFeature, PROTOCOL_VERSION and sync limits aligned with the Rust daemon', () => {
    const rustProto = join(import.meta.dirname, '../../../crates/gonggong/src/protocol')
    const rsD2s = readFileSync(join(rustProto, 'd2s.rs'), 'utf8')
    const rsCommon = readFileSync(join(rustProto, 'common.rs'), 'utf8')
    const rsAgentTools = readFileSync(join(rustProto, 'agent_tools.rs'), 'utf8')

    const rsFeatures = [...rsD2s.matchAll(/pub const FEATURE_\w+:\s*&str\s*=\s*"([^"]+)"/g)]
      .map((m) => m[1] ?? '')
      .sort()
    const tsFeatures = [...DaemonFeature.options].sort()
    expect(
      tsFeatures,
      'sync DaemonFeature (TS) with FEATURE_* (crates/gonggong/src/protocol/d2s.rs)',
    ).toEqual(rsFeatures)

    const rsProtoVer = Number(rsCommon.match(/pub const PROTOCOL_VERSION:\s*u32\s*=\s*(\d+);/)?.[1])
    expect(rsProtoVer).toBe(PROTOCOL_VERSION)

    const rsFileMax = rsAgentTools.match(
      /pub const SYNC_FILE_MAX_BYTES:\s*u64\s*=\s*(\d+)\s*\*\s*1024\s*\*\s*1024;/,
    )
    const rsVerMax = rsAgentTools.match(
      /pub const SYNC_VERSION_MAX_BYTES:\s*u64\s*=\s*(\d+)\s*\*\s*1024\s*\*\s*1024;/,
    )
    expect(Number(rsFileMax?.[1]) * 1024 * 1024).toBe(SYNC_FILE_MAX_BYTES)
    expect(Number(rsVerMax?.[1]) * 1024 * 1024).toBe(SYNC_VERSION_MAX_BYTES)
  })
})
