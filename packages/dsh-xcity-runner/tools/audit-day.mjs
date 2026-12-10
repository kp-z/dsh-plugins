#!/usr/bin/env node
/**
 * 一天怎么过的：按小时统计每个人的吃/睡/干活/学/聊/歇，并打印"深夜不在家"比例。
 *
 * 为什么要有这个脚本：光看监控页看不出配置错在哪。R666 的"一顿饭两小时"就是这条口径抓到的
 * （吃 4.0-5.0 小时/天）。它是离线推演，不连云端、不花模型调用。
 *
 * 用法：
 *   node tools/audit-day.mjs [天数=3]
 *
 * 判读：
 *   - 吃 2-3h/天、睡 6.5-8h/天 是正常区间；明显超出就去看 life.ts 的时长上限常量。
 *   - 深夜不在家 > 0 只可能是 LATE 作息（00:00-01:00 社交），再大就是回不了家。
 */
import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'
import { step } from '../lib/sim/step.js'
import { DEFAULT_CIRCUIT } from '../lib/adapters/slowvale/stage.js'
import { homeOf } from '../lib/sim/life.js'

const days = Math.max(1, Number(process.argv[2] ?? 3) || 3)
const STEP = 20

const content = new ContentRegistry()
content.loadAll(builtinPacks())
// 场所来自适配层的地点表（和线上同一份），但落点归零：离线推演不需要真实坐标。
const places = DEFAULT_CIRCUIT.map((spec) => ({ id: spec.id, name: spec.label, asset: spec.asset, spawn: { x: 0, z: 0 } }))
const world = createWorld({
  content,
  scene: 'scene.default-town',
  createdAt: '2026-01-01T00:00:00.000Z',
  places,
  taskSets: [],
  initialAgents: 'all',
})

const tally = new Map()
function rowOf(day, name) {
  let dayMap = tally.get(day)
  if (dayMap === undefined) { dayMap = new Map(); tally.set(day, dayMap) }
  let row = dayMap.get(name)
  if (row === undefined) {
    row = { meal: 0, sleep: 0, work: 0, study: 0, social: 0, rest: 0, night: 0, awayAtNight: 0 }
    dayMap.set(name, row)
  }
  return row
}

for (let i = 0; i < 1440 * days; i += 1) {
  step(world, [], { sessionWorkers: new Set(), idleAmbient: true, selfLife: true })
  if (i % STEP !== 0) continue
  const day = Math.floor(world.tick / 1440)
  const minute = world.tick % 1440
  for (const agent of world.agents) {
    const row = rowOf(day, agent.name)
    const active = (world.activities ?? []).find((act) => act.id === agent.activityId && act.status === 'active')
    const purpose = active?.purpose
    if (purpose === 'meal' || purpose === 'sleep' || purpose === 'work' || purpose === 'study' || purpose === 'social' || purpose === 'rest') row[purpose] += 1
    if (minute < 360) {
      row.night += 1
      if (agent.placeId !== homeOf(world, agent)?.id) row.awayAtNight += 1
    }
  }
}

const hours = (samples) => ((samples * STEP) / 60).toFixed(1) + 'h'
for (const [day, dayMap] of [...tally.entries()].sort((a, b) => a[0] - b[0])) {
  console.log('=== 第 ' + String(day + 1) + ' 天 ===')
  for (const [name, row] of dayMap) {
    const night = row.night === 0 ? '-' : Math.round((row.awayAtNight / row.night) * 100) + '%'
    console.log(
      '  ' + name.padEnd(4) +
      ' 吃 ' + hours(row.meal) + '  睡 ' + hours(row.sleep) + '  干活 ' + hours(row.work) +
      '  学 ' + hours(row.study) + '  聊 ' + hours(row.social) + '  歇 ' + hours(row.rest) +
      ' | 深夜不在家 ' + night,
    )
  }
}