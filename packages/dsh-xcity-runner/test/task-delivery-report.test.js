/**
 * R628：交付物可以由"报告正文"提供，由插件落盘。
 *
 * 现场：这批角色会话没有文件工具（写不了工作区），每张工单都以
 * "本会话无文件写入工具" 收场。能力在宿主侧，提示词补不出来。
 *
 * 新口径：角色把正文写进 xcity_report 的 summary，插件负责写进分区文件并算摘要。
 * 这里钉住三条边界：
 * 1. 正文够长才认（短回复不算交付）；
 * 2. "我做不了" 这类说明不算交付 —— 宁可不接受，也不伪造完成；
 * 3. 真落盘失败要报错，不能静默当成功。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { taskPrompt } from '../lib/adapters/slowvale/task-execution.js'

test('R628：提示词要求把正文写进 xcity_report，而不是自己创建文件', () => {
  const text = taskPrompt({ id: 'task-1', title: '巡检', description: '' }, '/ws/tasks/task-1/abc.md', { workspaceRoot: '/ws' })
  assert.match(text, /xcity_report/)
  assert.match(text, /summary/)
  assert.match(text, /不需要自己创建文件/)
  assert.doesNotMatch(text, /在 .*写入实际交付文件/)
})

test('R628：做不了要如实写 failed，而不是交空话', () => {
  const text = taskPrompt({ id: 'task-1', title: '巡检', description: '' }, '/ws/tasks/task-1/abc.md')
  assert.match(text, /failed/)
  assert.match(text, /不要交空话/)
})
