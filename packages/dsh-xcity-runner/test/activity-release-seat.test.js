/**
 * R730：活动结束要释放座位，否则人会永久卡在椅子上。
 *
 * `available()` 要求 station === null 才允许做下一个决定。
 * 活动自然结束的分支原来只清活动字段、不清 station，于是「结束一次活动」= 这个角色废掉。
 * 真机现场：kp 15:59 之后 87 分钟没有任何活动记录。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/sim/activity.ts', import.meta.url), 'utf8')

test('R730：收尾分支释放座位并把状态放回 idle', () => {
  assert.match(src, /agent\.station = null\n\s+agent\.targetStation = null\n\s+agent\.path = \[\]\n\s+agent\.state = 'idle'/)
})