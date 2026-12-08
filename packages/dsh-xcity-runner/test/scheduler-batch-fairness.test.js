/**
 * R642：同批公平不能把人**永久**锁住。
 *
 * 现场：一批 7 张单、4 个人。头 4 张干完之后，"本批每人只拿一张"的记账没用完 —
 * 它把已完成的单也算在 owner 名下（完工不清 owner），于是 4 个人全被记成"有单在身"，
 * 剩下 3 张永久停在 ready，提示还写着「他们此刻在忙/在睡」（其实早就闲了）。
 *
 * 这条用例钉住：同批里**已结束**的单不再占用公平名额。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'
import { claimTasks } from '../lib/sim/scheduler.js'

function makeWorld() {
  const content = new ContentRegistry()
  content.loadAll(builtinPacks())
  return createWorld({ content, scene: 'scene.default-town', createdAt: '2026-01-01T00:00:00.000Z', taskSets: ['task.town-inspection'] })
}

test('R642：同批已完成的单不再占用"每人一张"的名额', () => {
  const world = makeWorld()
  const agent = world.agents[0]
  const batchTick = world.tasks[0].createdAtTick
  // 造两张同批单：一张已完成（owner 仍是这个人），一张 ready。
  const doneTask = world.tasks[0]
  doneTask.status = 'done'
  doneTask.owner = agent.id
  doneTask.createdAtTick = batchTick
  const readyTask = world.tasks.find((row) => row.id !== doneTask.id)
  assert.ok(readyTask, '需要第二张单')
  readyTask.status = 'ready'
  readyTask.owner = null
  readyTask.createdAtTick = batchTick

  const workers = new Set([agent.id])
  const outcome = claimTasks(world, workers)
  assert.equal(outcome.claims.length + outcome.stalled.filter((s) => s.reason === 'no-station').length > 0, true)
  // 关键：**不能**因为"这人今天/本批干过一张"就把它判成没空。
  const blockedByFairness = outcome.stalled.some((row) => row.taskId === readyTask.id && /还没拿过单/.test(row.detail))
  assert.equal(blockedByFairness, false, '已完成的同批单不该继续挡住他')
})
