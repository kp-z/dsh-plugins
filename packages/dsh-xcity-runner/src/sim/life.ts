/**
 * R476/R478：角色自己安排生活。
 *
 * R476 只做了"上班时段去工位"；R478 把 H1 的体力/饥饿/社交接进来：
 * 最缺什么就去做什么（吃饭/睡觉/歇一会儿/找人说话/干活/学习），而不是由钟点决定一切。
 *
 * 仍然**不新增 Activity kind 或 AgentState**：吃饭/休息都走 `rest`，学习走 `work + skill`，
 * 用 `purpose` 标签区分"这次 rest 是吃饭还是睡觉"（只影响需求恢复与日志，不影响状态机）。
 *
 * 时间：1 tick = 1 游戏分钟（与前端时钟同一换算）；一天 1440 tick。
 * 决策纯函数：同样的 world 输入得到同样的选择，方便仿真与回放。
 *
 * ## R573：从"在办公室里换活动"改成"按作息在城市里过日子"
 *
 * 病根是选择器里没有"场所"：站点只在默认场所，`pickStation` 又只认
 * `station.placeId === agent.placeId`，于是吃饭/睡觉/社交只能在办公室里完成——
 * 活动在换、地点从来没换。
 *
 * 现在多一条来源：`domain/dayplan.ts` 的作息表回答"这一段该干什么、该在哪类地方"；
 * 意图带上 `placeId` 后由 `applyAgentActivity` 走出行（`beginTravel` / `pendingActivity`），
 * 落地再重放这次活动。**没有新状态、没有新 purpose、没有新存档字段**——
 * 只是给既有的活动挑选器补上"去哪儿"，以及"办公室坐满了就在家干"这一条让位规则。
 */
import { dayNumberAt, placeRoleOf, planOf, slotAt, STANDARD_PLAN, windowsOf, type DayPart, type PlaceRole } from '../domain/dayplan.js'
import { distance } from '../domain/geometry.js'
import { createRng, seedFromString } from '../domain/rng.js'
import type { Agent, Episode, Place, Station, World } from '../domain/types.js'
import type { IdleBehaviorPlan } from '../protocol/idle.js'
import type { WorldCommand } from '../protocol/wire/commands.js'
import { activityPurposeOf } from './activity-view.js'
import { idleSlotAt } from './idle-behavior.js'
import { intentStats, type IntentReason, type MotiveDriver } from './intent-stats.js'
import { needsOf } from './needs.js'
import { cellOf, isWalkable } from './pathfind.js'
import { affinityOf } from './relationships.js'
import { MISS_GRACE_TICKS } from './commitments.js'
import { occupancyOf } from './scheduler.js'
import { DAY_TICKS } from './memory.js'

/**
 * 上班时段：[09:00, 12:00) 与 [14:00, 18:00)。
 *
 * R573：**从作息表派生**，不再在这里另写一份。同一张表还要算出"夜里"那一段，
 * 两份手写的时间必然有一天对不上（而"上班时间变了但睡觉时间没变"这种错没人报得出来）。
 */
const WORK_WINDOWS: readonly (readonly [number, number])[] = windowsOf(STANDARD_PLAN, 'work')

/** 睡觉时段：[23:00, 07:00)。同样从作息派生（理由同上）。 */
const SLEEP_WINDOWS: readonly (readonly [number, number])[] = windowsOf(STANDARD_PLAN, 'sleep')

/** 角色干活/学习用什么能力。 */
const SKILL_OF_ROLE: Record<Agent['role'], 'code' | 'review' | 'research' | 'compute'> = {
  // 工头不是只能在 HR 的评审桌：办公室任意工位都能干活，别让他每天横穿全城。
  lead: 'code',
  engineer: 'code',
  reviewer: 'review',
  researcher: 'research',
  ops: 'compute',
  docs: 'code',
}

/** 干活可以去的能力集合：本职工位满了就往这些地方退（按距离挑，不看职位标签）。 */
const WORK_CAPABILITIES: readonly Station['capabilities'][number][] = ['code', 'review', 'research', 'compute']

/** 触发阈值（100 = 满足；越低越急）。 */
const HUNGER_LOW = 35
const ENERGY_LOW = 30
/**
 * R147：上班时段里，饿了要**更饿**才许离岗。
 *
 * 真机（按各自真实作息段统计，仅工作日）：工作段里 在路上 39%、干活 28%、聊天 23%。
 * 一天 420 分钟的工作段里约 164 分钟在移动 ≈ 11 趟，也就是一个上午离开工位四五次。
 * 原因不神秘：饿了(<35) 的分数是 1.0，干活只有 0.65——需求一到就出门，来回一趟 30 分钟。
 * 所以工作段内把门槛压到 15：还撑得住就先把这段活干完，散班去吃饭吃个够。
 */
const HUNGER_URGENT = 15
/** R147：上班时段里，累了也不许躺下——只有真到撑不住（<12）才歇。 */
const ENERGY_URGENT = 12
const SOCIAL_LOW = 35
/**
 * R724：「社交已经够了」的门槛。
 *
 * 现场：约到 100 之后还在连着四段聊天（作息写着 social，规则无条件执行）。
 * 到这条线以上就把社交段当空闲，去放松——真实的晚上不会整晚只做一件事。
 */
const SOCIAL_ENOUGH = 70

/**
 * R573：**到饭点**也吃一点的门槛（100 = 很饱）。
 *
 * 只靠 HUNGER_LOW(35) 的话，一天只会在"饿到不行"时吃一次——那不是作息，是低血糖。
 * 90 的意思是"饭点到了、还有点胃口就去"，刚吃饱（>90）的人不会为了凑一顿再吃一遍。
 */
const MEAL_FULL = 90

/**
 * R532：夜里**低于这个能量才去睡**（不是"夜里人人睡"）。
 *
 * 取 60 的依据是"一觉能不能基本补满"：300 tick 的睡眠净回补 ≈ +91（0.35 − 0.045 每分钟），
 * 从 60 起睡会夹到 100，既不浪费回补，也不至于让睡饱的人白占五小时床位。
 * 门槛再高（如 80）会让大多数人整夜不睡；门槛再低，床又回到"一晚一轮"。
 * 与 ENERGY_LOW(30) 分开：30 是白天"累了，歇一会儿"，60 是夜里"值得躺一轮"。
 */
const SLEEP_ENERGY_LOW = 60

/** 一次活动持续多少 tick（游戏分钟）。 */
const MEAL_TICKS = 50
const NAP_TICKS = 60
/**
 * R532：睡一觉 **300** tick（5 小时），不再等于整个夜间窗口 480。
 *
 * 旧值 480 = 夜窗 [23:00, 07:00) 的 480 分钟长度，于是**一张床一晚只能服务一个人**：
 * 22 座 × 1 轮 ⇒ 床位需求 = 人数（56），而不是"同时想睡的人数"。实测 04:00–07:00
 * 十张床 100% 占满、占用者全是 sleep，而每人每天只睡到 86 分钟（能量 −17.7/人/天）。
 * 300 让每座每晚约翻 480/300 ≈ 1.6 轮 ⇒ 22 座可服务 ≈35 人；配上面那条 energy 门槛才生效。
 * 数值依据见 docs/REST-DEMAND.md 第 5 节（300 × (0.35 − 0.045) ≈ +91，仍能补满一轮）。
 *
 * export 只为测试钉住数值（同 memoryMood 的约定），生产只在本文件用。
 */
