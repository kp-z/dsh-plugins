import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const client = readFileSync(new URL('../src/client/client.js', import.meta.url), 'utf8')

test('R175：跳转按钮使用运行状态和浏览器可达的目标地址', () => {
  assert.ok(client.includes('lcData.running === true'))
  assert.ok(client.includes("currentTarget.kind === 'remote'"))
  assert.ok(client.includes("currentTarget.baseUrl + '/'"))
  assert.ok(client.includes("window.open(frontendUrl, '_blank', 'noopener')"))
  assert.ok(client.includes('打开 XCity ↗'))
  assert.ok(!client.includes('打开慢谷'))
})
