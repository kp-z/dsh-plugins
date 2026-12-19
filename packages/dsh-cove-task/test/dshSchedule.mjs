/**
 * DSH 自动化任务桥接（dshSchedule.js）的单元测试。
 *
 * 这一层的风险不在算术，而在**映射**：插件的时间意图翻成 DSH 的 selector、
 * DSH 的记录翻回卡片文案。翻错一个字段，用户以为改了时间，DSH 里却纹丝不动。
 *
 * 跑法：node test/dshSchedule.mjs
 */
import {
  DEFAULT_AUTOMATION_PROMPT,
  automationPrompt,
  cronLabel,
  dshTime,
  dshTitle,
  everyLabel,
  occurrencesOf,
  primaryRecord,
  recordSessionId,
  rruleLabel,
  ruleOfRecord,
  scheduleTimeline,
  scheduleTurnFailures,
  scheduleView,
  toDshChange,
  toDshRequest,
  weeklyLabel,
} from '../dshSchedule.js'

let checks = 0
let failures = 0
function check(name, actual, expected) {
  checks += 1
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) {
    failures += 1
    console.error(`✗ ${name}\n  期望 ${e}\n  实际 ${a}`)
  } else {
    console.log(`✓ ${name}`)
  }
}

const SH = 'Asia/Shanghai'

/* ── 文本工具 ── */
check('dshTime：9:30 → 09:30:00', dshTime('9:30'), '09:30:00')
check('dshTime：09:30:05 原样补零', dshTime('09:30:05'), '09:30:05')
check('dshTime：空值', dshTime(''), '')
check('weeklyLabel：周一到周五 → 工作日', weeklyLabel([1, 2, 3, 4, 5], '09:00'), '工作日 09:00')
check('weeklyLabel：周一、周三', weeklyLabel([1, 3], '10:00'), '每周一、周三 10:00')
check('everyLabel：3600 秒 → 每 1 小时', everyLabel(3600), '每 1 小时')
check('everyLabel：300 秒 → 每 5 分钟', everyLabel(300), '每 5 分钟')
check('everyLabel：172800 秒 → 每 2 天', everyLabel(2 * 86400), '每 2 天')
check('cronLabel：每月', cronLabel('0 10 1 * *'), '每月 1 日 10:00')
check('cronLabel：多日', cronLabel('0 9 1,15 * *'), '每月 1、15 日 09:00')
check('cronLabel：每天', cronLabel('30 9 * * *'), '每天 09:30')
check('cronLabel：每周', cronLabel('30 9 * * 1,3'), '每周一、周三 09:30')
check('cronLabel：认不出就原样给', cronLabel('*/15 9-17 * * 1-5'), 'cron */15 9-17 * * 1-5')
check('dshTitle：截到 120', dshTitle('x'.repeat(200)).length, 120)
check('dshTitle：空标题兜底', dshTitle(''), '飞书任务自动化')

/* ── spec → DSH 请求 ── */
const daily = toDshRequest({ kind: 'daily', time: '09:00' }, { tz: SH, title: 'T1 修一下', prompt: '接着干' })
check('daily：selector', daily.request, { title: 'T1 修一下', prompt: '接着干', daily: { time: '09:00:00', time_zone: SH } })

const workdays = toDshRequest({ kind: 'workdays', time: '09:30' }, { tz: SH, title: 't', prompt: 'p' })
check('workdays → weekly 1-5', workdays.request.weekly, { time: '09:30:00', time_zone: SH, weekdays: [1, 2, 3, 4, 5] })

const weekly = toDshRequest({ kind: 'weekly', time: '10:00', weekdays: [1, 3] }, { tz: SH, title: 't', prompt: 'p' })
check('weekly', weekly.request.weekly, { time: '10:00:00', time_zone: SH, weekdays: [1, 3] })

const monthly = toDshRequest({ kind: 'monthly', time: '10:00', monthDays: [1, 15] }, { tz: SH, title: 't', prompt: 'p' })
check('monthly → cron', monthly.request.cron, { expression: '0 10 1,15 * *', time_zone: SH })

const every = toDshRequest({ kind: 'interval', everyMinutes: 60 }, { tz: SH, title: 't', prompt: 'p' })
check('interval → every_seconds', every.request.every_seconds, 3600)

const at = toDshRequest({ kind: 'at', at: '2026-11-02T15:00:00+08:00' }, { tz: SH, title: 't', prompt: 'p' })
check('at → ISO', at.request.at, '2026-11-02T07:00:00.000Z')

