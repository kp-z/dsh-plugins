#!/usr/bin/env node
/**
 * R650：像一个看监控的人那样盯着这座城。
 *
 * 为什么要这个：只看工单数字，永远发现不了"三个人站在办公室不动"——
 * 那种状态在数据里完全合法。真问题是靠**连续采样对比**看出来的。
 *
 * 用法：node tools/watch-town.mjs [采样次数] [间隔秒]
 *   默认 8 次、间隔 45 秒（约 6 分钟真实时间）
 */
const times = Number(process.argv[2] ?? 8)
const gapSec = Number(process.argv[3] ?? 45)
const BASE = process.env.XCITY_BASE ?? 'http://127.0.0.1:7799/agent-world'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const lastSeen = new Map() // 名字 → { place, activity, since, stuck }
const moved = new Map() // 名字 → 换过几次

function short(place) {
  return String(place).split(' · ').pop()
}

for (let i = 0; i < times; i += 1) {
  const res = await fetch(BASE + '/api/digest')
  if (!res.ok) {
    console.error('取不到日报：HTTP ' + String(res.status))
    process.exit(1)
  }
  const body = await res.json()
  const cells = []
  for (const agent of body.agents) {
    const prev = lastSeen.get(agent.name)
    if (prev === undefined || prev.place !== agent.place || prev.activity !== agent.activity) {
      moved.set(agent.name, (moved.get(agent.name) ?? 0) + 1)
      lastSeen.set(agent.name, { place: agent.place, activity: agent.activity, since: i, stuck: 0 })
    } else {
      prev.stuck += 1
    }
    const now = lastSeen.get(agent.name)
    // 睡觉不算"卡住"：夜里一动不动是正常生活。只对非睡眠状态标计数。
    const asleep = agent.activity === '睡觉'
    if (asleep) now.stuck = 0
    const stuck = !asleep && now.stuck > 0 ? ' ×' + String(now.stuck) : ''
    cells.push(agent.name + '@' + short(agent.place) + '[' + agent.activity + ']' + stuck)
  }
  console.log('t' + String(body.tick) + ' | ' + cells.join('  '))
  if (i < times - 1) await sleep(gapSec * 1000)
}

console.log('\n这几分钟里换过几次地方/活动：')
for (const [name, count] of [...moved.entries()].sort((a, b) => a[1] - b[1])) {
  const stuck = lastSeen.get(name)?.stuck ?? 0
  const flag = stuck >= 3 ? '  ← 醒着还连续 ' + String(stuck) + ' 次没动，值得查' : ''
  console.log('  ' + name.padEnd(4) + String(count) + ' 次' + flag)
}
