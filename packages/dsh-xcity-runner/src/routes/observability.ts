/**
 * 可观测的三条只读路由（W5 / task-83）。
 *
 * ## 三条端点各回答什么问题
 *
 * 1. GET /api/tasks  —— 工单列表（可选单条：?id=）。世界的 tasks 就是唯一真相，
 *    这里只做过滤与投影，不缓存、不推断状态。
 * 2. GET /api/health —— 一眼看清「世界活着吗、说话要花钱吗、上一次出错是什么」。
 *    不启动世界也能读：没有世界时 tick 为 null，其余字段照形给。
 * 3. GET /api/usage  —— 按**角色**的 token 报表。数据来自 usage/token-usage.ts 的
 *    同一次扫描（按会话拆开），再按绑定表把会话映射回角色。
 *
 * ## 为什么这一层是薄的
 *
 * 传输层的三件事：校验查询参数、把端口给的读数拼成响应、序列化。
 * 「会话 → 角色怎么映射」「额度账本怎么读」都在组合根注入的 ObservabilityPort 里——
 * routes 按边界表只许 import protocol/runtime/scene，碰不到绑定表与 usage 模块。
 *
 * ## 接线缺失时不许撒谎
 *
 * 端口没接（headless / 测试 / 某一侧还没上）时**不抛 503**：照形返回结构，
 * 把读不到的字段置 null，并在 unknown 里点名（面板上「未知」比「不可用」更接近事实，
 * 也更方便排查——503 会让人以为端点坏了，实际只是缺一个读数）。
 */
import { MONITOR_PAGE } from "./monitor-page.js"
import type { RouteEntry } from './router.js'
import { HttpError } from './router.js'
import type { LifecyclePort } from './api.js'
import type { Agent, Task, World, WorldServicePort } from '../protocol/index.js'
import { TASK_STATUS_LABELS } from '../protocol/index.js'
// R587：失败码是协议层契约（routes 边界只许碰 protocol）。
import { failureCodeOf } from '../protocol/task-failure.js'

/**
 * 合法工单状态。
 *
 * 取的是协议层已有的 `TASK_STATUS_LABELS` 的键（六个状态、顺序稳定）——
 * 不另造一份数组：那份数组迟早会和标签表、和 domain 的联合类型三处漂开。
 */
const TASK_STATUSES: readonly string[] = Object.keys(TASK_STATUS_LABELS)

/** 端点启动时刻：health.uptimeSeconds 从这里算（不读进程 uptime，那会把宿主年龄算成插件的）。 */
const STARTED_AT = Date.now()

/** 列表默认/上限条数。上限存在的理由：会话可能上千，一次全吐会把面板拖死。 */
const DEFAULT_LIMIT = 100
const MAX_LIMIT = 500

// ── 端口：组合根注入的读数 ──────────────────────────────────────────────────

/** 短信额度的读数（health 的 budget.sms）。 */
export interface SmsBudgetReadout {
  readonly perRole: number
  /** 全局上限；0 = 不限。 */
  readonly global: number
  /** 今日已用（UTC 日）。 */
  readonly usedToday: { readonly total: number; readonly byRole: Record<string, number> }
}

/** 工单额度的读数（health 的 budget.task）。工单那本账没有全局线，所以没有 global。 */
export interface TaskBudgetReadout {
  readonly perRole: number
  readonly usedToday: { readonly total: number; readonly byRole: Record<string, number> }
}

/** 一个角色在窗口内的用量（端口给出的原料，还没补名字）。 */
export interface RoleUsageRow {
  /** 世界里的插槽 id；没有就是 null（绑到了某个角色，但世界里没这个槽）。 */
  readonly agentId: string | null
  readonly characterId: string | null
  readonly sessionIds: readonly string[]
  readonly calls: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly estimatedTokens: number
  /** input + output + 估算（不含 cacheRead），与 /api/tokens 的主口径一致。 */
  readonly billableTokens: number
  /** 这一组会话用到的型号（去重）；日志没带就是空数组。 */
  readonly models: readonly string[]
}

/** 一条映射不到角色的会话。它不是错误，是**必须能看见**的缺口。 */
export interface UnmappedSession {
  /** 会话 id 前 8 位（面板/日志里够定位）。 */
  readonly sessionId: string
  /**
   * 完整会话 id。为什么要两个：xcity 的会话都以 xcity- 开头，前 8 位会撞（xcity-ro），
   * 只给前 8 位就定位不到具体是哪一场。
   */
  readonly fullSessionId: string
  /** 为什么没归到某个角色。 */
  readonly reason: 'no-binding' | 'ambiguous-binding' | 'no-agent'
  /** 绑到了谁（有绑定时给出，便于核对）。 */
  readonly characterId: string | null
  readonly calls: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly billableTokens: number
  readonly model: string | null
}

