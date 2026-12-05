/**
 * 流程 10：账本契约测试。
 *
 * 这条测试防的是**回归**：docs/API-COVERAGE.md 是给人和前端看的事实表，
 * 一旦有人往里写下"未实现"，或写了四类之外的状态，这里立刻红。
 *
 * 不启动服务、不联网：只读文档 + 路由导出的 allow 列表。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { ALLOWED_PATHS } from '../lib/adapters/slowvale/routes.js'

const here = dirname(fileURLToPath(import.meta.url))
const doc = readFileSync(join(here, '..', 'docs', 'API-COVERAGE.md'), 'utf8')

/** 四类状态，顺序即"确定性"从高到低。 */
const STATES = ['真实', '派生', '空态', '未实现']

/**
 * 只解析"端点账本"三张表（§1 缺口、§2 原实现、§4 其余族）。
 * §3 是"这些不是 API"的说明表，第 4 列不是状态，不参与统计。
 */
function ledgerRows() {
  const rows = []
  let section = ''
  for (const line of doc.split('\n')) {
    const heading = /^##\s+(\d+)\./.exec(line)
    if (heading !== null) {
      section = heading[1]
      continue
    }
    if (section !== '1' && section !== '2' && section !== '4') continue
    const cells = line.split('|').map((cell) => cell.trim())
    // | 端点 | 方法 | 面板 | 状态 | 来源 | 备注 | → 去掉首尾空串后 6 列
    if (cells.length !== 8) continue
    const [, endpoint, method, , state] = cells
    if (!endpoint.startsWith('`/')) continue
    rows.push({ section, endpoint: endpoint.replace(/`/g, ''), method, state })
  }
  return rows
}

test('账本：每一行的状态必须是四类之一', () => {
  const rows = ledgerRows()
  assert.ok(rows.length >= 40, '账本行数太少，表格结构可能被改坏了：' + String(rows.length))
  const bad = rows.filter((row) => !STATES.includes(row.state))
  assert.deepEqual(bad, [], '这些行的状态不在四类里：' + JSON.stringify(bad))
})

test('账本：状态为「未实现」的行数必须是 0（静默 {} 清零）', () => {
  const rows = ledgerRows()
  const missing = rows.filter((row) => row.state === '未实现')
  assert.deepEqual(missing, [], '还有未实现端点：' + missing.map((row) => row.endpoint).join(', '))
})

test('账本：路由 allow 列表里的每条路径都必须在账本里登记', () => {
  const documented = new Set(ledgerRows().map((row) => row.endpoint))
  const missing = ALLOWED_PATHS.filter((path) => !documented.has(path))
  assert.deepEqual(missing, [], '这些路径实现了但没进账本：' + missing.join(', '))
})
