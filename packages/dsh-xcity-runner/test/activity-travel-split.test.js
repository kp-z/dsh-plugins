/**
 * R143：旅行行必须能拆出「真正在移动」与「其它」。
 *
 * R150 之后不再用常量估：有落地时刻就按真实时刻切，没有才退回 TRAVEL_TICKS。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R143/R150：旅行行给出 walk 与 inside 两个分量', () => {
  assert.match(src, /const TRAVEL_TICKS_FOR_LEDGER = 15/)
  assert.match(src, /const walk = arrive === undefined \? Math\.min\(gap, TRAVEL_TICKS_FOR_LEDGER\) : Math\.max\(0, arrive - end\)/)
  assert.match(src, /inside: Math\.max\(0, gap - walk\)/)
})