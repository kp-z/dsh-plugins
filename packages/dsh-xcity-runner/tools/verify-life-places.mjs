#!/usr/bin/env node
/**
 * R573 证据脚本：跑三个游戏日，量"人到底在几个场所过日子"。
 *
 * **只读**：不写存档、不改文件，只 step 一个内存里的世界。
 * 用法：npm run build && node tools/verify-life-places.mjs
 *
 * 打印三件事：
 * 1. 每天各场所的人·分钟分布与并发峰值（办公室峰值必须 <= 3）；
 * 2. 每个居民每天的活动序列（时间 + 场所 + 在做什么），至少 5 段；
 * 3. 三条硬判据：办公室并发 <=3、每天出现的场所 >=4 种、没有人一天不挪窝。
 *
 * ## 为什么世界是"六个场所 + 无工单"
 *
 * 场所表抄的是宿主真正传进来的那张（src/index.ts 由 DEFAULT_CIRCUIT 生成）：
 * 办公室 / 公寓 / 便利店 / 餐馆 / 健身房 / 海滩。入口点在没有镜像资源时是 0,0——
 * 与宿主 spawnOf() 的退路一致（slowvale-mirror 不在时宿主拿到的也是 0,0）。
 *
 * 不派工单：这里量的是**作息与场所**，不是工单流水线。有 ready 工单时自选动作会让位给
 * 调度器（intentOptions 的第一条闸门），那会把序列变成工单流水。
 */
import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'
import { step } from '../lib/sim/step.js'
import { selfLifeCommands } from '../lib/sim/life.js'
import { activityPurposeOf } from '../lib/sim/activity-view.js'

const DAY_TICKS = 1440
const DAYS = 3
const OFFICE_LIMIT = 3

/** 宿主的那张场所表（src/adapters/slowvale/stage.ts 的 DEFAULT_CIRCUIT）。 */
const PLACES = [
  { id: 'place:office.tech_company_1', name: '科技公司 · 办公室', asset: 'company' },
  { id: 'place:residential.apartment_1', name: '公寓', asset: 'home_public' },
  { id: 'place:residential.mini_market', name: '便利店', asset: 'convenience_store' },
  { id: 'place:commercial.city_restaurant', name: '餐馆', asset: 'restaurant' },
  { id: 'place:downtown.city_gym', name: '健身房', asset: 'gym' },
  { id: 'place:outdoor.sunset_beach', name: '海滩', asset: 'beach' },
].map((place) => ({ ...place, spawn: { x: 0, z: 0 } }))

const OFFICE = PLACES[0].id
const shortOf = (placeId) => {
  const place = PLACES.find((row) => row.id === placeId)
  return place === undefined ? placeId : place.name.replace('科技公司 · ', '')
}
const hhmm = (minute) =>
  String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(Math.floor(minute % 60)).padStart(2, '0')

const content = new ContentRegistry()
content.loadAll(builtinPacks())
const world = createWorld({
  content,
  scene: 'scene.office',
  name: 'city-life',
  places: PLACES,
  createdAt: '2026-01-01T00:00:00.000Z',
})

// ── 开局：起点分散（不是五个人都站在办公室） ────────────────────────────────
console.log('== 开局（tick 0 = 00:00）==')
for (const agent of world.agents) console.log('  ' + agent.id + ' ' + agent.name + ' → ' + shortOf(agent.placeId))
const openingOffice = world.agents.filter((agent) => agent.placeId === OFFICE).length
console.log('  办公室开局人数：' + String(openingOffice) + ' / ' + String(world.agents.length) + '\n')

const labelOf = (agent) => {
  const purpose = activityPurposeOf(world, agent)
  const doing =
    purpose ?? (agent.state === 'traveling' ? '出行' : agent.state === 'walking' ? '走路' : agent.state)
  return shortOf(agent.placeId) + ' / ' + doing
}

const segments = world.agents.map(() => [])
const open = world.agents.map(() => null)
const perDay = Array.from({ length: DAYS }, () => ({
  placeMinutes: new Map(),
  peak: new Map(),
  places: new Set(),
}))

