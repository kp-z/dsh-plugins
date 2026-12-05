/**
 * Slow Vale 前端所消费的世界视图。
 *
 * 这里**不复制** Slow Vale 的全部类型，只声明我们真正投影出去的部分：
 * 前端是编译产物，字段名是它定的，写错一个就白屏——所以每个字段旁边都记着
 * "为什么必须是这个名字"（来源：GameView.js 的 an() 校验器与 applyPayload()）。
 */

import type { LogActivity } from './logs.js'

/** world 内核里我们读到的角色。字段名来自 content/instantiate.ts。 */
export interface WorldAgentLike {
  /** 角色所在场所（world.places 的 id）。 */
  placeId?: string
  id: string
  name: string
  state?: string
  /** 正在进行的行为（work / meet / rest）；内核用它维持一段活动。 */
  activityKind?: string | null
  /** R478：这次活动的用途（meal/sleep/rest/social/study/work）；只影响徽章与动作。 */
  activityPurpose?: string | null
  station?: string | null
  targetStation?: string | null
  position?: { x?: number; z?: number }
  /** 剩余路径点（内核 sim/movement 用同一套；坐标就是地图像素）。 */
  path?: { x: number; z: number }[]
  facing?: number
  boundAgentId?: string | null
  /** R567-02：对其他角色的熟悉度（0–100）。关系图的一手证据（世界真的存了它）。 */
  affinity?: Record<string, number> | undefined
  /** R567-02：情节记忆（和谁、在哪、做了什么）。关系图的二手证据。 */
  episodes?: readonly WorldEpisodeLike[] | undefined
}

/**
 * R567-02：一段情节记忆（domain/types.ts 的 Episode 里我们用到的部分）。
 *
 * 关系图不能靠「编一条关系」：前端画的是团体、连线与亲疏，
 * 而这三样在世界上游都有真数据——Episode.with 记录了当时和谁在一起。
 */
export interface WorldEpisodeLike {
  tick: number
  kind: string
  summary: string
  /** 这段记忆里同场的人（agent id）。 */
  with?: readonly string[] | undefined
  placeId?: string | undefined
  salience?: number | undefined
}

/**
 * R567-01：一个工位（domain/types.ts 的 Station 里我们用到的部分）。
 *
 * 注册表与配方从它推：工位声明自己能干什么（capabilities），
 * 活动按工位落位，所以「哪类工位、要哪些能力、一次作业多久」都能从世界读出来。
 */
export interface WorldStationLike {
  id: string
  name: string
  /** desk / meeting / server / mailroom / lab / breakroom。 */
  kind: string
  /** 所属场所（world.places 的 id）。 */
  placeId: string
  /** 这个工位能提供的能力（code / review / research / converse / compute / deliver / rest）。 */
  capabilities?: readonly string[] | undefined
  capacity?: number | undefined
}

/** world 内核的世界快照。我们只读这几个字段。 */
export interface WorldLike {
  id: string
  createdAt?: string
  /** 城市里的场所（有它就能按场所投影在场与场景）。 */
  places?: { id: string; name: string; asset: string; spawn: { x: number; z: number } }[]
  defaultPlaceId?: string
  name: string
  tick: number
  paused?: boolean
  agents: WorldAgentLike[]
  /** R567-01：工位表（注册表/配方的推导来源）。 */
  stations?: readonly WorldStationLike[]
  activities?: readonly LogActivity[]
  logSeq?: number
  /** 世界事件流（日志投影的来源）。 */
  events?: { seq: number; tick: number; type: string; payload: Record<string, unknown> }[]
}

/** Slow Vale 的协议版本。与请求头 X-TCW-Protocol-Version 是同一个数字。 */
export const SLOWVALE_PROTOCOL_VERSION = 76

/** 一 tick 算多少游戏分钟。世界 10Hz，1440 tick 走完一天（约 2.4 分钟）。 */
export const TICKS_PER_GAME_MINUTE = 1
export const MINUTES_PER_DAY = 1440
