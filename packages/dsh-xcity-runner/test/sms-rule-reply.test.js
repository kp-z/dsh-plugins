/**
 * 短信规则兜底（task-78）：**没有会话、没有模型，也必须有人回**。
 *
 * 现状：云端没绑会话 → respondViaSession 返回 null → 线程停在 awaiting，永远没回音。
 * 这里盯三件事：
 *   ① 规则回复永远给得出来（不是模型，代码注释也写明了）；
 *   ② 回复真的进短信线程（SmsStore 的返回值通道）与活动账本；
 *   ③ 玩家带了明确指令时，"接受/拒绝"与**世界的真实变化**一致。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'
import { SmsStore } from '../lib/adapters/slowvale/sms.js'
import { parseDirective, directiveToCommand } from '../lib/adapters/slowvale/directive.js'
import { DEFAULT_CIRCUIT } from '../lib/adapters/slowvale/stage.js'
import { logsOf } from '../lib/adapters/slowvale/logs.js'
import { step } from '../lib/sim/step.js'
import { SMS_REPLY_SKILL, canTakePlayerDirective, recordSmsReply, smsRuleReply } from '../lib/sim/smalltalk.js'

const OFFICE = 'place:office.tech_company_1'

function makeWorld() {
  const content = new ContentRegistry()
  content.loadAll(builtinPacks())
  const world = createWorld({ content, scene: 'scene.default-town', createdAt: '2026-01-01T00:00:00.000Z' })
  const placeId = world.places?.[0]?.id ?? OFFICE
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
  world.tick = 600
  return world
}

/** 玩家话里点到的地方 → 世界指令（与 index.ts 的接线同一套）。 */
function commandOf(agentId, text) {
  const directive = parseDirective(text, DEFAULT_CIRCUIT)
  if (directive === null) return null
  return directiveToCommand(directive, agentId)
}

test('没有会话也要回：任何一句人话都有回应，且 ≤40 字', () => {
  const world = makeWorld()
  const agent = world.agents[0]
  for (const text of ['在吗？', '今天过得怎么样', '帮我看看那个登录的 bug', '……']) {
    const reply = smsRuleReply(world, agent.id, { content: text, placeName: null })
    assert.ok(reply !== null, '没有回话等于没接上兜底：' + text)
    assert.ok(reply.text.length > 0)
    assert.ok(reply.text.length <= 40, '超过 40 字：' + reply.text)
    assert.ok(!reply.text.includes('undefined'), '模板没填上：' + reply.text)
    assert.equal(reply.accepted, false, '没点地方就不该答应"这就去"')
  }
  assert.equal(smsRuleReply(world, 'agent-does-not-exist', { content: '在吗', placeName: null }), null)
})

test('规则回复进线程：玩家一条 + 角色一条，awaiting 销账', async () => {
  const world = makeWorld()
  const agent = world.agents[0]
  const sms = new SmsStore()
  const thread = sms.ensureThread(agent.id, agent.name)
  // 接线与 index.ts 的兜底分支一致：没有会话 → smsRuleReply → 返回文本 → 随手写账本。
  sms.useResponder(async (input) => {
    const reply = smsRuleReply(world, input.peerRoleId, { content: input.content, placeName: null })
    if (reply === null) return null
    recordSmsReply(world, input.peerRoleId, reply.text)
    return reply.text
  })

  await sms.send({
    threadId: thread.threadId,
    senderRoleId: 'player',
    senderName: '我',
    content: '在吗？',
    sentAt: '2026-12-05T10:00:00.000Z',
    tick: world.tick,
  })

  const after = sms.get(thread.threadId)
  assert.equal(after.messages.length, 2, '玩家的话 + 角色的回话都在线程里')
  assert.equal(after.messages[0].isSelf, true)
  assert.equal(after.messages[1].isSelf, false)
  assert.equal(after.messages[1].senderRoleId, agent.id)
  assert.equal(after.reply, null, '回复到了就销账，不留"还在等"')
  assert.equal(after.unread, 1)

  const ledger = world.activities.filter((item) => item.skill === SMS_REPLY_SKILL)
  assert.equal(ledger.length, 1, '回复也要进活动账本（对话流里看得见）')
  assert.ok((ledger[0].trigger?.text ?? '').includes(after.messages[1].content))
})

test('明确指令：闲着的人答应，并且**世界真的变了**', () => {
  const world = makeWorld()
  const agent = world.agents[0]
  assert.equal(canTakePlayerDirective(agent), true, '测试前提：他这会儿是闲的')

  const reply = smsRuleReply(world, agent.id, { content: '去办公室干活', placeName: '科技公司 · 办公室' })
  assert.ok(reply !== null)
  assert.equal(reply.accepted, true)
  assert.ok(reply.text.includes('科技公司 · 办公室'), '回执要说出他要去哪：' + reply.text)

  const command = commandOf(agent.id, '去办公室干活')
  assert.ok(command !== null, '指令应当能翻成世界命令')
  step(world, [{ ...command, trigger: { kind: 'player', text: '去办公室干活' } }])

  assert.ok(
    agent.state === 'walking' || agent.state === 'working' || agent.targetStation !== null || agent.activityKind === 'work',
    '答应了却没动：state=' + agent.state + ' target=' + String(agent.targetStation),
  )
})

test('明确指令：世界里没有的地方也说得出"去不了"，不装作没听见', () => {
  const world = makeWorld()
  const agent = world.agents[0]
  const reply = smsRuleReply(world, agent.id, { content: '去海滩', placeName: null, missingPlace: '海滩' })
  assert.ok(reply !== null)
  assert.equal(reply.accepted, false)
  assert.ok(reply.text.includes('海滩'), '要把玩家说的那个地方说出来：' + reply.text)
  assert.ok(reply.text.length <= 40)
})

test('明确指令：正忙的人拒绝，且不编"这就去"', () => {
  const world = makeWorld()
  const agent = world.agents[0]
  agent.state = 'talking'
  agent.activityKind = 'meet'
  agent.activityUntil = world.tick + 60
  assert.equal(canTakePlayerDirective(agent), false)

  const reply = smsRuleReply(world, agent.id, { content: '去办公室', placeName: '科技公司 · 办公室' })
  assert.ok(reply !== null)
  assert.equal(reply.accepted, false, '忙的时候不该答应立刻切换')
  assert.ok(reply.text.includes('走不开') || reply.text.includes('忙完'), '要说明为什么现在不行：' + reply.text)
  assert.ok(!reply.text.includes('这就去'), '不能又拒绝又说这就去：' + reply.text)
})

test('回复写进账本后，/api/game/logs/recent 里能看到（对话流）', () => {
  const world = makeWorld()
  const agent = world.agents[0]
  const reply = smsRuleReply(world, agent.id, { content: '在吗', placeName: null })
  assert.ok(reply !== null)
  recordSmsReply(world, agent.id, reply.text)

  const nameOf = new Map(world.agents.map((row) => [row.id, row.name]))
  const { recent } = logsOf({
    epoch: 'epoch-test',
    activities: world.activities,
    notices: [],
    nameOf: (id) => nameOf.get(id) ?? id,
    placeOf: () => ({ asset: 'company', name: '小镇' }),
  })
  const decisions = recent.entries.filter((entry) => entry.decision !== undefined)
  assert.ok(
    decisions.some((entry) => String(entry.decision.reason).includes(reply.text)),
    '短信回复没进日志的 decision 行',
  )
})
