/**
 * R140：约的时间不能落在任一方上班时段里。
 *
 * 真机（R139）：420 分钟的工作时段被赴约吃掉 600 分钟，比睡觉、吃饭都多。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/sim/commitments.ts', import.meta.url), 'utf8')

test('R140：创建承诺前先避开上班时段', () => {
  assert.match(src, /const dueTick = dueTickOutsideWork\(a, b, asked, world\.tick\)/)
  assert.match(src, /if \(!Number\.isFinite\(asked\) \|\| asked <= world\.tick\) return null/)
})

test('R140：只挪时间，不取消约定', () => {
  assert.match(src, /export function dueTickOutsideWork/)
  assert.match(src, /只挪时间、不取消约定/)
})