/**
 * 世界 API（BACKLOG M3-3）。
 *
 * 两个端点：
 * - `GET  /api/world`   全量快照（面板建连、或发现 seq 断裂时拉它）
 * - `POST /api/command` 把一条世界命令排进下一步
 *
 * ## 传输层不做业务判断
 *
 * 这里只做三件事：从端口取状态、把命令形状校验一遍、排进队列。
 * "该不该暂停""谁去做哪张单"都是模拟内核的事——传输层多一句判断，
 * 以后经工具走的那条路就会和它漂移。
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RouteEntry } from './router.js'
import { HttpError } from './router.js'
import type {
  RuntimePort,
  SnapshotMessage,
  WorldCommand,
  WorldServicePort,
  World,
} from '../protocol/index.js'
import { buildScenePlan } from '../scene/plan.js'
import { buildSceneSpace } from '../scene/space.js'
import type { FineRect } from '../scene/space.js'
import type { SceneMap, SceneSpace } from '../protocol/scene.js'
import {
  PROTOCOL_VERSION,
  WORLD_COMMAND_KINDS,
  describeCommand,
  isWorldCommand,
} from '../protocol/index.js'

/** 建 API 路由需要的依赖。 */
export interface ApiDeps {
  service: WorldServicePort
  runtime: RuntimePort
  tickMs: number
  /** R502：每日计划的计数（问了几个、卡在哪、落了几条）。 */
  plan?: () => Record<string, unknown>
  /** R517：每轮输入体积的计数（user/message + 工具结果的字符数）。 */
  turnCost?: () => Record<string, unknown>
  /** R528：意图为空时按出口归因的计数（total / byReason）。 */
  intentStats?: () => Record<string, unknown>
  /** 小镇桥（Slow Vale 适配层）的地址，如 http://127.0.0.1:7790；客户端 iframe 用它。 */
  bridgeBase?: string
  /**
   * R542（H37）：每人的「近期手感」派生行（`skill` / `label` / `level` / `points` / `sample`…）。
   *
   * 为什么是注入而不是 import：`sim` 是模拟内核，`routes` 是传输层，边界表禁止 routes
   * 值 import sim。派生规则（跳过带 `taskAttemptId` 的活动、递减、阈值）只该有一份，
   * 因此由组合根（`src/index.ts`）把 `sim/skills.ts` 的函数传进来，这里只负责放进快照。
   * 不传时快照里每人 `skills` 为空数组（面板显示「—」），不是错误。
   *
   * 返回类型的形状故意是 `unknown[]`：行的字段属于内核的派生概念（`sim/skills.ts` 的
   * `SkillBoardRow`），传输层不复制一份字段表——复制出来的表迟早会和内核漂移。
   */
  skillsOf?: (world: World, agentId: string) => readonly unknown[]
  /**
   * 这个世界对应的 DSH 会话（队长会话）的**可读名字**（R162）。
   *
   * 为什么不放进快照：标题要异步读 session 日志（`sessionQuery.readTitle`），
   * 而 `buildSnapshot` 是同步的；单独一个小端点在页面加载后取一次，
   * 拿不到时调用方退回 teamName / captainSessionId，不编一个假名字。
   */
  worldSession?: () => Promise<{ id: string; teamName: string; title: string | null }>
  /** 切到某个会话自己的世界（R166）；由组合根负责停/起 ticker。 */
  activateSession?: (sessionId: string) => World | Promise<World>
  /** 关闭视图时保存并卸下当前会话世界。 */
  deactivateSession?: () => void
  /** 只读读取该会话最近的 agent-teams staged plan（R175）。 */
  teamPlan?: (sessionId: string) => Promise<unknown>
  /** 只读读取 experimental agent-teams roster/tasks（R176）。 */
  teamRoster?: (sessionId: string) => Promise<unknown>
  /** 官方 agentTeams 任务写入：create / CAS update（R179）。 */
  teamTask?: (payload: Record<string, unknown>) => Promise<unknown>
  /** R442：最近的结构化 subagent 汇报（xcity_report）。 */
  reports?: () => readonly Record<string, unknown>[]
  /** R438：请求主会话用官方 spawn_teammate 创建真实 subagent。 */
  spawnMember?: (payload: { name: string; role: string }) => Promise<{ ok: boolean; reason?: string }>
  /** 读取某个 Agent 对应的 DSH 会话历史。 */
  history?: (agentId: string) => Promise<unknown>
  /**
   * task-68：**真正的**启停（起停 ticker，而不是只改 `world.paused`）。
   *
   * 为什么是注入而不是直接调 `runtime`：`RuntimePort` 上刻意**没有** start/stop——
   * 传输层不该能启停世界，而"能不能启停"取决于本进程是否持有世界（owner lock）。
   * 那个判断属于组合根，所以由 `src/index.ts` 把结果接进来。
   *
   * 不接时 `/api/lifecycle` 返回 503：headless 场景里没有可启停的推进。
   */
  lifecycle?: LifecyclePort
  /**
   * task-68：token 用量读数。
   *
   * 真实计算在 `src/usage/token-usage.ts`（要读 `$DSH_HOME/sessions` 的会话日志），
   * 而 routes 按边界规则只许 import protocol/runtime/scene —— 所以由组合根注入函数，
   * 这里只负责校验参数与序列化。
   */
  tokens?: (window: TokenWindow) => Promise<TokenUsageSnapshot>
  /** R351：Persona 档案（持久化在插件 stateDir）。 */
  personas?: {
    readonly list: () => readonly Record<string, unknown>[]
    readonly upsert: (input: Record<string, unknown>) => Record<string, unknown>
    readonly addXp: (id: string, amount: number) => Record<string, unknown> | null
    readonly linkTask: (id: string, taskId: string) => Record<string, unknown> | null
  }
}

