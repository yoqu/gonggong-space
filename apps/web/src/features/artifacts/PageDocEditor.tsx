import { type CSSProperties, type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '../../i18n'
import { cx } from '../../lib/cx'
import { toastError } from '../../lib/errors'
import { Icon } from '../../ui'
import { RULE_COLORS } from './ruleRich'

const STYLES = [
  { cmd: 'bold', mark: <b>B</b>, name: t('加粗'), key: '⌘B' },
  { cmd: 'italic', mark: <i>I</i>, name: t('斜体'), key: '⌘I' },
  { cmd: 'underline', mark: <u>U</u>, name: t('下划线'), key: '⌘U' },
  { cmd: 'strikeThrough', mark: <s>S</s>, name: t('删除线'), key: '⌘⇧X' },
]
const COLORS = [t('红色'), t('橙色'), t('绿色'), t('蓝色'), t('紫色')]

/** The page document editor keeps rich HTML in the Markdown file, which Markdown renders as trusted document HTML. */
export function PageDocEditor({
  value,
  onChange,
  onUploadImage,
  onBlur,
  label,
  autoFocus,
}: {
  value: string
  onChange: (html: string) => void
  onUploadImage?: (file: File) => Promise<string>
  onBlur?: () => void
  label: string
  autoFocus?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const localImages = useRef(new Map<string, string>())
  const [on, setOn] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: fill the editing surface once; afterwards the DOM is the source
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.innerHTML = richHtml(value)
    if (!autoFocus) return
    el.focus()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }, [])
  useEffect(() => {
    const look = () => {
      const el = box.current
      if (!el?.contains(document.activeElement) && document.activeElement !== el) return
      setOn(Object.fromEntries(STYLES.map((s) => [s.cmd, document.queryCommandState?.(s.cmd) ?? false])))
    }
    document.addEventListener('selectionchange', look)
    return () => document.removeEventListener('selectionchange', look)
  }, [])
  useEffect(
    () => () => {
      for (const url of localImages.current.keys()) URL.revokeObjectURL(url)
    },
    [],
  )
  const sync = () => {
    if (!box.current) return
    let html = box.current.innerHTML
    for (const [local, remote] of localImages.current) html = html.split(local).join(remote)
    onChange(html)
  }
  const run = (cmd: string, arg?: string) => {
    document.execCommand('styleWithCSS', false, 'false')
    document.execCommand(cmd, false, arg)
    sync()
    setOn((cur) => ({ ...cur, [cmd]: document.queryCommandState?.(cmd) ?? false }))
  }
  const hold = (e: MouseEvent) => e.preventDefault()
  const insertImage = async (picked: File) => {
    if (!onUploadImage) return
    setBusy(true)
    try {
      const src = await onUploadImage(picked)
      box.current?.focus()
      const local = URL.createObjectURL(picked)
      localImages.current.set(local, src)
      document.execCommand(
        'insertHTML',
        false,
        `<img src="${escapeAttr(local)}" alt="${escapeAttr(picked.name)}">`,
      )
      sync()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="art-rich art-pagedoc__editor">
      <div className="art-rich__bar" role="toolbar" aria-label={t('文字格式')}>
        <span className="mk-toggles">
          {STYLES.map((s) => (
            <button
              key={s.cmd}
              type="button"
              className="art-el__toggle"
              aria-label={s.name}
              aria-pressed={!!on[s.cmd]}
              title={`${s.name} ${s.key}`}
              onMouseDown={hold}
              onClick={() => run(s.cmd)}
            >
              {s.mark}
            </button>
          ))}
        </span>
        <span className="art-rich__sep" aria-hidden="true" />
        <select
          aria-label={t('文字层级')}
          defaultValue="p"
          onChange={(e) => run('formatBlock', `<${e.target.value}>`)}
        >
          <option value="p">{t('正文')}</option>
          <option value="h2">{t('标题#inspector')}</option>
          <option value="h3">{t('小标题')}</option>
          <option value="blockquote">{t('引用')}</option>
        </select>
        <button
          type="button"
          className="art-el__toggle"
          aria-label={t('插入图片')}
          title={t('插入图片')}
          disabled={!onUploadImage || busy}
          onMouseDown={hold}
          onClick={() => file.current?.click()}
        >
          <Icon name="image" size={14} />
        </button>
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          hidden
          onChange={(e) => {
            const picked = e.target.files?.[0]
            e.target.value = ''
            if (picked) void insertImage(picked)
          }}
        />
        <button
          type="button"
          className="ui-colorrow__dot art-rich__auto"
          aria-label={t('默认颜色')}
          title={t('默认颜色')}
          onMouseDown={hold}
          onClick={() => run('foreColor', 'inherit')}
        />
        {RULE_COLORS.map((color, i) => (
          <button
            key={color}
            type="button"
            className="ui-colorrow__dot"
            style={{ '--ui-c': color } as CSSProperties}
            aria-label={COLORS[i]}
            title={COLORS[i]}
            onMouseDown={hold}
            onClick={() => run('foreColor', color)}
          />
        ))}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: contentEditable is the only control that supports mixed formatting */}
      <div
        ref={box}
        role="textbox"
        tabIndex={0}
        aria-multiline="true"
        aria-label={label}
        contentEditable
        suppressContentEditableWarning
        className={cx('art-rich__text', !value && 'art-rich__text--empty')}
        data-placeholder={t('写下页面目标、内容、交互和边界')}
        onInput={sync}
        onBlur={(e) => {
          if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node | null)) onBlur?.()
        }}
        onPaste={(e) => {
          e.preventDefault()
          document.execCommand('insertText', false, e.clipboardData.getData('text/plain'))
        }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'x') {
            e.preventDefault()
            run('strikeThrough')
          }
        }}
      />
    </div>
  )
}

function richHtml(value: string) {
  if (!value.trim()) return ''
  if (/^\s*</.test(value)) return value
  return value
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.split('\n')
      const first = lines[0] ?? ''
      const heading = /^(#{1,3})\s+(.+)$/.exec(first)
      if (heading) {
        const level = heading[1]?.length ?? 1
        return `<h${level}>${inlineHtml(heading[2] ?? '')}</h${level}>`
      }
      return `<p>${inlineHtml(lines.join('<br>'))}</p>`
    })
    .join('')
}

function inlineHtml(value: string) {
  return escapeHtml(value)
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1">')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<u>$1</u>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>')
}

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttr = (value: string) => escapeHtml(value).replace(/"/g, '&quot;')
