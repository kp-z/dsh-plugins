/**
 * R702：不管从哪个入口开口（工单 / 短信），角色都知道自己的桌子在哪。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { promptText } from '../lib/adapters/slowvale/respond-sms.js'

test('R702：给了工作区就出现在提示里，并说明四类目录', () => {
  const text = promptText('在吗', [], undefined, '', '', '/w/agents/agent-3')
  assert.ok(text.includes('/w/agents/agent-3'))
  assert.ok(text.includes('repo/'))
  assert.ok(text.includes('config/'))
})

test('R702：不给就不出现这一段（老调用方输出不变）', () => {
  const text = promptText('在吗')
  assert.ok(!text.includes('你的工作区'))
})