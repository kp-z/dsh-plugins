/**
 * 流程 11：覆盖账本里每一条新端点的行为测试。
 *
 * 方式：直接调 handleApi（不起服务、不联网），世界是夹具。
 * 断言的是**前端真正会读的字段**与"不编数据"（没有就空态 + code）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { handleApi } from '../lib/adapters/slowvale/routes.js'
import { NoteStore } from '../lib/adapters/slowvale/notes.js'
import { SmsStore } from '../lib/adapters/slowvale/sms.js'
import { projectSnapshot } from '../lib/adapters/slowvale/project.js'

const OFFICE = 'place:office.tech_company_1'
const SHOP = 'place:residential.mini_market'
/** 第 4 天 10:00（一天 1440 tick）。 */
const TICK = 1440 * 3 + 600

const OPTS = { worldId: 'w1', viewerRoleId: 'agent-1', place: OFFICE, startDate: '2026-01-01' }

const WORLD = {
  id: 'w1',
  name: '测试小镇',
  tick: TICK,
  agents: [
    {
      id: 'agent-1', name: '阿吉', placeId: OFFICE, affinity: { 'agent-2': 90 },
      episodes: [
        { tick: 100, kind: 'work', summary: '修好了打印机', with: ['agent-2'], placeId: OFFICE },
        { tick: 4400, kind: 'meet', summary: '在便利店碰头', with: ['agent-2'], placeId: SHOP },
      ],
    },
    {
      id: 'agent-2', name: '小满', placeId: OFFICE, affinity: { 'agent-1': 70 },
      episodes: [{ tick: 4410, kind: 'meet', summary: '一起吃了饭', with: ['agent-1'], placeId: SHOP }],
    },
    { id: 'agent-3', name: '老周', placeId: SHOP },
  ],
  places: [
    { id: OFFICE, name: '科技公司 · 办公室', asset: 'company', spawn: { x: 0, z: 0 } },
    { id: SHOP, name: '便利店', asset: 'convenience_store', spawn: { x: 0, z: 0 } },
  ],
  stations: [
    { id: 'station.seat-01', name: '1 号工位', kind: 'desk', placeId: OFFICE, capabilities: ['code', 'compute'] },
  ],
  activities: [
    {
      id: 'act-1', agentId: 'agent-1', kind: 'work', skill: 'code', placeId: OFFICE, status: 'completed',
      startedAt: 4400, endsAt: 4430, endedAt: 4430, startedLogSeq: 11, purpose: 'work',
      trigger: { kind: 'player', text: '帮我看看' },
    },
    {
      id: 'act-2', agentId: 'agent-1', kind: 'meet', purpose: 'social', placeId: SHOP, status: 'completed',
      startedAt: 4470, endsAt: 4480, endedAt: 4480, startedLogSeq: 16,
    },
  ],
}

/** 一份可用的上下文：短信与便利贴都是真的存储实例。 */
function makeCtx(world = WORLD) {
  return {
    opts: { ...OPTS },
    account: { email: 'kp@local', password: 'pw' },
    getWorld: () => world,
    token: () => 'local-token',
    log: () => {},
    sms: new SmsStore(),
    notes: new NoteStore(),
    streamClients: () => 0,
    realtimeSeq: () => 0,
  }
}

/** 按前端的方式打一次 /api。 */
async function call(ctx, method, path, body) {
  let status = 0
  let text = ''
  const req = {
    method,
    on(event, handler) {
      if (event === 'data' && body !== undefined) handler(Buffer.from(JSON.stringify(body)))
      if (event === 'end') handler()
      return this
    },
  }
  const res = {
    writeHead(code) { status = code },
    end(payload) { text = payload },
  }
  const handled = await handleApi(ctx, req, res, new URL('http://localhost' + path))
  assert.equal(handled, true, path + ' 没有走到 /api 层')
  return { status, body: JSON.parse(text) }
}

// ── 角色档案：记忆 / 变化 ────────────────────────────────────────────────
test('角色记忆：来自 episodes，按天从新到旧，和玩家同场标 player_bond', async () => {
  const ctx = makeCtx()
  const own = await call(ctx, 'GET', '/api/game/role-memories?role_id=agent-1')
  assert.equal(own.status, 200)
  assert.equal(own.body.items.length, 2)
  // 第 4 天（tick 4400）的在最前面：前端按数组顺序分组。
  assert.equal(own.body.items[0].day_number, 4)
  assert.equal(own.body.items[0].kind, 'daily_event')
  assert.match(own.body.items[0].content, /在便利店碰头/)
  assert.match(own.body.items[0].content, /便利店/)
  assert.match(own.body.items[0].content, /小满/)
  assert.equal(own.body.items[1].day_number, 1)
  assert.equal(own.body.has_more, false)

  const peer = await call(ctx, 'GET', '/api/game/role-memories?role_id=agent-2')
  assert.equal(peer.body.items[0].kind, 'player_bond', '和观众同场的情节要标成玩家羁绊')

  const filtered = await call(ctx, 'GET', '/api/game/role-memories?role_id=agent-2&kind=daily_event')
  assert.deepEqual(filtered.body.items, [])
  assert.equal(filtered.body.code, 'no_memories_recorded')

  const unknown = await call(ctx, 'GET', '/api/game/role-memories?role_id=nobody')
  assert.equal(unknown.body.code, 'role_not_found')
  assert.deepEqual(unknown.body.items, [])
})

