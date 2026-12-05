/**
 * 小聊（task-78）：同场所两个人会搭话，而且**不许刷屏**。
 *
 * 这条测试盯的是"这件事真的会发生"，不是"函数算得对"：
 *   · 跑一个游戏日，真的有人开口（否则等于没实现）；
 *   · 同一对人一天 ≤2 次、间隔 ≥PAIR_MIN_GAP_TICKS（否则就是刷屏）；
 *   · 说话进了活动账本（/api/game/logs/recent 的唯一数据源）——decision 行就是原话；
 *   · 配对（谁对谁说）由 sim 给，app 不用猜。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'
import { logsOf } from '../lib/adapters/slowvale/logs.js'
import { dispatchComms } from '../lib/sim/comms.js'
import {
  PAIR_DAILY_MAX,
  PAIR_MIN_GAP_TICKS,
  SMALLTALK_SKILL,
  advanceSmallTalk,
  spokenSince,
} from '../lib/sim/smalltalk.js'

/** 一个"人都挤在同一处、都闲着"的世界——最容易刷屏的场面。 */
function makeWorld({ seed = 7, count = 3 } = {}) {
  const content = new ContentRegistry()
  content.loadAll(builtinPacks())
  const world = createWorld({ content, scene: 'scene.default-town', createdAt: '2026-01-01T00:00:00.000Z' })
  world.seed = seed
  world.agents = world.agents.slice(0, count)
  const placeId = world.places?.[0]?.id ?? 'place:office.tech_company_1'
  for (const agent of world.agents) {
    agent.placeId = placeId
    agent.state = 'idle'
    agent.station = null
    agent.targetStation = null
    agent.path = []
    agent.carrying = null
    agent.activityId = undefined
    agent.activityUntil = undefined
  }
  world.activities = []
  world.activitySeq = 0
  return { world, placeId }
}

/**
 * 跑一天（1440 tick）。每 tick 让**一个人刚结束一段活动**（这就是"完成一段活动后"的触发条件），
 * 其余状态不动——不借 life.ts 的作息，避免这条测试被另一条改动带偏。
 */
function runDay(world, drive = advanceSmallTalk) {
  const chats = []
  for (let i = 0; i < 1440; i += 1) {
    world.tick = 7 * 60 + i
    const agent = world.agents[i % world.agents.length]
    // 一条"刚结束的工作"：给触发条件用，日志里也有正常的水位（不要 NaN 的 record_entry_id）。
    const logSeq = (world.logSeq ?? 0) + 2
    world.logSeq = logSeq
    world.activities.push({
      id: 'act-pre-' + String(i),
      agentId: agent.id,
      kind: 'work',
      placeId: agent.placeId,
      stationId: null,
      status: 'completed',
      startedAt: world.tick - 10,
      startedLogSeq: logSeq - 1,
      endsAt: world.tick,
      endedAt: world.tick,
      endedLogSeq: logSeq,
    })
    // 只留最近 30 tick 的"前一段活动"：这条测试关心的是小聊，工作记录越少越好看。
    const cutoff = world.tick - 30
    world.activities = world.activities.filter((item) => item.skill === SMALLTALK_SKILL || item.startedAt >= cutoff)
    if (drive === advanceSmallTalk) {
      for (const turn of advanceSmallTalk(world)) chats.push(turn)
    } else {
      drive(world)
    }
  }
  return chats
}

/** 账本里的小聊条目，按"同一 tick 一对人"合并。 */
function chatPairs(world) {
  const byTick = new Map()
  for (const activity of world.activities.filter((item) => item.skill === SMALLTALK_SKILL)) {
    const list = byTick.get(activity.startedAt) ?? []
    list.push(activity)
    byTick.set(activity.startedAt, list)
  }
  return [...byTick.entries()]
    .map(([tick, entries]) => ({ tick, ids: entries.map((entry) => entry.agentId).sort(), entries }))
    .sort((left, right) => left.tick - right.tick)
}

test('跑一个游戏日：同场所的两个人真的会说上一句', () => {
  const { world } = makeWorld()
  runDay(world)
  const pairs = chatPairs(world)
  assert.ok(pairs.length > 0, '一整天一句话都没有——居民还是不会交流')
  for (const pair of pairs) {
    assert.equal(pair.entries.length, 2, '一次搭话是两人各一句')
    assert.notEqual(pair.ids[0], pair.ids[1], '两个人不能是同一个')
  }
})

