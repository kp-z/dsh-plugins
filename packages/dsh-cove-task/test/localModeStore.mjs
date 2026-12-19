#!/usr/bin/env node
/**
 * 本地任务的数据层契约：id、形状、读盘合并、落盘拆分。
 *
 * 这里只测纯函数（不启动插件、不碰 DSH_HOME）：
 *   1. 本地 id 必须一眼可辨（local- 前缀），不能长得像飞书 guid；
 *   2. 本地任务没有编号，标题里也就不该冒出 T0；
 *   3. 老状态文件没有 origin → 按飞书任务；本地 id 出现在 tasks 里 → 以本地为准；
 *   4. 落盘拆分幂等，且会把 origin 补全（内存对象只有一份）。
 * Run: node packages/dsh-cove-task/test/localModeStore.mjs
 */
import assert from 'node:assert/strict'
import {
  LOCAL_ID_PREFIX,
  remapTaskId,
  isLocalTask,
  isLocalTaskId,
  makeLocalTask,
  mergeForLoad,
  migrateTaskLifecycle,
  newLocalTaskId,
  splitForPersist,
} from '../localTasks.js'

let failed = 0
function check(name, fn) {
  try {
    fn()
    console.log('  ok  ' + name)
  } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log(String((error && error.stack) || error).split('\n').slice(0, 5).map((line) => '       ' + line).join('\n'))
  }
}

check('id：local- 前缀、两次生成不重复、可被识别', () => {
  const a = newLocalTaskId()
  const b = newLocalTaskId()
  assert.ok(a.startsWith(LOCAL_ID_PREFIX))
  assert.ok(a.length > LOCAL_ID_PREFIX.length + 4)
  assert.notEqual(a, b)
  assert.equal(isLocalTaskId(a), true)
  assert.equal(isLocalTaskId('7539d6a1-c6c1-4d75-9c53-1f5d0b3e0c11'), false)
  assert.equal(isLocalTaskId(''), false)
  assert.equal(isLocalTaskId(null), false)
})

check('isLocalTask：origin 优先，id 前缀兜底，坏值不抛', () => {
  assert.equal(isLocalTask({ id: 'local-abc' }), true)
  assert.equal(isLocalTask({ id: 'guid', origin: 'local' }), true)
  assert.equal(isLocalTask({ id: 'guid', origin: 'feishu' }), false)
  assert.equal(isLocalTask({ id: 'guid' }), false)
  assert.equal(isLocalTask(null), false)
  assert.equal(isLocalTask('local-abc'), false)
})

check('makeLocalTask：形状对齐面板、无编号、无清单', () => {
  const task = makeLocalTask({ title: '修登录', priority: 'P1', workspace: 'DSH', now: 1000 })
  assert.equal(task.origin, 'local')
  assert.equal(task.no, 0)
  assert.equal(task.feishuTaskId, '')
  assert.equal(task.tasklistGuid, '')
  assert.equal(task.title, '修登录')
  assert.equal(task.description, '')
  assert.equal(Object.hasOwn(task, 'done'), false, '新建任务不再写旧 done 字段')
  assert.equal(task.status, 'todo')
  assert.equal(task.priority, 'P1')
  assert.equal(task.meta.workspace, 'DSH')
  assert.equal(task.meta.source, 'local')
  assert.deepEqual(task.members, [])
  assert.deepEqual(task.customFields, [])
  assert.deepEqual(task.docs, [])
  assert.equal(task.createdAt, 1000)
  assert.equal(task.localUpdatedAt, 1000)
  assert.equal(task.sessionId, null)
  assert.equal(task.started, false)
})

check('migrateTaskLifecycle：旧 done/suspended/挂起表收敛为 status，幂等', () => {
  const legacy = migrateTaskLifecycle({ id: 'g1', done: true, completedAt: 123 }, null)
  assert.equal(legacy.changed, true)
  assert.equal(legacy.task.status, 'completed')
  assert.equal(legacy.task.completedAt, 123)
  assert.equal(Object.hasOwn(legacy.task, 'done'), false)
  const suspended = migrateTaskLifecycle({ id: 'g2', suspended: true }, { active: true, reason: '等确认', at: 99 })
  assert.equal(suspended.task.status, 'suspended')
  assert.deepEqual(suspended.task.suspension, { active: true, reason: '等确认', at: 99, resumedAt: 0 })
  assert.equal(Object.hasOwn(suspended.task, 'suspended'), false)
  const deprecated = migrateTaskLifecycle({ id: 'g3', status: 'deprecated', done: true }, null)
  assert.equal(deprecated.task.status, 'deprecated')
  const again = migrateTaskLifecycle(legacy.task, null)
  assert.equal(again.changed, false)
})

check('makeLocalTask：从会话创建 = 已开工，startTs/startedAt 都记这一刻', () => {
  const task = makeLocalTask({ title: '会话任务', sessionId: 's-1', started: true, linkSource: 'current', now: 2000 })
  assert.equal(task.started, true)
  assert.equal(task.sessionId, 's-1')
  assert.equal(task.startedAt, 2000)
  assert.equal(task.startTs, 2000)
  assert.equal(task.linkSource, 'current')
})

check('makeLocalTask：截止时间同时写 dueTs/endTs 与展示文本', () => {
  const task = makeLocalTask({ title: '带截止', dueAt: 1700000000000, dueText: '2023-11-15', now: 1 })
  assert.equal(task.dueTs, 1700000000000)
  assert.equal(task.endTs, 1700000000000)
  assert.equal(task.due, '2023-11-15')
  assert.equal(task.end, '2023-11-15')
})

