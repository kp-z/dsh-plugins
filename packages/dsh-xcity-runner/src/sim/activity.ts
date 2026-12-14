/**
 * 活动（Activity）：角色"正在做的那件事"的**身份**。
 *
 * 为什么需要它：以前只有 activityKind + activityUntil 两个散字段——
 * 没有 id、没有开始/结束、没有中断语义。于是：
 * · 前端头顶的 active_activity 填不出来（它要的是类型 + 子类型 + 进度）；
 * · 日志里出不了 phase（活动有开始/结束才谈得上阶段）；
 * · 两次"干活"无法区分，谁打断了谁说不清。
 *
 * 这里的活动是**领域概念**，不认识前端词表：kind/skill 由适配层翻译成
 * ProgrammerActivity / GymExerciseActivity 这类前端类型名。
 */
import type { Activity, ActivityPurpose, Agent, World } from '../domain/types.js'
import { nextLogSeq } from './journal.js'
import { recordActivityEpisode } from './memory.js'
// 只借一个纯判定（"有没有临近的约"）。life.ts 不 import activity.ts，所以没有环。
import { serviceableAppointmentOf } from './life.js'

/**
 * R729：为赴约砍活的最小间隔（游戏分钟）。
 *
 * 取值理由：约的可见窗口是 240 分钟（APPOINTMENT_WINDOW），砍一次足够他走过去；
 * 60 分钟内不再砍第二次，避免「砍—开—砍」的抖动。
 */
const APPOINTMENT_CUT_COOLDOWN = 60

/**
 * R522：活动环按**人数**扩容，每人留 24 条**已完成**活动。
 *
 * 为什么是 24：约一个游戏日（DAY_TICKS = 1440，1 tick = 1 游戏分钟），
 * 按"每人每小时一条"估。前缀活动环是全局 64 条，24 人时每人只剩 2–5 条、
 * 整环只覆盖 7.4–14.6 游戏小时；而情节记忆留 7 天，承诺裁决的第二条证据
 * 通道因此"过期"（H18：397 条证据被误判）。24 条/人 ≈ 1 天，至少让
 * "今天跟谁做过什么"还在环里。
 *
 * 代价是存档：24 人约 576 条，实测每条约 350 B ≈ 200 KB，仍在 2 MiB
 * 存档预算内（见 sim/memory.ts 的 SNAPSHOT_BUDGET_BYTES）。
 *
 * ## R542：24 从"上限的一部分"变成"**每人保底**"
 *
 * 裁剪原来是全局 FIFO：总上限 24×人数，谁最勤谁吃满窗口、把别人的记录挤出去
 * （实测 3 人世界 72 条：agent-1 占 41，另两人 5 / 4）。派生"近期手感"读的就是这个环，
 * 于是忙碌者会**物理删掉**闲人的练习记录——闲人不是没练，是记录被删了。
 *
 * 现在：每人最近 24 条已完成记录**受保护**（谁都不许删），剩下的按全局 FIFO 丢。
 * 总上限仍是 `max(64, 24 × 人数)`：protected ≤ 上限恒成立（24×人数 ≤ max(64, 24×人数)），
 * 所以"保底"不会把上限顶破，只会让过量者多退一点（环可能因此空闲，这是对的）。
 */
export const ACTIVITY_KEEP_PER_AGENT = 24

/** 活动环下限：人少时不缩水（老世界的 64 条仍然保留）。 */
export const ACTIVITY_KEEP_FLOOR = 64

/** 活动环总上限：max(下限, 每人条数 × 人数)。注意这是**总数**；"每人 24 条"由裁剪时的保底保证（R542）。 */
export function activityKeepFor(world: Pick<World, 'agents'>): number {
  return Math.max(ACTIVITY_KEEP_FLOOR, ACTIVITY_KEEP_PER_AGENT * world.agents.length)
}

export interface StartActivityInput {
  kind: Activity['kind']
  ticks: number
  skill?: string | undefined
  stationId?: string | null
  taskAttemptId?: string | undefined
  /** R498：用途直接从入参给，不再要求调用方先写老字段。 */
  purpose?: ActivityPurpose | undefined
  trigger?: { kind: 'player' | 'schedule' | 'self' | 'task' | 'order'; text?: string | undefined } | undefined
}

