/**
 * R567-01：/registry/items 与 /registry/recipes —— 模板目录。
 *
 * ## 前端怎么用这两个端点
 *
 * GameView 的 config store 把两条响应读成两张表（都以 entry.id 为键）：
 * - items：给背包/地上的物品模板查名字与图标（getItem / getItemName）；
 * - recipes：配方列表（getCookingRecipes / getRecipesUsingMaterial）。
 * 两边**唯一硬校验**是 entries 必须是数组（少一个字段就是「注册表响应缺少 entries」）。
 *
 * ## 为什么放能力与工位，而不是编商品
 *
 * 这座小镇没有食材、菜品、商品实例——编一道「红烧肉」会立刻出现在背包与烹饪面板里，
 * 而世界里根本没有这道菜，那是假数据。小镇真实拥有的是**能力**（code/review/…）
 * 与**工位种类**（desk/meeting/…），活动与工单都是按它们记账的：
 * - items：一种能力一条（工位与工单按能力匹配，一段活动按能力落账）；
 * - recipes：一种**有人真的干过**的工位一条（这一类工位要哪些能力、一次作业多久）。
 * 每条都带 extra_attributes.source，标明这是世界推导出来的，不是内容库里的道具表。
 *
 * ## 为什么不给工位种类出配方：没有样本就不编时长
 *
 * 配方上唯一的数字是 duration_minutes（一次作业多少分钟）。只按工位种类拍一个数
 * 就是编。所以只统计世界里**真的结束过**的活动时长（1 tick = 1 游戏分钟），
 * 取中位数；一个样本都没有的种类干脆不出条目——空态比假数字诚实。
 */

import type { WorldLike } from './types.js'

/**
 * 能力 → 中文。与 sim/skills.ts 的 CAPABILITY_LABEL 同源。
 *
 * 为什么这里留一份：适配层只许 import 契约层（protocol/boundaries.ts），
 * 不许伸手进内核；日志里的活动中文标签（logs.ts 的 activityLabelOf）也是同一处理方式。
 * 改标签时两处一起改。
 */
const CAPABILITY_LABEL: Readonly<Record<string, string>> = {
  code: '工程',
  review: '评审',
  research: '调研',
  compute: '实测',
  converse: '沟通',
  deliver: '交付',
  rest: '休息',
}

/** 能力在面板上的固定顺序（前端按 entries 顺序分组，乱序每次刷新都会跳）。 */
const CAPABILITY_ORDER: readonly string[] = ['code', 'review', 'research', 'compute', 'converse', 'deliver', 'rest']

/** 工位种类 → 中文。取值来自 domain/types.ts 的 StationKind，未知取值原样返回。 */
const STATION_LABEL: Readonly<Record<string, string>> = {
  desk: '工位',
  meeting: '会议室',
  server: '机房',
  mailroom: '收发室',
  lab: '实验室',
  breakroom: '休息间',
}

/** 注册表响应。entries 是前端唯一硬校验的字段。 */
export interface RegistryBody {
  entries: Record<string, unknown>[]
  version: number
}

const ITEM_PREFIX = 'xcity.capability.'

/** 能力在目录里的模板 id（配方的 ingredients 也指向它，两边必须同源）。 */
function capabilityTemplateId(capability: string): string {
  return ITEM_PREFIX + capability
}

function rankOf(capability: string): number {
  const index = CAPABILITY_ORDER.indexOf(capability)
  return index === -1 ? CAPABILITY_ORDER.length : index
}

function labelOf(capability: string): string {
  return CAPABILITY_LABEL[capability] ?? capability
}

/**
 * 按 (method, which) 选一张表。world 为 null 时给合法空表（前端能开面板）。
 */
export function projectRegistry(world: WorldLike | null, which: 'items' | 'recipes'): RegistryBody {
  if (world === null) return { entries: [], version: 1 }
  return which === 'items'
    ? { entries: capabilityEntries(world), version: 1 }
    : { entries: stationRecipes(world), version: 1 }
}

/** 世界里真的出现过哪些能力：工位声明的 + 活动落账的。 */
function capabilitiesOf(world: WorldLike): string[] {
  const seen = new Set<string>()
  for (const station of world.stations ?? []) {
    for (const capability of station.capabilities ?? []) {
      if (capability !== '') seen.add(capability)
    }
  }
  // 工位表缺失（老存档/外部世界）时退到活动落账的能力，别让目录整个空掉。
  for (const activity of world.activities ?? []) {
    if (typeof activity.skill === 'string' && activity.skill !== '') seen.add(activity.skill)
  }
  return [...seen].sort((a, b) => rankOf(a) - rankOf(b) || a.localeCompare(b))
}

