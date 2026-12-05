/**
 * Slow Vale 适配层的验收（P0）。
 *
 * 三件事必须锁死，任何一件松了前端就白屏，而白屏的原因极难从画面上看出来：
 * 1. 快照字段名与类型（protocol_version / cursor.epoch 是字符串 / presence.location.place_id）；
 * 2. 静态服务的 SPA fallback 与 /assets/ 的严格 404；
 * 3. SSE 的第一条事件是 connected 且带完整快照。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { projectScene, projectSnapshot, projectRoleCard, clockOf } from '../lib/adapters/slowvale/project.js'
import { backgroundCardOf, personalityDimensions } from '../lib/adapters/slowvale/personality.js'
import { createSlowvaleBridge } from '../lib/adapters/slowvale/server.js'
import { loadOfficeDesks } from '../lib/adapters/slowvale/stage.js'

const WORLD = {
  id: 'w1',
  name: '测试小镇',
  tick: 90,
  paused: false,
  agents: [
    { id: 'agent-1', name: '阿吉', state: 'working', station: 'downtown_street', position: { x: 12, z: 34 }, facing: 0 },
    { id: 'agent-2', name: '小满', state: 'idle', station: null, position: { x: 1, z: 2 } },
  ],
}

const OPTS = { worldId: 'w1', viewerRoleId: 'agent-1', place: 'downtown_street', startDate: '2026-01-01' }

test('快照：protocol_version / cursor / presence 三处必须是前端认得的形状', () => {
  const snap = projectSnapshot(WORLD, OPTS)
  assert.equal(snap.protocol_version, 76)
  assert.equal(typeof snap.cursor.epoch, 'string', 'cursor.epoch 必须是字符串，数字会被判"cursor 无效"')
  assert.equal(snap.cursor.seq, 90, 'seq 必须跟着 tick 单调走，否则前端判定丢包')
  assert.equal(snap.viewer_role_id, 'agent-1')
  const presence = snap.role_presences['agent-1']
  assert.equal(presence.location.place_id, 'downtown_street', '读的是 location.place_id，不是 scene')
  assert.equal(presence.location.y, 34, 'world 的 z 要映射成前端的 y')
  assert.ok(snap.place_topology.places['downtown_street'])
  assert.equal(typeof snap.clock.day_number, 'number')
  assert.match(snap.clock.current_datetime, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/)
})

test('快照：没有 station 的人落在默认地点，不会给出空 place_id', () => {
  const snap = projectSnapshot(WORLD, OPTS)
  assert.equal(snap.role_presences['agent-2'].location.place_id, 'downtown_street')
})

test('R493：换工位不换地图，换场所才换地图', () => {
  const office = 'place:office.tech_company_1'
  const beach = 'place:outdoor.sunset_beach'
  const viewer = { ...WORLD.agents[0], placeId: office }
  const other = { ...WORLD.agents[1], placeId: beach }
  const opts = { ...OPTS, place: office, singlePlace: true }
  for (const station of [null, 'station.seat-05', 'station.lounge-01']) {
    const snap = projectSnapshot({ ...WORLD, agents: [{ ...viewer, station }, other] }, opts)
    assert.equal(snap.scene, 'company')
    assert.equal(snap.role_presences[viewer.id].scene, 'company')
    assert.equal(snap.role_presences[other.id].scene, 'beach')
    assert.equal(snap.place_topology.places[office].scene, 'company')
    assert.equal(snap.scene_place_runtime_states[0].place_id, office)
  }
  assert.equal(projectSnapshot({ ...WORLD, agents: [{ ...viewer, placeId: beach }] }, opts).scene, 'beach')
  assert.equal(projectSnapshot(WORLD, opts).scene, 'company', '旧数据缺 placeId 时用桥配置')
})

test('场景快照：校验需要的字段一个都不少', () => {
  const scene = projectScene(WORLD, OPTS)
  for (const key of ['world_id', 'cursor', 'tick_marker', 'scene', 'role_public_statuses', 'role_presences', 'actors', 'place_runtimes']) {
    assert.ok(key in scene, '缺少 ' + key + ' 会被前端判成无效场景快照')
  }
  assert.equal(scene.scene, 'downtown_street')
})

test('R496：世界和场景快照用同一个真实电脑坐点，不把世界坐标当像素', () => {
  const site = makeSite()
  const maps = join(site, 'assets', 'maps', 'company')
  mkdirSync(maps, { recursive: true })
  writeFileSync(join(maps, 'interactions.json'), JSON.stringify([
    { class: 'pose', name: 'desk_2', capabilities: ['computer'], x: 118, y: 246 },
    { class: 'target', name: 'desk_2_approach', x: 118, y: 286 },
  ]))
  const place = 'place:office.tech_company_1'
  const world = { ...WORLD, agents: [{ ...WORLD.agents[0], placeId: place, station: 'station.seat-04', position: { x: 24, z: -6 } }] }
  const opts = { ...OPTS, place, officeDesks: loadOfficeDesks(site) }
  for (const snapshot of [projectSnapshot(world, opts), projectScene(world, { ...opts, scene: 'company' })]) {
    const role = snapshot.role_presences['agent-1']
    assert.equal(role.location.x, 118)
    assert.equal(role.location.y, 246)
    assert.deepEqual(role.visual_state.body, { action: 'work', work_kind: 'programming', at: { kind: 'pose', id: 'desk_2' } })
    assert.equal(snapshot.actors['agent-1'].actor_kind, 'role')
    assert.deepEqual(snapshot.actors['agent-1'].location, { place_id: place, x: 118, y: 246 })
  }
  assert.deepEqual(world.agents[0].position, { x: 24, z: -6 })
})

/** R565-03：前端 pr()（format.js）的等价换算——把 game_time.current_datetime 算回「第几天」。 */
function dayLabelOf(iso) {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number)
  const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
  const monthStart = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]
  const before = (year - 1) * 365 + Math.floor((year - 1) / 4) - Math.floor((year - 1) / 100) + Math.floor((year - 1) / 400)
  return before + monthStart[month - 1] + (month > 2 && isLeap(year) ? 1 : 0) + day
}

