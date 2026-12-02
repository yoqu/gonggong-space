import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { LazyMotion, MotionConfig } from 'motion/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GIT_LOG_FORMAT, notesSince, parseGitLog, type ReleaseNote } from '../src/features/updates/notes'
import { UpdateCards } from '../src/features/updates/UpdateCards'
import { createUpdateWatch, IDLE_MS, pageQuiet, showChanges, useUpdates } from '../src/features/updates/watch'
import motionFeatures from '../src/lib/motionFeatures'
import { useUnsavedWarn } from '../src/lib/unsaved'

const rec = (sha: string, at: string, subject: string, trailer = '') =>
  `\n${sha}\x1f${at}\x1f${subject}\x1f${trailer}\0`

describe('release notes', () => {
  it('reads the format the build asks git for', () => {
    expect(GIT_LOG_FORMAT).toContain('trailers:key=Release-Note')
  })

  it('keeps user-facing feat/fix commits, cut at the em dash, with Release-Note overrides', () => {
    const log =
      rec('a1', '2026-12-02T10:00:00+08:00', 'feat(home): 主页舞台——细节很多') +
      rec('a2', '2026-12-02T09:00:00+08:00', 'fix(daemon): 只改守护进程') +
      rec('a3', '2026-12-02T08:00:00+08:00', 'fix(daemon,chat): 一半在页面') +
      rec('a4', '2026-12-02T07:00:00+08:00', 'docs(plan): 方案') +
      rec('a5', '2026-12-02T06:00:00+08:00', 'fix: 写得不好的标题', '上传大文件不再卡住\n') +
      rec('a6', '2026-12-02T05:00:00+08:00', 'feat(chat): 内部重构', 'none\n') +
      rec('a7', '2026-12-02T04:00:00+08:00', 'fix(desktop): 桌面端', '桌面端也能用\n') +
      rec('a8', '2026-12-02T03:00:00+08:00', 'perf(runs): 运行卡更快')
    expect(parseGitLog(log).map((n) => [n.sha, n.kind, n.text])).toEqual([
      ['a1', 'feat', '主页舞台'],
      ['a3', 'fix', '一半在页面'],
      ['a5', 'fix', '上传大文件不再卡住'],
      ['a7', 'fix', '桌面端也能用'],
      ['a8', 'fix', '运行卡更快'],
    ])
  })

  it('lists every skipped deploy up to the running build, features first', () => {
    const notes: ReleaseNote[] = [
      { sha: 'n', at: '2026-12-03T00:00:00Z', kind: 'feat', text: '下一版' },
      { sha: 'c', at: '2026-12-02T03:00:00Z', kind: 'fix', text: '修 C' },
      { sha: 'b', at: '2026-12-02T02:00:00Z', kind: 'feat', text: '功能 B' },
      { sha: 'a', at: '2026-12-02T01:00:00Z', kind: 'feat', text: '旧的' },
    ]
    const prev = { id: 'pa', at: '2026-12-02T01:00:00Z' }
    const current = { id: 'pc', at: '2026-12-02T03:00:00Z' }
    expect(notesSince(notes, prev, current).map((n) => n.sha)).toEqual(['b', 'c'])
  })
})

