/**
 * 交付契约 team.projection 的验收（原验收文件 test/client-plugin.test.js 随旧前端删除）。
 *
 * 这条契约说的是**来源**：成员/任务来自官方 agentTeam projection，不轮询、不解析 tool call。
 * 旧前端删掉之后"谁在展示"变了，但"从哪来"这条不能变——所以验收改成对组合根的静态断言。
 *
 * 静态断言是弱的，但比"没有验收"强：它至少会在有人把 projection 换成轮询或解析时变红。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const root = new URL('../', import.meta.url)
const read = (rel) => readFileSync(new URL(rel, root), 'utf8')

test('团队投影：只从 agentTeams 服务取，不解析 tool call', () => {
  const index = read('src/index.ts')
  assert.match(index, /agentTeams/, '组合根必须消费 agentTeams 服务')
  assert.ok(
    !/JSON\.parse\([^)]*tool_call/.test(index),
    '不许从 tool call 里解析成员（那是观察实现细节，不是投影）',
  )
})

test('前端本体只有 web/ 一份；client 入口只用于 DSH 左侧栏 tab', () => {
  // task-72 之前这里断言"lib/web/main.js 不许存在"——那时前端交给外部 Slow Vale 构建产物，
  // 本仓库不该再长出一个自己的页面。现在反过来：运行插件自己服务 web/，构建把它拷进 lib/web。
  // 要钉的性质没变——**页面源码只有一份**，lib/web 是它按 build-assets 拷出来的副本，
  // 不是从别处搬来的一套第二实现（"改了 web/ 却没生效"就是这份副本失配的样子）。
  assert.equal(read('lib/web/index.html'), read('web/index.html'), 'lib/web 必须就是 web/ 的拷贝')
  // client 入口现在**是需要的**：DSH 左侧栏 tab 靠它加载（package.json 的 exports[./client]）。
  // 但它只能是「宿主加载器里注册一个槽位」，不能重新长成一个自带前端的页面。
  assert.match(read('package.json'), /"\.\/client"/)
  assert.doesNotMatch(read('lib/client.iife.js'), /document\.body\.appendChild\(\s*document\.createElement\(\s*'div'\s*\)\s*\)/)
})
