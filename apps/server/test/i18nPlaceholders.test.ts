import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { protocolEn } from '@gonggong/protocol'
import { describe, expect, it } from 'vitest'
import { en as serverEn } from '../src/i18n/en.js'

const en = { ...protocolEn, ...serverEn }

describe('English dictionary', () => {
  it('keeps every placeholder of the Chinese source as a bare {x}', () => {
    const dropped = Object.entries(en as Record<string, string>).flatMap(([key, value]) =>
      [...new Set([...key.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))]
        .filter((p) => !value.includes(`{${p}}`))
        .map((p) => `${key} => ${value} (missing {${p}})`),
    )
    expect(dropped).toEqual([])
  })

  it('covers static Zod validation messages from request schemas', () => {
    const protoDir = join(import.meta.dirname, '../../../packages/protocol/src')
    const sources = [
      'schedules.ts',
      'web/admin.ts',
      'web/groups.ts',
      'secrets.ts',
      'plugins.ts',
      'artifact-states.ts',
      'artifact-manifest.ts',
    ]
    const missing: string[] = []
    for (const rel of sources) {
      const text = readFileSync(join(protoDir, rel), 'utf8')
      for (const m of text.matchAll(
        /(?:message:[ \t]*|,[ \t]*|URL\.canParse\(u\),\s*)'([^'\n]*[\u4e00-\u9fff][^'\n]*)'/g,
      )) {
        const msg = m[1] ?? ''
        if (!(msg in en)) missing.push(`${rel}: ${msg}`)
      }
    }
    for (const msg of ['文件不能超过 200 KB', 'tokens.css 只能包含令牌声明、注释和 .t-* 文字样式']) {
      if (!(msg in en)) missing.push(`artifacts.ts: ${msg}`)
    }
    expect(missing).toEqual([])
  })

  it('has no CJK characters in any English translation', () => {
    const leaks = Object.entries(en as Record<string, string>).filter(([, value]) => /[一-鿿]/.test(value))
    expect(leaks).toEqual([])
  })

  it('uses adopted terminology and copy for Slice E keys', () => {
    const dict = en as Record<string, string>
    expect(dict['这个 Bot 暂不支持创作作品，请从列表里选择可用的 Bot']).toBe(
      "This Bot can't create works yet; choose an available Bot from the list",
    )
    expect(dict.缺少电脑登录凭据).toBe('Missing computer credentials')
    expect(dict['电脑登录已失效，请重新绑定']).toBe('Computer sign-in expired; bind again')
    expect(dict.这台电脑不能上传这个网页).toBe('This computer may not upload this site')
    expect(dict.私聊不能关联飞书群).toBe("A direct chat can't be linked to a Feishu chat")
    expect(dict['基准 Bot 使用本机目录，不能作为基准']).toBe(
      'The base Bot uses a local folder and cannot be the base',
    )
    expect(dict.冲突不存在或已处理).toBe('The conflict does not exist or was already resolved')
  })

  it('covers Slice 4 UX, terminology, validation, and dead-export removals', async () => {
    const dict = en as Record<string, string>
    expect(dict.参考网站地址格式不正确).toBe('Enter a valid reference website URL')
    expect(dict.打开控制台).toBe('Open console')
    expect(dict.当前群或私聊不支持共享工作树缓存).toBe(
      'This chat or direct chat does not support shared worktree caches',
    )
    expect(dict.不能从共工托管工作区或独立工作区目录再派生独立工作区).toBe(
      'Cannot derive an isolated workspace from a managed or isolated workspace directory',
    )
    expect(dict['{bot} 当前正在运行或收尾，等运行结束后再切换工作区']).toBe(
      '{bot} is running or finalizing; wait for it to finish before switching workspaces',
    )
    expect(dict['每个 Bot 最多 {n} 条记忆条目']).toBe('Each Bot can have up to {n} memory entries')
    expect(dict['只有 Bot 主人可以管理 Bot 的内置能力']).toBe(
      'Only the Bot owner can manage built-in Bot capabilities',
    )
    expect(dict['只有 Bot 主人可以管理 Bot 的工具配置']).toBe(
      'Only the Bot owner can manage Bot tool settings',
    )
    expect(dict.作品空间).toBe('Works space')
    expect(dict.未命名作品).toBe('Untitled work')
    expect(dict.未命名幻灯片).toBe('Untitled slides')
    expect(dict.自动选择).toBe('Auto')
    expect(dict.我的设计).toBe('My design')
    expect(dict.只有作品所有者或文档管理员能修改可见范围).toBe(
      'Only the work owner or a doc admin can change visibility',
    )
    expect(dict.只有作品所有者或文档管理员能设置权限).toBe(
      'Only the work owner or a doc admin can manage permissions',
    )
    expect(dict.只有作品所有者或文档管理员能转让所有权).toBe(
      'Only the work owner or a doc admin can transfer ownership',
    )
    expect(dict.只有作品所有者或文档管理员能管理公开链接).toBe(
      'Only the work owner or a doc admin can manage the public link',
    )
    expect(dict.只有作品所有者或文档管理员能关闭公开链接).toBe(
      'Only the work owner or a doc admin can turn off the public link',
    )
    expect(dict.只有作品所有者或文档管理员能更改关联群).toBe(
      'Only the work owner or a doc admin can change the linked chat',
    )

    const usageQuery = (await import('../src/modules/usage/query.js')) as Record<string, unknown>
    expect(usageQuery.costUsdExpr).toBeUndefined()
    expect(usageQuery.hasCostExpr).toBeUndefined()
  })
})