function capabilityEntries(world: WorldLike): Record<string, unknown>[] {
  const stations = world.stations ?? []
  const activities = world.activities ?? []
  return capabilitiesOf(world).map((capability) => {
    const stationCount = stations.filter((station) => (station.capabilities ?? []).includes(capability)).length
    const activityCount = activities.filter((activity) => activity.skill === capability).length
    const label = labelOf(capability)
    return {
      id: capabilityTemplateId(capability),
      name: label,
      description: '小镇的能力单元「' + label + '」：工位按它匹配，一段活动按它落账。',
      // 前端拿 item_type 查配置里的图标表（REAL_CONFIG.item_type_display），
      // 取值必须是那 12 个之一；能力不是道具，落在 misc 最诚实。
      item_type: 'misc',
      shop_category: null,
      extra_attributes: {
        source: 'world.capability',
        capability,
        station_count: stationCount,
        activity_count: activityCount,
      },
    }
  })
}

/** 一段已结束活动的时长（分钟）；没有结束时间或时长非正就不算样本。 */
function minutesOf(activity: { startedAt: number; endsAt: number; endedAt?: number | undefined; status: string }): number | null {
  if (activity.status === 'active') return null
  const minutes = (activity.endedAt ?? activity.endsAt) - activity.startedAt
  return minutes > 0 ? minutes : null
}

function medianOf(samples: readonly number[]): number {
  if (samples.length === 0) return 0
  const sorted = [...samples].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0
  return Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2)
}

function stationRecipes(world: WorldLike): Record<string, unknown>[] {
  const stations = world.stations ?? []
  const activities = world.activities ?? []
  const kindOfStation = new Map(stations.map((station) => [station.id, station.kind]))
  const capabilitiesOfKind = new Map<string, string[]>()
  for (const station of stations) {
    const list = capabilitiesOfKind.get(station.kind) ?? []
    for (const capability of station.capabilities ?? []) {
      if (!list.includes(capability)) list.push(capability)
    }
    capabilitiesOfKind.set(station.kind, list)
  }
  // 只有真的有人在这些工位上干完过活，才知道「一次作业多久」——没有样本的种类不出条目。
  const durationsOfKind = new Map<string, number[]>()
  for (const activity of activities) {
    const stationId = (activity as { stationId?: string | null }).stationId
    if (typeof stationId !== 'string') continue
    const kind = kindOfStation.get(stationId)
    if (kind === undefined) continue
    const minutes = minutesOf(activity)
    if (minutes === null) continue
    const samples = durationsOfKind.get(kind) ?? []
    samples.push(minutes)
    durationsOfKind.set(kind, samples)
  }
  const kinds = [...durationsOfKind.keys()].sort((a, b) => a.localeCompare(b))
  return kinds.map((kind) => {
    const capabilities = (capabilitiesOfKind.get(kind) ?? []).sort((a, b) => rankOf(a) - rankOf(b) || a.localeCompare(b))
    const primary = capabilities[0] ?? 'code'
    const label = STATION_LABEL[kind] ?? kind
    return {
      id: 'xcity.station.' + kind,
      name: label + '作业',
      // 小镇不设熟练度门槛：配方面板按等级分组，全城一律第 1 级。
      required_proficiency_level: 1,
      duration_minutes: medianOf(durationsOfKind.get(kind) ?? []),
      // 产出即这条能力的工位作业；product_template_id 必须能在 items 里查到，否则前端算营养时会抛。
      product_template_id: capabilityTemplateId(primary),
      product_quantity: 1,
      ingredients: capabilities.map((capability) => ({
        template_id: capabilityTemplateId(capability),
        name: labelOf(capability),
        quantity: 1,
      })),
      extra_attributes: {
        source: 'world.station',
        station_kind: kind,
        sample_count: (durationsOfKind.get(kind) ?? []).length,
      },
    }
  })
}
/**
 * 流程 8：GET /registry/:id —— 单条目录详情。
 *
 * 前端只按 id 查一条（物品详情/配方详情共用）。返回里同时给 entry 与 entries，
 * 是因为两个调用点一个读单条、一个读列表；两者同源，不会出现"详情有、列表没有"。
 * 查不到就明确说查不到（code + message），不要回 200 + {} 让前端猜。
 */
export function projectRegistryEntry(world: WorldLike | null, id: string): Record<string, unknown> {
  const entry = [...projectRegistry(world, 'items').entries, ...projectRegistry(world, 'recipes').entries]
    .find((candidate) => candidate.id === id) ?? null
  if (entry === null) {
    return { entry: null, entries: [], version: 1, code: 'registry_entry_not_found', message: '目录里没有这条：' + id }
  }
  return { entry, entries: [entry], version: 1 }
}