check('mergeForLoad：老任务补 origin=feishu，本地任务补 origin=local', () => {
  const merged = mergeForLoad([{ id: 'g1', title: '飞书' }], [{ id: 'local-a', title: '本地' }])
  assert.equal(merged.length, 2)
  assert.equal(merged[0].origin, 'feishu')
  assert.equal(merged[1].origin, 'local')
})

check('mergeForLoad：本地 id 混进 tasks 时以本地为准，不重复', () => {
  const merged = mergeForLoad(
    [{ id: 'local-a', title: '脏数据' }, { id: 'g1', title: '飞书' }],
    [{ id: 'local-a', title: '本地' }],
  )
  assert.equal(merged.filter((row) => row.id === 'local-a').length, 1)
  assert.equal(merged.find((row) => row.id === 'local-a').title, '本地')
  assert.equal(merged.find((row) => row.id === 'g1').title, '飞书')
})

check('mergeForLoad：重复 id / 坏行不重复、不抛', () => {
  const merged = mergeForLoad(
    [{ id: 'g1' }, { id: 'g1' }, null, {}, { id: '' }, 'x'],
    [{ id: 'local-a' }, { id: 'local-a' }, undefined],
  )
  assert.deepEqual(merged.map((row) => row.id), ['g1', 'local-a'])
})

check('splitForPersist：按 origin 分类，缺 origin 的按 id 前缀兜底', () => {
  const tasks = [
    { id: 'g1', origin: 'feishu' },
    { id: 'local-a', origin: 'local' },
    { id: 'local-b' },
    { id: 'g2' },
  ]
  const { synced, local } = splitForPersist(tasks)
  assert.deepEqual(synced.map((row) => row.id), ['g1', 'g2'])
  assert.deepEqual(local.map((row) => row.id), ['local-a', 'local-b'])
  /* 就地补 origin：内存里只有一份对象，后续 find/filter 不能再按缺省值猜。 */
  assert.equal(tasks[3].origin, 'feishu')
  assert.equal(tasks[2].origin, 'local')
})

check('splitForPersist → mergeForLoad 往返不丢、不增', () => {
  const tasks = [
    { id: 'g1', origin: 'feishu', title: 'a' },
    { id: 'local-a', origin: 'local', title: 'b' },
  ]
  const { synced, local } = splitForPersist(tasks)
  const round = mergeForLoad(synced, local)
  assert.deepEqual(round.map((row) => [row.id, row.origin]), [['g1', 'feishu'], ['local-a', 'local']])
})


check('remapTaskId：任务 id、关系、8 张表、整理建议一起搬', () => {
  const state = {
    tasks: [{ id: 'local-a', origin: 'local', title: 'A' }, { id: 'g2' }],
    relations: [
      { from: 'local-a', to: 'g2', kind: 'depends_on' },
      { from: 'g2', to: 'local-a', kind: 'derived_from' },
      { from: 'x', to: 'y', kind: 'temporal' },
    ],
    bindings: { 'local-a': { sessionId: 's1' }, other: { sessionId: 's2' } },
    suspensions: { 'local-a': { active: true } },
    workspaceLinks: { 'local-a': { id: 'w1' } },
    workspaceWrites: { 'local-a': { pending: true } },
    relationSync: { 'local-a': { pending: true } },
    schedules: { 'local-a': { spec: {} } },
    delayAttributions: { 'local-a': { reason: 'x' } },
    delayAttempts: { 'local-a': { at: 1 } },
    organizeSuggestions: { b1: { items: [{ id: 'i1', from: 'local-a', to: 'g2' }, { id: 'i2', taskId: 'local-a' }] } },
  }
  assert.equal(remapTaskId(state, 'local-a', 'g-new'), true)
  assert.equal(state.tasks[0].id, 'g-new')
  assert.equal(state.tasks[0].origin, 'local')
  assert.deepEqual(state.relations.map((e) => [e.from, e.to]), [['g-new', 'g2'], ['g2', 'g-new'], ['x', 'y']])
  for (const table of ['bindings', 'suspensions', 'workspaceLinks', 'workspaceWrites', 'relationSync', 'schedules', 'delayAttributions', 'delayAttempts']) {
    assert.equal(state[table]['local-a'], undefined, table + ' 还留着旧 key')
    assert.ok(state[table]['g-new'], table + ' 没搬过去')
  }
  assert.equal(state.bindings.other.sessionId, 's2', '别的 key 不能被误删')
  assert.deepEqual(state.organizeSuggestions.b1.items, [{ id: 'i1', from: 'g-new', to: 'g2' }, { id: 'i2', taskId: 'g-new' }])
})

check('remapTaskId：新 id 被占用 / 任务不存在 → false 且不改 state', () => {
  const occupied = { tasks: [{ id: 'local-a' }, { id: 'g-exists' }], relations: [] }
  assert.equal(remapTaskId(occupied, 'local-a', 'g-exists'), false)
  assert.equal(occupied.tasks[0].id, 'local-a')
  assert.equal(remapTaskId(occupied, 'missing', 'g-new'), false)
  assert.equal(remapTaskId(occupied, 'local-a', 'local-a'), false)
  assert.equal(remapTaskId(null, 'a', 'b'), false)
})

if (failed) {
  console.log('\nLOCAL_MODE_STORE_FAILED: ' + failed)
  process.exit(1)
}
console.log('\nLOCAL_MODE_STORE_OK')
