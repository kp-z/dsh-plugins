/**
 * R734：人在哪就在哪办——脚下能办这件事，就别为它横穿全城。
 *
 * 真机：一次跨场所出行固定 30 分钟，「在路上」占掉 29% 的时间，比干活（10%）多近三倍。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/sim/life.ts', import.meta.url), 'utf8')

test('R734：pickVenue 先看脚下这个场所能不能办', () => {
  assert.match(src, /const here = placeOf\(world, agent\)\n\s+if \(here !== null && placeRoleOf\(here\) === role\) return here/)
  assert.match(src, /for \(const place of venuesOf\(world, role\)\)/)
})