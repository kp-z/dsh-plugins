import assert from 'node:assert/strict'
import test from 'node:test'
import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'
import { advanceWork } from '../lib/sim/interaction.js'
import { recomputeReady } from '../lib/sim/ready.js'
import { claimTasks } from '../lib/sim/scheduler.js'

// R588：到岗才有产出。世界构造与 sim.test.js 同一套内容包。
function makeWorld() {
  const content = new ContentRegistry()
  content.loadAll(builtinPacks())
  return createWorld({ content, scene: 'scene.default-town', createdAt: '2026-01-01T00:00:00.000Z', taskSets: ['task.quick-fix'] })
}

function workingAgent(world) {
  recomputeReady(world)
  claimTasks(world)
  const agent = world.agents.find((a) => a.state === 'walking')
  agent.state = 'working'
  agent.station = agent.targetStation
  agent.targetStation = null
  agent.path = []
  return agent
}

test('R588：人在工位所在场所时，进度正常推进', () => {
  const world = makeWorld()
  const agent = workingAgent(world)
  const task = world.tasks.find((t) => t.id === agent.carrying)
  const station = world.stations.find((s) => s.id === task.station)
  agent.placeId = station.placeId
  const before = task.progress
  advanceWork(world)
  assert.ok(task.progress > before, '在岗就该推进');
})

test('R588：人不在工位所在场所，进度不动（作息与出行不是装饰）', () => {
  const world = makeWorld()
  const agent = workingAgent(world)
  const task = world.tasks.find((t) => t.id === agent.carrying)
  const station = world.stations.find((s) => s.id === task.station)
  agent.placeId = station.placeId === 'place:elsewhere' ? 'place:x' : 'place:elsewhere'
  const before = task.progress
  advanceWork(world)
  assert.equal(task.progress, before, '不在岗不该涨进度');
})