const tooTight = toDshRequest({ kind: 'interval', everyMinutes: 0.5 }, { tz: SH, title: 't', prompt: 'p' })
check('interval 太短被拒', tooTight.ok, false)

const withExtras = toDshRequest(
  { kind: 'daily', time: '09:00', quiet: [['12:00', '13:30']], until: '2026-12-31T15:59:59.000Z', maxRuns: 5 },
  { tz: SH, title: 't', prompt: 'p' },
)
check('丢掉的附加条件要报警（免打扰/截止/次数）', withExtras.warnings.length, 3)
check('附加条件不影响 selector', withExtras.request.daily, { time: '09:00:00', time_zone: SH })

/* ── spec → DSH 变更（update 用的判别字段） ── */
check('change：daily', toDshChange({ kind: 'daily', time: '08:00' }, { tz: SH, title: 't', prompt: 'p' }).change, {
  kind: 'daily',
  daily: { time: '08:00:00', time_zone: SH },
})
check('change：monthly → cron', toDshChange({ kind: 'monthly', time: '10:00', monthDays: [1] }, { tz: SH, title: 't', prompt: 'p' }).change, {
  kind: 'cron',
  cron: { expression: '0 10 1 * *', time_zone: SH },
})

/* ── DSH 记录 → 卡片文案 ── */
check('规则：daily', ruleOfRecord({ kind: 'daily', time: '09:00:00' }), '每天 09:00')
check('规则：weekly 工作日', ruleOfRecord({ kind: 'weekly', time: '09:00:00', weekdays: [1, 2, 3, 4, 5] }), '工作日 09:00')
check('规则：every', ruleOfRecord({ kind: 'every', everySeconds: 3600 }), '每 1 小时')
check('规则：cron 每月', ruleOfRecord({ kind: 'cron', expression: '0 10 1 * *' }), '每月 1 日 10:00')
check('规则：at 没有规则段', ruleOfRecord({ kind: 'at' }), '')

/* ── 多条的取舍 ── */
check(
  'primaryRecord：取最先到点',
  primaryRecord([
    { id: 'b', scheduledAt: '2026-11-02T09:00:00.000Z' },
    { id: 'a', scheduledAt: '2026-10-30T09:00:00.000Z' },
  ]).id,
  'a',
)
check('primaryRecord：空列表', primaryRecord([]), null)

/* ── 提示词 ── */
check('提示词：默认就是那句「接着干」', automationPrompt({}, { title: 'T1' }), DEFAULT_AUTOMATION_PROMPT)
check(
  '提示词：支持占位符',
  automationPrompt(
    { schedule: { automationPrompt: '继续「{{title}}」（{{list}} / {{workspace}}）：先制定计划' } },
    { title: 'T7', listName: '主线任务', workspaceName: 'DSH' },
  ),
  '继续「T7」（主线任务 / DSH）：先制定计划',
)
check('提示词：空模板回落到默认', automationPrompt({ schedule: { automationPrompt: '   ' } }, {}), DEFAULT_AUTOMATION_PROMPT)

/* ── rrule → 人话（DSH 自动化任务的默认形态，不认它标签就只有空态） ── */
const rr = (body, dtstart = 'DTSTART;TZID=Asia/Shanghai:20261206T020000') => `${dtstart}\nRRULE:${body}`
check('rrule：每小时', rruleLabel(rr('FREQ=HOURLY')), '每小时')
check('rrule：每 2 小时', rruleLabel(rr('FREQ=HOURLY;INTERVAL=2')), '每 2 小时')
check('rrule：每 30 分钟', rruleLabel(rr('FREQ=MINUTELY;INTERVAL=30')), '每 30 分钟')
check('rrule：每天取 DTSTART 钟点', rruleLabel(rr('FREQ=DAILY')), '每天 02:00')
check('rrule：每天带 BYHOUR/BYMINUTE', rruleLabel(rr('FREQ=DAILY;BYHOUR=9;BYMINUTE=30')), '每天 09:30')
check('rrule：工作日', rruleLabel(rr('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0')), '工作日 09:00')
check('rrule：每周一、周三', rruleLabel(rr('FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=10')), '每周一、周三 10:00')
check('rrule：每 2 周', rruleLabel(rr('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;BYHOUR=9')), '每周一 09:00（每 2 周）')
check('rrule：每月 1 日', rruleLabel(rr('FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=10')), '每月 1 日 10:00')
check('rrule：认不出就原样给', rruleLabel(rr('FREQ=YEARLY')), 'rrule YEARLY')
check('rrule：空值', rruleLabel(''), '')

