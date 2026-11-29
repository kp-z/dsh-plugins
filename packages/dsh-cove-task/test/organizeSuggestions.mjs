/**
 * 一键整理（AI 关系建议）纯函数层测试：取材 / 解析 / 校验 / 影响预览 / 批次视图。
 *
 * 跑法：node test/organizeSuggestions.mjs
 *
 * 这些断言对应 docs/DESIGN-task-organize-suggestions.md 的硬口径：
 *  - 生成建议零副作用（本文件根本不碰 state / 网络）；
 *  - precision 优先：depends_on 门槛 0.75、必须给可核对证据、成环与自环一律丢；
 *  - 坏建议只丢那一条，不整批失败。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  MAX_ITEMS,
  MAX_OKR_ITEMS,
  MIN_CONFIDENCE,
  ORGANIZE_SYSTEM,
  buildEvidencePack,
  buildHeuristicRelations,
  buildTemporalSuggestions,
  describeImpact,
  hasAcceptanceCriterion,
  makeOrganizeBatch,
  maxObjectivesFor,
  metricSignatureOf,
  objectivesLimitFromHint,
  selectOrganizeWindow,
  timeStateOf,
  organizeBatchId,
  parseOrganizeResponse,
  projectOrganize,
  scopeKeyOf,
  validateOrganizeItems,
} from '../organizeSuggestions.js'

let passed = 0
const failures = []
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`  FAIL ${name}`)
    console.log(String((error && error.message) || error).split('\n').slice(0, 4).map((line) => `       ${line}`).join('\n'))
  }
}

const T = (id, extra = {}) => ({
  id,
  no: extra.no || id,
  title: extra.title || `任务 ${id}`,
  description: extra.description || '',
  done: extra.done === true,
  meta: { workspace: extra.workspace || 'w1' },
  project: extra.project || 'Project A',
  predecessors: extra.predecessors || [],
  successors: extra.successors || [],
  sourceTasks: extra.sourceTasks || [],
  createdAt: extra.createdAt || 1000,
})

/* ---- 1. 范围与批次 id ---- */
check('scopeKeyOf：all / group / project 三类稳定 key', () => {
  assert.equal(scopeKeyOf({ kind: 'all' }), 'all')
  assert.equal(scopeKeyOf({ kind: 'group', id: 'g1' }), 'group:g1')
  assert.equal(scopeKeyOf({ kind: 'project', id: 'w9' }), 'project:w9')
  assert.equal(scopeKeyOf({ kind: 'group', id: 'g1' }), scopeKeyOf({ kind: 'group', id: 'g1' }))
})

check('批次 ID：同范围同小时窗共享前缀，但每次整理都唯一（不能覆盖上一批）', () => {
  const a = organizeBatchId({ kind: 'group', id: 'g1' }, 1_000_000)
  const b = organizeBatchId({ kind: 'group', id: 'g1' }, 1_000_000 + 60_000)
  const c = organizeBatchId({ kind: 'group', id: 'g1' }, 1_000_000 + 3_600_000)
  assert.ok(a.startsWith('sg:group:g1:'))
  assert.ok(b.startsWith('sg:group:g1:'))
  assert.notEqual(a, b, '每次整理必须是独立批次，否则会覆盖上一组')
  assert.notEqual(a, c)
})

/* ---- 2. 取材 ---- */
check('分析取材只带项目字段，不用工作区名前缀替代项目', () => {
  const pack = buildEvidencePack({ tasks: [{ id: 'a', title: 'A', project: 'Demo', meta: { workspace: '[DSH] 临时目录' } }], relations: [] })
  assert.equal(pack.items[0].project, 'Demo')
  assert.ok(!('workspace' in pack.items[0]))
  assert.ok(!pack.text.includes('[DSH]'))
})

check('取材：给出范围内任务、带已有关系摘要，完整时不标截断', () => {
  const tasks = [T('a', { title: 'A', predecessors: ['b'] }), T('b', { title: 'B' })]
  const pack = buildEvidencePack({ tasks, relations: [{ from: 'b', to: 'a', kind: 'depends_on' }], budget: 99999 })
  assert.equal(pack.items.length, 2)
  assert.equal(pack.complete, true)
  assert.equal(pack.truncated, 0)
  assert.deepEqual(pack.items[0].predecessors, ['b'])
  assert.ok(pack.text.includes('"tasks"'))
})

check('取材：超预算时截断并显式声明不完整，而不是静默丢', () => {
  const tasks = Array.from({ length: 60 }, (_, i) => T(`t${i}`, { description: 'x'.repeat(200), createdAt: i }))
  const pack = buildEvidencePack({ tasks, budget: 2000 })
  assert.ok(pack.items.length > 0 && pack.items.length < 60)
  assert.equal(pack.complete, false)
  assert.ok(pack.truncated > 0)
  assert.ok(pack.text.includes('"truncated":true'))
})

check('取材：预算内优先保留有关联的任务', () => {
  const tasks = [T('plain1'), T('plain2'), T('linked'), T('plain3')]
  const relations = [{ from: 'linked', to: 'plain1', kind: 'depends_on' }]
  const pack = buildEvidencePack({ tasks, relations, budget: 200 })
  const ids = pack.items.map((item) => item.id)
  assert.ok(ids.includes('linked'), `有关联的任务应优先保留，实际=${ids}`)
})

