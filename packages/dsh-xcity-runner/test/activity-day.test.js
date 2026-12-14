/**
 * R146：活动记录必须带「第几天」，否则周末和工作日混在一起算。
 *
 * 上一轮我拿「工作时段」做分母，而那一天是周末（作息里没有工作段），
 * 于是「工作时段里都在休息」这个结论建立在错误的分母上。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R146：活动行带 day', () => {
  assert.match(src, /day: dayNumberAt\(row\.startedAt\),/)
})

test('R146：旅行行也带 day（用到达时刻算）', () => {
  assert.match(src, /day: dayNumberAt\(end\),/)
})