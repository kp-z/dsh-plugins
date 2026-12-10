/**
 * R671：监控页要能回答"他为什么在休息"。
 *
 * 日报已经在 /api/digest 里带 gaps（决策缺口按出口归因），页面上原来没有显示，
 * 于是"街上老有人休息"只能靠接口自己看。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const page = readFileSync(new URL('../src/routes/monitor-page.ts', import.meta.url), 'utf8')

test('R671：页面读取并渲染 gaps', () => {
  assert.match(page, /lastGaps = body\.gaps/)
  assert.match(page, /function gapsText\(\)/)
  assert.match(page, /gapsText\(\)\)/)
})

test('R671：没有 gaps 时不留空行残留', () => {
  assert.match(page, /return \'\'/)
})