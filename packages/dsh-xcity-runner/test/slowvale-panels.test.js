/**
 * R567：Slow Vale 那几个「一直是空」的面板，改成用世界真数据推出来。
 *
 * ## 这个文件锁什么
 *
 * 1. **契约**：前端硬校验的字段一个都不能少（缺了是「面板出错」，不是空态）；
 * 2. **跨端点一致**：配方的 ingredients / product_template_id 必须能在 items 里查到，
 *    否则前端算营养时抛错（那是 panel 级白屏）；
 * 3. **不造假**：没有证据的地方必须是空数组/空串，不许出现编出来的数字与人名；
 * 4. **HTTP 真的通**：起一个假资产目录 + 假世界，按前端的真实调用方式打一遍。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { REAL_CONFIG } from '../lib/adapters/slowvale/data/config.js'
import { createSlowvaleBridge } from '../lib/adapters/slowvale/server.js'
import { projectRegistry } from '../lib/adapters/slowvale/registry.js'
import { projectRelationshipMap } from '../lib/adapters/slowvale/relations.js'
import { projectBulletins } from '../lib/adapters/slowvale/bulletins.js'
import { projectMarket } from '../lib/adapters/slowvale/market.js'

/** 第 4 天 10:00（一天 1440 tick）。 */
const TICK = 1440 * 3 + 600
const OFFICE = 'place:office.tech_company_1'
const SHOP = 'place:residential.mini_market'

/**
 * 一份「有真实生活痕迹」的世界：两个人一起在办公室干过活、一个人守在便利店。
 *
 * 刻意做成**证据强弱不同**的三角关系，好验证「没证据不画线」：
 * 阿吉 ↔ 小满：同场 + 记忆 + 熟悉都有；阿吉 ↔ 老周：什么都没有；小满 ↔ 老周：只有一次同场。
 */
const WORLD = {
  id: 'w1',
  name: '测试小镇',
  tick: TICK,
  paused: false,
  agents: [
    { id: 'agent-1', name: '阿吉', placeId: OFFICE, affinity: { 'agent-2': 90 }, episodes: [{ tick: 100, kind: 'work', summary: '一起修好了打印机', with: ['agent-2'] }] },
    { id: 'agent-2', name: '小满', placeId: OFFICE, affinity: { 'agent-1': 70 }, episodes: [{ tick: 120, kind: 'meet', summary: '在便利店碰头', with: ['agent-1'] }] },
    { id: 'agent-3', name: '老周', placeId: SHOP },
  ],
  places: [
    { id: OFFICE, name: '科技公司 · 办公室', asset: 'company', spawn: { x: 0, z: 0 } },
    { id: SHOP, name: '便利店', asset: 'convenience_store', spawn: { x: 0, z: 0 } },
  ],
  stations: [
    { id: 'station.seat-01', name: '1 号工位', kind: 'desk', placeId: OFFICE, capabilities: ['code', 'compute'] },
    { id: 'station.seat-02', name: '2 号工位', kind: 'desk', placeId: OFFICE, capabilities: ['code'] },
    { id: 'station.meeting-1', name: '会议室', kind: 'meeting', placeId: OFFICE, capabilities: ['converse'] },
  ],
  activities: [
    // 阿吉：一段 30 分钟的编码作业（第 4 天 01:20–01:50）。
    { id: 'act-1', agentId: 'agent-1', kind: 'work', skill: 'code', placeId: OFFICE, stationId: 'station.seat-01', status: 'completed', startedAt: 4400, endsAt: 4430, endedAt: 4430, startedLogSeq: 11, endedLogSeq: 12, purpose: 'work', trigger: { kind: 'self', text: '想把构建修好' } },
    // 小满：同一时段也在工位上（两段叠了 20 分钟 → 同场证据）。
    { id: 'act-2', agentId: 'agent-2', kind: 'work', skill: 'code', placeId: OFFICE, stationId: 'station.seat-01', status: 'completed', startedAt: 4410, endsAt: 4460, endedAt: 4460, startedLogSeq: 13, endedLogSeq: 15, purpose: 'work' },
    // 小满：一段 10 分钟的交谈（会议室）。
    { id: 'act-3', agentId: 'agent-2', kind: 'meet', purpose: 'social', placeId: OFFICE, stationId: 'station.meeting-1', status: 'completed', startedAt: 4470, endsAt: 4480, endedAt: 4480, startedLogSeq: 16, endedLogSeq: 17 },
    // 老周：休息（不该上快讯）。
    { id: 'act-4', agentId: 'agent-3', kind: 'rest', placeId: SHOP, status: 'completed', startedAt: 4400, endsAt: 4420, endedAt: 4420 },
    // 老周：还在干活（没结束 → 不该上快讯，也不算配方样本）。
    { id: 'act-5', agentId: 'agent-3', kind: 'work', placeId: SHOP, status: 'active', startedAt: 4500, endsAt: 4600 },
  ],
}