/* ── 归属会话：老记录在 row.sessionId，带 target 的在 row.target.sessionId ── */
check('recordSessionId：老记录', recordSessionId({ sessionId: 'session-1' }), 'session-1')
check('recordSessionId：target 形态', recordSessionId({ sessionId: null, target: { kind: 'session', sessionId: 'session-2' } }), 'session-2')
check('recordSessionId：都没有', recordSessionId({ target: { kind: 'new' } }), '')

/* ── 视图 schema：卡片/工具/HTTP 只认这一份形状 ── */
const viewOf = (record, opts = {}) => scheduleView(record, {
  now: Date.parse('2026-12-11T05:00:00.000Z'),
  tz: SH,
  formatNext: (ts, allDay) => allDay ? 'D' + ts : 'T' + ts,
  ...opts,
})
const hourly = viewOf({
  id: 's1',
  kind: 'rrule',
  title: 'xcity 每小时',
  prompt: '接着干',
  rrule: rr('FREQ=HOURLY'),
  scheduledAt: '2026-12-11T07:00:00.000Z',
  lastDelivery: { deliveredAt: '2026-12-11T04:00:00.000Z' },
})
check('视图：规则段', hourly.summary, '每小时')
check('视图：短文案是「规则 · 下次」', hourly.short, `每小时 · ${hourly.short.split(' · ')[1]}`)
check('视图：recurring', hourly.recurring, true)
check('视图：status 按下次时刻判', hourly.status, 'armed')
check('视图：上次投递有短文案', hourly.deliveredText.startsWith('D'), true)
check('视图：paused 恒 false（DSH 没有暂停语义）', hourly.paused, false)
const oneShot = viewOf({ id: 's2', kind: 'at', title: 't', scheduledAt: '2026-12-11T05:00:00.000Z' }, {})
check('视图：一次性没有规则段', oneShot.summary, '一次性')
check('视图：一次性到点即 due', oneShot.status, 'due')
check('视图：没投递过 deliveredAt 为空', oneShot.deliveredAt, null)


