/**
 * R607：工位在别的场所时，派单 + 先出门。
 *
 * 现场（夜间）：五个人全空闲、全有资格，工单却整夜停在 ready。
 * 原因不是没人可派，而是 R573 的守卫"工位在别的场所就不派，等他按作息走回去"——
 * 夜里没人回办公室，于是一张单也派不出去。
 *
 * 新口径：照样接单，人用现成的出行机制走过去，到了再干（pendingActivity 重放）。
 * 这里钉住三件事：接了、状态是 traveling、待办活动是"到了干活"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'
import { claimTasks } from '../lib/sim/scheduler.js'

function makeWorld() {
  const content = new ContentRegistry()
  content.loadAll(builtinPacks())
  const world = createWorld({
    content,
    scene: 'scene.default-town',
    createdAt: '2026-01-01T00:00:00.000Z',
    taskSets: ['task.quick-fix'],
    maxAgents: 1,
  })
  world.tick = 0
  return world
}

test('R607：工位在别的场所也接单，人先走过去', () => {
  const world = makeWorld()
  const task = world.tasks[0]
  assert.ok(task !== undefined)
  task.status = 'ready'
  task.owner = null
  task.blockedBy = []
  world.tasks = [task]

  const agent = world.agents[0]
  const station = world.stations.find((s) => task.requires.every((need) => s.capabilities.includes(need)))
  assert.ok(station, '默认小镇应当有能承载这张单的工位')

  // 造第二个场所，把工位挪过去：这就是"夜里人在家、工位在办公室"的现场。
  // 默认小镇只有一个场所，所以这里显式补一个——测的是跨场所那条路，不是内容包。
  const home = { ...world.places[0], id: 'place.test-home', name: '测试公寓' }
  world.places = [...world.places, home]
  station.placeId = world.places[0].id
  agent.placeId = home.id
  agent.state = 'idle'
  agent.carrying = null

  const outcome = claimTasks(world)

  assert.equal(outcome.claims.length, 1, '应当接单，而不是干等')
  assert.equal(agent.carrying, task.id, '人身上要挂着这张单')
  assert.equal(task.status, 'in_progress')
  assert.equal(agent.state, 'traveling', '应当先出门')
  assert.equal(agent.travelTo, station.placeId, '目的地是工位所在的场所')
  assert.equal(agent.placeId, home.id, '落地前仍在原地')
  assert.equal(agent.pendingActivity?.kind, 'work', '到了之后要干活')
  assert.equal(agent.pendingActivity?.trigger?.kind, 'task', '待办活动要记住这是工单')
})

test('R607：同一个场所时不走出行那条路（老行为不变）', () => {
  const world = makeWorld()
  const task = world.tasks[0]
  task.status = 'ready'
  task.owner = null
  task.blockedBy = []
  world.tasks = [task]
  const agent = world.agents[0]
  const station = world.stations.find((s) => task.requires.every((need) => s.capabilities.includes(need)))
  agent.placeId = station.placeId
  agent.state = 'idle'
  agent.carrying = null

  const outcome = claimTasks(world)
  assert.equal(outcome.claims.length, 1)
  assert.equal(agent.state, 'walking', '同场所仍然是在场所内走到工位')
})