export const SLEEP_TICKS = 300
const SOCIAL_TICKS = 40
const WORK_TICKS = 90
const STUDY_TICKS = 90

/**
 * R527：抢不到座位时"等一会儿"的时长（游戏分钟）。
 *
 * 走待命行为那套槽机（`idleSlotAt`）算窗口：每 tick 重抽时长会让同一个人
 * "等 30 → 等 41 → 等 57" 地抖，等待点也就跟着抖。槽的 `span` 在**一个窗口内恒定**、
 * 换窗才变，所以每个窗口只开头算一次。
 *
 * `WAIT_WINDOWS` **不是内容**：内容里的待命行为是"他在歇脚点做什么"，
 * 这里只借它的相位得到一段稳定的时长——只有一条、且不参与选行为。
 */
const WAIT_WINDOWS: readonly IdleBehaviorPlan[] = [
  { id: 'life.wait', kind: 'rest', weight: 1, ticksMin: 30, ticksMax: 60, radius: 0 },
]

/**
 * R515：记忆窗口（游戏分钟 = 一天）。只看最近一天里发生过的事——上周的成就感不该一直
 * 压着今天的选择。
 */
export const MEMORY_MOOD_WINDOW = 1440

/** R515：记忆加权的最大幅度（±10%）。再大就不是"微调"，会翻掉性格与需求的既有优先级。 */
export const MEMORY_MOOD_WEIGHT = 0.1

export type LifePurpose = 'meal' | 'rest' | 'sleep' | 'social' | 'work' | 'study'

export interface LifeIntent {
  purpose: LifePurpose
  /** 指定去哪一站；null = 不去某一站（要出城去某个场所，或者干脆没有合适站点）。 */
  stationId: string | null
  /**
   * R573：这次活动在**哪个场所**做；undefined = 就在当前场所。
   *
   * 这是"分场所生活"的接口：与 `agent.placeId` 不同时，`applyAgentActivity` 会先出行
   * （`beginTravel` + `pendingActivity`），落地后重放这次活动——**不走瞬移**。
   *
   * 与 `stationId: null` 搭配表示"在这个场所里就地做"：公寓的床、餐馆的桌子这些设施
   * 压根没被建模成站点，人到场就是到场了（见 `sim/step.ts` 的 venue 分支）。
   */
  placeId?: string | undefined
  skill?: 'code' | 'review' | 'research' | 'compute'
  ticks: number
  /**
   * H38：这条意图的动机（派生标签，不落档）。
   *
   * 可选是因为 `LifeIntent` 是导出类型；但本文件**每条出口都填**，`intentOptions`
   * 拿到的意图一定带着它，所以 `attributed` 的 byDriver 不会有静默漏记。
   */
  driver?: MotiveDriver
  /**
   * 给人/日志看的那句话。**出口处保持原样**；`chooseLife` 交出去时把 driver 拼成
   * `"need: 有点累，歇一会儿"` —— 两个写 `trigger.text` 的调用方（`selfLifeCommands`
   * 与 `sim/step.ts` 的活动结束自选）都从 `chooseLife` 取文案，所以前缀只拼一次。
   */
  reason: string
}

export function minuteOfDay(tick: number): number {
  return ((Math.floor(tick) % DAY_TICKS) + DAY_TICKS) % DAY_TICKS
}

export function isWorkMinute(tick: number): boolean {
  const minute = minuteOfDay(tick)
  return WORK_WINDOWS.some(([from, to]) => minute >= from && minute < to)
}

/** 睡觉时段：[23:00, 07:00)。（R573 起从作息表派生，见 SLEEP_WINDOWS。） */
export function isNightMinute(tick: number): boolean {
  const minute = minuteOfDay(tick)
  return SLEEP_WINDOWS.some(([from, to]) => minute >= from && minute < to)
}

/** 这个人现在能不能被"自己"安排：站着、没拿单、没有活动、没有目标站点。 */
function available(agent: Agent): boolean {
  return (
    agent.state === 'idle' &&
    agent.carrying === null &&
    agent.activityUntil === undefined &&
    agent.station === null &&
    agent.targetStation === null &&
    agent.path.length === 0
  )
}

/**
 * R523：赴约窗口——到期前多久开始往对方那边走（游戏分钟）。180 → 240。
 *
 * 180 只够"一个活动 + 一段路"的零头：干活/学习是 90 tick，跨办公室单程实测约 50，
 * 撞上一个长活动就只剩 40——人还在工位坐着，承诺先到期了（实测三天 kept 3 / missed 4）。
 * 240 留得下一整个标准活动、走过去、再站着等一会儿。
 * 不放到 480（一个睡觉块）的原因：那等于"答应完立刻往会议室跑"，整个下午坐在空房间里等，
 * 把该干的活挤没了——窗口是"提前动身"，不是"整天守着"。
 */
export const APPOINTMENT_WINDOW = 240

/**
 * R513：最该去赴的那个约。
 *
 * 取"有约定对象、状态 open、到期在 [now, now+APPOINTMENT_WINDOW]"里最早的一条。
 * 自己一个人的承诺（with === ''）不算——那种没有约可赴。
 */
/**
 * R728：这次约**到底去得成吗** —— 去得成才返回要坐的座位。
 *
 * 为什么必须和「砍活」用同一份判断：R523-3 里，赴约临近会把人正在干的活提前收掉。
 * 但「去哪儿等」这条只有在**对方醒着且还有空座位**时才成立。两处判断不一致的后果是：
 * 人一遍遍被砍活、却永远走不出去。真机现场：kp 在办公室连续 18 段「干活」各只干 1 分钟，
 * planned 分别是 5/7/10/13 而 actual 恒为 1 —— 他是被一个**去不成的约**一直砍。
 */
export interface ServiceableAppointment {
  with: string
  what: string
  dueTick: number
  /** 对方的名字（找不到人时是 id），给提示词/理由用。 */
  peerName: string
  /** 能坐下的社交位；null 的样子不会出现在返回值里（去不成就不返回）。 */
  stationId: string
}

export function serviceableAppointmentOf(world: World, agent: Agent): ServiceableAppointment | null {
  const appointment = dueAppointmentOf(world, agent)
  if (appointment === null) return null
  const peer = world.agents.find((row) => row.id === appointment.with)
  // R523：对方在睡觉就不追。夜里闯进休息区坐着等，既等不到人，还白占一张椅子。
  if (peer === undefined || isSleepingNow(world, peer)) return null
  const stationId = socialStationId(world, agent, peer.id)
  if (stationId === null) return null
  return { ...appointment, peerName: peer.name, stationId }
}

