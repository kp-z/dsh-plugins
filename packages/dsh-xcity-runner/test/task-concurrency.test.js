import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_MAX_CONCURRENT_TASKS, DEFAULT_TURN_TIMEOUT_MS } from '../lib/adapters/slowvale/task-execution.js'
import { resolveConfig } from '../lib/config.js'

test('R584：默认同时跑单人数是 2', () => {
  assert.equal(DEFAULT_MAX_CONCURRENT_TASKS, 2)
})

test('R584：并发配 0 表示不限，不会被兜底成默认值', () => {
  const resolved = resolveConfig({ slowvale: { taskMaxConcurrent: 0 } })
  assert.equal(resolved.slowvale.taskMaxConcurrent, 0)
})

test('R584：并发配负数退回默认（不静默变成不限）', () => {
  const resolved = resolveConfig({ slowvale: { taskMaxConcurrent: -3 } })
  assert.equal(resolved.slowvale.taskMaxConcurrent, DEFAULT_MAX_CONCURRENT_TASKS)
})

test('R582：超时配 0 退回默认，不会变成立刻超时', () => {
  const resolved = resolveConfig({ slowvale: { taskTurnTimeoutMs: 0 } })
  assert.equal(resolved.slowvale.taskTurnTimeoutMs, DEFAULT_TURN_TIMEOUT_MS)
})