test('时钟：一天 1440 tick，跨天要进位；游戏历第 1 天 = 0001-01-01', () => {
  assert.equal(clockOf({ ...WORLD, tick: 0 }).day_number, 1)
  assert.match(clockOf({ ...WORLD, tick: 0 }).current_datetime, /^0001-01-01T00:00:00$/)
  assert.equal(clockOf({ ...WORLD, tick: 1440 }).day_number, 2)
  assert.match(clockOf({ ...WORLD, tick: 1440 }).current_datetime, /^0001-01-02/)
  // R565-03：日历必须从 0001-01-01 起算，否则前端把现实日期显示成「第 739635 天」。
  for (const tick of [0, 90, 1440, 1440 * 18 + 647, 1440 * 400, 1440 * 999 + 1439]) {
    const clock = clockOf({ ...WORLD, tick })
    assert.equal(dayLabelOf(clock.current_datetime), clock.day_number, '第 ' + String(tick) + ' tick 的日期换算出天数不一致')
    assert.equal(dayLabelOf(clock.game_time.current_datetime), clock.day_number)
  }
})

function makeSite() {
  const dir = mkdtempSync(join(tmpdir(), 'slowvale-'))
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>sv</title>')
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'assets', 'main.js'), 'export const ok = 1')
  return dir
}

test('静态服务：SPA fallback 回 index.html，/assets/ 缺文件必须 404', async () => {
  const dir = makeSite()
  const bridge = await createSlowvaleBridge({
    host: '127.0.0.1',
    port: 0,
    assetsDir: dir,
    opts: OPTS,
    account: { email: 'a@b.c', password: 'p' },
    getWorld: () => WORLD,
    pushMs: 0,
  })
  try {
    const base = 'http://127.0.0.1:' + String(bridge.port)
    const world = await fetch(base + '/world/w1')
    assert.equal(world.status, 200)
    assert.match(await world.text(), /<title>sv<\/title>/)

    const missing = await fetch(base + '/assets/nope.js')
    assert.equal(missing.status, 404, 'assets 缺文件要 404，否则前端拿 HTML 当 JS 解析')

    const js = await fetch(base + '/assets/main.js')
    assert.equal(js.status, 200)
    assert.match(js.headers.get('content-type') ?? '', /javascript/)
  } finally {
    await bridge.close()
  }
})