export function dueAppointmentOf(
  world: World,
  agent: Agent,
): { with: string; what: string; dueTick: number } | null {
  const now = world.tick
  let best: { with: string; what: string; dueTick: number } | null = null
  for (const commitment of agent.commitments ?? []) {
    if (commitment.status !== 'open') continue
    if (commitment.with === '') continue
    // R523-4：**过了点也要去**。
    //
    // 现场：agent-1 对该去的约确实动了，社交发生在 117771，而宽限 117540 就结束了——
    // 它是迟到，不是没去。原来这里写「dueTick < now 就 continue」，于是过了点这条约定
    // 立刻退出优先队列，人又埋头干活，越拖越久，最后判成 missed。
    // 现在窗口是 [dueTick - APPOINTMENT_WINDOW, dueTick + MISS_GRACE_TICKS]：
    // 迟到的人仍在赴约，直到裁决落地为止（裁决那侧一行没改，判据不变）。
    if (commitment.dueTick + MISS_GRACE_TICKS < now) continue
    if (commitment.dueTick - now > APPOINTMENT_WINDOW) continue
    if (best === null || commitment.dueTick < best.dueTick) {
      best = { with: commitment.with, what: commitment.what, dueTick: commitment.dueTick }
    }
  }
  return best
}

/**
 * 最近的站点：同一场所、能力匹配、通过 `accept` 的那一个。
 *
 * `accept` 是**唯一**的筛选条件：`freeStation` 传"还有空位"，
 * `waitOption` 传"不挑"（他本来想去哪儿——满员的也算，见 R527）。
 */
function pickStation(
  world: World,
  agent: Agent,
  capabilities: readonly Station['capabilities'][number][],
  accept: (station: Station) => boolean = () => true,
  origin: { x: number; z: number } = agent.position,
): Station | null {
  let best: Station | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const station of world.stations) {
    if (station.placeId !== agent.placeId) continue
    if (!station.capabilities.some((capability) => capabilities.includes(capability))) continue
    if (!accept(station)) continue
    const d = distance(origin, station.anchor)
    if (d < bestDistance) {
      best = station
      bestDistance = d
    }
  }
  return best
}

/**
 * 最近的一个"有空位 + 有其中任一能力"的站点；没有就 null。
 *
 * 用"能力集合"而不是单个能力：学习既能去 research 也能去 code，
 * 只认 research 会让所有人横穿办公室去 HR（实测单程 50 tick）。
 */
function freeStation(
  world: World,
  agent: Agent,
  capabilities: readonly Station['capabilities'][number][],
  prefer?: (station: Station) => boolean,
  origin: { x: number; z: number } = agent.position,
): Station | null {
  return pickStation(
    world,
    agent,
    capabilities,
    (station) =>
      (prefer === undefined || prefer(station)) && occupancyOf(world, station.id) < station.capacity,
    origin,
  )
}

/**
 * R523：对方现在在哪个 district。
 *
 * district 是站点的属性，角色身上没有；所以只能从他"坐着 / 正要去"的那一站反推。
 * 两样都没有（站着发呆、在路上、在别的地点）→ null，调用方退到"同地点任意空位"。
 */
function districtOfPeer(world: World, peer: Agent): string | null {
  const stationId = peer.station ?? peer.targetStation
  if (stationId === null) return null
  return world.stations.find((station) => station.id === stationId)?.district ?? null
}

/**
 * R523：对方是不是真的在睡觉。
 *
 * 状态机分不清"累得躺一会儿"和"睡一觉"：吃饭/歇会儿/睡觉都走 rest → state === sleeping，
 * 只有 activityPurpose 分得清（见 types.ts 的 ActivityPurpose 注释）。
 * 用"用途 + 还没到点"两条一起判：活动到时但待命流程还没收尾的那一 tick 不算睡着。
 */
function isSleepingNow(world: World, peer: Agent): boolean {
  if (activityPurposeOf(world, peer) !== 'sleep') return false
  return peer.activityUntil !== undefined && peer.activityUntil > world.tick
}

/**
 * R523：赴约先坐哪儿——去对方那个房间等着。
 *
 * 旧版只有"对方已经在 converse 站点上聊着"才算有路可走，于是对方在工位上干活时赴约的人
 * 干脆不出门：实测三天 kept 3 / missed 4（43%）。只要**同一地点**，先到房间是赴约方
 * 唯一能自己控制的事（对方也在赴同一个约，会来）。
 * 对方所在 district 没有空位就退到同地点任意 converse 空位——白站在走廊上比坐在别人屋里更糟。
 */
function appointmentSeatId(world: World, agent: Agent, peer: Agent): string | null {
  // 跨地点没有自派路径：freeStation 只在当前 place 里找站点，所以这里直接放弃。
  if (peer.placeId !== agent.placeId) return null
  const district = districtOfPeer(world, peer)
  const seat = district === null
    ? null
    : freeStation(world, agent, ['converse'], (candidate) => candidate.district === district)
  return (seat ?? freeStation(world, agent, ['converse']))?.id ?? null
}

/**
 * R482：社交去哪。
 *
 * 0. R523：赴约优先——约定的人在同一地点，就先去他的房间等着（不等他"正好在聊"）；
 * 1. 已经在聊的人所在房间还有空位 → 加入；
 * 2. 否则找最熟的空闲角色，挑离 TA 最近的 converse 座位（两个人都这么做，才会坐到一起）。
 * 没有第二个人 → null（留给 H4 主动发短信）。
 */
function socialStationId(world: World, agent: Agent, preferPeer: string | null = null): string | null {
  if (preferPeer !== null) {
    const peer = world.agents.find((other) => other.id === preferPeer)
    const seat = peer === undefined ? null : appointmentSeatId(world, agent, peer)
    if (seat !== null) return seat
    // R523-2：没有空的**会话椅**不代表去不了。
    //
    // 证据判的是"同一地点、时间重叠"，不是"同一张会议椅"（sim/commitments.ts 的 metInWindow
    // 与 Episode.with 都是地点级）。而会话椅只有 10 张、24 个人抢——实测 3 条爽约全是
    // "同地点却没有社交重叠"。所以退一步：坐同地点的**任意**空位（先同 district），
    // 到了那个房间，对方一空下来就能接上。座位稀缺时这比"根本不去"更接近真实。
    if (peer !== undefined) {
      const districtOf = (row: typeof peer): string | null => {
        const id = row.station ?? row.targetStation
        return id === null ? null : world.stations.find((item) => item.id === id)?.district ?? null
      }
      const district = districtOf(peer)
      const near = district === null ? null : freeStation(world, agent, ['converse', 'code', 'review', 'research', 'compute', 'rest'], (candidate) => candidate.district === district)
      if (near !== null) return near.id
    }
  }

  let join: { stationId: string; affinity: number } | null = null
  for (const other of world.agents) {
    if (other.id === agent.id) continue
    const stationId = other.targetStation ?? (other.state === 'talking' ? other.station : null)
    if (stationId === null) continue
    const station = world.stations.find((item) => item.id === stationId)
    if (station === undefined || !station.capabilities.includes('converse')) continue
    // 找同房间的另一个空位（会议椅是一人一座）。
    const seat = freeStation(world, agent, ['converse'], (candidate) => candidate.district === station.district)
    if (seat === null) continue
    const affinity = affinityOf(agent, other.id)
    if (join === null || affinity > join.affinity) join = { stationId: seat.id, affinity }
  }
  if (join !== null) return join.stationId

  const others = world.agents
    .filter((other) => other.id !== agent.id && other.state === 'idle' && other.targetStation === null && other.station === null)
    .sort((a, b) => affinityOf(agent, b.id) - affinityOf(agent, a.id))
  const target = others[0]
  // R498：没人闲着也可以先坐下——第二个想聊天的人会从"加入"那条路过来。
  // 没有这一条，三人永远在忙，社交在结构上就不可能发生（实测三天 0 次）。
  if (target === undefined) return freeStation(world, agent, ['converse'])?.id ?? null
  // 两人都用"中点"选房间：A 和 B 算出同一个中点、落到同一个 district，
  // 才不会一个去东屋一个去西屋（之前 25 次 meet 只有 10 对关系就是这么来的）。
  const midpoint = {
    x: (agent.position.x + target.position.x) / 2,
    z: (agent.position.z + target.position.z) / 2,
  }
  const near = freeStation(world, agent, ['converse'], undefined, midpoint)
  if (near === null) return null
  const seat = freeStation(world, agent, ['converse'], (candidate) => candidate.district === near.district)
  return (seat ?? near).id
}

