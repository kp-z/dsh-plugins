/** R151：React 页面要注册原生 sidebarRightTabs + sidebar.right.pane.tab。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
const client = readFileSync(new URL('../lib/client.iife.js', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
test('R151：注册原生 React 页面入口', () => {
  assert.match(client, /sidebarRightTabs/)
  assert.match(client, /name: 'sidebar\.right\.pane\.tab'/)
  assert.match(client, /kind: KEY/)
  assert.doesNotMatch(client, /shell\.overlay/)
  assert.doesNotMatch(client, /registerTab\(/)
})
test('R151：声明 sidebarRightTabs 注入', () => {
  assert.deepEqual(pkg.dsh.client.inject, ['slots', 'sidebarRightTabs'])
  assert.match(client, /inject: \['slots', 'sidebarRightTabs'\]/)
})
