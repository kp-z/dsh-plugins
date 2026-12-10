/**
 * 可观测端口的**组合实现**（W5 / task-83，流程 1–3）。
 *
 * ## 为什么这个文件在 src/ 根下（app 层）
 *
 * 它要把两样东西接起来：
 *
 * - `usage/token-usage.ts` 的按会话读数（只读会话日志）；
 * - `adapters/slowvale/xcity.ts` 的绑定表（会话 ↔ 角色）。
 *
 * 按边界表，usage 谁都不许 import（连 routes 也不行），adapters 只许 import protocol，
 * 而 routes 只许 import protocol/runtime/scene。所以「把两者拼起来」只能发生在组合层：
 * 组合根（src/index.ts）只负责 new 出来塞给 routes，拼接规则留在这里——
 * 换一个图表壳子时，改的是这里，不是传输层。
 *
 * ## 只读
 *
 * 本文件不写盘、不改世界、不占额度格。它读的是「已经发生的账」。
 */
import { loadAgentMap, loadXcityBindings } from './adapters/slowvale/xcity.js'
import type { XcityBinding } from './adapters/slowvale/xcity.js'
import type { SessionUsageRow, SessionUsageScan } from './usage/token-usage.js'
import type { SmsBudgetState } from './adapters/slowvale/sms-budget.js'
import type {
  ObservabilityPort,
  RoleUsageReport,
  RoleUsageRow,
  SmsBudgetReadout,
  TaskBudgetReadout,
  UnmappedSession,
} from './routes/observability.js'

/** 建可观测端口的入参。每一项都可以缺省/为 null——缺什么，端点就把什么标成 unknown。 */
export interface ObservabilityOptions {
  /** 绑定表路径（slowvale.bindingsFile）；null = 这一侧没有绑定表。 */
  bindingsFile?: string | null
  /** agents.json 路径（agent 插槽 ↔ 角色 id）。 */
  agentsFile?: string | null
  /** token 读数（usage/token-usage.ts 的实例）。 */
  usage?: { readSessions(hours: number | null): Promise<SessionUsageScan> } | null
  /** 短信额度账本的只读快照；返回 null = 这一刻读不到。 */
  sms?: (() => SmsBudgetState | null) | null
  /** 工单额度账本的只读快照（slowvale 关着时没有这本账）；返回 null = 读不到。 */
  task?: (() => SmsBudgetState | null) | null
  /** 最近一条错误；留 null 表示这一侧还没接。 */
  lastError?: (() => string | null) | null
  /** R605：任务心跳体检。 */
  dispatchStats?: (() => { heartbeats: number; lastError: string | null; eligible: number; sampled: boolean }) | null
  /** R606：认领体检（跑一遍纯调度，看卡在哪）。 */
  claimProbe?: (() => unknown) | null
  /** R664：最近的活动流水（谁、在哪、做什么、几点到几点）。留空 = 这一侧没接。 */
  activity?: ((limit: number) => {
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
  }) | null
  /** R648：小镇日报（今天谁在哪、做了什么、跟谁近）。留空 = 这一侧没接。 */
  /**
   * R670："决策为什么空缺"的计数（total / byReason）。
   *
   * 世界自己一直在记：每次挑选意图时，如果所有候选都没有出口，就按出口归一次因。
   * 这个读数以前只在内部，于是"街上怎么老有人在休息"只能靠猜。
   */
  gaps?: (() => Record<string, unknown>) | null
  digest?: (() => {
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
  }) | null
  /** R601：派单探针（谁卡在哪道门）；留空表示这一侧还没接。 */
  dispatch?: (() => Promise<{ sessions: ReadonlyArray<{
    agentId: string
    sessionId: string
    hasPrompt: boolean
    hasModel: boolean
    idle: boolean | null
    eligible: boolean
  }> }>) | null
}

