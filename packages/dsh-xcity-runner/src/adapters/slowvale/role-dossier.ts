/**
 * 流程 3：角色档案的「记忆」「变化」两个页签。
 *
 * ## 这两个页签之前为什么是空的
 *
 * 路由回 `{}` 兜底（200），前端把缺字段当空列表画，所以"点了没反应"。
 * 但世界其实有真数据：
 * - 记忆 ← `agent.episodes`（内核记录的情节：和谁、在哪、做了什么）；
 * - 变化 ← `world.activities`（角色真的做过的每段活动，就是"这段时间发生了什么"）。
 *
 * 所以这里全部是**投影**：不编内容、不写盘、不调用外部服务。
 *
 * ## 契约（从 GameView 的 RoleDossier 读出来的）
 *
 * - GET /game/role-memories → `{items:[{id, day_number, kind, content}], has_more}`，
 *   kind 只能是 daily_event / player_bond（前端按这张表排序）；
 *   分页参数为 kind / before_day / before_id，按天从新到旧。
 * - GET /game/role-changes → `{summaries, events, from_day, through_day}`，
 *   event 为 `{group, text, day_number, time_label}`，group 必须落在前端的图标表里
 *   （relationship/work/money/body/skill/routine/housing/justice/medical/player/phone/safety/achievement/mood）。
 *
 * summaries 是"每日财务/工作变动小结"——本镇没有这套账，给空数组而不是编 0 变更。
 */
import { gameClockOf } from './game-clock.js'
import { activityLabelOf } from './logs.js'
import type { WorldAgentLike, WorldLike } from './types.js'
import { CODES } from './availability.js'

export interface DossierQuery {
  role_id?: string | null
  kind?: string | null
  before_day?: string | null
  before_id?: string | null
  days?: string | null
}

/** 记忆类型：前端只认这两个值（gt 表的键）。 */
const MEMORY_DAILY = 'daily_event'
const MEMORY_BOND = 'player_bond'

/** 一页最多给多少条（前端"加载更多"按游标翻页）。 */
const MEMORY_PAGE = 30
/** 变化最多给多少条。 */
const CHANGE_LIMIT = 60
/** 变化默认看最近几天（前端默认 days=7）。 */
const DEFAULT_DAYS = 7

/** 活动/记忆分组 → 前端的图标键白名单（见文件头）。 */
type EventGroup = 'relationship' | 'work' | 'routine' | 'skill' | 'player' | 'body'

function groupOf(kind: string, purpose: string | null | undefined, triggerKind: string | null | undefined): EventGroup {
  if (triggerKind === 'player') return 'player'
  if (purpose === 'study') return 'skill'
  if (purpose === 'sleep') return 'body'
  if (kind === 'work') return 'work'
  if (kind === 'meet') return 'relationship'
  return 'routine'
}

function resolveAgent(world: WorldLike | null, wanted: string | null | undefined, fallback: string): WorldAgentLike | null {
  if (world === null) return null
  const id = wanted === null || wanted === undefined || wanted === '' ? fallback : wanted
  return world.agents.find((agent) => agent.id === id) ?? null
}

/**
 * 角色记忆：来自 agent.episodes，按天从新到旧分页。
 *
 * 和玩家有关的记忆单独标成 player_bond（前端会加一颗心），判定依据是
 * 这段情节确实和观众角色同场——不是"凡是玩家就标"，那也是编。
 */
