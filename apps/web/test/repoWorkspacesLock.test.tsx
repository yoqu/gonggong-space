import type { BotDto, GroupBotStateDto, GroupDto } from '@gonggong/protocol'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotWorkspaces } from '../src/features/repos/BotWorkspaces'
import { mockApi } from './mockApi'

afterEach(() => vi.unstubAllGlobals())

const group = {
  id: 'g1',
  mode: 'partition',
  repo: null,
  extraRepos: [{ id: 'x1', url: 'https://git.corp/pay/pay-web.git', branch: 'develop' }],
} as unknown as GroupDto
const bot = { id: 'b1', name: '小王的 Claude', machineId: 'mc1' } as BotDto
const state = {
  botId: 'b1',
  workspace: 'cd',
  path: '/Users/wl/main',
  state: 'ready',
  git: null,
  extraDirs: ['/Users/wl/sdk'],
  repoPaths: { x1: '/Users/wl/pay-web' },
} as unknown as GroupBotStateDto

describe('a bot’s workspaces', () => {
  it('sends one change at a time: the clicked one shows it is running, the others wait', async () => {
    const answers: Array<() => void> = []
    const held = () => new Promise<undefined>((r) => answers.push(() => r(undefined)))
    const calls = mockApi({
      'PUT /groups/g1/bots/b1/repos/x1': held,
      'PUT /groups/g1/bots/b1/extra-dirs': held,
      'PUT /groups/g1/bots/b1/workspace': held,
    })
    render(<BotWorkspaces group={group} bot={bot} state={state} mine online />)
    const back = screen.getByRole('button', { name: '改回自动克隆' })
    fireEvent.click(back)
    fireEvent.click(back)
    fireEvent.click(screen.getByRole('button', { name: '移除 /Users/wl/sdk' }))
    fireEvent.click(screen.getByRole('button', { name: '设为主工作区' }))
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1)
    expect(back.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('button', { name: '移除 /Users/wl/sdk' }).hasAttribute('disabled')).toBe(true)

    await act(async () => answers.shift()?.())
    expect(back.getAttribute('aria-busy')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '移除 /Users/wl/sdk' }))
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.path)).toEqual([
      '/groups/g1/bots/b1/repos/x1',
      '/groups/g1/bots/b1/extra-dirs',
    ])
  })
})
