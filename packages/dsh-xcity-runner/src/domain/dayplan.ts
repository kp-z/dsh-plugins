/**
 * R573：作息表——"一个人的一天"。
 *
 * ## 它解决的是哪件事
 *
 * 之前五个居民**全天都在办公室**：活动在换（work/study/meal/social），地点从来没换过。
 * 根因不在选择器写得不好，而是**选择器里没有"场所"这个概念**：
 * `sim/life.ts` 挑站点时只认 `station.placeId === agent.placeId`，
 * 而世界里的站点全在默认场所（办公室），于是"吃饭/睡觉/社交"只能在办公室里完成。
 *
 * 所以先要有"作息"：一天里哪一段该干什么、该在哪一类地方。有了它，
 * 选择器才能说出"现在该回公寓睡觉 / 去餐馆吃饭 / 去健身房放松"，跨场所出行才有意义。
 *
 * ## 为什么放在 domain，而不是 sim/life.ts
 *
 * 两个地方都要读同一份作息：
 * - `sim/life.ts`：此刻该做什么；
 * - `world/create.ts`：**开局**把人放在各自该在的地方（不是五个人都站在办公室）。
 *
 * `world` 按边界规则不许 import `sim`，但两层都可以 import `domain`。
 * 而这张表**是纯数据 + 纯函数**（不看 World、不看内容库、无随机），正好是 domain 的本分
 * ——与 `DEFAULT_NEEDS` 同类。
 *
 * ## 不新增状态机概念
 *
 * `DayPart` 只是"这一段时间该干什么"的标签，不落档、不进 `AgentState`；
 * 它最终被折成既有的 `ActivityPurpose`（meal/rest/sleep/social/work/study）+ 一个场所。
 * 所以存档 schema、事件、前端词表都不用动。
 */

/**
 * 一天里的一段时间在干什么。
 *
 * - `sleep`：睡觉（夜里）；
 * - `meal`：吃饭（三餐，到点就吃，不等饿）；
 * - `work`：上班；
 * - `study`：学习/充电；
 * - `social`：社交（傍晚以后）；
 * - `leisure`：放松（健身、海滩、午间散步）。
 */
export type DayPart = 'sleep' | 'meal' | 'work' | 'study' | 'social' | 'leisure'

/**
 * 这个时段该在哪一类地方。
 *
 * **是"类"，不是 place id**：一座城里有几个餐馆、几个娱乐场所是内容的事，
 * 由调用方按 `placeRoleOf` 把类映射回具体场所。所以这张表不认识任何 place id。
 */
export type PlaceRole = 'home' | 'work' | 'food' | 'leisure'

/** 作息表的一行：从第 `from` 分钟起，做 `part`，去 `place` 那一类地方。 */
export interface DayRow {
  /** 一天的起点分钟数（0–1439）。行按 from 升序排列，最后一行管到 24:00。 */
  readonly from: number
  readonly part: DayPart
  readonly place: PlaceRole
}

/** 一份作息表（一整天的分段，必须完整覆盖 0–1440）。 */
export type DayPlan = readonly DayRow[]

/** 一天有多少分钟。常量的家在这里，调用方不要各写一份 1440。 */
export const DAY_MINUTES = 1440

/**
 * 常规作息。**它同时是 `isWorkMinute` / `isNightMinute` 的基准**（见 `sim/life.ts`），
 * 所以这两条老判定仍然指向同一份表，不会出现两份"上班时段"。
 *
 * 分段的粒度是**半天到几小时**，不是"一小时换一次"：每个场所之间要走 30 分钟，
 * 半小时一段的作息会变成"去餐馆吃一口就跑"。所以三餐各占 1~2 小时（含路上），
 * 上午/下午各一整块班，晚上一整块社交。
 */
const REGULAR: DayPlan = [
  { from: 0, part: 'sleep', place: 'home' }, // 00:00–07:00 睡觉
  { from: 7 * 60, part: 'meal', place: 'food' }, // 07:00–09:00 早饭（含通勤）
  { from: 9 * 60, part: 'work', place: 'work' }, // 09:00–12:00 上午班
  { from: 12 * 60, part: 'meal', place: 'food' }, // 12:00–14:00 午饭
  { from: 14 * 60, part: 'work', place: 'work' }, // 14:00–18:00 下午班
  { from: 18 * 60, part: 'meal', place: 'food' }, // 18:00–19:00 晚饭
  { from: 19 * 60, part: 'social', place: 'leisure' }, // 19:00–22:00 社交
  { from: 22 * 60, part: 'study', place: 'home' }, // 22:00–23:00 睡前学一会儿
  { from: 23 * 60, part: 'sleep', place: 'home' }, // 23:00 睡到次日 07:00
]