/** 统计窗口（task-68）。`all` = 不限窗口。 */
export type TokenWindow = '24h' | 'all'

/**
 * 一份 token 用量快照（task-68）。
 *
 * 字段**本地声明**而不是 import `usage/` 的类型：routes 按边界规则只许 import
 * protocol/runtime/scene，真实计算在 `src/usage/token-usage.ts`。
 * 复制的这张表只有十几个标量；比起破边界，多这几行是更小的代价（测试同时钉住两边）。
 */
export interface TokenUsageSnapshot {
  /** 主口径：新增计费量 = input + output（+ 估算），**不含** cacheRead。 */
  billableTokens: number
  inputTokens: number
  outputTokens: number
  /** 命中上下文缓存的提示词 token；单独报，不进主口径。 */
  cacheReadTokens: number
  /** assistant 消息条数（= 模型调用次数）。 */
  turns: number
  turnsWithUsage: number
  turnsEstimated: number
  /** 24h 窗口 = 24；`all` = null。 */
  windowHours: number | null
  since: string | null
  until: string
  scannedFiles: number
  /** 窗口内的日志文件数；`scannedFiles < totalFiles` = 被上限截断。 */
  totalFiles: number
  badLines: number
  unreadableFiles: number
}

/** 世界此刻的启停状态（`GET /api/lifecycle` 的响应体，`POST` 也返回它）。 */
export interface LifecycleStatus {
  /** ticker 在不在跑（启停）。 */
  readonly running: boolean
  /**
   * 世界是不是被 `pause` 命令冻结（暂停）。
   *
   * **与 running 正交**：一个说"有没有人在推进"，一个说"推了会不会动"，是两个概念，
   * 面板要分开显示——否则"点了停止"和"点了暂停"在界面上是同一种样子。
   */
  readonly paused: boolean
  readonly tickMs: number
  /** 配置里的 autoStart（看门狗拉起世界的依据）。 */
  readonly autoStart: boolean
  /**
   * 小镇前端地址（R558）。slowvale.enabled=false 时为 null——
   * 面板据此把「打开 xcity」置灰，而不是给一个点了会 404 的链接。
   */
  readonly frontendUrl: string | null
  /**
   * 本插件**自己**服务的前端地址（task-72），形如 `/agent-world/web/`。
   *
   * 与 `frontendUrl` 的分工：那个是"外部的 Slow Vale 开着才有"的绝对地址；
   * 这个是"内置前端就位就有"的**相对**地址，跟着宿主地址走（云端、端口复用都不用重算）。
   * 静态资源没就位（`lib/web` 没构建）时为 null——同样是为了不给一个点了会 404 的链接。
   */
  readonly frontendPath: string | null
}

/**
 * 一次启停的结果。
 *
 * `not-owner` 表示**本进程不持有世界**（别的进程/会话在推进）：这时硬 start 会出现
 * 两个推进者各写一份存档（R509 那类事故），所以只能拒绝。
 */
export type LifecycleResult =
  | { readonly ok: true; readonly status: LifecycleStatus }
  | { readonly ok: false; readonly reason: 'not-owner' }

/** 启停口（task-68）。实现与"能不能启停"的判断都在组合根。 */
export interface LifecyclePort {
  readonly status: () => LifecycleStatus
  /** 启动推进。**幂等**：已经在跑就原样返回 running:true，不报错。 */
  readonly start: () => LifecycleResult
  /**
   * 停止推进。
   *
   * 实现必须走 `runtime.stop()`：它内部同步刷盘（关停路径的最后一次写盘）。
   * 只把 `world.paused` 置真的话只是"暂停"，重启后会接着跑，语义完全不同。
   */
  readonly stop: () => LifecycleResult
}