/** 一次按角色的用量读数（端口的返回形状）。 */
export interface RoleUsageReport {
  readonly windowHours: number | null
  readonly since: string | null
  readonly until: string
  readonly roles: readonly RoleUsageRow[]
  readonly unmapped: readonly UnmappedSession[]
  readonly totals: {
    readonly calls: number
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cacheReadTokens: number
    readonly billableTokens: number
  }
  readonly scanned: {
    readonly files: number
    readonly totalFiles: number
    readonly badLines: number
    readonly unreadableFiles: number
  }
  /** 这一份读数里**读不到**的源（如 bindings）；空数组 = 全都读到了。 */
  readonly unknown: readonly string[]
}

/**
 * 传输层拿不到、只能由组合根注入的读数。
 *
 * 每个方法都允许返回 null：null 的语义是「这一侧没接线/读不到」，与 0 严格区分——
 * bound: 0 是「一个会话都没绑」，bound: null 是「不知道」。
 */
export interface ObservabilityPort {
  /** 绑定表里活着的会话数。 */
  readonly boundSessions: () => number | null
  /** 两本每日额度账（短信 / 工单）。 */
  readonly budgets: () => { readonly sms: SmsBudgetReadout | null; readonly task: TaskBudgetReadout | null }
  /** 按角色聚合的 token 用量；hours=null 表示不限窗口。 */
  readonly usage: (hours: number | null) => Promise<RoleUsageReport>
  /** 最近一条错误（会话报错等）；null = 没有记录或没接。 */
  readonly lastError: () => string | null
  /**
   * R601：派单探针——每个绑定会话现在**卡在哪一道门**。
   *
   * 为什么需要：工单一直 ready 没人接时，"会话都在、人也 idle"完全看不出原因；
   * 三道门（会话服务 / 已选模型 / 会话空闲）任意一道不满足都表现成"世界静止"。
   */
  /** R605：任务心跳体检（有没有在跑、上次错在哪、候选几人）。 */
  readonly dispatchStats?: () => { heartbeats: number; lastError: string | null; eligible: number; sampled: boolean }
  /** R606：认领体检（跑一遍纯调度，看卡在哪）。 */
  readonly claimProbe?: () => unknown
  /**
   * R648：小镇日报（只读）。今天谁在哪、在做什么、今天做过什么、最近跟谁走得近。
   *
   * 为什么放在观测端点里：用户想"看见城市生活"，而世界的活动记录只看得到原始事件流，
   * 逐条读没法回答"他们今天过得怎么样"。这些数据本来就有（活动记录 + 关系 + 场所），
   * 只是从来没有一个给**人**看的出口。
   */
  /** R670："决策为什么空缺"的计数；没接就是 undefined（日报里不出现这个字段）。 */
  readonly gaps?: () => Record<string, unknown>
  readonly digest?: () => {
    readonly at: string
    readonly tick: number
    readonly agents: ReadonlyArray<{
      readonly id: string
      readonly name: string
      readonly place: string
      readonly activity: string
      readonly today: readonly string[]
      readonly closeTo: readonly { name: string; score: number }[]
    }>
  }
  /**
   * R664：最近的活动流水（只读）。
   *
   * 世界本来就记着每段活动（谁、在哪、做什么、从几点到几点），但从来没有一个给人看的出口；
   * 于是"这一天过得像不像话"只能靠读原始事件流。这里按时间倒序列出最近若干条。
   */
  readonly activity?: (limit: number) => {
    readonly at: string
    readonly tick: number
    readonly items: ReadonlyArray<{
      readonly who: string
      readonly what: string
      readonly place: string
      readonly from: string
      readonly to: string | null
      readonly status: 'doing' | 'done' | 'cut'
      readonly why: string | null
    }>
  }
  readonly dispatch?: (warm?: boolean) => Promise<{
    readonly sessions: ReadonlyArray<{
      readonly agentId: string
      readonly sessionId: string
      readonly hasPrompt: boolean
      readonly hasModel: boolean
      readonly idle: boolean | null
      readonly eligible: boolean
    }>
  }>
}

