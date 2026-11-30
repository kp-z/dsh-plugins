/**
 * 「一键整理」的关系链路：**不再兜底造关系** + 旧批次里的时间建议仍可接受/撤销。
 *
 * 钉住五件事：
 *  1. 模型不可用时整理仍然成功（不是 400），但**不产出任何关系建议**——
 *     不按预期 / 开始时间串时间线，也不按「同项目相邻 / 同一会话」造来源；
 *  2. 生成阶段零副作用：state.relations 不变；
 *  3. 加载只清「机器造、没人接受过」的假来源边：**时间边与接受过的边一条都不删**
 *     （旧版只有接受建议才会落时间边，source=time 的全是用户确认过的）；
 *  4. 旧版本已经存下来的 temporal 建议还能接受：只落本地，不 refresh 远端、不写飞书；
 *  5. 撤销只删那一条，逻辑与 accepted 时一致。
 *
 * 跑法：node test/organizeRelations.mjs
 */
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isolatedHome } from './isolatedHome.mjs'

const HOME = await isolatedHome('dsh-cove-task-relations-')
const { apply } = await import('../index.js')

const TASKS = [
  { id: 't1', no: 'T1', title: '写接口', description: '没有写依赖', done: false, expectedAt: 1_700_000_100_000, createdAt: 1_700_000_000_000, workspaceId: 'w1', workspaceTitle: 'demo' },
  { id: 't2', no: 'T2', title: '接入解析', description: '没有写依赖', done: false, expectedAt: 1_700_000_200_000, createdAt: 1_700_000_010_000, workspaceId: 'w1', workspaceTitle: 'demo' },
  { id: 'x1', no: 'T3', title: '别的项目', description: '', done: false, expectedAt: 1_700_000_150_000, createdAt: 1_700_000_020_000, workspaceId: 'w2', workspaceTitle: 'other' },
].map((task) => ({ ...task, project: task.workspaceId === 'w1' ? 'Demo' : 'Other' }))

/* 旧版本留下的批次：一条待接受的 temporal 建议，验证兼容路径没被一起删掉。 */
const LEGACY_BATCH = {
  batchId: 'legacy-t',
  at: 1_700_000_500_000,
  scope: { kind: 'all', id: '' },
  model: { provider: 'old', model: 'old' },
  notes: '',
  items: [{
    id: 'it-t',
    type: 'relation',
    kind: 'temporal',
    from: 't1',
    to: 't2',
    confidence: 1,
    evidence: '预期时间 2023-11-14 18:00 早于 2023-11-15 18:00（按时间先后排序，不代表必须等待）',
    status: 'pending',
    reason: '',
  }],
}

await mkdir(join(HOME, 'dsh-cove-task'), { recursive: true })
await writeFile(join(HOME, 'dsh-cove-task', 'settings.json'), JSON.stringify({ autoSync: false, cliPath: '/nonexistent/feishu-sync-cli', managedTasklist: { enabled: false } }))
/* 旧版本留在 state.json 里的边：
 *  - 时间边（旧版只有「接受建议」才会落，source=time 的全是用户确认过的）；
 *  - 接受过的来源边（理由带 batchId）；
 *  - 机器造、没人接受过的来源边 —— 只有这一条该被清掉；
 *  - 手动依赖。 */
const LEGACY_RELATIONS = [
  { kind: 'temporal', from: 't1', to: 'x1', source: 'time', reason: '预期时间 早于 2023-11-14 18:00（按时间先后排序，不代表必须等待）' },
  { kind: 'derived_from', from: 'x1', to: 't2', source: 'ai', reason: '整理建议（batchId=old）：同一项目「Demo」、创建时间相邻，无原文引用，仅作关系线索' },
  { kind: 'derived_from', from: 'x1', to: 't1', source: 'ai', reason: '来自同一个会话，可能是同一条工作的拆分（线索）' },
  { kind: 'depends_on', from: 'x1', to: 't1', source: 'manual', reason: '手动指定关系' },
]
await writeFile(join(HOME, 'dsh-cove-task', 'state.json'), JSON.stringify({
  tasks: TASKS,
  relations: LEGACY_RELATIONS,
  relationSync: {},
  organizeSuggestions: { [LEGACY_BATCH.batchId]: LEGACY_BATCH },
  settings: { autoSync: false },
}))

const routes = []
/* 故意不注册 llm / agentDefaultModel：模拟「没有可用模型」。 */
const ctx = {
  logger: () => ({ info: () => {}, error: () => {} }),
  effect(fn) { fn(); return () => {} },
  get: () => undefined,
  tools: { register: () => () => {} },
  webServer: { register: (route) => (routes.push(route), () => {}) },
}

