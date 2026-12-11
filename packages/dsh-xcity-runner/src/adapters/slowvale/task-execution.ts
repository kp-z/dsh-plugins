import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Agent, AgentReportInput, World, Task } from '../../protocol/index.js'
import { taskFailure } from '../../protocol/task-failure.js'
import { SmsCallBudget } from './sms-budget.js'
import type { SmsBudgetState } from './sms-budget.js'

/** 任务会话的每日额度默认值（每角色）：一天最多 N 张单真的走模型。 */
export const DEFAULT_TASK_CALLS_PER_ROLE_PER_DAY = 20

/**
 * R599：一张工单的工作分区。`<workspaceRoot>/tasks/<taskId>`。
 *
 * 为什么按单分：角色会在同一个工作区里跑很多张单，混在一个目录里既难看出"这单产出什么"，
 * 也容易互相覆盖。给 `workspaceRoot` 就分区；没给（老配置）就退回 `cwd` 下的老位置。
 */
export function taskAreaOf(ports: Pick<TaskExecutionPorts, 'workspaceRoot'>, taskId: string): string | null {
  if (ports.workspaceRoot === undefined || ports.workspaceRoot === '') return null
  return join(ports.workspaceRoot, 'tasks', taskId.replace(/[^A-Za-z0-9_.-]/g, '_'))
}

/** R582：一轮任务默认最长时长。够跑一次"读状态 → 写文件 → 汇报"，又不至于让流水线卡死。 */
export const DEFAULT_TURN_TIMEOUT_MS = 120_000

/** R584：默认同时跑单人数。小镇只有五个人，两个并发足够轮转又不至于打爆网关。 */
export const DEFAULT_MAX_CONCURRENT_TASKS = 2

// R587：失败码与拼装规则在协议层（routes 也要用），这里只做 import。

/**
 * 工单**走会话真做**的那条链路。注释里的流程号指这里：
 *
 * 1. 认领后投递：`heartbeat` 只把"会话空闲 + 选定过模型"的人当候选人，调度器据此派单；
 *    拿到单的人在到站后收到一条 `xcity-task:` 请求（一单一代次，只投一次）。
 * 2. 开工：收到该请求的那一轮 `user/message` 才记工时（投递成功不等于开工）。
 * 3. 结单：`xcity_report`（要有本代次的交付文件）或轮次结束未交付 → 世界裁决 done/failed。
 * 4. 成本护栏：每角色每日最多 {@link DEFAULT_TASK_CALLS_PER_ROLE_PER_DAY} 轮。
 */
/**
 * R581：两次用量快照相减。
 *
 * 任一侧没数据就返回 undefined（"没记到"），**不返回 0**——0 会被读成"这张单不花钱"。
 * 负数（日志轮转、目录重建）按 0 夹住：这是观测数据，宁可偏低也不要伪造负消耗。
 */
export function usageField(usage: TaskUsageLike | undefined): { usage?: TaskUsageLike } {
  return usage === undefined ? {} : { usage }
}

export function usageDelta(before: TaskUsageLike | null, after: TaskUsageLike | null): TaskUsageLike | undefined {
  if (before === null || after === null) return undefined
  const pick = (a: number, b: number): number => Math.max(0, b - a)
  return {
    calls: pick(before.calls, after.calls),
    input: pick(before.input, after.input),
    output: pick(before.output, after.output),
    cacheRead: pick(before.cacheRead, after.cacheRead),
    total: pick(before.total, after.total),
  }
}

/** 用量快照形状（与 domain 的 TaskUsage 同构；适配层不引 domain，边界测试盯着）。 */
export interface TaskUsageLike {
  calls: number
  input: number
  output: number
  cacheRead: number
  total: number
}

