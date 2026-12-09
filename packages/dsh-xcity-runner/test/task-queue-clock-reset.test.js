/**
 * R654：世界停一下再启动，不该把停摆算成"排队超时"。
 *
 * 现场：一张单在停世界前投递、重启后立刻被判
 * `[timeout] 投递后 3326 秒这一轮还没开跑`（55 分钟）。
 * 生命周期停的是 ticker，进程还活着，deliveredAtMs 一直留着；
 * 重启用墙钟一比就成了"早就超时"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/adapters/slowvale/task-execution.ts', import.meta.url), 'utf8')
const root = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R654：执行器提供 resetQueueClocks，只重置"还没开跑"的投递', () => {
  assert.match(source, /resetQueueClocks\(\): number/)
  assert.match(source, /delivery\.startedAtMs !== undefined \|\| delivery\.deliveredAtMs === undefined/)
  assert.match(source, /delivery\.deliveredAtMs = now\(\)/)
})

test('R654：启动世界时会调用它', () => {
  assert.match(root, /taskExecution\?\.resetQueueClocks\(\)/)
})
