/**
 * 短信走模型的每日额度（task-79）。
 *
 * 要钉住的是**收口**这件事本身：
 *   ① 每角色 40 / 全局 150 的数字真的落成默认值（改配置才变，改代码不该悄悄变）；
 *   ② 到顶之后 allow() 返回 ok:false 并指出**哪条线**先到（日志靠这个说人话）；
 *   ③ 换日清零（额度不是储蓄）；0 表示不限（部署方自己要放开时不必改代码）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEFAULT_SLOWVALE, resolveConfig } from '../lib/config.js'
import { SmsCallBudget } from '../lib/adapters/slowvale/sms-budget.js'

const AT = Date.parse('2026-03-01T10:00:00.000Z')

test('默认值：每角色 40 / 全局 150，且没配时也带出来', () => {
  assert.deepEqual(DEFAULT_SLOWVALE.smsMaxCallsPerDay, { perRole: 40, global: 150 })
  // Loader 传进来的是原始 patch 值，default 不会自动填——resolveConfig 必须补齐。
  assert.deepEqual(resolveConfig({}).slowvale.smsMaxCallsPerDay, { perRole: 40, global: 150 })
  // 只配了一条线时，另一条仍是默认值。
  assert.deepEqual(
    resolveConfig({ slowvale: { smsMaxCallsPerDay: { perRole: 3 } } }).slowvale.smsMaxCallsPerDay,
    { perRole: 3, global: 150 },
  )
  // 负数是非法值（不是"不限"）：退回默认，免得一个手滑把口子关死又悄悄放开。
  assert.deepEqual(
    resolveConfig({ slowvale: { smsMaxCallsPerDay: { perRole: -1, global: 150 } } }).slowvale.smsMaxCallsPerDay,
    { perRole: 40, global: 150 },
  )
})

test('每角色到顶：第 41 次拒绝，并指出是角色那条线', () => {
  const budget = new SmsCallBudget({ perRole: 40, global: 150 }, { now: () => AT })
  for (let i = 1; i <= 40; i += 1) {
    const verdict = budget.allow('agent-1')
    assert.equal(verdict.ok, true, '第 ' + i + ' 次不该被拒')
    assert.equal(verdict.roleUsed, i)
  }
  const blocked = budget.allow('agent-1')
  assert.equal(blocked.ok, false)
  assert.equal(blocked.limit, 'role')
  assert.equal(blocked.roleUsed, 40)
  // 别的角色不受影响：额度是按人记的。
  assert.equal(budget.allow('agent-2').ok, true)
})

test('全局到顶：跨角色累计 150 次后拒绝，并指出是全局那条线', () => {
  const budget = new SmsCallBudget({ perRole: 1000, global: 150 }, { now: () => AT })
  for (let i = 0; i < 150; i += 1) {
    assert.equal(budget.allow('agent-' + String((i % 5) + 1)).ok, true)
  }
  const blocked = budget.allow('agent-1')
  assert.equal(blocked.ok, false)
  assert.equal(blocked.limit, 'global')
  assert.equal(blocked.globalUsed, 150)
})

test('换日清零：昨天的用量不带进今天', () => {
  let now = AT
  const budget = new SmsCallBudget({ perRole: 2, global: 100 }, { now: () => now })
  assert.equal(budget.allow('agent-1').ok, true)
  assert.equal(budget.allow('agent-1').ok, true)
  assert.equal(budget.allow('agent-1').ok, false)
  now = AT + 24 * 60 * 60 * 1000
  const fresh = budget.allow('agent-1')
  assert.equal(fresh.ok, true)
  assert.equal(fresh.roleUsed, 1)
  assert.equal(fresh.globalUsed, 1)
  assert.equal(budget.state().day, '2026-03-02')
})

test('0 = 不限：两条线都关掉时不拦', () => {
  const budget = new SmsCallBudget({ perRole: 0, global: 0 }, { now: () => AT })
  for (let i = 0; i < 500; i += 1) assert.equal(budget.allow('agent-1').ok, true)
})

test('state() 只读：看一眼不能吃掉额度', () => {
  const budget = new SmsCallBudget({ perRole: 5, global: 5 }, { now: () => AT })
  budget.allow('agent-1')
  const before = budget.state()
  budget.state()
  assert.equal(before.globalUsed, 1)
  assert.deepEqual(before.roleUsed, { 'agent-1': 1 })
  assert.equal(budget.allow('agent-1').roleUsed, 2)
})
