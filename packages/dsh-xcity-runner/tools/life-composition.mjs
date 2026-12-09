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
console.log('\n最近的决策理由（他们自己说的）：')
for (const reason of reasons.slice(-10)) console.log('  · ' + reason.slice(0, 60))
