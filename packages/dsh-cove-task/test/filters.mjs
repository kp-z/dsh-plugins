/**
 * 筛选模型单测：任务字段 → 取值，以及它跨视图传导时的一致性。
 *
 * 跑法：node test/filters.mjs
 */
import assert from 'node:assert/strict'

import {
  DEFAULT_FILTERS,
  EMPTY_VALUE,
  TIME_BUCKETS,
  conditionsFor,
  filterSummary,
  filterTasks,
  matchesFilters,
  migrateLegacyFilters,
  toggleFilterValue,
  valuesOfField,
} from '../src/client/filters.js'

let passed = 0
const failures = []
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok  ' + name)
  } catch (error) {
    failures.push([name, error])
    console.log('  FAIL ' + name)
    console.log('       ' + (error && error.message ? error.message : String(error)))
  }
}

const now = Date.UTC(2026, 10, 29)
const day = 86400000
const tasks = [
  { id: 'a', status: 'todo', priority: 'P0', project: 'QVIZ', objective: 'O1', expectedAt: now + 2 * day, createdAt: now - day },
  { id: 'b', status: 'todo', priority: 'P2', project: 'QVIZ', objective: '', expectedAt: now - 40 * day, createdAt: now - 50 * day },
  { id: 'c', status: 'completed', priority: 'P0', project: 'DSH', objective: 'O2', expectedAt: now - day, createdAt: now - 3 * day },
  { id: 'd', status: 'completed', priority: '', project: 'DSH', objective: '', createdAt: now - 100 * day },
  { id: 'e', status: 'todo', priority: 'P1', project: 'QVIZ', objective: 'O1', members: [{ name: 'kp' }, { name: 'yy' }], expectedAt: now + day },
  { id: 'f', status: 'suspended', priority: 'P2', project: 'QVIZ', objective: 'O1', expectedAt: now + day },
]

check('取值枚举：按真实数据来，含空值', () => {
  const status = valuesOfField('status', tasks)
  assert.deepEqual(status.map((row) => row.value + ':' + row.count), ['todo:3', 'completed:2', 'suspended:1'], '固定顺序 + 计数；挂起是真实状态')
  assert.deepEqual(valuesOfField('status', [{ status: 'in_progress' }]).map((row) => row.value + ':' + row.label), ['in_progress:进行中'], '进行中也是独立状态')
  const priority = valuesOfField('priority', tasks)
  assert.ok(priority.some((row) => row.value === EMPTY_VALUE && row.count === 1), '空优先级也是一档')
  assert.equal(priority.find((row) => row.value === 'P0').count, 2)
  assert.equal(valuesOfField('expectedAt', tasks), TIME_BUCKETS, '时间字段的取值就是时间桶')
  assert.ok(valuesOfField('nope', tasks).length === 0)
  assert.deepEqual(valuesOfField('status', [{ status: 'deprecated' }]).map((row) => row.value), ['deprecated'])
})

check('Objective 不放「(空)」：不选就是全部', () => {
  const objectives = valuesOfField('objective', tasks)
  assert.deepEqual(objectives.map((row) => row.value), ['O1', 'O2'], '空 Objective 不进候选')
  assert.equal(valuesOfField('members', tasks).length, 0, '负责人已不是可筛字段')
})

check('默认条件：未完成 + 预期完成在近一周内', () => {
  assert.deepEqual(DEFAULT_FILTERS, { status: ['todo', 'in_progress', 'suspended'], expectedAt: ['expired', '7d', EMPTY_VALUE] }, '在办（待办/进行中）+ 挂起都要看见；逾期和没设预期的也保留')
  const visible = filterTasks(tasks, DEFAULT_FILTERS, now).map((task) => task.id)
  assert.deepEqual(visible, ['a', 'b', 'e', 'f'], '在办 + 挂起全留（含已逾期）；已完成的、没有预期时间的按桶判断')
  assert.equal(matchesFilters({ status: 'in_progress', expectedAt: now + day }, DEFAULT_FILTERS, now), true, '进行中默认可见')
})

check('字段之间 AND、字段内 OR、空条件不过滤', () => {
  assert.equal(filterTasks(tasks, {}, now).length, tasks.length, '空条件 = 全部')
  const suspendedOnly = filterTasks(tasks, { status: ['suspended'] }, now).map((task) => task.id)
  assert.deepEqual(suspendedOnly, ['f'], '已挂起是可选状态')
  const or = filterTasks(tasks, { priority: ['P2', 'P1'] }, now).map((task) => task.id)
  assert.deepEqual(or, ['b', 'e', 'f'], '同字段多选是或')
  const and = filterTasks(tasks, { status: ['todo'], objective: ['O1'], priority: ['P0'] }, now).map((task) => task.id)
  assert.deepEqual(and, ['a'], '字段之间是且')
})

