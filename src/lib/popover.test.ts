import test from 'node:test'
import assert from 'node:assert/strict'
import { fitPopover } from './popover'

test('下方放得下就放下面：top 贴锚点底 + 缝，max-height 取自然上限', () => {
  const r = fitPopover({ above: 100, below: 120, vh: 1000 }, { prefer: 300, floor: 212, max: 300 })
  assert.deepEqual(r, { top: 126, up: false, maxHeight: 300 })
})

test('下方放不下、上方更宽：翻到上方，用 bottom 让底边贴锚点顶', () => {
  // 下方只剩 166，上方 786
  const r = fitPopover({ above: 800, below: 820, vh: 1000 }, { prefer: 300, floor: 212, max: 300 })
  assert.deepEqual(r, { bottom: 206, up: true, maxHeight: 300 })
})

test('下方不够自然高度但下方更宽：仍放下面，max-height 卡在下方可用空间', () => {
  // 下方 226、上方 226：不比下方宽就不翻
  const r = fitPopover({ above: 240, below: 260, vh: 500 }, { prefer: 300, floor: 212, max: 300 })
  assert.deepEqual(r, { top: 266, up: false, maxHeight: 226 })
})

test('可用空间比 floor 还小：不再贴锚点，往视口里挪，底边不超视口边距', () => {
  // 上下各 126，floor 212 → 保 212，top 挪到 300 - 8 - 212 = 80
  const r = fitPopover({ above: 140, below: 160, vh: 300 }, { prefer: 300, floor: 212, max: 300 })
  assert.deepEqual(r, { top: 80, up: false, maxHeight: 212 })
})

test('翻到上方但上方连 floor 都放不下：往下挪，顶边不低于视口边距', () => {
  // 下方 86、上方 166 → 翻上去，保 212，bottom 挪到 300 - 8 - 212 = 80
  const r = fitPopover({ above: 180, below: 200, vh: 300 }, { prefer: 300, floor: 212, max: 300 })
  assert.deepEqual(r, { bottom: 80, up: true, maxHeight: 212 })
})

test('不设 floor / max：max-height 就是可用空间（悬停卡），贴边时才挪', () => {
  // 下方 866：卡在 866，贴着锚点
  assert.deepEqual(fitPopover({ above: 100, below: 120, vh: 1000 }), { top: 126, up: false, maxHeight: 866 })
  // 锚点贴着视口底：下方 -14，上方 586 → 翻上去，卡在 586
  assert.deepEqual(fitPopover({ above: 600, below: 1000, vh: 1000 }), { bottom: 406, up: true, maxHeight: 586 })
})
