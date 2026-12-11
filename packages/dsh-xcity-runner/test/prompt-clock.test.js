/**
 * R690：角色要知道**小镇的钟**，而不是服务器时间。
 *
 * 现场：问他几点了，他答「2026-12-11 15:03」——那是云的系统时间；小镇里是第 101 天 08:10。
 * 他手里有 bash，所以会去读 OS；给一条现成的小镇时间，才没理由读外面。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { promptText } from '../lib/adapters/slowvale/respond-sms.js'

test('R690：给了小镇时间就出现在提示里，且写明别报服务器时间', () => {
  const text = promptText('几点了', [], undefined, '', '第101天 08:10')
  assert.ok(text.includes('第101天 08:10'), '小镇时间要出现')
  assert.ok(text.includes('不要报服务器或系统时间'), '要明确禁止报系统时间')
})

test('R690：没给就不出现这一段（老调用方输出不变）', () => {
  const text = promptText('几点了')
  assert.ok(!text.includes('小镇此刻'), '不给就不该有这一段')
})