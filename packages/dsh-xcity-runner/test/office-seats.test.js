/**
 * R668："办公室坐满了"要按座位算，不是按人头算。
 *
 * 现场：办公室里只有 3 个人，第 4、第 5 个人却被赶回家"干活"，理由写着"办公室坐满了"。
 * 办公室有 28 个工位——话是假的。R573 的 OFFICE_CROWD_LIMIT=3 是为 56 个人的城防挤，
 * 但工位数量本身就是天花板，不需要再叠一个人头阈值。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'
import { chooseLife } from '../lib/sim/life.js'

const HOME = 'place:home'
const OFFICE = 'place:office'
const PLACES = [
  { id: OFFICE, name: '办公室', asset: 'company', spawn: { x: 0, z: 0 } },
  { id: HOME, name: '公寓', asset: 'home_public', spawn: { x: 0, z: 0 } },
]

function city(stationCount) {
  const content = new ContentRegistry()
  content.loadAll(builtinPacks())
  const world = createWorld({ content, scene: 'scene.office', name: 'city', places: PLACES, createdAt: '2026-01-01T00:00:00.000Z' })
  world.stations = []
  for (let i = 0; i < stationCount; i += 1) {
    world.stations.push({ id: 'station.desk-' + i, placeId: OFFICE, kind: 'desk', capacity: 1, capabilities: ['code'], x: 0, z: 0 })
  }
  return world
}

test('R668：工位还有空 → 站在家的人去办公室，而不是在家干活', () => {
  const world = city(6)
  world.tick = 10 * 60
  const sitters = world.agents.slice(1, 4)
  for (const [index, sitter] of sitters.entries()) {
    sitter.placeId = OFFICE
    sitter.state = 'working'
    sitter.station = world.stations[index].id
  }
  const me = world.agents[0]
  me.placeId = HOME
  me.state = 'idle'
  me.station = null
  me.activityId = undefined
  me.needs = { hunger: 90, energy: 90, social: 90 }

  const intent = chooseLife(world, me)
  assert.equal(intent?.purpose, 'work', '上班的点要干活')
  assert.equal(intent?.placeId, OFFICE, '还有工位就该去办公室，不能在家"干活"')
})

test('R668：工位真的坐满了 → 才在家干活', () => {
  const world = city(3)
  world.tick = 10 * 60
  const sitters = world.agents.slice(1, 4)
  for (const [index, sitter] of sitters.entries()) {
    sitter.placeId = OFFICE
    sitter.state = 'working'
    sitter.station = world.stations[index].id
  }
  const me = world.agents[0]
  me.placeId = HOME
  me.state = 'idle'
  me.station = null
  me.activityId = undefined
  me.needs = { hunger: 90, energy: 90, social: 90 }

  const intent = chooseLife(world, me)
  assert.equal(intent?.placeId, HOME, '一个空位都没有时才在家干')
})