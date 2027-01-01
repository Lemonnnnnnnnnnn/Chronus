import test from 'node:test'
import assert from 'node:assert/strict'
import { markBlanks } from './blanks'

const NB = '\u00A0'
/** 6 个 NBSP 的横线，和题库里最常见的写法一致 */
const gap = NB.repeat(6)
const marked = (run: string) => `<span class="blank">${run}</span>`

test('正文中间的空白串包成 .blank，同一段多处都包', () => {
  assert.equal(markBlanks(`<p>甲${gap}乙${gap}丙。</p>`), `<p>甲${marked(gap)}乙${marked(gap)}丙。</p>`)
})

test('净化后的 &nbsp; 写法与字面 NBSP 同样处理，混合空格也算', () => {
  assert.equal(markBlanks('<p>甲&nbsp;&nbsp;&nbsp;&nbsp;乙</p>'), `<p>甲${marked('&nbsp;&nbsp;&nbsp;&nbsp;')}乙</p>`)
  assert.equal(markBlanks(`<p>甲${NB} ${NB} ${NB} ${NB}乙</p>`), `<p>甲${marked(`${NB} ${NB} ${NB} ${NB}`)}乙</p>`)
})

test('短串、答题位、纯空格不画；括号里有正文、引号里的照样画', () => {
  assert.equal(markBlanks(`<p>甲${NB}${NB}乙（${NB}${NB}）（${gap}）(${gap})（${gap})丙</p>`), `<p>甲${NB}${NB}乙（${NB}${NB}）（${gap}）(${gap})（${gap})丙</p>`)
  assert.equal(markBlanks(`<p>（${gap}，甲）“${gap}”</p>`), `<p>（${marked(gap)}，甲）“${marked(gap)}”</p>`)
  assert.equal(markBlanks('<p>甲      乙</p>'), '<p>甲      乙</p>')
})

test('段首的空白串默认当缩进；leading 时只画整段内容的最开头，和句中的一起画', () => {
  const html = `<p>${gap}甲。</p><p>${gap}乙。</p>`
  assert.equal(markBlanks(html), html)
  assert.equal(markBlanks(html, 'leading'), `<p>${marked(gap)}甲。</p><p>${gap}乙。</p>`)
  assert.equal(markBlanks(`<p>${gap}甲${gap}乙</p>`, 'leading'), `<p>${marked(gap)}甲${marked(gap)}乙</p>`)
})

test('标签之间的换行缩进不算「最开头」的正文', () => {
  assert.equal(markBlanks(`<div>\n  <p>${gap}甲</p></div>`, 'leading'), `<div>\n  <p>${marked(gap)}甲</p></div>`)
})

test('已经在 <u> 里的不重复包，哪怕 <u> 里还有别的字或标签；</u> 之后照常画', () => {
  assert.equal(markBlanks(`<p>甲<u>${gap}</u>。</p>`), `<p>甲<u>${gap}</u>。</p>`)
  assert.equal(markBlanks(`<p><u>甲${gap}乙</u></p>`), `<p><u>甲${gap}乙</u></p>`)
  assert.equal(markBlanks(`<p><u><b>${gap}</b></u>甲</p>`, 'leading'), `<p><u><b>${gap}</b></u>甲</p>`)
  assert.equal(markBlanks(`<p><u>甲</u>乙${gap}丙</p>`), `<p><u>甲</u>乙${marked(gap)}丙</p>`)
})

test('单个 NBSP 的排版间隔不算正文，不会抢走「最开头」（实体和字面写法一致）', () => {
  for (const single of ['&nbsp;', NB]) {
    assert.equal(markBlanks(`<p>${single}</p><p>${gap}甲</p>`, 'leading'), `<p>${single}</p><p>${marked(gap)}甲</p>`)
  }
})

test('紧跟在有正文的行内标签后面的空白串按段首算，不画（全库核对过没有这种位置的真横线）', () => {
  assert.equal(markBlanks(`<p><b>甲</b>${gap}乙</p>`, 'leading'), `<p><b>甲</b>${gap}乙</p>`)
  assert.equal(markBlanks(`<p><img src="/img/x.png">${gap}乙</p>`, 'leading'), `<p><img src="/img/x.png">${marked(gap)}乙</p>`)
})

test('属性值里的 > 和 &nbsp; 不动，也不把「最开头」让给属性', () => {
  const tag = '<img src="/img/x.png" alt="a>b&nbsp;&nbsp;&nbsp;&nbsp;c">'
  assert.equal(markBlanks(`<p>${tag}甲${gap}乙</p>`), `<p>${tag}甲${marked(gap)}乙</p>`)
  assert.equal(markBlanks(`${tag}${gap}甲`, 'leading'), `${tag}${marked(gap)}甲`)
})

test('没有 NBSP 的内容原样返回', () => {
  const html = '<p>甲 乙 <img src="/img/x.png" alt="a  b">丙</p>'
  assert.equal(markBlanks(html, 'leading'), html)
})
