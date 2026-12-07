/**
 * R609：在路上不算"停摆"。
 *
 * 现场：工单被派给正在别的场所的人（R607），人开始出门；看门狗却认为"没人推进"，
 * 持续 STALL_MIN_TICKS 后把单退回 ready —— 人还在路上，单已经换了主人，
 * 于是"接单 → 出门 → 弹回"无限循环，工作区里一份交付都没有。
 *
 * 这里钉住三件事：往工位所在场所走算在干；往别处走不算；到了工位干活算在干。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isTaskBeingWorked, stalledTasksOf } from '../lib/sim/recovery.js'

function fixture() {
  const station = { id: 'station.desk-a', placeId: 'place.office', capabilities: ['code'], capacity: 1 }
  const world = {
    tick: 10,
    stations: [station],
    tasks: [{
      id: 'task-1', key: 'k', set: 's', ordinal: 1, suggestedRole: null, title: 'T', description: '',
      status: 'in_progress', owner: 'agent-1', station: station.id, requires: ['code'], blockedBy: [],
      progress: 0, usage: null, attemptId: 'a1', externalId: null, createdAtTick: 1, finishedAtTick: null,
      output: null, failureReason: null,
    }],
    agents: [{
      id: 'agent-1', name: 'kp', state: 'traveling', carrying: 'task-1',
      placeId: 'place.home', travelTo: 'place.office', targetStation: null, station: null,
      position: { x: 0, z: 0 }, path: [],
    }],
  }
  const agents = new Map(world.agents.map((a) => [a.id, a]))
  return { world, agents }
}

test('R609：往工位所在场所走 = 在干（不算停摆）', () => {
  const { world, agents } = fixture()
  assert.equal(isTaskBeingWorked(world, world.tasks[0], agents), true)
  assert.deepEqual(stalledTasksOf(world), [])
})

test('R609：往别处走 = 不算在干（仍会被看门狗盯上）', () => {
  const { world, agents } = fixture()
  world.agents[0].travelTo = 'place.beach'
  assert.equal(isTaskBeingWorked(world, world.tasks[0], agents), false)
  assert.equal(stalledTasksOf(world).length, 1)
})

test('R609：到了工位在干活 = 在干', () => {
  const { world, agents } = fixture()
  const agent = world.agents[0]
  agent.state = 'working'
  agent.station = 'station.desk-a'
  agent.travelTo = null
  assert.equal(isTaskBeingWorked(world, world.tasks[0], agents), true)
})
