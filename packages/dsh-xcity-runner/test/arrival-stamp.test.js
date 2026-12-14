/**
 * R150：账本要把「一趟 54 分钟」拆成移动与走位/等待。
 *
 * 真机：工作段内出发的出行每趟 54 分钟，其中跨场所移动只有 15 分钟，其余是黑盒。
 * 落地时刻（agent.arrivedAt → activity.arrivedAt）让投影能按真实时刻切开。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const travel = readFileSync(new URL('../src/sim/travel.ts', import.meta.url), 'utf8')
const activity = readFileSync(new URL('../src/sim/activity.ts', import.meta.url), 'utf8')
const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R150：落地写 arrivedAt，活动开始时代入并清空', () => {
  assert.match(travel, /agent\.arrivedAt = world\.tick/)
  assert.match(activity, /activity\.arrivedAt = agent\.arrivedAt/)
  assert.match(activity, /agent\.arrivedAt = undefined/)
})

test('R150：投影用落地时刻切 walk / inside，老记录退回估算', () => {
  assert.match(index, /const arrive = after\.arrivedAt/)
  assert.match(index, /const walk = arrive === undefined \? Math\.min\(gap, TRAVEL_TICKS_FOR_LEDGER\) : Math\.max\(0, arrive - end\)/)
  assert.match(index, /inside: Math\.max\(0, gap - walk\)/)
})