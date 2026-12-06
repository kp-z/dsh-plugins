/**
 * 插件配置（BACKLOG M0-2）。
 *
 * 两条本仓库的踩坑约定（见 docs/DEVELOPMENT.md §2）：
 * 1. Loader 传进来的 config 是 patch 里的**原始值**，不会自动填 schema 的 default，
 *    所以 `apply` 必须走 `resolveConfig()` 用 `??` 兜底，否则没配的字段直接读会 TypeError。
 * 2. schemastery 没有 `z.infer`，用全局命名空间 `Schemastery.TypeT`。
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

import z from '@deepseek-ai/schemastery'

/**
 * Slow Vale 适配层配置（P0 起取代旧面板前端）。
 *
 * 为什么是**独立端口**：Slow Vale 的构建产物用根路径绝对地址（/api、/assets），
 * 挂在宿主 webServer 的前缀下就得重写 155 个文件里的路径。见 adapters/slowvale/server.ts。
 */
export interface SlowvaleConfig {
  enabled: boolean
  host: string
  port: number
  /** 构建产物目录（相对 workspace）。 */
  assetsDir: string
  /** SSE 推送周期（ms）；0 = 只发 connected。 */
  pushMs: number
  worldId: string
  /** 默认地图（对应 assets/maps/ 下的目录名）。 */
  place: string
  /** 第 0 tick 对应的游戏日期。 */
  startDate: string
  email: string
  password: string
  /** 绑定表路径（谁代表谁）。不配就用 ~/.dsh/xcity/bindings.json。 */
  bindingsFile: string
  /** 玩家自己扮演的角色 id；空串 = 取世界里的第一个角色。 */
  viewerRoleId: string
  /**
   * R503：新建角色会话时给它选的模型。
   *
   * 为什么是配置而不是写死：不同部署能用的提供方不同；不配就沿用宿主默认
   * （UI 建会话时玩家自己选）。spawn 出来的会话否则没有 current()，一律被门控挡住。
   */
  /** 空字符串 = 没配（schemastery 没有 optional）。 */
  characterModel: { provider: string; model: string }
  /**
   * task-79：短信每天最多真调几次模型（钱的口子）。<= 0 = 不限。
   *
   * 超限时 respondSms 退回规则兜底（sim/smalltalk.ts 的 smsRuleReply）并记一条 warn，
   * 不是拒答——"没有模型时也得有人说话"那条路本来就在。
   */
  smsMaxCallsPerDay: { perRole: number; global: number }
  /**
   * R581：工单每天最多真调几次模型（每角色 / 全局，<= 0 = 不限）。
   *
   * 与短信**分账**：短信打满不该让工单停摆，反之亦然。超限的角色不进候选，
   * 工单留在 ready（比"派了、走到工位再判失败"诚实）。
   */
  taskMaxCallsPerDay: { perRole: number; global: number }
  /** R582：一轮任务最长毫秒数（默认 120000）。超时判 failed 并写原因。 */
  taskTurnTimeoutMs: number
  /** R584：同时最多几个人在跑单（默认 2；<=0 不限）。 */
  taskMaxConcurrent: number
  /**
   * R599：角色**实际干活**的工作区根目录。按任务分区域：`<root>/tasks/<taskId>/`，
   * 每个角色另有 `<root>/agents/<agentId>/` 放自己的临时件。
   * 空字符串 = 取绑定表同级的 `workspace/`（云端即 /mnt/data/xcity-cloud/home/workspace）。
   */
  workspaceDir: string
  /** 跳过登录/授权/引导，直接落到场景里（演示与开发用）。 */
}

export const DEFAULT_SLOWVALE: SlowvaleConfig = {
  bindingsFile: join(homedir(), '.dsh', 'xcity', 'bindings.json'),
  // 默认关闭：适配层要占一个端口，测试与 headless 场景都不该被它影响。
  // 打开方式见 cordis.patch.yml（slowvale.enabled: true）。
  enabled: false,
  host: '127.0.0.1',
  port: 7788,
  assetsDir: 'slowvale-mirror/site',
  pushMs: 1000,
  worldId: 'w1',
  place: 'place:office.tech_company_1',
  startDate: '2026-01-01',
  email: 'demo@slowvale.dev',
  password: 'slowvale123',
  viewerRoleId: '',
  characterModel: { provider: '', model: '' },
  // task-79：每角色 40 / 全局 150（次/天）。按 UTC 自然日结算，见 adapters/slowvale/sms-budget.ts。
  smsMaxCallsPerDay: { perRole: 40, global: 150 },
  // R581：每角色 20 / 全局不限（次/天）。与短信分账，见 adapters/slowvale/task-execution.ts 流程 4。
  taskMaxCallsPerDay: { perRole: 20, global: 0 },
  // R582：120 秒够跑一次"读状态 → 写文件 → 汇报"，又不至于让工单永久卡死。
  taskTurnTimeoutMs: 120_000,
  // R584：两个并发足够轮转，又不会五个请求同时砸到网关。
  taskMaxConcurrent: 2,
  // R599：留空自动推导（绑定表目录的兄弟目录 workspace/），显式配置才覆盖。
  workspaceDir: '',
}

