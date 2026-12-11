/**
 * R689：短信气泡上的时间必须是**游戏历**，不是现实日期。
 *
 * 现场：截图上写着「第739961天 06:11」——那是 2026 年距 0001-01-01 的天数。
 * 前端按游戏历原点（0001-01-01）换算我们给的 sent_at，而我们给的是现实 ISO。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const routes = readFileSync(new URL('../src/adapters/slowvale/routes.ts', import.meta.url), 'utf8')
const sms = readFileSync(new URL('../src/adapters/slowvale/sms.ts', import.meta.url), 'utf8')

test('R689：sent_at 由 tick 换算（有 tick 时不吐现实 ISO）', () => {
  assert.match(routes, /sent_at: message\.tick === undefined \? message\.sentAt : gameSentAtOf\(message\.tick\)/)
  assert.match(routes, /function gameSentAtOf\(tick: number\): string \{/)
})

test('R689：消息上真的存了 tick（发送与回复都记）', () => {
  assert.match(sms, /tick\?: number \| undefined/)
  assert.match(sms, /tick: input\.tick/)
})