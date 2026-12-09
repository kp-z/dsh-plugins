#!/usr/bin/env node
/**
 * R657：把某个居民**这一天**的时间线拉出来。
 *
 * 用途：判断"生活是否真实"不能只看占比，要看**顺序**——
 * 他几点出门、先去哪儿、跟谁说了话、什么时候回家。
 *
 * 用法：node tools/day-timeline.mjs [名字] [条数]
 */
const who = process.argv[2] ?? 'kp'
const limit = Number(process.argv[3] ?? 400)
const BASE = process.env.XCITY_GAME ?? 'http://127.0.0.1:7788'

const res = await fetch(BASE + '/api/game/logs/recent?limit=' + String(limit))
if (!res.ok) {
  console.error('取不到日志：HTTP ' + String(res.status))
  process.exit(1)
}
const body = await res.json()
const rows = body.entries ?? body.logs ?? []

const mine = rows
  .map((row) => ({
    clock: row.game_time?.modern_time,
    day: row.game_time?.day_number,
    text: row.phase?.name
      ?? row.decision?.reason
      ?? (Array.isArray(row.phase?.items) ? row.phase.items.map((i) => i.text).filter(Boolean).join(' ') : undefined),
  }))
  .filter((row) => typeof row.text === 'string' && row.text.includes(who) && typeof row.clock === 'string')
  .sort((a, b) => (a.day - b.day) || a.clock.localeCompare(b.clock))

let lastDay = null
for (const row of mine) {
  if (row.day !== lastDay) {
    console.log('\n—— 第 ' + String(row.day) + ' 天 ——')
    lastDay = row.day
  }
  console.log('  ' + row.clock + '  ' + row.text.slice(0, 70))
}
console.log('\n共 ' + String(mine.length) + ' 条与「' + who + '」相关的记录')