export const AgentWorldConfig = z.object({
  /** 世界状态落盘目录：`<session workspace>/<stateDir>/`。 */
  stateDir: z.string().default('.agent-world'),

  /**
   * 逻辑 tick 间隔（ms）。10Hz 足够——渲染层对位置做插值，看到的是 60fps 的平滑移动。
   * 调小它只增加 CPU 与事件量，不会让画面更顺。
   */
  tickMs: z.number().default(100),

  /** 插件加载后是否自动推进模拟。关掉时世界静止，便于调试布局。 */
  autoStart: z.boolean().default(true),
  /**
   * 启动时自动激活一个会话（默认船长会话）。
   *
   * 为什么需要它：**没有激活会话时世界不推进**（tick 不动、工单永远没人接），
   * 而现象是"派了活却没人动"，看着像派单坏了。
   * 默认关：它会改变"用哪份内容建世界"的行为，不该悄悄开。
   */
  autoActivate: z.boolean().default(false),

  /**
   * 待命的人是否做"张望 / 踱步 / 歇息"这些自主动作。
   *
   * R75 曾默认 false（先验证"位置对不对"）。R475 用户在看完位置后明确要求
   * "让角色自己驱动自己生活"，因此翻回 true：没活干的人会自己走去歇脚点，
   * 再按内容里的权重张望 / 踱步 / 歇息。关掉则退回"走到歇脚点就站定"。
   */
  idleActionsEnabled: z.boolean().default(true),

  /**
   * 每多少 tick 落一次盘（快照 + 事件）。`0` = 不落盘，世界只活在内存里。
   *
   * 默认 100（10 tick/秒下约 10 秒一次）。这是**崩溃时最多丢多少**的粒度，
   * 而 10 秒的世界在磁盘上只有几十 KB——挑大它省不了多少 IO，挑小它会变成每秒写盘。
   */
  persistEveryTicks: z.number().default(100),

  /** 同屏角色上限。性能预算的一部分，见 docs/ARCHITECTURE.md §5.3。 */
  maxAgents: z.number().default(0),

  /** 默认世界名（也是 seed 的来源，除非另给 seed）。 */
  worldName: z.string().default('Agent World'),

  /** 默认用哪个场景（`scenes` 库的 id）。换它 = 换一座小镇，代码不动。 */
  scene: z.string().default('scene.office'),

  /**
   * 外部内容包目录（相对 workspace）。留空 = 只用内置内容。
   *
   * 计划在 M1-6 实现：目录下每个子目录是一个内容包（含 `pack.json`），
   * 按 `id` 与内置包合并，可用 `overrides` 顶掉内置条目。
   */
  contentDir: z.string().default(''),

  /**
   * 是否允许外部内容包隐式覆盖同 id 条目（不在 `overrides` 里声明）。
   * 默认 **false** —— "覆盖必须显式"是决策 D11 的护栏，打开它就是主动放弃它。
   */
  allowImplicitOverride: z.boolean().default(false),

  /**
   * 同时唤醒的角色会话上限（决策 D36：成本可见可控）。
   *
   * **与 `maxAgents` 是两件事**，不要混用：`maxAgents` 管"同屏画几个小人"（渲染预算），
   * 这个管"同时有几个 DSH Agent 会话活着"（模型成本预算）。一个角色被搭话才会占用一个名额，
   * 所以多数角色整局都不会占。
   *
   * 超限时 `/api/say` 会**拒绝并给出可下手的原因**（含当前值与上限），而不是静默排队——
   * 静默排队会让面板以为话发出去了。
   */
  maxLiveSessions: z.number().default(0),

  /**
   * 面板路径前缀。宿主 webServer 上挂的静态面板与 API 都在它下面。
   * 改它要同时确认与其它插件的路由不冲突。
   */
  routePrefix: z.string().default('/agent-world'),

  /**
   * 对话走哪个后端（R37）。
   *
   * - `'agent-teams'`（默认）：套壳 `@nanmicoder/dsh-agent-teams`。角色是它名册里的成员，
   *   会话生命周期、信箱、任务图都归它管。这是我们该走的路——用户指出之后才补上的。
   * - `'native'`：R24–R36 手写的那套（自己建会话、人设 section、工具白名单、死会话自愈）。
   *   留着做对照与回退，验证通过后删掉。
   */
  dialogueBackend: z.union([z.const('agent-teams'), z.const('native')]).default('agent-teams'),

  /**
   * 角色在 agent-teams 里用哪个工具策略（部署方在 agent-teams 的 `toolPolicies` 里声明）。
   * 默认 `agent-world-resident`：只许看世界、读内容、派单（D35）。空串 = 不限制。
   */
  memberToolPolicy: z.string().default('agent-world-resident'),

  /** 团队名（会变成 agent-teams 的 teamId）。 */
  teamName: z.string().default('Agent World'),

  /**
   * 队长会话 id（R136）。agent-teams 里**谁调 `agent_teams_create` 谁就是队长**，
   * 团队与这个会话绑定；成员子会话也挂在它下面。
   *
   * 默认 `agent-world:captain`——不配置时与之前**完全一致**。
   * 换成别的值 = 起"新一代"队长（全新历史）。⚠️ 必须**同时换 `teamName`**：
   * 只换队长 id 会因 "team id is taken by another captain" 建队失败（R135 调查）。
   */
  captainSessionId: z.string().default('agent-world:captain'),

  /** 团队目标，写进每个成员人设的 "Team goal"。 */
  teamDescription: z
    .string()
    .default('一座小镇：每个居民是一个角色，玩家会直接跟他们说话，并让他们把镇上的活干完。'),

  /** Slow Vale 适配层（替代旧面板）。关掉它世界照跑，只是没有可视化入口。 */
  slowvale: z
    .object({
      enabled: z.boolean().default(false),
      host: z.string().default('127.0.0.1'),
      port: z.number().default(7788),
      assetsDir: z.string().default('slowvale-mirror/site'),
      pushMs: z.number().default(1000),
      worldId: z.string().default('w1'),
      place: z.string().default('place:office.tech_company_1'),
      startDate: z.string().default('2026-01-01'),
      email: z.string().default('demo@slowvale.dev'),
      password: z.string().default('slowvale123'),
      viewerRoleId: z.string().default(''),
      /** 绑定表路径（谁代表谁）。不配就用 ~/.dsh/xcity/bindings.json。 */
      bindingsFile: z.string().default(join(homedir(), '.dsh', 'xcity', 'bindings.json')),
      // schemastery 没有 optional()：用自然类型 + 解构兜底（见本文件头部约定）。
      characterModel: z.object({ provider: z.string(), model: z.string() }).default({ provider: '', model: '' }),
      /** task-79：短信每天最多真调几次模型；<= 0 不限。 */
      smsMaxCallsPerDay: z.object({ perRole: z.number(), global: z.number() }).default({ perRole: 40, global: 150 }),
    })
    .default(DEFAULT_SLOWVALE),
})

