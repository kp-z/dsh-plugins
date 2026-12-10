/**
 * R678：下发的星期几，名字和作息表的周末必须是同一天。
 *
 * 页面实测（2026-12-10，day_number 100）：前端把 0 显示成周一、5 显示成周六、6 显示成周日。
 * 作息表的周末是 dayNumber % 7 ∈ {0, 6}。所以下发的值必须让这两件事重合。
 * 上一版用 (dayIndex+1)%7，数值上"像是"对齐，实际把周末挪到了周二 —— 这次用名字钉住。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { isWeekendDay } from '../lib/domain/dayplan.js'

const NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
// 与 project.ts 里那一行保持同一表达式。
const dayOfWeekOf = (dayNumber) => (dayNumber - 1) % 7

test('R678：作息说休息的那天，前端显示的是周六或周日', () => {
  for (let dayNumber = 1; dayNumber <= 21; dayNumber += 1) {
    const name = NAMES[dayOfWeekOf(dayNumber)]
    const shownWeekend = name === '周六' || name === '周日'
    assert.equal(shownWeekend, isWeekendDay(dayNumber), '第 ' + String(dayNumber) + ' 天：作息周末=' + String(isWeekendDay(dayNumber)) + '，显示 ' + name)
  }
})

test('R678：工作日不能显示成周末', () => {
  for (let dayNumber = 1; dayNumber <= 14; dayNumber += 1) {
    if (isWeekendDay(dayNumber)) continue
    const name = NAMES[dayOfWeekOf(dayNumber)]
    assert.ok(name !== '周六' && name !== '周日', '第 ' + String(dayNumber) + ' 天是工作日，却显示 ' + name)
  }
})