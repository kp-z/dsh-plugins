/**
 * R143：账本里一条「在路上」是门到桌的整段时间，必须能拆出「真正在移动」的那段。
 *
 * 上一轮把 planned 当成纯通勤去算占比，得出一趟 41 分钟——而跨场所出行只有 15 分钟，
 * 剩下的是进屋走到工位。混着算会把结论算歪。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R143：旅行行给出 walk 与 inside 两个分量', () => {
  assert.match(src, /const TRAVEL_TICKS_FOR_LEDGER = 15/)
  assert.match(src, /walk: Math\.min\(t\.planned, TRAVEL_TICKS_FOR_LEDGER\)/)
  assert.match(src, /inside: Math\.max\(0, t\.planned - TRAVEL_TICKS_FOR_LEDGER\)/)
})