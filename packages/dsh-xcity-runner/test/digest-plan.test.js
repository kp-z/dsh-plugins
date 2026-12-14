/**
 * R145：digest 要发出每人的真实作息。
 *
 * 我按仓库内置作息算「工作时段」，得出「工作时段里休息 1195 分钟」这种结论；
 * 而云端作息是内容包给的（五个人 14:45 一起在海滩「出去放松一下」，只有 leisure 段才产出这句话）。
 * 没有真实作息，任何占比都会算歪。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R145：digest 每人带 plan（段 + 起止）', () => {
  assert.match(src, /const rows = planOf\(agent\.id, dayNumberAt\(world\.tick\)\)/)
  assert.match(src, /part: row\.part,/)
  assert.match(src, /to: index \+ 1 < rows\.length \? rows\[index \+ 1\]!\.from : 1440,/)
})