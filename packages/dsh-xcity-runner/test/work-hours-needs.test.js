/**
 * R147：上班时段里，需求插队要用更高的门槛。
 *
 * 真机：工作段里 在路上 39%、干活 28%。饿了(<35) 分数 1.0 高于干活 0.65，
 * 于是需求一到就出门，一趟来回 30 分钟，一个上午离开工位四五次。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/sim/life.ts', import.meta.url), 'utf8')

test('R147：工作段用 HUNGER_URGENT，其它时段仍用 HUNGER_LOW', () => {
  assert.match(src, /const HUNGER_URGENT = 15/)
  assert.match(src, /const hungerGate = row\.part === 'work' \? HUNGER_URGENT : HUNGER_LOW/)
  assert.match(src, /if \(needs\.hunger < hungerGate \|\| \(row\.part === 'meal' && needs\.hunger < MEAL_FULL\)\)/)
})

test('R147：累了也不许在工作段躺下（ENERGY_URGENT=12）', () => {
  assert.match(src, /const ENERGY_URGENT = 12/)
  assert.match(src, /if \(needs\.energy < \(row\.part === 'work' \? ENERGY_URGENT : ENERGY_LOW\)\)/)
})