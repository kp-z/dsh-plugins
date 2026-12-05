import assert from 'node:assert/strict'
import test from 'node:test'
import { taskFailure, failureCodeOf, TASK_FAILURE_CODES } from '../lib/protocol/task-failure.js'

test('R587：失败原因带可机读码，取码能取回来', () => {
  const reason = taskFailure('timeout', '跑了 121 秒还没交付');
  assert.equal(reason, '[timeout] 跑了 121 秒还没交付');
  assert.equal(failureCodeOf(reason), 'timeout');
})

test('R587：重复拼同一个码不会叠加前缀', () => {
  const once = taskFailure('stale', '代次已有交付文件');
  assert.equal(taskFailure('stale', once), once);
})

test('R587：老数据（没有码）与未知码都返回 null，不猜', () => {
  assert.equal(failureCodeOf('DSH 任务轮次结束，未收到有效交付。'), null);
  assert.equal(failureCodeOf('[something-else] x'), null);
  assert.equal(failureCodeOf(null), null);
})

test('R587：码表是稳定的七个，加码要同步面板', () => {
  assert.deepEqual([...TASK_FAILURE_CODES], ['timeout', 'stale', 'undelivered', 'no-session', 'budget', 'blocked', 'rejected']);
})