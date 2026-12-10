/**
 * world 内核 → Slow Vale 快照/场景 的投影。
 *
 * ## 这一层为什么必须存在
 *
 * 我们内核对"世界"的定义（tick / station / task / path）和前端的定义
 * （cursor / place / presence / actors / visual_timeline）毫无关系。
 * 把两者搅在一起，任何一边改字段都会连累另一边；所以投影单独成一层，
 * 输入是只读世界，输出是纯数据，**没有任何 IO**，可以直接单测。
 *
 * ## 字段为什么长这样
 *
 * 全部来自 GameView.js 里 an() 校验器与 applyPayload() 的读取代码（见
 * slowvale-mirror/docs/MOCK-BACKEND.md 的"世界快照契约"）。几条容易踩的：
 * - protocol_version 必须等于 76；
 * - cursor.epoch 必须是**字符串**，seq 是非负整数；
 * - role_presences 读的是 location.place_id，不是 scene；
 * - clock 必须带 day_number 与 current_datetime（前端拿它推日期）。
 */
import type { WorldAgentLike, WorldLike } from './types.js'
import { activityLabelOf, activityTypeOf, logHeadOf, logNoticesOf } from './logs.js'
import { DEFAULT_CIRCUIT, type loadOfficeDesks } from './stage.js'
import { sceneKeyOf } from './scene-key.js'
import { SLOWVALE_PROTOCOL_VERSION, TICKS_PER_GAME_MINUTE } from './types.js'
import { gameClockOf } from './game-clock.js'
import { backgroundCardOf } from './personality.js'
import type { SmsReplyState } from './sms.js'
import { projectPlayerNote, type NoteStore } from './notes.js'

/** 投影参数（世界 id / 玩家角色 / 默认地点 / 起始日历）。 */
export interface ProjectOptions {
  worldId: string
  viewerRoleId: string
  place: string
  /**
   * 现实时间锚点（YYYY-MM-DD）：world.created_at / role.last_active_at 这类**现实**时间用它。
   * R565-02：游戏时间不走它——游戏历固定第 1 天 = 0001-01-01（见 game-clock.ts）。
   */
  startDate: string
  /** 只暴露一个地点（调试用：排除多场景互相干扰）。 */
  singlePlace?: boolean
  /** 桥提供的实时水位；独立投影没有连接时使用世界 tick。 */
  realtimeSeq?: number | undefined
  officeDesks?: ReturnType<typeof loadOfficeDesks> | undefined
  /**
   * 短信信号：最后一条消息行号与未读数（前端靠它们判断要不要重拉线程）。
   * R537：外加世界侧结论 `reply`（这一句到底等到没有），前端不读。
   */
  phone?: { rowId: number; unread: number; reply?: SmsReplyState | null } | undefined
  /** 流程 2：便利贴存储；快照在 role.player_note 里回当前有效的一条。 */
  notes?: NoteStore | undefined
}

/** 同名同种子的世界可能共用 id；创建时刻在存档内，重开才切换日志 epoch。 */
export function epochOf(world: Pick<WorldLike, 'id' | 'createdAt'>): string {
  return 'epoch-' + world.id + (world.createdAt === undefined ? '' : '-' + world.createdAt) + '-feed3'
}

/** 由 tick 推游戏时间。一天 = MINUTES_PER_DAY 个 tick；日历见 game-clock.ts（第 1 天 = 0001-01-01）。 */
export function clockOf(world: WorldLike): {
  paused: boolean
  day_number: number
  day_of_week: number
  modern_time: string
  game_time: Record<string, unknown>
  current_datetime: string
  minute: number
} {
  const clock = gameClockOf(world.tick * TICKS_PER_GAME_MINUTE)
  // R674：星期几必须和作息表用同一把尺子。
  // 作息判断是 isWeekendDay(dayNumber) → dayNumber % 7 ∈ {0,6}；
  // 而这里原来算的是 (dayIndex + 4) % 7 —— 21 天里有 6 天对不上：
  // 模拟里全城在过周末，HUD 上却显示周二。改成 (dayIndex + 1) % 7（= dayNumber % 7）。
  // R678：星期几的**名字**才是判据。页面实测：day_number 100 → 显示「周三」，
  // 说明前端的映射是 0=周一 … 5=周六 6=周日；而作息表的周末是 dayNumber % 7 ∈ {0,6}
  //（= 周日 和 周一）。要把这两个对齐，下发值必须满足：休息日的值落在 {5,6}。
  // dayIndex % 7 正好满足：dayNumber%7=0 → 6（周日）、=6 → 5（周六）。
  // 上一版写成 (dayIndex+1)%7，数字上"看起来对齐"，实际把周末挪到了周二。
  const dayOfWeek = clock.dayIndex % 7
  return {
    paused: world.paused === true,
    day_number: clock.dayNumber,
    day_of_week: dayOfWeek,
    // 前端读的是 clock.game_time.*（HUD 的 gameTime 是它的投影）
    game_time: {
      day_number: clock.dayNumber,
      day_of_week: dayOfWeek,
      modern_time: clock.modernTime,
      minute_of_day: clock.minuteOfDay,
      current_datetime: clock.currentDatetime,
    },
    modern_time: clock.modernTime,
    current_datetime: clock.currentDatetime,
    minute: clock.minuteOfDay,
  }
}

