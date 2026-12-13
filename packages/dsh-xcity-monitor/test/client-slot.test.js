/**
 * R732：入口必须挂在 root 作用域的左上角，不进侧边栏/底栏、不跟会话。
 *
 * 用户要求：monitor 不应该放到侧边栏或底栏，而是左侧左上、不属于哪个对话。
 * 所以只注册 shell.overlay（root 作用域，覆盖在一切主面板之上），
 * 由它渲染常驻左上角按钮 + 点开的覆盖层卡片；不再碰 'main' 与 betterSidebar。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const client = readFileSync(new URL('../lib/client.iife.js', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('R732：只注册 shell.overlay（root 作用域）', () => {
  assert.match(client, /name: 'shell\.overlay'/)
  assert.doesNotMatch(client, /name: 'main'/, '不该再往主区注册')
  assert.doesNotMatch(client, /registerTab\(/, '不该再往侧边栏注册标签')
})

test('R732：左上角按钮与覆盖层样式都在产物里', () => {
  assert.match(client, /\.xm-seat\s*\{/)
  assert.match(client, /\.xm-overlay\s*\{/)
})

test('R732：清单不再声明 betterSidebar 注入', () => {
  assert.deepEqual(pkg.dsh.client.inject, ['slots'])
})