const OPTS = { worldId: 'w1', viewerRoleId: 'agent-1', place: OFFICE, startDate: '2026-01-01' }

test('R567-01 目录：items 是能力表，item_type 必须是配置认得的取值', () => {
  const items = projectRegistry(WORLD, 'items')
  assert.equal(items.version, 1)
  assert.ok(items.entries.length >= 3, '世界里有 code/compute/converse 三种能力')
  const known = new Set(Object.keys(REAL_CONFIG.item_type_display))
  const ids = new Set()
  for (const entry of items.entries) {
    assert.ok(known.has(entry.item_type), '未知 item_type 会让 getItemTypeIcon 抛错：' + String(entry.item_type))
    assert.equal(typeof entry.name, 'string')
    assert.ok(!ids.has(entry.id), '目录 id 必须唯一')
    ids.add(entry.id)
    assert.equal(entry.extra_attributes.source, 'world.capability', '必须标明这条是从世界推出来的')
  }
  const byId = new Map(items.entries.map((entry) => [entry.id, entry]))
  assert.equal(byId.get('xcity.capability.code').extra_attributes.station_count, 2, '两个工位声明了 code')
  assert.equal(byId.get('xcity.capability.code').extra_attributes.activity_count, 2, '两段活动按 code 落账')
})

test('R567-01 配方：只给有人真干过的工位出条目，时长取真实中位数', () => {
  const items = projectRegistry(WORLD, 'items')
  const recipes = projectRegistry(WORLD, 'recipes')
  const itemIds = new Set(items.entries.map((entry) => entry.id))
  assert.equal(recipes.entries.length, 2, 'desk 与 meeting 都有结束过的活动；便利店那条还是 active，不算')
  for (const recipe of recipes.entries) {
    assert.ok(itemIds.has(recipe.product_template_id), 'product_template_id 在 items 里查不到会让配方面板抛错')
    for (const ingredient of recipe.ingredients) {
      assert.ok(itemIds.has(ingredient.template_id), 'ingredient 查不到名字会显示成未知食材')
      assert.equal(typeof ingredient.name, 'string')
    }
    assert.ok(recipe.duration_minutes > 0, '没有样本就不该出条目')
    assert.equal(recipe.extra_attributes.source, 'world.station')
  }
  const desk = recipes.entries.find((entry) => entry.extra_attributes.station_kind === 'desk')
  assert.equal(desk.duration_minutes, 40, '30 与 50 分钟的中位数是 40（不取平均以外的东西）')
  assert.equal(desk.extra_attributes.sample_count, 2)
})

test('R567-01 配方：一次活动都没结束时，不编时长（返回空目录）', () => {
  const idle = { ...WORLD, activities: [] }
  assert.deepEqual(projectRegistry(idle, 'recipes').entries, [])
  assert.deepEqual(projectRegistry(null, 'recipes').entries, [])
  assert.deepEqual(projectRegistry(null, 'items').entries, [])
})

