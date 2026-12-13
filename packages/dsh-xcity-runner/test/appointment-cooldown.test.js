/**
 * R729：赴约砍活要有冷却，否则座位抖动会让人一天被砍十几遍。
 *
 * 真机现场（修复前）：kp 连续 18 段「干活」各 1 分钟，planned 5/7/10/13、actual 恒为 1。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const activity = readFileSync(new URL('../src/sim/activity.ts', import.meta.url), 'utf8')
const types = readFileSync(new URL('../src/domain/types.ts', import.meta.url), 'utf8')

test('R729：砍活带冷却，且冷却期内不重复砍', () => {
  assert.match(activity, /const APPOINTMENT_CUT_COOLDOWN = 60/)
  assert.match(activity, /world\.tick - agent\.appointmentCutAt >= APPOINTMENT_CUT_COOLDOWN/)
})

test('R729：砍的那一刻记下 tick（否则冷却永远不会生效）', () => {
  assert.match(activity, /agent\.appointmentCutAt = world\.tick/)
  assert.match(types, /appointmentCutAt\?: number \| undefined/)
})