/* ── 运行时间轴：规则时刻 × 投递历史 ── */
const HH = 3_600_000
const everyHour = {
  id: 'tl1',
  kind: 'rrule',
  rrule: rr('FREQ=HOURLY', 'DTSTART;TZID=Asia/Shanghai:20261211T020000'),
  scheduledAt: '2026-12-11T08:00:00.000Z',
}
const nowTl = Date.parse('2026-12-11T15:30:00+08:00')
check(
  '时间轴：每小时往前推 3 轮',
  occurrencesOf(everyHour, { count: 3, now: nowTl, tz: SH }).times.map((t) => new Date(t).toISOString()),
  ['2026-12-11T05:00:00.000Z', '2026-12-11T06:00:00.000Z', '2026-12-11T07:00:00.000Z'],
)
/* DTSTART 的钟点是本地 02:00；next 也必须落在本地 02:00（= 前一日 18:00Z），否则推不出同一时刻表 */
const dailyRec = { id: 'tl2', kind: 'rrule', rrule: rr('FREQ=DAILY'), scheduledAt: '2026-12-11T18:00:00.000Z' }
check(
  '时间轴：每天推回 2 天，钟点跟着 DTSTART',
  occurrencesOf(dailyRec, { count: 2, now: nowTl, tz: SH }).times.map((t) => new Date(t).toISOString()),
  ['2026-12-09T18:00:00.000Z', '2026-12-10T18:00:00.000Z'],
)
const weekRec = { id: 'tl3', kind: 'weekly', time: '09:30:00', weekdays: [1], scheduledAt: '2026-12-14T01:30:00.000Z' }
check(
  '时间轴：每周一推回 2 个周一',
  occurrencesOf(weekRec, { count: 2, now: nowTl, tz: SH }).times.map((t) => new Date(t).toISOString()),
  ['2026-11-30T01:30:00.000Z', '2026-12-07T01:30:00.000Z'],
)
check(
  '时间轴：认不出的规则不硬推（covered=false）',
  occurrencesOf({ kind: 'cron', expression: '*/15 9-17 * * 1-5', scheduledAt: '2026-12-12T02:00:00.000Z' }, { count: 3, now: nowTl, tz: SH }).covered,
  false,
)
const historyPage = {
  records: [
    { scheduledAt: '2026-12-11T07:00:00.000Z', deliveredAt: '2026-12-11T07:00:02.000Z' },
    { scheduledAt: '2026-12-11T05:00:00.000Z', deliveredAt: '2026-12-11T05:20:00.000Z' },
  ],
  earlierRecordsUnavailable: false,
  earlierRecordsPruned: false,
}
const tlView = scheduleTimeline(everyHour, { now: nowTl, tz: SH, count: 4, history: historyPage })
check('时间轴：缺少当前规则生效证据时，只认实际准点 / 迟到', tlView.cells.filter((c) => !c.forecast).map((c) => c.state), ['late', 'nodata', 'ok'])
check('时间轴：tally 与格子一致', tlView.tally, { ok: 1, late: 1, miss: 0, fail: 0, run: 0, idle: 1, nodata: 1 })
check(
  '时间轴：没有历史时只显示宿主确认的未来轮次',
  scheduleTimeline(everyHour, { now: nowTl, tz: SH, count: 3 }).cells,
  [{ at: Date.parse(everyHour.scheduledAt), state: 'idle', forecast: 'confirmed' }],
)
const truncatedPage = {
  ...historyPage,
  records: [historyPage.records[0]],
  nextBefore: 'older-receipts',
}
const revisedHour = { ...everyHour, updatedAt: '2026-12-11T04:30:00.000Z' }
check(
  '时间轴：分页游标存在时，页开始之前的轮次不能判漏',
  scheduleTimeline(revisedHour, { now: nowTl, tz: SH, count: 4, history: truncatedPage }).cells.filter((c) => !c.forecast).map((c) => c.state),
  ['nodata', 'nodata', 'ok'],
)
check(
  '时间轴：正在跑只替换最近的实际投递',
  scheduleTimeline(everyHour, { now: nowTl, tz: SH, count: 4, history: truncatedPage, executionActive: true }).cells.filter((c) => !c.forecast).map((c) => c.state),
  ['nodata', 'nodata', 'run'],
)

/* ── 失败轮：投递回执只证明进了收件箱，执行失败必须单独成态 ── */
const scheduledEvents = [
  { type: 'turn/start', time: 1, data: { turn: 5 } },
  { type: 'user/message', time: 2, data: { id: 'msg-ok', source: { kind: 'schedule' }, content: [] } },
  { type: 'turn/end', time: 3, data: { turn: 5, reason: { kind: 'completed' } } },
  { type: 'turn/start', time: 4, data: { turn: 6 } },
  { type: 'user/message', time: 5, data: { id: 'msg-fail', source: { kind: 'schedule' }, content: [] } },
  { type: 'user/message', time: 6, data: { id: 'msg-human', source: { kind: 'user' }, content: [] } },
  { type: 'turn/end', time: 7, data: { turn: 6, reason: { kind: 'error', error: { message: '429  rate limit\nretry' } } } },
]
check('失败提取：只记定时消息所在失败轮', scheduleTurnFailures(scheduledEvents), {
  'msg-fail': { error: '429 rate limit retry', at: 7 },
})
check('失败提取：没有定时消息的失败轮不入账', scheduleTurnFailures([
  { type: 'turn/start', time: 1, data: { turn: 1 } },
  { type: 'turn/end', time: 2, data: { turn: 1, reason: { kind: 'error', error: { message: 'boom' } } } },
]), {})
const failReceipt = { scheduledAt: '2026-12-11T07:00:00.000Z', deliveredAt: '2026-12-11T07:00:02.000Z', messageId: 'msg-fail' }
const failPage = { ...historyPage, records: [failReceipt, historyPage.records[1]] }
const failedTl = scheduleTimeline(everyHour, {
  now: nowTl, tz: SH, count: 4, history: failPage, failures: scheduleTurnFailures(scheduledEvents),
})
check('时间轴：投递准点但执行失败的轮次显示 fail', failedTl.cells.filter((c) => !c.forecast).map((c) => c.state), ['late', 'nodata', 'fail'])
check('时间轴：失败格带原因', failedTl.cells.find((c) => c.state === 'fail').error, '429 rate limit retry')
check('时间轴：失败计入 tally', failedTl.tally.fail, 1)
check('时间轴：执行中不覆盖已失败的最近投递', scheduleTimeline(everyHour, {
  now: nowTl, tz: SH, count: 4, history: failPage, failures: { 'msg-fail': { error: 'boom', at: nowTl } }, executionActive: true,
}).cells.find((c) => c.at === Date.parse(failReceipt.scheduledAt)).state, 'fail')