/** 朝向角（弧度）→ 像素精灵的四向。 */
function facingOf(radians: number | undefined): string {
  if (typeof radians !== 'number' || !Number.isFinite(radians)) return 'down'
  const x = Math.cos(radians)
  const y = Math.sin(radians)
  if (Math.abs(x) > Math.abs(y)) return x >= 0 ? 'right' : 'left'
  return y >= 0 ? 'down' : 'up'
}

/** 角色在城里的落点。没有 station 的人先放在默认地点。 */

/** 角色头顶的「正在做什么」；没有活动就不给字段（前端据此决定画不画徽章）。 */
/** tick -> 游戏时间（ISO）。1 tick = 1 游戏分钟，与 clockOf 同一套换算。 */
function gameTimeAt(tick: number): string {
  return gameClockOf(tick).currentDatetime
}

/**
 * 角色头顶的「正在做什么」。
 *
 * 进度是**前端自己算的**（bundle 里的 ev()）：
 *   progress = clamp((progress_elapsed_seconds + (now - anchor)/1000) / duration_seconds)
 * 所以这里只要把三个锚点字段给对，进度条就会自己动——不需要额外的推送。
 */
function activeActivityOf(world: WorldLike, agent: WorldAgentLike): Record<string, unknown> | undefined {
  const activities = world.activities
  if (activities === undefined) return undefined
  const id = (agent as { activityId?: string }).activityId
  const live = activities.find((item) => item.id === id && item.status === 'active')
  if (live === undefined) return undefined
  const purpose = live.purpose ?? agent.activityPurpose
  const label = activityLabelOf(live.kind, purpose)
  const activity = {
    activity_type: activityTypeOf(live.kind, live.skill, purpose),
    name: label,
    description: live.taskAttemptId === undefined ? label : live.trigger?.text ?? label,
  }
  if (live.taskAttemptId !== undefined) return activity
  // 1 tick = 1 游戏分钟 = 60 游戏秒。
  const durationSeconds = Math.max(1, (live.endsAt - live.startedAt) * 60)
  return {
    ...activity,
    duration_seconds: durationSeconds,
    progress_elapsed_seconds: 0,
    progress_anchor_game_time: gameTimeAt(live.startedAt),
  }
}

export function publicStatusOf(world: WorldLike, agent: WorldAgentLike): Record<string, unknown> {
  const activity = activeActivityOf(world, agent)
  return activity === undefined ? { status: 'offline' } : { status: 'online', active_activity: activity }
}

/** 场所 id -> 前端场景资源键（presence.scene 必须是资源键，不是 place id）。 */
function assetOfPlace(world: WorldLike, placeId: string): string {
  const place = world.places?.find((candidate) => candidate.id === placeId)
  return place === undefined ? sceneKeyOf(placeId) : place.asset
}

export function officeDeskOf(world: WorldLike, agent: WorldAgentLike, opts: ProjectOptions, station: string | null | undefined) {
  if (!station || assetOfPlace(world, agent.placeId ?? opts.place) !== 'company') return undefined
  return opts.officeDesks?.get(station)
}

// R496-02：同一个坐点承载实时动作、角色 presence 和刷新快照。
export function deskVisualState(id: string) {
  return { body: { action: 'work', work_kind: 'programming', at: { kind: 'pose', id } } }
}

function actorPlacement(world: WorldLike, agent: WorldAgentLike, opts: ProjectOptions) {
  const placeId = agent.placeId ?? opts.place
  const desk = officeDeskOf(world, agent, opts, agent.station)
  const location = { place_id: placeId, x: desk?.x ?? agent.position?.x ?? 0, y: desk?.y ?? agent.position?.z ?? 0 }
  return { location, visual: desk === undefined ? undefined : deskVisualState(desk.id) }
}

