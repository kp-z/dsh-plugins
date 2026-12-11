/**
 * R700：办公室叫 Lumon公司；每个 Agent 有自己的小工作区（repo/config/notes/out）。
 *
 * 用户要求：workspace 里每个 Agent 都有一个小 workspace，再区分他们的各种配置；
 * 先把框架设计好，之后他们才能 clone 代码、做研究、开始干活。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

import { AGENT_WORKSPACE_DIRS, agentAreaOf, ensureAgentArea } from '../lib/adapters/slowvale/agent-workspace.js'
import { DEFAULT_CIRCUIT } from '../lib/adapters/slowvale/stage.js'

test('R700：办公室的名字是 Lumon公司', () => {
  const office = DEFAULT_CIRCUIT.find((place) => place.id === 'place:office.tech_company_1')
  assert.ok(office)
  assert.equal(office.label, 'Lumon公司')
})

test('R700：每个 agent 一个目录，里面四类文件分开放', () => {
  const root = mkdtempSync(join(tmpdir(), 'xcity-ws-'))
  try {
    const area = ensureAgentArea(root, 'agent-3', '俊伟')
    assert.ok(area !== null)
    assert.equal(area, join(root, 'agents', 'agent-3'))
    for (const dir of AGENT_WORKSPACE_DIRS) assert.ok(existsSync(join(area, dir)), dir + ' 应当存在')
    assert.match(readFileSync(join(area, 'README.md'), 'utf8'), /俊伟/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('R700：不同 agent 不共享目录；没有工作区根时返回 null（不编路径）', () => {
  assert.notEqual(agentAreaOf('/tmp/root', 'agent-1'), agentAreaOf('/tmp/root', 'agent-2'))
  assert.equal(agentAreaOf('', 'agent-1'), null)
  assert.equal(agentAreaOf(null, 'agent-1'), null)
})

test('R700：目录名里的奇怪字符不会跑出工作区', () => {
  const area = agentAreaOf('/tmp/root', '../../etc/passwd')
  assert.ok(area !== null)
  // 斜杠与点都被替换掉了，所以路径里不会出现 `..` 段，也不会跳出 /tmp/root/agents。
  assert.ok(area.startsWith('/tmp/root/agents/'))
  assert.ok(!area.split('/').includes('..'))
})