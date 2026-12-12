# 任务时间自动化：AI 排期层设计

> 目标：把「什么时候做哪件事」从**在飞书里手填字段**，变成**一句话 + 模型取舍 + 插件确定性执行**。

## 1. 现状与问题

现在（v0.9.x）的时间自动化只有一条链路：

1. 用户在飞书任务上手工设置「触发条件 = 按时执行」+ 原生「开始时间」；
2. 插件每 30 秒巡检一次，到点就跑一轮同步，同步里按 `evaluateAutoStart` 开工。

四个硬伤：

| # | 问题 | 后果 |
| --- | --- | --- |
| 1 | 时间只能手填，不能自然语言 | 要开飞书 → 找字段 → 自己算「下周一 9:30」是什么日期 |
| 2 | 只支持单点时间 | 「每周一」「工作日早上」「截止前 2 小时」都表达不了 |
| 3 | 触发判定是 30 秒盲轮询 | 没有工作时段、免打扰、错过补偿；睡眠/重启后错过就永远错过 |
| 4 | AI 只能「建议」 | 洞察卡片说「今天先做 T3」，但没有一条路径把它变成真实的开工时间 |

## 2. 设计原则

**AI 做语义，插件做算术。**

- 模型负责：理解「下周一早上」「截止前一天」这种话、决定今天该排哪几件、给每块多久、为什么；
- 插件负责：把时间意图编译成**确定的 spec**、算出**下一次触发时刻**、校验容量/时段/冲突。
- 所有时间计算都是纯函数、可单测；模型不参与「2026-11-02 是不是周一」这类算术，避免编造时间。
- 与洞察卡片同一原则：**数字来自本地，模型只决定形状**。

## 3. 数据模型：三层，各一种 schema

| 层 | 形状 | 归属 | 落盘 |
| --- | --- | --- | --- |
| 编译层 | 插件 spec | `schedule.js` | **不落盘**，只是自然语言到 selector 的中间表示 |
| 权威层 | DSH `ScheduleRecord` | `@deepseek-ai/dsh-schedule` | DSH 自己的存储 |
| 展示层 | 排期视图 `scheduleView()` | `dshSchedule.js` | 不落盘，派生 |

**只有中间一层是真相源。** 插件 `state.schedules` 已停用（v0.14）：老状态里的条目既不显示
也不参与求值，只在新保存时顺手清掉。

插件 spec 的 kind 集合直接对齐 DSH 的 selector，不做第二套时间词汇：

```jsonc
{
  "kind": "at | interval | daily | workdays | weekly | monthly",   // 必填
  "at": "2026-11-02T15:00:00+08:00",                    // kind=at：绝对时刻（ISO）
  "everyMinutes": 60,                                   // kind=interval：步长，最短 5 分钟
  "anchor": "due | start | created",                    // kind=at 可改用锚点 + 偏移
  "offsetMinutes": -120,                                // 截止前 2 小时 = -120
  "time": "09:30",                                      // 重复类：当天时刻 HH:mm
  "weekdays": [1, 3],                                   // weekly：1=周一 … 7=周日
  "monthDays": [1, 15],                                 // monthly
  "window": ["09:00", "19:00"],                         // 只在此时段内触发
  "quiet": [["12:00", "13:30"]],                        // 免打扰（触发会被推迟到之后）
  "missPolicy": "delay | skip | next",                  // 错过怎么办，默认 delay
  "graceMinutes": 30,                                    // delay 的宽限窗口
  "until": "2026-12-31T23:59:59+08:00",                 // 截止后不再触发
  "maxRuns": 10,                                         // 最多触发几次
  "tz": "Asia/Shanghai",
  "note": "人话备注，面板上展示"
}
```

kind ↔ DSH selector 的对应（写进 `toDshRequest()`，一处实现）：

| spec kind | DSH |
| --- | --- |
| `at` | `at`（ISO） |
| `interval`（`everyMinutes`） | `every_seconds`（≥60） |
| `daily`（`time`） | `daily` |
| `workdays` / `weekly`（`weekdays`） | `weekly` |
| `monthly`（`monthDays`） | `cron`（`M H D,D * *`） |

DSH 表达不了的（`window` / `quiet` / `until` / `maxRuns`）进 `warnings`，面板原样显示
「不会生效」。**不假装支持**，也不为了支持它们去自建一套调度。

