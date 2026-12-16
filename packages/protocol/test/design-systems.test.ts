import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ArtifactDesignSystemReq,
  AUTO_DESIGN_SYSTEM,
  CreateDesignSystemReq,
  compileDesignMdTokens,
  designMdDescription,
  NewWorkReq,
  teamDesignSystemId,
  teamDesignSystemKey,
  UpdateDesignSystemReq,
} from '../src/index.js'

const LUKE_MD = readFileSync(
  join(
    import.meta.dirname,
    '../../../apps/server/plugins/official/web-prototype/skills/web-prototype/design-systems/luke-plus/DESIGN.md',
  ),
  'utf8',
)

describe('team design systems protocol', () => {
  it('keys team design systems apart from group, preset and auto keys', () => {
    expect(teamDesignSystemKey('ds-1')).toBe('team:ds-1')
    expect(teamDesignSystemId('team:ds-1')).toBe('ds-1')
    expect(teamDesignSystemId('group:ds-1')).toBeNull()
    expect(teamDesignSystemId('luke-plus')).toBeNull()
    expect(teamDesignSystemId(AUTO_DESIGN_SYSTEM)).toBeNull()
    expect(teamDesignSystemId(null)).toBeNull()
  })

  it('extracts front matter description from DESIGN.md', () => {
    expect(designMdDescription(LUKE_MD)).toContain('麓湖生活方式小程序的视觉规范')
    expect(designMdDescription('# No front matter')).toBe('')
  })

  it('compiles tokens.css from DESIGN.md YAML front matter matching the kit spec', () => {
    const css = compileDesignMdTokens(LUKE_MD)
    expect(css).not.toBeNull()
    expect(css).toContain('/* 麓客+ 小程序（探索生活）')
    expect(css).toContain('--color-primary: #155332;')
    expect(css).toContain('--color-scrim: rgba(0, 0, 0, 0.55);')
    expect(css).toContain('--rounded-sm: 8px;')
    expect(css).toContain('--space-gutter: 13px;')
    expect(css).toContain('--font-sans: "PingFang SC"')
    expect(css).toContain('--text-headline-sm-size: 16px;')
    expect(css).toContain('--text-headline-sm-weight: 600;')
    expect(css).toContain('--text-headline-sm-leading: 22px;')
    expect(css).toContain('.t-headline-sm { font-family: var(--font-sans);')
  })

  it('returns null for DESIGN.md without token front matter and strips unsafe CSS values', () => {
    expect(compileDesignMdTokens('# Just prose\n\nNo front matter.')).toBeNull()
    const unsafe = [
      '---',
      'name: Test',
      'colors:',
      '  primary: "#155332"',
      '  bad: "url(https://evil.example/x.png)"',
      '  inject: "#fff; } body { display: none"',
      '---',
    ].join('\n')
    const css = compileDesignMdTokens(unsafe)
    expect(css).toContain('--color-primary: #155332;')
    expect(css).not.toContain('url(')
    expect(css).not.toContain('--color-bad')
    expect(css).not.toContain('--color-inject')
  })

  it('validates create/update design system and artifact/work designSystemId requests', () => {
    expect(CreateDesignSystemReq.safeParse({ designMd: '# Brand' }).success).toBe(true)
    expect(CreateDesignSystemReq.safeParse({ url: 'https://example.com' }).success).toBe(true)
    expect(CreateDesignSystemReq.safeParse({ repo: 'org/repo' }).success).toBe(true)
    expect(
      CreateDesignSystemReq.safeParse({ title: 'My DS', tokensCss: ':root { --color-primary: #000; }' })
        .success,
    ).toBe(true)
    expect(CreateDesignSystemReq.safeParse({}).success).toBe(false)

    expect(UpdateDesignSystemReq.safeParse({ title: 'Updated' }).success).toBe(true)
    expect(UpdateDesignSystemReq.safeParse({ title: '' }).success).toBe(false)

    const badCreateUrl = CreateDesignSystemReq.safeParse({ url: 'not-a-url' })
    expect(badCreateUrl.success).toBe(false)
    if (!badCreateUrl.success) expect(badCreateUrl.error.issues[0]?.message).toBe('参考网站地址格式不正确')

    const badUpdateUrl = UpdateDesignSystemReq.safeParse({ url: 'not-a-url' })
    expect(badUpdateUrl.success).toBe(false)
    if (!badUpdateUrl.success) expect(badUpdateUrl.error.issues[0]?.message).toBe('参考网站地址格式不正确')

    expect(NewWorkReq.parse({ botId: 'b1', designSystemId: 'luke-plus' }).designSystemId).toBe('luke-plus')
    expect(NewWorkReq.parse({ botId: 'b1', designSystemId: 'team:abc' }).designSystemId).toBe('team:abc')
    expect(ArtifactDesignSystemReq.parse({ designSystemId: null }).designSystemId).toBeNull()
    expect(ArtifactDesignSystemReq.parse({ designSystemId: 'warm-paper' }).designSystemId).toBe('warm-paper')
  })
})