function presenceOf(world: WorldLike, agent: WorldAgentLike, opts: ProjectOptions, asset: string): Record<string, unknown> {
  const { location, visual } = actorPlacement(world, agent, opts)
  // HUD 的同场景列表直接读 presence 上的 name/gender/appearance/titles，
  // 少任何一个都会在渲染时抛（"reading 'map'" 就是 titles 缺失）。
  return {
    role_id: agent.id,
    name: agent.name,
    gender: 'male',
    appearance: appearanceOf(agent),
    titles: [],
    scene: asset,
    location: { ...location, facing: facingOf(agent.facing) },
    visual_state: visual ?? {},
  }
}

/**
 * R616：城市地图的"在场名单"（GET /game/map/presences）。
 *
 * 前端 MapSurface 用它填 `roster`：
 * ```
 * const r = presences.map(p => ({ [p.place_id]: [p.name] }))   // 街区摘要
 * 详情页: E.roster[id].place_id / .name / .gender
 * ```
 * 注意 `place_id` 是**顶层字段**（不是 location.place_id）：之前这个接口写死返回
 * `{presences: []}`，于是场所详情永远是"现在没有人在这里"，而街区人数却是 4。
 */
export function presencesForMap(world: WorldLike): { presences: Array<Record<string, unknown>> } {
  return {
    presences: world.agents.map((agent) => ({
      role_id: agent.id,
      name: agent.name,
      gender: 'male',
      appearance: appearanceOf(agent),
      place_id: agent.placeId,
    })),
  }
}

/**
 * 地点拓扑。
 *
 * 前端拿 place_id 去场景规则表里查资源；查不到会走兜底（画占位房间）并报
 * "place.name 未登记"。所以这里必须用规则表命中得了的 id，并且给出人看的名字。
 */
/** R597：街区（城市地图上可点的那几片）。id 稳定，别随手改——地图位置表按它索引。 */
/**
 * R611：街区 id 是前端**写死**的，必须一模一样，否则地图上就是六个「某处」且点不开。
 *
 * 出处（前端产物 GameView 里的静态表，行首 `Ps=1600,ks=1120,Zr={residential:…}`）：
 * positions 的键是 `place:residential|commercial|downtown|office|outdoor|agriculture`，
 * 图标分别是 apartment/shop/downtown/office/park/farm。
 * 名字由后端拓扑提供——所以我们只要按这套 id 建街区，地图就会显示真名、能点进去、
 * 并且按 parent_id 汇总每片街区的人数。
 */
const DISTRICTS = [
  { id: 'place:office', name: '办公区', x: 1310, y: 345, icon: 'office', scene: 'office_street' },
  { id: 'place:residential', name: '住宅区', x: 260, y: 944, icon: 'apartment', scene: 'residential_street' },
  { id: 'place:commercial', name: '商业区', x: 265, y: 350, icon: 'shop', scene: 'commercial_street' },
  { id: 'place:downtown', name: '市中心', x: 795, y: 804, icon: 'downtown', scene: 'downtown_street' },
  { id: 'place:outdoor', name: '户外', x: 851, y: 1080, icon: 'park', scene: 'park' },
  { id: 'place:agriculture', name: '农业区', x: 1350, y: 944, icon: 'farm', scene: 'agriculture_street' },
] as const

/** 场所 → 街区。地图的分组与"这片有多少人"都靠它。 */
const DISTRICT_OF: Record<string, string> = {
  'place:office.tech_company_1': 'place:office',
  'place:residential.apartment_1': 'place:residential',
  'place:residential.apartment_2': 'place:residential',
  'place:residential.apartment_3': 'place:residential',
  'place:residential.apartment_4': 'place:residential',
  'place:residential.apartment_5': 'place:residential',
  'place:residential.mini_market': 'place:residential',
  'place:commercial.city_restaurant': 'place:commercial',
  'place:downtown.city_gym': 'place:downtown',
  'place:outdoor.sunset_beach': 'place:outdoor',
}

/** R603：地图图标类型（前端 r4 表：apartment/office/shop/downtown/park/farm）。 */
const MAP_TYPE: Record<string, string> = {
  'place:office.tech_company_1': 'office',
  'place:residential.apartment_1': 'apartment',
  'place:residential.apartment_2': 'apartment',
  'place:residential.apartment_3': 'apartment',
  'place:residential.apartment_4': 'apartment',
  'place:residential.apartment_5': 'apartment',
  'place:residential.mini_market': 'shop',
  'place:commercial.city_restaurant': 'downtown',
  'place:downtown.city_gym': 'downtown',
  'place:outdoor.sunset_beach': 'park',
}

