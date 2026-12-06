import assert from 'node:assert/strict'
import test from 'node:test'
import { taskAreaOf } from '../lib/adapters/slowvale/task-execution.js'

test('R599：每张单一个分区目录', () => {
  assert.equal(taskAreaOf({ workspaceRoot: '/ws' }, 'task-7'), '/ws/tasks/task-7');
});

test('R599：任务号里的危险字符被替换，不能跳出工作区', () => {
  assert.equal(taskAreaOf({ workspaceRoot: '/ws' }, '../../etc'), '/ws/tasks/.._.._etc');
});

test('R599：没配工作区就返回 null（退回老位置，不编路径）', () => {
  assert.equal(taskAreaOf({}, 'task-7'), null);
  assert.equal(taskAreaOf({ workspaceRoot: '' }, 'task-7'), null);
});