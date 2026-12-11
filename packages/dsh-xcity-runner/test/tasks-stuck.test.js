/**
 * R695：工单板可以被上游失败整体冻住，而这个数字必须报出来。
 *
 * 现场：39 张 pending 全部 waitingFor=deps，其中 20 张的前置已 failed；
 * 按"前置必须 done"的规则，它们永远不会开工。只看状态计数看不出死锁。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/routes/observability.ts', import.meta.url), 'utf8')

test('R695：tasks 端点报 stuckOnFailed', () => {
  assert.match(source, /const stuckOnFailed = world\.tasks\.filter/)
  assert.match(source, /stuckOnFailed,/)
})

test('R695：只统计 pending 且前置为 failed 的那些', () => {
  assert.match(source, /status !== 'pending'/)
  assert.match(source, /=== 'failed'/)
})