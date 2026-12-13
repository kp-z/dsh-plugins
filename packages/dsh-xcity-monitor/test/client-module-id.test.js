/**
 * R725：客户端模块 ID 契约。
 *
 * 宿主 loader 的来源是 `packages/client/modules/src/client/manifest.ts`：
 * 「Entry name == package name」。构建产物自报的 id 必须等于 package.json 的 name，
 * 否则浏览器侧会报 `loaded without registering "<包名>"`，面板永远同步不上。
 *
 * 这个用例读**构建产物**而不是源码：源码对、产物旧，照样会炸。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const bundle = readFileSync(new URL('../lib/client.iife.js', import.meta.url), 'utf8')

test('R725：bundle 自报的 id 等于包名', () => {
  const match = bundle.match(/id:\s*['\"]([^'\"]+)['\"]/)
  assert.ok(match !== null, 'bundle 里应当有 __ModuleLoader__.load({ id })')
  assert.equal(match[1], pkg.name, 'id 必须等于 package.json 的 name，否则宿主报 loaded without registering')
})

test('R725：不能残留旧的无 scope 注册名', () => {
  assert.doesNotMatch(bundle, /id:\s*['\"]dsh-xcity-monitor['\"]/)
})