test('API：登录 → 世界 → 快照，并且 SSE 首事件是带快照的 connected', async () => {
  const dir = makeSite()
  const bridge = await createSlowvaleBridge({
    host: '127.0.0.1',
    port: 0,
    assetsDir: dir,
    opts: OPTS,
    account: { email: 'demo@slowvale.dev', password: 'slowvale123' },
    getWorld: () => WORLD,
    pushMs: 0,
  })
  try {
    const base = 'http://127.0.0.1:' + String(bridge.port)
    const bad = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'x', password: 'y' }),
    })
    assert.equal(bad.status, 401)

    const ok = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'demo@slowvale.dev', password: 'slowvale123' }),
    })
    assert.equal(ok.status, 200)
    const session = await ok.json()
    assert.equal(typeof session.access_token, 'string')

    const snap = await (await fetch(base + '/api/game/state/world')).json()
    assert.equal(snap.protocol_version, 76)

    const stream = await fetch(base + '/api/game/stream')
    assert.equal(stream.status, 200)
    const reader = stream.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    // 第一条 chunk 是注释心跳（: connected），事件本身在下一块
    for (let i = 0; i < 5 && !text.includes('event: connected'); i += 1) {
      const { value, done } = await reader.read()
      if (done) break
      text += decoder.decode(value)
    }
    assert.match(text, /event: connected/)
    assert.match(text, /"protocol_version":76/, 'connected 必须带完整快照，否则前端要靠 HTTP 兜底')
    await reader.cancel()
  } finally {
    await bridge.close()
  }
})

// R566-01：五个人不能是同一张脸。前端拿 appearance 去两套图集选图
// （GameView 画世界精灵：skin/eyes/hair_style/hair_variant；PersonalityPicker 画头像），
// 所以这里钉三件事：五组互不相同、八件套落在图集取值域内、重启（重新投影）不变。
const FACES = ['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5'].map((id, index) => ({
  id,
  name: ['kp', '陈栋', '俊伟', '元朝', '刘忍'][index],
  state: 'idle',
  position: { x: index, z: 0 },
}))
const FACE_WORLD = { ...WORLD, agents: FACES }

test('R566-01：五个席位外观互不相同，同一角色重连后还是同一张脸', () => {
  const snap = projectSnapshot(FACE_WORLD, OPTS)
  const looks = FACES.map((agent) => snap.role_presences[agent.id].appearance)
  for (const look of looks) {
    // 图集取值域：越界不是"画得丑"，是前端直接抛 "pg hair style 30 not found"。
    for (const [field, max] of [['skin', 9], ['eyes', 7], ['hair_style', 29], ['hair_variant', 7], ['outfit_style', 33], ['outfit_variant', 3]]) {
      assert.equal(typeof look[field], 'number', field + ' 必须是数字，缺了拼图函数会算出空串')
      assert.ok(look[field] >= 1 && look[field] <= max, field + ' 超出图集范围: ' + String(look[field]))
    }
    assert.equal(look.accessory_style, null)
    assert.equal(look.accessory_variant, null)
  }
  const faces = looks.map((look) => [look.skin, look.eyes, look.hair_style, look.hair_variant].join('-'))
  assert.equal(new Set(faces).size, FACES.length, '五个席位撞脸了: ' + faces.join(' / '))

  // 同一份外观要出现在前端会读的每一处，且互相一致（一处有、一处没有同样会白屏）。
  for (const agent of FACES) {
    assert.deepEqual(snap.actors[agent.id].appearance, snap.role_presences[agent.id].appearance)
  }
  const viewer = snap.role_presences[OPTS.viewerRoleId].appearance
  assert.deepEqual(snap.role.basic_info.appearance, viewer)
  assert.deepEqual(snap.viewer.core.basic_info.appearance, viewer)
  assert.deepEqual(snap.viewer.core.appearance, viewer)

  // 重连/重启只是重新投影一次：脸不能变。
  assert.deepEqual(projectSnapshot(FACE_WORLD, OPTS).role_presences, snap.role_presences)
})

