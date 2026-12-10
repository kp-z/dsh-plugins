/**
 * R674：前端 HUD 的星期几，必须和作息表判断周末用同一把尺子。
 *
 * 现场：模拟用 isWeekendDay(dayNumber) → dayNumber % 7 ∈ {0,6}；
 * 而 project.ts 下发的是 (dayIndex + 4) % 7，21 天里有 6 天对不上——
 * 全城在过周末，HUD 上显示周二。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { isWeekendDay } from '../lib/domain/dayplan.js'

// 与 project.ts 里那一行保持同样的表达式（改那边就要改这里）。
const dayOfWeekOf = (dayNumber) => ((dayNumber - 1) + 1) % 7

test('R674：星期几与周末判断在 3 周内完全一致', () => {
  for (let dayNumber = 1; dayNumber <= 21; dayNumber += 1) {
    const byCalendar = [0, 6].includes(dayOfWeekOf(dayNumber))
    assert.equal(byCalendar, isWeekendDay(dayNumber), '第 ' + String(dayNumber) + ' 天两边不一致')
  }
})

test('R674：一周里正好两天是周末', () => {
  let weekends = 0
  for (let dayNumber = 1; dayNumber <= 7; dayNumber += 1) if (isWeekendDay(dayNumber)) weekends += 1
  assert.equal(weekends, 2)
})