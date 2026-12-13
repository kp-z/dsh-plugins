/**
 * R731：旅行行必须与活动行分开成形。
 *
 * 一开始把两者塞进同一个 map，旅行的字段被当成活动读，产出 who=undefined、from=NaN 的假记录
 * （真机上确实看到过 NaN:NaN），而「在路上」一条都没出现。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R731：旅行行带 travel 形状，映射时走单独分支', () => {
  assert.match(src, /travelRows\.push\(\{\n\s+travel: \{/)
  assert.match(src, /\.travel !== undefined/)
  assert.match(src, /what: '在路上'/)
})