test('角色记忆：before_day / before_id 翻页只给更旧的条目', async () => {
  const ctx = makeCtx()
  const page = await call(ctx, 'GET', '/api/game/role-memories?role_id=agent-1&before_day=4&before_id=440001')
  assert.deepEqual(page.body.items.map((item) => item.day_number), [1])
})

test('角色变化：来自 activities，group 落在前端图标表里，summaries 不编', async () => {
  const ctx = makeCtx()
  const res = await call(ctx, 'GET', '/api/game/role-changes?role_id=agent-1&days=7')
  assert.equal(res.status, 200)
  assert.equal(res.body.from_day, 1)
  assert.equal(res.body.through_day, 4)
  assert.deepEqual(res.body.summaries, [], '本镇没有每日财务结算，不能编')
  assert.equal(res.body.events.length, 2)
  // 最新的在前：10:30 的交谈 → 08:20 的干活。
  assert.equal(res.body.events[0].text, '聊天 · 便利店')
  assert.equal(res.body.events[0].group, 'relationship')
  assert.equal(res.body.events[0].day_number, 4)
  assert.equal(res.body.events[0].time_label, '02:30')
  assert.deepEqual(res.body.events[0].log_jump, { record_ids: [16] })
  // 玩家触发的活动单独成组，前端会画成"玩家"里程碑。
  assert.equal(res.body.events[1].group, 'player')

  const idle = await call(makeCtx({ ...WORLD, activities: [] }), 'GET', '/api/game/role-changes?role_id=agent-1')
  assert.deepEqual(idle.body.events, [])
  assert.equal(idle.body.code, 'no_changes_recorded')
})

// ── 便利贴 ──────────────────────────────────────────────────────────────
test('便利贴：写入后快照的 role.player_note 与会话卡片都能看到', async () => {
  const ctx = makeCtx()
  const posted = await call(ctx, 'POST', '/api/game/player/sticky-note', { role_id: 'agent-2', content: '  记得买牛奶  ' })
  assert.equal(posted.status, 200)
  assert.equal(posted.body.world_id, 'w1')
  assert.equal(posted.body.role_id, 'agent-2')
  assert.equal(posted.body.action_id, 'note-1')
  assert.equal(posted.body.note.content, '记得买牛奶', '首尾空白必须去掉')
  assert.equal(posted.body.note.valid_through_day, 11, '第 4 天 + 7 天有效期')

  const snapshot = projectSnapshot(WORLD, { ...OPTS, notes: ctx.notes })
  assert.equal(snapshot.role.player_note.content, '记得买牛奶')
  assert.equal(snapshot.viewer.core.player_note.content, '记得买牛奶')

  const conversation = await call(ctx, 'GET', '/api/game/player/conversation?role_id=agent-2&limit=50')
  assert.deepEqual(conversation.body.sticky_notes.map((note) => note.content), ['记得买牛奶'])
  assert.equal(conversation.body.sticky_notes[0].kind, 'post')

  const cleared = await call(ctx, 'POST', '/api/game/player/sticky-note/clear', { role_id: 'agent-2' })
  assert.equal(cleared.body.cleared, true)
  assert.equal(cleared.body.action_id, 'clear-2')
  const after = projectSnapshot(WORLD, { ...OPTS, notes: ctx.notes })
  assert.equal(after.role.player_note, null)

  const again = await call(ctx, 'POST', '/api/game/player/sticky-note/clear', { role_id: 'agent-2' })
  assert.equal(again.body.cleared, false, '本来没有笔记时不能假装清过')
})

test('便利贴：空内容 400，超长 400（不静默吞）', async () => {
  const ctx = makeCtx()
  const empty = await call(ctx, 'POST', '/api/game/player/sticky-note', { role_id: 'agent-2', content: '   ' })
  assert.equal(empty.status, 400)
  assert.equal(empty.body.detail.code, 'empty_content')
  const long = await call(ctx, 'POST', '/api/game/player/sticky-note', { role_id: 'agent-2', content: 'x'.repeat(141) })
  assert.equal(long.status, 400)
  assert.equal(long.body.detail.code, 'content_too_long')
})

