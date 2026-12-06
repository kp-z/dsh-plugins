import assert from 'node:assert/strict'
import test from 'node:test'
import { waitingForOf } from '../lib/routes/observability.js'

const task = (patch) => ({
  id: 'task-1', key: 'k', set: 's', ordinal: 1, suggestedRole: null, title: 'T', description: '',
  status: 'ready', owner: null, station: null, requires: [], blockedBy: [], progress: 0, usage: null,
  attemptId: null, externalId: null, createdAtTick: 1, finishedAtTick: null, output: null, failureReason: null,
  ...patch,
});

test('R590：前置没做完 → deps（等人做完别的单）', () => {
  assert.equal(waitingForOf(task({ status: 'pending', blockedBy: ['task-0'] })), 'deps');
});

test('R590：没人接 → unassigned（该派人）', () => {
  assert.equal(waitingForOf(task({ status: 'ready', owner: null })), 'unassigned');
  assert.equal(waitingForOf(task({ status: 'pending', blockedBy: [] })), 'unassigned');
});

test('R590：已指派未开工 → waiting（人还在路上/没到岗）', () => {
  assert.equal(waitingForOf(task({ status: 'in_progress', owner: 'agent-1', attemptId: null })), 'waiting');
  assert.equal(waitingForOf(task({ status: 'ready', owner: 'agent-1' })), 'waiting');
});

test('R590：在跑 → working；已结 → closed', () => {
  assert.equal(waitingForOf(task({ status: 'in_progress', owner: 'agent-1', attemptId: 'a' })), 'working');
  assert.equal(waitingForOf(task({ status: 'done' })), 'closed');
  assert.equal(waitingForOf(task({ status: 'failed' })), 'closed');
});