/** 早班型：起得早、下班早，夜里社交也早。 */
const EARLY: DayPlan = [
  { from: 0, part: 'sleep', place: 'home' }, // 00:00–06:00
  { from: 6 * 60, part: 'meal', place: 'food' }, // 06:00–08:00 早饭
  { from: 8 * 60, part: 'work', place: 'work' }, // 08:00–12:00
  { from: 12 * 60, part: 'meal', place: 'food' }, // 12:00–13:30 午饭
  { from: 13 * 60 + 30, part: 'work', place: 'work' }, // 13:30–17:00
  { from: 17 * 60, part: 'meal', place: 'food' }, // 17:00–18:00 晚饭
  { from: 18 * 60, part: 'social', place: 'leisure' }, // 18:00–21:00 社交
  { from: 21 * 60, part: 'study', place: 'home' }, // 21:00–22:00
  { from: 22 * 60, part: 'sleep', place: 'home' }, // 22:00 睡到次日 06:00
]

/**
 * 晚睡型：起得晚、下班晚，**午夜还在外面**。
 *
 * 这一份不只是"作息不同"：它让开局那一眼就不是"所有人都在同一个地方"——
 * 00:00 常规/早班的人已经睡了，晚睡的人才刚在外面坐下。
 */
const LATE: DayPlan = [
  { from: 0, part: 'social', place: 'leisure' }, // 00:00–01:00 还在外面
  { from: 1 * 60, part: 'sleep', place: 'home' }, // 01:00–09:00
  { from: 9 * 60, part: 'meal', place: 'food' }, // 09:00–10:30 早饭
  { from: 10 * 60 + 30, part: 'work', place: 'work' }, // 10:30–13:00
  { from: 13 * 60, part: 'meal', place: 'food' }, // 13:00–14:30 午饭
  { from: 14 * 60 + 30, part: 'work', place: 'work' }, // 14:30–19:00
  { from: 19 * 60, part: 'meal', place: 'food' }, // 19:00–20:00 晚饭
  { from: 20 * 60, part: 'social', place: 'leisure' }, // 20:00–23:00 社交
  { from: 23 * 60, part: 'study', place: 'home' }, // 23:00 学到次日 01:00
]
/**
 * 全部作息，**顺序有意义**：`planOf` 按下标轮排，所以第一个（常规）落在 `agent-1` 身上。
 * 这一点不只是"看起来整齐"：`isWorkMinute`/`isNightMinute` 钉的就是常规作息，
 * 而黄金测试、作息测试都以 `agent-1` 为观察对象——两者必须是同一个人的同一份表。
 */
export const DAY_PLANS: readonly DayPlan[] = [REGULAR, EARLY, LATE]

/**
 * R655：**周末**。用的仍然是既有的 part（sleep/meal/study/social/leisure），没有新概念 ——
 * 只是这一天不上班。
 *
 * 为什么值得：现在每天都是同一个模板，日子过得没有"周"的感觉；
 * 一个城市真正的节奏里，周末街上的人和平时不一样。这里只改**哪一份表**，不改任何决策。
 */
const WEEKEND: DayPlan = [
  { from: 0, part: 'sleep', place: 'home' }, // 00:00–08:00 睡懒觉
  { from: 8 * 60, part: 'meal', place: 'food' }, // 08:00–10:00 早饭
  { from: 10 * 60, part: 'leisure', place: 'leisure' }, // 10:00–13:00 出门逛
  { from: 13 * 60, part: 'meal', place: 'food' }, // 13:00–14:30 午饭
  { from: 14 * 60 + 30, part: 'leisure', place: 'leisure' }, // 14:30–18:00 下午继续在外面
  { from: 18 * 60, part: 'meal', place: 'food' }, // 18:00–19:00 晚饭
  { from: 19 * 60, part: 'social', place: 'leisure' }, // 19:00–22:00 社交
  { from: 22 * 60, part: 'study', place: 'home' }, // 22:00–23:00 看看书
  { from: 23 * 60, part: 'sleep', place: 'home' }, // 23:00 睡
]

/** 第几天算周末：以世界日序取模，6/0 两天（周六、周日各一周一次）。 */
export function isWeekendDay(dayNumber: number): boolean {
  const day = ((Math.floor(dayNumber) % 7) + 7) % 7
  return day === 6 || day === 0
}

/** 常规作息（对外只读；`sim/life.ts` 用它派生上班/夜里两条老判定）。 */
export const STANDARD_PLAN: DayPlan = REGULAR

/** `agent-3` → 3。不是这个形状的 id（外部导入的居民）返回 null。 */
const AGENT_NUMBER = /^agent-(\d+)$/

/**
 * 这个居民用第几份作息。
 *
 * **按序轮排，不抽签**：同一天里五个人的作息互相错开是"排班"，不是运气。
 * 用 id 里的序号（而不是哈希）是为了让轮排**均衡**——哈希会有三个人撞在同一天，
 * 于是"错峰上下班"就变成了"三个人一起上下班"。
 *
 * 外面的居民（id 不是 `agent-N`）用 id 的字符和兜底，同一 id 永远同一份作息。
 */
export function planIndexOf(agentId: string): number {
  const match = AGENT_NUMBER.exec(agentId)
  const base = match === null ? hashOf(agentId) : Math.max(0, Number(match[1]) - 1)
  return base % DAY_PLANS.length
}

/**
 * 这个居民的作息表。
 *
 * @param dayNumber - 世界日序（1 起）。给了就按"周末不上班"切换；不给就是平日的表，
 *   老调用点（角色出生地）不需要知道日期。
 */
