/**
 * R567-03：/world/:id/bulletins —— 城市快讯（手机「新闻 → 快讯」页）。
 *
 * ## 前端读什么
 *
 * 校验器 S1() 只硬要两件事：bulletins 与 campaigns 必须是数组，fishing_contest 要么 null
 * 要么带 leaderboard 数组。列表里每条只读三个字段：bulletin_id（用于「未读」比对）、
 * title、content。bulletin_id 必须**正整数且随新消息递增**，否则「新」标记永远不亮/永远亮。
 *
 * ## 公告从哪来：世界里真的发生过的事
 *
 * 一天里谁干了什么，世界的 activities 就是原始账本。快讯只取**值得公示**的
 * （干活 / 交谈），按「人 × 干什么 × 第几天 × 地点」合成一条：
 * 这样不会一屏都是同一个人在同一处刷的十条「干完了一段活」，也不是编一句没发生的事。
 * 数字（做了几次、最近一次几点）全部来自活动本身。
 *
 * ## 为什么 campaigns 恒为空
 *
 * 世界没有活动/赛事系统（钓鱼大赛、庙会那些是原版的内容日历）。给空数组是**语义诚实**：
 * 前端对空数组有自己的「最近没有安排活动」文案，编一场不存在的活动才是假数据。
 */

import { gameClockOf } from './game-clock.js'
import { activityLabelOf } from './logs.js'
import type { WorldLike } from './types.js'

/** 城市快讯响应。 */
export interface BulletinsBody {
  bulletins: Record<string, unknown>[]
  campaigns: Record<string, unknown>[]
  fishing_contest: null
}

/** 值得公示的活动种类：日常起居（休息/睡觉/闲逛）不是新闻。 */
const NOTABLE_KINDS = new Set(['work', 'meet'])

/** 一屏最多给多少条快讯。 */
const MAX_BULLETINS = 12

interface Group {
  agentId: string
  kind: string
  purpose: string | null
  day: number
  placeId: string
  count: number
  lastTick: number
  /** 世界日志水位（有的话用它当 bulletin_id，跨进程稳定）。 */
  lastSeq: number | null
}

function emptyBody(): BulletinsBody {
  return { bulletins: [], campaigns: [], fishing_contest: null }
}

export function projectBulletins(world: WorldLike | null): BulletinsBody {
  if (world === null) return emptyBody()

  const nameOf = (agentId: string): string => world.agents.find((agent) => agent.id === agentId)?.name ?? agentId
  const placeOf = (placeId: string): string => world.places?.find((place) => place.id === placeId)?.name ?? placeId

  const groups = new Map<string, Group>()
  for (const activity of world.activities ?? []) {
    // 只公示**已经发生完**的：还在进行中的活是日志的事，不是公告。
    if (activity.status === 'active') continue
    if (!NOTABLE_KINDS.has(activity.kind)) continue
    const lastTick = activity.endedAt ?? activity.endsAt
    const day = gameClockOf(lastTick).dayNumber
    const key = [activity.agentId, activity.kind, String(day), activity.placeId].join('|')
    const seq = activity.endedLogSeq ?? activity.startedLogSeq ?? null
    const existing = groups.get(key)
    if (existing === undefined) {
      groups.set(key, {
        agentId: activity.agentId,
        kind: activity.kind,
        purpose: activity.purpose ?? null,
        day,
        placeId: activity.placeId,
        count: 1,
        lastTick,
        lastSeq: seq,
      })
      continue
    }
    existing.count += 1
    if (lastTick >= existing.lastTick) {
      existing.lastTick = lastTick
      existing.purpose = activity.purpose ?? existing.purpose
    }
    if (seq !== null && (existing.lastSeq === null || seq > existing.lastSeq)) existing.lastSeq = seq
  }

  // 按时间排好，再单调化 id：前端拿 id 比大小算「未读」，跳号/回退都会让标记失灵。
  const ordered = [...groups.values()].sort((a, b) => a.lastTick - b.lastTick || (a.lastSeq ?? 0) - (b.lastSeq ?? 0))
  const idOf = new Map<Group, number>()
  let previous = 0
  for (const group of ordered) {
    const base = group.lastSeq ?? group.lastTick + 1
    const id = base > previous ? base : previous + 1
    previous = id
    idOf.set(group, id)
  }

  const bulletins = ordered.slice(-MAX_BULLETINS).reverse().map((group) => {
    const label = activityLabelOf(group.kind, group.purpose)
    const clock = gameClockOf(group.lastTick)
    return {
      bulletin_id: idOf.get(group) ?? 0,
      title: nameOf(group.agentId) + ' · ' + label,
      content: '第 ' + String(group.day) + ' 天 · ' + placeOf(group.placeId) + '：' + label +
        ' ' + String(group.count) + ' 次（最近一次 ' + clock.modernTime + '）。',
    }
  })

  return { bulletins, campaigns: [], fishing_contest: null }
}
