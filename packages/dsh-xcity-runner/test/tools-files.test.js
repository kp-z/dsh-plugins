/**
 * R712：角色自己的文件工具。边界是这个工具唯一重要的部分。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveInArea } from '../lib/tools/files.js'

test('R712：相对路径落在工作区里', () => {
  const area = '/w/agents/agent-1'
  assert.equal(resolveInArea(area, 'notes/a.md'), '/w/agents/agent-1/notes/a.md')
  assert.equal(resolveInArea(area, ''), area)
})

test('R712：绝对路径与 ../ 都拒（绕不出去）', () => {
  const area = '/w/agents/agent-1'
  assert.throws(() => resolveInArea(area, '/etc/passwd'), /相对路径/)
  assert.throws(() => resolveInArea(area, '../../agent-2/secret.txt'), /工作区外面/)
  assert.throws(() => resolveInArea(area, 'notes/../../x'), /工作区外面/)
})

test('R712：工作区里可以正常建目录写文件（本地夹具）', () => {
  const root = mkdtempSync(join(tmpdir(), 'xcity-files-'))
  try {
    const area = join(root, 'agents', 'agent-2')
    mkdirSync(join(area, 'notes'), { recursive: true })
    const target = resolveInArea(area, 'notes/todo.md')
    writeFileSync(target, 'hi')
    assert.ok(target.startsWith(area))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})