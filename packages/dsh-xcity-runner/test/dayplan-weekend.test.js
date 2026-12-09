/**
 * R655：周末不上班。
 *
 * 用的是既有的 part（sleep/meal/study/social/leisure），**没有新概念**——
 * 只是这一天换一份作息表。现在每天都同一个模板，日子没有"周"的感觉。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { dayNumberAt, isWeekendDay, planOf, slotAt } from '../lib/domain/dayplan.js'

test('R655：周六周日算周末，工作日不算', () => {
  assert.equal(isWeekendDay(1), false)
  assert.equal(isWeekendDay(5), false)
  assert.equal(isWeekendDay(6), true)
  assert.equal(isWeekendDay(7), true)
  assert.equal(isWeekendDay(8), false)
})

test('R655：周末白天没有"上班"这一段', () => {
  const weekend = planOf('agent-1', 6)
  const workRows = weekend.filter((row) => row.part === 'work')
  assert.equal(workRows.length, 0, '周末不该有 work 段')
  assert.ok(weekend.some((row) => row.part === 'leisure'), '周末应该有休闲段')
})

test('R655：工作日照旧有上班段（没被顺手改坏）', () => {
  const weekday = planOf('agent-1', 2)
  assert.ok(weekday.some((row) => row.part === 'work'))
  // 10:00 在工作日应该在上班，在周末应该在休闲
  assert.equal(slotAt(weekday, 10 * 60).row.part, 'work')
  assert.equal(slotAt(planOf('agent-1', 6), 10 * 60).row.part, 'leisure')
})

test('R655：日序由 tick 推出来（1 天 1440 tick）', () => {
  assert.equal(dayNumberAt(0), 1)
  assert.equal(dayNumberAt(1439), 1)
  assert.equal(dayNumberAt(1440), 2)
})
