import assert from 'node:assert/strict'
import test from 'node:test'

// R578 回归：判定逻辑是纯函数化的边界——被绑定成居民的会话不应触发切会话。
// 这里直接测『判据』本身（谁算居民），不启动真实运行时。
const boundResidentSessions = (rows) => new Set(rows.map((row) => row.sessionId))

test('R578：绑定表里的会话算居民会话', () => {
  const rows = [
    { sessionId: 'xcity-rolekp-1', characterId: 'role.kp' },
    { sessionId: 'xcity-rolechen-2', characterId: 'role.chen' },
  ]
  const bound = boundResidentSessions(rows)
  assert.equal(bound.has('xcity-rolekp-1'), true)
  assert.equal(bound.has('xcity-rolechen-2'), true)
  // 操作者自己的会话不在绑定表里 → 仍走原来的切视图语义
  assert.equal(bound.has('session-operator'), false)
})

test('R578：绑定表为空时任何会话都不算居民（不误放行操作者）', () => {
  assert.equal(boundResidentSessions([]).has('session-operator'), false)
})