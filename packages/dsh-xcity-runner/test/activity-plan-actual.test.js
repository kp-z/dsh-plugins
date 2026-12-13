/**
 * R727：活动账本要能区分「本来只打算干 1 分钟」和「打算干 51 分钟、1 分钟就被打断」。
 *
 * 真机上 kp 连续出现过 18 段 1 分钟的「干活」，只凭 from/to 无法判断是决策错了还是被打断。
 * 投影里加 planned（endsAt−startedAt）与 actual（endedAt−startedAt）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R727：活动投影带 planned 与 actual', () => {
  assert.match(source, /planned: row\.endsAt - row\.startedAt/)
  assert.match(source, /actual: \(row\.endedAt \?\? world\.tick\) - row\.startedAt/)
})