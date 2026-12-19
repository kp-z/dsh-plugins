/**
 * 任务卡模型测试：字段映射、显隐规则、动作顺序。
 *
 * 这一层是「卡片画什么」的唯一来源，所以断言写得比渲染测试更细：
 * 空字段必须消失、有值必须出现、顺序必须和面板一致。
 */
import assert from 'node:assert/strict'
import { buildTaskCardModel, normPriority, shortDayText, scheduleNextText, etaShortText } from '../src/card/taskCardModel.js'
import { NOW, minimalTask, fullTask, suspendedTask, runningTask, reopenedTask, noWorkspaceTask } from './fixtures/tasks.mjs'

let passed = 0
const failures = []
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok  ' + name)
  } catch (error) {
    failures.push(name)
    console.log('  FAIL ' + name)
    console.log(String((error && error.stack) || error).split('\n').slice(0, 5).map((line) => '       ' + line).join('\n'))
  }
}

const build = (task, ctx) => buildTaskCardModel(task, Object.assign({ now: NOW }, ctx))
const chip = (model, key) => (model.chips || []).find((item) => item.key === key)
const badge = (model, key) => (model.badges || []).find((item) => item.key === key)

check('里程碑：列表与画布均显示真实标记，未标记不显示', () => {
  assert.equal(badge(build(minimalTask), 'milestone'), undefined)
  assert.equal(badge(build({ ...minimalTask, isMilestone: true }), 'milestone').label, '里程碑')
  assert.equal(badge(build({ ...minimalTask, isMilestone: true }, { badges: [] }), 'milestone').label, '里程碑')
})

/* ---- 纯函数 ---- */
check('normPriority：只认 P0-P3', () => {
  assert.equal(normPriority('p0'), 'P0')
  assert.equal(normPriority(' P2 '), 'P2')
  assert.equal(normPriority('P9'), '')
  assert.equal(normPriority(null), '')
})
check('shortDayText：同年省年份', () => {
  assert.equal(shortDayText('2026-11-20', NOW), '11-20')
  assert.equal(shortDayText('2027-01-02', NOW), '2027-01-02')
  assert.equal(shortDayText('', NOW), '')
})
check('scheduleNextText：破折号 = 没有下一次', () => {
  assert.equal(scheduleNextText({ nextText: '—' }, NOW), '')
  assert.equal(scheduleNextText({ nextText: '2026-11-17 09:00' }, NOW), '11-17 09:00')
})
check('etaShortText：保留时分', () => {
  assert.equal(etaShortText('2026-11-18 18:00'), '11-18 18:00')
})

