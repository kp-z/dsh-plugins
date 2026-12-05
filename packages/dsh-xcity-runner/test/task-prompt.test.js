import assert from 'node:assert/strict'
import test from 'node:test'
import { taskPrompt } from '../lib/adapters/slowvale/task-execution.js'

const task = { id: 'task-7', title: '盘点货架', description: '数一遍库存', status: 'ready' };

test('R586：提示词分四层，每层都有标题', () => {
  const text = taskPrompt(task, '.xcity-results/a.md', {
    agent: { name: '刘忍', role: 'researcher' },
    place: '便利店',
    memory: ['刚吃完午饭', '把货单理了一遍'],
  });
  for (const layer of ['【你是谁】', '【你现在在哪】', '【要你做的】', '【最近发生过的】']) {
    assert.ok(text.includes(layer), '缺少分层标题 ' + layer);
  }
  assert.ok(text.includes('刘忍'), '设定层要带名字');
  assert.ok(text.includes('便利店'), '处境层要带场所');
  assert.ok(text.includes('工单 task-7'), '任务层要带工单号');
  assert.ok(text.includes('xcity_report'), '任务层要带交付要求');
})

test('R586：没记忆时不出现空的记忆层', () => {
  const text = taskPrompt(task, 'a.md');
  assert.ok(!text.includes('【最近发生过的】'), '没记忆就别放个空标题');
  assert.ok(text.includes('【你是谁】') && text.includes('【你现在在哪】'));
})

test('R586：记忆最多三条，不把整本日记塞进去', () => {
  const memory = ['一', '二', '三', '四', '五'].map((n) => '第' + n + '件事');
  const text = taskPrompt(task, 'a.md', { memory });
  assert.equal((text.match(/^- /gm) || []).length, 3);
})