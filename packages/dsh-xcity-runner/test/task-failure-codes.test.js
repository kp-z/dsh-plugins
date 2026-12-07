/**
 * R618：押着工单却没会话 / 没额度时，要立刻结案并写明原因。
 *
 * 现场：角色手上挂着 in_progress 的单，但它的会话已经不在了（解绑、换人、会话被删）。
 * 以前这种单只是被静默跳过，界面上一直"进行中"，谁也看不出为什么不动。
 * 现在的口径：做不成要说清楚 —— no-session / budget，而不是让它挂到超时。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { taskFailure, TASK_FAILURE_CODES } from '../lib/protocol/task-failure.js'

test('R618：no-session 与 budget 都是合法失败码', () => {
  assert.ok(TASK_FAILURE_CODES.includes('no-session'))
  assert.ok(TASK_FAILURE_CODES.includes('budget'))
})

test('R618：失败码会出现在标签里，人一眼能看出原因', () => {
  const a = taskFailure('no-session', '这个角色已经没有绑定会话，没人能交付这张单。')
  const b = taskFailure('budget', '这个角色今天的工单额度已用完。')
  assert.match(String(a), /no-session/)
  assert.match(String(b), /budget/)
  assert.match(String(a), /没有绑定会话/)
})