/** R603：六个场所在城市地图上的百分比位置。 */
const MAP_XY: Record<string, readonly [number, number]> = {
  'place:office.tech_company_1': [26, 30],
  'place:residential.apartment_1': [70, 26],
  // R660：住宅区里排开，别五个点叠在一起（叠了就只点得到一个）。
  'place:residential.apartment_2': [62, 18],
  'place:residential.apartment_3': [78, 18],
  'place:residential.apartment_4': [62, 34],
  'place:residential.apartment_5': [78, 34],
  'place:residential.mini_market': [70, 42],
  'place:commercial.city_restaurant': [30, 66],
  'place:downtown.city_gym': [72, 62],
  'place:outdoor.sunset_beach': [50, 86],
}

function districtOf(placeId: string): string | null {
  return DISTRICT_OF[placeId] ?? null
}

export function placesOf(place: string, single = false): Record<string, Record<string, unknown>> {
  const places: Record<string, Record<string, unknown>> = {
    home_public: { place_id: 'home_public', scene: 'home_public', name: '家', full_name: '家', place_type: 'compound', parent_id: null },
    world_map: { place_id: 'world_map', scene: 'world_map', name: '城市地图', place_type: 'compound', parent_id: null },
  }
  // place_type 是前端硬校验的（未登记的类型会直接抛错），
  // 合法值：self / venue / building / courtyard / unit / bedroom / compound。
  const kinds: Record<string, string> = {
    // R614：街区点进去只列"场景型"地点；building 不是场景，于是"办公区 0 处地点"。
    // 办公室本身就是一个能进的场景（company），按 venue 登记。
    'place:office.tech_company_1': 'venue',
    'place:residential.apartment_1': 'unit',
    'place:residential.apartment_2': 'unit',
    'place:residential.apartment_3': 'unit',
    'place:residential.apartment_4': 'unit',
    'place:residential.apartment_5': 'unit',
    'place:residential.mini_market': 'venue',
    'place:commercial.city_restaurant': 'venue',
    'place:downtown.city_gym': 'venue',
    'place:outdoor.sunset_beach': 'venue',
  }
  for (const spec of DEFAULT_CIRCUIT) {
    places[spec.id] = {
      place_id: spec.id,
      // 拓扑里的 scene 是**场景资源键**（前端用它找地图），不是 place id
      scene: sceneKeyOf(spec.id),
      // R614：前端地点名取的是 **full_name**（getLocationDisplay().name），
      // 只给 name 时短名正常、全名是 undefined → 地图上六个点全显示「某处」。
      name: spec.label,
      full_name: spec.label,
      asset: spec.asset,
      place_type: kinds[spec.id] ?? 'venue',
      // R603：地图点位。前端把 place 条目当坐标表用（positions 由拓扑推出），
      // 没有 x/y 时点位只能落回兜底值、名字也聚不出来。
      x: MAP_XY[spec.id]?.[0] ?? 50,
      y: MAP_XY[spec.id]?.[1] ?? 50,
      // 前端用 type 选地图图标：apartment / office / shop / downtown / park / farm。
      type: MAP_TYPE[spec.id] ?? 'shop',
      // R597：城市地图按 **district → place** 的父子关系画街区。
      // 原来全是 parent_id: null，于是地图一个街区都聚不出来（"0 片街区"、节点名回落"某处"）。
      parent_id: districtOf(spec.id),
    }
  }
  // R597：地图需要一层 district。它们不是场景（place_type: district → isScene:false），
  // 只用来分组与统计；没有它们，上图的节点既没有名字也点不开。
  for (const district of DISTRICTS) {
    places[district.id] = {
      place_id: district.id,
      // 街区本身就是一个可进入的场景（街道）：地图点进去看到的是这条街，
      // 场所（办公室/公寓/便利店…）挂在它下面。
      scene: district.scene,
      name: district.name,
      full_name: district.name,
      place_type: 'venue',
      parent_id: 'world_map',
      // R603：街区自己也要点位与图标——地图画的就是它，缺了就落回兜底点位（"某处"）。
      x: district.x,
      y: district.y,
      type: district.icon,
    }
  }
  places['world_map'] = { ...places['world_map']!, place_type: 'compound', parent_id: null }
  // R615：**每条地点都要有 id 字段**。前端聚合人数是这样走的：
  //   for (const [placeId, n] of Object.entries(placeCounts)) { let e = places[placeId]; while (e) { sum[e.id] += n; e = places[e.parent_id] } }
  // 缺 id 时 sum[undefined] 一直累加，街区永远是 0 人、点进去也列不出地点。
  for (const [key, entry] of Object.entries(places)) {
    if (entry['id'] === undefined) entry['id'] = key
  }
  if (single) {
    return {
      [place]: places[place] ?? { place_id: place, scene: sceneKeyOf(place), name: place, place_type: 'venue', parent_id: null },
    }
  }
  if (places[place] === undefined) {
    places[place] = { place_id: place, scene: place, name: place, place_type: 'venue', parent_id: null }
  }
  return places
}