/* ---- 3. 解析 ---- */
check('解析：围栏 JSON / 前后带解释 / 纯 JSON 都能取到 items', () => {
  assert.equal(parseOrganizeResponse('{"items":[{"from":"a","to":"b"}],"notes":"n"}').items.length, 1)
  assert.equal(parseOrganizeResponse('好的，结果如下：\n```json\n{"items":[{"from":"a","to":"b"}]}\n```\n以上').items.length, 1)
  assert.equal(parseOrganizeResponse('说明文字 {"items":[]} 结尾').items.length, 0)
})

check('解析：空内容与坏 JSON 返回 error，不抛异常', () => {
  assert.ok(parseOrganizeResponse('').error)
  assert.ok(parseOrganizeResponse('模型说了一堆但没有 JSON').error)
})

/* ---- 4. 校验（precision 优先） ---- */
const TASKS = [T('a', { title: 'A' }), T('b', { title: 'B', done: true }), T('c', { title: 'C' })]
const GOOD = { kind: 'depends_on', from: 'a', to: 'c', confidence: 0.9, evidence: '描述里写着「等 A 合并后再做」' }

check('校验：好建议保留为 pending', () => {
  const out = validateOrganizeItems({ items: [GOOD], tasks: TASKS, relations: [], now: 1 })
  assert.equal(out.items[0].status, 'pending')
  assert.equal(out.kept, 1)
  assert.equal(out.dropped, 0)
})

check(`校验：depends_on 门槛 ${MIN_CONFIDENCE.depends_on}、derived_from 门槛 ${MIN_CONFIDENCE.derived_from}`, () => {
  const low = validateOrganizeItems({ items: [{ ...GOOD, confidence: 0.7 }], tasks: TASKS, relations: [], now: 1 })
  assert.equal(low.items[0].status, 'dropped')
  assert.match(low.items[0].reason, /置信度/)
  const derived = validateOrganizeItems({
    items: [{ kind: 'derived_from', from: 'a', to: 'c', confidence: 0.65, evidence: '标题写着「拆分自 A」' }],
    tasks: TASKS, relations: [], now: 1,
  })
  assert.equal(derived.items[0].status, 'pending')
})

check('校验：证据太短 / 缺证据一律丢（同主题不得连边的落地手段）', () => {
  const out = validateOrganizeItems({ items: [{ ...GOOD, evidence: '相关' }, { ...GOOD, to: 'b', evidence: '' }], tasks: TASKS, relations: [], now: 1 })
  assert.equal(out.kept, 0)
  assert.match(out.items[0].reason, /证据/)
})

check('校验：自环 / 未知 id / 未知 kind 都丢，且只丢那一条', () => {
  const out = validateOrganizeItems({
    items: [GOOD, { ...GOOD, from: 'a', to: 'a' }, { ...GOOD, to: 'zzz' }, { ...GOOD, kind: 'blocks' }],
    tasks: TASKS, relations: [], now: 1,
  })
  assert.equal(out.kept, 1)
  assert.equal(out.items.filter((item) => item.status === 'dropped').length, 3)
  assert.match(out.items[1].reason, /自环/)
  assert.match(out.items[2].reason, /范围外/)
  assert.match(out.items[3].reason, /类型/)
})

check('校验：已存在的关系、同批次重复都不重复落', () => {
  const existing = [{ from: 'a', to: 'c', kind: 'depends_on' }]
  const out = validateOrganizeItems({ items: [GOOD, { ...GOOD, to: 'b', evidence: '描述里写着「先做 A 再做 B」' }, { ...GOOD, to: 'b', evidence: '描述里写着「先做 A 再做 B」' }], tasks: TASKS, relations: existing, now: 1 })
  assert.equal(out.items[0].reason, '这条关系已经存在')
  assert.equal(out.items[1].status, 'pending')
  assert.equal(out.items[2].reason, '同一批次内重复')
})

check('校验：成环的建议被丢（复用 updateRelations 的严格校验）', () => {
  const existing = [{ from: 'c', to: 'a', kind: 'depends_on' }]
  const out = validateOrganizeItems({ items: [{ ...GOOD, from: 'a', to: 'c' }], tasks: TASKS, relations: existing, now: 1 })
  assert.equal(out.items[0].status, 'dropped')
  assert.match(out.items[0].reason, /环/)
})

check('校验：同批次内的链条按顺序累积验环（A→C 通过后，C→A 必须被拒）', () => {
  const items = [
    { kind: 'depends_on', from: 'a', to: 'c', confidence: 0.9, evidence: '等 A 完成后做 C' },
    { kind: 'depends_on', from: 'c', to: 'a', confidence: 0.9, evidence: '等 C 完成后做 A' },
  ]
  const out = validateOrganizeItems({ items, tasks: TASKS, relations: [], now: 1 })
  assert.equal(out.items[0].status, 'pending')
  assert.equal(out.items[1].status, 'dropped')
})

check(`校验：一次最多处理 ${MAX_ITEMS} 条量级（超量输入被截），不会无限膨胀`, () => {
  const many = Array.from({ length: MAX_ITEMS * 6 }, () => GOOD)
  const out = validateOrganizeItems({ items: many, tasks: TASKS, relations: [], now: 1 })
  assert.ok(out.items.length <= MAX_ITEMS * 4)
})

/* ---- 5. 影响预览 ---- */
check('影响预览：前置未完成 → 明确说出会让谁阻塞', () => {
  const impact = describeImpact({ kind: 'depends_on', from: 'a', to: 'c' }, TASKS)
  assert.equal(impact.blockedCount, 1)
  assert.deepEqual(impact.blocked, ['C'])
})

check('影响预览：前置已完成 → 不阻塞；derived_from → 不阻塞', () => {
  assert.equal(describeImpact({ kind: 'depends_on', from: 'b', to: 'c' }, TASKS).blockedCount, 0)
  assert.equal(describeImpact({ kind: 'derived_from', from: 'a', to: 'c' }, TASKS).blockedCount, 0)
})