/* ---- 最简卡 ---- */
check('最简：没有会话就没有 session，也没有文档/关系', () => {
  const m = build(minimalTask)
  assert.equal(m.session, null)
  assert.equal(m.docs.length, 0)
  assert.equal(m.relations, null)
  assert.equal(m.priority.value, 'P2')
})
check('最简：没排期时定时 chip 是虚线占位，没绑会话时禁用', () => {
  const m = build(minimalTask)
  const sched = chip(m, 'schedule')
  assert.ok(sched)
  assert.equal(sched.label, '＋ 定时')
  assert.ok(sched.cls.includes('chip-sched-empty'))
  assert.equal(sched.disabled, true)
})
check('时间轴：正常/漏跑/迟到合成一条，只有异常出点', () => {
  const task = {
    ...minimalTask,
    sessionId: 's1',
    schedule: {
      summary: '每小时',
      short: '每小时',
      nextText: '2026-11-15 12:00',
      timeline: {
        covered: true,
        cells: [
          { at: Date.parse('2026-11-15T08:00:00+08:00'), state: 'ok' },
          { at: Date.parse('2026-11-15T09:00:00+08:00'), state: 'miss' },
          { at: Date.parse('2026-11-15T10:00:00+08:00'), state: 'late' },
        ],
        tally: { ok: 1, late: 1, miss: 1, run: 0, idle: 0, nodata: 0 },
      },
    },
  }
  const model = build(task)
  assert.equal(model.timeline.cells.length, 3)
  assert.equal(model.timeline.cells[1].state, 'miss')
  assert.ok(model.timeline.cells[1].label.includes('漏跑'))
  assert.ok(model.timeline.summary.includes('1 漏跑'))
})
check('时间轴：回执、漏跑、无记录、确认和推算各有独立文案', () => {
  const model = build({ ...minimalTask, schedule: {
    recurring: true, summary: '每天', timeline: { cells: [
      { at: NOW, state: 'ok', deliveredAt: NOW },
      { at: NOW, state: 'late', deliveredAt: NOW + 7 * 60_000 },
      { at: NOW, state: 'miss' },
      { at: NOW, state: 'nodata' },
      { at: NOW, state: 'idle' },
      { at: NOW, state: 'idle', forecast: 'confirmed', afterExpected: true },
      { at: NOW, state: 'idle', forecast: 'estimated' },
    ], tally: { ok: 1, late: 1, miss: 1 } },
  } })
  const { cells, splitAt, summary } = model.timeline
  assert.equal(splitAt, 5, '历史 idle 不冒充未来轮次')
  assert.match(summary, /^最近 5 轮/)
  assert.match(cells[0].detail, /^实际投递 \d{2}:\d{2}$/)
  assert.match(cells[1].detail, /^实际投递 \d{2}:\d{2} · 晚 7 分钟$/)
  assert.match(cells[2].detail, /^确认应投递/)
  assert.match(cells[3].detail, /不足以判定/)
  assert.match(cells[5].label, /^下一次 · /)
  assert.match(cells[5].detail, /宿主已确认 · 晚于预期完成/)
  assert.match(cells[6].label, /^预计 · /)
  assert.equal(cells[6].detail, '按当前排期规则推算')
})
check('时间轴：只有填满 24 格且存在推算才铺宽；全未来不加分隔', () => {
  const confirmed = { at: NOW, state: 'idle', forecast: 'confirmed' }
  const estimated = { at: NOW, state: 'idle', forecast: 'estimated' }
  const history = { at: NOW - 60_000, state: 'ok' }
  const timeline = (cells) => build({ ...minimalTask, schedule: { recurring: true, summary: '每天', timeline: { cells } } }).timeline
  assert.equal(timeline([confirmed]).splitAt, -1)
  assert.equal(timeline([confirmed, estimated]).fill, false)
  assert.equal(timeline([...Array(23).fill(history), confirmed]).fill, false)
  assert.equal(timeline([confirmed, ...Array(22).fill(estimated)]).fill, false)
  assert.equal(timeline([confirmed, ...Array(23).fill(estimated)]).fill, true)
  assert.equal(timeline([confirmed, ...Array(23).fill(estimated)]).splitAt, -1)
})
check('时间轴：执行失败单独成态，不因投递成功显示准点', () => {
  const model = build({ ...minimalTask, schedule: {
    recurring: true, summary: '每天', timeline: {
      cells: [{ at: NOW, state: 'fail', deliveredAt: NOW, error: '429 rate limit' }],
      tally: { fail: 1 },
    },
  } })
  assert.equal(model.timeline.cells[0].state, 'fail')
  assert.ok(model.timeline.cells[0].label.includes('失败'))
  assert.equal(model.timeline.cells[0].detail, '本轮执行失败：429 rate limit')
  assert.ok(model.timeline.summary.includes('1 失败'))
})
check('时间轴：只有一格（一次性）不画', () => {
  const task = {
    ...minimalTask,
    schedule: { summary: '一次性', nextText: '2026-11-15 12:00', timeline: { cells: [{ at: NOW, state: 'ok' }], tally: { ok: 1 } } },
  }
  assert.equal(build(task).timeline, undefined)
})
check('最简：没预期时是「📅 预期」入口', () => {
  const m = build(minimalTask)
  assert.equal(chip(m, 'eta').label, '📅 预期')
  assert.ok(chip(m, 'eta').cls.includes('chip-eta-empty'))
})
check('最简：工作区 chip 带路径提示', () => {
  const m = build(minimalTask)
  const ws = chip(m, 'workspace')
  assert.equal(ws.label, 'blog_dev')
  assert.ok(ws.title.includes('~/blog_dev'))
})
check('最简：没绑会话 → 动作里有开工/绑定，没完成态', () => {
  const m = build(minimalTask)
  const keys = m.actions.map((a) => a.key)
  assert.deepEqual(keys, ['start', 'bind', 'complete', 'docs', 'sync', 'comments', 'suspend', 'more'])
  assert.equal(m.actions.find((a) => a.key === 'complete').disabled, false)
})