/**
 * 外观八件套：前端两处都按它选图（GameView 画世界精灵，PersonalityPicker 画头像），
 * 少一件就合成不出精灵。取值域是前端图集定的，不是随便填：
 * - skin 1..9（`Body_1..9` / `PG_Skin_32x32_1..9`）；
 * - eyes 1..7（GameView 的瞳色表）；
 * - hair_style 1..29（映射成 short/long/unkept/tuft/balding，5/27/28/29 自带草帽）；
 * - hair_variant 1..7（发色）；
 * - outfit_style 1..33、outfit_variant 1..3（每种款式至少三个变体）；
 * - accessory_* 允许 null（前端遇到 null 就不画饰品）。
 */
interface Appearance {
  skin: number
  eyes: number
  hair_style: number
  hair_variant: number
  outfit_style: number
  outfit_variant: number
  accessory_style: number | null
  accessory_variant: number | null
}

/** 图集里每层的取值个数（见 Appearance 的注释）。 */
const SKIN_COUNT = 9
const EYE_COUNT = 7
const HAIR_STYLE_COUNT = 29
const HAIR_VARIANT_COUNT = 7
const OUTFIT_STYLE_COUNT = 33
const OUTFIT_VARIANT_COUNT = 3

/**
 * R566-01：按角色确定性生成外观（原来全城共用一个常量，五个人是同一张脸）。
 *
 * 三条约束一起决定了这个做法：
 * - 重启/重连不能换脸 → 不能用随机数，只能从 id 派生；
 * - 五个人不能撞脸 → 不能只按职业取固定值，也不能用会撞的 hash 当主键；
 * - 前端按皮肤/瞳色/发型/发色选图 → 这四样只要有一件不同，画出来就是两张脸。
 * 所以主键用席位序号（`agent-N` 的 N-1：29 种发型内不会重复），
 * 其余字段按序号错开，让发型撞不上的人肤色、发色、瞳色也不同；
 * 不叫 `agent-N` 的 id（外部世界）退到稳定 hash：同一个 id 每次仍是同一张脸。
 */
// R566：导出给 routes.ts 用（`/game/role-profile` 也要同一张脸，否则档案面板和精灵对不上）。
export function appearanceOf(agent: Pick<WorldAgentLike, 'id'>): Appearance {
  const seat = /^agent-(\d+)$/.exec(agent.id)
  const n = seat === null ? stableHashOf(agent.id) : Number(seat[1]) - 1
  return {
    skin: 1 + (n * 5) % SKIN_COUNT,
    eyes: 1 + (n * 2) % EYE_COUNT,
    hair_style: 1 + n % HAIR_STYLE_COUNT,
    hair_variant: 1 + (n * 3) % HAIR_VARIANT_COUNT,
    outfit_style: 1 + (n * 4) % OUTFIT_STYLE_COUNT,
    outfit_variant: 1 + n % OUTFIT_VARIANT_COUNT,
    // 饰品不参与差异化：草帽由发型（5/27/28/29）自己决定，null 是前端的合法取值。
    accessory_style: null,
    accessory_variant: null,
  }
}

/** 稳定 hash（与 GameView 的 Zu() 同式）：同一个 id 每次同一个数。 */
function stableHashOf(text: string): number {
  let hash = 0
  for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) | 0
  return Math.abs(hash)
}

/**
 * 场景里要摆的 actor。
 *
 * 前端把 actors 当成 actor_id -> actor 的字典，并且**要求键与 actor_id 一致**
 * （GameView 的 At() 会直接抛错）。角色（role）的 actor 还必须带 appearance，
 * 否则合成不出精灵——那是"人不见了但一切都 200"的典型症状。
 */
