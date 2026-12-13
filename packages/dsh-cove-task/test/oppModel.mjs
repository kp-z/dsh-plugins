import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createGraphFlowFeature } from '../src/client/GraphFlow.js'
import * as overviewModel from '../src/overview/model.js'
import { autoCollapsed, buildOpp, buildPlanRows, buildProgressRows, mergeEmptyOkr, mergeOppStats, mergeOppStructure, oppStatus, parseOppDate } from '../src/client/oppModel.js'

let passed = 0
const check = (name, fn) => { try { fn(); passed++; console.log('  ok  ' + name) } catch (error) { console.error('  FAIL ' + name); throw error } }

check('状态映射：done / blocked / suspended / running / todo', () => {
  assert.equal(oppStatus({ done: true }), 'done')
  assert.equal(oppStatus({ state: 'blocked' }, {}), 'blocked')
  assert.equal(oppStatus({ state: 'suspended' }, {}), 'suspended')
  assert.equal(oppStatus({ state: 'open' }, { running: true }), 'in-progress')
  assert.equal(oppStatus({ state: 'open' }, {}), 'todo')
})

check('日期：YYYY-MM-DD / 毫秒都解析', () => {
  assert.ok(parseOppDate('2026-11-17') > 0)
  assert.ok(parseOppDate('2026-11-17 10:30') > 0)
  assert.ok(parseOppDate(1794929689993) > 0)
  assert.equal(parseOppDate(''), null)
})

check('投影：Objective 只认真实字段，不拿工作区名冒充；listName → Key Result', () => {
  /* 三个任务都**没填** objective，但分属两个工作区。旧实现会拿 workspaceTitle 兜底，
     于是「项目A / 项目B」变成两个假 Objective —— 名字看着像目标，其实是目录名。
     现在必须并进同一组，且组名明确说明未归入。 */
  const nodes = [
    { id: 'a', state: 'open', done: true, priority: 'P1', no: 1, workspaceTitle: '项目A' },
    { id: 'b', state: 'open', done: false, priority: 'P2', no: 2, workspaceTitle: '项目A' },
    { id: 'c', state: 'blocked', priority: 'P0', no: 3, workspaceTitle: '项目B' },
  ]
  const tasks = {
    a: { done: true, listName: '清单1', workspaceTitle: '项目A', start: '2026-11-01', expectedAt: 1795000000000 },
    b: { done: false, listName: '清单1', workspaceTitle: '项目A', start: '2026-11-02', expectedAt: 1795100000000 },
    c: { done: false, listName: '清单2', workspaceTitle: '项目B', start: '2026-11-03' },
  }
  const model = buildOpp(nodes, tasks)
  assert.equal(model.objectives.length, 1, '不能按工作区拆成多个假 Objective')
  const a = model.objectives.find((o) => o.title === '未归入 Objective')
  assert.ok(a, '没有真实 O 的统一归入「未归入 Objective」')
  assert.deepEqual(a.krs.map((kr) => kr.title).sort(), ['清单1', '清单2'], 'KR 仍按 listName 分组')
  const kr1 = a.krs.find((kr) => kr.title === '清单1')
  assert.equal(kr1.done, 1)
  assert.equal(kr1.total, 2)
  assert.equal(kr1.progress, 50)
  assert.equal(model.stats.total, 3)
  assert.equal(model.stats.done, 1)
  assert.equal(model.stats.progress, 33)
  assert.equal(model.stats.blocked, 1)
})

check('O/KR 字段优先于 workspace/listName', () => {
  const model = buildOpp([
    { id: 'a', state: 'open', priority: 'P1', no: 1, workspaceTitle: '项目A' },
    { id: 'b', state: 'open', priority: 'P2', no: 2, workspaceTitle: '项目A' },
  ], {
    a: { listName: '旧清单', workspaceTitle: '项目A', objective: 'O1 让看板可读', keyResult: 'KR1 画布稳定' },
    b: { listName: '旧清单', workspaceTitle: '项目A', objective: 'O1 让看板可读', keyResult: 'KR2 OPP 有信息量' },
  })
  assert.equal(model.objectives.length, 1)
  assert.equal(model.objectives[0].title, 'O1 让看板可读')
  assert.equal(model.objectives[0].krs.length, 2)
  assert.deepEqual(model.objectives[0].krs.map((kr) => kr.title).sort(), ['KR1 画布稳定', 'KR2 OPP 有信息量'])
})

