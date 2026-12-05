/**
 * R567-02：/game/relationship-map —— 角色关系图（「我的圈子」与角色档案里的关系图共用它）。
 *
 * ## 前端读什么（bundle 里逐条对过）
 *
 * - roles[]：role_id / name / community_id / connection_ids（常来往的人）；
 * - communities[]：community_id / member_ids / core_role_ids（团体标签取 core 的名字）；
 * - edges[]：role_id_a / role_id_b / closeness（close | frequent | known，前端按它上色）；
 * - viewer_role_id。
 *
 * 两条**会抛错**的不变量（GameView 的 tp() 与 k8()）：
 * 1. communities.member_ids 里的人必须都在 roles 里 —— 否则「关系团体引用了不存在的角色」；
 * 2. connection_ids 里的每个人必须有一条对应的 edge —— 否则「常来往对象缺少图节点或连线」。
 * 所以连接表**只从 edges 派生**，不另算一份。
 *
 * ## 亲疏从哪推：三样都是世界真的存着的
 *
 * | 证据 | 来源字段 | 含义 |
 * |---|---|---|
 * | 同场 | activities（同一场所、时间段重叠） | 真的待在一起过 |
 * | 记忆 | agent.episodes[].with | 情节记忆里记下了对方 |
 * | 熟悉 | agent.affinity[对方] | 内核维护的 0–100 |
 * 三样都没有的一对**不画线**（宁可少一根线，也不编一段没发生过的关系）。
 *
 * ## 团体怎么分：按「最常在哪个场所」聚
 *
 * 没有社交图谱可用时，最诚实的团体就是**共处一地**：把每个角色活动最多的场所当作它的归属，
 * 同一场所的人算一个团体，core 取活动最多的两位（前端的团体标签就用他们俩的名字）。
 * 这不发明「社群」这种概念——它读起来就是「同一处地方的人」。
 */

import type { LogActivity } from './logs.js'
import type { WorldAgentLike, WorldLike } from './types.js'

/** 亲疏分档（前端按 is-close / is-frequent / is-known 上色）。 */
type Closeness = 'close' | 'frequent' | 'known'

/** 关系图响应。 */
export interface RelationshipMapBody {
  roles: Record<string, unknown>[]
  communities: Record<string, unknown>[]
  edges: Record<string, unknown>[]
  nodes: Record<string, unknown>[]
  viewer_role_id: string | null
}

/** 分档阈值：同场 3 段 + 记忆 3 条 + 熟悉 2 分 = 8（满分）；3 分以上算常来往。 */
const CLOSE_SCORE = 6
const FREQUENT_SCORE = 3

function emptyBody(viewerRoleId: string | null): RelationshipMapBody {
  return { roles: [], communities: [], edges: [], nodes: [], viewer_role_id: viewerRoleId }
}

function endOf(activity: LogActivity): number {
  return activity.endedAt ?? activity.endsAt
}

/** 两段活动是否同场且时间重叠。 */
function coPresent(a: LogActivity, b: LogActivity): boolean {
  return a.placeId === b.placeId && a.startedAt < endOf(b) && b.startedAt < endOf(a)
}

function sharedActivityCount(mine: readonly LogActivity[], theirs: readonly LogActivity[]): number {
  let count = 0
  for (const a of mine) {
    for (const b of theirs) {
      if (coPresent(a, b)) count += 1
    }
  }
  return count
}

function episodeCountOf(agent: WorldAgentLike, otherId: string): number {
  let count = 0
  for (const episode of agent.episodes ?? []) {
    if ((episode.with ?? []).includes(otherId)) count += 1
  }
  return count
}

