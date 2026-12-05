/**
 * task-81：**模型那一路**的短信回复也要留下痕迹。
 *
 * 用户实测的两个症状：
 *   ① 左下「近期对话」只有玩家说的话——因为回复只在规则兜底那条路上写账本，
 *      绑了会话（模型）时说完就散了，/game/logs/recent 里没有角色那句；
 *   ② 角色回"这就过去"，但世界里什么都没发生——承诺没有被翻成动作。
 *
 * 这里钉住三件事：
 *   ① 承诺判据（commitmentDirectiveOf）：认得出"这就去/马上过去"，认得不出"只是提到地点"；
 *   ② 目标地点的两层取法：回复原文点名的 > 玩家短信点名的；都没有就**不动**；
 *   ③ 承诺一旦成立，走的是世界既有命令通道（step 之后人真的在路上），并且账本里有他那句话。
 *
 * 边界：index.ts 里"回复事件 → 投影/enqueue"的接线是 IO 粘合层，本文件不启动插件；
 * 这里测的是它依赖的每一块判断与效果。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'
import { step } from '../lib/sim/step.js'
import { logsOf } from '../lib/adapters/slowvale/logs.js'
import { commitmentDirectiveOf, directiveToCommand, parseDirective } from '../lib/adapters/slowvale/directive.js'
import { DEFAULT_CIRCUIT } from '../lib/adapters/slowvale/stage.js'
import { createSmsReplyTracker } from '../lib/adapters/slowvale/session-events.js'
import { SMS_REPLY_SKILL, recordSmsReply } from '../lib/sim/smalltalk.js'

const OFFICE = 'place:office.tech_company_1'

function makeWorld() {
  const content = new ContentRegistry()
  content.loadAll(builtinPacks())
  return createWorld({ content, scene: 'scene.default-town', createdAt: '2026-01-01T00:00:00.000Z' })
}

/** 与 sms-rule-reply.test.js 同一个"闲人"前提。 */
function resident(world) {
  const agent = world.agents[0]
  Object.assign(agent, {
    state: 'idle',
    station: null,
    targetStation: null,
    path: [],
    carrying: null,
    activityId: undefined,
    activityUntil: undefined,
  })
  return agent
}

const text = (value) => [{ type: 'text', text: value }]

test('承诺判据：认得出"这就去/马上过去"，认得不出"只是提到地点"', () => {
  const office = parseDirective('去公司', DEFAULT_CIRCUIT)
  assert.equal(office?.placeId, OFFICE, '前提：玩家这句能认出公司')

  // ① 回复原文点名了地点 → 用原文的
  assert.equal(commitmentDirectiveOf('行，我这就去公司。', DEFAULT_CIRCUIT)?.placeId, OFFICE)
  assert.equal(commitmentDirectiveOf('好，马上到。', DEFAULT_CIRCUIT, office)?.placeId, OFFICE)

  // ② 原文没点名 → 用玩家短信点名的那个（"过去"的指代对象）
  assert.equal(commitmentDirectiveOf('这就过去。', DEFAULT_CIRCUIT, office)?.placeId, OFFICE)
  assert.equal(commitmentDirectiveOf('等我收拾一下就过去。', DEFAULT_CIRCUIT, office)?.placeId, OFFICE)

  // ③ 原文举例：云端真实回复（"这就出门，别催我"）
  assert.notEqual(commitmentDirectiveOf('知道了知道了，这就出门，别催我。', DEFAULT_CIRCUIT, office), null)

  // ④ 不是承诺就不动：只提到地点、或承诺被否定
  assert.equal(commitmentDirectiveOf('公司今天没什么人。', DEFAULT_CIRCUIT, office), null, '提到地点不等于答应去')
  assert.equal(commitmentDirectiveOf('我马上不去了。', DEFAULT_CIRCUIT, office), null, '否定不算承诺')
  assert.equal(commitmentDirectiveOf('这就过去。', DEFAULT_CIRCUIT), null, '两层都取不到地点 → 不猜')
})

