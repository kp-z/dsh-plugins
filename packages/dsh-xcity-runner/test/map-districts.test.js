/**
 * R613/R614：城市地图能显示、能点开的前提。
 *
 * 现场：地图六个点全是「某处」，点进去还报 `[surface_render] placeToScene 缺少 placeId`。
 * 两个根因（都在前端产物里，读过才确认）：
 * 1. 地点名取的是 entry.full_name（只给 name 时全名 undefined → 回落"某处"）；
 * 2. 街区 id 必须同时登记场景映射（scene_by_place），否则渲染直接抛错。
 *
 * 这里钉住这两条，避免以后又把字段删掉。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { placesOf } from '../lib/adapters/slowvale/project.js'
import { sceneByPlace } from '../lib/adapters/slowvale/scene-key.js'

test('R614：场所与街区都带 full_name（地图名字取的是它）', () => {
  const places = placesOf('place:office.tech_company_1')
  for (const id of ['place:office', 'place:residential', 'place:commercial', 'place:downtown', 'place:outdoor', 'place:agriculture']) {
    assert.ok(places[id] !== undefined, '街区 ' + id + ' 必须在拓扑里')
    assert.equal(typeof places[id].full_name, 'string', '街区 ' + id + ' 必须有 full_name')
    assert.ok(String(places[id].full_name).length > 0)
  }
  // R700：办公室改名 Lumon公司（用户要求的公司名）。名字变了，full_name 这条规则没变。
  assert.equal(places['place:office.tech_company_1'].full_name, 'Lumon公司')
})

test('R613：每个街区都能解析出场景（否则地图渲染报 placeToScene 缺少 placeId）', () => {
  for (const id of ['place:office', 'place:residential', 'place:commercial', 'place:downtown', 'place:outdoor', 'place:agriculture']) {
    assert.equal(typeof sceneByPlace[id], 'string', '街区 ' + id + ' 必须登记场景映射')
  }
})

test('R614：街区把自己的场所挂在下面', () => {
  const places = placesOf('place:downtown.city_gym')
  assert.equal(places['place:downtown.city_gym'].parent_id, 'place:downtown')
  assert.equal(places['place:office.tech_company_1'].parent_id, 'place:office')
})