describe('update watch', () => {
  const current = { id: 'v1', at: '2026-12-02T00:00:00Z' }
  const next = { id: 'v2', at: '2026-12-02T01:00:00Z' }

  it('does nothing while the deployed build is the running one, or the check fails', async () => {
    const reload = vi.fn(() => true)
    const onPending = vi.fn()
    let deployed: Promise<typeof current> = Promise.resolve(current)
    const w = createUpdateWatch({
      current,
      fetchVersion: () => deployed,
      quiet: () => true,
      reload,
      onPending,
    })
    expect(await w.check()).toBe(false)
    deployed = Promise.reject(new Error('offline'))
    expect(await w.check()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
    expect(onPending).not.toHaveBeenCalled()
  })

  it('reloads into a new build at once when the page is quiet', async () => {
    const reload = vi.fn(() => true)
    const w = createUpdateWatch({
      current,
      fetchVersion: async () => next,
      quiet: () => true,
      reload,
      onPending: () => {},
    })
    expect(await w.check()).toBe(true)
    await w.check()
    w.settle()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledWith(next)
  })

  it('waits for the person to go quiet, telling the page once', async () => {
    let quiet = false
    const reload = vi.fn(() => true)
    const onPending = vi.fn()
    const w = createUpdateWatch({
      current,
      fetchVersion: async () => next,
      quiet: () => quiet,
      reload,
      onPending,
    })
    await w.check()
    await w.check()
    w.settle()
    expect(onPending).toHaveBeenCalledTimes(1)
    expect(reload).not.toHaveBeenCalled()
    quiet = true
    w.settle()
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('pageQuiet', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })
  const now = 1_000_000

  it('waits until the person has been idle', () => {
    expect(pageQuiet(now - IDLE_MS + 1, now)).toBe(false)
    expect(pageQuiet(now - IDLE_MS, now)).toBe(true)
  })

  it('never interrupts typing, an open modal or unsaved changes', () => {
    const idle = now - IDLE_MS
    const input = document.createElement('textarea')
    document.body.append(input)
    input.focus()
    expect(pageQuiet(idle, now)).toBe(true)
    input.value = '写到一半'
    expect(pageQuiet(idle, now)).toBe(false)
    input.blur()
    expect(pageQuiet(idle, now)).toBe(true)

    document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true"></div>')
    expect(pageQuiet(idle, now)).toBe(false)
    document.body.innerHTML = ''

    const { rerender, unmount } = renderHook(({ dirty }) => useUnsavedWarn(dirty), {
      initialProps: { dirty: true },
    })
    expect(pageQuiet(idle, now)).toBe(false)
    rerender({ dirty: false })
    expect(pageQuiet(idle, now)).toBe(true)
    unmount()
  })
})

describe('what changed', () => {
  afterEach(() => {
    localStorage.removeItem('gg.build')
    useUpdates.setState({ pending: null, notes: null, hidePending: false })
  })
  const prev = { id: 'v1', at: '2026-12-02T00:00:00Z' }
  const current = { id: 'v2', at: '2026-12-02T02:00:00Z' }
  const notes: ReleaseNote[] = [
    { sha: 'f', at: '2026-12-02T01:30:00Z', kind: 'fix', text: '上传不再卡住' },
    { sha: 'e', at: '2026-12-02T01:00:00Z', kind: 'feat', text: '网页上线后自动刷新' },
  ]

  it('says nothing on the first visit or the same build', async () => {
    const load = vi.fn(async () => notes)
    await showChanges(current, load)
    await showChanges(current, load)
    expect(load).not.toHaveBeenCalled()
    expect(useUpdates.getState().notes).toBeNull()
  })

  it('lists what shipped since the build this browser ran before', async () => {
    localStorage.setItem('gg.build', JSON.stringify(prev))
    await showChanges(current, async () => notes)
    expect(useUpdates.getState().notes?.map((n) => n.sha)).toEqual(['e', 'f'])
    expect(JSON.parse(localStorage.getItem('gg.build') ?? '')).toEqual(current)
  })

  it('shows the cards and lets them be dismissed', async () => {
    const many = Array.from(
      { length: 6 },
      (_, i): ReleaseNote => ({
        sha: `s${i}`,
        at: current.at,
        kind: 'feat',
        text: `功能 ${i}`,
      }),
    )
    render(
      <MotionConfig reducedMotion="always">
        <LazyMotion features={motionFeatures} strict>
          <UpdateCards />
        </LazyMotion>
      </MotionConfig>,
    )
    act(() => useUpdates.setState({ pending: current, notes: many }))
    expect(await screen.findByText('共工有新版本')).toBeTruthy()
    expect(screen.getByRole('button', { name: '刷新' })).toBeTruthy()
    expect(screen.getByText('共工已更新')).toBeTruthy()
    expect(screen.queryByText('功能 5')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '全部 6 项' }))
    expect(await screen.findByText('功能 5')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: '关闭' })[0]!)
    expect(useUpdates.getState().hidePending).toBe(true)
  })
})
