/**
 * R622：BindingTable —— 绑定表的写入语义。
 *
 * 之前只有"读"，会话建错之后没有任何代码路径能换掉它。这里钉住三条不变式：
 * 1. 一个角色同一时刻只有一条活绑定；
 * 2. 一个会话不能被两个角色同时占用（宁可报错，不静默覆盖）；
 * 3. 归档行只增不减（历史不销毁）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadBindingTable, rebind, saveBindingTable } from '../lib/adapters/slowvale/bindings-table.js'

function table() {
  return {
    live: [
      { sessionId: 's-old', characterId: 'role.kp', channel: 'all', boundAtTick: 0 },
      { sessionId: 's-chen', characterId: 'role.chen', channel: 'all', boundAtTick: 0 },
    ],
    archived: [],
  }
}

test('R622：改绑把旧会话归档，不删除', () => {
  const next = rebind(table(), 'role.kp', 's-new', 42)
  assert.deepEqual(next.live.map((r) => r.sessionId).sort(), ['s-chen', 's-new'])
  const archived = next.archived.find((r) => r.sessionId === 's-old')
  assert.ok(archived, '旧会话应当进归档')
  assert.equal(archived.characterId, 'role.kp')
  assert.equal(archived.archivedAtTick, 42)
  assert.equal(archived.archivedReason, 'rebind')
})

test('R622：同一个会话不能再绑给第二个角色（宁可报错，不静默覆盖）', () => {
  assert.throws(() => rebind(table(), 'role.lin', 's-chen', 1), /已经绑在角色 role.chen 上/)
})

test('R622：重复绑同一条不产生垃圾归档', () => {
  const once = rebind(table(), 'role.kp', 's-new', 5)
  const twice = rebind(once, 'role.kp', 's-new', 6)
  assert.equal(twice.archived.length, once.archived.length, '第二次不该再归档一次')
  assert.equal(twice.live.filter((r) => r.characterId === 'role.kp').length, 1)
})

test('R622：落盘后能原样读回，归档行字段不丢', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bindings-'))
  const file = join(dir, 'bindings.json')
  writeFileSync(file, JSON.stringify({ bindings: [{ sessionId: 's-old', characterId: 'role.kp', channel: 'all', boundAtTick: 0, archivedAtTick: null, archivedReason: null }] }))
  const before = loadBindingTable(file)
  const after = rebind(before, 'role.kp', 's-new', 9)
  saveBindingTable(file, after)
  const reloaded = loadBindingTable(file)
  assert.deepEqual(reloaded.live.map((r) => r.sessionId), ['s-new'])
  assert.equal(reloaded.archived.length, 1)
  assert.equal(reloaded.archived[0].sessionId, 's-old')
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(raw.bindings.filter((r) => r.archivedAtTick === null).length, 1, '活绑定只有一条')
})

test('R622：文件坏了返回空表，不拦启动', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bindings-'))
  const file = join(dir, 'bindings.json')
  writeFileSync(file, '{ not json')
  const loaded = loadBindingTable(file)
  assert.deepEqual(loaded, { live: [], archived: [] })
})