test('频率受限：同一对人每天 ≤2 次，且两次至少隔 3 游戏小时', () => {
  const { world } = makeWorld({ seed: 11 })
  runDay(world)
  const pairs = chatPairs(world)

  const perPair = new Map()
  const ticksPerPair = new Map()
  for (const pair of pairs) {
    const key = pair.ids.join('|')
    perPair.set(key, (perPair.get(key) ?? 0) + 1)
    ticksPerPair.set(key, [...(ticksPerPair.get(key) ?? []), pair.tick])
  }
  for (const [key, count] of perPair) {
    assert.ok(count <= PAIR_DAILY_MAX, key + ' 一天聊了 ' + String(count) + ' 次，超过上限 ' + String(PAIR_DAILY_MAX))
    const ticks = ticksPerPair.get(key).sort((a, b) => a - b)
    for (let i = 1; i < ticks.length; i += 1) {
      assert.ok(
        ticks[i] - ticks[i - 1] >= PAIR_MIN_GAP_TICKS,
        key + ' 两次搭话只隔了 ' + String(ticks[i] - ticks[i - 1]) + ' tick（下限 ' + String(PAIR_MIN_GAP_TICKS) + '）',
      )
    }
  }
})

test('每句话都是人话：非空、不超过 40 字、不带模板占位符', () => {
  const { world } = makeWorld({ seed: 3 })
  runDay(world)
  const lines = world.activities
    .filter((item) => item.skill === SMALLTALK_SKILL)
    .map((item) => item.trigger?.text ?? '')
  assert.ok(lines.length > 0)
  for (const line of lines) {
    assert.ok(line.length > 0, '空话不该被记成"他说了话"')
    assert.ok(line.length <= 40, '超过 40 字：' + line)
    assert.ok(!line.includes('undefined'), '模板没填上：' + line)
    assert.ok(!line.includes('{') && !line.includes('${'), '模板占位符漏出来了：' + line)
  }
})

test('进活动账本：/api/game/logs/recent 里能看到"聊天"与那句原话', () => {
  const { world } = makeWorld({ seed: 5 })
  runDay(world)
  const chats = world.activities.filter((item) => item.skill === SMALLTALK_SKILL)
  assert.ok(chats.length > 0)

  const nameOf = new Map(world.agents.map((agent) => [agent.id, agent.name]))
  const { recent } = logsOf({
    epoch: 'epoch-test',
    activities: world.activities,
    notices: [],
    nameOf: (id) => nameOf.get(id) ?? id,
    placeOf: () => ({ asset: 'company', name: '小镇' }),
  })

  const decisions = recent.entries.filter((entry) => entry.decision !== undefined)
  for (const activity of chats) {
    const line = activity.trigger?.text ?? ''
    assert.ok(
      decisions.some((entry) => entry.decision.reason === line),
      '账本里有这句话，但日志的 decision 行没出来：' + line,
    )
  }
  // 徽章/标签也要对：kind=meet + purpose=social → SpeakActivity / "聊天"
  const phases = recent.entries.filter((entry) => entry.phase !== undefined)
  assert.ok(phases.some((entry) => entry.phase.activity_type === 'SpeakActivity'))
  assert.ok(phases.some((entry) => String(entry.phase.name).startsWith('聊天')))
})

test('配对由 sim 给：spokenSince 返回"谁对谁说了什么"，游标只往前走', () => {
  const { world } = makeWorld({ seed: 9 })
  runDay(world)

  const first = spokenSince(world, 0)
  assert.ok(first.turns.length > 0, '账本里有小聊，却读不出 turn')
  for (const turn of first.turns) {
    assert.equal(turn.lines.length, 2)
    assert.notEqual(turn.lines[0].agentId, turn.lines[1].agentId)
    assert.equal(turn.lines[0].toId, turn.lines[1].agentId, 'A 说给 B，B 回给 A')
    assert.equal(turn.lines[1].toId, turn.lines[0].agentId)
    assert.ok(turn.lines.every((line) => line.text.length > 0))
  }
  assert.ok(first.cursor > 0)

  // 读完再读：不该重复推同一句话（否则面板会看到重复气泡）。
  const again = spokenSince(world, first.cursor)
  assert.deepEqual(again.turns, [])
  assert.equal(again.cursor, first.cursor)
})

test('确定性：同一个 seed 跑出同一批话（模拟内核不许用 Math.random）', () => {
  const linesOf = (seed) => {
    const { world } = makeWorld({ seed })
    runDay(world)
    return world.activities.filter((item) => item.skill === SMALLTALK_SKILL).map((item) => item.trigger?.text ?? '')
  }
  assert.deepEqual(linesOf(42), linesOf(42))
})

test('接线：每 tick 的 dispatchComms 会顺带问一次小聊（不是死代码）', () => {
  const { world } = makeWorld({ seed: 13 })
  runDay(world, (w) => dispatchComms(w, [], []))
  const chats = world.activities.filter((item) => item.skill === SMALLTALK_SKILL)
  assert.ok(chats.length > 0, 'dispatchComms 没有把小聊接进来——和改动前一样没人说话')
})
