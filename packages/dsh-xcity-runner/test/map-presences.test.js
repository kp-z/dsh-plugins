/**
 * R616：城市地图的在场名单（GET /game/map/presences）。
 *
 * 现场：场所详情写着"健身房 4 人"，下面却"现在没有人在这里"。
 * 原因是这个接口在 shapes.ts 里写死 `{presences: []}`，前端的 roster 永远是空的。
 * 前端读的是**顶层 place_id**（不是 location.place_id），这里一并钉住。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'
import { presencesForMap } from '../lib/adapters/slowvale/project.js'

test('R616：名单带顶层 place_id，且与角色所在地一致', () => {
  const content = new ContentRegistry()
  content.loadAll(builtinPacks())
  const world = createWorld({
    content,
    scene: 'scene.default-town',
    createdAt: '2026-01-01T00:00:00.000Z',
    taskSets: ['task.quick-fix'],
    maxAgents: 3,
  })
  const report = presencesForMap(world)
  assert.equal(report.presences.length, world.agents.length)
  for (const [index, entry] of report.presences.entries()) {
    const agent = world.agents[index]
    assert.equal(entry.role_id, agent.id)
    assert.equal(entry.name, agent.name)
    assert.equal(entry.place_id, agent.placeId, 'place_id 必须是顶层字段')
    assert.equal(typeof entry.gender, 'string')
    assert.ok(entry.appearance !== null && typeof entry.appearance === 'object')
  }
})