/**
 * 造一个可观测端口。
 *
 * 不传任何东西也能造出来：那时每条读数都是 null，端点在 unknown 里点名缺什么。
 */
export function createObservability(options: ObservabilityOptions = {}): ObservabilityPort {
  const bindingsFile = options.bindingsFile ?? null
  const agentsFile = options.agentsFile ?? null

  return {
    // paths 没配 = 不知道；配了但文件不存在 = 0（真的是一个都没绑）。两种事不一样。
    boundSessions: () => (bindingsFile === null ? null : loadXcityBindings(bindingsFile).length),
    budgets: () => {
      const smsState = options.sms?.() ?? null
      const taskState = options.task?.() ?? null
      return {
        sms: smsState === null ? null : smsReadout(smsState),
        task: taskState === null ? null : taskReadout(taskState),
      }
    },
    lastError: () => options.lastError?.() ?? null,
    // R601：派单探针。没接就**不出现**这个字段（端点据此回 available:false），不假装能诊断。
    ...(options.dispatch === undefined || options.dispatch === null ? {} : { dispatch: options.dispatch }),
    ...(options.dispatchStats === undefined || options.dispatchStats === null ? {} : { dispatchStats: options.dispatchStats }),
    ...(options.claimProbe === undefined || options.claimProbe === null ? {} : { claimProbe: options.claimProbe }),
    // R664：活动流水。没接就不出现（端点回空列表），不编内容。
    ...(options.activity === undefined || options.activity === null ? {} : { activity: options.activity }),
    // R648：日报。没接就不出现（端点会回空列表），不编内容。
    ...(options.gaps === undefined || options.gaps === null ? {} : { gaps: options.gaps }),
    ...(options.digest === undefined || options.digest === null ? {} : { digest: options.digest }),
    usage: async (hours) => {
      const reader = options.usage
      if (reader === null || reader === undefined) return emptyUsage(hours, ['usage'])

      const scan = await reader.readSessions(hours)
      const bindings = loadXcityBindings(bindingsFile)
      // agents.json 缺失时角色一律映射不到（no-agent），所以要点名，否则读者会以为是绑定坏了。
      const agents = agentsFile === null ? {} : loadAgentMap(agentsFile)
      const unknown: string[] = []
      if (bindingsFile === null) unknown.push('bindings')
      if (agentsFile === null) unknown.push('agents')

      const joined = joinByRole(scan.sessions, bindings, agents)
      return {
        windowHours: scan.windowHours,
        since: scan.since,
        until: scan.until,
        roles: joined.roles,
        unmapped: joined.unmapped,
        totals: totalOf(scan.sessions),
        scanned: {
          files: scan.scannedFiles,
          totalFiles: scan.totalFiles,
          badLines: scan.badLines,
          unreadableFiles: scan.unreadableFiles,
        },
        unknown,
      }
    },
  }
}

function smsReadout(state: SmsBudgetState): SmsBudgetReadout {
  return {
    perRole: state.limits.perRole,
    global: state.limits.global,
    usedToday: {
      total: state.globalUsed,
      byRole: { ...state.roleUsed },
    },
  }
}

/** 工单那本账没有全局线（构造时就固定为 0），所以不报 global——报了会让人以为可以配。 */
function taskReadout(state: SmsBudgetState): TaskBudgetReadout {
  return {
    perRole: state.limits.perRole,
    usedToday: {
      total: Object.values(state.roleUsed).reduce((sum, value) => sum + value, 0),
      byRole: { ...state.roleUsed },
    },
  }
}

function totalOf(rows: readonly SessionUsageRow[]): RoleUsageReport['totals'] {
  const totals = { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, billableTokens: 0 }
  for (const row of rows) {
    totals.calls += row.calls
    totals.inputTokens += row.inputTokens
    totals.outputTokens += row.outputTokens
    totals.cacheReadTokens += row.cacheReadTokens
    totals.billableTokens += row.billableTokens
  }
  return totals
}