两条容易踩的实现约定：

- **全局约束不写进 spec**：免打扰 / 错过策略 / 宽限 / 时区是「设置」，改一次要对所有排期生效，
  所以求值时才套上去（`withScheduleDefaults`）；spec 里只保留用户显式说的那部分。
- **锚点（截止前 2 小时）在落地时立刻算成绝对 `at`**：之后任务改期不会偷偷漂移排期。

**兼容**：飞书「触发条件=按时执行 + 开始时间」是**另一条**链路（插件巡检开工）。
有 DSH 自动化任务的任务不再走它——见 §5。

## 4. 模块：`schedule.js`（纯函数，无 IO）

```js
export const TZ_DEFAULT = 'Asia/Shanghai'

// 宽松输入 → 规范 spec。错误一次全给，不要只报第一条。
export function compileSpec(input, opts = {})            // {ok, spec?, errors?}
// opts: { tz = TZ_DEFAULT, now = Date.now() }

// 下一次触发时刻（epoch ms），不会再触发返回 null。
export function nextFireAt(spec, after = Date.now())     // number | null

// 触发判定（调度器唯一入口）。
export function evaluateSchedule(entry, opts = {})
// entry: {spec, lastFiredAt, runs, paused}
// opts:  {now, done, started, endTs, graceMs?, defaultMissPolicy?}
// → {fire, reason, nextAt, waitMs?, late?, deferredBy?}
// reason 是给人看的一句话：'到点' / '未到点' / '免打扰推迟到 13:30' / '已过截止时间' / '机器睡了 2 小时，按 skip 跳过'

// 自然语言 → spec（确定性优先；说不准就返回候选，不要瞎猜）
export function parseWhen(text, opts = {})
// → {ok, spec?, candidates?: [{spec, label, at}], error?}
// opts: {tz, now, anchorTs, anchorKind}

// 人话描述：'每周一 09:30'、'2026-11-02 15:00（还有 2 小时）'
export function describeSpec(spec, opts = {})            // string

// 触发器自增后的下一状态（lastFiredAt/runs 由调用方落地）
export function advance(entry, firedAt, opts = {})       // {entry, done}
```

### 必须支持的输入形态（`parseWhen`）

| 输入 | 结果 |
| --- | --- |
| `2026-11-02T15:00:00+08:00` / `2026-11-02 15:00` | kind=at |
| `明天 15:00` / `明天下午三点` / `今晚八点` / `后天上午 10 点` | kind=at |
| `30 分钟后` / `两小时后` / `半小时后` | kind=at（相对 now） |
| `下周一 9:30` / `本周五 18:00` / `周一` | kind=at（最近的未来那一天） |
| `每天 9:00` / `每日 8:30` | kind=daily |
| `工作日 9:00` / `每个工作日早上九点` | kind=workdays |
| `每周一 9:30` / `每周五 18:00` / `每周一、三 10:00` | kind=weekly |
| `每月 1 号 10:00` / `每月 15 日` | kind=monthly |
| `每隔一小时` / `每小时` / `每 30 分钟` / `每半小时` / `每隔两小时` | kind=interval（相位锚在创建时刻，最短 5 分钟） |
| `截止前 2 小时` / `提前一天` / `到期前 30 分钟` | anchor=due, offsetMinutes=-120/-1440/-30 |
| `开工后 1 小时` | anchor=start, offsetMinutes=+60 |
| 带窗口：`工作日 9:00，只在 9:00-19:00 之间` | + window |
| 带免打扰：`每天 9:00，午休别打扰` | + quiet=[["12:00","13:30"]] |
| 带截止：`每周一 9:30 到 12 月底` | + until |

中文数字（一二三…十、半）与「上午/下午/中午/晚上/凌晨/早/晚」都要支持，`15:00`/`15点`/`3 点半` 都要支持。
解析不出来时返回 `ok:false` + 候选，不允许抛异常。

## 5. 投递（不在插件里）

**到点投递归 DSH 的自动化任务**，插件没有调度器。