export type AgentWorldConfig = Schemastery.TypeT<typeof AgentWorldConfig>

/** 兜底默认值。必须与上面的 schema 一一对应——加字段时两处一起加。 */
export function resolveConfig(config: Partial<AgentWorldConfig> = {}): AgentWorldConfig {
  return {
    stateDir: config.stateDir ?? '.agent-world',
    tickMs: config.tickMs && config.tickMs > 0 ? config.tickMs : 100,
    autoStart: config.autoStart ?? true,
    autoActivate: config.autoActivate ?? false,
    idleActionsEnabled: config.idleActionsEnabled ?? true,
    persistEveryTicks: config.persistEveryTicks ?? 100,
    maxAgents: config.maxAgents && config.maxAgents > 0 ? Math.floor(config.maxAgents) : 0,
    worldName: config.worldName ?? 'Agent World',
    scene: config.scene ?? 'scene.office',
    contentDir: config.contentDir ?? '',
    allowImplicitOverride: config.allowImplicitOverride ?? false,
    // 与 maxAgents 同样的写法：小于 1 或非数就退回默认（0 或负数会让所有搭话都被拒）。
    maxLiveSessions:
      config.maxLiveSessions && config.maxLiveSessions > 0 ? Math.floor(config.maxLiveSessions) : 0,
    routePrefix: normalizePrefix(config.routePrefix ?? '/agent-world'),
    dialogueBackend: config.dialogueBackend === 'native' ? 'native' : 'agent-teams',
    memberToolPolicy: config.memberToolPolicy ?? 'agent-world-resident',
    teamName: config.teamName ?? 'Agent World',
    // 空串/空白也退回默认：空 id 的队长会话是建不出来的，别让一个漏填的配置把对话后端打死。
    captainSessionId:
      typeof config.captainSessionId === 'string' && config.captainSessionId.trim() !== ''
        ? config.captainSessionId.trim()
        : 'agent-world:captain',
    teamDescription:
      config.teamDescription ??
      '一座小镇：每个居民是一个角色，玩家会直接跟他们说话，并让他们把镇上的活干完。',
    slowvale: resolveSlowvale(config.slowvale),
  }
}

