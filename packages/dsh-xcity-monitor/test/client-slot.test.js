/** R152：monitor 是左侧独立 React 页面。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
const client = readFileSync(new URL('../lib/client.iife.js', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
test('R152：注册左侧 betterSidebar React 页面', () => {
  assert.match(client, /betterSidebar/)
  assert.match(client, /registerTab\(/)
  assert.match(client, /component: Panel/)
  assert.doesNotMatch(client, /shell\.overlay/)
  assert.doesNotMatch(client, /sidebar\.right\.pane\.tab/)
})
test('R152：声明 betterSidebar 注入', () => {
  assert.deepEqual(pkg.dsh.client.inject, ['betterSidebar'])
  assert.match(client, /inject: \['betterSidebar'\]/)
})
