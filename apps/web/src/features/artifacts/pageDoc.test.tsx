import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'
import { expect, it, vi } from 'vitest'
import { PageDocEditor } from './PageDocEditor'
import { PageDocNode } from './pageDoc'
import { type PageRulesProps, PageRulesSection } from './pageRules'
import { usePlaneGestures } from './planeGestures'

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

it('lets mouse wheel scroll overflowed page-doc areas instead of panning the canvas', () => {
  const views: { x: number; y: number; z: number }[] = []
  function Harness() {
    const plane = useRef<HTMLDivElement>(null)
    const auto = useRef(true)
    const [view, setView] = useState({ x: 0, y: 0, z: 1 })
    views.push(view)
    usePlaneGestures(plane, setView, auto, () => {})
    return (
      <div ref={plane} data-testid="plane">
        <div className="art-pagedoc">
          <div className="art-pagedoc__body" data-testid="doc-body" style={{ overflowY: 'auto' }}>
            <div className="art-rich__text" data-testid="rich-text" style={{ overflowY: 'auto' }}>
              长文档
            </div>
          </div>
        </div>
      </div>
    )
  }
  render(<Harness />)
  const plane = screen.getByTestId('plane')
  const rich = screen.getByTestId('rich-text')
  Object.defineProperty(rich, 'scrollHeight', { value: 600, configurable: true })
  Object.defineProperty(rich, 'clientHeight', { value: 200, configurable: true })

  // Scrolling inside an overflowed page-doc editor must NOT preventDefault or pan the canvas.
  const inside = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true })
  rich.dispatchEvent(inside)
  expect(inside.defaultPrevented).toBe(false)
  expect(views.at(-1)).toEqual({ x: 0, y: 0, z: 1 })

  // Ctrl+wheel still zooms the canvas even over the page doc.
  const zoom = new WheelEvent('wheel', { deltaY: -60, ctrlKey: true, bubbles: true, cancelable: true })
  act(() => {
    rich.dispatchEvent(zoom)
  })
  expect(zoom.defaultPrevented).toBe(true)
  expect(views.at(-1)?.z).toBeGreaterThan(1)

  // Scrolling outside the page doc still pans the canvas.
  const outside = new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true })
  act(() => {
    plane.dispatchEvent(outside)
  })
  expect(outside.defaultPrevented).toBe(true)
  expect(views.at(-1)?.y).toBe(-80)
})

it('preserves rich colors and underline after saving page docs', async () => {
  const onSave = vi.fn(async () => true)
  render(doc(onSave))
  fireEvent.click(screen.getByRole('button', { name: '编辑文档' }))
  const box = screen.getByRole('textbox', { name: '页面文档' })
  box.innerHTML = '<h2>区块标题</h2><p><font color="#e5484d">红色重点</font>与<u>下划线</u></p>'
  fireEvent.input(box)
  fireEvent.click(screen.getByRole('button', { name: '完成' }))
  await waitFor(() =>
    expect(onSave).toHaveBeenCalledWith(
      '<h2>区块标题</h2><p><span style="color:#e5484d">红色重点</span>与<u>下划线</u></p>',
    ),
  )
  await waitFor(() => expect(screen.queryByRole('textbox', { name: '页面文档' })).toBeNull())
  const card = screen.getByTestId('art-pagedoc-home')
  expect(card.querySelector('h2')?.textContent).toBe('区块标题')
  expect(card.querySelector('.md')?.innerHTML).toContain('color')
  expect((card.querySelector('span[style]') as HTMLElement | null)?.style.color).toBe('rgb(229, 72, 77)')
  expect(card.querySelector('u')?.textContent).toBe('下划线')
})

it('keeps PageDocEditor open during image file picking and inserts the uploaded image URL', async () => {
  const onChange = vi.fn()
  const onBlur = vi.fn()
  const onUploadImage = vi.fn(async () => '/api/artifacts/a1/assets/0123456789abcdef0123456789abcdef')
  const exec = vi.fn(() => true)
  Object.defineProperty(document, 'execCommand', { value: exec, configurable: true })

  const { container } = render(
    <PageDocEditor
      label="页面文档"
      value="<p>原文</p>"
      autoFocus
      onChange={onChange}
      onUploadImage={onUploadImage}
      onBlur={onBlur}
    />,
  )
  const box = screen.getByRole('textbox', { name: '页面文档' })
  const imgBtn = screen.getByRole('button', { name: '插入图片' })
  const input = container.querySelector('input[type="file"]') as HTMLInputElement

  // Opening the OS file picker blurs the editor; it must NOT fire onBlur and unmount before the file is chosen.
  fireEvent.click(imgBtn)
  fireEvent.blur(box, { relatedTarget: null })
  expect(onBlur).not.toHaveBeenCalled()

  const png = new File([new Uint8Array([137, 80, 78, 71])], 'demo.png', { type: 'image/png' })
  fireEvent.change(input, { target: { files: [png] } })
  await waitFor(() => expect(onUploadImage).toHaveBeenCalledWith(png))
  await waitFor(() =>
    expect(exec).toHaveBeenCalledWith(
      'insertHTML',
      false,
      expect.stringContaining('/api/artifacts/a1/assets/0123456789abcdef0123456789abcdef'),
    ),
  )
})

it('deletes a single rule from inline editing and renumbers the remaining rules in order', async () => {
  const md = '# 首页\n\n1. **第一项** `#a`：规则一\n2. **第二项** `#b`：规则二\n3. 整页规则三\n'
  const saveMd = vi.fn(async () => true)
  function ThreeRules() {
    const [editing, edit] = useState<number | null>(null)
    const rules = {
      page: {
        md,
        rules: [
          { label: '第一项', anchor: 'a', pending: false, text: '规则一' },
          { label: '第二项', anchor: 'b', pending: false, text: '规则二' },
          { label: null, anchor: null, pending: false, text: '整页规则三' },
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
  render(<ThreeRules />)
  fireEvent.click(screen.getByText('规则二'))
  expect(screen.getByRole('textbox', { name: '规则说明' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '删除' }))

  await waitFor(() =>
    expect(saveMd).toHaveBeenCalledWith('# 首页\n\n1. **第一项** `#a`：规则一\n2. 整页规则三\n'),
  )
  expect(saveMd).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(screen.queryByRole('textbox', { name: '规则说明' })).toBeNull())
  expect(screen.queryByText('规则二')).toBeNull()
  expect(screen.getByTestId('art-pagedoc-rule-1').textContent).toContain('规则一')
  expect(screen.getByTestId('art-pagedoc-rule-2').textContent).toContain('整页规则三')
  expect(screen.queryByTestId('art-pagedoc-rule-3')).toBeNull()
})