const nowSaturday = Date.parse('2026-12-12T01:08:38+08:00')
const newWeekly = {
  id: 'new-weekly', kind: 'weekly', time: '10:00:00.000', timeZone: SH,
  weekdays: [1, 2, 3, 4, 5], status: 'active', target: { kind: 'session' },
  createdAt: '2026-12-12T01:06:00+08:00', updatedAt: '2026-12-12T01:06:00+08:00',
  scheduledAt: '2026-12-14T10:00:00.000+08:00',
}
const emptyPage = { ...historyPage, id: newWeekly.id, records: [] }
const nextIdle = [{ at: Date.parse('2026-12-14T02:00:00.000Z'), state: 'idle' }]
check('时间轴：宿主 10:00:00.000 钟点可倒推工作日', occurrencesOf(newWeekly, { count: 2 }).times.map((t) => new Date(t).toISOString()), [
  '2026-12-10T02:00:00.000Z', '2026-12-11T02:00:00.000Z',
])
check('时间轴：周六新建的工作日排期从周一 10:00 confirmed 开始', scheduleView(newWeekly, { now: nowSaturday, history: emptyPage }).timeline.cells.slice(0, 1), [{ ...nextIdle[0], forecast: 'confirmed' }])
check('时间轴：周六新建但还没读到历史，也有下一次 idle', scheduleView(newWeekly, { now: nowSaturday }).timeline.cells.slice(0, 1), [{ ...nextIdle[0], forecast: 'confirmed' }])
check('时间轴：已有投递但读不到历史时，不用下一次触发冒充历史', scheduleView({ ...newWeekly, lastDelivery: historyPage.records[0] }, { now: nowSaturday }).timeline.cells.every((c) => c.forecast && c.state === 'idle'), true)

const changedWeekly = { ...newWeekly, createdAt: '2026-12-07T00:00:00.000Z' }
const previousReceipt = { scheduledAt: '2026-12-11T01:00:00.000Z', deliveredAt: '2026-12-11T01:08:00.000Z' }
const previousPage = { ...emptyPage, records: [previousReceipt] }
const priorLate = { at: Date.parse(previousReceipt.scheduledAt), state: 'late', deliveredAt: Date.parse(previousReceipt.deliveredAt) }
check('时间轴：updatedAt 已推进且新旧钟点不同，旧投递仍保留', scheduleTimeline(changedWeekly, { now: nowSaturday, count: 5, history: previousPage }).cells.filter((c) => !c.forecast), [
  priorLate, { at: Date.parse('2026-12-11T02:00:00.000Z'), state: 'nodata' },
])
check('时间轴：已停用不产生未来格或漏跑，保留实际投递', scheduleTimeline({ ...changedWeekly, status: 'paused' }, { now: nowSaturday, history: previousPage }).cells, [priorLate])

const nowDue = Date.parse('2026-12-14T10:10:00+08:00')
const dueMiss = [{ at: nextIdle[0].at, state: 'miss' }]
check('时间轴：宿主确认的应投轮次已过去且完整历史无回执，判漏', scheduleTimeline(newWeekly, { now: nowDue, history: emptyPage }).cells, dueMiss)
check('时间轴：同一应投轮次在新会话合并期内不判漏', scheduleTimeline({ ...newWeekly, target: { kind: 'new' }, deliveryFloorEndsAt: '2026-12-14T10:20:00+08:00' }, { now: nowDue, history: emptyPage }).cells, nextIdle)
check('时间轴：已有会话不使用新会话合并期', scheduleTimeline({ ...newWeekly, deliveryFloorEndsAt: '2026-12-14T10:20:00+08:00' }, { now: nowDue, history: emptyPage }).cells, dueMiss)
check('时间轴：历史标记可能缺失且没有回执时不判漏', scheduleTimeline(newWeekly, { now: nowDue, history: { ...emptyPage, earlierRecordsUnavailable: true } }).cells, [{ at: nextIdle[0].at, state: 'nodata' }])

