/**
 * R660：每个人有**自己的**家。
 *
 * 用户一眼看出来的问题：五个人晚上睡在同一个房间。
 * 根因：世界只登记了一栋公寓（DEFAULT_CIRCUIT），而家又用 pickVenue 挑
 * 「最久没去过的那一家」—— 只有一个家时所有人都睡那儿；有多个家时会轮流睡遍全城。
 *
 * 用例用合成世界：places 认的是 asset（home_public / unit_*_bedroom / bedroom），
 * 这正是内容包与世界组装时给的那份形状。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { homeOf } from '../lib/sim/life.js'
import { placeRoleOf } from '../lib/domain/dayplan.js'

const HOMES = [
  { id: 'place:residential.apartment_1', asset: 'home_public' },
  { id: 'place:residential.apartment_2', asset: 'unit_two_bedroom' },
  { id: 'place:residential.apartment_3', asset: 'unit_three_bedroom' },
  { id: 'place:residential.apartment_4', asset: 'unit_one_bedroom' },
  { id: 'place:residential.apartment_5', asset: 'bedroom' },
]

function worldWith(places) {
  return { places, agents: [] }
}

test('R660：卧室户型也认作"家"（否则新加的房子认不出来）', () => {
  for (const place of HOMES) assert.equal(placeRoleOf(place), 'home', place.id)
})

test('R660：同一个人的家永远不变（不是轮流睡遍全城）', () => {
  const world = worldWith(HOMES)
  const agent = { id: 'agent-2' }
  const first = homeOf(world, agent)?.id
  assert.ok(first, '必须能取到自己的家')
  for (let i = 0; i < 10; i += 1) assert.equal(homeOf(world, agent)?.id, first)
})

test('R660：五个人各住各家（不再挤同一间）', () => {
  const world = worldWith(HOMES)
  const mine = ['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5'].map((id) => homeOf(world, { id })?.id)
  assert.equal(new Set(mine).size, 5, '五个人的家应当两两不同，实际：' + mine.join(', '))
})

test('R660：房子比人少时按取模分摊，不会取到 null', () => {
  const world = worldWith(HOMES.slice(0, 2))
  for (const id of ['agent-1', 'agent-2', 'agent-3']) {
    assert.ok(homeOf(world, { id })?.id, id + ' 也该有个家')
  }
})