test('模型回复里的承诺：世界真的动，账本里也有他这句话', () => {
  const world = makeWorld()
  const agent = resident(world)
  world.tick = 600
  // 前提：世界里真的有公司，且他不在公司——跨场所才叫"过去"。
  // （默认的 scene.default-town 是单场所夹具；云端世界是五处地点的城市，这里把公司补进去。）
  const here = world.places[0]
  world.places = [here, { ...here, id: OFFICE, name: '科技公司 · 办公室', asset: 'company' }]
  agent.placeId = here.id

  // ① 玩家短信：与 index.ts 的 respondSms 同一步算出"这条短信点到的地点"
  const playerText = '现在马上去公司'
  const directive = parseDirective(playerText, DEFAULT_CIRCUIT)
  assert.notEqual(directive, null)

  // ② 投递登记：第 6 个参数就是这次新增的"指代对象"
  const tracker = createSmsReplyTracker(60_000, () => 0)
  const prompt = '你在 xcity 小镇里，玩家刚给你发来一条短信：「' + playerText + '」'
  tracker.track(agent.id, 'resident', prompt, 'player-sms', undefined, directive)
  tracker.observe('resident', 'user/message', { turn: 1 }, text(prompt))
  const hit = tracker.observe('resident', 'assistant/message', { turn: 1 }, text('<xcity-reply>这就过去。</xcity-reply>'))
  assert.equal(hit.reply?.text, '这就过去。')
  assert.equal(hit.reply?.suggested?.placeId, OFFICE, '登记里的指代对象要跟着回复一起回到调用方')

  // ③ 承诺 → 世界既有命令通道（index.ts 的 runtime.enqueue 走的是同一条路）
  const promised = commitmentDirectiveOf(hit.reply.text, DEFAULT_CIRCUIT, hit.reply.suggested ?? null)
  assert.notEqual(promised, null)
  step(world, [{ ...directiveToCommand(promised, agent.id), trigger: { kind: 'self', text: hit.reply.text } }])
  assert.equal(agent.state, 'traveling', '答应了却没动：state=' + agent.state)
  assert.equal(agent.travelTo, OFFICE, '没往公司走：travelTo=' + String(agent.travelTo))

  // ④ 账本：/game/logs/recent 读的就是 world.activities
  recordSmsReply(world, agent.id, hit.reply.text)
  const ledger = world.activities.filter((item) => item.skill === SMS_REPLY_SKILL)
  assert.equal(ledger.length, 1, '模型回复也要写账本，否则前端只看得到玩家的话')
  assert.ok((ledger[0].trigger?.text ?? '').includes(hit.reply.text))

  const { recent } = logsOf({
    epoch: 'epoch-w1',
    activities: world.activities,
    notices: [],
    nameOf: (id) => (id === agent.id ? agent.name : id),
    placeOf: () => null,
  })
  const decision = recent.entries.find((entry) => entry.decision !== undefined && entry.decision.reason.includes(hit.reply.text))
  assert.ok(decision !== undefined, '日志里要有"他说了这句话"这一条：' + JSON.stringify(recent.entries.map((e) => e.decision?.reason ?? e.phase?.name)))
  const speak = recent.entries.find((entry) => entry.phase?.activity_type === 'SpeakActivity')
  assert.ok(speak !== undefined, '聊天徽章（SpeakActivity）是前端认识这条记录的前提')
  assert.ok(String(speak.phase.name).includes(agent.name))
})

test('没有承诺的回复只说话，不改变活动', () => {
  const world = makeWorld()
  const agent = resident(world)
  world.tick = 600
  const office = parseDirective('去公司', DEFAULT_CIRCUIT)
  for (const reply of ['公司今天没什么人。', '我马上不去了。', '好。']) {
    assert.equal(commitmentDirectiveOf(reply, DEFAULT_CIRCUIT, office), null, reply)
  }
  assert.equal(agent.state, 'idle', '没入队就不该动')
})