- 插件里唯一的定时器是「同步节拍」（`settings.syncIntervalMinutes`），和排期无关。
- 曾经的 `armDue` / `nextScheduleAt()` / `dueScheduleTasks()` / `markScheduleFired()` / `nudgeTask()`
  **全部删除**：它们只会让同一个点被投递两次（DSH 一次、插件一次）。
- `evaluateAutoStart()` 见到排期视图一律返回 `{start:false, reason:'由 DSH 自动化任务投递（…）'}`，
  这是「不要双开」的唯一执行点。
- 插件仍然管**飞书「按时执行 + 开始时间」**这条老链路：它没有 DSH 记录，走三档开关与
  `maxAutoStartPerRun`。
- 错过补偿、免打扰、工作时段、次数上限：DSH 的自动化任务不支持，写不进去就不假装支持
  （`toDshRequest()` 的 `warnings` 明说）。

## 6. AI 排期落地（`cove_plan_today`）

工具签名：

```jsonc
cove_plan_today({
  "action": "preview | commit",
  "plan": [ { "taskId": "…", "minutes": 90, "why": "P0 且今天截止" } ],  // 顺序即时间顺序
  "writeBack": true,          // commit 时把开始时间写回飞书原生字段
  "startFrom": "13:30"        // 可选：从此刻/指定时刻开始排
})
```

- 插件把 `plan` 按 `startFrom` + 工作时段 + 容量编译成**真正的时间块**（模型只给顺序与时长）；
- 校验：单块 ≤ 容量、总量 ≤ `dailyCapacityMinutes`、不跨免打扰、不排已完成任务；不通过就返回可解释的冲突清单，不落地；
- `commit`：每块写一条 `kind:'at'` 的本地 schedule；`writeBack=true` 时同时调桥接
  `set_task_time` 写飞书原生「开始时间/截止时间」，这样在飞书侧也看得见、`按时执行` 链路完全闭环；
- 返回：每块起止时间 + 下一次触发 + 被推迟/跳过的原因。

## 7. 工具与接口

### 模型工具

`cove_task_schedule`（新增，AI 化配置的唯一入口）

```jsonc
{
  "taskId": "…",                 // 不传 = 当前会话绑定的任务
  "action": "preview | set | clear | pause | resume | list",
  "when": "下周一早上九点半",     // 自然语言，插件编译
  "spec": { … },                 // 或者直接给 spec（模型自己算好时间时）
  "writeBack": false,            // set 时是否同步写飞书开始时间
  "dryRun": false
}
```

返回人话：`已排期「周报」：每周一 09:30（Asia/Shanghai），下次 2026-11-02 09:30。写回飞书：是。`

`cove_plan_today`：见 §6。

`cove_tasks` 每条任务多一行 `⏱ 每周一 09:30 · 下次 11-02 09:30`（有其他字段时保持一行内）。

### HTTP 接口（面板用）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/schedules` | `{items:[{taskId,title,spec,summary,nextAt,nextText,state,runs,lastReason}]}` |
| POST | `/api/tasks/schedule` | `{taskId, action, when?, spec?, writeBack?}` → `{ok, preview:{summary,nextAt,nextText,warnings}, task}` |
| GET | `/api/plan` | 返回本地候选池（不调模型）：今天可排的任务 + 容量 + 工作时段 |
| POST | `/api/plan/commit` | `{plan:[{taskId, minutes, why}], startFrom?, writeBack?}` |

### 设置（`settings.schedule`）

```jsonc
{
  "timeZone": "Asia/Shanghai",
  "workHours": { "start": "09:00", "end": "19:00" },
  "quietHours": [{ "start": "12:00", "end": "13:30" }],
  "missPolicy": "delay",          // delay | skip | next
  "graceMinutes": 30,
  "dailyCapacityMinutes": 360,
  "writeBackDefault": true
}
```

## 7.5 真相源：DSH 自动化任务

v0.13 起，「什么时候做」不再由插件自己保管，而是**写入并读取 DSH 的自动化任务**
（`@deepseek-ai/dsh-schedule`，宿主的 `ctx.schedule` 服务）。

- **没绑定会话就没有定时**：DSH 的自动化必须绑定会话，没会话投不出去，不退回本地排期。
- **一个会话只有一条自动化**：保存时多余的会被收敛，清除等于删掉该会话的全部记录。
- **归属**：老记录在 `row.sessionId`；`schedule_create` 建的带 `row.target.sessionId`。
  一律走 `recordSessionId(row)`——之前只认前者，导致「自动化在跑、卡片显示没定时」。
  两者都没有（`new` / `new_once`）不属于任何会话，不挂到卡片上。