const single = { kind: 'at', scheduledAt: newWeekly.scheduledAt, status: 'active' }
check('时间轴：一次性没有历史仍抑制时间轴', scheduleView(single, { now: nowSaturday }).timeline, null)
check('时间轴：一次性有历史只显示自己的那一轮', scheduleView(single, { now: nowSaturday, history: previousPage }).timeline.cells, nextIdle)
check('时间轴：已结束的一次性保留原投递', scheduleTimeline({ ...single, status: 'ended', scheduledAt: previousReceipt.scheduledAt }, { now: nowSaturday, history: previousPage }).cells, [priorLate])

const workdayRrule = {
  kind: 'rrule',
  rrule: rr('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=30'),
  scheduledAt: '2026-12-14T01:30:00.000Z',
}
check('时间轴：钟点跟着规则走（BYHOUR/BYMINUTE 优先于 DTSTART）', new Date(occurrencesOf(workdayRrule, { count: 1, tz: SH }).times[0]).toISOString(), '2026-12-11T01:30:00.000Z')

// 1. 未来格契约与历史预算。
const forecastBase = { kind: 'every', everySeconds: 3600, scheduledAt: everyHour.scheduledAt, status: 'active' }
const futureOf = (record, opts = {}) => scheduleTimeline(record, { now: nowTl, history: emptyPage, ...opts })?.cells.filter((cell) => cell.forecast) ?? []
check('未来：scheduleView 传递 ETA', viewOf(forecastBase, { now: nowTl, history: emptyPage, expectedAt: nowTl }).timeline.cells, [{ at: Date.parse(everyHour.scheduledAt), state: 'idle', forecast: 'confirmed', afterExpected: true }])
check('未来：无 ETA 补满24格', futureOf(forecastBase).length, 24)
check('未来：confirmed 后是 estimated', futureOf(forecastBase).map((c) => c.forecast).slice(0, 3), ['confirmed', 'estimated', 'estimated'])
check('未来：未来绝不判 miss', futureOf(forecastBase).every((c) => c.at > nowTl && c.state === 'idle'), true)
check('未来：有 ETA 最多3格', futureOf(forecastBase, { expectedAt: Date.parse(everyHour.scheduledAt) + 20 * HH }).length, 3)
check('未来：ETA 边界包含等于', futureOf(forecastBase, { expectedAt: Date.parse(everyHour.scheduledAt) + HH }).length, 2)
check('未来：宿主下一格晚于 ETA 仍显示并标记', futureOf(forecastBase, { expectedAt: nowTl - HH }), [{ at: Date.parse(everyHour.scheduledAt), state: 'idle', forecast: 'confirmed', afterExpected: true }])
check('未来：单格预算仍保留宿主下一格', futureOf(forecastBase, { count: 1 }).length, 1)
for (const status of ['paused', 'ended', 'disabled', 'inactive']) check('未来：' + status + '无未来', futureOf({ ...forecastBase, status }).length, 0)
const withHistory = scheduleTimeline(forecastBase, { now: nowTl, history: historyPage, count: 4 })
check('未来：保留实际回执 deliveredAt', withHistory.cells.find((c) => c.at === Date.parse(historyPage.records[0].scheduledAt)).deliveredAt, Date.parse(historyPage.records[0].deliveredAt))
check('未来：历史填满时保留最近历史与宿主下一格', withHistory.cells.map((c) => c.at), [Date.parse(historyPage.records[0].scheduledAt), Date.parse(everyHour.scheduledAt), Date.parse(everyHour.scheduledAt) + HH, Date.parse(everyHour.scheduledAt) + 2 * HH])

