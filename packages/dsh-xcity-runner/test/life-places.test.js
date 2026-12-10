/**
 * R573：分场所过日子。
 *
 * 现场：五个居民**全天都在办公室**——活动在换（work/study/meal/social），地点从来没换过。
 * 根因不是选择器写得差，而是选择器里根本没有"场所"：站点只在默认场所，人也就只在默认场所生活。
 *
 * 这里钉六件事：
 * 1. 开局按作息分散（不是五个人都站在办公室）；
 * 2. 到饭点出门去饭馆，回家睡觉——**场所变了**，而不只是活动名变了；
 * 3. 办公室里最多 3 人，第 4 个人在家干活（不要一屋子人）；
 * 4. 跨场所必须先出行，落地后才真的开始做（不瞬移）；
 * 5. 一城一地的老世界一个字都不变（R532 的床位门槛仍在）；
 * 6. 跑一整天：办公室并发峰值 ≤3，且至少出现 4 种场所。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'
import { step } from '../lib/sim/step.js'
import { chooseLife, crowdOf, selfLifeCommands } from '../lib/sim/life.js'
import { activityPurposeOf } from '../lib/sim/activity-view.js'
import { TRAVEL_TICKS } from '../lib/sim/travel.js'

const content = new ContentRegistry()
content.loadAll(builtinPacks())

/** 宿主那张场所表（六个场所，与 src/index.ts 传进去的是同一张）。 */
const PLACES = [
  { id: 'place:office.tech_company_1', name: '办公室', asset: 'company' },
  { id: 'place:residential.apartment_1', name: '公寓', asset: 'home_public' },
  { id: 'place:residential.mini_market', name: '便利店', asset: 'convenience_store' },
  { id: 'place:commercial.city_restaurant', name: '餐馆', asset: 'restaurant' },
  { id: 'place:downtown.city_gym', name: '健身房', asset: 'gym' },
  { id: 'place:outdoor.sunset_beach', name: '海滩', asset: 'beach' },
].map((place) => ({ ...place, spawn: { x: 0, z: 0 } }))

const OFFICE = PLACES[0].id
const HOME = PLACES[1].id
const MEAL_PLACES = [PLACES[3].id, PLACES[2].id]

/** 一座城：六处场所、五个人。 */
function city() {
  return createWorld({ content, scene: 'scene.office', name: 'city', places: PLACES, createdAt: '2026-01-01T00:00:00.000Z' })
}

/** 一城一地（老内容包/老世界的口径）。 */
function town() {
  return createWorld({
    content,
    scene: 'scene.office',
    name: 'town',
    places: [{ id: OFFICE, name: '办公室', asset: 'company', spawn: { x: 0, z: 0 } }],
    createdAt: '2026-01-01T00:00:00.000Z',
  })
}

/** 被测的那位：站着、没单、没有活动——即 available() 认的那个人。 */
function subjectOf(world, index = 0) {
  const agent = world.agents[index]
  assert.ok(agent, '场景里至少要有这么多个角色')
  agent.state = 'idle'
  agent.station = null
  agent.targetStation = null
  agent.path = []
  agent.carrying = null
  agent.activityUntil = undefined
  agent.needs = { hunger: 70, energy: 90, social: 90 }
  return agent
}

test('R573：开局按作息分散——没有人从办公室开始', () => {
  const world = city()
  const office = world.agents.filter((agent) => agent.placeId === OFFICE)
  assert.equal(office.length, 0, '00:00 的办公室不该有人：实际 ' + JSON.stringify(office.map((agent) => agent.name)))
  const distinct = new Set(world.agents.map((agent) => agent.placeId))
  assert.ok(distinct.size >= 2, '开局就该分散在不同场所，实际只有 ' + JSON.stringify([...distinct]))
  for (const agent of world.agents) {
    // 落点必须是**那个场所自己的坐标**：公寓不在办公室那张网格上。
    const place = world.places.find((row) => row.id === agent.placeId)
    assert.ok(place, agent.id + ' 的场所要能在场所表里查回来')
    assert.deepEqual(agent.position, place.spawn)
  }
})

test('R573：到饭点出门去饭馆（不是办公室的茶水间）', () => {
  const world = city()
  world.tick = 7 * 60 + 30 // agent-1 是常规作息：07:00–09:00 早饭
  const agent = subjectOf(world)
  agent.placeId = OFFICE // 假设他这会儿就在办公室

  const intent = chooseLife(world, agent)
  assert.equal(intent?.purpose, 'meal', '到饭点该吃饭')
  assert.equal(intent?.stationId, null, '饭馆没有任何站点：人到场就是到场了')
  assert.ok(MEAL_PLACES.includes(intent.placeId), '该去餐馆或便利店，实际 ' + String(intent?.placeId))
  assert.notEqual(intent?.placeId, OFFICE, '不能在办公室解决')
})