interface TaskExecutionPorts {
  world(): World | null
  cwd: string
  start(world: World, agent: Agent, task: Task): void
  settle(world: World, task: Task, result: { output: string; usage?: TaskUsageLike } | { reason: string }): boolean
  sessions(): ReadonlyMap<string, string>
  available(sessionId: string, signal: AbortSignal): Promise<boolean>
  prompt(input: { requestId: string; sessionId: string; mode: 'queue'; content: { type: 'text'; text: string }[] }, signal: AbortSignal): Promise<unknown>
  /**
   * 每日额度（每角色 / 全局，<= 0 不限）。缺省每角色
   * {@link DEFAULT_TASK_CALLS_PER_ROLE_PER_DAY} 次、全局不限。
   */
  budget?: { perRole: number; global: number }
  /**
   * R581：某个会话**至今**的模型用量快照（含 calls）。工单只记本代次的增量，
   * 所以在投递时拍一张、结单时再拍一张相减——不要在这里自己扫日志。
   */
  usageOf?: (sessionId: string) => TaskUsageLike | null
  /**
   * R599：角色干活的工作区根。每张单在自己的 `tasks/<taskId>/` 里交付，
   * 缺省用 `cwd`（老行为），显式给就把交付放进分区目录。
   */
  workspaceRoot?: string
  /**
   * R700：这个角色**自己**的工作区（repo/config/notes/out）。
   * 与 workspaceRoot 不同：那是全城共享的根，这里是他的桌子。
   */
  agentArea?: (agentId: string) => string | null
  /**
   * R582：一轮任务最长允许跑多久（毫秒），超时判 failed 并写明原因。
   *
   * 为什么必须有：会话可能因为模型卡住/工具卡住永不结束 turn，工单就永久 in_progress，
   * 而调度器认为"这人在干活"，整条流水线停摆。缺省 {@link DEFAULT_TURN_TIMEOUT_MS}。
   */
  turnTimeoutMs?: number
  /**
   * R584：**同时**最多几个人在跑单（默认 {@link DEFAULT_MAX_CONCURRENT_TASKS}）。
   *
   * 与"同角色串行"不是一回事：那由调度器保证，这里挡的是"五个人一起开跑"——
   * 五个请求同时打到模型网关，既贵又容易超时。<=0 视为不限（显式 opt-in）。
   */
  maxConcurrentTasks?: number
  /** 墙钟（额度按 UTC 日结账，与短信同一口径）。测试注入用。 */
  now?: () => number
  onError?(error: unknown): void
}

/**
 * 任务轮次的每日额度（流程 4）。
 *
 * 复用 `sms-budget.ts` 那一个计数器实现，但**另开一本账**：短信与工单的钱分开看，
 * 一边打满不该让另一边停摆。想合成一本需要组合根把同一个实例传给两处，而
 * `src/index.ts` 不在本任务写域内——所以这里只有默认额度，没有配置项。
 */
function taskCallsOf(ports: TaskExecutionPorts): SmsCallBudget {
  return new SmsCallBudget(
    ports.budget ?? { perRole: DEFAULT_TASK_CALLS_PER_ROLE_PER_DAY, global: 0 },
    ports.now === undefined ? {} : { now: ports.now },
  )
}

