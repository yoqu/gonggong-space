import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react'
import { t } from '../../i18n'
import { cx } from '../../lib/cx'
import { matchAny } from '../../lib/match'
import { Icon, Popover, SearchField } from '../../ui'

export interface PickItem {
  key: string
  section: string
  label: string
  /** Second line, e.g. the bot's computer and state. */
  detail?: string
  /** Extra words the search also matches (pinyin of the label is matched by itself). */
  keywords?: string
  icon?: ReactNode
  selected?: boolean
  onPick: () => void
}

/** Rows a long list shows without a search: past this the field is what you use. */
const SEARCH_FROM = 8

/**
 * A searchable list in a popover for 主页's shelf: one height however many chats there are, long names cut with an
 * ellipsis (the full name in its title), arrow keys and Enter from the search field, the picked row first in view.
 */
export function Picker({
  trigger,
  label,
  items,
  open,
  onOpenChange,
  footer,
}: {
  trigger: ReactNode
  label: string
  items: PickItem[]
  open: boolean
  onOpenChange: (open: boolean) => void
  footer?: (close: () => void) => ReactNode
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const list = useRef<HTMLDivElement>(null)
  const shown = useMemo(
    () => items.filter((i) => matchAny(query, i.label, i.detail, i.keywords)),
    [items, query],
  )
  const current = Math.min(active, shown.length - 1)

  // biome-ignore lint/correctness/useExhaustiveDependencies: on opening only, start from the picked row
  useEffect(() => {
    if (!open) return
    setQuery('')
    setActive(
      Math.max(
        0,
        items.findIndex((i) => i.selected),
      ),
    )
  }, [open])
  // biome-ignore lint/correctness/useExhaustiveDependencies: keep the active row in view as it moves or the list opens
  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [current, open])

  const sections: { name: string; rows: { item: PickItem; index: number }[] }[] = []
  shown.forEach((item, index) => {
    const last = sections.at(-1)
    if (last?.name === item.section) last.rows.push({ item, index })
    else sections.push({ name: item.section, rows: [{ item, index }] })
  })

  return (
    <Popover
      trigger={trigger}
      open={open}
      onOpenChange={onOpenChange}
      placement="top-start"
      width={320}
      portal
      aria-label={label}
      className="home-picker-anchor"
    >
      {(close) => (
        <div className="home-picker">
          {items.length > SEARCH_FROM ? (
            // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys and Enter typed into the search field move the list
            <div
              className="home-picker__search-row"
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  const step = e.key === 'ArrowDown' ? 1 : -1
                  setActive((current + step + shown.length) % Math.max(1, shown.length))
                } else if (e.key === 'Enter' && shown[current]) {
                  e.preventDefault()
                  shown[current].onPick()
                  close()
                }
              }}
            >
              <SearchField
                className="home-picker__search"
                placeholder={t('搜索')}
                value={query}
                onChange={(v) => {
                  setQuery(v)
                  setActive(0)
                }}
                aria-controls={listId}
                aria-activedescendant={shown[current] ? `${listId}-${current}` : undefined}
              />
            </div>
          ) : null}
          <div ref={list} id={listId} className="home-picker__list" role="listbox" aria-label={label}>
            {sections.map((s) => (
              // biome-ignore lint/a11y/useSemanticElements: a labelled group of options inside a listbox
              <div key={s.name} role="group" aria-label={s.name} className="home-picker__section">
                <div className="home-picker__header" aria-hidden="true">
                  {s.name}
                </div>
                {s.rows.map(({ item, index }) => (
                  <button
                    key={item.key}
                    id={`${listId}-${index}`}
                    type="button"
                    role="option"
                    aria-selected={!!item.selected}
                    data-active={index === current}
                    className={cx('home-picker__row', item.selected && 'is-selected')}
                    title={item.label}
                    onMouseMove={() => setActive(index)}
                    onClick={() => {
                      item.onPick()
                      close()
                    }}
                  >
                    {item.icon ? <span className="home-picker__icon">{item.icon}</span> : null}
                    <span className="home-picker__text">
                      <span className="home-picker__label">{item.label}</span>
                      {item.detail ? <span className="home-picker__detail">{item.detail}</span> : null}
                    </span>
                    {item.selected ? <Icon name="check" size={13} className="home-picker__check" /> : null}
                  </button>
                ))}
              </div>
            ))}
            {!shown.length ? <div className="home-picker__empty">{t('没有匹配的结果')}</div> : null}
          </div>
          {footer ? <div className="home-picker__foot">{footer(close)}</div> : null}
        </div>
      )}
    </Popover>
  )
}