export function planOf(agentId: string, dayNumber?: number): DayPlan {
  if (dayNumber !== undefined && isWeekendDay(dayNumber)) return WEEKEND
  return DAY_PLANS[planIndexOf(agentId)] ?? STANDARD_PLAN
}

/** 世界日序：1 tick = 1 游戏分钟，第 0 天从 0 开始。 */
export function dayNumberAt(tick: number): number {
  return Math.floor(Math.max(0, Math.floor(tick)) / DAY_MINUTES) + 1
}

/** 稳定的字符串哈希（同 id 同值；只用来给外面的居民挑作息，不参与决策随机）。 */
function hashOf(text: string): number {
  let hash = 0
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) % 1_000_003
  return hash
}

/**
 * 第 `minute` 分钟落在哪一行。
 *
 * 行按 from 升序，最后一行管到 24:00；`minute` 先夹进 [0, 1440)，所以跨天的 tick 也能问。
 */
/**
 * 第 minute 分钟落在哪一行，这一行又管到第几分钟。
 *
 * 多返回一个 until，是因为选择器还要回答另一个问题：**这一趟出城值不值**——
 * 剩 5 分钟就换段了，没必要走 30 tick 的路去餐馆。
 */
export function slotAt(plan: DayPlan, minute: number): { readonly row: DayRow; readonly until: number } {
  const at = ((Math.floor(minute) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES
  let index = 0
  for (let i = 0; i < plan.length; i += 1) {
    const row = plan[i]
    if (row === undefined || row.from > at) break
    index = i
  }
  const row = plan[index]
  const next = plan[index + 1]
  // 表必须非空（DAY_PLANS 里三份都是硬编码的整表）；真出现空表，宁可说"在睡觉"也不崩。
  return {
    row: row ?? { from: 0, part: 'sleep', place: 'home' },
    until: next === undefined ? DAY_MINUTES : next.from,
  }
}

export function rowAt(plan: DayPlan, minute: number): DayRow {
  return slotAt(plan, minute).row
}

/** 这个居民的作息在第 `minute` 分钟落在哪一行。 */
export function rowOf(agentId: string, minute: number): DayRow {
  return rowAt(planOf(agentId), minute)
}

/**
 * 某一份作息里，`part` 占据的时间窗（分钟，[from, to)）。
 *
 * 用途是把老判定（`isWorkMinute` / `isNightMinute`）**从同一份表派生**出来：
 * 上班时段与夜里时段只能有一个来源，否则两份数字迟早对不上。
 */
export function windowsOf(plan: DayPlan, part: DayPart): readonly (readonly [number, number])[] {
  const windows: [number, number][] = []
  for (let i = 0; i < plan.length; i += 1) {
    const row = plan[i]
    if (row === undefined || row.part !== part) continue
    const next = plan[i + 1]
    windows.push([row.from, next === undefined ? DAY_MINUTES : next.from])
  }
  return windows
}

/**
 * 前端资产名 → 场所角色。
 *
 * 键就是 `DEFAULT_CIRCUIT` 里那六张图（`adapters/slowvale/stage.ts` 的 asset）。
 * 表里没有的资产退回下面的关键词匹配，再匹配不到就是"说不清是哪类地方"——
 * 返回 null，调用方于是**退回老行为**（所有活动在当前场所做）。宁可不动，也不要猜错。
 */
const ASSET_ROLES: Readonly<Record<string, PlaceRole>> = {
  company: 'work',
  home_public: 'home',
  // R660：住宅户型（各自的家）。缺了这几条，新加的房子认不出是"家"。
  unit_one_bedroom: 'home',
  unit_two_bedroom: 'home',
  unit_three_bedroom: 'home',
  bedroom: 'home',
  convenience_store: 'food',
  restaurant: 'food',
  gym: 'leisure',
  beach: 'leisure',
}

/** 资产名对不上时按 id / 名字里的关键词认（外部内容包的地图未必叫 company/beach）。 */
const KEYWORD_ROLES: readonly (readonly [RegExp, PlaceRole])[] = [
  [/office|company|workplace|studio/iu, 'work'],
  [/apartment|home|residence|house/iu, 'home'],
  [/restaurant|market|cafe|store|shop|diner/iu, 'food'],
  [/gym|beach|park|cinema|bar|club/iu, 'leisure'],
]

/**
 * 这个场所是哪一类地方（睡觉的家 / 上班的办公室 / 吃饭的店 / 放松的去处）。
 *
 * 认不出来 → null。这不是缺陷而是口径：`scene.default-town` 这种"一整张小地图就是全部"
 * 的老地方本来就不该被切成几类，它的人就该在原地生活（老行为）。
 */
export function placeRoleOf(place: {
  readonly id: string
  readonly name?: string | undefined
  readonly asset?: string | undefined
}): PlaceRole | null {
  const byAsset = place.asset === undefined ? undefined : ASSET_ROLES[place.asset]
  if (byAsset !== undefined) return byAsset
  const text = place.id + ' ' + (place.name ?? '')
  for (const entry of KEYWORD_ROLES) {
    if (entry[0].test(text)) return entry[1]
  }
  return null
}