/** 开始一个活动：写进世界、挂到人身上，并把老字段同步好（旧机制还在读它们）。 */
export function startActivity(world: World, agent: Agent, input: StartActivityInput): Activity {
  // R481：endActivity 会清掉 agent.activityPurpose，先把它带进活动记录。
  const purpose = input.purpose ?? agent.activityPurpose
  endActivity(world, agent, 'interrupted')
  if (world.activities === undefined) world.activities = []
  world.activitySeq = (world.activitySeq ?? 0) + 1
  const activity: Activity = {
    id: 'act-' + String(world.activitySeq),
    agentId: agent.id,
    kind: input.kind,
    skill: input.skill,
    purpose,
    placeId: agent.placeId,
    stationId: input.stationId ?? null,
    trigger: input.trigger,
    status: 'active',
    startedAt: world.tick,
    startedLogSeq: nextLogSeq(world),
    endsAt: input.taskAttemptId === undefined ? world.tick + Math.max(1, Math.round(input.ticks)) : world.tick,
    taskAttemptId: input.taskAttemptId,
  }
  // R150：把这次「落地 → 开工」的空档带上，账本才能拆开移动/走位/等待。
  if (agent.arrivedAt !== undefined) {
    activity.arrivedAt = agent.arrivedAt
    agent.arrivedAt = undefined
  }
  world.activities.push(activity)
  agent.activityId = activity.id
  agent.activityKind = input.kind === 'sleep' ? 'rest' : input.kind
  if (input.taskAttemptId === undefined) {
    agent.activityUntil = activity.endsAt
    agent.activityTicks = activity.endsAt - activity.startedAt
  }
  return activity
}

/** 结束当前活动（完成或被打断）。没有活动就是 no-op。 */
export function endActivity(world: World, agent: Agent, status: 'completed' | 'interrupted'): Activity | null {
  // 老字段无条件清掉：活动记录可以缺（老存档、测试里直接写的 activityKind），
  // 但"结束了一次活动"这件事必须落地——否则人永远停在 activityKind 上。
  const activity = agent.activityId === undefined ? undefined : (world.activities ?? []).find((item) => item.id === agent.activityId)
  agent.activityId = undefined
  delete agent.activityKind
  delete agent.activityPurpose
  delete agent.activitySkill
  delete agent.activityUntil
  delete agent.activityTicks
  if (activity === undefined) return null
  if (activity.status !== 'active') return activity
  activity.status = status
  activity.endedAt = world.tick
  activity.endedLogSeq = nextLogSeq(world)
  // R497：完成写一条；打断且够长也写（"干了两小时最后失败"不该无痕）。
  recordActivityEpisode(world, activity, world.tick, status)
  return activity
}

/** 角色身上活着的那个活动。 */
export function liveActivityOf(world: World, agent: Agent): Activity | null {
  if (agent.activityId === undefined) return null
  return (world.activities ?? []).find((item) => item.id === agent.activityId) ?? null
}

/**
 * 每 tick 对账：
 * 1. 到点的活动 → completed；
 * 2. 老代码直接写 activityKind/activityUntil（心跳、调度器）→ 补一张活动记录。
 *
 * 第 2 条是过渡期的桥：它让"谁设置活动"这件事只有一个出口，
 * 等老字段彻底退休，这段就可以删。
 */