/**
 * R527：等待点——目的地（当前场所）的出生点 + 由 `agent.id` 定死的一个小偏移。
 *
 * 为什么不是"站点上的空位"：座位满的时候压根没有空位，而"在目的地附近排队"只需要
 * 一个站得住人的位置。偏移由 id 定死（不是每 tick 抽），所以同一段等待里位置不抖；
 * 方向按 6 等分试，第一个走得通的为准，都走不通返回 null（调用方退回原歇脚点）。
 */
function waitSpot(world: World, agent: Agent): { x: number; z: number } | null {
  const place = (world.places ?? []).find((row) => row.id === agent.placeId)
  if (place === undefined) return null
  const rng = createRng(seedFromString(`${agent.id}@wait`))
  const start = rng.next() * Math.PI * 2
  // 2~6：够把同时等待的人散开，又稳稳落在"目的地附近"（< 8）。
  const radius = 2 + rng.next() * 4
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const angle = start + (attempt * Math.PI) / 3
    const point = {
      x: place.spawn.x + Math.cos(angle) * radius,
      z: place.spawn.z + Math.sin(angle) * radius,
    }
    if (world.nav === null || isWalkable(world.nav, cellOf(world.nav, point))) return point
  }
  return null
}

/**
 * R498：候选意图 + 分数。
 *
 * B1（本次）只把结构抽出来：`chooseLife` 仍取**第一个**候选，行为与旧阶梯完全一致；
 * B2 再把“取第一个”换成“取分数最高”，用 golden 测试钉住差异。
 *
 * `intent: null` 表示**这一档卡住了**（饿了却没座位），不能落到下一档——
 * 旧实现是提前 return null，这里用候选语义表达同一件事。
 */
export interface IntentOption {
  intent: LifeIntent | null
  /** 0-1：B2 用；B1 忽略。 */
  score: number
}

/**
 * R527：想去的地方一个空位都没有 → 给一条"等着"的意图。
 *
 * 为什么复用 `rest` 而不新增 purpose：等待不是一种生活，它只是抢不到座位时的空档，
 * 而 `rest` 的语义本来就是"原地待着"。`stationId: null` 是这条分支的记号——
 * 吃饭/睡觉/休息一定带着站点，`selfLifeCommands` 据此把 hangout 临时指向等待点。
 *
 * @param capabilities - 他本来想去的那类地方；一个都没有 = 没目标，不发等待意图。
 */
function waitOption(
  world: World,
  agent: Agent,
  capabilities: readonly Station['capabilities'][number][],
  driver: MotiveDriver,
  filter: (station: Station) => boolean = () => true,
): IntentOption {
  const target = pickStation(world, agent, capabilities, filter)
  if (target === null) return { score: 0.55, intent: null }
  const slot = idleSlotAt(WAIT_WINDOWS, world.seed, agent.id, world.tick)
  return {
    score: 0.55,
    intent: {
      purpose: 'rest',
      stationId: null,
      ticks: slot?.span ?? 30,
      driver,
      reason: '想去' + target.name + '，一个空位都没有，先在这儿等着',
    },
  }
}

/**
 * R528：记一次出口归因，再把候选**原样**交回去——决策一行不动，返回的还是同一个数组。
 *
 * 归因由结果决定，不由调用方自觉：候选里只要有一条带意图，就记 `ok`；否则记这一档
 * 缺的那一样（`gap`）。所以"ok 与 null 互斥"是结构保证的。
 *
 * @param gap - 这一档缺的东西；拿到意图时会被 `ok` 覆盖。
 */
function attributed(gap: IntentReason, options: IntentOption[]): IntentOption[] {
  intentStats.observe(options.some((option) => option.intent !== null) ? 'ok' : gap)
  // H38：动机只记**真的拿到意图**的那几条——没拿到就一格都不加（分母不是 tick 数）。
  // 一次调用可能给出多条候选（如赴约 + 上班），每条各记一次；这正是"为什么现在能做这事"
  // 的候选面，不是"最终选了哪条"（那是 chooseLife 的事，这里看不到加权后的胜者）。
  for (const option of options) {
    const intent = option.intent
    if (intent === null || intent.driver === undefined) continue
    intentStats.observeDriver(intent.driver)
  }
  return options
}

// ── R573：分场所生活 ─────────────────────────────────────────────────────────

/**
 * R573：一个场所此刻有多少人——**在场的 + 正往那儿走的**。
 *
 * 与 `occupancyOf`（站点容量）同一口径：只数"已经坐下的人"，会让三个人同时往同一间屋子走，
 * 到门口才发现挤不下。
 */
export function crowdOf(world: World, placeId: string): number {
  let count = 0
  for (const other of world.agents) {
    if (other.placeId === placeId || other.travelTo === placeId) count += 1
  }
  return count
}

/**
 * R668：这里**还有空位吗**——按座位算，不按人头算。
 *
 * R573 当年用 OFFICE_CROWD_LIMIT=3 是为了不让 56 个人挤一屋；但办公室有 28 个工位，
 * 于是 5 个人的城里有 2 个人天天「在家干活」，理由还写着「办公室坐满了」——话是假的。
 * 工位数量本身就是天花板：坐满就没位子，没坐满就该去上班。
 */
function roomFor(world: World, agent: Agent, place: Place): boolean {
  for (const station of world.stations ?? []) {
    if (station.placeId !== place.id) continue
    if (!station.capabilities.some((capability) => WORK_CAPABILITIES.includes(capability))) continue
    const mine = agent.station === station.id ? 1 : 0
    if (occupancyOf(world, station.id) - mine < station.capacity) return true
  }
  return false
}

/** 他此刻所在的场所（老档的 placeId 查不回来时 null）。 */
function placeOf(world: World, agent: Agent): Place | null {
  return (world.places ?? []).find((place) => place.id === agent.placeId) ?? null
}