// ── 紧急留言 / 钱包 ─────────────────────────────────────────────────────
test('紧急留言：真的写进该角色的短信线程', async () => {
  const ctx = makeCtx()
  const sent = await call(ctx, 'POST', '/api/game/player/urgent-message', { role_id: 'agent-2', content: '马上回来' })
  assert.equal(sent.body.ok, true)
  assert.equal(sent.body.delivered, true)
  assert.equal(sent.body.code, 'urgent_message_stored')
  const threads = await call(ctx, 'GET', '/api/game/phone/sms/threads')
  assert.equal(threads.body.threads.length, 1)
  assert.equal(threads.body.threads[0].last_message, '马上回来')
})

test('钱包：同步给本地固定账本；支付明确拒绝', async () => {
  const ctx = makeCtx()
  const sync = await call(ctx, 'POST', '/api/game/player/wallet/sync')
  assert.equal(sync.status, 200)
  assert.equal(sync.body.wallet.balance, 128000)
  assert.equal(sync.body.money, 128000)
  assert.equal(sync.body.code, 'local_wallet')
  const pay = await call(ctx, 'POST', '/api/game/player/wallet/pay', { role_id: 'agent-1', amount: 10 })
  assert.equal(pay.body.ok, false)
  assert.equal(pay.body.code, 'wallet_pay_unsupported')
})

// ── 互动额度 / 换装建议 / 姿态 / 玩家商店 ─────────────────────────────────
test('互动额度：字段名与前端逐字对齐，成本全 0', async () => {
  const res = await call(makeCtx(), 'GET', '/api/game/player/interaction-quota?role_id=agent-1')
  assert.equal(res.status, 200)
  for (const key of ['uses_left_today', 'interaction_daily_limit', 'gesture_cost', 'urgent_message_cost', 'call_cost', 'sticky_note_cost', 'sticky_note_max_chars', 'sticky_note_valid_days']) {
    assert.equal(typeof res.body[key], 'number', '缺字段会让面板算不出额度：' + key)
  }
  assert.equal(res.body.sticky_note_cost, 0)
  assert.equal(res.body.sticky_note_max_chars, 140)
})

test('换装建议：由外观派生；没有这个角色就说没有', async () => {
  const res = await call(makeCtx(), 'POST', '/api/game/player/outfit-suggestion', { role_id: 'agent-1', clothing_id: 'c1', note: '' })
  assert.equal(res.status, 200)
  assert.equal(res.body.action_id, null)
  assert.equal(typeof res.body.suggestion.outfit_style, 'number')
  assert.match(res.body.message, /外观/)
  const missing = await call(makeCtx(), 'POST', '/api/game/player/outfit-suggestion', { role_id: 'nobody' })
  assert.equal(missing.body.code, 'role_not_found')
})

test('姿态：由 affinity 派生并按熟悉度倒序', async () => {
  const res = await call(makeCtx(), 'GET', '/api/game/player/stance?role_id=agent-1')
  assert.equal(res.body.role_id, 'agent-1')
  assert.equal(res.body.toward.length, 1)
  assert.equal(res.body.toward[0].role_id, 'agent-2')
  assert.equal(res.body.toward[0].affinity, 90)
  assert.equal(res.body.toward[0].label, 'close')
  assert.equal(res.body.overall, 'close')
  const missing = await call(makeCtx(), 'GET', '/api/game/player/stance?role_id=nobody')
  assert.equal(missing.body.code, 'role_not_found')
})

test('玩家商店：结构完整空态 + 明确 code', async () => {
  const res = await call(makeCtx(), 'GET', '/api/game/player/shop?role_id=agent-1')
  assert.deepEqual(res.body.products, [])
  assert.deepEqual(res.body.items, [])
  assert.equal(res.body.purchasable, false)
  assert.equal(res.body.code, 'shop_not_available')
})

// ── 商店 ────────────────────────────────────────────────────────────────
test('商店读接口：空列表 + code（不再 501 让 UI 报错）', async () => {
  const ctx = makeCtx()
  const overview = await call(ctx, 'POST', '/api/shop/overview', { role_id: 'agent-1' })
  assert.equal(overview.status, 200)
  assert.deepEqual(overview.body.products, [])
  assert.equal(overview.body.code, 'shop_not_available')
  for (const [method, path, key] of [['GET', '/api/shop/entries', 'entries'], ['GET', '/api/shop/orders', 'orders'], ['POST', '/api/shop/energy', 'energy']]) {
    const res = await call(ctx, method, path, method === 'POST' ? {} : undefined)
    assert.ok(Array.isArray(res.body[key]) || typeof res.body[key] === 'number', path + ' 缺 ' + key)
    assert.equal(res.body.code, 'shop_not_available')
  }
  const monthCard = await call(ctx, 'GET', '/api/shop/month-card?role_id=agent-1')
  assert.equal(monthCard.body.month_card, null)
})

