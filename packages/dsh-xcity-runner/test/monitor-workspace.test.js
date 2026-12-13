/**
 * R723b：监控页要把工作区实况显示出来（状态会说谎，文件不会）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const page = readFileSync(new URL('../src/routes/monitor-page.ts', import.meta.url), 'utf8')

test('R723b：居民行里有文件数与仓库标记', () => {
  assert.match(page, /a\.files/)
  assert.match(page, /a\.hasRepo/)
})