function actorsOf(world: WorldLike, opts: ProjectOptions): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  for (const agent of world.agents) {
    const { location, visual } = actorPlacement(world, agent, opts)
    out[agent.id] = {
      actor_id: agent.id,
      role_id: agent.id,
      // R496-05：镜像用 actor_kind 识别居民；否则还会把同一角色挂成额外精灵。
      actor_kind: 'role',
      name: agent.name,
      display_name: agent.name,
      appearance: appearanceOf(agent),
      place_id: location.place_id,
      location,
      // anim 取自内核状态：之前恒为 'idle'，所以就算人在走、在干活，画面上也永远站着不动。
      visual_state: { anim: animOf(agent), facing: facingOf(agent.facing), ...visual },
    }
  }
  return out
}

export function feedHeadOf(world: WorldLike): number {
  return logHeadOf(world.activities ?? [], logNoticesOf(world.events ?? []), world.logSeq)
}

/** 内核状态 -> 前端动作名（动作表见 docs/DRIVE-MODEL.md）。 */
/**
 * 内核状态 -> 前端动作名（动作表见 docs/DRIVE-MODEL.md）。
 *
 * 注意：干活时内核的 state 仍是 idle（活动由 activityKind + activityUntil 维持），
 * 所以只看 state 会永远显示“站着”。这里把 activityKind 也读进来。
 */
function animOf(agent: { state?: string; activityKind?: string | null; activityPurpose?: string | null }): string {
  if (agent.state === 'walking') return 'walk'
  // R478：吃饭播 eat、睡觉播 sleep、小憩坐着（sit）；没有用途的老活动仍按状态兜底。
  if (agent.activityPurpose === 'meal') return 'eat'
  if (agent.activityPurpose === 'sleep') return 'sleep'
  if (agent.activityPurpose === 'rest') return 'sit'
  if (agent.state === 'sleeping') return 'sleep'
  if (agent.activityKind === 'work') return 'work'
  if (agent.activityKind === 'meet') return 'sit'
  return 'idle'
}

/** 原版 role_phone replace 与整份快照共用相同形状。 */
export function projectPhone(signal: ProjectOptions['phone']) {
  const reply = signal?.reply ?? null
  return {
    sms: {
      player_thread_message_row_id: signal?.rowId || null,
      player_thread_unread_count: signal?.unread ?? 0,
      latest_message_row_id: signal?.rowId || null,
      total_unread_count: signal?.unread ?? 0,
      // R537：世界侧答案「最后一条玩家短信有没有人回」。
      // 前端不读它（它只比上面两个水位）；诊断、快照和"发出去没回音"的裁决都看这里。
      reply: reply === null
        ? null
        : {
            state: reply.state,
            message_row_id: reply.messageRowId,
            since: reply.since,
            reason: reply.reason,
          },
    },
    wallet: { balance: 128000, currency: 'CNY' },
    money: 128000,
    bank: { balance: 128000, money: 128000, credit_limit: 50000, total_credit: 50000, available_credit: 50000, used_credit: 0, active_loans: [], loans: [], cards: [], entries: [], transactions: [], monthly_due: 0, due_day: 1 },
  }
}