// ── 路由 ────────────────────────────────────────────────────────────────────

export interface ObservabilityDeps {
  service: WorldServicePort
  /** 没有它时 health.running 为 null（headless 场景里没有可启停的推进）。 */
  lifecycle?: LifecyclePort
  /** 已唤醒的角色会话数（对话通道的 awakeCount）。 */
  awakeSessions?: () => number
  /** 组合根注入的读数；没有它时三条端点照形返回，但相关字段为 null 且进 unknown。 */
  port?: ObservabilityPort
}

const busySince = new Map<string, number>()
const STALLED_WARN_MS = 15 * 60 * 1000
export function observabilityRoutes(deps: ObservabilityDeps): RouteEntry[] {
  return [
    {
      method: 'GET',
      pattern: '/monitor',
      handler: (request) => {
        // R659：独立监控页。处理器自己写响应（HTML），返回 undefined ——
        // 路由层见到 undefined 就不再套 JSON，这是它约定的"处理器接管了响应"。
        request.res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        })
        request.res.end(MONITOR_PAGE)
        return undefined
      },
    },
    {
      method: 'GET',
      pattern: '/api/tasks',
      handler: (request) => tasksOf(deps, request.query),
    },
    {
      method: 'GET',
      pattern: '/api/health',
      handler: () => healthOf(deps),
    },
    {
      // R601：只读诊断：谁会接单、谁卡在哪道门。
      method: 'GET',
      pattern: '/api/activity',
      handler: (request) => {
        const raw = Number(request.query.get('limit') ?? '40')
        const limit = Number.isFinite(raw) ? Math.min(Math.max(Math.floor(raw), 1), 200) : 40
        return deps.port?.activity?.(limit) ?? { at: new Date().toISOString(), tick: 0, items: [] }
      },
    },
    {
      method: 'GET',
      pattern: '/api/digest',
      handler: () => {
        const body = deps.port?.digest?.() ?? { at: new Date().toISOString(), tick: 0, agents: [] }
        // R670：把"决策为什么空缺"一起下发——它是"街上老有人休息"的直接解释。
        const gaps = deps.port?.gaps?.()
        return gaps === undefined || gaps === null ? body : { ...body, gaps }
      },
    },
    {
      method: 'GET',
      pattern: '/api/dispatch',
      handler: async (request) => {
        const probe = deps.port?.dispatch
        if (probe === undefined) return { available: false, reason: 'no-port', sessions: [] }
        // R624：?warm=1 先把会话载入注册表再检查——否则世界停着时一个都看不到，
        // "到底有没有文件工具"这个问题根本没法回答。
        const report = await probe(request.query.get('warm') === '1')
        const nowMs = Date.now()
        for (const row of report.sessions) {
          const since = busySince.get(row.agentId)
          if (row.idle) { busySince.delete(row.agentId); continue }
          if (since === undefined) { busySince.set(row.agentId, nowMs); continue }
          const stalledForMs = nowMs - since
          if (stalledForMs >= STALLED_WARN_MS) (row as { stalledForMs?: number }).stalledForMs = stalledForMs
        }
        // R605：心跳体检（有没有在跑、上次错在哪、候选几人）。
        const stats = deps.port?.dispatchStats?.()
        const claim = deps.port?.claimProbe?.()
        return {
          available: true,
          ...report,
          ...(stats === undefined ? {} : { scheduler: stats }),
          ...(claim === undefined ? {} : { claim }),
        }
      },
    },
    {
      method: 'GET',
      pattern: '/api/usage',
      handler: async (request) => {
        const report = await (deps.port ?? NO_PORT).usage(hoursOf(request.query))
        return usagePayload(deps.service.currentWorld(), report)
      },
    },
  ]
}

// ── tasks ───────────────────────────────────────────────────────────────────

/**
 * 工单列表。
 *
 * 过滤：?status=（状态机取值）、?assignee=（agent id 或角色名）、?id=（单条详情）、
 * ?limit=（默认 100，硬上限 500）。total 是**过滤后、截断前**的条数——
 * count < total 就是被 limit 截了，这一点不能让调用方猜。
 */
