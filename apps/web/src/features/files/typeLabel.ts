import { t } from '../../i18n'
import { type FileType, fileType } from '../../ui'

const TYPE_WORD: Record<FileType, string> = {
  pdf: t('文档'),
  word: t('文档'),
  excel: t('表格'),
  ppt: t('演示文稿'),
  archive: t('压缩包'),
  audio: t('音频'),
  image: t('图片'),
  video: t('视频'),
  md: t('文档'),
  code: t('代码'),
  text: t('文本'),
  other: t('文件#item'),
}
/** Quick Look's kind line: the extension, then what it is ("PNG 图片"). */
export function typeLabel(name: string) {
  const ext = name.includes('.') ? (name.split('.').pop() ?? '').toUpperCase() : ''
  const word = TYPE_WORD[fileType(name)]
  return ext ? `${ext} ${word}` : word
}
