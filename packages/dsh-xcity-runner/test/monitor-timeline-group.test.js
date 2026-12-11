/**
 * R691：监控页时间线按人分组。
 *
 * 原来是一锅全局流水：五个人的活动混在一起，「这个人今天过得像不像话」看不出来。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const page = readFileSync(new URL('../src/routes/monitor-page.ts', import.meta.url), 'utf8')

test('R691：按人分组渲染，每人最多三条', () => {
  assert.match(page, /var byWho = \{\}/)
  assert.match(page, /byWho\[who\]\.slice\(0, 3\)/)
})

test('R691：分组标题带样式（不然分不开）', () => {
  assert.match(page, /tl-who/)
})