check('排序：P0 在 P3 前，空数据不抛', () => {
  const model = buildOpp([
    { id: 'x', state: 'open', priority: 'P3', no: 9 },
    { id: 'y', state: 'open', priority: 'P0', no: 1 },
  ], { x: { listName: 'L' }, y: { listName: 'L' } })
  assert.equal(model.tasks[0].id, 'y')
  assert.deepEqual(buildOpp([], {}).stats.total, 0)
})

check('空 O/KR：保留定义，聚合进度仍按全量任务', () => {
  const tasks = {
    /* O1 必须是**真实 objective 字段**：workspaceTitle 不再冒充 Objective。 */
    a: { done: true, listName: 'KR1', objective: 'O1' },
    b: { done: false, listName: 'KR2', objective: 'O1' },
  }
  const full = mergeEmptyOkr(buildOpp([{ id: 'a', state: 'done' }, { id: 'b', state: 'open' }], tasks), {
    objectives: ['Empty O'],
    keyResults: [{ objective: 'Empty O', title: 'Empty KR' }],
  })
  const filtered = mergeEmptyOkr(buildOpp([{ id: 'b', state: 'open' }], tasks), {
    objectives: ['Empty O'],
    keyResults: [{ objective: 'Empty O', title: 'Empty KR' }],
  })
  const merged = mergeOppStats(filtered, full)
  const o1 = merged.objectives.find((obj) => obj.title === 'O1')
  assert.equal(o1.total, 2)
  assert.equal(o1.progress, 50)
  assert.equal(o1.tasks.length, 1)
  assert.ok(merged.objectives.find((obj) => obj.title === 'Empty O'))
  const structured = mergeOppStructure(merged, full)
  assert.equal(structured.objectives.find((obj) => obj.title === 'O1').krs.length, 2)
  assert.equal(structured.objectives.find((obj) => obj.title === 'O1').krs.find((kr) => kr.title === 'KR1').tasks.length, 0)
  assert.equal(structured.objectives.find((obj) => obj.title === 'O1').krs.find((kr) => kr.title === 'KR2').tasks.length, 1)
})

check('buildPlanRows：只按真实 KR 分组，没填 KR 的全部并进同一组', () => {
  const model = buildOpp(
    [
      { id: 'a', state: 'open', no: 1 },
      { id: 'b', state: 'open', no: 2 },
      { id: 'c', state: 'open', no: 3 },
      { id: 'd', state: 'open', no: 4 },
    ],
    {
      /* a / b 没有 KR，但分属不同工作区与清单 —— 旧实现会因此拆成两行假 KR */
      a: { workspaceTitle: '项目A', listName: '清单1' },
      b: { workspaceTitle: '项目B', listName: '清单2' },
      /* c / d 有真实 KR */
      c: { workspaceTitle: '项目A', listName: '清单1', objective: 'O1', keyResult: 'KR1' },
      d: { workspaceTitle: '项目A', listName: '清单1', objective: 'O1', keyResult: 'KR1', done: true },
    },
  )
  const rows = buildPlanRows(model.tasks)
  assert.equal(rows.length, 2, '应该只有「真实 KR1」和「未填 KR」两组')
  const blank = rows.find((row) => row.title === '')
  assert.ok(blank, '没填 KR 的组 title 必须是空串，不能填硬编码')
  assert.equal(blank.tasks.length, 2, 'a / b 必须并进同一组（哪怕工作区/清单不同）')
  assert.equal(blank.objective, '', '组内 Objective 不一致时不能编造')
  const kr1 = rows.find((row) => row.title === 'KR1')
  assert.equal(kr1.objective, 'O1')
  assert.equal(kr1.total, 2)
  assert.equal(kr1.done, 1)
  assert.equal(kr1.progress, 50)
})

