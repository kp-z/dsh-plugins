/**
 * R615：地点条目必须带 `id`。
 *
 * 前端聚合人数（GameView 的 subtreeRoleCount）：
 *   for (const [placeId, n] of placeCounts) { let e = places[placeId]; while (e) { sum[e.id] += n; e = places[e.parent_id] } }
 * 少了 id，累加键就变成 undefined，街区永远 0 人、点进去也列不出地点。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { placesOf } from '../lib/adapters/slowvale/project.js'

test('R615：每条地点都有 id，且与键一致', () => {
  const places = placesOf('place:office.tech_company_1')
  for (const [key, entry] of Object.entries(places)) {
    assert.equal(entry.id, key, '地点 ' + key + ' 的 id 必须等于键')
    assert.equal(entry.place_id, key, '地点 ' + key + ' 的 place_id 必须等于键')
  }
})

test('R615：场所挂在街区下（父链只有一层）', () => {
  const places = placesOf('place:downtown.city_gym')
  const gym = places['place:downtown.city_gym']
  assert.equal(gym.parent_id, 'place:downtown')
  assert.equal(places[gym.parent_id].parent_id, 'world_map')
})