function affinityOf(agent: WorldAgentLike, otherId: string): number {
  const value = agent.affinity?.[otherId]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function closenessOf(score: number): Closeness {
  if (score >= CLOSE_SCORE) return 'close'
  if (score >= FREQUENT_SCORE) return 'frequent'
  return 'known'
}

/** 角色活动最多的场所；一次活动都没有就落到它现在待的地方。 */
function dominantPlaceOf(activities: readonly LogActivity[], fallback: string): string {
  const counts = new Map<string, number>()
  for (const activity of activities) counts.set(activity.placeId, (counts.get(activity.placeId) ?? 0) + 1)
  let best = fallback
  let bestCount = 0
  for (const [placeId, count] of counts) {
    // 平票保留先出现的那个：同一份世界每次得到同一张图。
    if (count > bestCount) {
      best = placeId
      bestCount = count
    }
  }
  return best
}

export function projectRelationshipMap(world: WorldLike | null, viewerRoleId: string): RelationshipMapBody {
  if (world === null) return emptyBody(viewerRoleId === '' ? null : viewerRoleId)
  const agents = world.agents
  if (agents.length === 0) return emptyBody(viewerRoleId === '' ? null : viewerRoleId)

  const activitiesOf = new Map<string, LogActivity[]>()
  for (const agent of agents) activitiesOf.set(agent.id, [])
  for (const activity of world.activities ?? []) activitiesOf.get(activity.agentId)?.push(activity)

  // ── 连线：只画有证据的一对 ────────────────────────────────────────────────
  const edges: Record<string, unknown>[] = []
  const tieTo = new Map<string, string[]>()
  for (const agent of agents) tieTo.set(agent.id, [])
  for (let i = 0; i < agents.length; i += 1) {
    const a = agents[i]
    if (a === undefined) continue
    for (let j = i + 1; j < agents.length; j += 1) {
      const b = agents[j]
      if (b === undefined) continue
      const shared = sharedActivityCount(activitiesOf.get(a.id) ?? [], activitiesOf.get(b.id) ?? [])
      const memories = episodeCountOf(a, b.id) + episodeCountOf(b, a.id)
      const affinity = Math.max(affinityOf(a, b.id), affinityOf(b, a.id))
      const score = Math.min(3, shared) + Math.min(3, memories) + (affinity >= 80 ? 2 : affinity >= 60 ? 1 : 0)
      if (score === 0) continue
      edges.push({
        role_id_a: a.id,
        role_id_b: b.id,
        closeness: closenessOf(score),
        // 下面三个是推导依据（前端不读），留着是为了 review 时能对着世界核账。
        shared_activities: shared,
        memories,
        affinity,
      })
      tieTo.get(a.id)?.push(b.id)
      tieTo.get(b.id)?.push(a.id)
    }
  }

  // ── 团体：按「最常在哪儿」聚 ─────────────────────────────────────────────
  const placeOf = new Map<string, string>()
  for (const agent of agents) {
    placeOf.set(agent.id, dominantPlaceOf(activitiesOf.get(agent.id) ?? [], agent.placeId ?? ''))
  }
  const membersOfPlace = new Map<string, string[]>()
  for (const agent of agents) {
    const placeId = placeOf.get(agent.id) ?? ''
    const members = membersOfPlace.get(placeId) ?? []
    members.push(agent.id)
    membersOfPlace.set(placeId, members)
  }
  const communities = [...membersOfPlace.entries()].map(([placeId, members]) => {
    const byActivity = [...members].sort((left, right) => {
      const countLeft = (activitiesOf.get(left) ?? []).length
      const countRight = (activitiesOf.get(right) ?? []).length
      return countRight - countLeft || left.localeCompare(right)
    })
    return {
      community_id: placeId,
      member_ids: members,
      core_role_ids: byActivity.slice(0, Math.min(2, byActivity.length)),
    }
  })
  const communityOf = new Map<string, string>()
  for (const community of communities) {
    for (const memberId of community.member_ids) communityOf.set(memberId, community.community_id)
  }

  const roles = agents.map((agent) => ({
    role_id: agent.id,
    name: agent.name,
    community_id: communityOf.get(agent.id) ?? '',
    connection_ids: tieTo.get(agent.id) ?? [],
  }))

  return {
    roles,
    communities,
    edges,
    // 前端自己算图形布局（tp()），不读这个字段；留着是为了让形状与空态一致。
    nodes: [],
    viewer_role_id: viewerRoleId === '' ? (agents[0]?.id ?? null) : viewerRoleId,
  }
}
