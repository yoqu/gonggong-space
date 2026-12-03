import { expect, it } from 'vitest'
import { formatRuleText, parseRuleText, ruleHtml, ruleTextOf, ruleWords } from './ruleRich'

const dom = (html: string) => {
  const el = document.createElement('div')
  el.innerHTML = html
  return el
}

it('reads what the browser writes as the file’s inline tags, palette colors only', () => {
  expect(
    ruleTextOf(
      dom(
        '默认<b>只显示</b>前 2 条；<i>超过</i><u>才</u><strike>显示</strike><font color="#e5484d">「展开全部 N 张」</font>',
      ),
    ),
  ).toBe(
    '默认<b>只显示</b>前 2 条；<i>超过</i><u>才</u><s>显示</s><span style="color:#e5484d">「展开全部 N 张」</span>',
  )
  expect(
    ruleTextOf(
      dom('<span style="color: rgb(229, 72, 77); font-weight: 700">红</span><font color="#123456">x</font>'),
    ),
  ).toBe('<span style="color:#e5484d"><b>红</b></span>x')
  expect(ruleTextOf(dom('<b>粗<i>斜</i></b>'))).toBe('<b>粗<i>斜</i></b>')
})

it('keeps lines apart and closes the tags of each line', () => {
  expect(ruleTextOf(dom('<b>一行<br>二行</b><div>  </div><div>三行</div>'))).toBe(
    '<b>一行</b>\n<b>二行</b>\n三行',
  )
})

it('escapes what would read as formatting', () => {
  const text = ruleTextOf(dom('a*b*c &lt;b&gt; x~~y'))
  expect(text).toBe('a\\*b\\*c &lt;b> x\\~\\~y')
  expect(
    parseRuleText(text)
      .map((r) => r.text)
      .join(''),
  ).toBe('a*b*c <b> x~~y')
})

it('round-trips through the editor', () => {
  for (const md of [
    '<span style="color:#0090ff"><u>蓝<b>粗</b></u></span>后',
    '<s>旧</s>\n<i>新</i>',
    '纯文本 S1',
  ])
    expect(ruleTextOf(dom(ruleHtml(md)))).toBe(md)
})

it('reads the Markdown an agent wrote, leaving a lone mark as written', () => {
  const runs = parseRuleText('**粗** *斜* ~~删~~ `code *x*` 2 * 3')
  expect(runs.filter((r) => r.b).map((r) => r.text)).toEqual(['粗'])
  expect(runs.filter((r) => r.i).map((r) => r.text)).toEqual(['斜'])
  expect(runs.filter((r) => r.s).map((r) => r.text)).toEqual(['删'])
  expect(runs.filter((r) => r.code).map((r) => r.text)).toEqual(['code *x*'])
  expect(ruleWords('**粗** *斜* ~~删~~ `code *x*` 2 * 3')).toBe('粗 斜 删 code *x* 2 * 3')
  expect(formatRuleText(parseRuleText('**粗**'))).toBe('<b>粗</b>')
})

it('drops a color off the palette', () => {
  expect(parseRuleText('<span style="color:#123456">x</span>')[0]?.color).toBeNull()
})