/* ---- 全字段卡 ---- */
check('已开工：不显示开工或绑定徽标，保留会话入口', () => {
  assert.equal(fullTask.started, true)
  const m = build(fullTask)
  assert.equal(badge(m, 'started'), undefined)
  assert.equal(badge(m, 'bound'), undefined)
  assert.equal(m.session?.id, fullTask.sessionId)
})
check('全字段：截止/定时/预期/归因/清单/触发/字段的顺序与文案', () => {
  const m = build(fullTask)
  const keys = m.chips.map((c) => c.key)
  assert.deepEqual(keys, ['list', 'trigger', 'end', 'schedule', 'eta', 'attribution', 'field:模块', 'field:环境', 'workspace'])
  assert.equal(chip(m, 'end').label, '截止 11-20')
  assert.equal(chip(m, 'schedule').label, '⏰ 每周一 09:00')
  assert.equal(chip(m, 'schedule').title.includes('11-17 09:00'), true)
  assert.equal(chip(m, 'eta').label, '📅 预期 · 11-18 18:00 · 剩 3.3 天')
  assert.equal(chip(m, 'list').label, '日常')
  assert.equal(chip(m, 'trigger').label, '人工触发')
  assert.equal(chip(m, 'attribution').label, '⏳ 等接口')
})
check('全字段：预期写回未完成时尾巴挂「未同步」', () => {
  const m = build(fullTask)
  const eta = chip(m, 'eta')
  assert.deepEqual(eta.parts, [{ text: '未同步', cls: 'chip-eta-sync' }])
  assert.equal(eta.title.includes('写回飞书未完成'), true)
})
check('全字段：优先级字段不重复进信息行', () => {
  const m = build(fullTask)
  assert.equal(m.chips.some((c) => c.label.includes('优先级')), false)
})
check('全字段：文档去重；没标题的用链接尾号', () => {
  const m = build(fullTask)
  assert.equal(m.docs.length, 2)
  assert.equal(m.docs[0].label, '设计稿')
  assert.equal(m.docs[1].label, '文档 · def456')
})
check('全字段：人分组、头像与匿名兜底', () => {
  const m = build(fullTask)
  assert.equal(m.people.length, 2)
  const [assignee, follower] = m.people
  assert.equal(assignee.role, 'assignee')
  assert.equal(assignee.items.length, 2)
  assert.equal(assignee.items[0].avatar, 'https://example.com/a.png')
  assert.equal(assignee.items[1].initial, '李')
  assert.equal(follower.items[0].anon, true)
  assert.equal(follower.more, 0)
})
check('全字段：关系摘要', () => {
  const m = build(fullTask)
  assert.equal(m.relations.predecessors[0].title, '前置任务')
  assert.equal(m.relations.derivedTasks[0].title, '派生任务')
})
check('全字段：会话灯 = 运行中', () => {
  const m = build(fullTask)
  assert.equal(m.session.lamp, 'running')
  assert.equal(m.session.label, 'Session')
})
check('会话胶囊：显式飞书来源且已同步才带 Lark 标志，本地/待同步/无来源不带', () => {
  assert.equal(build({ ...fullTask, origin: 'feishu' }).session.larkSynced, true)
  assert.equal(build(fullTask).session.larkSynced, false)
  assert.equal(build({ ...fullTask, origin: 'local' }).session.larkSynced, false)
  assert.equal(build({ ...fullTask, origin: 'feishu', creationPending: true }).session.larkSynced, false)
})
check('会话在等审批/回话：黄灯，且压过「跑完未读」的绿点', () => {
  const pending = build({ ...fullTask, sessionPhase: 'idle', sessionPending: 'approval', sessionUnread: true })
  assert.equal(pending.session.lamp, 'waiting')
  assert.equal(pending.session.waiting, true)
  /* 没在等人的时候，未读还是绿点 */
  const unread = build({ ...fullTask, sessionPhase: 'idle', sessionPending: '', sessionUnread: true })
  assert.equal(unread.session.lamp, 'unread')
})
check('全字段：绑了会话就不再给开工/绑定', () => {
  const m = build(fullTask)
  assert.equal(m.actions.some((a) => a.key === 'start'), false)
  assert.equal(m.actions.some((a) => a.key === 'bind'), false)
})

