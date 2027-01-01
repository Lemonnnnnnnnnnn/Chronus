import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeHtml, trimEdge } from './html-normalize'

const NB = '\u00A0'

test('首尾的换行和普通空白去掉，纯空白串变空', () => {
  assert.equal(trimEdge('  \n\t 甲 \r\n'), '甲')
  assert.equal(trimEdge('   \n'), '')
})

test('首尾的不换行空格是横线，要留着，横线里夹的普通空格也留着', () => {
  assert.equal(trimEdge(`\n  ${NB}${NB}甲  \n`), `${NB}${NB}甲`)
  assert.equal(trimEdge(`${NB} ${NB} ${NB}，甲`), `${NB} ${NB} ${NB}，甲`)
  assert.equal(trimEdge(`甲${NB}${NB} \n`), `甲${NB}${NB}`)
})

test('全角空格横线和 BOM', () => {
  assert.equal(trimEdge('\u3000\u3000甲'), '\u3000\u3000甲')
  assert.equal(trimEdge('\uFEFF甲'), '甲')
})

test('normalizeHtml：首空在行首的纯文本按 <br> 拆段后首空还在，纯空格行被丢掉', () => {
  assert.equal(normalizeHtml(`${NB.repeat(6)}甲<br>   <br>乙`), `<p>${NB.repeat(6)}甲</p><p>乙</p>`)
  assert.equal(normalizeHtml('  <p>甲</p>'), '<p>甲</p>')
})
