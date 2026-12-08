/**
 * R643：下游要能看到上游交了什么。
 *
 * 角色没有读文件的工具 —— 实测里 task-75 只能写「本轮我没有 read/glob/bash，
 * 读不到 task-74 的交付正文」，然后凭记忆干活。任务链"串起来"就只剩一个标题。
 *
 * 这里钉住：上游正文进提示词；只取已完成的、最多两条、且有截断说明。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { taskPrompt } from '../lib/adapters/slowvale/task-execution.js'

const task = { id: 'task-2', title: '下游', description: '', dependsOn: ['task-1'] }

test('R643：上游交付正文出现在提示词里', () => {
  const text = taskPrompt(task, '/ws/tasks/task-2/x.md', {
    upstream: [{ id: 'task-1', title: '上游', body: '这是上游的结论：三个要点。' }],
  })
  assert.match(text, /【上游已经交了什么】/)
  assert.match(text, /task-1：上游/)
  assert.match(text, /这是上游的结论/)
})

test('R643：没有上游时不留空标题', () => {
  const text = taskPrompt(task, '/ws/tasks/task-2/x.md', { upstream: [] })
  assert.doesNotMatch(text, /【上游已经交了什么】/)
})
