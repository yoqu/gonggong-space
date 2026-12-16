import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  agentConfigLabel,
  createTranslator,
  effortName,
  protocolEn,
  resolveLocale,
  SYSTEM_PARAM_VIEW,
} from '../src/index.js'

describe('i18n', () => {
  it('resolves locale tags, defaulting to Chinese', () => {
    expect(resolveLocale(undefined)).toBe('zh')
    expect(resolveLocale('')).toBe('zh')
    expect(resolveLocale('C.UTF-8')).toBe('zh')
    expect(resolveLocale('zh-CN,zh;q=0.9,en;q=0.8')).toBe('zh')
    expect(resolveLocale('en-US,en;q=0.9')).toBe('en')
    expect(resolveLocale('ja-JP')).toBe('en')
  })

  it('translates with params, plurals and nested texts', () => {
    const en = {
      '共 {n} 条': '{n} {n:item|items}',
      '{user} 将档位设为「{tier}」': '{user} set the tier to "{tier}"',
      只读: 'Read-only',
    }
    const t = createTranslator('en', en)
    expect(t('共 {n} 条', { n: 1 })).toBe('1 item')
    expect(t('共 {n} 条', { n: 3 })).toBe('3 items')
    expect(t('{user} 将档位设为「{tier}」', { user: 'Ann', tier: { key: '只读' } })).toBe(
      'Ann set the tier to "Read-only"',
    )
    const zh = createTranslator('zh', en)
    expect(zh('{user} 将档位设为「{tier}」', { user: 'Ann', tier: { key: '只读' } })).toBe(
      'Ann 将档位设为「只读」',
    )
    expect(t.text({ key: '未收录' })).toBe('未收录')
  })

  it('tells apart identical sources by a context suffix', () => {
    const en = { 关闭: 'Close', '关闭#off': 'Off' }
    expect(createTranslator('en', en)('关闭#off')).toBe('Off')
    expect(createTranslator('zh', en)('关闭#off')).toBe('关闭')
    expect(createTranslator('en', {}).text({ key: '关闭#off' })).toBe('关闭')
  })

  it('labels the agent config in the reader language, keeping model and unknown effort names', () => {
    const t = createTranslator('en', protocolEn)
    const tr = (key: string) => t.text({ key })
    const catalog = { current: null, models: [{ value: 'opus', name: 'Opus' }] } as never
    expect(agentConfigLabel(null, null, 'medium', tr)).toBe('Default model · Medium')
    expect(agentConfigLabel(catalog, 'opus', 'xhigh', tr)).toBe('Opus · Extra high')
    expect(agentConfigLabel(null, 'gpt-5', 'turbo', tr)).toBe('gpt-5 · turbo')
    expect(agentConfigLabel(null, null, 'none')).toBe('默认模型 · 关闭')
    expect(
      ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
        .map(effortName)
        .filter((k) => !(k in protocolEn)),
    ).toEqual([])
  })

  it('has English for every system parameter label and unit', () => {
    const keys = SYSTEM_PARAM_VIEW.flatMap((v) => [v.label, v.unit]).filter((k) => !/^[\x20-\x7e]+$/.test(k))
    expect(keys.filter((k) => !(k in protocolEn))).toEqual([])
  })

  it('has English for every sync failure reason the daemon sends as a template', () => {
    const root = join(import.meta.dirname, '../../../crates/gonggong/src')
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
      (f) => f.endsWith('.rs') && f !== 'i18n.rs',
    )
    const keys = files.flatMap((f) =>
      [...readFileSync(join(root, f), 'utf8').matchAll(/\breason!\(\s*"((?:[^"\\]|\\.)*)"/g)].map(
        (m) => m[1] ?? '',
      ),
    )
    expect(keys).toContain('疑似密钥文件 {path}，未被 git 跟踪，请加入 .gitignore 或移出工作区')
    expect(keys.filter((k) => !(k in protocolEn))).toEqual([])
    const t = createTranslator('en', protocolEn)
    expect(t.text({ key: '{path} 是符号链接，不能同步', params: { path: 'a' } })).toBe(
      "a is a symbolic link and can't be synced",
    )
  })

  it('includes CJK-spaced bot capability, /cd busy, and webhook busy keys in protocolEn', () => {
    const dict = protocolEn as Record<string, string>
    expect(dict['该 Bot 尚未绑定运行电脑']).toBe('This Bot is not bound to a computer yet')
    expect(dict['该插件暂不支持此 Bot 使用的引擎']).toBe("This plugin does not support this Bot's engine")
    expect(dict['{bot} 当前正在运行或收尾，等运行结束后再执行 /cd']).toBe(
      '{bot} is running or finalizing; wait for it to finish before running /cd',
    )
    expect(dict['上次排查尚未结束，本次不触发 Bot。']).toBe(
      'The previous run has not finished yet, so the Bot was not triggered this time.',
    )
  })
})
