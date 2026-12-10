/**
 * R666：一顿饭不能吃掉整个饭点窗口。
 *
 * 三天审计（每 20 tick 采样）暴露出的问题：吃 4.0-5.0 小时/天。
 * 原因不在"爱吃"，在时长上限：venueIntent 的饭段上限是 120 分钟，
 * 于是早餐 07:31 一直吃到 09:31、午饭 12:32 吃到 14:31 —— 饭点窗口被当成饭局。
 * 上限改成和 MEAL_TICKS 一致（50 分钟）后，同一审计口径降到 2.0-3.3 小时/天，
 * 腾出来的时间落到学习/社交/休息上。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/sim/life.ts', import.meta.url), 'utf8')

test('R666：饭段上限与单顿饭时长一致，不再占满窗口', () => {
  assert.match(source, /meal: MEAL_TICKS,/)
  assert.doesNotMatch(source, /meal: 120,/)
})

test('R666：睡觉仍是整段（上限 480），没有被顺手改小', () => {
  assert.match(source, /sleep: 480,/)
})