test('R566-01：角色卡（/world/{id}/info 的 roles）带同一份外观，不再是 null', () => {
  const snap = projectSnapshot(FACE_WORLD, OPTS)
  for (const agent of FACES) {
    const card = projectRoleCard(FACE_WORLD, agent, OPTS)
    assert.ok(card.appearance !== null && card.appearance !== undefined, 'roles[i].appearance 不能是 null')
    assert.deepEqual(card.appearance, snap.role_presences[agent.id].appearance)
    assert.deepEqual(card.basic_info.appearance, card.appearance, '两处外观必须是同一张脸')
  }
  // 非 agent-N 的外部 id 走稳定 hash：不崩，且两次投影一样。
  const external = { ...FACE_WORLD, agents: [{ id: 'role:guest', name: '访客', state: 'idle' }] }
  const first = projectSnapshot(external, { ...OPTS, viewerRoleId: 'role:guest' })
  const second = projectSnapshot(external, { ...OPTS, viewerRoleId: 'role:guest' })
  assert.deepEqual(first.role_presences, second.role_presences)
  assert.deepEqual(projectRoleCard(external, external.agents[0], OPTS).appearance, first.role_presences['role:guest'].appearance)
})


// R568（用户：只有 kp 显示名字）：场景内名牌只画 name_label_priority_role_ids 里的角色。
// 这条断言钉住「所有角色都在列表里」——漏了它，画面上只有观众自己有牌子，
// 而接口、控制台都不会报错，属于最难发现的一类。
test('viewer.core 的 name_label_priority_role_ids 覆盖全世界角色', () => {
  const snapshot = projectSnapshot(WORLD, OPTS)
  const ids = snapshot.viewer.core.name_label_priority_role_ids
  assert.deepEqual([...ids].sort(), WORLD.agents.map((agent) => agent.id).sort())
  assert.ok(ids.length >= 2, '至少两个角色才谈得上"别人也有名牌"')
})

// R569（用户：性格页「加载性格失败」）：/role/creation-tags 缺了前端就拿 {} 当目录，
// 于是 Ce.dimensions.filter 抛错、面板报错——而 HTTP 是 200，网络面板看不出问题。
// 这条钉住「四个登记过的维度 + 每档都有卡片」，维度 key 写错前端会直接 throw。
test('性格目录：四个已登记维度都在，且每档都带完整卡片', () => {
  const dimensions = personalityDimensions()
  assert.deepEqual(dimensions.map((d) => d.key).sort(), ['conduct', 'social', 'temperament', 'voice'])
  for (const dimension of dimensions) {
    assert.equal(dimension.personality, true, '前端只保留 personality: true 的维度')
    assert.ok(dimension.options.length >= 2)
    for (const option of dimension.options) {
      const card = option.card
      assert.equal(typeof card.label, 'string')
      assert.equal(typeof card.gist, 'string')
      assert.ok(Array.isArray(card.traits) && Array.isArray(card.quotes) && Array.isArray(card.facts))
      assert.ok(['red', 'blue', 'green', 'yellow'].includes(card.accent), '前端只认这四种强调色')
    }
  }
})

test('性格指向：background_card 选的档位都在目录里（不会指向不存在的选项）', () => {
  const dimensions = personalityDimensions()
  const values = Object.fromEntries(dimensions.map((d) => [d.key, new Set(d.options.map((o) => o.value))]))
  for (const agent of WORLD.agents) {
    const card = backgroundCardOf(agent)
    for (const [key, value] of Object.entries(card)) {
      assert.ok(values[key].has(value), agent.id + ' 的 ' + key + '=' + value + ' 不在目录里')
    }
  }
})