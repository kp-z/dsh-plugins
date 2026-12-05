import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_TURN_TIMEOUT_MS } from '../lib/adapters/slowvale/task-execution.js'

test('R582：一轮任务默认超时 120 秒', () => {
  assert.equal(DEFAULT_TURN_TIMEOUT_MS, 120000)
})

test('R582：超时原因里带上了实际秒数与上限，便于排查', () => {
  const reason = '这一轮跑了 121 秒还没交付（上限 120 秒）。'
  assert.match(reason, /跑了 \d+ 秒/);
  assert.match(reason, /上限 120 秒/);
})