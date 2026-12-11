import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ArtifactCheckoutArgs,
  ArtifactGetArgs,
  ArtifactListArgs,
  ClientReleaseNotesArgs,
  ClientReleasePublishArgs,
  daemonToolList,
  GetRunArgs,
  gonggongToolList,
  HtmlRenderArgs,
  ListMessagesArgs,
  PreviewExposeArgs,
  SendAttachmentsArgs,
  ServiceStartArgs,
} from '../src/index.js'

const read = (file: string) => JSON.parse(readFileSync(join(import.meta.dirname, '..', file), 'utf8'))

describe('gonggong tools', () => {
  it('gonggong-tools.json (read by the daemon) matches the zod definitions', () => {
    expect(read('gonggong-tools.json')).toEqual(gonggongToolList())
  })

  it('gonggong-daemon-tools.json (answered by the daemon) matches the zod definitions', () => {
    expect(read('gonggong-daemon-tools.json')).toEqual(daemonToolList())
  })

  it('keeps the HTML tools loaded and lets a page publish at its measured height', () => {
    const loaded = daemonToolList().filter((t) => '_meta' in t && t._meta?.['anthropic/alwaysLoad'])
    expect(loaded.map((t) => t.name)).toEqual(['html_preview', 'html_render'])
    expect(HtmlRenderArgs.safeParse({ html: '<p>x</p>', title: '看板' }).success).toBe(true)
  })

  it('rejects ambiguous cursors and run references', () => {
    expect(ListMessagesArgs.safeParse({ before: 3, after: 1 }).success).toBe(false)
    expect(ListMessagesArgs.safeParse({ around: 3 }).success).toBe(true)
    expect(GetRunArgs.safeParse({}).success).toBe(false)
    expect(GetRunArgs.safeParse({ message: 3, run: 'r' }).success).toBe(false)
    expect(GetRunArgs.safeParse({ run: 'r' }).success).toBe(true)
  })

  it('previews name exactly one target and a root-relative path', () => {
    expect(PreviewExposeArgs.safeParse({ title: 'a' }).success).toBe(false)
    expect(PreviewExposeArgs.safeParse({ title: 'a', port: 5173, service: 'web' }).success).toBe(false)
    expect(PreviewExposeArgs.safeParse({ title: 'a', port: 5173 }).success).toBe(true)
    expect(PreviewExposeArgs.safeParse({ title: 'a', service: 'web', path: 'x' }).success).toBe(false)
    expect(PreviewExposeArgs.safeParse({ title: 'a', service: 'web', path: '/x?y=1' }).success).toBe(true)
  })

  it('service names are short slugs', () => {
    expect(ServiceStartArgs.safeParse({ name: 'web-1', command: 'pnpm dev' }).success).toBe(true)
    expect(ServiceStartArgs.safeParse({ name: 'Web', command: 'x' }).success).toBe(false)
    expect(ServiceStartArgs.safeParse({ name: '../x', command: 'x' }).success).toBe(false)
    expect(ServiceStartArgs.safeParse({ name: 'web', command: '' }).success).toBe(false)
  })

  it('send attachments names one to ten workspace files', () => {
    expect(SendAttachmentsArgs.safeParse({ paths: ['out/shot.png'], text: '截图' }).success).toBe(true)
    expect(SendAttachmentsArgs.safeParse({ paths: [] }).success).toBe(false)
    expect(SendAttachmentsArgs.safeParse({ paths: Array(11).fill('a.mp4') }).success).toBe(false)
  })

  it('client release notes target one published version', () => {
    expect(ClientReleaseNotesArgs.safeParse({ version: '0.3.5', releaseNotes: '## 更新' }).success).toBe(true)
    expect(ClientReleaseNotesArgs.safeParse({ version: 'latest', releaseNotes: '## 更新' }).success).toBe(
      false,
    )
    expect(ClientReleaseNotesArgs.safeParse({ version: '0.3.5', releaseNotes: '  ' }).success).toBe(false)
  })

  it('client releases publish one file or a daemon-only directory', () => {
    expect(
      ClientReleasePublishArgs.safeParse({ file: 'dist/0.3.7/gonggong-0.3.7-linux-x86_64' }).success,
    ).toBe(true)
    expect(ClientReleasePublishArgs.safeParse({ dir: 'dist/0.3.7' }).success).toBe(true)
    expect(ClientReleasePublishArgs.safeParse({ dir: 'dist/0.3.7', kind: 'daemon' }).success).toBe(true)
    expect(ClientReleasePublishArgs.safeParse({ dir: 'dist/0.3.7', kind: 'desktop' }).success).toBe(false)
    expect(ClientReleasePublishArgs.safeParse({ file: 'dist/0.3.7/gg', kind: 'daemon' }).success).toBe(false)
    expect(ClientReleasePublishArgs.safeParse({}).success).toBe(false)
    expect(ClientReleasePublishArgs.safeParse({ file: 'a', dir: 'dist' }).success).toBe(false)
  })

  it('artifact read tools accept ids, /works/<id> URLs, titles and optional file reads', () => {
    expect(ArtifactListArgs.safeParse({}).success).toBe(true)
    expect(ArtifactListArgs.safeParse({ q: '评价', scope: 'group' }).success).toBe(true)
    expect(ArtifactListArgs.safeParse({ scope: 'all' }).success).toBe(false)
    expect(
      ArtifactGetArgs.safeParse({
        artifact: 'https://example.com/works/1b185a3a-6fde-4d79-a99f-ed5f179a2910',
      }).success,
    ).toBe(true)
    expect(
      ArtifactGetArgs.safeParse({ artifact: '评价小程序原型', path: 'tokens.css', offset: 0, limit: 200 })
        .success,
    ).toBe(true)
    expect(ArtifactGetArgs.safeParse({ artifact: '' }).success).toBe(false)
    expect(
      ArtifactCheckoutArgs.safeParse({
        artifact: 'https://example.com/works/1b185a3a-6fde-4d79-a99f-ed5f179a2910',
      }).success,
    ).toBe(true)
  })
})