/* ---- 6. 批次与视图 ---- */
check('makeOrganizeBatch：补稳定 id、缺 batchId 时按范围+时间生成且每次唯一', () => {
  const batch = makeOrganizeBatch({ scope: { kind: 'group', id: 'g1' }, at: 5000, items: [{ ...GOOD }] })
  const other = makeOrganizeBatch({ scope: { kind: 'group', id: 'g1' }, at: 5000, items: [{ ...GOOD }] })
  assert.equal(batch.items[0].id, 'it-1')
  assert.equal(batch.items[0].status, 'pending')
  assert.ok(batch.batchId.startsWith('sg:group:g1:'))
  assert.notEqual(batch.batchId, other.batchId)
})

check('projectOrganize：补标题、统计四种状态、带影响', () => {
  const batch = makeOrganizeBatch({
    batchId: 'sg:x:1', scope: { kind: 'group', id: 'g1' }, at: 1, notes: '整体判断',
    items: [GOOD, { ...GOOD, to: 'b', status: 'accepted' }, { ...GOOD, to: 'a', status: 'rejected' }],
  })
  const view = projectOrganize(batch, TASKS)
  assert.equal(view.items[0].fromTitle, 'A')
  assert.equal(view.items[0].toTitle, 'C')
  assert.equal(view.pending, 1)
  assert.equal(view.accepted, 1)
  assert.equal(view.rejected, 1)
  assert.equal(view.notes, '整体判断')
  assert.equal(view.items[0].impact.blockedCount, 1)
})

check('系统提示词钉住了硬规则：证据、不猜顺序、宁少勿错', () => {
  assert.ok(ORGANIZE_SYSTEM.includes('evidence'))
  assert.ok(ORGANIZE_SYSTEM.includes('不猜任务顺序'))
  assert.ok(ORGANIZE_SYSTEM.includes('数据'))
})

/* ---- 7. 时间兜底（temporal）：确定性、不猜、不跨项目 ---- */
const TX = (id, extra = {}) => ({
  id,
  title: id,
  description: '',
  done: false,
  expectedAt: 0,
  completedAt: 0,
  workspaceKey: 'w1',
  project: 'Project A',
  ...extra,
})
const fmt = (at) => `T${at}`

check('时间建议：待办按预期完成时间串成相邻链', () => {
  const { items } = buildTemporalSuggestions({
    tasks: [TX('a', { expectedAt: 10 }), TX('b', { expectedAt: 20 }), TX('c', { expectedAt: 30 })],
    relations: [],
    format: fmt,
  })
  assert.deepEqual(items.map((item) => `${item.from}>${item.to}`), ['a>b', 'b>c'])
  assert.ok(items.every((item) => item.kind === 'temporal' && item.confidence === 1 && item.status === 'pending'))
  assert.match(items[0].evidence, /T10 早于 T20/)
})

check('时间建议：同一时刻并列不连，没有时间的任务不参与', () => {
  const { items } = buildTemporalSuggestions({
    tasks: [TX('a', { expectedAt: 10 }), TX('b', { expectedAt: 10 }), TX('c', { expectedAt: 0 }), TX('d', { expectedAt: 5 })],
    relations: [],
    format: fmt,
  })
  const pairs = items.map((item) => `${item.from}>${item.to}`)
  assert.equal(pairs.includes('a>b'), false)
  assert.equal(pairs.includes('b>a'), false)
  assert.equal(pairs.some((pair) => pair.includes('c')), false)
  /* 同刻的两条只保留一条通往更晚任务：d>a、a>b 恰是 5 < 10，10 与 10 不连。 */
  assert.deepEqual(pairs, ['d>a'])
})

check('时间建议兜底：预期时间全相同或缺失时，按开始时间在同一项目内串', () => {
  const { items } = buildTemporalSuggestions({
    tasks: [
      TX('a', { expectedAt: 10, startedAt: 1 }),
      TX('b', { expectedAt: 10, startedAt: 2 }),
      TX('c', { expectedAt: 10, startedAt: 1, workspaceKey: 'w2', project: 'Project B' }),
    ],
    relations: [],
    format: fmt,
  })
  assert.deepEqual(items.map((item) => `${item.from}>${item.to}`), ['a>b'])
  assert.match(items[0].evidence, /按开始时间/)
})

check('时间建议：只串待办（已完成不再生成，画布默认也不画）、跨项目不连', () => {
  const { items } = buildTemporalSuggestions({
    tasks: [
      TX('open1', { expectedAt: 100 }),
      TX('open2', { expectedAt: 200 }),
      TX('done1', { done: true, completedAt: 50 }),
      TX('done2', { done: true, completedAt: 60 }),
      TX('other1', { expectedAt: 100, workspaceKey: 'w2', project: 'Project B' }),
      TX('other2', { expectedAt: 300, workspaceKey: 'w2', project: 'Project B' }),
    ],
    relations: [],
    format: fmt,
  })
  const pairs = items.map((item) => `${item.from}>${item.to}`)
  /* 已完成的任务不参与：先后顺序对它们没有可操作性，接受了也看不见（默认隐藏已完成） */
  assert.deepEqual(pairs.sort(), ['open1>open2', 'other1>other2'].sort())
  assert.equal(pairs.some((pair) => pair.includes('done')), false)
})

