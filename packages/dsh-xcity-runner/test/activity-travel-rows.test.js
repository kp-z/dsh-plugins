/**
 * R731：账本空白要显形——换地点的那段空档写「在路上」。
 *
 * 真机核对：11 段 ≥60 分钟空窗里 9 段是换了地点（在走路），走一趟 61~118 分钟。
 * 账本上什么都不显示，看着像一整天没动静。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R731：空档 ≥15 分钟且换地点才补「在路上」', () => {
  assert.match(src, /const TRAVEL_GAP_MIN = 15/)
  assert.match(src, /if \(gap < TRAVEL_GAP_MIN \|\| before\.placeId === after\.placeId\) continue/)
  assert.match(src, /what: '在路上'/)
})