/** 扮演某一类角色的场所，按 id 排序（稳定；不看场所表的装载顺序）。 */
function venuesOf(world: World, role: PlaceRole): Place[] {
  return (world.places ?? [])
    .filter((place) => placeRoleOf(place) === role)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** 上一次去这个地方是哪一 tick（读情节记忆）；没去过 = -∞（最该去）。 */
function lastVisitOf(agent: Agent, placeId: string): number {
  let last = Number.NEGATIVE_INFINITY
  for (const episode of agent.episodes ?? []) {
    if (episode.placeId === placeId && episode.tick > last) last = episode.tick
  }
  return last
}

/**
 * R573：这一类地方该去哪一家——**他最久没去过的那一家**，平手按 id。
 *
 * 这是"上一次活动"真的进决策的地方：城里有餐馆和便利店、健身房和海滩，天天去同一家会腻。
 * 仍然是确定性的（同一世界同一答案），不是抽签。
 * 认不出场所角色（一城一地的老世界）时返回 null，调用方退回"就在当前场所做"的老口径。
 */
/**
 * R660：**他自己的家**。
 *
 * 家不能用 pickVenue —— 那个函数挑"他最久没去过的那一家"，对餐馆/健身房是对的，
 * 对家是错的：那样他会轮流睡遍全城每一间公寓。
 *
 * 归属按 agent id 的序号定（agent-3 → 第 3 个家），纯函数、确定、不进存档；
 * 房子比人少时按取模分摊，房子比人多时多出来的房子空着。
 */
export function homeOf(world: World, agent: Agent): Place | null {
  const homes = venuesOf(world, 'home')
  if (homes.length === 0) return null
  const match = /^agent-(\\d+)$/.exec(agent.id)
  const index = match === null ? stableIndexOf(agent.id) : Math.max(0, Number(match[1]) - 1)
  return homes[index % homes.length] ?? homes[0] ?? null
}

/** 同 id 同值的小哈希（外部居民的兜底，不参与决策随机）。 */
function stableIndexOf(text: string): number {
  let sum = 0
  for (let i = 0; i < text.length; i += 1) sum = (sum * 31 + text.charCodeAt(i)) % 1_000_003
  return sum
}

function pickVenue(world: World, agent: Agent, role: PlaceRole): Place | null {
  // R734：**人在哪就在哪办**——脚下这个场所能办这件事，就别为一顿饭横穿全城。
  //
  // 原来只按「最久没去」挑，等于每次都保证换一家：一次跨场所出行固定 30 分钟
  // （TRAVEL_TICKS），真机测出来「在路上」占掉 29% 的时间，比干活（10%）多近三倍。
  // 真实的人多数日子在门口吃、偶尔才去远的一家；多样性仍然保留——家和办公室本来
  // 就不是吃饭的地方，所以「吃什么」该出门还是出门，只是不再为此专门跑一趟。
  const here = placeOf(world, agent)
  if (here !== null && placeRoleOf(here) === role) return here
  let best: Place | null = null
  let bestSeen = Number.POSITIVE_INFINITY
  for (const place of venuesOf(world, role)) {
    const seen = lastVisitOf(agent, place.id)
    if (seen < bestSeen) {
      best = place
      bestSeen = seen
    }
  }
  return best
}

/**
 * R573：出去社交该去哪一家——**有人在那儿就去找人**，没人就挑他最久没去的那家。
 *
 * 优先"已经有人的地方"是有原因的：两个人都按"最久没去"挑，可能挑到两家不同的店，
 * 于是谁也见不到谁。挑"有人在哪"会让第二个人跟着第一个人走，才真的聊得上。
 */
function socialVenueOf(world: World, agent: Agent): Place | null {
  const candidates = [...venuesOf(world, 'leisure'), ...venuesOf(world, 'food')]
  if (candidates.length === 0) return null
  const presence = (place: Place): number =>
    world.agents.filter((other) => other.id !== agent.id && (other.travelTo ?? other.placeId) === place.id).length
  const ranked = [...candidates].sort((a, b) => {
    const byPresence = presence(b) - presence(a)
    if (byPresence !== 0) return byPresence
    const seenA = lastVisitOf(agent, a.id)
    const seenB = lastVisitOf(agent, b.id)
    if (seenA !== seenB) return seenA < seenB ? -1 : 1
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
  return ranked[0] ?? null
}

/** 这个场所里有这类设施吗（有 = 老的"找站点/排队"口径成立；没有 = 就地做）。 */
function hasFacilityIn(
  world: World,
  placeId: string,
  capabilities: readonly Station['capabilities'][number][],
): boolean {
  return world.stations.some(
    (station) =>
      station.placeId === placeId &&
      station.capabilities.some((capability) => capabilities.includes(capability)),
  )
}

/** 作息里那一段 → 活动用途。**不新增 purpose**：放松就是既有的 rest。 */
const PART_PURPOSE: Readonly<Record<DayPart, LifePurpose>> = {
  sleep: 'sleep',
  meal: 'meal',
  work: 'work',
  study: 'study',
  social: 'social',
  leisure: 'rest',
}

/** 出城做一件事最少做多久（游戏分钟）：再短的段也不值得只待一分钟。 */
const VENUE_TICKS_MIN = 30

/**
 * 一次活动**最长**多久（游戏分钟），按用途分开。
 *
 * 为什么要分：不封顶的话"按作息剩余时长"会让一次聊天占掉整个上午——
 * 实测 agent-5 在便利店 social 了三个半小时（聊完的社交需求早就满了，人还在那儿坐着）。
 * 一段夜觉可以长（480），一顿饭、一次聊天不行。
 */
const PART_TICKS_CEILING: Readonly<Record<DayPart, number>> = {
  sleep: 480,
  // R666：一顿饭最多 50 分钟，不是 2 小时。
  // 原来上限 120：早餐从 07:31 一直"吃"到 09:31、午饭 12:32-14:31，一天 5 小时在饭里
  // （三天审计口径：吃 4.0-5.0h/天）。饭点窗口本来就是留给吃饭+走路的，
  // 吃满整段等于把窗口当饭局；吃完剩下的时间该是自己的。
  meal: MEAL_TICKS,
  work: WORK_TICKS,
  study: STUDY_TICKS,
  social: SOCIAL_TICKS,
  leisure: 120,
}

/**
 * R573：一条"去某个场所做某件事"的意图。
 *
 * **没有 stationId**：公寓的床、餐馆的桌子、海滩的沙子都不是站点——这些地方压根没有设施模型。
 * 人到场就是到场了：`sim/step.ts` 见到"这个场所没有这类设施"会在原地开活动，而不是把人晾着。
 *
 * 时长按**作息还剩多久**算，不用固定的 50/90 tick：去餐馆吃 10 分钟、走 30 tick 的路，那是白跑。
 */
function venueIntent(
  agent: Agent,
  place: Place,
  part: DayPart,
  remaining: number,
  reason: string,
  driver: MotiveDriver,
  skill?: 'code' | 'review' | 'research' | 'compute',
): LifeIntent {
  // 时长 = min(这一段的用途上限, 作息还剩多久)。
  //
  // **上限是关键**：上班按 WORK_TICKS 一小节一小节来，每节结束时重新看一眼作息——
  // 一口气干到段尾会跨过饭点（实测 09:00 出门的人干到 13:03 才吃午饭）；
  // 聊天/吃饭同理，不能让一次社交占掉整个上午。
  const ticks = Math.min(PART_TICKS_CEILING[part], Math.max(VENUE_TICKS_MIN, Math.round(remaining)))
  return {
    purpose: PART_PURPOSE[part],
    stationId: null,
    placeId: place.id,
    ticks,
    ...(skill === undefined ? {} : { skill }),
    driver,
    reason,
  }
}

/** 在某个工位上干活：能力按**站点的实际能力**定，别让本职评审的人坐在只写代码的桌上假装评审。 */
function workAtStation(agent: Agent, station: Station, placeId: string | null, remaining: number): LifeIntent {
  const preferred = SKILL_OF_ROLE[agent.role] ?? 'code'
  const skill = station.capabilities.includes(preferred)
    ? preferred
    : (station.capabilities.find((capability) =>
        capability === 'code' || capability === 'review' || capability === 'research' || capability === 'compute') ?? 'code')
  return {
    purpose: 'work',
    stationId: station.id,
    ...(placeId === null ? {} : { placeId }),
    skill,
    // 同上：不跨过作息分段。工位上"干到点"就结束，这一刻的剩余时间才是这次该干的量。
    ticks: Math.max(5, Math.min(WORK_TICKS, Math.round(remaining))),
    driver: 'routine',
    reason: '到了上班的点，自己去干活',
  }
}

/**
 * R573：这一刻他该做什么、该在哪里做。
 *
 * 决策顺序 = **需求插队 + 作息兜底**：饿了/困了/累了先解决（什么时候都一样），
 * 其余时间由作息回答"现在该上班、该吃饭、还是该出去转转"，场所由作息指定。
 * 所以不存在"五个人永远在同一间屋子"：他们各自的作息不同，去处也不同。
 */
export function intentOptions(world: World, agent: Agent): IntentOption[] {
  if (!available(agent)) return attributed('not-available', [])
  if (world.tasks.some((task) => task.status === 'ready')) return attributed('task-ready', [])

  const needs = needsOf(agent)
  // R573：他现在在作息的哪一段、这段还要走多久、该在哪类地方。
  const minute = minuteOfDay(world.tick)
  // R655：作息按"世界日序"选表——周末不上班。
  const slot = slotAt(planOf(agent.id, dayNumberAt(world.tick)), minute)
  const row = slot.row
  const remaining = slot.until - minute
  const here = placeOf(world, agent)
  const home = homeOf(world, agent)
  const office = pickVenue(world, agent, 'work')

  // 1) 吃饭：饿了就吃（任何时间），**到了饭点也吃**——不必等到饥饿值跌破阈值。
  //
  // 城里有饭馆/便利店就去那儿吃。"分场所"最先被看见的就是这一条：
  // 以前五个人的午饭在办公室茶水间解决，现在得走到街上去。
  // R147：上班时段用更高的门槛（HUNGER_URGENT），散班了才按老口径（HUNGER_LOW）。
  const hungerGate = row.part === 'work' ? HUNGER_URGENT : HUNGER_LOW
  if (needs.hunger < hungerGate || (row.part === 'meal' && needs.hunger < MEAL_FULL)) {
    const hungry = needs.hunger < hungerGate
    const reason = hungry ? '饿了，去吃点东西' : '到饭点了，去吃饭'
    const food = pickVenue(world, agent, 'food')
    if (food !== null) {
      return attributed('hungry-no-breakroom', [{ score: 1, intent: venueIntent(agent, food, 'meal', remaining, reason, 'need') }])
    }
    // 一城一地的老世界（没有饭馆）：仍是茶水间那一套，一个字都不改。
    const station = freeStation(world, agent, ['rest'], (candidate) => candidate.kind === 'breakroom')
    // 饿了却没有吃饭的地方：去茶水间附近等着，不要转头去干活。
    //
    // R528：这一档是**真机上最热的**——56 人 / 4 张茶水间座位，一天里 11845 次决策卡在这里
    // （占全部非 ok 的 42%，比「没工位」高两个数量级）。以前它返回 null，人就原地站着。
    if (station === null) {
      return attributed('hungry-no-breakroom', [waitOption(world, agent, ['rest'], 'need', (candidate) => candidate.kind === 'breakroom')])
    }
    return attributed('hungry-no-breakroom', [{ score: 1, intent: { purpose: 'meal', stationId: station.id, ticks: MEAL_TICKS, driver: 'need', reason } }])
  }

  // 2) 夜里：回家睡（R573）。没有"家"的世界仍睡休息位——R532 的翻台口径不变。
  //
  // **门槛只在"要抢公共床位"时才需要**：
  // R532 加 SLEEP_ENERGY_LOW 的原因是 56 个人整夜抢 22 张床、一张床一晚只翻一次台。
  // 回家睡不占任何公共资源（每个人睡自己的公寓），所以城里**到点就睡**；
  // 而一城一地的老世界仍然睡休息位，那张门槛原样保留——两条都不会退化。
  if (row.part === 'sleep' && (home !== null || needs.energy < SLEEP_ENERGY_LOW)) {
    if (home !== null) {
      return attributed('night-no-rest', [{ score: 0.95, intent: venueIntent(agent, home, 'sleep', remaining, '夜深了，回家睡一觉', 'need') }])
    }
    const station = freeStation(world, agent, ['rest'])
    // R527-2：夜里**没有床位**是最常见的一档（24 人 / 10 张休息位，实测一天 5764 次）。
    // 和干活一样，没床位就去休息区附近排着队——不是站在别处发呆。
    if (station === null) return attributed('night-no-rest', [waitOption(world, agent, ['rest'], 'need')])
    return attributed('night-no-rest', [{ score: 0.95, intent: { purpose: 'sleep', stationId: station.id, ticks: SLEEP_TICKS, driver: 'need', reason: '夜深了，去睡一觉' } }])
  }

  // 3) 累了：歇一会儿。所在场所有休息位就坐；压根没有休息位的地方（公寓/海滩/餐馆）就地歇。
  // R147：上班时段同理——累了先忍住，别为了一次小憩来回跑 30 分钟。
  if (needs.energy < (row.part === 'work' ? ENERGY_URGENT : ENERGY_LOW)) {
    const station = freeStation(world, agent, ['rest'])
    if (station !== null) {
      return attributed('no-rest-station', [{ score: 0.8, intent: { purpose: 'rest', stationId: station.id, ticks: NAP_TICKS, driver: 'need', reason: '有点累，歇一会儿' } }])
    }
    // 办公室有休息位、只是坐满了 → 老口径（不发意图，站着等）；别处根本没这类设施 → 就地歇着。
    if (here !== null && placeRoleOf(here) !== 'work' && !hasFacilityIn(world, here.id, ['rest'])) {
      return attributed('ok', [{ score: 0.8, intent: venueIntent(agent, here, 'leisure', remaining, '有点累，就地歇一会儿', 'need') }])
    }
    return attributed('no-rest-station', [{ score: 0.8, intent: null }])
  }

  const options: IntentOption[] = []

  // 3.5) 赴约：答应过别人的事，快到点了就真的去。
  //
  // 为什么必须单独一条：实测 22 条 missed 里 **0 条有交集**——不是裁决误判，
  // 而是承诺从来没影响过行为：人许完愿照常去上班/学习，然后被判失约。
  const appointment = serviceableAppointmentOf(world, agent)
  if (appointment !== null) {
    options.push({
      score: 0.9,
      intent: {
        purpose: 'social',
        stationId: appointment.stationId,
        ticks: SOCIAL_TICKS,
        driver: 'duty',
        reason: '快到点了，去找' + appointment.peerName + '把答应的「' + appointment.what + '」办了',
      },
    })
  }

  // 4) 想说话：城里出去找人（饭馆/健身房/海滩）；一城一地的世界仍是办公室里那几张会话椅。
  //    先加入已经在聊的人，否则找最熟的人、去他附近。
  if (needs.social < SOCIAL_LOW && world.agents.length > 1) {
    const venue = socialVenueOf(world, agent)
    if (venue !== null) {
      options.push({ score: 0.7, intent: venueIntent(agent, venue, 'social', remaining, '想找人聊两句', 'need') })
    } else {
      const stationId = socialStationId(world, agent)
      if (stationId !== null) {
        options.push({ score: 0.7, intent: { purpose: 'social', stationId, ticks: SOCIAL_TICKS, driver: 'need', reason: '想找人聊两句' } })
      }
    }
  }

  // 5) 作息里的工作段：去办公室的工位；办公室坐满了就**在家干**——不要五个人挤一屋（R573）。
  if (row.part === 'work') {
    const preferred = SKILL_OF_ROLE[agent.role] ?? 'code'
    // 只有"城里有家可回"时才让位：一城一地的老世界没有别处可去，仍按老口径排队。
    // R668：坐满 = 一个空工位都没有（见 roomFor）。
    const spill = office !== null && home !== null && !roomFor(world, agent, office)
    if (office !== null && !spill) {
      if (agent.placeId !== office.id) {
        // 人在外面：先出行回办公室，到了再按能力找座（落地会重放这次活动，见 step.ts）。
        return attributed('ok', [...options, { score: 0.65, intent: venueIntent(agent, office, 'work', remaining, '到了上班的点，回办公室干活', 'routine', preferred) }])
      }
      // 先找本职工位；满员/太远就退到任意工位，别为了“职位标签”横穿全城。
      const station = freeStation(world, agent, [preferred]) ?? freeStation(world, agent, WORK_CAPABILITIES)
      if (station !== null) {
        return attributed('no-work-station', [...options, { score: 0.65, intent: workAtStation(agent, station, office.id, remaining) }])
      }
    }
    if (home !== null) {
      const reason = spill ? '办公室坐满了，在家干活' : '办公室这会儿没空位，在家干活'
      return attributed('no-work-station', [...options, { score: 0.6, intent: venueIntent(agent, home, 'work', remaining, reason, 'routine', preferred) }])
    }
    // 没有办公室也没有家：老口径——工位满了就去目的地附近等着（R527）。
    const station = freeStation(world, agent, [preferred]) ?? freeStation(world, agent, WORK_CAPABILITIES)
    if (station === null) return attributed('no-work-station', [...options, waitOption(world, agent, WORK_CAPABILITIES, 'routine')])
    return attributed('no-work-station', [...options, { score: 0.65, intent: workAtStation(agent, station, null, remaining) }])
  }

  // 6) 作息里的其余时间：在家学习、出去放松（R573）。
  if (home !== null) {
    // R694：19:00-22:00 是社交段，就该真的去社交。
    //
    // 现场：真机 20:00 / 21:13 采样，五个人全在「休息」或各自回家——作息表写着 social，
    // 但这一档给的是 leisure（= rest）。段名叫社交、做的是躺平。
    // 现在：社交段去有人的地方找人聊（socialVenueOf 优先挑已经有人在的场所），
    // 只有 leisure 段才去放松。两只都还是**已有**活法，不新增概念。
    // R724：社交段也不是整段都在社交。
    //
    // 真机流水（刘忍）：18:31-21:00 连着四段「聊天@便利店」，两小时半；整晚只做了一件事。
    // 原因不是 bug，是规则太硬——作息写着 social，就**无条件**去社交，社交需求早就满了还在聊。
    // 现在：需求已经满足（≥ SOCIAL_ENOUGH）就去放松；没满足才出门找人。
    if (row.part === 'social' && world.agents.length > 1 && needs.social < SOCIAL_ENOUGH) {
      const talk = socialVenueOf(world, agent)
      if (talk !== null) {
        return attributed('ok', [...options, { score: 0.5, intent: venueIntent(agent, talk, 'social', remaining, '这个点了，出门见见人', 'routine') }])
      }
    }
    if (row.part === 'social' || row.part === 'leisure') {
      const leisure = pickVenue(world, agent, 'leisure') ?? home
      const reason = row.part === 'social' ? '出门转转，看看有没有人' : '出去放松一下'
      return attributed('ok', [...options, { score: 0.5, intent: venueIntent(agent, leisure, 'leisure', remaining, reason, 'routine') }])
    }
    // R692：晚上不是五个人一起学习。
    //
    // 真机采样：kp/陈栋/刘忍/元朝 都在 21:30-22:54 之间「在家学习」，时间几乎重合——
    // 因为这一档只有一条出口。真实的晚上有人看书、有人出去找人、有人就歇着。
    // 这里只用**已有**的三种活法按性格分（不新增概念）：
    //   社交需求低 → 出去找人聊天；认真的（diligence 高）→ 在家学；其余 → 在家歇着。
    if (row.part === 'study' && remaining >= VENUE_TICKS_MIN) {
      if (needs.social < SOCIAL_LOW && world.agents.length > 1) {
        const talk = socialVenueOf(world, agent)
        if (talk !== null) {
          return attributed('ok', [...options, { score: 0.55, intent: venueIntent(agent, talk, 'social', remaining, '晚上一个人待着没意思，出去找人聊聊', 'need') }])
        }
      }
      const diligence = agent.traits?.diligence ?? 0.5
      if (diligence < 0.6) {
        return attributed('ok', [...options, { score: 0.5, intent: venueIntent(agent, home, 'leisure', remaining, '晚上没什么事，在家歇着', 'routine') }])
      }
    }
    // 学习段（以及饭点/班次的零头）：在家学点东西，不必为十分钟再跑一趟街。
    return attributed('ok', [...options, { score: 0.5, intent: venueIntent(agent, home, 'study', remaining, '闲着，在家学点东西', 'routine') }])
  }

  // 一城一地的老世界（没有家/没有可辨认的场所）：仍走老口径——学点东西，附近没有就在目的地附近等。
  const studyStation = freeStation(world, agent, ['research', 'code'])
  if (studyStation === null) return attributed('need-null', [...options, waitOption(world, agent, ['research', 'code'], 'routine')])
  const studySkill: 'research' | 'code' = studyStation.capabilities.includes('research') ? 'research' : 'code'
  return attributed('need-null', [...options, { score: 0.5, intent: { purpose: 'study', stationId: studyStation.id, skill: studySkill, ticks: STUDY_TICKS, driver: 'routine', reason: '闲着，学点东西' } }])
}

/** 性格缺省：老档没有 traits 时按中庸处理，不改变老档行为太多。 */
function traitOf(agent: Agent, key: 'diligence' | 'duty'): number {
  const value = agent.traits?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5
}

/**
 * R515/R521：一条记忆是好事、坏事还是闲事。只看已有字段（kind/summary），不新增 polarity 字段。
 *
 * - `没做完：` 开头 = 负向：`sim/memory.ts` 的 summarizeActivity 对 interrupted 活动只加这个
 *   前缀（`没做完：干活` / `没做完：工单「X」`）；承诺被判 missed 时也用它。
 * - `工单` 开头 = 正向：同一函数对带工单触发的活动写 `工单「X」`，即真的把一张单办成了。
 * - `守约：` 开头 = 正向：R521 起 `sim/commitments.ts` 裁决成 kept 时给双方各写一条
 *   （`守约：答应b的「一起吃饭」兑现了`），于是"兑现了承诺"真的抬高心情。
 * - 其余（吃饭/睡觉/干活/学习/聊天/日小结）中性：日常琐事不构成心情。这一点是刻意的——
 *   若把它们也算正向，golden 世界跑一天就有 30+ 条完成记忆，心情恒为 +1，加权退化成常数偏置，
 *   那就不是"记忆影响决策"，而是"永远 +10%"。
 *
 * 曾经的盲区（R521 已补）：承诺以前只改 Commitment.status、不写情节记忆，所以守约/爽约读不到；
 * 现在两条裁决都会产出上面两种前缀的记忆，这里不需要为新概念增加分支。
 */
function moodPolarityOf(episode: Episode): -1 | 0 | 1 {
  if (episode.summary.startsWith('没做完：')) return -1
  if (episode.summary.startsWith('守约：')) return 1
  if (episode.summary.startsWith('工单')) return 1
  return 0
}

/**
 * R515：最近的记忆 → 心情 [-1, 1]。没有可计分的记忆返回 0（= 零影响，老行为不变）。
 *
 * 分量：mood = clamp(Σ ±salience)，每条 salience 本来就在 [0,1]，所以正负相抵、到顶封边。
 * 不做平均：按平均的话，一条 0.2 的小失误（"没做完：吃了顿饭"）就等于"一天全毁"；
 * 按求和，小事就只是小事，几件重要的坏事才压得住。
 * 纯函数：只读 episodes 与 nowTick，不看世界其他状态，无随机——同输入必须同结果。
 *
 * **export 只为测试**：生产只在本文件用；窗口与幅度被 14 条数值断言钉住，删 export 就得连断言一起删。
 */
export function memoryMood(agent: Agent, nowTick: number): number {
  const from = nowTick - MEMORY_MOOD_WINDOW
  let mood = 0
  for (const episode of agent.episodes ?? []) {
    if (episode.tick < from || episode.tick > nowTick) continue
    const sign = moodPolarityOf(episode)
    if (sign === 0) continue
    // salience 是 0-1 的"有多值得记住"；老档万一缺这个字段，按 0 处理——别让 NaN 流进决策。
    const weight = Number.isFinite(episode.salience) ? Math.min(1, Math.max(0, episode.salience)) : 0
    mood += sign * weight
  }
  return Math.min(1, Math.max(-1, mood))
}

/**
 * R515：把心情折成"社交 vs 工作/学习"的乘数，幅度 ≤ MEMORY_MOOD_WEIGHT（±10%）。
 *
 * 方向：最近净是办成的事 → 坐得住干活、少掺和闲聊；净是没做完 → 想找人说话缓缓、少啃硬活。
 * 吃饭/睡觉/休息恒为 1：它们由需求驱动，不该被心情动摇（intentOptions 里本来也提前 return）。
 */
export function memoryWeightOf(purpose: LifePurpose, mood: number): number {
  const tilt = MEMORY_MOOD_WEIGHT * Math.min(1, Math.max(-1, mood))
  if (purpose === 'work' || purpose === 'study') return 1 + tilt
  if (purpose === 'social') return 1 - tilt
  return 1
}

/**
 * R498-B2：把候选按性格加权后取最高分。
 *
 * 为什么不是纯权重：纯权重是弱机制——需求贴阈值时要做大 3 倍以上才翻得动。
 * 所以可见差异还要靠 L2 硬规则与承诺（H3/H7）；这里只先让"同样有空"的人分出偏好。
 */
function weightedScore(option: IntentOption, agent: Agent, mood: number): number {
  const purpose = option.intent?.purpose
  if (purpose === undefined) return option.score
  // R515：记忆只做小幅乘数，叠在性格权重之上；meal/sleep/rest 的乘数恒为 1。
  const remembered = memoryWeightOf(purpose, mood)
  if (purpose === 'work' || purpose === 'study') {
    // 干劲 0→×0.8，1→×1.2。
    return option.score * (0.8 + 0.4 * traitOf(agent, 'diligence')) * remembered
  }
  if (purpose === 'social') {
    // 越有干劲越不急着闲聊，但幅度要小：社交本身有需求驱动。
    return option.score * (1.1 - 0.2 * traitOf(agent, 'diligence')) * remembered
  }
  return option.score * remembered
}

export function chooseLife(world: World, agent: Agent): LifeIntent | null {
  const options = intentOptions(world, agent).filter((option) => option.intent !== null)
  if (options.length === 0) return null
  // R515：心情一个 tick 只算一次——同一批候选看到的是同一份记忆。
  const mood = memoryMood(agent, world.tick)
  let best = options[0]!
  let bestScore = weightedScore(best, agent, mood)
  for (const option of options.slice(1)) {
    const score = weightedScore(option, agent, mood)
    // 同分保持旧顺序，保证确定性。
    if (score > bestScore) {
      best = option
      bestScore = score
    }
  }
  const chosen = best.intent
  if (chosen === null) return null
  // H38：动机拼进"为什么"那句话的**唯一出口**（见 `LifeIntent.reason` 的注释）：
  // `selfLifeCommands` 与 `sim/step.ts` 的活动结束自选都只认这里交出去的文案，所以
  // 不用给 Activity 加字段，也不会出现"一条带前缀、一条不带"。决策本身一个字没动。
  if (chosen.driver === undefined) return chosen
  return { ...chosen, reason: chosen.driver + ': ' + chosen.reason }
}

export type SelfLifeCommand = Extract<WorldCommand, { kind: 'agentActivity' }>

/** 本 tick 由角色自己发起的活动命令。 */
export function selfLifeCommands(world: World): SelfLifeCommand[] {
  const commands: SelfLifeCommand[] = []
  for (const agent of world.agents) {
    const intent = chooseLife(world, agent)
    if (intent === null) continue
    // R527：抢不到座位的人去"目的地附近"排队，而不是站在原歇脚点发呆。
    //
    // 判据是"rest、**没有站点**、**也没有指定场所**"：吃饭/睡觉/休息在站点的世界里一定带站点，
    // 只有 waitOption 会这样产生。R573 补了后半句——"去健身房/海滩放松"也是 rest 且没站点，
    // 但它带着 placeId（人会走过去），不能当成"在这里等着"，否则等待点会把歇脚点拽回原处。
    // 改的是 hangout（待命流程的锚点，见 sim/idle.ts），不是 position——位置由 idle 推进
    // 一 tick 走一步挪过去，不瞬移。hangout 本身是派生量（world/reconcile.ts 会按站点重算），
    // 所以这里不用为"临时"另存一份原值：座位一旦空出来，他接了别的活动就会离开。
    if (intent.purpose === 'rest' && intent.stationId === null && intent.placeId === undefined) {
      const spot = waitSpot(world, agent)
      if (spot !== null) agent.hangout = spot
    }
    commands.push({
      kind: 'agentActivity',
      agentId: agent.id,
      activity: intent.purpose === 'social' ? 'meet' : intent.purpose === 'work' || intent.purpose === 'study' ? 'work' : 'rest',
      ticks: intent.ticks,
      purpose: intent.purpose,
      ...(intent.skill === undefined ? {} : { skill: intent.skill }),
      ...(intent.stationId === null ? {} : { stationId: intent.stationId }),
      // R573：目标场所 —— 与当前所在地不同时，applyAgentActivity 会先出行再重放这次活动。
      ...(intent.placeId === undefined ? {} : { placeId: intent.placeId }),
      trigger: { kind: 'self', text: intent.reason },
    })
  }
  return commands
}