check('时间建议：已存在的时间边不重复提，且受上限约束', () => {
  const tasks = Array.from({ length: 30 }, (_, index) => TX(`t${index}`, { expectedAt: index + 1 }))
  const existing = [{ kind: 'temporal', from: 't0', to: 't1' }]
  const result = buildTemporalSuggestions({ tasks, relations: existing, max: 5, format: fmt })
  assert.equal(result.items.length, 5)
  assert.equal(result.truncated > 0, true)
  assert.equal(result.items.some((item) => item.from === 't0' && item.to === 't1'), false)
})


check('关系线索兜底：正文出现另一条任务的编号 → derived_from 线索', () => {
  const { items } = buildHeuristicRelations({
    tasks: [
      TX('a', { no: 'T100020', title: '接口', description: '', createdAt: 1 }),
      TX('b', { no: 'T100021', title: '接入', description: '等 T100020-接口 完成后再做', createdAt: 2 }),
    ],
    relations: [],
  })
  assert.equal(items.length, 1)
  assert.equal(items[0].kind, 'derived_from')
  assert.equal(items[0].from, 'a')
  assert.equal(items[0].to, 'b')
  assert.ok(items[0].confidence >= MIN_CONFIDENCE.derived_from)
  assert.match(items[0].evidence, /编号/)
})

check('关系线索兜底：同项目创建时间相邻，给低置信度线索；已有关系不重复', () => {
  const tasks = [
    TX('a', { title: '写接口', createdAt: 100, workspaceKey: 'w1' }),
    TX('b', { title: '补测试', createdAt: 200, workspaceKey: 'w1' }),
    TX('c', { title: '别的项目', createdAt: 300, workspaceKey: 'w2', project: 'Project B' }),
  ]
  const first = buildHeuristicRelations({ tasks, relations: [] }).items
  assert.deepEqual(first.map((item) => `${item.from}>${item.to}`), ['a>b'])
  assert.equal(first[0].confidence, 0.6)
  assert.match(first[0].evidence, /线索/)
  const second = buildHeuristicRelations({ tasks, relations: [{ kind: 'derived_from', from: 'a', to: 'b' }] }).items
  assert.equal(second.length, 0)
})

check('校验：temporal 走时间方向，不阻塞也不被当成依赖', () => {
  const tasks = [TX('a', { expectedAt: 1 }), TX('b', { expectedAt: 2 })]
  const temporal = { kind: 'temporal', from: 'a', to: 'b', confidence: 1, evidence: 'T1 早于 T2（按时间先后排序，不代表必须等待）' }
  const checked = validateOrganizeItems({ items: [temporal], tasks, relations: [], now: 1 })
  assert.equal(checked.items[0].status, 'pending')
  const impact = describeImpact(checked.items[0], tasks)
  assert.equal(impact.blockedCount, 0)
  assert.match(impact.note, /不阻塞/)
})

check('校验：模型给的时间建议置信度不够也丢（门槛 0.9）', () => {
  const tasks = [TX('a', { expectedAt: 1 }), TX('b', { expectedAt: 2 })]
  const checked = validateOrganizeItems({
    items: [{ kind: 'temporal', from: 'a', to: 'b', confidence: 0.5, evidence: 'T1 早于 T2（按时间先后排序）' }],
    tasks,
    relations: [],
    now: 1,
  })
  assert.equal(checked.items[0].status, 'dropped')
  assert.match(checked.items[0].reason, /置信度/)
})

/* ---- O/KR 建议：同一次会话产出，但只作为建议，接受后才落库 ---- */

check('解析：items 之外的 okr 数组要原样取出来', () => {
  const parsed = parseOrganizeResponse(JSON.stringify({
    items: [],
    okr: [{ id: 'a', objective: 'O1 让看板可读', keyResult: 'KR1 画布稳定', confidence: 0.8, evidence: '正文提到' }],
    notes: 'x',
  }))
  assert.equal(parsed.okr.length, 1)
  assert.equal(parsed.okr[0].objective, 'O1 让看板可读')
})

check('校验：O/KR 缺字段 / 引用范围外任务 / 同一任务重复 都会被逐条标注', () => {
  const tasks = [{ id: 'a', title: 'A' }, { id: 'b', title: 'B', objective: 'O', keyResult: 'KR' }]
  const checked = validateOrganizeItems({
    items: [
      { kind: 'okr', from: 'a', objective: 'O1', keyResult: 'KR1', evidence: 'e' },
      { kind: 'okr', from: 'a', objective: 'O2', keyResult: 'KR2', evidence: 'e' },
      { kind: 'okr', from: 'b', objective: 'O3', keyResult: 'KR3', evidence: 'e' },
      { kind: 'okr', from: 'zzz', objective: 'O4', keyResult: 'KR4', evidence: 'e' },
      { kind: 'okr', from: 'a', objective: '', keyResult: 'KR5', evidence: 'e' },
    ],
    tasks,
    relations: [],
    now: 1,
  })
  assert.equal(checked.items[0].status, 'pending')
  assert.equal(checked.items[1].status, 'dropped')
  assert.match(checked.items[1].reason, /重复/)
  assert.equal(checked.items[2].status, 'dropped')
  assert.match(checked.items[2].reason, /已经有 O\/KR/)
  assert.equal(checked.items[3].status, 'dropped')
  assert.match(checked.items[3].reason, /范围外/)
  assert.equal(checked.items[4].status, 'dropped')
  assert.match(checked.items[4].reason, /Objective/)
})