/** Coordinate real session work without changing the saved task model. */
export function createTaskExecution(ports: TaskExecutionPorts) {
  const lifetime = new AbortController()
  // 流程 4：一天最多让角色跑几轮"执行工单"。超了就不再参与派单（见 heartbeat）。
  const calls = taskCallsOf(ports)
  /** R582：墙钟。测试注入，正式路径用 Date.now。 */
  const now = (): number => ports.now?.() ?? Date.now()
  const turnTimeoutMs = ports.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS
  const maxConcurrent = ports.maxConcurrentTasks ?? DEFAULT_MAX_CONCURRENT_TASKS
  /** 额度是否已用尽。**只读**，不占格：占格只发生在真要投递的那一瞬间。 */
  const exhausted = (roleId: string): boolean => {
    const snapshot = calls.state()
    return (snapshot.limits.perRole > 0 && (snapshot.roleUsed[roleId] ?? 0) >= snapshot.limits.perRole) ||
      (snapshot.limits.global > 0 && snapshot.globalUsed >= snapshot.limits.global)
  }
  type Delivery = {
    sessionId: string
    taskId: string
    requestId: string
    evidence: string
    active: boolean
    turn?: number
    /**
     * R633：这一单"认作自己"的轮次（可能不止一次：先投递，再催交卷）。
     *
     * 之前只记一个 startedTurn，导致"另起一轮提醒"时 turn/end 对不上号，
     * 谁都不结案。改成集合：只要是本单发出的请求带起来的轮次，都算。
     */
    startedTurns?: number[]
    /** R632：是否已经催过一次交卷（只催一次，催完还不交就判失败）。 */
    nudged?: boolean
    settled?: boolean
    /** R581：投递那一刻的会话用量，结单时相减得到本单成本。 */
    usageAtStart?: TaskUsageLike | null
    /** R582：这一轮真正开跑的时刻（毫秒）。未开跑就没有——只有跑起来才计时。 */
    startedAtMs?: number
    /** R635：投递时刻。排队也可能永远轮不到，必须从这一刻起算超时。 */
    deliveredAtMs?: number
  }
  const sent = new WeakMap<World, Map<string, Delivery>>()
  const none: ReadonlySet<string> = new Set()
  let eligible: ReadonlySet<string> = none
  let sampledWorld: World | null = null
  // R605：心跳计数与最近一次错误——诊断用（没有它，工单不动的现场完全不可观测）。
  let heartbeats = 0
  /** R637：孤儿单第一次被看到的时间（工单 id → 毫秒）。 */
  const orphanSince = new Map<string, number>()
  let lastHeartbeatError: string | null = null
  let checking = false

  const heartbeat = async (): Promise<void> => {
    heartbeats += 1
    const world = ports.world()
    if (checking || world === null || world.paused || lifetime.signal.aborted) return
    checking = true
    // R608：**不要先清空**。清空后到采样完成之前，调度器看到的是空名单；
    // 采样一旦超时（5 个会话逐个探活很容易超过 5 秒），名单就永远回不来。
    // 名单每秒重算，保留上一轮的结果比清空更接近事实；世界变了由 settle/stop 负责清。
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)])
    try {
      if (!world.tasks.some((task) => task.externalId === null && (task.status === 'ready' || task.status === 'in_progress'))) return
      // R584：先数在跑的，满了本轮就不再派新单（已经在跑的照常）。
      const inFlight = [...(sent.get(world)?.values() ?? [])].filter((row) => row.active && !row.settled).length
      if (maxConcurrent > 0 && inFlight >= maxConcurrent) return
      const sessions = ports.sessions()
      const attempts = sent.get(world) ?? new Map<string, Delivery>()
      sent.set(world, attempts)
      for (const id of attempts.keys()) {
        if (!world.tasks.some((task) => task.status === 'in_progress' && task.attemptId === id)) attempts.delete(id)
      }
      // R582：跑太久的一轮直接判 failed（写原因），别让"这人在干活"把整条流水线冻住。
      // 判据是**真的开跑**之后的墙钟，不是投递时刻——排队不算超时。
      const at = now()
      for (const [attempt, delivery] of attempts) {
        // R637：排队中的投递 active 还是 false（要等这一轮真的开跑才置 active），
        // 所以"没开跑"这条不能拿 active 当门槛，否则正是它永远进不来（task-52 就是这么卡住的）。
        if (delivery.settled) continue
        const neverStarted = delivery.startedAtMs === undefined
        if (!delivery.active && !neverStarted) continue
        // R635：两条超时路径。开跑过就按开跑算；**一直没开跑（排在别人后面）也算超时**，
        // 否则投递出去就再也没人管它，工单永久卡在"进行中"。
        const from = delivery.startedAtMs ?? delivery.deliveredAtMs
        if (from === undefined) continue
        if (at - from < turnTimeoutMs) continue
        const task = world.tasks.find((row) => row.id === delivery.taskId && row.attemptId === attempt && row.externalId === null)
        if (task === undefined || task.status !== 'in_progress') continue
        delivery.active = false
        delivery.settled = ports.settle(world, task, {
          reason: taskFailure('timeout', (delivery.startedAtMs === undefined
            ? '投递后 ' + Math.round((at - (delivery.deliveredAtMs ?? at)) / 1000) + ' 秒这一轮还没开跑（排队超时，上限 '
            : '这一轮跑了 ' + Math.round((at - delivery.startedAtMs) / 1000) + ' 秒还没交付（上限 ')
            + Math.round(turnTimeoutMs / 1000) + ' 秒）。'),
        })
      }
      // R637：**孤儿单**——工单写着在途，但运行期没有任何在跑的轮次（重启丢了投递记录，
      // 或者这位的会话一直不可用、连重投都投不进去）。以前这种单永远没人管：
      // 超时扫不到它（没有记录），恢复也不认它。这里给它一条到期规则（同样按墙钟）。
      for (const task of world.tasks) {
        if (task.status !== 'in_progress' || task.attemptId === null || task.externalId !== null) { orphanSince.delete(task.id); continue }
        if (attempts.has(task.attemptId)) { orphanSince.delete(task.id); continue }
        const since = orphanSince.get(task.id) ?? at
        orphanSince.set(task.id, since)
        if (at - since < turnTimeoutMs) continue
        orphanSince.delete(task.id)
        ports.settle(world, task, {
          reason: taskFailure('timeout', '这张单挂了 ' + Math.round((at - since) / 1000) + ' 秒却始终没有在跑的轮次（会话不可用或投递记录丢失）。'),
        })
      }
      const next = new Set<string>()
      await Promise.all(world.agents.map(async (agent) => {
        const sessionId = sessions.get(agent.id)
        // R618：手上押着单、却**没有绑定会话**（解绑/换人/会话被删）时，
        // 以前只是静默跳过，工单停在 in_progress 等人，界面上看不出原因；
        // 现在直接判 failed 并写明 no-session —— 做不成要说清楚，不许装成"还在做"。
        if (sessionId === undefined) {
          const stuck = world.tasks.find((task) => task.status === 'in_progress' && task.owner === agent.id && task.externalId === null)
          if (stuck !== undefined) {
            const delivery = stuck.attemptId === null ? undefined : attempts.get(stuck.attemptId)
            if (delivery !== undefined) delivery.active = false
            ports.settle(world, stuck, { reason: taskFailure('no-session', '这个角色已经没有绑定会话，没人能交付这张单。') })
          }
          return
        }
        // R618：额度用尽时手上还押着单 —— 同样要立刻结案，别让它挂到超时。
        if (exhausted(agent.id)) {
          const stuck = world.tasks.find((task) => task.status === 'in_progress' && task.owner === agent.id && task.externalId === null)
          if (stuck !== undefined) {
            const delivery = stuck.attemptId === null ? undefined : attempts.get(stuck.attemptId)
            if (delivery !== undefined) delivery.active = false
            ports.settle(world, stuck, { reason: taskFailure('budget', '这个角色今天的工单额度已用完。') })
          }
          return
        }
        // 流程 4：额度用尽的角色**既不当候选人、也不投递**。
        // 只挡这里（而不是投递时才发现）是为了让调度器根本不给他派新单：
        // 工单停在 ready 等人，比"派了、走到工位、然后因为没钱判失败"诚实得多。
        if (exhausted(agent.id)) return
        const task = agent.carrying === null ? undefined : world.tasks.find((row) => row.id === agent.carrying)
        const attempt = task?.attemptId
        if (agent.state !== 'idle' && (agent.state !== 'working' || task === undefined || !attempt || attempts.has(attempt))) return
        if (!await ports.available(sessionId, signal) || signal.aborted || ports.world() !== world || world.paused) return
        if (ports.sessions().get(agent.id) !== sessionId) return
        if (agent.state === 'idle' && agent.carrying === null && task === undefined) {
          next.add(agent.id)
          return
        }
        if (!task || !attempt || agent.state !== 'working' || agent.carrying !== task.id || task.status !== 'in_progress' ||
          task.owner !== agent.id || task.externalId !== null || task.attemptId !== attempt || attempts.has(attempt)) return
        // The host deduplicates by requestId across a retry or process restart. Never steer.
        // World id depends on seed; a reset can reuse it and the same task attempt id.
        const requestId = 'xcity-task:' + digest(JSON.stringify([world.id, world.createdAt, attempt]))
        // R599：每张单一个区域：<workspace>/tasks/<taskId>/<hash>.md。
        // 用绝对路径交付，会话 cwd 是老的（home/xcity）也能写对地方。
        const area = taskAreaOf(ports, task.id)
        if (area !== null) mkdirSync(area, { recursive: true })
        const evidence = area === null
          ? '.xcity-results/' + digest(requestId).slice(0, 24) + '.md'
          : join(area, digest(requestId).slice(0, 24) + '.md')
        attempts.set(attempt, {
          sessionId, taskId: task.id, requestId, evidence, active: false,
          // R635：投递时刻。排队阶段没有 turn 事件，不记这个就永远等不到超时（P0）。
          deliveredAtMs: now(),
          // R581：拍底片。拍不到（没接 usageOf）就记 null，结单时也不编数字。
          usageAtStart: ports.usageOf?.(sessionId) ?? null,
        })
        if (!missingArtifact(ports.cwd, evidence)) {
          ports.settle(world, task, { reason: taskFailure('stale', '该工单代次已有交付文件，不能确认本轮执行。') })
          return
        }
        // 流程 4：占格在**投递前**，投递失败也算一次（与短信额度同一口径：
        // 否则一个总是失败的会话可以无限重试，额度形同虚设）。
        // 这里再判一次是因为上面那次是只读预检；同一角色同时只有一张单在跑，
        // 所以构造上到不了这一支——真到了也绝不越过额度去投递。
        if (!calls.allow(agent.id).ok) return
        try {
          const place = world.places?.find((item) => item.id === agent.placeId)
          // R586：最近三条记忆（Episode.summary 就是给人看的那句），空串不进提示词。
          const memory = (agent.episodes ?? []).slice(-3).map((row) => row.summary).filter((text) => text.trim() !== '')
          await ports.prompt({
            requestId, sessionId, mode: 'queue',
            content: [{
              type: 'text',
              // R586：分层注入（设定 / 处境 / 任务 / 最近记忆）。
              text: taskPrompt(task, evidence, {
                agent,
                ...(place === undefined ? {} : { place: place.name }),
                memory,
                ...(ports.workspaceRoot === undefined ? {} : { workspaceRoot: ports.workspaceRoot }),
                ...(ports.agentArea === undefined || ports.agentArea(agent.id) === null ? {} : { agentArea: ports.agentArea(agent.id) as string }),
                // R643：上游已经交的正文（最多两条、各截断）——角色读不了文件，交接由我们喂。
                upstream: upstreamOf(world.tasks, task),
              }),
            }],
          }, signal)
        } catch (error) {
          // Acceptance can be uncertain when transport fails. Do not dispatch another turn blindly.
          ports.onError?.(error)
        }
      }))
      if (!signal.aborted && ports.world() === world) {
        sampledWorld = world
        eligible = next
      }
    } catch (error) {
      lastHeartbeatError = String(error).slice(0, 200)
      ports.onError?.(error)
    } finally {
      checking = false
    }
  }

  return {
    /**
     * 今日额度用到哪了（R579，**只读**）。
     *
     * 纯读：不占格、不新增状态。跨日清零是 state() 本身的语义（与心跳里判额度走同一条路），
     * 不是这里额外做的。报表要读数，但账本属于本模块——所以只给快照，不把计数器交出去。
     */
    budget(): SmsBudgetState {
      return calls.state()
    },
    heartbeat,
    observe(sessionId: string, type: string | undefined, data: Record<string, unknown> | undefined): void {
      const world = ports.world()
      if (!world || lifetime.signal.aborted) return
      const source = data?.['source'] as { kind?: unknown; rpcId?: unknown } | undefined
      const turn = typeof data?.['turn'] === 'number' ? data['turn'] : undefined
      for (const [attempt, delivery] of sent.get(world) ?? []) {
        if (delivery.sessionId !== sessionId || delivery.settled) continue
        if (type !== 'turn/end' && turn !== undefined) delivery.turn = turn
        if (type === 'user/message' && source?.kind !== 'runtime-context') {
          if (source?.rpcId === delivery.requestId && delivery.turn !== undefined) {
            const turns = delivery.startedTurns ?? (delivery.startedTurns = [])
            if (!turns.includes(delivery.turn)) turns.push(delivery.turn)
            const task = world.tasks.find((row) => row.id === delivery.taskId && row.attemptId === attempt && row.status === 'in_progress')
            const agent = world.agents.find((row) => row.id === task?.owner && row.carrying === task?.id)
            if (task && agent && ports.sessions().get(agent.id) === sessionId) {
              delivery.active = true
              // R582：只有真的开跑才开始计时（投递到开跑之间可能还在排队）。
              delivery.startedAtMs = now()
              // R582：只有真的开跑才开始计时（投递到开跑之间可能还在排队）。
              delivery.startedAtMs = now()
              ports.start(world, agent, task)
            }
          } else {
            delivery.active = false
          }
        }
        if (type !== 'turn/end' || turn === undefined || !(delivery.startedTurns ?? []).includes(turn)) continue
        const task = world.tasks.find((row) => row.id === delivery.taskId && row.attemptId === attempt && row.status === 'in_progress')
        if (!task || task.externalId !== null || task.owner === null || ports.sessions().get(task.owner) !== sessionId) continue
        // R632：它常常是"干完了但没交卷"。先催一次（只催一次，免得无限续命白烧额度）。
        if (delivery.nudged !== true) {
          delivery.nudged = true
          delivery.active = true
          void ports.prompt({
            requestId: delivery.requestId,
            sessionId,
            mode: 'queue',
            content: [{ type: 'text', text: '你还差最后一步：现在就调用 xcity_report，status=done，把这次工单的正文写进 summary。不要再去查资料，也不要只在消息里说明。' }],
          }, AbortSignal.timeout(30_000)).catch((error: unknown) => ports.onError?.(error))
          continue
        }
        delivery.active = false
        try {
          delivery.settled = ports.settle(world, task, { reason: taskFailure('undelivered', 'DSH 任务轮次结束，未收到有效交付（已催过一次）。') })
        } catch (error) {
          ports.onError?.(error)
        }
      }
    },
    report(sessionId: string, input: AgentReportInput): { accepted: boolean; reason?: string } {
      const world = ports.world()
      const task = world?.tasks.find((row) => row.id === input.taskId)
      const delivery = world && task?.attemptId ? sent.get(world)?.get(task.attemptId) : undefined
      if (!world || !task || task.externalId !== null || task.status !== 'in_progress' || task.owner === null ||
        ports.sessions().get(task.owner) !== sessionId || delivery?.sessionId !== sessionId || !delivery.active || delivery.settled || delivery.turn === undefined || !(delivery.startedTurns ?? []).includes(delivery.turn) || lifetime.signal.aborted) {
        return { accepted: false, reason: '只能汇报当前会话收到的活跃工单代次。' }
      }
      if (input.summary.trim() === '') return { accepted: false, reason: '汇报结论不能为空。' }
      if (input.status === 'working') return { accepted: true }
      // R628：交付物可以由**汇报正文**提供，不必角色自己写文件。
      //
      // 背景：这批角色会话没有文件工具（写不了 workspace），于是每张单都以
      // "没有写文件能力" 收场 —— 能力在宿主侧，不是我们能在提示词里补的。
      // 改法：角色把正文写进 xcity_report 的 summary，**由插件落盘**到分区文件，
      // 再按原口径算摘要。对角色来说只是"写报告"，对系统来说仍是"有交付件"。
      let artifact = input.status === 'done' && input.evidence?.includes(delivery.evidence)
        ? artifactDigest(ports.cwd, delivery.evidence) : null
      if (input.status === 'done' && artifact === null) {
        const body = input.summary.trim()
        // 只认"像交付物"的正文：太短、或明显是推脱，就不算交付（宁可不接受，也不伪造）。
        const substantive = body.length >= 80 && !/^(我)?(没有|无法|不能)|缺少.*工具|写不了/.test(body)
        if (!substantive) {
          return { accepted: false, reason: '交付内容太短或是在说明做不了，不能当交付件：' + delivery.evidence }
        }
        try {
          mkdirSync(dirname(delivery.evidence), { recursive: true })
          writeFileSync(delivery.evidence, body + '\n', 'utf8')
          artifact = artifactDigest(ports.cwd, delivery.evidence)
        } catch (error: unknown) {
          return { accepted: false, reason: '插件落盘失败：' + String(error).slice(0, 120) }
        }
      }
      if (input.status === 'done' && artifact === null) return { accepted: false, reason: '缺少本工单代次的有效交付文件：' + delivery.evidence }
      if (!ports.settle(world, task, artifact === null ? { reason: taskFailure('blocked', input.summary) } : {
        output: input.summary + '\n' + delivery.evidence + ' (SHA-256: ' + artifact + ')',
        // R581：本单成本 = 现在 - 投递时。负数（日志轮转/重建）按 0 算，不编；
        // 拍不到底片就整项不带（undefined 会被 exactOptionalPropertyTypes 挡，所以走展开）。
        ...usageField(usageDelta(delivery.usageAtStart ?? null, ports.usageOf?.(delivery.sessionId) ?? null)),
      })) return { accepted: false, reason: '工单裁决未被接受。' }
      delivery.active = false
      delivery.settled = true
      return { accepted: true }
    },
    workers(world: World): ReadonlySet<string> {
      // R606：**不能比引用**。世界每 tick 都是新对象（不可变投影），引用永远不等，
      // 于是 sampling 明明成功、调度器却永远拿到空集 —— 表现就是"工单一直 ready 没人接"。
      // 用 (id, createdAt) 认同一个世界：重开世界会换 createdAt，旧采样自动失效。
      // R606：只要采样过就返回名单。世界每 tick 都是新对象，任何"同一个世界"的相等判断
      // 都会把名单判空；而名单本身每秒重算，且调度器还会校验"这人确实空闲"，不必自己再加门。
      return sampledWorld === null ? none : eligible
    },
    /**
     * R654：世界被**暂停/停下再启动**之后，把还没开跑的投递的计时重新起算。
     *
     * 现场：一张单在停世界前投递、世界重启后立刻被判
     * `[timeout] 投递后 3326 秒这一轮还没开跑` —— 因为生命周期停的是 ticker，
     * 进程还活着，`deliveredAtMs` 也就一直留着，重启后按墙钟一看已经"超时"几十分钟。
     * 排队计时该按"世界活着的时间"算，不该把停摆也算进去。
     */
    resetQueueClocks(): number {
      const world = ports.world()
      if (world === null) return 0
      let reset = 0
      for (const delivery of sent.get(world)?.values() ?? []) {
        if (delivery.settled || delivery.startedAtMs !== undefined || delivery.deliveredAtMs === undefined) continue
        delivery.deliveredAtMs = now()
        reset += 1
      }
      return reset
    },
    /** R605：心跳体检。工单不动时先看这里：心跳有没有跑、上次错在哪、候选几人。 */
    stats(): { heartbeats: number; lastError: string | null; eligible: number; sampled: boolean; eligibleIds: string[] } {
      // R641：把**真正传给调度器的那些人**报出来。之前只报个数，探针另算一份 idle，
      // 两边对不上时看不出是谁的问题（R640 现场：探针说 4 人有资格，心跳给的是空集）。
      return {
        heartbeats,
        lastError: lastHeartbeatError,
        eligible: eligible.size,
        sampled: sampledWorld !== null,
        eligibleIds: [...eligible],
      }
    },
    stop(): void { lifetime.abort(); eligible = none; sampledWorld = null },
  }
}