test('R567-02 关系图：连线只来自真证据，connection_ids 与 edges 必须一一对上', () => {
  const map = projectRelationshipMap(WORLD, 'agent-1')
  assert.equal(map.roles.length, 3)
  assert.equal(map.viewer_role_id, 'agent-1')
  const roles = new Map(map.roles.map((role) => [role.role_id, role]))
  // 前端 k8()：connection_ids 里每个人必须有一条对应连线，否则抛错。
  const edgeKeys = new Set(map.edges.flatMap((edge) => [edge.role_id_a + '|' + edge.role_id_b, edge.role_id_b + '|' + edge.role_id_a]))
  for (const role of map.roles) {
    for (const peer of role.connection_ids) {
      assert.ok(edgeKeys.has(role.role_id + '|' + peer), role.role_id + ' 的常来往对象 ' + peer + ' 没有连线')
    }
  }
  // 前端 tp()：团体成员必须是已知角色。
  for (const community of map.communities) {
    for (const member of community.member_ids) assert.ok(roles.has(member), '团体引用了不存在的角色：' + member)
    assert.ok(community.core_role_ids.length > 0, '团体标签取 core 的名字，不能空')
  }
  for (const edge of map.edges) assert.ok(['close', 'frequent', 'known'].includes(edge.closeness))

  const near = map.edges.find((edge) => edge.role_id_a === 'agent-1' && edge.role_id_b === 'agent-2')
  // 一段同场（1）+ 两条记忆（2）+ 高熟悉（2）= 5 → 常来往，还够不上「亲近」。
  assert.equal(near.closeness, 'frequent', '分档要看证据量，一段同场不该直接算亲近')
  assert.ok(near.shared_activities >= 1 && near.memories >= 2 && near.affinity === 90)
  // 再来两段同场就够亲近（同场 3 + 记忆 2 + 熟悉 2 = 7）。
  const busier = {
    ...WORLD,
    activities: [
      ...WORLD.activities,
      { id: 'act-6', agentId: 'agent-1', kind: 'work', skill: 'code', placeId: OFFICE, stationId: 'station.seat-01', status: 'completed', startedAt: 4500, endsAt: 4520, endedAt: 4520 },
      { id: 'act-7', agentId: 'agent-2', kind: 'work', skill: 'code', placeId: OFFICE, stationId: 'station.seat-01', status: 'completed', startedAt: 4500, endsAt: 4530, endedAt: 4530 },
      { id: 'act-8', agentId: 'agent-1', kind: 'meet', purpose: 'social', placeId: OFFICE, status: 'completed', startedAt: 4540, endsAt: 4560, endedAt: 4560 },
      { id: 'act-9', agentId: 'agent-2', kind: 'meet', purpose: 'social', placeId: OFFICE, status: 'completed', startedAt: 4550, endsAt: 4580, endedAt: 4580 },
    ],
  }
  const busyMap = projectRelationshipMap(busier, 'agent-1')
  const busyNear = busyMap.edges.find((edge) => edge.role_id_a === 'agent-1' && edge.role_id_b === 'agent-2')
  assert.equal(busyNear.closeness, 'close')
  assert.ok(busyNear.shared_activities >= 3)
  assert.equal(map.edges.some((edge) => edge.role_id_a === 'agent-1' && edge.role_id_b === 'agent-3'), false, '没有任何证据的一对不许画线')

  assert.equal(map.communities.length, 2, '办公室与便利店各聚一处')
  assert.deepEqual(roles.get('agent-1').connection_ids, ['agent-2'])
  assert.deepEqual(projectRelationshipMap(null, 'agent-1').roles, [])
})

test('R567-03 快讯：来自活动账本，id 单调递增，日常起居不进公告', () => {
  const body = projectBulletins(WORLD)
  assert.ok(Array.isArray(body.bulletins) && Array.isArray(body.campaigns))
  assert.equal(body.fishing_contest, null, '前端对 fishing_contest 有 null 兜底，缺字段反而不好')
  const titles = body.bulletins.map((row) => row.title)
  assert.ok(titles.includes('阿吉 · 干活'))
  assert.ok(titles.includes('小满 · 聊天'), 'purpose=social 的交谈是「聊天」')
  assert.equal(titles.some((title) => title.includes('老周')), false, '休息不上公告，进行中的活也不上')
  const ids = body.bulletins.map((row) => row.bulletin_id)
  assert.equal(new Set(ids).size, ids.length, 'bulletin_id 必须唯一')
  assert.equal(ids.length, 3)
  // 返回的顺序是最新在前；id 必须随新消息变大（前端靠它算「未读」）。
  const ascending = [...ids].reverse()
  for (let index = 1; index < ascending.length; index += 1) {
    assert.ok(ascending[index] > ascending[index - 1], 'bulletin_id 必须严格递增')
  }
  for (const row of body.bulletins) {
    assert.ok(row.bulletin_id > 0 && Number.isInteger(row.bulletin_id))
    assert.match(row.content, /第 4 天/)
  }
  assert.deepEqual(projectBulletins(null), { bulletins: [], campaigns: [], fishing_contest: null })
})

test('R567-04 行情：商家来自真实店铺，没有价格就一行商品都不编', () => {
  const body = projectMarket(WORLD)
  assert.deepEqual(body.rows, [], '没有物品与价格体系，就不给价格走势')
  assert.equal(body.merchants.length, 1, '只有便利店是零售场所（办公室不是商家）')
  assert.equal(body.merchants[0].name, '便利店')
  assert.equal(body.merchants[0].kind, 'grocery')
  assert.equal(body.day_number, 4)
  assert.equal(body.real_stock, false)
  assert.equal(body.system_supermarket_enabled, false)
  assert.equal(body.catalog_updated_at, null, '游戏历拿去算相对时间会显示成荒唐的「多少年前」')
  for (const key of ['days', 'supermarket_history', 'merchants', 'rows', 'balance', 'holdings']) {
    assert.ok(key in body, '前端读取的键不能少：' + key)
  }
  assert.deepEqual(projectMarket(null).merchants, [])
})

