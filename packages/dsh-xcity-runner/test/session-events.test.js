import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  actorForSession,
  activityForEvent,
  createSmsReplyTracker,
  textOfBlocks,
} from '../lib/adapters/slowvale/session-events.js'

const agents = [
  { id: 'agent-1', name: '阿金', boundAgentId: 'sub-1' },
  { id: 'agent-2', name: '小蓝', boundAgentId: null },
]

test('找角色：显式子 agent 绑定优先', () => {
  const actor = actorForSession({ agents, sessionId: 'sub-1', activeSessionId: 'other' })
  assert.equal(actor?.id, 'agent-1')
})

test('找角色：当前激活会话落到队长', () => {
  const actor = actorForSession({ agents, sessionId: 'main', activeSessionId: 'main' })
  assert.equal(actor?.id, 'agent-2')
})

test('找角色：xcity 绑定表兜底；认不出就是 null（普通会话不硬塞角色）', () => {
  const bound = actorForSession({
    agents,
    sessionId: 'xcity-lin',
    activeSessionId: 'main',
    characterOfSession: (id) => (id === 'xcity-lin' ? 'role.lin' : null),
    agentOfCharacter: (c) => (c === 'role.lin' ? 'agent-1' : null),
  })
  assert.equal(bound?.id, 'agent-1')
  assert.equal(actorForSession({ agents, sessionId: 'unrelated', activeSessionId: 'main' }), null)
  assert.equal(actorForSession({ agents, sessionId: '', activeSessionId: 'main' }), null)
})

const text = (t) => ({ type: 'text', text: t })

test('气泡文本：多段用空行分开，空段丢掉', () => {
  assert.equal(textOfBlocks([text('一'), text('  '), text('二')]), '一\n\n二')
  assert.equal(textOfBlocks([{ type: 'reasoning', text: '想' }]), '')
})

test('短信只关联实际投递轮次：同角色旧轮次和隐藏块均不能串线', () => {
  const tracker = createSmsReplyTracker(5000, () => 0)
  tracker.track('agent-1', 'lin', '短信一')
  tracker.track('agent-2', 'mei', '短信二')
  const reply = [text('<xcity-reply>已到。</xcity-reply>')]
  assert.equal(tracker.observe('lin', 'assistant/message', { turn: 1 }, reply), null)
  assert.equal(tracker.observe('mei', 'assistant/message', { turn: 2 }, reply), null)
  tracker.observe('lin', 'step/start', { turn: 2 }, [])
  assert.deepEqual(tracker.observe('lin', 'user/message', {}, [text('短信一')]), { reply: null })
  assert.deepEqual(tracker.observe('lin', 'assistant/message', { turn: 2 }, [{ type: 'reasoning', text: reply[0].text }]), { reply: null })
  assert.deepEqual(tracker.observe('lin', 'assistant/message', { turn: 2 }, reply), { reply: { peerRoleId: 'agent-1', text: '已到。', kind: 'player-sms', playerText: '短信一' } })
  assert.deepEqual(tracker.observe('lin', 'assistant/message', { turn: 2 }, reply), { reply: null })
  tracker.observe('lin', 'turn/end', { turn: 2 }, [])
  assert.equal(tracker.observe('lin', 'assistant/message', { turn: 3 }, reply), null)
})

test('另一条用户消息拼入同一轮后，后续回复不算前一条短信', () => {
  const tracker = createSmsReplyTracker(5000, () => 0)
  tracker.track('agent-1', 'lin', '已登记短信')
  tracker.observe('lin', 'user/message', { turn: 2, source: { kind: 'user' } }, [text('已登记短信')])
  tracker.observe('lin', 'user/message', { turn: 2, source: { kind: 'user' } }, [text('非短信的另一个请求')])
  assert.deepEqual(tracker.observe('lin', 'assistant/message', { turn: 2 }, [text('<xcity-reply>另一条回答</xcity-reply>')]), { reply: null })
})

// R473 回归：真实会话每轮都会在短信之后补 runtime-context / 插件说明 / 时间 / 切模型提示。
// 它们不是"另一个请求"，不能让这条短信的回复作废。
test('同轮自动补的上下文不算插队，短信回复照常回写', () => {
  const tracker = createSmsReplyTracker(5000, () => 0)
  tracker.track('agent-1', 'lin', '玩家短信')
  tracker.observe('lin', 'step/start', { turn: 3 }, [])
  tracker.observe('lin', 'user/message', { source: { kind: 'user', rpcId: 'xcity-sms:lin:1' } }, [text('玩家短信')])
  tracker.observe('lin', 'user/message', { source: { kind: 'runtime-context' } }, [text('当前目录…')])
  tracker.observe('lin', 'user/message', { source: { kind: 'plugin:graphflow-dsh' } }, [text('GraphFlow: …')])
  tracker.observe('lin', 'user/message', { source: { kind: 'time-context' } }, [text('Time sampled …')])
  tracker.observe('lin', 'user/message', { source: { kind: 'model-selection' } }, [text('[model changed]')])
  assert.deepEqual(
    tracker.observe('lin', 'assistant/message', { turn: 3 }, [text('<xcity-reply>在呢。</xcity-reply>')]),
    { reply: { peerRoleId: 'agent-1', text: '在呢。', kind: 'player-sms', playerText: '玩家短信' } },
  )
})

test('R494：主动短信、过期、错轮和引用的标记都不能接受动作', () => {
  const marker = '<xcity-action>accept</xcity-action>'
  const reply = '<xcity-reply>愿意。</xcity-reply>\n' + marker
  for (const entry of [
    { kind: 'initiative', turn: 1, now: 0, response: reply },
    { kind: 'player-sms', turn: 2, now: 0, response: reply },
    { kind: 'player-sms', turn: 1, now: 10, response: reply },
    { kind: 'player-sms', turn: 1, now: 0, response: '引用：\n' + reply },
  ]) {
    let time = 0
    const tracker = createSmsReplyTracker(10, () => time)
    tracker.track('agent-1', 'lin', '短信', entry.kind, () => assert.fail('不能执行'))
    tracker.observe('lin', 'user/message', { turn: 1 }, [text('短信')])
    time = entry.now
    const result = tracker.observe('lin', 'assistant/message', { turn: entry.turn }, [text(entry.response)])
    assert.equal(result?.reply?.acceptAction, undefined)
  }
})

test('干活映射：工具调用去工位、工具返回收工、别的什么都不做', () => {
  const call = activityForEvent({ type: 'assistant/message', blocks: [{ type: 'tool-call', name: 'read_file' }], agentId: 'agent-1', skillOf: () => 'research' })
  assert.deepEqual(call, { kind: 'agentActivity', agentId: 'agent-1', activity: 'work', ticks: 60, skill: 'research' })
  const done = activityForEvent({ type: 'tool/result', blocks: [], agentId: 'agent-1', skillOf: () => 'code' })
  assert.deepEqual(done, { kind: 'agentActivity', agentId: 'agent-1', activity: 'idle', ticks: 0 })
  assert.equal(activityForEvent({ type: 'assistant/message', blocks: [text('只是说话')], agentId: 'agent-1', skillOf: () => 'code' }), null)
  assert.equal(activityForEvent({ type: 'user/message', blocks: [], agentId: 'agent-1', skillOf: () => 'code' }), null)
})