apply(ctx, {})
const startedAt = Date.now()
while (routes.length === 0) {
  if (Date.now() - startedAt > 10_000) throw new Error('等待路由挂载超时')
  await new Promise((resolve) => setTimeout(resolve, 100))
}
const mounted = routes.find((item) => item.path === '/dsh-cove-task') ?? routes[0]
const server = createServer((req, res) => mounted.handler(req, res))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}/dsh-cove-task`

let failed = 0
const check = (label, ok, detail = '') => {
  if (!ok) failed += 1
  console.log(`${ok ? '✓' : '✗'} ${label}${ok ? '' : ` — ${detail}`}`)
}
const json = async (path, init) => {
  const res = await fetch(base + path, init)
  return { status: res.status, data: await res.json().catch(() => null) }
}
const post = (path, body) => json(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const temporal = (edges) => edges.filter((edge) => edge.kind === 'temporal')

/* ── 1. 模型不可用时整理成功，但不造关系 ─────────────────────────── */
const made = await post('/api/overview/organize', { scope: { kind: 'all' } })
check('模型不可用时整理仍然成功（不是 400）', made.status === 200 && made.data?.ok === true, JSON.stringify(made.data).slice(0, 240))
const relations = (made.data?.batch?.items || []).filter((item) => item.type === 'relation')
check('没有内容证据：一条关系建议都不给', relations.length === 0, JSON.stringify(relations).slice(0, 300))
check('不再兜底串时间链', relations.every((item) => item.kind !== 'temporal'))
check('也不再按创建时间相邻给来源', relations.every((item) => item.kind !== 'derived_from'))

/* ── 2. 加载只清「机器造、没人接受过」的假来源边 ─────────────────── */
const beforeAccept = await json('/api/overview')
const loaded = beforeAccept.data?.relations || []
const loadedKey = loaded.map((edge) => `${edge.kind}:${edge.from}>${edge.to}`)
check('只删机器造的假来源边：时间边与接受过的来源边都留着', loaded.length === 3
  && loadedKey.includes('temporal:t1>x1') && loadedKey.includes('derived_from:x1>t2')
  && loadedKey.includes('depends_on:x1>t1') && !loadedKey.includes('derived_from:x1>t1'),
JSON.stringify(loadedKey))
const diskAfterLoad = JSON.parse(await readFile(join(HOME, 'dsh-cove-task', 'state.json'), 'utf8'))
check('清理不碰手动与用户接受过的边',
  (diskAfterLoad.relations || []).filter((edge) => edge.source === 'manual').length === 1
  && (diskAfterLoad.relations || []).some((edge) => edge.kind === 'temporal'),
JSON.stringify(diskAfterLoad.relations))
check('清理结果落盘（重启后不会回潮）', (diskAfterLoad.relations || []).length === 3, JSON.stringify(diskAfterLoad.relations))
check('生成阶段没有新增关系', loaded.length === 3, JSON.stringify(loaded))

/* ── 3. 旧批次里的 temporal 建议仍可接受：只落本地 ───────────────── */
const accepted = await post('/api/overview/organize/accept', { batchId: LEGACY_BATCH.batchId, itemIds: ['it-t'] })
check('接受旧时间建议成功（不因没有远端而失败）', accepted.data?.ok === true
  && accepted.data.results?.length === 1 && accepted.data.results[0].ok === true, JSON.stringify(accepted.data).slice(0, 300))
const afterAccept = await json('/api/overview')
const edges = temporal(afterAccept.data?.relations || [])
check('接受后关系里多了一条 t1 → t2', edges.length === 2
  && edges.some((edge) => edge.from === 't1' && edge.to === 't2'), JSON.stringify(edges))
const byId = new Map((afterAccept.data?.tasks || []).map((task) => [task.id, task]))
const t2 = byId.get('t2') || {}
check('完整关系里能读到先后（edge 存在、任务未被标阻塞）',
  t2.blocked === false && t2.ready === true, JSON.stringify({ blocked: t2.blocked, ready: t2.ready }))
check('时间边不进依赖统计（dependencyEdges=1 只算手动依赖，temporalEdges=2）',
  afterAccept.data?.stats?.dependencyEdges === 1 && afterAccept.data?.stats?.temporalEdges === 2, JSON.stringify(afterAccept.data?.stats))
check('时间边没有把任务标成 relationSync pending',
  !Boolean(t2?.relationSync?.pending), JSON.stringify(t2?.relationSync))

const onDisk = JSON.parse(await readFile(join(HOME, 'dsh-cove-task', 'state.json'), 'utf8'))
const diskEdges = temporal(onDisk.relations || [])
check('时间边落了 state.json（重启不会被清掉）', diskEdges.length === 2, JSON.stringify(diskEdges))

/* ── 4. 撤销：删掉这条 ─────────────────────────────────────────── */
const undone = await post('/api/overview/organize/undo', { batchId: LEGACY_BATCH.batchId, itemIds: ['it-t'] })
check('撤销成功', undone.data?.ok === true && undone.data.results?.[0]?.ok === true, JSON.stringify(undone.data).slice(0, 240))
const afterUndo = await json('/api/overview')
const leftEdges = temporal(afterUndo.data?.relations || [])
check('撤销只删那一条，另一条时间边还在', leftEdges.length === 1 && leftEdges[0].from === 't1' && leftEdges[0].to === 'x1',
  JSON.stringify(leftEdges))

/* ── 5. 范围里没有足够任务时仍是明确的错误 ──────────────────────── */
const badScope = await post('/api/overview/organize', { scope: { kind: 'project', id: 'nope' } })
check('空范围返回 400 且说明原因', badScope.status === 400 && /没有足够/.test(badScope.data?.error || ''), JSON.stringify(badScope.data).slice(0, 120))

console.log(failed ? `\n${failed} 项失败` : '\nORGANIZE_RELATIONS_OK')
if (failed) process.exit(1)
server.close()
