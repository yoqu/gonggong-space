import {
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { t } from '../../i18n'
import { cx } from '../../lib/cx'
import { parseRuleText, RULE_COLORS, ruleHtml, ruleTextOf } from './ruleRich'
import { splitRefs } from './rules'

const STYLES = [
  { cmd: 'bold', mark: <b>B</b>, name: t('加粗'), key: '⌘B' },
  { cmd: 'italic', mark: <i>I</i>, name: t('斜体'), key: '⌘I' },
  { cmd: 'underline', mark: <u>U</u>, name: t('下划线'), key: '⌘U' },
  { cmd: 'strikeThrough', mark: <s>S</s>, name: t('删除线'), key: '⌘⇧X' },
]

const COLOR_NAMES = [t('红色'), t('橙色'), t('绿色'), t('蓝色'), t('紫色')]

/** A rule's text with its formatting; `S<n>` references link to the shared rules when `onShared` is given. */
export function RichRuleText({ text, onShared }: { text: string; onShared?: (id: string) => void }) {
  return parseRuleText(text).map((r, k) => {
    let node: ReactNode = splitRefs(r.text).map((part, i) =>
      i % 2 && onShared ? (
        <button
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed text
          key={i}
          type="button"
          className="art-rule__ref"
          onClick={(e) => {
            e.stopPropagation()
            onShared(part)
          }}
        >
          {part}
        </button>
      ) : (
        part
      ),
    )
    if (r.code) node = <code>{node}</code>
    if (r.i) node = <em>{node}</em>
    if (r.b) node = <strong>{node}</strong>
    if (r.s) node = <s>{node}</s>
    if (r.u) node = <u>{node}</u>
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: the runs of one fixed text
      <span key={k} style={r.color ? { color: r.color } : undefined}>
        {node}
      </span>
    )
  })
}

/**
 * A rule's text written with formatting (加粗、斜体、下划线、删除线、文字颜色): the browser's own editing, read back
 * into the file's inline tags on every change; a paste comes in as plain text.
 */
export function RuleTextEditor({
  value,
  onChange,
  label,
  placeholder,
  autoFocus,
}: {
  /** The starting text; later changes come from the typing. */
  value: string
  onChange: (text: string) => void
  label: string
  placeholder?: string
  autoFocus?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const [empty, setEmpty] = useState(!value)
  const [on, setOn] = useState<Record<string, boolean>>({})
  // biome-ignore lint/correctness/useExhaustiveDependencies: the box is filled once; afterwards it is the source
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.innerHTML = ruleHtml(value)
    if (!autoFocus) return
    el.focus()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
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
  const sync = () => {
    if (!box.current) return
    const text = ruleTextOf(box.current)
    setEmpty(!text)
    onChange(text)
  }
  const run = (cmd: string, arg?: string) => {
    document.execCommand('styleWithCSS', false, 'false')
    document.execCommand(cmd, false, arg)
    sync()
    setOn((cur) => ({ ...cur, [cmd]: document.queryCommandState?.(cmd) ?? false }))
  }
  // Keep the selection in the text while a tool is pressed.
  const hold = (e: MouseEvent) => e.preventDefault()
  return (
    <div className="art-rich">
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
        <button
          type="button"
          className="ui-colorrow__dot art-rich__auto"
          aria-label={t('默认颜色')}
          title={t('默认颜色')}
          onMouseDown={hold}
          onClick={() => box.current && run('foreColor', getComputedStyle(box.current).color)}
        />
        {RULE_COLORS.map((c, i) => (
          <button
            key={c}
            type="button"
            className="ui-colorrow__dot"
            style={{ '--ui-c': c } as CSSProperties}
            aria-label={COLOR_NAMES[i]}
            title={COLOR_NAMES[i]}
            onMouseDown={hold}
            onClick={() => run('foreColor', c)}
          />
        ))}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: a text field with formatting has no native element */}
      <div
        ref={box}
        role="textbox"
        tabIndex={0}
        aria-multiline="true"
        aria-label={label}
        contentEditable
        suppressContentEditableWarning
        className={cx('art-rich__text', empty && 'art-rich__text--empty')}
        data-placeholder={placeholder}
        onInput={sync}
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
