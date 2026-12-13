/**
 * R728：赴约把人砍活，但只能砍「真去得成」的约。
 *
 * 真机现场：kp 在办公室连续 18 段「干活」各只 1 分钟，planned 5/7/10/13、actual 恒为 1。
 * 原因是两处判断不一致：砍活只看「有没有到点的约」，而「去哪儿等」还要求对方醒着 + 有空座位。
 * 于是去不成的约把人一遍遍砍活在原地。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const activity = readFileSync(new URL('../src/sim/activity.ts', import.meta.url), 'utf8')
const life = readFileSync(new URL('../src/sim/life.ts', import.meta.url), 'utf8')

test('R728：砍活用的是「去得成」，不是「有到点的约就砍」', () => {
  assert.match(activity, /serviceableAppointmentOf\(world, agent\) !== null/)
  assert.doesNotMatch(activity, /dueAppointmentOf\(world, agent\) !== null/)
})

test('R728：去得成 = 对方醒着 + 有空座位（与选意图共用一份判断）', () => {
  assert.match(life, /export function serviceableAppointmentOf/)
  assert.match(life, /if \(peer === undefined \|\| isSleepingNow\(world, peer\)\) return null/)
  assert.match(life, /const stationId = socialStationId\(world, agent, peer\.id\)/)
  assert.match(life, /const appointment = serviceableAppointmentOf\(world, agent\)/)
})