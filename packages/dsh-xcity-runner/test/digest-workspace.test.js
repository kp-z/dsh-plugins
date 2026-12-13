/**
 * R723：日报要带「他工作区里现在有什么」。状态会撒谎（idle 可能是卡死），文件不会。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

test('R723：digest 的 agent 投影带 files 与 hasRepo', () => {
  assert.match(source, /files,/)
  assert.match(source, /hasRepo,/)
})

test('R723：数文件时跳过 .git，且有上限', () => {
  assert.match(source, /entry\.name === '\.git'/)
  assert.match(source, /n >= 2000/)
})