/**
 * R586：工单提示词分四层，每层标出自己是**什么性质**的信息。
 *
 * 不分层时所有内容挤成一段，模型分不清「你是谁」（稳定设定）、「你现在在哪」
 * （会变的事实）、「要你做什么」（指令）、「最近发生过什么」（背景），
 * 于是把处境当设定、把记忆当指令。分层的成本只是几个标题。
 */
/**
 * R643：找出上游工单已交付的正文（给提示词用）。
 *
 * 只取**已完成且有正文**的上游，最多两条，各截断 —— 提示词不是档案库，
 * 给多了反而把本单的活挤掉。截断就地说明，不假装完整。
 */
function upstreamOf(tasks: readonly Task[], task: Task): { id: string; title: string; body: string }[] {
  const deps = (task as { dependsOn?: readonly string[] }).dependsOn ?? []
  const out: { id: string; title: string; body: string }[] = []
  for (const id of deps) {
    const row = tasks.find((item) => item.id === id)
    if (row === undefined || row.status !== 'done') continue
    const body = (row.output ?? '').trim()
    if (body === '') continue
    out.push({ id: row.id, title: row.title, body: body.length > 1200 ? body.slice(0, 1200) + '…（已截断）' : body })
    if (out.length >= 2) break
  }
  return out
}

