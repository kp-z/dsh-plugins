/**
 * R696：监控页要把"永远不会开工"说出来。
 *
 * 39 张待办看起来像在排队；其中 21 张的前置已失败，按规则永远等不到。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const page = readFileSync(new URL('../src/routes/monitor-page.ts', import.meta.url), 'utf8')

test('R696：工单卡片显示前置已失败张数', () => {
  assert.match(page, /board\.stuckOnFailed > 0/)
  assert.match(page, /前置已失败/)
})