- **视图**：`scheduleView(record)` 是卡片 / 工具 / HTTP 共用的唯一形状（字段表见 CONTRACT.md）。
  规则文案认 `rrule`（DSH 自动化任务的默认形态），认不出来原样给 `rrule <FREQ>`。
- **刷新**：`catalog()` 按 `recordSessionId` 分组进 10 秒缓存；`schedule/changed` 与写操作后强制刷新；
  `/api/state` **先 await 刷新再出快照**（fire-and-forget 会让首屏永远显示上一轮缓存）。
- **写**：`create()` / `update()`（带 `expected` 做 compare-and-set）/ `delete()`。
- **提示词**：`settings.schedule.automationPrompt`（默认「继续这条任务：先制定计划，然后按计划开始执行。」）。

0. **运行时间轴**（标题下、信息行之上）：一条 10px 淡线，一格一轮。
   正常轮次**只留线不留点**（成功静默），异常才凸出来：漏=红色缺口、迟到=黄色短杠、
   正在跑=蓝色脉冲条。有一段历史被裁剪时线改成虚线，不假装那段"正常"。
   数据 = 规则推算出的「应该跑的时刻表」× 宿主 deliveryHistory 的「实际投递」，
   相减才知道漏。认不出的规则（任意 cron）不硬推，只画确实收到的投递。
1. **任务卡片**：信息行加一枚排期 chip
   `⏰ 每周一 09:30 · 11-02`（无排期时显示淡色的 `＋ 定时`——**动作**，不是状态）。
   两个状态必须长得不一样：以前都用 `⏰ 定时`，「没设」和「设了但没读到」在卡片上无法区分。
   短文案的规则：**规则段 + 下次段**。规则段回答「多久一次 / 每周几」，下次段只写日期——
   几点已经在规则里，再写一遍就是同一份时间说两遍。一次性没有规则段，直接写
   `⏰ 明天 15:00`；跨年才写全 `YYYY-MM-DD`；同年的 `2026-` 一律省掉。
   已暂停用 `⏸️` 图标收尾；免打扰 / 只在哪段时段 / 到哪天为止放在悬停 title 里。
   点击弹出小面板：输入框（占位符「下周一早上九点半 / 截止前两小时」）+ 「预览」+「保存」+「清除」；
   预览行显示 `下次 2026-11-02 09:30（周一）· 每周一 09:30`，解析失败时把原话标红并给出示例。
2. **设置 → 时间自动化**：时区、工作时段、免打扰、错过策略、每日容量、默认写回飞书。
3. 全部文案中文，失败必须给原因（不静默）。

## 9. 测试

- `test/schedule.mjs`（纯函数）：上表每种输入 → 期望 spec；`nextFireAt` 的跨天/跨周/跨月/截止/最大次数；
  时区（Asia/Shanghai 与 America/New_York 的 DST）；免打扰与窗口推迟；错过补偿三种策略。
- `test/dshSchedule.mjs`：`rrule` → 人话（每小时/工作日/每月/认不出原样）、`recordSessionId`
  （sessionId / target / 都没有）、`scheduleView` 字段契约（一次性、上次投递、paused 恒 false）。
- `test/dshBridge.mjs`：卡片视图与 DSH 记录同步、视图里不再有本地触发字段。
- `test/meta.mjs`：`evaluateAutoStart` 在有排期视图时一律不开工（避免与 DSH 双投递）。
- `test/smoke.mjs` 扩：`cove_task_schedule` 预览/设置/清除 的返回话术；`/api/schedules` 形状。
- 真机：面板上排一条「1 分钟后」，确认到点开工（这条只人工验，不写进 CI）。

## 10. 不做的事（本轮）

- 不做多人共享排期 / 跨人资源平衡；
- 不做自动依赖推导（子任务顺序）——先留 `dependsOn` 字段，不落地调度；
- 不改飞书清单字段结构（DSH 自动化任务是权威，飞书时间只作为输入与展示）；
- 不改 `autoStartMode` 三档语义。
