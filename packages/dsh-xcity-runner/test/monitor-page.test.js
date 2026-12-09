/**
 * R659：独立监控页 —— 它必须能在**不依赖 DSH 宿主**的情况下打开。
 *
 * 侧边栏注册反复不生效，但"看不了小镇"这件事不该被宿主绑住，
 * 所以这条用例盯的是页面本身：自包含、只读既有端点、有启停按钮。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { MONITOR_PAGE } from '../lib/routes/monitor-page.js'

test('R659：页面是自包含 HTML，不引用外部资源', () => {
  assert.match(MONITOR_PAGE, /<!doctype html>/i)
  assert.match(MONITOR_PAGE, /^<\!--/, "文件以注释开头（说明为什么有它）")
  assert.doesNotMatch(MONITOR_PAGE, /<script[^>]+src=/i, '不加载外部脚本')
  assert.doesNotMatch(MONITOR_PAGE, /<link[^>]+href=/i, '不加载外部样式')
})

test('R659：只吃本服务已有的只读端点', () => {
  assert.match(MONITOR_PAGE, /\.\/api/)
  assert.doesNotMatch(MONITOR_PAGE, /https?:\/\//)  // 不许硬编码任何地址
})

test('R659：有启停按钮，且走 lifecycle', () => {
  assert.match(MONITOR_PAGE, /action: 'start'/)
  assert.match(MONITOR_PAGE, /action: 'stop'/)
})