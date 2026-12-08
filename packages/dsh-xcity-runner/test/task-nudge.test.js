/**
 * R632：没交卷时催一次，而不是直接判失败（配合 R633 的多轮次台账）。
 *
 * 现场：居民常把活干完却没调用 xcity_report 就结束回合，工单被判 undelivered。
 * 现在先提醒一句"还差最后一步"；只催一次，催完不交仍判 failed —— 不许因为"催过"当成功。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/adapters/slowvale/task-execution.ts', import.meta.url), 'utf8')

test('R632：提醒只发一次', () => {
  assert.match(source, /nudged\?: boolean/)
  assert.match(source, /if \(delivery\.nudged !== true\)/)
  assert.match(source, /delivery\.nudged = true/)
})

test('R632：催完仍不交，判 failed 且原因写明已催过一次', () => {
  assert.match(source, /已催过一次/)
})

test('R633：台账按轮次集合记，才认得出催出来的那一轮', () => {
  assert.match(source, /startedTurns\?: number\[\]/)
  assert.match(source, /includes\(turn\)/)
})
