/**
 * R649：卡在 talking、但身上已经没有活动的人，要放回 idle。
 *
 * 现场（真机连续观察 8 分钟）：5 个居民里有 3 个一直停在
 * `state: 'talking'` + `activityId: undefined` —— 不走、不做、也不睡，像三座雕像。
 * 活动结束只清 activity 字段，状态却留在 talking；而"重新安排生活"只在活动结束时触发，
 * 于是这些人再也不会被叫醒。
 *
 * 判据要保守：**只有 talking**（这是双人活动挂在单人身上的唯一取值），
 * 且没有任何活动痕迹、手上也没押着工单，才复位。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { repairOrphanStates } from '../lib/sim/recovery.js'

function agentOf(overrides = {}) {
  return { id: 'agent-1', name: '甲', state: 'talking', station: 'station.x', carrying: null, ...overrides }
}

test('R649：talking 且没有活动 → 复位成 idle', () => {
  const world = { agents: [agentOf()], tick: 0 }
  assert.deepEqual(repairOrphanStates(world), ['agent-1'])
  assert.equal(world.agents[0].state, 'idle')
  assert.equal(world.agents[0].station, null)
})

test('R649：还在聊的人（有 activityId）不许被复位', () => {
  const world = { agents: [agentOf({ activityId: 'act-1', activityUntil: 999 })], tick: 0 }
  assert.deepEqual(repairOrphanStates(world), [])
  assert.equal(world.agents[0].state, 'talking')
})

test('R649：押着工单的人不动（他在干活，只是状态不是 talking）', () => {
  const world = { agents: [agentOf({ state: 'working', carrying: 'task-1' })], tick: 0 }
  assert.deepEqual(repairOrphanStates(world), [])
  assert.equal(world.agents[0].state, 'working')
})