/** 世界快照（/game/state/world 与 SSE connected 用同一份）。 */
export function projectSnapshot(world: WorldLike, opts: ProjectOptions): Record<string, unknown> {
  const clock = clockOf(world)
  const presence: Record<string, unknown> = {}
  const statuses: Record<string, unknown> = {}
  for (const agent of world.agents) {
    const agentPlace = agent.placeId ?? opts.place
    presence[agent.id] = presenceOf(world, agent, opts, assetOfPlace(world, agentPlace))
    statuses[agent.id] = publicStatusOf(world, agent)
  }
  const viewerAgent = world.agents.find((a) => a.id === opts.viewerRoleId) ?? world.agents[0]
  // R493：Phaser 用地图资源键启动；同一场所内换工位不会切地图。
  const livePlace = viewerAgent?.placeId ?? opts.place
  const scene = assetOfPlace(world, livePlace)
  const viewerId = viewerAgent?.id ?? opts.viewerRoleId
  const viewerName = viewerAgent?.name ?? '访客'
  // R566-01：同一个人在这几处（HUD 的 role / viewer.core / presence / actor）必须是同一张脸。
  const viewerAppearance = appearanceOf(viewerAgent ?? { id: viewerId })
  // 流程 2：便利贴页读 role.player_note；null 是合法值（显示「还没有便利贴」）。
  const playerNote = projectPlayerNote(opts.notes?.current() ?? null)
  return {
    // gameState.role：HUD 的几乎所有组件都从这里取名字与外观
    // （缺了就是 "Cannot read properties of undefined (reading 'name')"，且整块 HUD 挂不出来）
    role: {
      role_id: viewerId,
      basic_info: {
        role_id: viewerId,
        name: viewerName,
        gender: 'male',
        appearance: viewerAppearance,
        personality_reset_available: false,
        // R569：性格页从「当前查看的角色」上读这个字段；档案面板取的就是这一份。
        background_card: viewerAgent === null || viewerAgent === undefined ? {} : backgroundCardOf(viewerAgent),
      },
      attributes: { sources: [], totals: {}, rows: [] },
      attribute_effects: { sources: [], totals: {}, rows: [] },
      player_declutter: null,
      player_note: playerNote,
      money: 128000,
      wallet: { balance: 128000, currency: 'CNY' },
    },
    scene,
    world_id: opts.worldId,
    protocol_version: SLOWVALE_PROTOCOL_VERSION,
    cursor: { epoch: epochOf(world), seq: opts.realtimeSeq ?? world.tick },
    viewer_role_id: viewerAgent?.id ?? opts.viewerRoleId,
    // 快照与 /game/logs/recent 必须报同一个 head：前端靠它对齐日志游标，不一致会被当成整体重同步。
    feed_head_record_entry_id: feedHeadOf(world),
    role_public_statuses: statuses,
    role_presences: presence,
    place_topology: { places: placesOf(livePlace, opts.singlePlace === true) },
    // R597：每个场所当前有几个人。前端城市地图用它显示"全城 N 人"与每片街区的数字；
    // 空表时地图写着"全城 0 人"，看着像世界没人。按场所统计，不另算一遍真相。
    place_counts: {
      place_counts: world.agents.reduce<Record<string, number>>((sum, agent) => {
        // 老存档里可能有 placeId 缺失的角色：不计入任何场所，也不编一个。
        const place = agent.placeId
        if (typeof place === 'string' && place !== '') sum[place] = (sum[place] ?? 0) + 1
        return sum
      }, {}),
    },
    viewer: {
      core: {
        role_id: viewerAgent?.id ?? opts.viewerRoleId,
        name: viewerAgent?.name ?? '访客',
        // HUD 的 role 是 viewer.core 经 Mb() 包装出来的，所以 basic_info 必须在这儿，
        // 放在快照根上的 role 只是备胎。
        basic_info: {
          role_id: viewerAgent?.id ?? opts.viewerRoleId,
          name: viewerAgent?.name ?? '访客',
          gender: 'male',
          appearance: viewerAppearance,
          personality_reset_available: false,
          // R569：客户端的 gameState.role 是 viewer.core 包装出来的，
          // 档案页的性格卡就从这个 basic_info 上读 background_card。
          background_card: viewerAgent === null || viewerAgent === undefined ? {} : backgroundCardOf(viewerAgent),
        },
        // R568（用户：只有 kp 显示名字）：场景内名牌只给这个列表里的角色画。
        // 前端读 viewer.core.name_label_priority_role_ids（GameView 里的 f=V(()=>u.value?.name_label_priority_role_ids??[])）——
        // 少了它只有观众自己（kp）有牌子。同屏就五个人，全列上。
        name_label_priority_role_ids: world.agents.map((agent) => agent.id),
        // HUD 的 role 是 core 经 Mb() 展开的：role.money 与 role.attribute_effects
        // 分别来自 core.money 与 viewer.attributes。少一个就是"金钱必须是有限数字: undefined"。
        money: 128000,
        cash: 128000,
        bank: { balance: 128000, money: 128000, credit_limit: 50000, total_credit: 50000, available_credit: 50000, used_credit: 0, active_loans: [], loans: [], cards: [], entries: [], transactions: [], monthly_due: 0, due_day: 1 },
        jobs: [],
        debt: 0,
        finance: { loans: [], debt: 0, money: 128000, balance: 128000, transactions: [] },
        package: { money: 128000, items: [], entries: [] },
        wallet: { balance: 128000, currency: 'CNY' },
        player_note: playerNote,
        assets: { items: [], entries: [], total: 128000, net_worth: 128000 },
        attributes: { sources: [], totals: {}, rows: [] },
        appearance: viewerAppearance,
      },
      attributes: { sources: [], totals: {}, rows: [] },
      attribute_effects: { sources: [], totals: {}, rows: [] },
      package: { money: 128000, items: [], entries: [] },
      phone: projectPhone(opts.phone),
      housing: {},
      farm: null,
      money: 128000,
      wallet: { balance: 128000, currency: 'CNY' },
    },
    clock,
    weather: 'clear',
    story_flags: {},
    can_operate: true,
    market: { balance: 128000, money: 128000, holdings: [] },
    actors: actorsOf(world, opts),
    visual_timeline: [],
    // installed_appliances 是前端场景校验器要求的数组（缺了整份场景数据被判无效，画布就不启动）
    scene_place_runtime_states: [{ place_id: livePlace, furniture: [], installed_appliances: [] }],
    scene_farm_state: null,
  }
}

