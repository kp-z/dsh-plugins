/**
 * R635：投递后一直没开跑，也必须超时。
 *
 * 现场（task-52）：角色会话正忙，我们的 prompt 排在它后面；超时判定却要求
 * `startedAtMs !== undefined`（只在"这一轮真的开跑"时才写）。排队永远等不到那一刻，
 * 于是工单既不结案也不报错，永久停在 in_progress，下游全被拖住。
 *
 * 这条用例钉的是源码口径：两条超时路径都要在，且排队那条要写明"排队超时"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/adapters/slowvale/task-execution.ts', import.meta.url), 'utf8')

test('R635：投递时刻被记下来', () => {
  assert.match(source, /deliveredAtMs\?: number/)
  assert.match(source, /deliveredAtMs: now\(\)/)
})

test('R635：超时同时覆盖"没开跑"和"开跑没交付"', () => {
  assert.match(source, /const from = delivery\.startedAtMs \?\? delivery\.deliveredAtMs/)
  assert.match(source, /排队超时/)
})

test('R635：只在真的开跑时才按开跑计时（排队不算"跑了很久"）', () => {
  assert.match(source, /delivery\.startedAtMs === undefined\s*$|delivery\.startedAtMs === undefined\n/)
})