check('buildPlanRows：任务自带 demote 的假 KR 不会进入 Plan', () => {
  /* 模型里的 keyResult 是兜底过的值；Plan 只认 keyResultRaw */
  const model = buildOpp([{ id: 'a', state: 'open' }], { a: { workspaceTitle: '项目A', listName: '主线任务 · Main Quest' } })
  assert.equal(model.tasks[0].keyResult, '主线任务 · Main Quest', '模型仍保留兜底（OKR 视图用）')
  assert.equal(model.tasks[0].keyResultRaw, '', 'raw 字段必须是空的')
  const rows = buildPlanRows(model.tasks)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].title, '', '不能把清单名当 KR 显示')
})

check('buildPlanRows：组内共享同一个真实 Objective 时才显示它', () => {
  const tasks = [
    { id: 'a', status: 'open', objectiveRaw: 'O1', keyResultRaw: '' },
    { id: 'b', status: 'done', objectiveRaw: 'O1', keyResultRaw: '' },
  ]
  const rows = buildPlanRows(tasks)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].objective, 'O1')
  assert.equal(rows[0].done, 1)
  assert.equal(rows[0].progress, 50)
})

check('状态：规范 status 与旧快照一致，deprecated 不进入待办或阻塞指标', () => {
  assert.equal(oppStatus({}, { sessionId: 's1' }), 'in-progress', '有会话就是在做')
  assert.equal(oppStatus({}, { sessionId: 's1', running: true }), 'in-progress')
  assert.equal(oppStatus({}, { sessionId: '' }), 'todo')
  assert.equal(oppStatus({}, { status: 'completed' }), 'done', '规范完成态映射到既有 done 语义')
  assert.equal(oppStatus({}, { done: true }), 'done', '旧 done 快照仍兼容')
  assert.equal(oppStatus({}, { status: 'completed', done: false }), 'done')
  assert.equal(oppStatus({}, { status: 'in_progress' }), 'in-progress')
  assert.equal(oppStatus({}, { status: 'suspended' }), 'suspended')
  assert.equal(oppStatus({}, { suspended: true }), 'suspended', '旧挂起快照仍兼容')
  assert.equal(oppStatus({ state: 'blocked' }, { sessionId: 's1' }), 'blocked', '阻塞优先于进行中')
  assert.equal(oppStatus({ state: 'suspended' }, { sessionId: 's1' }), 'suspended', '挂起优先于进行中')
  assert.equal(oppStatus({ state: 'blocked' }, { status: 'deprecated', blocked: true }), 'deprecated')

  const model = buildOpp([
    { id: 'completed' }, { id: 'legacyDone' }, { id: 'deprecated' }, { id: 'blocked' },
  ], {
    completed: { status: 'completed', objective: 'O', keyResult: 'KR' },
    legacyDone: { done: true, objective: 'O', keyResult: 'KR' },
    deprecated: { status: 'deprecated', blocked: true, objective: 'O', keyResult: 'KR' },
    blocked: { blocked: true, objective: 'O', keyResult: 'KR' },
  })
  assert.equal(model.stats.total, 3, 'deprecated 不进入待办进度分母')
  assert.equal(model.stats.done, 2)
  assert.equal(model.stats.blocked, 1, 'deprecated 不进入阻塞指标')
  assert.equal(model.stats.running, 0)
  assert.equal(model.stats.progress, 67)
  assert.equal(model.tasks.find((task) => task.id === 'deprecated').status, 'deprecated')
  assert.equal(model.objectives[0].total, 3)
  assert.equal(model.objectives[0].krs[0].total, 3)
  assert.equal(buildPlanRows(model.tasks)[0].total, 3, 'deprecated 不进入 Plan 待办行')
})

check('已完成自动折叠：O / KR 做完默认收起，用户点过以他为准', () => {
  assert.equal(autoCollapsed('completed', undefined), true, '完成后默认折叠')
  assert.equal(autoCollapsed('in-progress', undefined), false, '在办默认展开')
  assert.equal(autoCollapsed('completed', false), false, '用户手动展开过就展开')
  assert.equal(autoCollapsed('not-started', true), true, '用户手动收起过就收起')
})