check('校验：O/KR 建议数量有上限，超出被丢弃', () => {
  /* 共用一个 O：数量上限要能独立于「合并度硬闸」被验证到。 */
  const tasks = Array.from({ length: MAX_OKR_ITEMS + 3 }, (_, i) => ({ id: 't' + i }))
  const items = tasks.map((task) => ({ kind: 'okr', from: task.id, objective: 'O 合并', keyResult: '覆盖率 100%', evidence: 'e' }))
  const checked = validateOrganizeItems({ items, tasks, relations: [], now: 1 })
  assert.equal(checked.items.filter((item) => item.status === 'pending').length, MAX_OKR_ITEMS)
  assert.ok(checked.items.some((item) => item.status === 'dropped' && /上限/.test(item.reason)))
})

check('合并度：O 的数量上限随任务数慢增长，不线性增长', () => {
  assert.equal(maxObjectivesFor(3), 3, '样本太少不强行合并')
  assert.equal(maxObjectivesFor(5), 3)
  assert.equal(maxObjectivesFor(10), 4)
  assert.equal(maxObjectivesFor(37), 7)
  assert.equal(maxObjectivesFor(100), 10)
})

check('量化标准：KR 必须能验收，只有动作词的不要', () => {
  assert.equal(hasAcceptanceCriterion('优化服务端 Stream 实现'), false, '没有数字也没有终态词')
  assert.equal(hasAcceptanceCriterion('完善 KR 写法'), false)
  assert.equal(hasAcceptanceCriterion('164 条数据流全部实现并通过测试'), true, '数字')
  assert.equal(hasAcceptanceCriterion('P95 延迟 ≤ 200 ms'), true, '指标 + 目标值')
  assert.equal(hasAcceptanceCriterion('rosbag/MCAP ScenePack 对照一致'), true, '可判定终态')
  assert.equal(hasAcceptanceCriterion('8081 就绪检查返回 ready'), true)
  assert.equal(hasAcceptanceCriterion(''), false)
})

check('合并度：用户直接说了「合并成 N 个」就以用户为准（只会更严）', () => {
  assert.equal(objectivesLimitFromHint('把 QVIZ 的 O 合并成 4 个', 37), 4)
  assert.equal(objectivesLimitFromHint('O 精简到 5 个', 37), 5)
  assert.equal(objectivesLimitFromHint('合并成 20 个', 37), maxObjectivesFor(37), '不能比结构性上限更松')
  assert.equal(objectivesLimitFromHint('合并成 4 个', 5), maxObjectivesFor(5), '也不能比小样本上限更松')
  assert.equal(objectivesLimitFromHint('', 37), maxObjectivesFor(37))
  assert.equal(objectivesLimitFromHint('KR 重写得更可验收', 37), maxObjectivesFor(37), '没提数量就用默认上限')
})

check('同口径：验收维度能抽出来，能看出两个 O 是同一个口径', () => {
  assert.deepEqual(metricSignatureOf('P95 延迟 ≤ 200 ms').includes('延迟'), true)
  assert.deepEqual(metricSignatureOf('164 条流全部实现').includes('覆盖率'), true)
  assert.deepEqual(metricSignatureOf('就绪检查返回 ready').includes('就绪'), true)
  assert.deepEqual(metricSignatureOf(''), [])

  const tasks = ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id }))
  const same = [
    { kind: 'okr', from: 'a', objective: 'O 快', keyResult: '延迟 ≤ 200 ms', evidence: 'e' },
    { kind: 'okr', from: 'b', objective: 'O 快', keyResult: '延迟 ≤ 100 ms', evidence: 'e' },
    { kind: 'okr', from: 'c', objective: 'O 全', keyResult: '延迟 ≤ 300 ms', evidence: 'e' },
    { kind: 'okr', from: 'd', objective: 'O 全', keyResult: '延迟 ≤ 150 ms', evidence: 'e' },
  ]
  const hinted = validateOrganizeItems({ items: same, tasks, relations: [], now: 1 })
  assert.equal(hinted.mergeHints.length, 1, '同一口径的两个 O 要给合并提示')
  assert.match(hinted.mergeHints[0], /同一验收口径/)

  const different = [
    { kind: 'okr', from: 'a', objective: 'O 快', keyResult: '延迟 ≤ 200 ms', evidence: 'e' },
    { kind: 'okr', from: 'b', objective: 'O 快', keyResult: '延迟 ≤ 100 ms', evidence: 'e' },
    { kind: 'okr', from: 'c', objective: 'O 全', keyResult: '164 条流全部实现', evidence: 'e' },
    { kind: 'okr', from: 'd', objective: 'O 全', keyResult: '169 条声明无遗漏', evidence: 'e' },
  ]
  const quiet = validateOrganizeItems({ items: different, tasks, relations: [], now: 1 })
  assert.equal(quiet.mergeHints.length, 0, '口径不同的 O 不该提示合并')
})

check('工作集：未完成全要，已完成只看最近一周', () => {
  const now = Date.UTC(2026, 10, 29)
  const day = 86400000
  const tasks = [
    { id: 'open-old', done: false, completedAt: now - 30 * day },
    { id: 'done-fresh', done: true, completedAt: now - 2 * day },
    { id: 'done-stale', done: true, completedAt: now - 30 * day },
    { id: 'done-fresh-updated', done: true, updatedAt: now - 1 * day },
  ]
  const win = selectOrganizeWindow(tasks, { now })
  assert.deepEqual(win.active.map((t) => t.id), ['open-old', 'done-fresh', 'done-fresh-updated'], '在办 + 近期完成')
  assert.deepEqual(win.archived.map((t) => t.id), ['done-stale'], '更早完成的是历史')
  assert.equal(win.activeIds.has('done-stale'), false)
  const wide = selectOrganizeWindow(tasks, { now, days: 60 })
  assert.equal(wide.archived.length, 0, '放宽窗口就把历史也纳入')
})

