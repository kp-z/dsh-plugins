#!/usr/bin/env node
/**
 * R645：把"这座城最近都在干什么"摊开看。
 *
 * 数据来源是**真机**的 `/api/game/logs/recent`（居民真实的活动与决策理由），
 * 不是另外跑一遍模拟——跑模拟得到的只是内核默认行为，看不到他们为什么这么过。
 *
 * 用法：node tools/life-composition.mjs [条数] [基地址]
 *   默认 200 条、http://127.0.0.1:7788
 */
const limit = Number(process.argv[2] ?? 200)
const base = process.argv[3] ?? 'http://127.0.0.1:7788'

const res = await fetch(base + '/api/game/logs/recent?limit=' + String(limit))
if (!res.ok) {
  console.error('取不到日志：HTTP ' + String(res.status) + '（隧道/世界没起？）')
  process.exit(1)
}
const body = await res.json()
const rows = body.entries ?? body.logs ?? []

const acts = new Map()
const reasons = []
for (const row of rows) {
  const name = row.phase?.name
  if (typeof name === 'string' && name !== '') {
    const key = name.split(' · ')[0]
    acts.set(key, (acts.get(key) ?? 0) + 1)
  }
  const reason = row.decision?.reason
  if (typeof reason === 'string' && reason.trim() !== '') reasons.push(reason.trim())
}

const total = [...acts.values()].reduce((a, b) => a + b, 0)
console.log('样本：' + String(rows.length) + ' 条记录，其中 ' + String(total) + ' 条带活动')
for (const [kind, n] of [...acts.entries()].sort((a, b) => b[1] - a[1])) {
  console.log('  ' + kind.padEnd(6) + String(n).padStart(4) + '  ' + String(Math.round((n / total) * 100)).padStart(3) + '%')
}
// R646：按游戏时钟分桶，看"一天里几点在干嘛"。日志里每条都带 modern_time（HH:mm），
// 这比"总体占比"更有用：能看出几点城市是活的、几点是死的。
const byHour = new Map()
for (const row of rows) {
  const name = row.phase?.name
  const clock = row.game_time?.modern_time
  if (typeof name !== 'string' || typeof clock !== 'string') continue
  const hour = String(Number(clock.slice(0, 2)))
  const bucket = byHour.get(hour) ?? new Map()
  const kind = name.split(' · ')[0]
  bucket.set(kind, (bucket.get(kind) ?? 0) + 1)
  byHour.set(hour, bucket)
}
console.log('\n一天的时间分布（按游戏时钟）：')
for (const hour of [...byHour.keys()].sort((a, b) => Number(a) - Number(b))) {
  const bucket = byHour.get(hour)
  const parts = [...bucket.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => k + '×' + String(n))
  console.log('  ' + hour.padStart(2, '0') + ' 点  ' + parts.join('  '))
}

console.log('\n最近的决策理由（他们自己说的）：')
for (const reason of reasons.slice(-10)) console.log('  · ' + reason.slice(0, 60))