export function syncActivities(world: World): Activity[] {
  if (world.activities === undefined) world.activities = []
  world.activitySeq = world.activitySeq ?? 0
  const completed: Activity[] = []
  for (const agent of world.agents) {
    const live = liveActivityOf(world, agent)
    if (live?.taskAttemptId !== undefined) {
      const task = world.tasks.find((row) => row.id === agent.carrying)
      // R530：结账口径要按**这张单的结局**判，不能一律算 interrupted。
      //
      // 现场：纯模拟完工的单，结账时 task.status 已是 done，老代码却传 interrupted，
      // 于是记忆里写成了「没做完：工单「X」」——**做完的单被记成没做成**，还被算成负向心情。
      if (task?.attemptId !== live.taskAttemptId) {
        endActivity(world, agent, 'interrupted')
      } else if (task !== undefined && (task.status === 'done' || task.status === 'failed')) {
        endActivity(world, agent, task.status === 'done' ? 'completed' : 'interrupted')
      }
      continue
    }
    // R523-3：赴约临近时，可以**提前结束日常活动**（干活/学习）去赴约。
    //
    // 现场：同一地点、双方社交却没有时间重叠——因为一方坐到对方房间里等，对方还在
    // 埋头干完手上那段活，等干完窗口已经过去。承诺既然是他自己许的，就该让他提前收手；
    // 任务型活动（taskAttemptId）不在此列，那是有外部的单。
    if (
      live !== null &&
      live.status === 'active' &&
      (live.purpose === 'work' || live.purpose === 'study') &&
      agent.activityUntil !== undefined &&
      agent.activityUntil > world.tick + 1 &&
      // R728：只有在**真去得成**（对方醒着 + 有空座位）时才提前收手。
      // 原来只判「有没有到点的约」，于是去不成的约会把人一遍遍砍活在原地——
      // 真机现场：kp 连续 18 段「干活」各 1 分钟，planned 5/7/10/13 而 actual 恒为 1。
      //
      // R729：再加一道冷却。「去得成」本身会随座位空闲与否抖动（砍的瞬间空着、
      // 决策的瞬间又被占），光靠同一份判断仍可能一天砍十几遍。同一个窗口内只砍一次；
      // 冷却期内他要么真的走过去，要么把手上这段活干完，不再原地反复重开。
      (agent.appointmentCutAt === undefined || world.tick - agent.appointmentCutAt >= APPOINTMENT_CUT_COOLDOWN) &&
      serviceableAppointmentOf(world, agent) !== null
    ) {
      agent.activityUntil = world.tick
      agent.appointmentCutAt = world.tick
    }
    const endedByFields = agent.activityKind === undefined || (agent.activityUntil !== undefined && world.tick >= agent.activityUntil)
    if (live !== null && endedByFields && live.status === 'active') {
      live.status = 'completed'
      live.endedAt = world.tick
      live.endedLogSeq = nextLogSeq(world)
      agent.activityId = undefined
      agent.activityKind = undefined
      agent.activityPurpose = undefined
      agent.activitySkill = undefined
      agent.activityUntil = undefined
      agent.activityTicks = undefined
      // R730：活动结束就要**站起来**。原来这里只清活动字段，座位 station 和 state 留在原地，
      // 而 `available()` 要求 `station === null` 才允许做下一个决定 —— 于是他坐在工位上
      // 再也决定不了任何事。真机现场：kp 15:59 之后到 17:26 之间**一条活动记录都没有**
      // （87 分钟空窗），账本上看像「在休息」，实际是「卡在椅子上」。
      agent.station = null
      agent.targetStation = null
      agent.path = []
      agent.state = 'idle'
      // R497：同一出口补记忆，否则这里完成的活动永远进不了记忆。
      recordActivityEpisode(world, live, world.tick)
      completed.push(live)
      continue
    }
    // R479：走路去站点的路上还不算"活动开始"——到站（targetStation 清空）才采纳。
    // 否则活动记录会在半路创建：stationId 是 null、startedAt 是出发时刻，
    // 记忆/统计里就会出现"08:00–09:43 学习"这种没有地点的条目。
    if (live === null && agent.activityKind !== undefined && agent.targetStation === null) {
      world.activitySeq += 1
      const record: Activity = {
        id: 'act-' + String(world.activitySeq),
        agentId: agent.id,
        kind: agent.activityKind === 'meet' ? 'meet' : agent.activityKind === 'rest' ? 'rest' : agent.activityKind === 'visit' ? 'visit' : 'work',
        trigger: agent.activityTrigger,
        skill: agent.activitySkill,
        purpose: agent.activityPurpose,
        placeId: agent.placeId,
        stationId: agent.station,
        status: 'active',
        startedAt: world.tick,
        startedLogSeq: nextLogSeq(world),
        endsAt: agent.activityUntil ?? world.tick + 1,
      }
      world.activities.push(record)
      agent.activityId = record.id
      agent.activityTrigger = undefined
    }
  }
  // R542：裁剪 = 每人保底 + 全局 FIFO。
  //
  // 只按全局 FIFO 丢会让最勤的人吃满窗口（3 人 72 条时实测 41 / 5 / 4），
  // 等于"忙的人物理删掉闲的人的练习记录"——派生近期手感时，闲人看起来像没干过活。
  // 所以先给每人留住自己最近的 ACTIVITY_KEEP_PER_AGENT 条已完成记录，剩下来的名额
  // 才按全局 FIFO 分配给其他人。进行中的活动一条都不删（它们还没结算）。
  const finished = world.activities.filter((activity) => activity.status !== 'active')
  const excess = finished.length - activityKeepFor(world)
  if (excess > 0) {
    const perAgent = new Map<string, string[]>()
    for (const activity of finished) {
      const ids = perAgent.get(activity.agentId)
      if (ids === undefined) perAgent.set(activity.agentId, [activity.id])
      else ids.push(activity.id)
    }
    const protectedIds = new Set<string>()
    for (const ids of perAgent.values()) {
      for (const id of ids.slice(-ACTIVITY_KEEP_PER_AGENT)) protectedIds.add(id)
    }
    // 保底吃掉的额度之外，才是按时间序丢的名额（protected ≤ 上限，故 budget ≥ 0）。
    const budget = activityKeepFor(world) - protectedIds.size
    const droppable = finished.filter((activity) => !protectedIds.has(activity.id))
    const dropped = new Set(droppable.slice(0, Math.max(0, droppable.length - budget)).map((activity) => activity.id))
    world.activities = world.activities.filter((activity) => activity.status === 'active' || !dropped.has(activity.id))
  }
  return completed
}
