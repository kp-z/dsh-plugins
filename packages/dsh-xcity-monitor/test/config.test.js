/**
 * 卡66-4：配置解析测试（不联网、不起服务）。
 *
 * 盯的是"坏配置不能把插件弄死"这条：remote 缺 baseUrl、id 重复、超时非法——
 * 全部降级成"丢掉这个目标 + 一句 issue"，而不是抛。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_ROUTE_PREFIX, DEFAULT_TIMEOUT_MS, resolveConfig } from '../lib/config.js'

test('默认值：前缀 /xcity-monitor、超时 8s、无目标也不报错', () => {
  const resolved = resolveConfig({})
  assert.equal(resolved.routePrefix, DEFAULT_ROUTE_PREFIX)
  assert.deepEqual(resolved.targets, [])
  assert.deepEqual(resolved.issues, [])
  assert.equal(DEFAULT_TIMEOUT_MS, 8000)
})

test('前缀规范化：补前导斜杠、去掉结尾斜杠、空串退回默认', () => {
  assert.equal(resolveConfig({ routePrefix: 'xcity-monitor' }).routePrefix, '/xcity-monitor')
  assert.equal(resolveConfig({ routePrefix: '/xcity-monitor/' }).routePrefix, '/xcity-monitor')
  assert.equal(resolveConfig({ routePrefix: '  /xcity-monitor//  ' }).routePrefix, '/xcity-monitor')
  assert.equal(resolveConfig({ routePrefix: '' }).routePrefix, DEFAULT_ROUTE_PREFIX)
})

test('local 目标：baseUrl 可留空（= 同进程），name 缺省用 id', () => {
  const resolved = resolveConfig({ targets: [{ id: 'local', kind: 'local' }] })
  assert.deepEqual(resolved.issues, [])
  assert.deepEqual(resolved.targets, [
    { id: 'local', name: 'local', kind: 'local', baseUrl: '', tokenEnv: '', timeoutMs: DEFAULT_TIMEOUT_MS },
  ])
})

test('remote 目标：baseUrl 结尾斜杠被去掉，tokenEnv 原样保留', () => {
  const resolved = resolveConfig({
    targets: [{ id: 'cloud', name: '云端', kind: 'remote', baseUrl: 'https://xcity.test/', tokenEnv: 'XCITY_CLOUD_TOKEN', timeoutMs: 3000 }],
  })
  assert.deepEqual(resolved.issues, [])
  assert.deepEqual(resolved.targets, [
    { id: 'cloud', name: '云端', kind: 'remote', baseUrl: 'https://xcity.test', tokenEnv: 'XCITY_CLOUD_TOKEN', timeoutMs: 3000 },
  ])
})

test('remote 缺 baseUrl：丢掉并留 issue（远端必须有地址）', () => {
  const resolved = resolveConfig({ targets: [{ id: 'cloud', kind: 'remote' }] })
  assert.deepEqual(resolved.targets, [])
  assert.equal(resolved.issues.length, 1)
  assert.match(resolved.issues[0], /remote 但没配 baseUrl/)
})

test('id 为空或重复：丢掉并留 issue（id 是前端切换目标的键，不能猜）', () => {
  const resolved = resolveConfig({
    targets: [{ id: '  ', kind: 'local' }, { id: 'a', kind: 'local' }, { id: 'a', kind: 'local' }],
  })
  assert.deepEqual(resolved.targets.map((row) => row.id), ['a'])
  assert.equal(resolved.issues.length, 2)
  assert.match(resolved.issues[0], /缺少 id/)
  assert.match(resolved.issues[1], /id 重复/)
})

test('baseUrl 不是 http(s)：丢掉并留 issue', () => {
  const resolved = resolveConfig({ targets: [{ id: 'bad', kind: 'remote', baseUrl: 'ftp://xcity.test' }] })
  assert.deepEqual(resolved.targets, [])
  assert.match(resolved.issues[0], /不是 http\(s\) 地址/)
})

test('超时非法（0 / 负数 / NaN）：退回默认 8000', () => {
  const resolved = resolveConfig({
    targets: [
      { id: 'zero', kind: 'local', timeoutMs: 0 },
      { id: 'negative', kind: 'local', timeoutMs: -5 },
      { id: 'nan', kind: 'local', timeoutMs: Number.NaN },
    ],
  })
  assert.deepEqual(resolved.targets.map((row) => row.timeoutMs), [8000, 8000, 8000])
})