check('Progress：横条不变，待达成用截止或预期，已达成只用实际，缺日期不猜', () => {
  const day = 86400000
  const base = 1796000000000
  const fixture = {
    bar: { start: base, due: base + day },
    planned: { isMilestone: true, dueTs: base + 2 * day, expectedAt: base + 8 * day },
    committed: { isMilestone: true, expectedAt: base + 3 * day },
    completed: { isMilestone: true, done: true, expectedAt: base + 4 * day, completedAt: base + 6 * day },
    unscheduled: { isMilestone: true, createdAt: base, startedAt: base + day },
    noActual: { isMilestone: true, done: true, dueTs: base + 20 * day },
  }
  const model = buildOpp(Object.keys(fixture).map((id) => ({ id })), fixture)
  const { rows, milestones, unscheduled, min, max } = buildProgressRows(model)
  assert.deepEqual(rows.flatMap((row) => row.tasks.map(({ id, start, end }) => [id, start, end])), [['bar', base, base + day]])
  assert.deepEqual(milestones.map(({ task, at, planned }) => [task.id, at, planned]), [
    ['planned', base + 2 * day, base + 2 * day],
    ['committed', base + 3 * day, base + 3 * day],
    ['completed', base + 6 * day, base + 4 * day],
  ])
  assert.deepEqual(unscheduled.map(({ task, reason }) => [task.id, reason]), [
    ['unscheduled', '未排期'], ['noActual', '缺少实际完成日期'],
  ])
  assert.equal(min, base)
  assert.equal(max, base + 6 * day)
  const single = buildProgressRows(buildOpp([{ id: 'planned' }], fixture))
  assert.equal(single.min, single.max, '只有一个里程碑时也保留点位')
  const withoutDates = buildProgressRows(buildOpp([{ id: 'unscheduled' }], fixture))
  assert.equal(withoutDates.rows.length, 0)
  assert.equal(withoutDates.unscheduled.length, 1)
})

check('Progress 实际渲染：里程碑与横条同轴，无日期不画菱形', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => JSON.stringify({ projects: { demo: { status: ['todo'] } } }),
  } })
  try {
    const Progress = createGraphFlowFeature({ React, h: React.createElement, ReactFlow: {}, model: overviewModel,
      store: { get: () => 'progress' } })
    const t = (day) => new Date(2026, 11, day, 12).getTime()
    const tasks = {
      bar: { title: '联调', start: t(5), due: t(7) },
      planned: { title: '计划交付', isMilestone: true, dueTs: t(8) },
      done: { title: '试点验收', isMilestone: true, done: true, dueTs: t(6), completedAt: t(11) },
      doneBar: { title: '已完成普通任务', done: true, start: t(6), completedAt: t(11) },
      unknown: { title: '正式上线', isMilestone: true, createdAt: t(2) },
    }
    const graphs = [{ key: 'demo', label: 'Demo', nodes: Object.keys(tasks).map((id) => ({ id })), edges: [], width: 500, height: 350 }]
    const html = renderToStaticMarkup(React.createElement(Progress, { graphs, taskById: tasks }))
    assert.equal((html.match(/class="fo-gantt-bar"/g) || []).length, 1)
    assert.equal((html.match(/class="fo-gantt-milestone"/g) || []).length, 2)
    assert.match(html, /试点验收 · 已达成 · 计划：2026\/12\/6 · 实际：2026\/12\/11/)
    assert.match(html, /无日期 1 项/)
    assert.match(html, /正式上线 · 未排期/)
    assert.ok(html.indexOf('fo-gantt-axis-track') < html.indexOf('fo-gantt-milestones'))
    assert.ok(html.indexOf('试点验收') < html.indexOf('class="fo-gantt-bar"'))
    assert.doesNotMatch(html, /已完成普通任务/)
    const doneOnly = renderToStaticMarkup(React.createElement(Progress, {
      graphs: [{ ...graphs[0], nodes: [{ id: 'done' }] }], taskById: tasks,
    }))
    assert.match(doneOnly, /fo-gantt-milestone.*试点验收/)
    assert.doesNotMatch(doneOnly, /class="fo-gantt-bar"/)
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  }
})

console.log('\noppModel.mjs: ' + passed + ' passed, 0 failed')
