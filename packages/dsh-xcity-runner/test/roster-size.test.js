/**
 * R644：居民人数是**数据**，不是代码上限。
 *
 * 用户明确纠正过两件事：
 *  1. 不限定人数（不是"这个镇就 5 个人"）；
 *  2. 目标是"真实的城市生活"，干活只是其中一种活动。
 *
 * 这条用例钉住第 1 点里代码该负责的那一半：花名册给多少席位，世界就建多少人；
 * 唯一的结构约束是**恰好一个 lead**（内容校验器强制，零个没人派单、多个没法确定工头）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { createWorld } from '../lib/world/create.js'

function contentWithBigRoster(extraSeats) {
  const content = new ContentRegistry()
  content.loadAll(builtinPacks(), { allowOverride: true })
  const roster = content.require('rosters', 'roster.software-team', 'x')
  const nonLead = roster.seats.filter((seat) => seat.role !== 'lead')
  const extra = extraSeats.map((_, i) => ({ ...nonLead[i % nonLead.length], name: '居民' + String(i + 1) }))
  const pack = {
    manifest: {
      id: 'pack.probe-big',
      name: '探针',
      version: '0.0.1',
      schemaVersion: 1,
      description: '探针：大花名册',
      requires: ['pack.default'],
      provides: ['rosters'],
      overrides: ['rosters/roster.software-team'],
    },
    entries: { rosters: [{ ...roster, seats: [...roster.seats, ...extra] }] },
  }
  const issues = content.load(pack, { allowOverride: true })
  return { content, issues }
}

test('R644：花名册给 12 席，世界就有 12 个居民（代码里没有人数上限）', () => {
  const { content, issues } = contentWithBigRoster(new Array(7).fill(null))
  assert.equal(issues.filter((row) => row.level === 'error').length, 0, '扩到 12 人不应违反任何内容约束')
  const world = createWorld({ content, scene: 'scene.default-town', createdAt: '2026-01-01T00:00:00.000Z', taskSets: [] })
  assert.equal(world.agents.length, 12)
  assert.equal(new Set(world.agents.map((a) => a.id)).size, 12, '每个人的 id 唯一')
})

test('R644：唯一的结构约束是"恰好一个 lead"', () => {
  const { content } = contentWithBigRoster([])
  const roster = content.require('rosters', 'roster.software-team', 'x')
  const twoLeads = { ...roster, id: 'roster.two-leads', seats: [...roster.seats, { ...roster.seats.find((s) => s.role === 'lead'), name: '第二个工头' }] }
  const issues = content.load({
    manifest: {
      id: 'pack.probe-two-leads', name: '探针', version: '0.0.1', schemaVersion: 1,
      description: '探针：两个 lead', requires: ['pack.default'], provides: ['rosters'],
      overrides: ['rosters/roster.two-leads'],
    },
    entries: { rosters: [twoLeads] },
  }, { allowOverride: true })
  assert.ok(issues.some((row) => /恰好有一个 lead/.test(String(row.message))), '两个 lead 必须被内容校验拦下')
})
