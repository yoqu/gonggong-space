import { describe, expect, it } from 'vitest'
import en from '../src/features/artifacts/en'

// The canvas calls a prototype's HTML files 页面 / page everywhere (rail, inspector, ⌘K, export, delete…).
describe('canvas wording', () => {
  it('never calls a page 屏幕 / 屏 / screen', () => {
    const zh = Object.keys(en).filter((k) => /屏/.test(k.replace(/全屏|截屏|录屏/g, '')))
    const ens = Object.values(en).filter((v) =>
      /\bscreens?\b/i.test(v.replace(/full ?screen|\{[^}]*\}/gi, '')),
    )
    expect(zh).toEqual([])
    expect(ens).toEqual([])
  })

  it('names the AI edit button after the current page', () => {
    expect(Object.keys(en)).toContain('AI 改当前页面')
    expect(Object.keys(en)).not.toContain('AI 改这页')
  })
})