export function taskPrompt(
  task: Task,
  evidence: string,
  context: {
    agent?: Pick<Agent, 'name' | 'role'>
    place?: string
    activity?: string
    memory?: readonly string[]
    /** R599：分区工作区根（绝对路径）；给了就写进提示词，角色才知道自己在哪个目录干活。 */
    workspaceRoot?: string
    /** R700：他自己的工作区（绝对路径）。 */
    agentArea?: string
    /**
     * R643：上游工单的交付正文（截断）。
     *
     * 角色**没有读文件的工具**，所以"下游读上游的交付件"这件事它做不到 ——
     * 实测里它只能说明"我读不到 task-74 的正文"，然后凭记忆干活。
     * 交接的内容由我们把关：直接把上游正文塞进提示词。
     */
    upstream?: readonly { id: string; title: string; body: string }[]
  } = {},
): string {
  const lines: string[] = []
  lines.push('【你是谁】')
  lines.push(context.agent === undefined
    ? '你是这个小镇的居民。'
    : '你是 ' + context.agent.name + '（' + context.agent.role + '），小镇居民。')
  lines.push('')
  lines.push('【你现在在哪】')
  lines.push(context.place === undefined
    ? '此刻在小镇里。'
    : '此刻在 ' + context.place + (context.activity === undefined ? '。' : '，正在' + context.activity + '。'))
  lines.push('')
  if (context.upstream !== undefined && context.upstream.length > 0) {
    lines.push('【上游已经交了什么】')
    for (const row of context.upstream) {
      lines.push('— ' + row.id + '：' + row.title)
      lines.push(row.body)
    }
    lines.push('')
  }
  lines.push('【要你做的】')
  lines.push('工单 ' + task.id + '：' + task.title)
  if (task.description.trim() !== '') lines.push('说明：' + task.description)
  // R628：交付方式改成"写报告"，不要求它有文件工具。
  lines.push('把交付正文直接写进 xcity_report 的 summary（markdown，写实、写全），status 填 done。')
  lines.push('系统会把它保存到 ' + evidence + '，**你不需要自己创建文件**；也不要因为"没有写文件的工具"就报 blocked —— 写文件不是你的事。')
  lines.push('只有当这一轮确实什么也没做成时，才用 failed 并说明原因——不要交空话。')
  // R629：验收只有一个动作。现场：有人在 bash 里翻目录翻到轮次结束，最后没调用报告，
  // 工单只能判 undelivered —— 不是不会做，是"忘了交卷"。
  lines.push('本轮验收只有一个动作：**调用 xcity_report（status=done，summary 写正文）**。' +
    '不要为了找材料去 bash/翻目录，用你现在已知的信息写完就交；只在文本里总结不算交付。')
  if (context.workspaceRoot !== undefined && context.workspaceRoot !== '') {
    lines.push('你的工作区是 ' + context.workspaceRoot + '：tasks/<任务号>/ 放交付件，agents/<你的编号>/ 放临时件；不要写到工作区外面。')
  }
  if (context.agentArea !== undefined && context.agentArea !== '') {
    lines.push('你自己的桌子是 ' + context.agentArea + '：repo/ 放 clone 的代码，config/ 放你这个人的配置，notes/ 放结论，out/ 放产物；不要写别人的目录。')
  }
  lines.push('没有可交付的结果就汇报 blocked，不要用口头确认冒充产出。')
  // R585：工具白名单写进提示词。这是**约束意图**，不是权限系统——
  // 权限在宿主那一侧；这里明说"只用这几个"，越权时模型与人都看得见。
  lines.push('只使用这些工具：xcity_status、xcity_report、读写工作区文件、执行只读命令。不要改仓库以外的任何东西。')
  if (context.memory !== undefined && context.memory.length > 0) {
    lines.push('')
    lines.push('【最近发生过的】')
    for (const item of context.memory.slice(0, 3)) lines.push('- ' + item)
  }
  return lines.join('\n')
}

function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function missingArtifact(cwd: string, relative: string): boolean {
  try {
    lstatSync(join(cwd, relative))
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

function artifactDigest(cwd: string, relative: string): string | null {
  let fd: number | undefined
  try {
    const root = realpathSync(cwd)
    // R599：交付路径可能是绝对的（分区目录），join 会把绝对路径拼错，必须 resolve。
    const file = resolve(root, relative)
    const parent = dirname(file)
    if (realpathSync(parent) !== parent) return null
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    if (!info.isFile() || info.nlink !== 1 || info.size === 0 || info.size > 1024 * 1024) return null
    const body = Buffer.alloc(info.size)
    const bytes = readSync(fd, body, 0, body.length, 0)
    if (bytes !== body.length || !body.toString('utf8').trim()) return null
    return digest(body)
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
