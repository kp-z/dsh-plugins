/**
 * R709：诊断接口要能回答「他忙了多久」，否则卡死的一轮没人看得见。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/routes/observability.ts', import.meta.url), 'utf8')

test('R709：dispatch 记每个会话的开始忙时刻', () => {
  assert.match(source, /const busySince = new Map<string, number>\(\)/)
  assert.match(source, /busySince\.set\(row\.agentId, nowMs\)/)
})

test('R709：闲下来就清掉，忙超阈值才标 stalledForMs', () => {
  assert.match(source, /if \(row\.idle\) \{ busySince\.delete\(row\.agentId\); continue \}/)
  assert.match(source, /stalledForMs >= STALLED_WARN_MS/)
})