test('R573：夜里回家睡——有家就不抢公共床位', () => {
  const world = city()
  world.tick = 23 * 60 + 30 // 常规作息 23:00 起睡
  const agent = subjectOf(world)
  agent.placeId = OFFICE
  agent.needs = { hunger: 90, energy: 70, social: 90 } // 不困，但有家就该回去

  const intent = chooseLife(world, agent)
  assert.equal(intent?.purpose, 'sleep')
  assert.equal(intent?.placeId, HOME, '睡觉必须回公寓，不是睡在办公室的休息区')
  assert.equal(intent?.stationId, null)
})

// R668：判据从"屋里够 3 个人"改成"工位真的没有了"。
// 原口径下 5 个人的城里天天有 2 个人"在家干活"，理由写着"办公室坐满了"——办公室有 28 个工位。
// 这里把工位截成 3 个，表达的才是"坐满了"本身。
test('R573：工位真的全被占 → 第 4 个人在家干活', () => {
  const world = city()
  world.stations = world.stations.slice(0, 3)
  world.tick = 10 * 60 // 常规作息：09:00–12:00 上班
  const sitters = world.agents.slice(1, 4)
  for (const [index, sitter] of sitters.entries()) {
    sitter.placeId = OFFICE
    sitter.state = 'working'
    sitter.station = world.stations[index].id
  }
  assert.equal(crowdOf(world, OFFICE), 3, '先摆满三个人')
  const me = subjectOf(world)
  me.placeId = HOME

  const intent = chooseLife(world, me)
  assert.equal(intent?.purpose, 'work', '上班的点仍然要干活')
  assert.equal(intent?.placeId, HOME, '办公室满了就回家干，不能挤进去')
  assert.match(intent.reason, /坐满|没空位/)
})

test('R573：跨场所先出行，落地才真的开始做（不瞬移）', () => {
  const world = city()
  world.tick = 7 * 60 + 30
  const agent = subjectOf(world)
  agent.placeId = OFFICE
  agent.position = { x: 0, z: 0 }

  const command = selfLifeCommands(world).find((row) => row.agentId === agent.id)
  assert.ok(command, '饭点应当有一条自派命令')
  const target = command.placeId
  assert.ok(target !== undefined && target !== OFFICE, '命令必须点名目的场所')

  step(world, [command])
  assert.equal(agent.state, 'traveling', '跨场所必须先出行')
  assert.equal(agent.travelTo, target)
  assert.equal(agent.placeId, OFFICE, '路上还没换场所——不许瞬移')

  for (let i = 0; i < TRAVEL_TICKS + 2; i += 1) step(world, [])
  assert.equal(agent.placeId, target, '到点换场所')
  assert.equal(agent.travelTo, undefined, '路上状态要清掉')
  assert.equal(activityPurposeOf(world, agent), 'meal', '落地后真的要开始吃饭（不是走一趟就回来）')
  assert.equal(agent.station, null, '饭馆没有站点')
})

test('R573：一城一地的老世界没有"家"可回——睡觉仍走 R532 的床位门槛', () => {
  const world = town()
  world.tick = 23 * 60 + 30
  const agent = subjectOf(world)
  agent.needs = { hunger: 90, energy: 70, social: 90 } // 不困
  assert.notEqual(chooseLife(world, agent)?.purpose, 'sleep', '没有家时仍走 R532：睡饱的人夜里不占床')

  const sleepy = subjectOf(world)
  sleepy.needs = { hunger: 90, energy: 40, social: 90 }
  const intent = chooseLife(world, sleepy)
  assert.equal(intent?.purpose, 'sleep', '困了照旧去休息位')
  assert.ok(intent.stationId, '一城一地仍然是"睡在站点的床上"')
  assert.equal(intent.placeId, undefined, '不会凭空点名一个场所')
})

test('R573：跑一整天——办公室里不会超过工位数，且至少出现 4 种场所', () => {
  const world = city()
  const seats = world.stations.filter((s) => s.placeId === OFFICE).length
  let officePeak = 0
  const seen = new Set()
  for (let tick = 0; tick < 1440; tick += 1) {
    step(world, selfLifeCommands(world), { selfLife: true })
    officePeak = Math.max(officePeak, crowdOf(world, OFFICE))
    for (const agent of world.agents) seen.add(agent.placeId)
  }
  assert.ok(officePeak <= seats, '办公室里不会超过工位数 ' + String(seats) + '，实际峰值 ' + String(officePeak))
  assert.ok(seen.size >= 4, '一天里至少要在 4 种场所过日子，实际 ' + JSON.stringify([...seen]))
  // 没有人一整天不挪窝。
  for (const agent of world.agents) {
    const places = new Set((world.activities ?? []).filter((row) => row.agentId === agent.id).map((row) => row.placeId))
    assert.ok(places.size >= 2, agent.id + ' 一天里只待过 ' + JSON.stringify([...places]))
  }
})