function makeSite() {
  const dir = mkdtempSync(join(tmpdir(), 'slowvale-panels-'))
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>sv</title>')
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'assets', 'main.js'), 'export const ok = 1')
  return dir
}

test('R567 HTTP：五个端点在浏览器会怎么调，就这么调一遍', async () => {
  const bridge = await createSlowvaleBridge({
    host: '127.0.0.1',
    port: 0,
    assetsDir: makeSite(),
    opts: OPTS,
    account: { email: 'a@b.c', password: 'p' },
    getWorld: () => WORLD,
    pushMs: 0,
  })
  try {
    const base = 'http://127.0.0.1:' + String(bridge.port) + '/api'
    const getJson = async (path) => {
      const response = await fetch(base + path)
      assert.equal(response.status, 200, path + ' 返回了 ' + String(response.status))
      return response.json()
    }
    const items = await getJson('/registry/items?locale=zh')
    assert.ok(items.entries.length >= 3, 'registry/items 曾经固定回空')
    const recipes = await getJson('/registry/recipes?locale=zh')
    assert.ok(recipes.entries.length >= 1)
    const market = await getJson('/game/market?role_id=agent-1')
    assert.equal(market.merchants.length, 1)
    const relations = await getJson('/game/relationship-map?world_id=w1&viewer_role_id=agent-1')
    assert.equal(relations.roles.length, 3)
    assert.equal(relations.edges.length, 1, '只有阿吉↔小满有同场证据，老周那条不画')
    const bulletins = await getJson('/world/w1/bulletins')
    assert.equal(bulletins.bulletins.length, 3)

    // 这两条前端都是 POST（app: H.post('/auth/select-role')；GameView: Hm.post('/game/stream-ticket')）。
    const select = await fetch(base + '/auth/select-role', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role_id: 'agent-2' }),
    })
    assert.equal(select.status, 200)
    const selected = await select.json()
    assert.equal(selected.role_id, 'agent-2', '选谁就回谁，否则前端会自己跳回另一个角色')
    assert.equal(selected.world_id, 'w1')

    const ticket = await fetch(base + '/game/stream-ticket?world_id=w1&role_id=agent-1', { method: 'POST' })
    assert.equal(ticket.status, 200)
    const ticketed = await ticket.json()
    assert.equal(typeof ticketed.ticket, 'string')
    assert.ok(ticketed.ticket.length > 0, 'SSE 缺 ticket 前端会直接抛「SSE ticket 响应缺少 ticket」')
  } finally {
    await bridge.close()
  }
})

/**
 * R567-05：角色档案的脸必须与场景精灵同源（都走 project.ts 的 appearanceOf），
 * 而且看谁就给谁的档案——前端带 role_id 来问。
 */
test('R567-05 角色档案：五个角色的外观互不相同，且与请求的 role_id 一致', async () => {
  const five = {
    ...WORLD,
    agents: [
      ...WORLD.agents,
      { id: 'agent-4', name: '阿岚', placeId: OFFICE },
      { id: 'agent-5', name: '小北', placeId: SHOP },
    ],
  }
  const bridge = await createSlowvaleBridge({
    host: '127.0.0.1',
    port: 0,
    assetsDir: makeSite(),
    opts: OPTS,
    account: { email: 'a@b.c', password: 'p' },
    getWorld: () => five,
    pushMs: 0,
  })
  try {
    const base = 'http://127.0.0.1:' + String(bridge.port) + '/api'
    const faces = []
    for (const agent of five.agents) {
      const response = await fetch(base + '/game/role-profile?world_id=w1&role_id=' + encodeURIComponent(agent.id) + '&viewer_role_id=agent-1')
      assert.equal(response.status, 200)
      const body = await response.json()
      assert.equal(body.role.role_id, agent.id, '看谁就给谁：档案不能永远回观众自己')
      assert.equal(typeof body.role.appearance.hair_style, 'number')
      faces.push(JSON.stringify(body.role.appearance))
    }
    assert.equal(new Set(faces).size, 5, '五个人不该共用同一张脸')
  } finally {
    await bridge.close()
  }
})