for (let tick = 0; tick < DAYS * DAY_TICKS; tick += 1) {
  step(world, selfLifeCommands(world), { selfLife: true })

  const dayIndex = Math.floor(tick / DAY_TICKS)
  const day = perDay[dayIndex]
  const crowd = new Map()
  for (const agent of world.agents) {
    crowd.set(agent.placeId, (crowd.get(agent.placeId) ?? 0) + 1)
    day.placeMinutes.set(agent.placeId, (day.placeMinutes.get(agent.placeId) ?? 0) + 1)
    day.places.add(agent.placeId)
  }
  for (const [placeId, count] of crowd) day.peak.set(placeId, Math.max(day.peak.get(placeId) ?? 0, count))

  world.agents.forEach((agent, index) => {
    const label = labelOf(agent)
    const current = open[index]
    if (current !== null && current.label === label) return
    if (current !== null) segments[index].push({ ...current, toTick: tick })
    open[index] = { day: dayIndex, fromTick: tick, label }
  })
}
const endTick = DAYS * DAY_TICKS
world.agents.forEach((_, index) => {
  const current = open[index]
  if (current !== null) segments[index].push({ ...current, toTick: endTick })
})

console.log('== 每天各场所的人·分钟分布 ==')
for (let dayIndex = 0; dayIndex < DAYS; dayIndex += 1) {
  const day = perDay[dayIndex]
  const total = DAY_TICKS * world.agents.length
  console.log('\n第 ' + String(dayIndex + 1) + ' 天（00:00–23:59，共 ' + String(total) + ' 人·分钟）')
  const rows = [...day.placeMinutes.entries()].sort((a, b) => b[1] - a[1])
  for (const [placeId, minutes] of rows) {
    const share = ((minutes / total) * 100).toFixed(1)
    console.log(
      '  ' + shortOf(placeId).padEnd(8, ' ') + String(minutes).padStart(5, ' ') + ' 人·分 ' +
        share.padStart(5, ' ') + '%  峰值 ' + String(day.peak.get(placeId) ?? 0) + ' 人',
    )
  }
  console.log('  出现的场所：' + String(day.places.size) + ' 种 —— ' + [...day.places].map(shortOf).join(' / '))
  console.log('  办公室并发峰值：' + String(day.peak.get(OFFICE) ?? 0) + ' 人')
}

console.log('\n== 每人每天的活动序列 ==')
let minSegments = Number.POSITIVE_INFINITY
let maxSegments = 0
let officePeak = 0
for (const day of perDay) officePeak = Math.max(officePeak, day.peak.get(OFFICE) ?? 0)
world.agents.forEach((agent, index) => {
  for (let dayIndex = 0; dayIndex < DAYS; dayIndex += 1) {
    const rows = segments[index].filter((row) => row.day === dayIndex)
    minSegments = Math.min(minSegments, rows.length)
    maxSegments = Math.max(maxSegments, rows.length)
    console.log('\n' + agent.id + ' ' + agent.name + ' · 第 ' + String(dayIndex + 1) + ' 天：' + String(rows.length) + ' 段')
    for (const row of rows) {
      const fromMinute = row.fromTick % DAY_TICKS
      const toMinute = row.toTick % DAY_TICKS
      const tail = toMinute === 0 && row.toTick > row.fromTick ? '24:00' : hhmm(toMinute)
      console.log('  ' + hhmm(fromMinute) + '–' + tail + '  ' + row.label)
    }
  }
})

console.log('\n== 判据 ==')
const placesPerDay = perDay.map((day) => day.places.size)
const officeOk = officePeak <= OFFICE_LIMIT
const varietyOk = placesPerDay.every((count) => count >= 4)
const movedOk = world.agents.every((_, index) =>
  perDay.every((__, dayIndex) => {
    const rows = segments[index].filter((row) => row.day === dayIndex)
    return new Set(rows.map((row) => row.label.split(' / ')[0])).size >= 2
  }),
)
const openingOk = openingOffice < world.agents.length
console.log('  开局不挤在办公室：' + (openingOk ? '✅ 办公室 ' + String(openingOffice) + ' 人' : '❌ 办公室 ' + String(openingOffice) + ' 人'))
console.log('  办公室同一时刻 <= ' + String(OFFICE_LIMIT) + ' 人：' + (officeOk ? '✅ 峰值 ' + String(officePeak) + ' 人' : '❌ 峰值 ' + String(officePeak) + ' 人'))
console.log('  每天出现 >= 4 种场所：' + (varietyOk ? '✅ ' + placesPerDay.join(' / ') : '❌ ' + placesPerDay.join(' / ')))
console.log('  每人每天都挪窝（>=2 个场所）：' + (movedOk ? '✅' : '❌'))
console.log('  每天每人段数：' + String(minSegments) + '–' + String(maxSegments) + '（要求 >=5）')
const allOk = openingOk && officeOk && varietyOk && movedOk && minSegments >= 5
console.log('  结论：' + (allOk ? '通过' : '未通过'))
process.exitCode = allOk ? 0 : 1