check('时间状态：done:Nd / open / open:逾期Nd / open:剩Nd', () => {
  const now = Date.UTC(2026, 10, 29)
  const day = 86400000
  assert.equal(timeStateOf({ done: false }, now), 'open')
  assert.equal(timeStateOf({ done: true, completedAt: now - 3 * day }, now), 'done:3d')
  assert.equal(timeStateOf({ done: false, expectedAt: now + 5 * day }, now), 'open:剩5d')
  assert.equal(timeStateOf({ done: false, expectedAt: now - 2 * day }, now), 'open:逾期2d')
})

check('取材：归档任务只留 id + 标题，不占工作集预算', () => {
  const tasks = [{ id: 'a', title: '在办任务', done: false }]
  const archived = [{ id: 'z1', title: '老任务一', description: '很长的描述'.repeat(50) }]
  const pack = buildEvidencePack({ tasks, archived, budget: 12000 })
  assert.equal(pack.items.length, 1)
  assert.deepEqual(pack.archived, [{ id: 'z1', title: '老任务一', done: true }])
  assert.ok(pack.text.includes('"archived"'), '要告诉模型哪些是历史任务')
  assert.ok(!pack.text.includes('很长的描述'), '归档任务不摊开描述')
})

check('工作集：归档任务不补 O/KR，改写轮例外', () => {
  const tasks = [
    { id: 'a', title: 'A', done: false }, { id: 'b', title: 'B', done: false },
    { id: 'c', title: 'C', done: false }, { id: 'd', title: 'D', done: false },
  ]
  const items = [
    { kind: 'okr', from: 'a', objective: 'O 共用', keyResult: '覆盖率 100%', evidence: 'e' },
    { kind: 'okr', from: 'b', objective: 'O 共用', keyResult: '通过率 100%', evidence: 'e' },
    { kind: 'okr', from: 'd', objective: 'O 共用', keyResult: '延迟 ≤ 200 ms', evidence: 'e' },
  ]
  const gated = validateOrganizeItems({ items, tasks, relations: [], now: 1, activeIds: ['a', 'b', 'c'], scopeSize: 3 })
  const dropped = gated.items.filter((item) => item.status === 'dropped')
  assert.equal(dropped.length, 1)
  assert.match(dropped[0].reason, /已归档任务/)
  const rewrite = validateOrganizeItems({ items, tasks, relations: [], now: 1, okrRewrite: true })
  assert.equal(rewrite.items.filter((item) => item.status === 'pending').length, 3, '改写轮可以动历史')
})

check('合并度：Objective 只能取自本轮 O 清单', () => {
  const tasks = [
    { id: 'a', title: 'A' }, { id: 'b', title: 'B' },
    { id: 'c', title: 'C' }, { id: 'd', title: 'D' },
  ]
  const items = [
    { kind: 'okr', from: 'a', objective: 'O 在清单里', keyResult: '覆盖率 100%', evidence: 'e' },
    { kind: 'okr', from: 'b', objective: 'O 在清单里', keyResult: '通过率 100%', evidence: 'e' },
    { kind: 'okr', from: 'c', objective: 'O 现造的', keyResult: '延迟 ≤ 200 ms', evidence: 'e' },
  ]
  const checked = validateOrganizeItems({ items, tasks, relations: [], now: 1, goals: ['O 在清单里'] })
  assert.equal(checked.items.filter((item) => item.status === 'pending').length, 2)
  assert.ok(checked.items.some((item) => item.status === 'dropped' && /不在本轮的 O 清单/.test(item.reason)))
})

check('合并度：只覆盖 1 条任务的 O 被丢掉（那是任务标题复述）', () => {
  const tasks = ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id }))
  const items = [
    { kind: 'okr', from: 'a', objective: 'O 共用', keyResult: '覆盖率 100%', evidence: 'e' },
    { kind: 'okr', from: 'b', objective: 'O 共用', keyResult: '通过率 100%', evidence: 'e' },
    { kind: 'okr', from: 'c', objective: 'O 独占', keyResult: '延迟 ≤ 200 ms', evidence: 'e' },
  ]
  const checked = validateOrganizeItems({ items, tasks, relations: [], now: 1 })
  assert.equal(checked.items.filter((item) => item.status === 'pending').length, 2)
  assert.ok(checked.items.some((item) => item.status === 'dropped' && /只覆盖 1 条任务/.test(item.reason)))
})

check('合并度：O 总数超过上限时，保留覆盖任务多的那组', () => {
  /* 12 条任务、6 个 O（每个覆盖 2 条）：上限 max(2, ceil(sqrt(12))) = 4，应退掉 2 个 O。 */
  const tasks = Array.from({ length: 12 }, (_, i) => ({ id: 't' + i }))
  const items = tasks.map((task, i) => ({
    kind: 'okr', from: task.id,
    objective: 'O' + (i % 6),   /* 6 个 O，每个覆盖 2 条 */
    keyResult: '覆盖率 100%', evidence: 'e',
  }))
  const checked = validateOrganizeItems({ items, tasks, relations: [], now: 1 })
  const pending = checked.items.filter((item) => item.status === 'pending')
  const kept = new Set(pending.map((item) => item.objective))
  assert.equal(kept.size, maxObjectivesFor(12), '应该收敛到上限个数')
  assert.ok(checked.items.some((item) => item.status === 'dropped' && /O 数量上限/.test(item.reason)))
})