/** 场景快照（/game/state/scene）。比世界快照窄，但校验同样严格。 */
export function projectScene(
  world: WorldLike,
  opts: ProjectOptions & { scene?: string },
): Record<string, unknown> {
  // 前端会问 "给我 scene=X 的快照"，并要求三件事一致：
  // response.scene === X、cursor 覆盖请求的 seq、**viewer 的 presence.scene === X**。
  // 所以这里的场景用请求里的值，而不是配置里那个固定值。
  // 快照里的 scene 用 place id（前端拿它反查地点与命名）；资源键只出现在 place_topology 里
  // 这一段必须原样回显：前端校验 response.scene === request.scene；
  // 在这里做 id 映射会让它永远对不上（映射只发生在世界快照里）。
  const scene = opts.scene ?? opts.place
  const presence: Record<string, unknown> = {}
  const statuses: Record<string, unknown> = {}
  for (const agent of world.agents) {
    const entry = presenceOf(world, agent, opts, assetOfPlace(world, agent.placeId ?? opts.place)) as { scene?: string }
    if (agent.id === opts.viewerRoleId) entry.scene = scene
    presence[agent.id] = entry
    statuses[agent.id] = publicStatusOf(world, agent)
  }
  return {
    world_id: opts.worldId,
    cursor: { epoch: epochOf(world), seq: opts.realtimeSeq ?? world.tick },
    tick_marker: 'tick-' + String(world.tick),
    scene,
    role_public_statuses: statuses,
    role_presences: presence,
    actors: actorsOf(world, opts),
    place_runtimes: [{ place_id: scene, installed_appliances: [] }],
    place_topology: { places: placesOf(scene, opts.singlePlace === true) },
    clock: clockOf(world),
    weather: 'clear',
    story_flags: {},
    market: { balance: 128000, money: 128000, holdings: [] },
    can_operate: true,
    logs: [],
    events: [],
  }
}

/** 世界卡片（/world/list 与 /world/{id}/info）。 */
export function projectWorldCard(world: WorldLike, opts: ProjectOptions): Record<string, unknown> {
  const clock = clockOf(world)
  return {
    world_id: opts.worldId,
    name: world.name,
    created_at: opts.startDate + 'T00:00:00Z',
    game_day: clock.day_number,
    online_role_count: world.agents.length,
    role_count: world.agents.length,
    public_role_count: world.agents.length,
    max_roles: 12,
    is_paused: world.paused === true,
    operate_role_ids: world.agents.map((a) => a.id),
  }
}

/** 角色卡（/role/list）。字段名来自 RoleSelectView 的读取代码。 */
export function projectRoleCard(world: WorldLike, agent: WorldAgentLike, opts: ProjectOptions): Record<string, unknown> {
  // R566-01：/world/{id}/info 的 roles 原来没有 appearance（null），
  // 前端两处都读（roles[i].appearance 与 basic_info.appearance），所以两处都给同一份。
  const appearance = appearanceOf(agent)
  return {
    role_id: agent.id,
    world_id: opts.worldId,
    world_name: world.name,
    name: agent.name,
    appearance,
    basic_info: {
      role_id: agent.id,
      name: agent.name,
      gender: 'male',
      appearance,
      personality_reset_available: false,
      // R569：性格页只认这个字段（F.value.basic_info.background_card）；缺了页面是空白，
      // 不报错也不白屏——所以角色卡与档案两处都得给。
      background_card: backgroundCardOf(agent),
    },
    status: agent.state === 'working' ? 'online' : 'offline',
    retirement_reason: null,
    can_operate: true,
    is_player_owned: agent.boundAgentId !== null && agent.boundAgentId !== undefined,
    access_level: 'operate',
    home_name: opts.place,
    last_active_at: opts.startDate + 'T00:00:00Z',
    month_card_expires_at: null,
  }
}
