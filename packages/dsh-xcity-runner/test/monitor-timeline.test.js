/**
 * R664：活动流水端点 + 监控页时间线。
 *
 * 世界本来就记着每段活动（谁/在哪/做什么/几点到几点），但从来没有给人看的出口，
 * 于是"这一天像不像生活"只能靠读原始事件流。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const page = readFileSync(new URL('../src/routes/monitor-page.ts', import.meta.url), 'utf8')

test('R664：监控页有"最近发生"面板并拉取 activity', () => {
  assert.match(page, /最近发生/)
  assert.match(page, /renderTimeline/)
  assert.match(page, /activity\?limit=16/)
})

test('R664：页面仍然自包含（不引外部资源）', () => {
  assert.doesNotMatch(page, /<script[^>]+src=/i)
})