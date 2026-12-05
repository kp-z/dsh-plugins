import assert from 'node:assert/strict'
import test from 'node:test'
import { usageDelta, usageField } from '../lib/adapters/slowvale/task-execution.js'

const snap = (calls, input, output, cacheRead, total) => ({ calls, input, output, cacheRead, total })

test('R581：用量增量 = 结单快照 - 投递快照', () => {
  const delta = usageDelta(snap(1, 100, 20, 300, 120), snap(4, 900, 180, 1200, 1080))
  assert.deepEqual(delta, { calls: 3, input: 800, output: 160, cacheRead: 900, total: 960 })
})

test('R581：任一侧没有数据就是没记到，不是 0', () => {
  assert.equal(usageDelta(null, snap(1, 1, 1, 1, 1)), undefined)
  assert.equal(usageDelta(snap(1, 1, 1, 1, 1), null), undefined)
  assert.deepEqual(usageField(undefined), {}, '没记到时命令里不带 usage 字段')
})

test('R581：负数按 0 夹住（日志轮转/重建不该产出负消耗）', () => {
  const delta = usageDelta(snap(5, 500, 50, 500, 550), snap(2, 200, 20, 200, 220))
  assert.deepEqual(delta, { calls: 0, input: 0, output: 0, cacheRead: 0, total: 0 })
})