/* ---- 其它形态 ---- */
check('挂起：徽标行有「已挂起」，动作里给「恢复」，不给开工', () => {
  const m = build(suspendedTask)
  assert.equal(m.suspended, true)
  assert.equal(m.actions.some((a) => a.key === 'start'), false)
  assert.equal(m.actions.find((a) => a.key === 'suspend').label, '恢复')
})
check('重开待同步：徽标带原因', () => {
  const m = build(reopenedTask)
  const item = badge(m, 'reopen')
  assert.equal(item.label, '已重开 · 飞书待同步')
  assert.equal(item.title, '写回失败')
})
check('完成态：已完成徽标 + 完成按钮禁用', () => {
  const m = build(noWorkspaceTask)
  assert.ok(badge(m, 'done'))
  assert.equal(m.actions.find((a) => a.key === 'complete').disabled, true)
  assert.equal(m.chips.some((c) => c.key === 'workspace'), false)
})
check('空任务不抛', () => {
  const m = buildTaskCardModel(null)
  assert.equal(m.title, '(无标题任务)')
  assert.deepEqual(m.badges, [])
})
check('隐藏字段名生效', () => {
  const m = build(fullTask, { hiddenFieldNames: ['模块'] })
  assert.equal(m.chips.some((c) => c.key === 'field:模块'), false)
})
check('画布上下文：canStart=false 时不给开工', () => {
  const m = build(minimalTask, { canStart: false })
  assert.equal(m.actions.some((a) => a.key === 'start'), false)
})

check('项目只显示图标和名称，旧项目Key不进入卡片', () => {
  const fields = [{ name: '项目', value: 'Demo' }, { name: '项目Key', value: 'old-id' }, { name: '项目 key', value: 'old-id-2' }]
  const task = { id: 'p', project: 'Demo', customFields: fields }
  const model = build(task)
  assert.deepEqual(model.chips.filter((chip) => chip.key === 'project').map((chip) => chip.label), ['📁 Demo'])
  assert.ok(!model.chips.some((chip) => /项目Key|old-id|项目 Demo/.test(chip.label)))
  assert.equal(fields.length, 3, '只调整展示，不删除任务原始字段')
})
check('旧卡片只带项目字段也使用图标；明确空项目不显示', () => {
  const customFields = [{ name: '项目', value: 'Demo' }]
  assert.equal(build({ id: 'p', customFields }).chips.find((chip) => chip.key === 'project').label, '📁 Demo')
  assert.ok(!build({ id: 'p', project: '', customFields }).chips.some((chip) => chip.key === 'project'))
  assert.ok(!build({ id: 'p', project: 'Demo' }, { hiddenFieldNames: ['项目'] }).chips.some((chip) => chip.key === 'project'))
})

check('项目写回失败在卡片中可见，不遮掉已有错误', () => {
  const model = build({ id: 'p', error: '开工失败', projectSyncError: '飞书权限不足' })
  assert.match(model.error, /开工失败/)
  assert.match(model.error, /项目待同步：飞书权限不足/)
})

check('看板隐藏工作区 chip，普通任务卡保留切换入口', () => {
  const task = { id: 'w', title: '任务', workspaceTitle: '[Demo] 后端工作区 A' }
  assert.ok(build(task).chips.some((chip) => chip.key === 'workspace'))
  assert.ok(!build(task, { hiddenFieldNames: ['工作区'] }).chips.some((chip) => chip.key === 'workspace'))
})

check('本地任务：文档/同步/评论置灰，开工与完成仍可用', () => {
  const m = build({ ...minimalTask, id: 'local-1', origin: 'local' })
  for (const key of ['docs', 'sync', 'comments']) {
    const action = m.actions.find((a) => a.key === key)
    assert.ok(action, '缺少动作 ' + key)
    assert.equal(action.disabled, true, key + ' 应该置灰')
    assert.match(String(action.title || ''), /本地任务/)
  }
  assert.notEqual(m.actions.find((a) => a.key === 'complete').disabled, true)
})

check('本地模式下的飞书任务：只读，开工/完成/文档/同步/评论全置灰', () => {
  const m = build({ ...minimalTask, id: 'g-1', origin: 'feishu', readOnly: true })
  for (const key of ['complete', 'docs', 'sync', 'comments']) {
    assert.equal(m.actions.find((a) => a.key === key).disabled, true, key + ' 应该置灰')
  }
  /* suspend 是本地暂停，不是远端写：不跟着只读。 */
  assert.notEqual(m.actions.find((a) => a.key === 'suspend').disabled, true)
})

console.log('\ntaskCardModel.mjs: ' + passed + ' passed, ' + failures.length + ' failed')
if (failures.length) process.exit(1)
