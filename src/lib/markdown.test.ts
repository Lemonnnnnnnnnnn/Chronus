import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeMathDelimiters } from './markdown'

test('行内 \\( \\) 定界符换成单 $', () => {
  assert.equal(normalizeMathDelimiters('第 \\(\\frac{n+1}{2}\\) 个数'), '第 $\\frac{n+1}{2}$ 个数')
  assert.equal(normalizeMathDelimiters('\\(n\\) 是奇数'), '$n$ 是奇数')
})

test('块级 \\[ \\] 定界符换成 $$，可跨行', () => {
  assert.equal(normalizeMathDelimiters('\\[M = x_{\\frac{n+1}{2}}\\]'), '$$M = x_{\\frac{n+1}{2}}$$')
  assert.equal(
    normalizeMathDelimiters('\\[a + b\n= c\\]'),
    '$$a + b\n= c$$',
  )
})

test('$ 和 $$ 原样保留', () => {
  const src = '面积 $\\pi r^2$，块级 $$x+y$$'
  assert.equal(normalizeMathDelimiters(src), src)
})

test('代码围栏里的定界符不动', () => {
  const src = '写法：\n\n```\n\\(x^2\\) 行内，\\[x^2\\] 块级\n```\n\n完'
  assert.equal(normalizeMathDelimiters(src), src)
})

test('波浪线围栏里的定界符不动', () => {
  const src = '~~~\n\\(x^2\\)\n~~~'
  assert.equal(normalizeMathDelimiters(src), src)
})

test('行内代码 span 里的定界符不动', () => {
  assert.equal(normalizeMathDelimiters('写成 `\\(x\\)` 字面'), '写成 `\\(x\\)` 字面')
})

test('未闭合的定界符保持原样', () => {
  // 流式输出中途：只有开头定界符时不能乱换，避免拼出错误的公式体
  assert.equal(normalizeMathDelimiters('第 \\(\\frac{n'), '第 \\(\\frac{n')
  assert.equal(normalizeMathDelimiters('\\[M = x'), '\\[M = x')
})

test('普通算式和正文不受影响', () => {
  const src = '增长率 (1200-960)÷960≈25%。\\(单独一个反斜杠'
  assert.equal(normalizeMathDelimiters(src), src)
})

test('混合内容整段处理', () => {
  const src = '- 奇数个：\\(M = x_{\\frac{n+1}{2}}\\)\n- 偶数个：\\(M = \\frac{x}{2}\\)'
  assert.equal(
    normalizeMathDelimiters(src),
    '- 奇数个：$M = x_{\\frac{n+1}{2}}$\n- 偶数个：$M = \\frac{x}{2}$',
  )
})
