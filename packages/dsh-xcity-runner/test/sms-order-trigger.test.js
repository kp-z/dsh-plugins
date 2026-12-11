/**
 * R698：玩家短信里的「这就去」是命令，不是自选。
 *
 * 现场：kp 回「好，我不睡了，这就去公司上班」，人确实走到了办公室，但 digest 显示
 * 「科技公司 · 办公室 [睡觉]」——因为命令 trigger 标的是 self，applyAgentActivity 不打断
 * 正在进行的睡眠，到了目的地还是 sleeping。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R698：短信承诺入队时用 order，让世界真的打断当前活动', () => {
  assert.match(index, /trigger: \{ kind: 'order', text: sms\.reply\.text \}/)
})

test('R698：不再用 self 标玩家短信的承诺', () => {
  assert.doesNotMatch(index, /trigger: \{ kind: 'self', text: sms\.reply\.text \}/)
})