check('校验：改写轮允许覆盖已有 O/KR，并带上原值（合并 O 的必要条件）', () => {
  const tasks = [{ id: 'a', title: 'A', objective: 'O 旧的', keyResult: 'KR 旧的', done: true }]
  const items = [{ kind: 'okr', from: 'a', objective: 'O 合并后', keyResult: '两个 O 合并后覆盖率 100%', evidence: '用户要求合并' }]
  /* 补空轮：不碰已有的（默认口径不变） */
  const additive = validateOrganizeItems({ items, tasks, relations: [], now: 1 })
  assert.equal(additive.items[0].status, 'dropped')
  assert.match(additive.items[0].reason, /已经有 O\/KR/)
  /* 改写轮：保留，并记下改之前是什么（已完成任务同样可以改） */
  const rewrite = validateOrganizeItems({ items, tasks, relations: [], now: 1, okrRewrite: true })
  assert.equal(rewrite.items[0].status, 'pending')
  assert.equal(rewrite.items[0].objective, 'O 合并后')
  assert.deepEqual(rewrite.items[0].beforeOkr, { objective: 'O 旧的', keyResult: 'KR 旧的' })
  /* 视图层要把它带给面板，并且标注这是覆盖 */
  const batch = makeOrganizeBatch({ at: 1, scope: { kind: 'all', id: '' }, items: rewrite.items })
  assert.deepEqual(batch.items[0].beforeOkr, { objective: 'O 旧的', keyResult: 'KR 旧的' })
  const projected = projectOrganize(batch, tasks)
  assert.deepEqual(projected.items[0].beforeOkr, { objective: 'O 旧的', keyResult: 'KR 旧的' })
  assert.match(projected.items[0].impact.note, /覆盖/)
  /* 补空轮写进去的条目不标「原 O」 */
  const fresh = validateOrganizeItems({
    items: [{ kind: 'okr', from: 'b', objective: 'O1', keyResult: 'KR1', evidence: 'e' }],
    tasks: [{ id: 'b', title: 'B' }],
    relations: [],
    now: 1,
    okrRewrite: true,
  })
  assert.equal(fresh.items[0].beforeOkr, undefined)
  assert.match(projectOrganize(makeOrganizeBatch({ at: 1, scope: {}, items: fresh.items }), []).items[0].impact.note, /写入/)
})

check('校验：改写轮的 O/KR 上限够盖住一个项目（不是补空轮的 12 条）', () => {
  const tasks = Array.from({ length: 40 }, (_, i) => ({ id: 't' + i, objective: 'O' + i, keyResult: 'KR' + i }))
  const items = tasks.map((task) => ({ kind: 'okr', from: task.id, objective: 'O 合并', keyResult: '覆盖率 100%', evidence: '合并' }))
  const rewrite = validateOrganizeItems({ items, tasks, relations: [], now: 1, okrRewrite: true })
  assert.equal(rewrite.items.filter((item) => item.status === 'pending').length, 40)
  const additive = validateOrganizeItems({ items, tasks, relations: [], now: 1 })
  assert.equal(additive.items.filter((item) => item.status === 'pending').length, 0)
})

check('批次与面板视图：objective / keyResult 一路带下去', () => {
  const tasks = [{ id: 'a', title: 'A' }]
  const checked = validateOrganizeItems({
    items: [{ kind: 'okr', from: 'a', objective: 'O1', keyResult: 'KR1', confidence: 0.9, evidence: 'e' }],
    tasks,
    relations: [],
    now: 1,
  })
  const batch = makeOrganizeBatch({ at: 1, scope: { kind: 'all', id: '' }, items: checked.items })
  assert.equal(batch.items[0].type, 'okr')
  assert.equal(batch.items[0].objective, 'O1')
  assert.equal(batch.items[0].keyResult, 'KR1')
  const projected = projectOrganize(batch, tasks)
  assert.equal(projected.items[0].objective, 'O1')
  assert.equal(projected.items[0].keyResult, 'KR1')
  assert.match(projected.items[0].impact.note, /O\/KR/)
})

/* ---- 宿主侧接线（源码级守卫）：提示词要求 okr、批次计数、接受/撤销都分流 ---- */

