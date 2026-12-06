import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { taskPrompt } from '../lib/adapters/slowvale/task-execution.js'

test('R599：提示词给出分区路径与工作区边界', () => {
  const text = taskPrompt(
    { id: 'task-9', title: '盘点', description: '' },
    '/ws/tasks/task-9/abc.md',
    { workspaceRoot: '/ws' },
  );
  assert.ok(text.includes('/ws/tasks/task-9/abc.md'), '交付路径要写全');
  assert.ok(text.includes('/ws'), '要说明工作区在哪');
  assert.ok(text.includes('tasks/'), '要说明按任务分区');
});

test('R599：没有工作区时不编路径，只给交付文件', () => {
  const text = taskPrompt({ id: 'task-9', title: '盘点', description: '' }, 'rel.md');
  assert.ok(text.includes('rel.md'));
  assert.ok(!text.includes('你的工作区是'), '没配置就别提工作区');
});