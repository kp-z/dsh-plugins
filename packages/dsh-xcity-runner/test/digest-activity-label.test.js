/**
 * R662：日报不能说谎——没有活动不等于在发呆。
 *
 * 现场：监控页上一大片「待着」，看着像全员雕塑；实际采样发现多数是
 * state='traveling'（正在走去别处）。判据写错，人就以为城市是死的。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R662：日报按状态兜底描述（在路上会说去哪儿）', () => {
  assert.match(source, /agent\.state === 'traveling' && travelingTo !== null/)
  assert.match(source, /'去 ' \+ travelingTo/)
  assert.match(source, /agent\.state === 'walking' \? '在走'/)
})

test('R662：有活动时仍以活动为准（不被状态覆盖）', () => {
  assert.match(source, /const activity = purpose !== undefined/)
})