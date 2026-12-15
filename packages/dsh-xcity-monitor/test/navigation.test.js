import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const client = readFileSync(new URL('../src/client/client.js', import.meta.url), 'utf8')

test('R175：跳转按钮使用运行状态和 runner 返回的目标地址', () => {
  assert.equal((client.match(/lcData\.running === true/g) ?? []).length, 1)
  assert.ok(client.includes("typeof lcData.frontendUrl === 'string'"))
  assert.ok(!client.includes("currentTarget.baseUrl + '/'"))
  assert.ok(client.includes("window.open(frontendUrl, '_blank', 'noopener')"))
  assert.ok(client.includes('打开 XCity ↗'))
  assert.ok(!client.includes('打开慢谷'))
})
