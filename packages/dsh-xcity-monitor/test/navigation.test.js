import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const client = readFileSync(new URL('../src/client/client.js', import.meta.url), 'utf8')
const host = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R175：跳转只依赖运行状态与 runner 返回的页面地址', () => {
  assert.ok(client.includes("typeof lcData.frontendUrl === 'string'"))
  assert.ok(client.includes('进入 XCity ↗'))
  assert.ok(!client.includes('打开慢谷'))
  assert.ok(!client.includes("currentTarget.baseUrl + '/'"))
})

test('R176：入口是独立可点击真实截图大卡，状态不可用时不伪装为链接', () => {
  assert.ok(client.includes("key: 'xcity-entry'"))
  assert.ok(client.includes("h(frontendUrl === null ? 'div' : 'a'"))
  assert.ok(client.includes("src: GAME_IMAGE_URL, alt: 'XCity 小镇实时游戏画面'"))
  assert.ok(client.includes("h(Card, { key: 'xcity-entry', title: '进入小镇'"))
  assert.ok(!client.includes("key: 'open-frontend'"))
})

test('R177：dashboard 使用双列卡片网格并在窄屏回落单列', () => {
  assert.ok(client.includes('.xm-view { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));'))
  assert.ok(client.includes('.xm-view { grid-template-columns: minmax(0, 1fr); padding-left: 10px; }'))
  assert.ok(client.includes("h(Card, { key: 'xcity-entry', title: '进入小镇'"))
})

test('R176：真实游戏截图确实进入 monitor 可发包资产', () => {
  const image = fileURLToPath(new URL('../lib/slowvale-walk.jpg', import.meta.url))
  assert.ok(statSync(image).size > 30_000)
  assert.ok(host.includes("/assets/slowvale-walk.jpg"))
  assert.ok(host.includes("content-type', 'image/jpeg'"))
  assert.ok(host.includes("readFileSync(new URL('./slowvale-walk.jpg', import.meta.url))"))
})

test('R178：首页卡片等高并补充当前快照摘要', () => {
  assert.ok(client.includes('grid-auto-rows: auto'))
  assert.ok(client.includes('align-items: stretch'))
  assert.ok(client.includes('min-height: 100%'))
  assert.ok(client.includes("key: 'snapshot-summary'"))
  assert.ok(client.includes("label: '居民'"))
  assert.ok(client.includes("label: '进行中工单'"))
  assert.ok(client.includes("label: '场所'"))
})

test('R179：首页控制台跨两列，消除下半屏空槽', () => {
  assert.ok(client.includes('grid-auto-rows: auto'))
  assert.ok(client.includes('.xm-card-wide { grid-column: 1 / -1'))
  assert.ok(client.includes("className: 'xm-card-wide'"))
  assert.ok(client.includes("props.className === undefined"))
})

test('R181：目标按钮移入云端机器信息卡', () => {
  assert.ok(client.includes("key: 'machine'"))
  assert.ok(client.includes("title: '云端机器'"))
  assert.ok(client.includes("className: 'xm-machine-grid'"))
  assert.ok(client.includes("label: '延迟'"))
  assert.ok(client.includes("label: '协议'"))
  assert.ok(!client.includes("className: 'xm-tabs'"))
})

test('R182：云端机器卡展示可访问地址', () => {
  assert.ok(client.includes("className: 'xm-machine-address'"))
  assert.ok(client.includes("currentTarget.baseUrl"))
  assert.ok(client.includes("访问地址"))
})