function tasksOf(deps: ObservabilityDeps, query: URLSearchParams): Record<string, unknown> {
  const world = deps.service.currentWorld()
  if (world === null) return { world: null, total: 0, count: 0, tasks: [] }

  const status = (query.get('status') ?? '').trim()
  if (status !== '' && !(TASK_STATUSES as readonly string[]).includes(status)) {
    throw new HttpError(400, `status 只能是 ${TASK_STATUSES.join(' / ')}，收到 ${JSON.stringify(status)}。`)
  }
  const id = (query.get('id') ?? '').trim()
  const assignee = (query.get('assignee') ?? '').trim()
  const limit = limitOf(query)

  const nameOf = new Map<string, string>(world.agents.map((agent) => [agent.id, agent.name]))
  const matched = world.tasks
    .filter((task) => status === '' || task.status === status)
    .filter((task) => id === '' || task.id === id)
    .filter((task) => {
      if (assignee === '') return true
      if (task.owner === null) return false
      return task.owner === assignee || nameOf.get(task.owner) === assignee
    })
    // 排序一律用 ordinal（创建序）：task-10 的字符串序会排到 task-2 前面。
    .sort((left, right) => left.ordinal - right.ordinal)

  // R695：把"永远不会开工"的数字算出来。
  //
  // 依赖求值的规则是"前置必须 done"，前置一旦 failed，下游就永远停在 pending——
  // 这是有意为之（不许静默放行），但它意味着工单板可以整体死锁，而只看状态计数
  // 的人是看不出来的：39 张"未开工"里可能有 39 张永远不会开工。
  const byId = new Map(world.tasks.map((task) => [task.id, task]))
  const stuckOnFailed = world.tasks.filter((task) => {
    if (task.status !== 'pending') return false
    return task.blockedBy.some((depId) => byId.get(depId)?.status === 'failed')
  }).length
  return {
    world: { id: world.id, name: world.name, tick: world.tick },
    total: matched.length,
    count: Math.min(matched.length, limit),
    stuckOnFailed,
    // 上游失败导致的死锁会把整块板子冻住；调度器自己不会说出来，这里说。
    tasks: matched.slice(0, limit).map((task) => taskRowOf(task, nameOf)),
  }
}

/**
 * R590：工单此刻在等什么。
 *
 * 为什么要有：用户看到的是"事情不动了"，而原因可能是前置没完成、没人接、已指派没开工。
 * 三种在处理上完全不同（等 / 派人 / 催），混成一句"没在动"就没法行动。
 * 这里只从现有字段推导，不新增任何状态。
 */
export function waitingForOf(task: Task): 'deps' | 'unassigned' | 'waiting' | 'working' | 'closed' {
  if (task.status === 'done' || task.status === 'failed') return 'closed'
  if (task.status === 'pending') return task.blockedBy.length > 0 ? 'deps' : 'unassigned'
  if (task.status === 'in_progress') return task.attemptId === null ? 'waiting' : 'working'
  // ready：有 owner 说明调度器已认领但还没走到/开工
  return task.owner === null ? 'unassigned' : 'waiting'
}

/** 一张工单的对外投影。字段名是给面板/报表用的，不跟随领域模型的全部细节。 */
function taskRowOf(task: Task, nameOf: ReadonlyMap<string, string>): Record<string, unknown> {
  const name = task.owner === null ? null : nameOf.get(task.owner) ?? null
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    assignee: task.owner === null ? null : { agentId: task.owner, name },
    station: task.station,
    attemptId: task.attemptId,
    output: task.output,
    failureReason: task.failureReason,
    // R587：从原因前缀里取可机读码（没有就是 null，老数据不编）。
    failureCode: failureCodeOf(task.failureReason),
    createdTick: task.createdAtTick,
    // 世界模型没有「任意字段的最后修改 tick」。只给能确定的那一个：结单 tick，没有就用创建 tick。
    // 编一个中间值会让人以为任务动过。
    updatedTick: task.finishedAtTick ?? task.createdAtTick,
    // R581：这张单实际花掉的模型用量（本代次增量）。null = 没记到（老存档 / 没绑会话），不是 0。
    // 老存档里没有这个键（undefined），投影统一折成 null——否则 JSON 直接把它丢掉，字段时有时无。
    usage: task.usage ?? null,
    // R590：**为什么它没在动**。全部由已有字段推导，不新增状态：
    // deps=前置没做完 / unassigned=没人接 / waiting=已指派未开工 / working=在跑 / closed=已结。
    waitingFor: waitingForOf(task),
  }
}

// ── health ──────────────────────────────────────────────────────────────────

/**
 * 健康摘要。
 *
 * 世界里的事实（tick/paused/agents）与组合根才知道的读数（额度/绑定会话/最近错误）拼在一起，
 * 读不到的进 unknown——**不猜、不补 0**。
 */
