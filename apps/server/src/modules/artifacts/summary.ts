import type { ArtifactEditOp, GgArtifactManifest } from '@gonggong/protocol'
import { screenIdOf } from './files.js'

function screenName(manifest: GgArtifactManifest | null, fileOrId: string) {
  const id = fileOrId.startsWith('screens/') ? (screenIdOf(fileOrId) ?? fileOrId) : fileOrId
  const title = manifest?.screens.find((s) => s.id === id)?.title
  return title ? `「${title}」` : ''
}

function opLabel(op: ArtifactEditOp, manifest: GgArtifactManifest | null): string {
  switch (op.kind) {
    case 'text':
      return `修改${screenName(manifest, op.file)}文字`
    case 'style':
      return `调整${screenName(manifest, op.file)}样式`
    case 'attr':
      if (op.name === 'data-gg-link' || op.name === 'data-gg-transition')
        return `设置${screenName(manifest, op.file)}页面跳转`
      if (op.name === 'src' || op.name === 'alt') return `修改${screenName(manifest, op.file)}图片`
      return `调整${screenName(manifest, op.file)}属性`
    case 'delete':
      return `删除${screenName(manifest, op.file)}元素`
    case 'hotspot':
      return `添加${screenName(manifest, op.file)}跳转热区`
    case 'asset':
      return `替换${screenName(manifest, op.file)}图片`
    case 'token':
      return '修改设计系统样式'
    case 'design-system':
      return '切换设计系统'
    case 'file':
      if (op.path === 'DESIGN.md') return '更新设计规范'
      if (op.path === 'tokens.css') return '更新样式变量'
      if (op.path.startsWith('rules/')) return '更新页面规则'
      if (op.path.startsWith('docs/')) return '更新页面文档'
      return '更新文件内容'
    case 'manifest':
      if (op.op === 'rename') return `重命名页面为「${op.title ?? ''}」`
      if (op.op === 'duplicate') return `复制页面${screenName(manifest, op.screenId)}`
      if (op.op === 'delete') return `删除页面${screenName(manifest, op.screenId)}`
      return `调整页面顺序`
    case 'pages':
      return '调整页面分组与顺序'
    case 'screen-move':
      return `移动页面${screenName(manifest, op.screenId)}位置`
    case 'ref':
      return `添加参考「${op.title}」`
    case 'ref-rename':
      return `重命名参考为「${op.title}」`
    case 'ref-move':
      return '移动参考素材位置'
    case 'ref-delete':
      return '删除参考素材'
    case 'link':
      return `添加链接「${op.title}」`
    case 'link-update':
      return '更新链接设置'
    case 'link-move':
      return '移动链接位置'
    case 'link-delete':
      return '删除链接'
  }
}

/** Generates a concise, plain-language summary for one batch of direct prototype edits. */
export function summarizeEditOps(
  ops: readonly ArtifactEditOp[],
  manifest: GgArtifactManifest | null,
): string {
  const unique: string[] = []
  for (const op of ops) {
    const label = opLabel(op, manifest)
    if (!unique.includes(label)) unique.push(label)
  }
  if (!unique.length) return '编辑画布'
  if (unique.length <= 2) return unique.join('、')
  return `${unique[0]} 等 ${unique.length} 项改动`
}
