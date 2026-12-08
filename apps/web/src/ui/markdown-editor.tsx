import { Placeholder } from '@tiptap/extensions'
import { Markdown } from '@tiptap/markdown'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n'
import { cx } from '../lib/cx'
import { SegmentedControl } from './segmented'
import './markdown-editor.css'

type EditorMode = 'rich' | 'source'

export interface MarkdownEditorProps {
  value: string
  onChange: (value: string) => void
  'aria-label'?: string
  placeholder?: string
  disabled?: boolean
  maxLength?: number
  minHeight?: number
  className?: string
}

/**
 * Live-rendering Markdown editor powered by TipTap v3 + @tiptap/markdown,
 * with a compact formatting bar and one-click Rich / Source mode switch.
 */
export function MarkdownEditor({
  value,
  onChange,
  'aria-label': ariaLabel,
  placeholder,
  disabled = false,
  maxLength,
  minHeight = 240,
  className,
}: MarkdownEditorProps) {
  const [mode, setMode] = useState<EditorMode>('rich')
  const lastEmittedRef = useRef<string>(value)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const editor = useEditor({
    extensions: [
      StarterKit,
      Markdown,
      Placeholder.configure({
        placeholder: placeholder ?? '',
      }),
    ],
    content: value,
    contentType: 'markdown',
    editable: !disabled,
    editorProps: {
      attributes: {
        class: 'ui-md-editor__prose',
        ...(ariaLabel ? { 'aria-label': ariaLabel } : {}),
      },
    },
    onUpdate({ editor: instance }) {
      let md = instance.getMarkdown()
      if (maxLength && md.length > maxLength) {
        md = md.slice(0, maxLength)
      }
      if (md !== lastEmittedRef.current) {
        lastEmittedRef.current = md
        onChangeRef.current(md)
      }
    },
  })

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.setEditable(!disabled)
  }, [editor, disabled])

  // Sync external value updates (e.g., switching bot/memory, version rollback, or source-mode edits).
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (value === lastEmittedRef.current) return
    lastEmittedRef.current = value
    if (mode === 'rich') {
      editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false })
    }
  }, [editor, value, mode])

  const switchMode = (next: EditorMode) => {
    if (next === mode) return
    if (next === 'rich' && editor && !editor.isDestroyed) {
      lastEmittedRef.current = value
      editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false })
    }
    setMode(next)
  }

  const nearLimit = maxLength ? value.length >= maxLength * 0.9 : false
  const atLimit = maxLength ? value.length >= maxLength : false

  return (
    <div className={cx('ui-md-editor', disabled && 'ui-md-editor--disabled', className)}>
      <div className="ui-md-editor__bar">
        <div className="ui-md-editor__tools" role="toolbar" aria-label={t('格式工具栏')}>
          {mode === 'rich' && editor && !disabled ? (
            <>
              <button
                type="button"
                className={cx('ui-md-editor__tool', editor.isActive('heading', { level: 1 }) && 'is-active')}
                title={t('一级标题')}
                aria-label={t('一级标题')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
              >
                H1
              </button>
              <button
                type="button"
                className={cx('ui-md-editor__tool', editor.isActive('heading', { level: 2 }) && 'is-active')}
                title={t('二级标题')}
                aria-label={t('二级标题')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
              >
                H2
              </button>
              <span className="ui-md-editor__sep" aria-hidden="true" />
              <button
                type="button"
                className={cx('ui-md-editor__tool', editor.isActive('bold') && 'is-active')}
                title={t('加粗')}
                aria-label={t('加粗')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleBold().run()}
              >
                <strong>B</strong>
              </button>
              <button
                type="button"
                className={cx('ui-md-editor__tool', editor.isActive('italic') && 'is-active')}
                title={t('斜体')}
                aria-label={t('斜体')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleItalic().run()}
              >
                <em>I</em>
              </button>
              <button
                type="button"
                className={cx(
                  'ui-md-editor__tool ui-md-editor__tool--mono',
                  editor.isActive('code') && 'is-active',
                )}
                title={t('行内代码')}
                aria-label={t('行内代码')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleCode().run()}
              >
                {'</>'}
              </button>
              <span className="ui-md-editor__sep" aria-hidden="true" />
              <button
                type="button"
                className={cx('ui-md-editor__tool', editor.isActive('bulletList') && 'is-active')}
                title={t('无序列表')}
                aria-label={t('无序列表')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleBulletList().run()}
              >
                •
              </button>
              <button
                type="button"
                className={cx('ui-md-editor__tool', editor.isActive('orderedList') && 'is-active')}
                title={t('有序列表')}
                aria-label={t('有序列表')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleOrderedList().run()}
              >
                1.
              </button>
              <button
                type="button"
                className={cx('ui-md-editor__tool', editor.isActive('blockquote') && 'is-active')}
                title={t('引用')}
                aria-label={t('引用')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleBlockquote().run()}
              >
                “
              </button>
              <button
                type="button"
                className={cx(
                  'ui-md-editor__tool ui-md-editor__tool--mono',
                  editor.isActive('codeBlock') && 'is-active',
                )}
                title={t('代码块')}
                aria-label={t('代码块')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().toggleCodeBlock().run()}
              >
                {'{ }'}
              </button>
            </>
          ) : (
            <span className="ui-md-editor__mode-hint">{disabled ? t('只读预览') : t('Markdown 源码')}</span>
          )}
        </div>
        <SegmentedControl<EditorMode>
          size="small"
          aria-label={t('编辑模式')}
          value={mode}
          items={[
            { value: 'rich', label: t('所见即所得') },
            { value: 'source', label: t('源码') },
          ]}
          onChange={switchMode}
        />
      </div>

      <div className="ui-md-editor__surface" style={{ minHeight }}>
        {mode === 'rich' ? (
          <EditorContent editor={editor} className="ui-md-editor__content" />
        ) : (
          <textarea
            className="ui-md-editor__source"
            aria-label={ariaLabel}
            value={value}
            disabled={disabled}
            maxLength={maxLength}
            placeholder={placeholder}
            style={{ minHeight }}
            onChange={(e) => {
              const next = e.target.value
              lastEmittedRef.current = next
              onChange(next)
            }}
          />
        )}
      </div>

      {maxLength ? (
        <div className="ui-md-editor__status">
          <span
            className={cx(
              'ui-md-editor__count',
              atLimit && 'ui-md-editor__count--limit',
              !atLimit && nearLimit && 'ui-md-editor__count--warn',
            )}
          >
            {value.length.toLocaleString()} / {maxLength.toLocaleString()}
          </span>
        </div>
      ) : null}
    </div>
  )
}