check('底部对话框的要求：只进这一轮的提示词，并随批次记下来', () => {
  const host = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  /* 提示词里要真的有 hint 段，而且要包在分隔符里（避免用户输入被当成任务数据的一部分） */
  assert.match(host, /用户对这一轮整理补充的要求/, '会话提示词缺少「这一轮的要求」段')
  assert.match(host, /'<<<', hint, '>>>'/, '用户输入必须包在 <<< >>> 里，和任务数据分开')
  /* 后台模型回退路径也要带同样的要求，否则两条路行为不一致 */
  assert.match(host, /askModelForInsight\([\s\S]{0,260}directive/, '后台模型回退路径没带这一轮的要求（directive）')
  /* 只作用于这一轮：不能写进 ORGANIZE_SYSTEM 常量 */
  const pure = readFileSync(new URL('../organizeSuggestions.js', import.meta.url), 'utf8')
  const systemConst = pure.slice(pure.indexOf('export const ORGANIZE_SYSTEM'), pure.indexOf("].join('\\n')"))
  assert.equal(systemConst.includes('hint'), false, '全局提示词里不该混进用户 hint')
})

check('关注点（mode）：只认白名单，未知值退成 all，并随批次落下来', () => {
  const base = { at: 1, scope: { kind: 'all', id: '' }, items: [] }
  assert.equal(makeOrganizeBatch({ ...base, mode: 'okr' }).mode, 'okr')
  assert.equal(makeOrganizeBatch({ ...base, mode: 'relation' }).mode, 'relation')
  assert.equal(makeOrganizeBatch({ ...base, mode: 'rm -rf /' }).mode, 'all', '未知 mode 必须退成 all')
  assert.equal(makeOrganizeBatch(base).mode, 'all')
  assert.equal(projectOrganize(makeOrganizeBatch({ ...base, mode: 'okr' }), []).mode, 'okr')
  /* 服务端把 mode 翻成一句要求，且是白名单映射（客户端不能靠 mode 注入任意指令） */
  const host = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(host, /MODE_DIRECTIVE/, 'index.js 里应有 mode → 要求的白名单映射')
  assert.match(host, /hasOwnProperty\.call\(MODE_DIRECTIVE/, 'mode 必须按白名单校验')
  /* 批次里只存用户原话，指令不写进 hint（组头要读得懂） */
  assert.match(host, /directive = \[MODE_DIRECTIVE\[mode\], hint\]/, '指令与用户原话应分开合成')
})

check('批次携带 hint：makeOrganizeBatch 透传、projectOrganize 带出去', () => {
  const batch = makeOrganizeBatch({ at: 1, scope: { kind: 'all', id: '' }, hint: '  KR 写得更可验收  ', items: [] })
  assert.equal(batch.hint, 'KR 写得更可验收', 'hint 要去掉首尾空白')
  const projected = projectOrganize(batch, [])
  assert.equal(projected.hint, 'KR 写得更可验收')
  /* 没给就是空串（默认口径），不是 undefined */
  assert.equal(makeOrganizeBatch({ at: 1, scope: { kind: 'all', id: '' }, items: [] }).hint, '')
})

check('宿主：整理会话的提示词与批次都带 okr，接受/撤销按 kind 分流', () => {
  const host = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  /* 会话提示词必须要求模型产出 okr，否则它永远不会给 */
  assert.match(host, /"okr":\[\{"id":"任务id"/, '会话提示词的 JSON schema 里缺少 okr')
  /* 解析结果要转成 okr 建议条目 */
  assert.match(host, /parsed\.okr/, '没有读取 parsed.okr')
  /* 统计进批次 model，便于排查「为什么这轮没有 O/KR」 */
  assert.match(host, /okr: checked\.items\.filter/, '批次 model 里缺少 okr 计数')
  /* 接受：O/KR 走 applyOkrLabels，而且必须**一次批量**（逐条会为同一清单反复 ensure，
     最终一致的字段列表会让它重复创建同名 O/KR，之后按名字写入就被拒）。 */
  const acceptRegion = host.slice(host.indexOf('async function acceptOrganizeItems'), host.indexOf('async function undoOrganizeItems'))
  assert.ok(acceptRegion.includes('applyOkrLabels('), '接受分支没有接 applyOkrLabels')
  assert.ok(/okrItems\.map\(/.test(acceptRegion), 'O/KR 应该批量一次应用（okrItems.map 传进 applyOkrLabels）')
  assert.ok(!/for \(const item of okrItems\)[\s\S]{0,200}await applyOkrLabels/.test(acceptRegion), '不要在 okr 循环里逐条 await applyOkrLabels')
  assert.match(host, /beforeOkr/, '接受时没有记录写之前的 O/KR，撤销就无法还原')
  /* 改写轮：用户说了要求（或选了「只调 O/KR」）→ 校验器要放行「覆盖已有 O/KR」，
     否则合并 O 的建议会被整批丢掉（用户实测 19 条全丢在这条上）。 */
  assert.match(host, /const okrRewrite = Boolean\(hint\)/, '没有按「用户这一轮说了要求」判定改写轮')
  assert.match(host, /okrRewrite,/, '校验器没有拿到 okrRewrite，覆盖型 O/KR 建议会被丢')
  assert.match(host, /goals: okrGoals/, '校验器没有拿到本轮 O 清单，碎 O 拦不住')
  assert.match(host, /budget: okrRewrite \? REWRITE_BUDGET : DEFAULT_BUDGET/, '改写轮没有放宽取材预算，整片合并会只看到一部分任务')
  /* 兜底 OKR 规划器必须保持「只补空」：它的契约是「每个任务都要归组」，
     放它去改写就是无差别覆盖所有任务的 O/KR。 */
  assert.match(host, /const unlabeled = views\.filter/, '兜底规划器不该被改成整片改写')
  assert.ok(!/suggestOkrLabels\([^)]*allowRewrite/.test(host), 'OKR 兜底不该拿到改写许可')
})

check('项目名称是唯一身份：跨工作区同名串联，不同名同工作区不串联', () => {
  const tasks = [
    { id: 'a', project: 'Demo', workspaceKey: 'old', expectedAt: 100 },
    { id: 'b', project: 'Demo', workspaceKey: 'new', expectedAt: 200 },
    { id: 'c', project: 'DSH', workspaceKey: 'new', expectedAt: 300 },
  ]
  const result = buildTemporalSuggestions({ tasks, relations: [] })
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].from, 'a')
  assert.equal(result.items[0].to, 'b')
})

check('显式未归属项目不从工作区兜底生成时间链或相邻关系', () => {
  const tasks = [
    { id: 'a', project: '', workspaceKey: 'ws', expectedAt: 100, createdAt: 100 },
    { id: 'b', project: '', workspaceKey: 'ws', expectedAt: 200, createdAt: 200 },
  ]
  assert.equal(buildTemporalSuggestions({ tasks, relations: [] }).items.length, 0)
  assert.equal(buildHeuristicRelations({ tasks, relations: [] }).items.length, 0)
})

console.log(`\norganizeSuggestions.js: ${passed} passed, ${failures.length} failed`)
if (failures.length) process.exit(1)
console.log('ORGANIZE_SUGGESTIONS_OK')
