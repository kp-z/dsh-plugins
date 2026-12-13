/**
 * R733：常驻提示词钩子——新建角色会话时从文件注入，不用改代码、不用重启。
 *
 * 文件：<配置目录>/standing-prompt.md（默认 ~/.dsh/xcity/standing-prompt.md）。
 * 不存在 / 空文件 = 没有这条规矩；超过 8KB 截断并标注。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readStandingPrompt } from '../lib/index.js'

test('R733：文件不存在时返回空串（不塞默认话术）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xcity-standing-'))
  assert.equal(readStandingPrompt(dir), '')
})

test('R733：文件内容原样返回（去首尾空白）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xcity-standing-'))
  writeFileSync(join(dir, 'standing-prompt.md'), '\n  每次开工先读 ROLES.md。\n')
  assert.equal(readStandingPrompt(dir), '每次开工先读 ROLES.md。')
})

test('R733：超过 8KB 截断并标注，不假装全部生效', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xcity-standing-'))
  writeFileSync(join(dir, 'standing-prompt.md'), 'x'.repeat(9000))
  const text = readStandingPrompt(dir)
  assert.ok(text.length < 9000)
  assert.match(text, /常驻提示词已截断/)
})