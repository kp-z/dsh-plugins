/**
 * R733：常驻提示词要以**独立 section** 挂到每个角色会话，不拼进人设。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/bridge/character-bridge.ts', import.meta.url), 'utf8')

test('R733：建会话时读一次 standingPrompt，非空才注册 section', () => {
  assert.match(src, /const STANDING_SECTION_NAME = 'xcity:standing-prompt'/)
  assert.match(src, /const standing = options\.standingPrompt\?\.\(\) \?\? ''/)
  assert.match(src, /if \(standing\.trim\(\) !== ''\)/)
  assert.match(src, /registrar\.section\(\{ name: STANDING_SECTION_NAME, order: order \+ 1, text: standing \}\)/)
})