test('商店写接口：明确拒绝，不假装成功', async () => {
  for (const path of ['/api/shop/checkout', '/api/shop/cancel-checkout', '/api/shop/boost', '/api/shop/entry-ticket', '/api/shop/items/use', '/api/shop/refresh', '/api/shop/apple/checkout', '/api/shop/apple/cancel', '/api/shop/apple/transaction']) {
    const res = await call(makeCtx(), 'POST', path, {})
    assert.equal(res.status, 200, path)
    assert.equal(res.body.ok, false, path + ' 不能假装成功')
    assert.equal(res.body.code, 'shop_not_available')
  }
})

// ── 平台能力 ────────────────────────────────────────────────────────────
test('推送 / 挂件 / 问卷：合法空态 + 平台不支持的 code', async () => {
  const ctx = makeCtx()
  const devices = await call(ctx, 'POST', '/api/push/devices', { platform: 'ios', device_token: 't', app_build: 'b' })
  assert.deepEqual(devices.body.devices, [])
  assert.equal(devices.body.code, 'push_unsupported')
  const opened = await call(ctx, 'POST', '/api/push/devices/dev-1/opened')
  assert.equal(opened.body.opened, false)
  const widget = await call(ctx, 'POST', '/api/widget/session')
  assert.equal(widget.body.session, null)
  assert.equal(widget.body.code, 'widget_unsupported')
  const survey = await call(ctx, 'GET', '/api/survey/current')
  assert.deepEqual(survey.body.questions, [])
  assert.equal(survey.body.code, 'no_active_survey')
  const submit = await call(ctx, 'POST', '/api/survey/current/submit', {})
  assert.equal(submit.body.ok, false)
  assert.equal(submit.body.code, 'no_active_survey')
})

test('注册 / 删号：本地固定账号，明确拒绝而不是 501', async () => {
  const register = await call(makeCtx(), 'POST', '/api/auth/register', { email: 'x@y', password: 'p' })
  assert.equal(register.status, 200)
  assert.equal(register.body.ok, false)
  assert.equal(register.body.code, 'account_register_unsupported')
  const remove = await call(makeCtx(), 'POST', '/api/auth/delete-account', {})
  assert.equal(remove.status, 200)
  assert.equal(remove.body.code, 'account_delete_unsupported')
})

test('举报：受理并入日志，回可对照的回执号', async () => {
  const logged = []
  const ctx = makeCtx()
  ctx.log = (line) => logged.push(line)
  const res = await call(ctx, 'POST', '/api/game/report', { role_id: 'agent-2', reason: 'spam' })
  assert.equal(res.body.ok, true)
  assert.match(res.body.report_id, /^report-/)
  assert.equal(res.body.code, 'report_logged')
  assert.equal(logged.length, 1)
  assert.match(logged[0], /spam/)
})

// ── 目录 / 世界与角色的写操作 ─────────────────────────────────────────────
test('目录单条：查得到给 entry，查不到给 code', async () => {
  const found = await call(makeCtx(), 'GET', '/api/registry/xcity.capability.code')
  assert.equal(found.body.entry.id, 'xcity.capability.code')
  assert.equal(found.body.entries.length, 1)
  const missing = await call(makeCtx(), 'GET', '/api/registry/nope')
  assert.equal(missing.body.entry, null)
  assert.equal(missing.body.code, 'registry_entry_not_found')
})

test('建世界 / 建角色 / 删角色：明确拒绝（角色是世界里的真实 subagent）', async () => {
  const world = await call(makeCtx(), 'POST', '/api/world/create', {})
  assert.equal(world.body.ok, false)
  assert.equal(world.body.code, 'world_create_unsupported')
  const role = await call(makeCtx(), 'POST', '/api/role/create', {})
  assert.equal(role.body.code, 'role_create_unsupported')
  const remove = await call(makeCtx(), 'POST', '/api/role/agent-1/delete')
  assert.equal(remove.body.code, 'role_delete_unsupported')
  assert.equal(remove.body.role_id, 'agent-1')
})

// ── 兜底：未知路径必须显式 501，不再 200 + {} ─────────────────────────────
test('未知路径：501 + detail.code + allow 列表', async () => {
  const res = await call(makeCtx(), 'GET', '/api/game/does-not-exist')
  assert.equal(res.status, 501)
  assert.equal(res.body.detail.code, 'not_implemented')
  assert.ok(Array.isArray(res.body.detail.allowed))
  assert.ok(res.body.detail.allowed.includes('/game/role-memories'))
})

test('朋友圈：仍然是结构完整空态，但带上了原因 code', async () => {
  const res = await call(makeCtx(), 'GET', '/api/game/moments?role_id=agent-1')
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.moments, [])
  assert.deepEqual(res.body.posts, [])
  assert.equal(res.body.code, 'moments_not_available')
})