function emptyUsage(hours: number | null, unknown: readonly string[]): RoleUsageReport {
  return {
    windowHours: hours,
    since: null,
    until: new Date().toISOString(),
    roles: [],
    unmapped: [],
    totals: { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, billableTokens: 0 },
    scanned: { files: 0, totalFiles: 0, badLines: 0, unreadableFiles: 0 },
    unknown: [...unknown],
  }
}

/** 分组累加器。 */
interface RoleGroup {
  agentId: string
  characterId: string
  sessionIds: string[]
  calls: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  estimatedTokens: number
  billableTokens: number
  models: Set<string>
}

/**
 * 会话 → 角色 的映射（流程 3 的后半段）。
 *
 * 链路：日志目录名 = 会话 id → 绑定表 → characterId → agents.json 反查 → agentId（世界里的插槽）。
 * **任何一环断了都不丢数据**：这类会话进 unmapped 桶并给出原因，
 * 因为「这个会话花了多少」本来就是事实，只是暂时不知道是谁花的。
 */
function joinByRole(
  rows: readonly SessionUsageRow[],
  bindings: readonly XcityBinding[],
  agents: Readonly<Record<string, string>>,
): { roles: RoleUsageRow[]; unmapped: UnmappedSession[] } {
  // characterId → agentId。一个角色被两个插槽同时占着时记成歧义，不猜是谁。
  const agentsOfCharacter = new Map<string, string[]>()
  for (const [agentId, characterId] of Object.entries(agents)) {
    const list = agentsOfCharacter.get(characterId) ?? []
    list.push(agentId)
    agentsOfCharacter.set(characterId, list)
  }

  const groups = new Map<string, RoleGroup>()
  const unmapped: UnmappedSession[] = []
  for (const row of rows) {
    const bound = bindings.filter((binding) => binding.sessionId === row.sessionId)
    const characterId = bound.length === 1 ? bound[0]?.characterId ?? null : null
    const candidates = characterId === null ? [] : agentsOfCharacter.get(characterId) ?? []
    const agentId = candidates.length === 1 ? candidates[0] ?? null : null

    if (agentId === null || characterId === null) {
      unmapped.push({
        sessionId: row.sessionId.slice(0, 8),
        fullSessionId: row.sessionId,
        reason: bound.length === 0 ? 'no-binding' : bound.length > 1 ? 'ambiguous-binding' : 'no-agent',
        characterId,
        calls: row.calls,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        cacheReadTokens: row.cacheReadTokens,
        billableTokens: row.billableTokens,
        model: row.model,
      })
      continue
    }

    const group = groups.get(agentId) ?? {
      agentId,
      characterId,
      sessionIds: [],
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      estimatedTokens: 0,
      billableTokens: 0,
      models: new Set<string>(),
    }
    group.sessionIds.push(row.sessionId)
    group.calls += row.calls
    group.inputTokens += row.inputTokens
    group.outputTokens += row.outputTokens
    group.cacheReadTokens += row.cacheReadTokens
    group.estimatedTokens += row.estimatedTokens
    group.billableTokens += row.billableTokens
    if (row.model !== null) group.models.add(row.model)
    groups.set(agentId, group)
  }

  const roles: RoleUsageRow[] = [...groups.values()]
    // 花得多的排前面；同量按插槽 id 排，保证两次读到的顺序一致。
    .sort((left, right) => right.billableTokens - left.billableTokens || left.agentId.localeCompare(right.agentId))
    .map((group) => ({
      agentId: group.agentId,
      characterId: group.characterId,
      sessionIds: group.sessionIds,
      calls: group.calls,
      inputTokens: group.inputTokens,
      outputTokens: group.outputTokens,
      cacheReadTokens: group.cacheReadTokens,
      estimatedTokens: group.estimatedTokens,
      billableTokens: group.billableTokens,
      models: [...group.models].sort(),
    }))
  return { roles, unmapped }
}