/**
 * 造一份快照载荷。
 *
 * **刻意丢掉 `world.events`**：面板要轮询它，带上最近 500 条事件会让一个快照到几百 KB，
 * 而面板根本不需要历史——历史由 `events` 增量推（M3-4）。
 */
/**
 * 精细碰撞体缓存：`地图 url` → `rects`。
 *
 * 文件与底图同源（`office.png` ↔ `office-colliders.json`），放在 `src/vendor/`。
 * 读不到就返回 null（没有精细数据时 `buildSceneSpace` 会按整格补，行为仍然正确）。
 */
const fineRectCache = new Map<string, { mtime: number; rects: readonly FineRect[] | null }>()

/** 手改碰撞体的覆盖文件：与 `*-colliders.json` 同目录，存在就**完全替代**自动数据。 */
function overridePathFor(mapUrl: string, root = join(dirname(fileURLToPath(import.meta.url)), '../vendor')): string {
  return join(root, mapUrl.replace(/\.png$/i, '-colliders-override.json'))
}

function readOverride(mapUrl: string): readonly FineRect[] | null {
  try {
    const raw = JSON.parse(readFileSync(overridePathFor(mapUrl), 'utf8')) as { rects?: unknown }
    if (!Array.isArray(raw.rects)) return null
    const rects = raw.rects.filter((r): r is FineRect =>
      Array.isArray(r) && r.length >= 4 && r.every((v) => Number.isFinite(v)) && r[2] > 0 && r[3] > 0,
    )
    return rects.length > 0 ? rects : null
  } catch {
    return null
  }
}

function fineRectsFor(mapUrl: string): readonly FineRect[] | null {
  const override = readOverride(mapUrl)
  if (override !== null) return override
  const vendorRoot = join(dirname(fileURLToPath(import.meta.url)), '../vendor')
  const file = join(vendorRoot, mapUrl.replace(/\.png$/i, '-colliders.json'))
  let mtime = 0
  try { mtime = statSync(file).mtimeMs } catch { mtime = 0 }
  const cached = fineRectCache.get(mapUrl)
  if (cached !== undefined && cached.mtime === mtime) return cached.rects
  let rects: readonly FineRect[] | null = null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { rects?: unknown }
    if (Array.isArray(raw.rects)) rects = raw.rects as FineRect[]
  } catch {
    rects = null
  }
  fineRectCache.set(mapUrl, { mtime, rects })
  return rects
}

/**
 * 手改碰撞体保存（`?edit=1` 的编辑器 → 这里）。
 *
 * 写两份：
 * - 宿主实际读取的 `lib/vendor/...`（`import.meta.url` 旁边）；
 * - 仓库源码 `src/vendor/...`（`cwd` 下，存在才写），下次构建不会丢。
 *
 * 只接受**当前场景的地图**，避免变成任意路径写文件。
 */
function saveOverride(mapUrl: string, rects: readonly FineRect[]): number {
  const source = join(process.cwd(), 'packages/dsh-xcity/src/vendor', mapUrl.replace(/\.png$/i, '-colliders-override.json'))
  const host = overridePathFor(mapUrl)
  const payload = JSON.stringify({ rects, savedAt: new Date().toISOString() })
  for (const target of new Set([source, host])) {
    try { writeFileSync(target, payload) } catch { /* 源码目录不存在就算了，宿主那份必须写 */ }
  }
  fineRectCache.clear()
  return rects.length
}


/**
 * R311：AI 场景工具。
 *
 * AI 需要的是**可枚举、可断言、像素对齐**的数据，而不是一张截图：
 * - `GET /api/scene` 返回地图/网格/实体/障碍/命令契约；
 * - `POST /api/scene/command` 用 nudge / set / add / delete 改碰撞矩形，
 *   统一按 `snap`（默认 8 源像素）取整并夹在地图内，然后一次性写 override。
 *
 * 注释只服务实现者；字段名和 `commands` 是给模型读的协议。
 */
interface SceneToolCommand {
  op?: unknown
  index?: unknown
  rect?: unknown
  dx?: unknown
  dy?: unknown
  snap?: unknown
  dryRun?: unknown
  objectId?: unknown
  object?: unknown
}

function objectOverridePathFor(mapUrl: string, source = false): string {
  const suffix = mapUrl.replace(/\.png$/i, '-objects-override.json')
  return source
    ? join(process.cwd(), 'packages/dsh-xcity/src/vendor', suffix)
    : join(dirname(fileURLToPath(import.meta.url)), '../vendor', suffix)
}