// 2. 受限规则只认宿主下一格。
for (const rule of ['FREQ=DAILY;COUNT=3', 'FREQ=DAILY;UNTIL=20261231T000000Z', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TU', 'FREQ=MONTHLY;BYDAY=1MO', 'FREQ=MONTHLY;BYMONTHDAY=1;BYSETPOS=-1', 'FREQ=DAILY;BYHOUR=9,10', 'FREQ=DAILY;BYMONTH=12', 'FREQ=MINUTELY;BYMINUTE=30']) {
  check('未来：受限 RRULE ' + rule, futureOf({ ...forecastBase, kind: 'rrule', rrule: rr(rule) }).length, 1)
}
check('未来：任意 cron 不猜', futureOf({ ...forecastBase, kind: 'cron', expression: '*/15 9-17 * * 1-5' }).length, 1)
check('未来：浮动 DTSTART 不猜', futureOf({ ...forecastBase, kind: 'rrule', rrule: 'DTSTART:20261211T020000\nRRULE:FREQ=DAILY' }).length, 1)
check('未来：每月31日跳过短月', futureOf({ kind: 'cron', expression: '0 10 31 * *', timeZone: SH, scheduledAt: '2027-01-31T02:00:00Z' }, { count: 3 }).map((c) => new Date(c.at).toISOString()), ['2027-01-31T02:00:00.000Z', '2027-03-31T02:00:00.000Z', '2027-05-31T02:00:00.000Z'])
check('未来：工作日补满24格', futureOf(newWeekly, { now: nowSaturday }).length, 24)
check('未来：RRULE 时区优先于面板时区', futureOf({ kind: 'rrule', rrule: rr('FREQ=DAILY'), scheduledAt: '2026-12-11T18:00:00Z' }, { count: 2, tz: 'America/New_York' }).map((c) => c.at), [Date.parse('2026-12-11T18:00:00Z'), Date.parse('2026-12-12T18:00:00Z')])
check('未来：UTC 小时规则可推算', futureOf({ kind: 'rrule', rrule: 'DTSTART:20261211T020000Z\nRRULE:FREQ=HOURLY;INTERVAL=2', scheduledAt: everyHour.scheduledAt }, { count: 3 }).map((c) => c.at), [0, 2, 4].map((h) => Date.parse(everyHour.scheduledAt) + h * HH))

// 3. DST 正常钟点跟随本地日历，无法证明的空洞与重叠停止推算。
const nyDaily = { kind: 'daily', time: '09:00:00', timeZone: 'America/New_York', scheduledAt: '2026-03-07T14:00:00Z' }
check('未来：跨 DST 保持本地09点', futureOf(nyDaily, { now: Date.parse('2026-03-07T12:00:00Z'), count: 3, tz: nyDaily.timeZone }).map((c) => new Date(c.at).toISOString()), ['2026-03-07T14:00:00.000Z', '2026-03-08T13:00:00.000Z', '2026-03-09T13:00:00.000Z'])
check('未来：DST 空洞只显示下一格', futureOf({ ...nyDaily, time: '02:30:00', scheduledAt: '2026-03-07T07:30:00Z' }, { now: Date.parse('2026-03-07T00:00:00Z'), count: 3, tz: nyDaily.timeZone }).length, 1)
check('未来：DST 重叠只显示下一格', futureOf({ ...nyDaily, time: '01:30:00', scheduledAt: '2026-10-31T05:30:00Z' }, { now: Date.parse('2026-10-31T00:00:00Z'), count: 3, tz: nyDaily.timeZone }).length, 1)

// 4. 饱和历史优先留三格未来，无法推算时只给宿主一格。
const saturatedHistory = { ...emptyPage, records: Array.from({ length: 24 }, (_, i) => ({ scheduledAt: new Date(Date.parse(forecastBase.scheduledAt) - (24 - i) * HH).toISOString(), deliveredAt: new Date(Date.parse(forecastBase.scheduledAt) - (24 - i) * HH + 1000).toISOString() })) }
const saturated = scheduleTimeline(forecastBase, { now: nowTl, history: saturatedHistory })
check('未来：24条历史优先保留3个未来', [saturated.cells.length, saturated.cells.filter((c) => c.forecast).length], [24, 3])
check('未来：裁切后留下最近21条实际历史', saturated.cells.filter((c) => !c.forecast).map((c) => c.at), saturatedHistory.records.slice(-21).map((r) => Date.parse(r.scheduledAt)))
const saturatedUnknown = scheduleTimeline({ ...forecastBase, kind: 'cron', expression: '*/5 * * * *' }, { now: nowTl, history: saturatedHistory })
check('未来：未知规则保留23历史与1宿主格', [saturatedUnknown.cells.length, saturatedUnknown.cells.filter((c) => c.forecast).length], [24, 1])
const saturatedEta = scheduleTimeline(forecastBase, { now: nowTl, history: saturatedHistory, expectedAt: Date.parse(forecastBase.scheduledAt) })
check('未来：短 ETA 保留23历史与1宿主格', [saturatedEta.cells.length, saturatedEta.cells.filter((c) => c.forecast).length], [24, 1])

if (failures > 0) {
  console.error(`\n${failures} / ${checks} 项失败`)
  process.exitCode = 1
} else {
  console.log(`\n${checks} 项全部通过`)
}
console.log('\nDSH_SCHEDULE_OK')
