import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FactoryStage } from '../src/features/factory/FactoryStage'
import type { FactoryModel } from '../src/features/factory/model'

const calls = vi.hoisted(() => ({ focus: [] as string[] }))
vi.mock('../src/features/factory/engine/controller', () => ({
  FactoryController: class {
    setModel() {}
    setTheme() {}
    setSelected() {}
    focus(key: string) {
      calls.focus.push(key)
    }
    dispose() {}
  },
}))

const empty: FactoryModel = { workshops: [], lounge: [], idleOverflow: 0, owners: [] }
const withGroup: FactoryModel = {
  ...empty,
  workshops: [{ id: 'g1', name: '支付重构', kind: 'group', force: false, attention: null, stations: [] }],
}

beforeEach(() => {
  calls.focus = []
})

describe('FactoryStage', () => {
  it('flies to a restored selection once its place shows up, and only once', () => {
    const props = { theme: 'light' as const, onPick: () => {}, onUnavailable: () => {}, selected: 'group:g1' }
    const view = render(<FactoryStage {...props} model={empty} />)
    expect(calls.focus).toEqual([])
    view.rerender(<FactoryStage {...props} model={withGroup} />)
    expect(calls.focus).toEqual(['group:g1'])
    view.rerender(<FactoryStage {...props} model={{ ...withGroup }} />)
    expect(calls.focus).toEqual(['group:g1'])
  })

  it('flies to a selection already on the campus at mount', () => {
    render(
      <FactoryStage
        theme="light"
        onPick={() => {}}
        onUnavailable={() => {}}
        selected="group:g1"
        model={withGroup}
      />,
    )
    expect(calls.focus).toEqual(['group:g1'])
  })
})