function readObjectOverride(mapUrl: string): Record<string, unknown> {
  try {
    const raw = JSON.parse(readFileSync(objectOverridePathFor(mapUrl), 'utf8')) as { objects?: unknown }
    return raw.objects !== null && typeof raw.objects === 'object' ? raw.objects as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function saveObjectOverride(mapUrl: string, objects: Record<string, unknown>): number {
  const payload = JSON.stringify({ objects, savedAt: new Date().toISOString() })
  for (const target of new Set([objectOverridePathFor(mapUrl, true), objectOverridePathFor(mapUrl)])) {
    try { writeFileSync(target, payload) } catch { /* 源码目录不存在不阻塞宿主 */ }
  }
  return Object.keys(objects).length
}

function sceneToolPayload(deps: ApiDeps): Record<string, unknown> {
  const snap = buildSnapshot(deps)
  const scene = snap.scene as unknown as { map?: SceneMap | null; space?: SceneSpace | null } | null
  const map = scene?.map ?? null
  const space = scene?.space ?? null
  const mapUrl = typeof map?.url === 'string' ? map.url : null
  const width = Number(map?.width ?? 0) * Number(map?.cellPx ?? 0)
  const height = Number(map?.height ?? 0) * Number(map?.cellPx ?? 0)
  const obstacles = Array.isArray(space?.obstacles) ? space.obstacles : []
  const entities = Array.isArray(space?.entities) ? space.entities : []
  return {
    tool: 'agent-world.scene/v1',
    note: 'Coordinates are source-map pixels. Snap to `grid.snapSource`; run validate before saving.',
    map: map === null ? null : { url: mapUrl, width, height, cellPx: map.cellPx, unitsPerCell: map.unitsPerCell },
    grid: { tileSourcePx: Number(map?.cellPx ?? 32), snapSource: 8, worldPerSource: Number(map?.unitsPerCell ?? 2) },
    summary: {
      obstacles: obstacles.length,
      entities: entities.length,
      audit: space?.audit ?? null,
    },
    obstacles: obstacles.map((rect, index) => ({ index, ...(rect as Record<string, unknown>) })),
    entities,
    objects: Object.entries(mapUrl === null ? {} : readObjectOverride(mapUrl)).map(([id, value]) => ({ id, ...(value as Record<string, unknown>) })),
    commands: [
      { op: 'nudge', params: { index: 'number', dx: 'number', dy: 'number', snap: 'number?' } },
      { op: 'set', params: { index: 'number', rect: '[x,y,w,h]', snap: 'number?' } },
      { op: 'add', params: { rect: '[x,y,w,h]', snap: 'number?' } },
      { op: 'delete', params: { index: 'number' } },
      { op: 'object-set', params: { objectId: 'string', object: '{x,y,depthBias?,sort?}', snap: 'number?' } },
      { op: 'object-delete', params: { objectId: 'string' } },
      { op: 'any', params: { dryRun: 'boolean?', snap: 'number?' } },
    ],
  }
}

function applySceneToolCommand(deps: ApiDeps, body: SceneToolCommand): Record<string, unknown> {
  const snap = buildSnapshot(deps)
  const scene = snap.scene as unknown as { map?: SceneMap | null } | null
  const map = scene?.map ?? null
  const mapUrl = typeof map?.url === 'string' ? map.url : ''
  if (mapUrl === '') throw new HttpError(400, '当前场景没有底图，无法编辑碰撞体。')
  const width = Math.round(Number(map?.width ?? 0) * Number(map?.cellPx ?? 0))
  const height = Math.round(Number(map?.height ?? 0) * Number(map?.cellPx ?? 0))
  const snapSize = Math.max(1, Math.round(Number(body.snap ?? 8)))
  const clamp = (value: number, max: number) => Math.min(max, Math.max(0, Math.round(value / snapSize) * snapSize))
  const rects = [...(fineRectsFor(mapUrl) ?? [])].map((rect) => [rect[0], rect[1], rect[2], rect[3]] as [number, number, number, number])
  const readRect = (value: unknown): [number, number, number, number] => {
    if (!Array.isArray(value) || value.length < 4) throw new HttpError(400, 'rect 必须是 [x,y,w,h]')
    const nums = value.slice(0, 4).map((v) => Number(v))
    const x = nums[0] ?? NaN
    const y = nums[1] ?? NaN
    const w = nums[2] ?? NaN
    const h = nums[3] ?? NaN
    if (![x, y, w, h].every((v) => Number.isFinite(v)) || w <= 0 || h <= 0) throw new HttpError(400, 'rect 的四个值必须有限且 w/h > 0')
    return [clamp(x, width), clamp(y, height), clamp(w, Math.max(0, width - clamp(x, width))), clamp(h, Math.max(0, height - clamp(y, height)))]
  }
  const op = typeof body.op === 'string' ? body.op : ''
  if (op === 'add') {
    rects.push(readRect(body.rect))
  } else if (op === 'delete') {
    const index = Number(body.index)
    if (!Number.isInteger(index) || index < 0 || index >= rects.length) throw new HttpError(400, `index 越界（0..${Math.max(0, rects.length - 1)}）`)
    rects.splice(index, 1)
  } else if (op === 'set' || op === 'nudge') {
    const index = Number(body.index)
    if (!Number.isInteger(index) || index < 0 || index >= rects.length) throw new HttpError(400, `index 越界（0..${Math.max(0, rects.length - 1)}）`)
    if (op === 'set') rects[index] = readRect(body.rect)
    else {
      const dx = Number(body.dx ?? 0)
      const dy = Number(body.dy ?? 0)
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new HttpError(400, 'dx/dy 必须是有限数')
      const [x, y, w, h] = rects[index]!
      rects[index] = [clamp(x + dx, width - w), clamp(y + dy, height - h), w, h]
    }
  } else if (op === 'object-set' || op === 'object-delete') {
    const objectId = typeof body.objectId === 'string' ? body.objectId : ''
    if (objectId === '') throw new HttpError(400, 'objectId 不能为空')
    const objects = readObjectOverride(mapUrl)
    if (op === 'object-delete') {
      if (objects[objectId] === undefined) throw new HttpError(404, `没有对象 ${objectId}`)
      delete objects[objectId]
    } else {
      const raw = body.object
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'object 必须是 {x,y,depthBias?,sort?} 对象')
      const patch = raw as Record<string, unknown>
      const x = clamp(Number(patch.x), width)
      const y = clamp(Number(patch.y), height)
      if (!Number.isFinite(Number(patch.x)) || !Number.isFinite(Number(patch.y))) throw new HttpError(400, 'object.x/y 必须是有限数')
      const previous = (objects[objectId] ?? {}) as Record<string, unknown>
      const sort = typeof patch.sort === 'string' ? patch.sort : previous.sort
      if (sort !== undefined && sort !== 'sortable' && sort !== 'floor' && sort !== 'above') throw new HttpError(400, 'sort 只能是 sortable / floor / above')
      const depthBias = patch.depthBias === undefined ? previous.depthBias : Number(patch.depthBias)
      if (depthBias !== undefined && !Number.isFinite(depthBias)) throw new HttpError(400, 'depthBias 必须是有限数')
      objects[objectId] = { ...previous, ...(sort === undefined ? {} : { sort }), ...(depthBias === undefined ? {} : { depthBias }), x, y }
    }
    if (body.dryRun === true) return { ok: true, dryRun: true, op, count: Object.keys(objects).length, objects }
    return { ok: true, op, count: saveObjectOverride(mapUrl, objects), objects }
  } else {
    throw new HttpError(400, `未知 op ${JSON.stringify(op)}；可用：add / delete / set / nudge / object-set / object-delete`)
  }
  if (body.dryRun === true) {
    return { ok: true, dryRun: true, op, count: rects.length, rects, grid: { snapSource: snapSize, width, height } }
  }
  const count = saveOverride(mapUrl, rects)
  return { ok: true, op, count, rects, grid: { snapSource: snapSize, width, height } }
}

export function buildSnapshot(deps: ApiDeps): SnapshotMessage {
  const world = deps.service.currentWorld()
  if (world === null) {
    throw new HttpError(503, '世界还没建出来。这通常是内容层有错误——见 xcity_content 的输出。')
  }
  const { events: _events, ...slim } = world
  const content = deps.service.content()
  const view = content.view()

  return {
    v: PROTOCOL_VERSION,
    type: 'snapshot',
    seq: world.seq,
    // R542（H37）：成长派生只有 `sim/skills.ts` 一个来源。面板是浏览器侧 JS、不能 import 内核，
    // 所以由快照把每人的「近期手感」搬运过去（`agents[].skills`，additive；老前端忽略未知字段）。
    // routes 不许 import sim（边界禁令），派生由组合根通过 `skillsOf` 注入——这里**只搬运不重算**。
    world: {
      ...slim,
      agents: slim.agents.map((agent) =>
        Object.assign({}, agent, { skills: deps.skillsOf?.(world, agent.id) ?? [] }),
      ),
    },
    // 面板只许 import 协议层、读不到内容库，所以调色板必须在这儿解析好发出去。
    palette: { ...content.colors() },
    // 渲染就绪的"要摆什么"。**这是渲染层的唯一输入**：2D canvas 画它，
    // 将来的 three.js（不管是我们写的还是现成场景）也画它。
    scene: (() => {
      const mapEntry = content.map(world.origin.scene)
      const plan = buildScenePlan(
        world,
        content.colors(),
        content.themeFor(world.origin.scene),
        (id) => content.modelOf(id),
        // 状态 → 动作（R60）：**来自内容库**，渲染器不许自己写死这条映射。
        () => content.actions(),
        // 场景底图（R62）：按场景取——只有声明了底图的场景才有（否则 null，按分区铺色）。
        () => mapEntry,
      )
      // R227：把「nav + 精细碰撞体 + 站点」合成**一套**空间数据，随快照一次下发。
      // 渲染器不再自己 fetch `*-colliders.json`，也不再拿 nav 二次拼——三份数据从此同源。
      //
      // R233：手改覆盖存在时，**完全以覆盖为准**（连美术占位也关掉），
      // 编辑器保存什么就是什么，不再被自动推导"补"回来。
      const override = mapEntry === null || mapEntry.url === null ? null : readOverride(mapEntry.url)
      plan.space = buildSceneSpace({
        nav: world.nav,
        fineRects: override ?? (mapEntry === null || mapEntry.url === null ? null : fineRectsFor(mapEntry.url)),
        stations: world.stations,
        occupancyCells: override === null && mapEntry !== null ? mapEntry.occupancy ?? null : null,
        occupancyRects: override === null && mapEntry !== null ? mapEntry.occupancyRects ?? null : null,
        override: override !== null,
      })
      return plan
    })(),
    runtime: {
      running: deps.runtime.running,
      pending: deps.runtime.pending,
      tickMs: deps.tickMs,
      messageDeliveryTicks: deps.runtime.messageDeliveryTicks,
      diagnostics: { ...deps.runtime.diagnostics },
      // R502：低频计划的计数；没有接就是空对象，前端不必判空。
      ...(deps.plan === undefined ? {} : { plan: deps.plan() }),
      // R517：每轮输入体积的计数；没有接就是空对象，前端不必判空。
      ...(deps.turnCost === undefined ? {} : { turnCost: deps.turnCost() }),
      // R528：意图为空的归因；与 plan/turnCost 同构，没有接就不下发。
      ...(deps.intentStats === undefined ? {} : { intentStats: deps.intentStats() }),
    },
    content: {
      packs: view.packs.map((p) => ({ id: p.id, name: p.name, version: p.version })),
      libraries: [...view.libraries],
    },
    // 流水线目录：id → 中文名（内容，前端读不到内容库，所以在这里解析下发）。
    taskSets: content.entrySummaries('tasks').map((e) => ({ id: e.id, name: e.name })),
  }
}

/** 处理一条世界命令。 */
export function applyCommand(deps: ApiDeps, body: unknown): Record<string, unknown> {
  // 没有世界时必须**立刻**拒绝：命令要等 `step()` 的 ingest 段才生效，
  // 而没有世界就没有下一步——排进队列等于石沉大海，而用户只会看到"点了没反应"。
  if (deps.service.currentWorld() === null) {
    throw new HttpError(503, '世界还没建出来，命令无处可施。这通常是内容层有错误。')
  }
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, '请求体要形如 {"command":{"kind":"pause"}} 的对象。')
  }
  const command = (body as { command?: unknown }).command
  if (command === undefined) {
    throw new HttpError(400, '请求体缺少 `command` 字段。形如 {"command":{"kind":"pause"}}。')
  }
  if (!isWorldCommand(command)) {
    throw new HttpError(
      400,
      `无法识别的命令 ${JSON.stringify(command ?? null)}。可用 kind：${WORLD_COMMAND_KINDS.join(' / ')}。`,
    )
  }
  // 入队而不是立刻执行——见 RuntimePort.enqueue 的说明（命令要经 ingest 段才不破坏确定性）。
  deps.runtime.enqueue(command as WorldCommand)
  return {
    accepted: true,
    command: describeCommand(command as WorldCommand),
    pending: deps.runtime.pending,
  }
}

