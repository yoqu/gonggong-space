import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import { PageDocNode } from './pageDoc'
import { type PageRulesProps, PageRulesSection } from './pageRules'

const doc = (onSave: (md: string) => Promise<boolean>) => (
  <PageDocNode
    screenId="home"
    title="首页"
    md="旧文档"
    start={false}
    canEdit
    notes={[]}
    version="v1"
    ai={null}
    onSave={onSave}
    onAi={() => {}}
    onStatus={() => {}}
    onDelete={() => {}}
    onSendNotes={() => {}}
    onFocusNote={() => {}}
    zoom={1}
    onResize={() => {}}
    onMove={() => {}}
  />
)

it('keeps the typed page document when saving it fails', async () => {
  const onSave = vi.fn(async () => false)
  render(doc(onSave))
  fireEvent.click(screen.getByRole('button', { name: '编辑文档' }))
  const box = screen.getByRole('textbox', { name: '页面文档' })
  box.innerHTML = '<p>新写的一大段</p>'
  fireEvent.input(box)
  fireEvent.blur(box)
  await waitFor(() => expect(onSave).toHaveBeenCalledWith('<p>新写的一大段</p>'))
  expect((await screen.findByRole('textbox', { name: '页面文档' })).textContent).toBe('新写的一大段')
})

it('edits page documents with a rich text toolbar instead of a markdown textarea', async () => {
  const onSave = vi.fn(async () => true)
  render(doc(onSave))
  fireEvent.click(screen.getByRole('button', { name: '编辑文档' }))
  expect(screen.getByRole('toolbar', { name: '文字格式' })).toBeTruthy()
  const box = screen.getByRole('textbox', { name: '页面文档' })
  expect(box.tagName).toBe('DIV')
  expect(screen.getByRole('button', { name: '加粗' })).toBeTruthy()
  box.innerHTML = '<h2>新的标题</h2><p><strong>重点</strong></p>'
  fireEvent.input(box)
  fireEvent.blur(box)
  await waitFor(() => expect(onSave).toHaveBeenCalledWith('<h2>新的标题</h2><p><strong>重点</strong></p>'))
})

it('keeps the edited page rules when saving them fails', async () => {
  const saveMd = vi.fn(async () => false)
  const rules = {
    page: { md: '1. 旧规则', rules: [{ text: '旧规则', label: '整页', anchor: null, pending: false }] },
    selected: null,
    select: () => {},
    adding: null,
    add: () => {},
    create: async () => true,
    cancelAdd: () => {},
    saveMd,
    complete: () => {},
    ai: null,
    gone: () => false,
    openShared: () => {},
  } as unknown as PageRulesProps
  render(<PageRulesSection rules={rules} canEdit />)
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  const box = screen.getByRole('textbox', { name: '页面规则' })
  fireEvent.change(box, { target: { value: '1. 新规则' } })
  fireEvent.blur(box)
  await waitFor(() => expect(saveMd).toHaveBeenCalledWith('1. 新规则'))
  expect(((await screen.findByRole('textbox', { name: '页面规则' })) as HTMLTextAreaElement).value).toBe(
    '1. 新规则',
  )
})

/** Writes into the rule's rich text box as the browser would. */
function type(box: HTMLElement, html: string) {
  box.innerHTML = html
  fireEvent.input(box)
}

const RULES_MD = '# 首页\n\n1. **福利 Tab** `#tab-welfare`：四块都没数据时隐藏\n2. 整页说明\n\n备注\n'

function OneRule({ saveMd }: { saveMd: (md: string) => Promise<boolean> }) {
  const [editing, edit] = useState<number | null>(null)
  const rules = {
    page: {
      md: RULES_MD,
      rules: [
        { label: '福利 Tab', anchor: 'tab-welfare', pending: false, text: '四块都没数据时隐藏' },
        { label: null, anchor: null, pending: false, text: '整页说明' },
      ],
    },
    selected: null,
    select: () => {},
    editing,
    edit,
    adding: null,
    add: () => {},
    create: async () => true,
    cancelAdd: () => {},
    saveMd,
    complete: () => {},
    ai: null,
    gone: () => false,
    openShared: () => {},
  } as unknown as PageRulesProps
  return <PageRulesSection rules={rules} canEdit />
}

it('edits one rule in place on a click, saving the file with only that rule changed', async () => {
  const saveMd = vi.fn(async () => true)
  render(<OneRule saveMd={saveMd} />)
  fireEvent.click(screen.getByText('四块都没数据时隐藏'))
  const box = screen.getByRole('textbox', { name: '规则说明' })
  expect(box.textContent).toBe('四块都没数据时隐藏')
  expect((screen.getByRole('textbox', { name: '规则挂在' }) as HTMLInputElement).value).toBe('福利 Tab')
  type(box, '四块都没数据时<b>隐藏</b>，<font color="#e5484d">默认选中</font>下一个 Tab')
  fireEvent.click(screen.getByRole('checkbox', { name: '待确认' }))
  fireEvent.blur(box)
  await waitFor(() =>
    expect(saveMd).toHaveBeenCalledWith(
      '# 首页\n\n1. **福利 Tab** `#tab-welfare` [待确认]：四块都没数据时<b>隐藏</b>，<span style="color:#e5484d">默认选中</span>下一个 Tab\n2. 整页说明\n\n备注\n',
    ),
  )
  await waitFor(() => expect(screen.queryByRole('textbox', { name: '规则说明' })).toBeNull())
  const shown = screen.getByTestId('art-pagedoc-rule-1')
  expect(shown.querySelector('strong')?.textContent).toBe('隐藏')
  expect((shown.querySelector('span[style]') as HTMLElement).style.color).toBe('rgb(229, 72, 77)')
})

it('drops a rule edit on Esc, and keeps the typing when saving fails', async () => {
  const saveMd = vi.fn(async () => false)
  render(<OneRule saveMd={saveMd} />)
  fireEvent.click(screen.getByText('整页说明'))
  expect(screen.queryByRole('textbox', { name: '规则挂在' })).toBeNull()
  let box = screen.getByRole('textbox', { name: '规则说明' })
  type(box, '不要了')
  fireEvent.keyDown(box, { key: 'Escape' })
  expect(screen.queryByRole('textbox', { name: '规则说明' })).toBeNull()
  expect(saveMd).not.toHaveBeenCalled()

  fireEvent.click(screen.getByText('整页说明'))
  box = screen.getByRole('textbox', { name: '规则说明' })
  type(box, '改了')
  fireEvent.blur(box)
  await waitFor(() => expect(saveMd).toHaveBeenCalledWith(RULES_MD.replace('2. 整页说明', '2. 改了')))
  expect((await screen.findByRole('textbox', { name: '规则说明' })).textContent).toBe('改了')
})

it('gives rule and page-doc editing scroll areas a wider, clearly visible vertical scrollbar', async () => {
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const css = readFileSync(join(import.meta.dirname, 'rules.css'), 'utf8')
  for (const sel of [
    '.art-pagedoc__body::-webkit-scrollbar',
    '.art-pagedoc__input::-webkit-scrollbar',
    '.art-rich__text::-webkit-scrollbar',
    '.art-rules__source::-webkit-scrollbar',
    '.art-shared__body::-webkit-scrollbar',
  ]) {
    expect(css).toContain(sel)
  }
  expect(css).toMatch(/width:\s*1[4-9]px;/)
  expect(css).toContain('::-webkit-scrollbar-track')
  expect(css).toContain('::-webkit-scrollbar-thumb')
  expect(css).toContain('@supports not selector(::-webkit-scrollbar)')
})