/** Slow Vale 配置兜底：逐字段 ?? 默认，端口非法时退回 7788。 */
function resolveSlowvale(input: Partial<SlowvaleConfig> | undefined): SlowvaleConfig {
  const source = input ?? {}
  return {
    enabled: source.enabled ?? DEFAULT_SLOWVALE.enabled,
    host: source.host ?? DEFAULT_SLOWVALE.host,
    port:
      typeof source.port === 'number' && Number.isFinite(source.port) && source.port > 0 && source.port < 65536
        ? Math.floor(source.port)
        : DEFAULT_SLOWVALE.port,
    assetsDir:
      typeof source.assetsDir === 'string' && source.assetsDir.trim() !== ''
        ? source.assetsDir.trim()
        : DEFAULT_SLOWVALE.assetsDir,
    pushMs:
      typeof source.pushMs === 'number' && Number.isFinite(source.pushMs) && source.pushMs >= 0
        ? Math.floor(source.pushMs)
        : DEFAULT_SLOWVALE.pushMs,
    worldId: source.worldId ?? DEFAULT_SLOWVALE.worldId,
    place: source.place ?? DEFAULT_SLOWVALE.place,
    startDate: source.startDate ?? DEFAULT_SLOWVALE.startDate,
    email: source.email ?? DEFAULT_SLOWVALE.email,
    password: source.password ?? DEFAULT_SLOWVALE.password,
    viewerRoleId: source.viewerRoleId ?? DEFAULT_SLOWVALE.viewerRoleId,
    bindingsFile: source.bindingsFile ?? DEFAULT_SLOWVALE.bindingsFile,
    characterModel: source.characterModel ?? DEFAULT_SLOWVALE.characterModel,
    smsMaxCallsPerDay: {
      perRole: nonNegativeInt(source.smsMaxCallsPerDay?.perRole, DEFAULT_SLOWVALE.smsMaxCallsPerDay.perRole),
      global: nonNegativeInt(source.smsMaxCallsPerDay?.global, DEFAULT_SLOWVALE.smsMaxCallsPerDay.global),
    },
    // R581：与短信同一条兜底口径（非数/负数/Infinity 退回默认，0 = 不限）。
    taskMaxCallsPerDay: {
      perRole: nonNegativeInt(source.taskMaxCallsPerDay?.perRole, DEFAULT_SLOWVALE.taskMaxCallsPerDay.perRole),
      global: nonNegativeInt(source.taskMaxCallsPerDay?.global, DEFAULT_SLOWVALE.taskMaxCallsPerDay.global),
    },
    // R582：0 当无效（否则等于"立刻超时"），负值/非数退回默认。
    taskTurnTimeoutMs: nonNegativeInt(source.taskTurnTimeoutMs, DEFAULT_SLOWVALE.taskTurnTimeoutMs) || DEFAULT_SLOWVALE.taskTurnTimeoutMs,
    // R584：0 是合法值（不限），所以这里不套 `|| default`。
    taskMaxConcurrent: nonNegativeInt(source.taskMaxConcurrent, DEFAULT_SLOWVALE.taskMaxConcurrent),
    workspaceDir: typeof source.workspaceDir === 'string' ? source.workspaceDir.trim() : DEFAULT_SLOWVALE.workspaceDir,
  }
}

/** 次数类配置兜底：非数/负数/Infinity 都退回默认（0 是合法值，表示不限）。 */
function nonNegativeInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback
}

/** 路由前缀规范化：必须有前导 `/`，且不能以 `/` 结尾（拼路径时不会出现 `//`）。 */
function normalizePrefix(prefix: string): string {
  let p = prefix.trim()
  if (!p.startsWith('/')) p = `/${p}`
  while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1)
  return p
}
