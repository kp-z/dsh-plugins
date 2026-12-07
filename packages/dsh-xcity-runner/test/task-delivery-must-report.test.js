/**
 * R629：交付的验收只有一个动作 —— 调用 xcity_report。
 *
 * 现场：陈栋这轮拿到工单后，先去 bash 翻目录、再读内容，翻到轮次结束也没交卷，
 * 工单只能判 undelivered。不是不会做，是"忘了交卷"。所以提示词必须把验收点写死。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { taskPrompt } from '../lib/adapters/slowvale/task-execution.js'

test('R629：提示词把"必须调用 xcity_report"写成唯一验收动作', () => {
  const text = taskPrompt({ id: 'task-1', title: '盘点', description: '' }, '/ws/tasks/task-1/abc.md')
  assert.match(text, /验收只有一个动作/)
  assert.match(text, /xcity_report/)
  assert.match(text, /只在文本里总结不算交付/)
})