/** 造 API 路由表。 */
export function apiRoutes(deps: ApiDeps): RouteEntry[] {
  return [
    {
      // 客户端半体（DSH 左侧栏 tab）需要知道小镇桥挂在哪：端口是配置项，
      // 不能写死在客户端里（测试 profile 用 7790，正式环境 7788）。
      method: 'GET',
      pattern: '/api/bridge',
      handler: () => ({ base: deps.bridgeBase ?? null }),
    },
    {
      method: 'GET',
      pattern: '/api/world',
      handler: () => buildSnapshot(deps),
    },
    {
      method: 'POST',
      pattern: '/api/command',
      handler: (request) => applyCommand(deps, request.body),
    },
    {
      method: 'GET',
      pattern: '/api/personas',
      handler: () => ({ personas: deps.personas?.list() ?? [] }),
    },
    {
      method: 'POST',
      pattern: '/api/personas',
      handler: (request) => {
        const body = request.body as Record<string, unknown> | undefined
        if (typeof body?.id !== 'string' || body.id.trim() === '') throw new HttpError(400, 'persona 需要 id')
        const id = body.id.trim()
        const action = typeof body.action === 'string' ? body.action : 'upsert'
        if (action === 'addXp') {
          const amount = Number(body.amount ?? 0)
          if (!Number.isFinite(amount) || amount < 0) throw new HttpError(400, 'amount 必须是非负数')
          const persona = deps.personas?.addXp(id, amount) ?? null
          if (persona === null) throw new HttpError(404, `没有 persona ${id}`)
          return { ok: true, persona }
        }
        if (action === 'linkTask') {
          const taskId = typeof body.taskId === 'string' ? body.taskId : ''
          if (taskId === '') throw new HttpError(400, 'linkTask 需要 taskId')
          const persona = deps.personas?.linkTask(id, taskId) ?? null
          if (persona === null) throw new HttpError(404, `没有 persona ${id}`)
          return { ok: true, persona }
        }
        const persona = deps.personas?.upsert(body) ?? null
        if (persona === null) throw new HttpError(503, 'Persona 存储未启用')
        return { ok: true, persona }
      },
    },
    {
      method: 'GET',
      pattern: '/api/scene',
      handler: () => sceneToolPayload(deps),
    },
    {
      method: 'POST',
      pattern: '/api/scene/command',
      handler: (request) => applySceneToolCommand(deps, (request.body ?? {}) as SceneToolCommand),
    },
    {
      method: 'POST',
      pattern: '/api/space-override',
      handler: (request) => {
        const body = request.body as { mapUrl?: unknown; rects?: unknown } | undefined
        const mapUrl = typeof body?.mapUrl === 'string' ? body.mapUrl : ''
        if (!/^[a-z0-9/_-]+\.png$/i.test(mapUrl)) throw new HttpError(400, 'mapUrl 形如 microverse/scene/office.png')
        const raw = body?.rects
        if (!Array.isArray(raw)) throw new HttpError(400, 'rects 必须是数组')
        const rects: FineRect[] = []
        for (const item of raw) {
          if (!Array.isArray(item) || item.length < 4) throw new HttpError(400, '每条 rect 形如 [x,y,w,h]')
          const x = Number(item[0] ?? NaN)
          const y = Number(item[1] ?? NaN)
          const w = Number(item[2] ?? NaN)
          const h = Number(item[3] ?? NaN)
          if (![x, y, w, h].every((v) => Number.isFinite(v))) throw new HttpError(400, 'rect 必须是有限数')
          if (!(w > 0) || !(h > 0)) throw new HttpError(400, 'rect 的 w/h 必须 > 0')
          rects.push([Math.round(x), Math.round(y), Math.round(w), Math.round(h)])
        }
        const count = saveOverride(mapUrl, rects)
        return { ok: true, count }
      },
    },
    {
      method: 'POST',
      pattern: '/api/activate',
      handler: async (request) => {
        const body = request.body as { sessionId?: unknown } | undefined
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
        if (sessionId === '') throw new HttpError(400, 'activate 需要 {"sessionId":"…"}')
        if (typeof deps.activateSession !== 'function') throw new HttpError(503, '这个宿主不支持会话级世界')
        const world = await deps.activateSession(sessionId)
        return { ok: true, sessionId, worldId: world.id, tick: world.tick, agents: world.agents.length }
      },
    },
    {
      method: 'POST',
      pattern: '/api/deactivate',
      handler: () => {
        deps.deactivateSession?.()
        return { ok: true }
      },
    },
    {
      method: 'GET',
      pattern: '/api/reports',
      handler: () => ({ reports: deps.reports?.() ?? [] }),
    },
    {
      method: 'POST',
      pattern: '/api/team/spawn',
      handler: async (request) => {
        const body = request.body as { name?: unknown; role?: unknown } | undefined
        const name = typeof body?.name === 'string' ? body.name.trim() : ''
        const role = typeof body?.role === 'string' ? body.role.trim() : 'engineer'
        if (typeof deps.spawnMember !== 'function') throw new HttpError(503, '这个宿主不支持官方 spawn')
        return deps.spawnMember({ name, role })
      },
    },
    {
      method: 'POST',
      pattern: '/api/team/task',
      handler: async (request) => {
        const body = request.body
        if (typeof body !== 'object' || body === null || typeof deps.teamTask !== 'function') {
          return { ok: false, error: '任务写入不可用' }
        }
        try {
          return await deps.teamTask(body as Record<string, unknown>)
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    },
    {
      method: 'GET',
      pattern: '/api/team',
      handler: async (request) => {
        const sessionId = request.query.get('session') ?? ''
        if (sessionId === '' || typeof deps.teamRoster !== 'function') return { team: null }
        try {
          return { team: await deps.teamRoster(sessionId) }
        } catch (error) {
          return { team: { available: false, reason: error instanceof Error ? error.message : String(error) } }
        }
      },
    },
    {
      method: 'GET',
      pattern: '/api/history',
      handler: async (request) => {
        const agentId = request.query.get('agent') ?? ''
        if (agentId === '' || typeof deps.history !== 'function') return { ok: false, messages: [] }
        try {
          return await deps.history(agentId)
        } catch (error) {
          return { ok: false, messages: [], error: error instanceof Error ? error.message : String(error) }
        }
      },
    },
    {
      method: 'GET',
      pattern: '/api/team/plan',
      handler: async (request) => {
        const sessionId = request.query.get('session') ?? ''
        if (sessionId === '' || typeof deps.teamPlan !== 'function') return { plan: null }
        try {
          return { plan: await deps.teamPlan(sessionId) }
        } catch {
          return { plan: null }
        }
      },
    },
    {
      method: 'GET',
      pattern: '/api/session',
      handler: async () => {
        if (typeof deps.worldSession !== 'function') {
          return { id: null, teamName: null, title: null }
        }
        return await deps.worldSession()
      },
    },
    {
      // task-68：**世界此刻**的启停状态。与 `/api/world` 的 `runtime` 段不同：
      // 那个是每 2s 一次的快照附属信息；这个是控制面板要按它画按钮的独立读数
      // （面板 5s 轮询一次，不必为了两个布尔值去拉整份快照）。
      method: 'GET',
      pattern: '/api/lifecycle',
      handler: () => lifecycleOf(deps).status(),
    },
    {
      // task-68：真正的启停。**幂等**：已在跑再 start 返回 200 + running:true。
      //
      // 与 `/api/command {kind:'pause'|'resume'}` 的分工：
      // · 这里管 **ticker 起停**（stop = runtime.stop()，同步刷盘，重启后不会自己跑）；
      // · 那里管 **世界暂停**（tick 不动、定时器照转，重启后接着跑）。
      // 两件事语义不同，所以不合并成一个入口。
      method: 'POST',
      pattern: '/api/lifecycle',
      handler: (request) => {
        const lifecycle = lifecycleOf(deps)
        const body = request.body as { action?: unknown } | undefined
        const action = typeof body?.action === 'string' ? body.action : ''
        if (action !== 'start' && action !== 'stop') {
          throw new HttpError(400, '请求体要形如 {"action":"start"} 或 {"action":"stop"}。')
        }
        const result = action === 'start' ? lifecycle.start() : lifecycle.stop()
        if (!result.ok) throw notOwner()
        return result.status
      },
    },
    {
      // task-68：token 用量。**由这一侧的插件自己扫会话日志算**——云端是另一台机器，
      // 面板读不到那边的 `$DSH_HOME/sessions`。
      //
      // 口径与 `tools/measure-tokens.mjs` 一致：优先 provider 真实 usage，
      // 没带的轮次才 chars/4 估算；billable = input + output（cacheRead 单列）。
      method: 'GET',
      pattern: '/api/tokens',
      handler: async (request) => {
        if (typeof deps.tokens !== 'function') {
          throw new HttpError(503, '这个宿主没有接 token 用量（组合根没注入 tokens）。')
        }
        const window = request.query.get('window') ?? '24h'
        if (window !== '24h' && window !== 'all') {
          throw new HttpError(400, 'window 只能是 "24h" 或 "all"，收到 ' + JSON.stringify(window) + '。')
        }
        return await deps.tokens(window)
      },
    },
  ]
}

/** 取启停口；没接就是 503（headless 场景里没有可启停的推进）。 */
function lifecycleOf(deps: ApiDeps): LifecyclePort {
  if (deps.lifecycle === undefined) {
    throw new HttpError(503, '这个宿主没有接启停（组合根没注入 lifecycle）。')
  }
  return deps.lifecycle
}

/**
 * 不是世界的推进者（task-68）。
 *
 * 响应体是**机器可读的错误码**而不是一句中文：面板要按码给不同提示（"别人在跑"要
 * 引导去看是谁，而不是显示"启动失败"）。所以整份 body 用它替换默认的 `{error: 消息}`。
 */
function notOwner(): HttpError {
  return new HttpError(409, '世界正由别的进程推进，本进程不持有它（硬启动会双写存档）。', undefined, {
    error: { code: 'not-owner' },
  })
}
