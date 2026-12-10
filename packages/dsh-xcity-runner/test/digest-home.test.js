/**
 * R675：日报要能看见"他有自己的家"。
 *
 * R660 修的是各住各家，但日报里只有"此刻在哪"，于是"他有没有家"只能翻存档。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
const page = readFileSync(new URL('../src/routes/monitor-page.ts', import.meta.url), 'utf8')

test('R675：日报每行带 home 字段', () => {
  assert.match(index, /home: homeOf\(world, agent\)\?\.name \?\? null/)
})

test('R675：监控页把"住哪儿"显示出来', () => {
  assert.match(page, /住 ' \+ a\.home/)
})