function healthOf(deps: ObservabilityDeps): Record<string, unknown> {
  const world = deps.service.currentWorld()
  const status = deps.lifecycle?.status() ?? null
  const port = deps.port ?? NO_PORT
  const unknown: string[] = []

  if (status === null) unknown.push('running', 'paused')
  const bound = port.boundSessions()
  if (bound === null) unknown.push('sessions.bound')
  const budgets = port.budgets()
  if (budgets.sms === null) unknown.push('budget.sms')
  if (budgets.task === null) unknown.push('budget.task')

  const byState: Record<string, number> = {}
  for (const agent of world?.agents ?? []) byState[agent.state] = (byState[agent.state] ?? 0) + 1

  return {
    tick: world?.tick ?? null,
    running: status?.running ?? null,
    paused: status?.paused ?? world?.paused ?? null,
    agents: { total: world?.agents.length ?? 0, byState },
    sessions: { bound, active: deps.awakeSessions?.() ?? null },
    budget: { sms: budgets.sms, task: budgets.task },
    lastError: port.lastError(),
    uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
    ...(unknown.length === 0 ? {} : { unknown }),
  }
}

// ── usage ───────────────────────────────────────────────────────────────────

/** 把端口的读数拼成响应：这里只补一处只有世界知道的信息——角色**名字**。 */
function usagePayload(world: World | null, report: RoleUsageReport): Record<string, unknown> {
  const names = new Map<string, string>((world?.agents ?? []).map((agent: Agent) => [agent.id, agent.name]))
  return {
    window: { hours: report.windowHours, since: report.since, until: report.until },
    roles: report.roles.map((row) => ({
      agentId: row.agentId,
      name: row.agentId === null ? null : names.get(row.agentId) ?? null,
      characterId: row.characterId,
      model: row.models.length === 0 ? null : row.models.join(' + '),
      calls: row.calls,
      input: row.inputTokens,
      output: row.outputTokens,
      cacheRead: row.cacheReadTokens,
      total: row.billableTokens,
      sessions: row.sessionIds,
    })),
    total: {
      calls: report.totals.calls,
      input: report.totals.inputTokens,
      output: report.totals.outputTokens,
      cacheRead: report.totals.cacheReadTokens,
      total: report.totals.billableTokens,
    },
    unmapped: report.unmapped,
    unmappedCount: report.unmapped.length,
    scanned: report.scanned,
    ...(report.unknown.length === 0 ? {} : { unknown: report.unknown }),
  }
}

// ── 参数校验 ────────────────────────────────────────────────────────────────

/** ?limit=：正整数，默认 100，超过 500 按 500 截（截了要看得出，所以 total 仍报真实值）。 */
function limitOf(query: URLSearchParams): number {
  const raw = query.get('limit')
  if (raw === null || raw.trim() === '') return DEFAULT_LIMIT
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new HttpError(400, `limit 要是正整数，收到 ${JSON.stringify(raw)}。`)
  }
  return Math.min(value, MAX_LIMIT)
}

/** ?hours=：默认 24；all = 不限窗口；其余必须是不超过一年的正整数（窗口 = 扫多久的日志）。 */
function hoursOf(query: URLSearchParams): number | null {
  const raw = query.get('hours')
  if (raw === null || raw.trim() === '') return 24
  const text = raw.trim()
  if (text === 'all') return null
  const value = Number(text)
  if (!Number.isInteger(value) || value <= 0 || value > 24 * 365) {
    throw new HttpError(400, `hours 要形如 24（小时）或 all，收到 ${JSON.stringify(raw)}。`)
  }
  return value
}

// ── 没接线时的空端口 ────────────────────────────────────────────────────────

/**
 * 没有端口时的兜底：结构照给，数字全 null / 0，并在 unknown 里点名缺什么。
 *
 * 为什么不抛 503：**「没接」不是「坏了」**。503 会让人去查端点；null + unknown 让人去查接线。
 */
const NO_PORT: ObservabilityPort = {
  boundSessions: () => null,
  budgets: () => ({ sms: null, task: null }),
  lastError: () => null,
  usage: async (hours) => ({
    windowHours: hours,
    since: null,
    until: new Date().toISOString(),
    roles: [],
    unmapped: [],
    totals: { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, billableTokens: 0 },
    scanned: { files: 0, totalFiles: 0, badLines: 0, unreadableFiles: 0 },
    unknown: ['usage'],
  }),
}