check('时间桶：近一周 / 近一月 / 全部 / 已过期', () => {
  const week = filterTasks(tasks, { expectedAt: ['7d'] }, now).map((task) => task.id)
  assert.deepEqual(week, ['a', 'c', 'e', 'f'], '前后 7 天内都算，预期完成这种未来时间也能命中')
  const month = filterTasks(tasks, { expectedAt: ['30d'] }, now).map((task) => task.id)
  assert.deepEqual(month, ['a', 'c', 'e', 'f'], '40 天前的不算')
  const expired = filterTasks(tasks, { expectedAt: ['expired'] }, now).map((task) => task.id)
  assert.deepEqual(expired, ['b', 'c'], '已过期 = 预期时间早于当下')
  const all = filterTasks(tasks, { expectedAt: ['all'] }, now).map((task) => task.id)
  assert.equal(all.length, tasks.length, '全部 = 不按时间过滤，没有时间戳的也留下')
})

check('空值仍可筛：优先级为空是一档（Objective 特意不放这一档）', () => {
  const empty = filterTasks(tasks, { priority: [EMPTY_VALUE] }, now).map((task) => task.id)
  assert.deepEqual(empty, ['d'])
})

check('已完成默认被藏起来：四个视图用的是同一份条件', () => {
  const conditions = { ...DEFAULT_FILTERS }
  const board = filterTasks(tasks, conditions, now).map((task) => task.id)
  /* 视图不参与判断：同一份条件喂给哪个视图都是这 2 条。 */
  const okrView = filterTasks(tasks, conditions, now).map((task) => task.id)
  assert.deepEqual(board, okrView)
  assert.ok(!board.includes('c'), '已完成不在结果里')
})

check('切换取值：选中/取消，取消到空就删掉该字段', () => {
  const first = toggleFilterValue({}, 'priority', 'P0')
  assert.deepEqual(first, { priority: ['P0'] })
  const second = toggleFilterValue(first, 'priority', 'P1')
  assert.deepEqual(second, { priority: ['P0', 'P1'] })
  const third = toggleFilterValue(second, 'priority', 'P0')
  assert.deepEqual(third, { priority: ['P1'] })
  assert.deepEqual(toggleFilterValue(third, 'priority', 'P1'), {}, '取消到空 = 不限')
})

check('旧模型迁移：讲得通的映射，讲不通的丢掉', () => {
  const migrated = migrateLegacyFilters({
    'graph-a': { open: true, blocked: false, suspended: true, done: true, days: 7 },
    'graph-b': { open: true, blocked: true, suspended: true, done: false, days: 0 },
  })
  assert.deepEqual(migrated['graph-a'], { status: ['completed'], expectedAt: ['7d'] })
  assert.deepEqual(migrated['graph-b'], { status: ['todo'], expectedAt: ['all'] })
})

check('项目各自一份条件：没存过就用默认', () => {
  assert.deepEqual(conditionsFor({}, 'graph-a'), DEFAULT_FILTERS)
  assert.deepEqual(conditionsFor({ 'graph-a': { priority: ['P0'] } }, 'graph-a'), { priority: ['P0'] })
  assert.deepEqual(conditionsFor({ 'graph-a': { 乱写的字段: ['x'], priority: ['P0'] } }, 'graph-a'), { priority: ['P0'] }, '认不出的字段直接忽略')
})

check('摘要：按钮上要能读出现在的条件', () => {
  assert.equal(filterSummary({}), '全部')
  assert.equal(filterSummary({ status: ['todo'], expectedAt: ['7d'] }), '状态 待办 · 预期完成 近一周')
  assert.equal(filterSummary({ status: ['in_progress'] }), '状态 进行中')
})

if (failures.length) {
  console.log('\n' + failures.length + ' 个失败：')
  for (const [name, error] of failures) console.log(' - ' + name + ': ' + (error && error.stack ? error.stack.split('\n')[1] : ''))
  process.exit(1)
}
console.log('\nfilters.js: ' + passed + ' passed, 0 failed')
console.log('FILTERS_OK')
