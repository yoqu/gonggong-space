import { describe, expect, it } from 'vitest'
import { ACTION_LABEL } from '../src/features/git/notify'

describe('git action names', () => {
  it('name an operation in its notices and approvals as its menu item does', () => {
    // The commit menu's 「从该版本取回文件…」 and its confirmation 「要从该版本取回文件吗？」.
    expect(ACTION_LABEL.restore).toBe('从该版本取回文件')
  })
})