export function projectRoleMemories(
  world: WorldLike | null,
  opts: { viewerRoleId: string },
  query: DossierQuery,
): Record<string, unknown> {
  const agent = resolveAgent(world, query.role_id, opts.viewerRoleId)
  if (agent === null) {
    return { items: [], has_more: false, next_cursor: null, code: CODES.noRole, message: '世界里没有这个角色' }
  }
  const wantedKind = query.kind === MEMORY_BOND || query.kind === MEMORY_DAILY ? query.kind : null
  const beforeDay = numberOrNull(query.before_day)
  const beforeId = numberOrNull(query.before_id)
  const nameOf = (id: string): string => world?.agents.find((candidate) => candidate.id === id)?.name ?? id
  const placeOf = (id: string | undefined): string | null => {
    if (id === undefined) return null
    return world?.places?.find((place) => place.id === id)?.name ?? null
  }

  const rows = (agent.episodes ?? [])
    .map((episode, index) => {
      const clock = gameClockOf(episode.tick)
      const withIds = (episode.with ?? []).filter((id) => id !== agent.id)
      const bond = withIds.includes(opts.viewerRoleId)
      const place = placeOf(episode.placeId)
      const companions = withIds.map(nameOf)
      const suffix = [place, companions.length === 0 ? null : '与 ' + companions.join('、')].filter((part) => part !== null).join(' · ')
      return {
        id: episode.tick * 100 + (index % 100),
        day_number: clock.dayNumber,
        kind: bond ? MEMORY_BOND : MEMORY_DAILY,
        content: suffix === '' ? episode.summary : episode.summary + ' · ' + suffix,
      }
    })
    .filter((row) => wantedKind === null || row.kind === wantedKind)
    .filter((row) => beforeDay === null || row.day_number < beforeDay || (row.day_number === beforeDay && (beforeId === null || row.id < beforeId)))
    // 从新到旧：前端按 first-seen 顺序分组，新的一天排在最上面。
    .sort((left, right) => right.day_number - left.day_number || right.id - left.id)

  const page = rows.slice(0, MEMORY_PAGE)
  return {
    items: page,
    has_more: rows.length > page.length,
    next_cursor: page.length === 0 ? null : { day_number: page[page.length - 1]?.day_number ?? null, id: page[page.length - 1]?.id ?? null },
    ...(page.length === 0 ? { code: CODES.noMemories, message: '这个角色还没有被记录下来的情节' } : {}),
  }
}

/**
 * 角色变化：把"这个角色最近做过的活动"投影成里程碑列表。
 *
 * 不写 summaries（本镇没有每日财务/工作结算），只用 events 给真实内容；
 * 每条 event 都能对回一段活动，不是编的。
 */
export function projectRoleChanges(
  world: WorldLike | null,
  opts: { viewerRoleId: string },
  query: DossierQuery,
): Record<string, unknown> {
  const agent = resolveAgent(world, query.role_id, opts.viewerRoleId)
  const now = gameClockOf(world?.tick ?? 0)
  const days = clampDays(numberOrNull(query.days))
  const fromDay = Math.max(1, now.dayNumber - days + 1)
  if (agent === null) {
    return { summaries: [], events: [], from_day: fromDay, through_day: now.dayNumber, code: CODES.noRole, message: '世界里没有这个角色' }
  }
  const nameOfPlace = (placeId: string): string | null => world?.places?.find((place) => place.id === placeId)?.name ?? null
  const events = (world?.activities ?? [])
    .filter((activity) => activity.agentId === agent.id && activity.startedAt <= (world?.tick ?? 0))
    .map((activity) => {
      const clock = gameClockOf(activity.startedAt)
      const place = nameOfPlace(activity.placeId)
      const label = activityLabelOf(activity.kind, activity.purpose)
      return {
        group: groupOf(activity.kind, activity.purpose, activity.trigger?.kind),
        text: place === null ? label : label + ' · ' + place,
        day_number: clock.dayNumber,
        time_label: clock.modernTime,
        // 前端据 log_jump 跳日志；有记账序号才给，没记账的条目不可点。
        ...(activity.startedLogSeq === undefined ? {} : { log_jump: { record_ids: [activity.startedLogSeq] } }),
      }
    })
    .filter((event) => event.day_number >= fromDay)
    .sort((left, right) => right.day_number - left.day_number || right.time_label.localeCompare(left.time_label))
    .slice(0, CHANGE_LIMIT)

  return {
    summaries: [],
    events,
    from_day: fromDay,
    through_day: now.dayNumber,
    ...(events.length === 0 ? { code: CODES.noChanges, message: '最近 ' + String(days) + ' 天没有留下活动记录' } : {}),
  }
}

function numberOrNull(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

function clampDays(raw: number | null): number {
  if (raw === null || raw < 1) return DEFAULT_DAYS
  return Math.min(30, Math.floor(raw))
}
