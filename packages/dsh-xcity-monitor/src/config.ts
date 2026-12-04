/**
 * 监控插件配置。
 *
 * 本仓库的两条约定（见 docs/DEVELOPMENT.md §2）：
 * 1. Loader 传进来的 config 是 patch 里的**原始值**，schema 的 default 不会自动填，
 *    所以 `apply` 一律走 `resolveConfig()` 用 `??` 兜底；
 * 2. schemastery 没有 `z.infer`，类型用全局命名空间 `Schemastery.TypeT`。
 *
 * 设计取舍：**token 只写环境变量名，不写 token 本身**。
 * 配置会进日志、进面板、进 cordis.patch.yml（会提交进仓库），
 * 把 token 放进配置就等于把它公开。
 */
import z from '@deepseek-ai/schemastery'

/** 上游单次请求的默认超时（ms）。8s 是"云主机冷启动 + 一次快照序列化"的量级。 */
export const DEFAULT_TIMEOUT_MS = 8000

/** 默认路由前缀。整个插件只占宿主一个前缀座位，所以与别的插件不可能撞。 */
export const DEFAULT_ROUTE_PREFIX = '/xcity-monitor'

/** 一个被监控的 xcity 运行插件（卡66-1）。 */
export interface TargetConfig {
  /** 前端切换目标用的键，必须唯一。 */
  id: string
  /** 显示名；留空则用 id。 */
  name: string
  /**
   * `local` = 同进程的 dsh-xcity（同源，走宿主自己的 loopback）；
   * `remote` = 另一台机器上的 dsh + dsh-xcity。
   */
  kind: 'local' | 'remote'
  /**
   * 上游根地址，形如 `http://127.0.0.1:7788`（不带结尾斜杠）。
   * **local 可留空**：留空表示"同进程"，用宿主 webServer 的 `127.0.0.1:<port>` 拼；
   * local 也可以显式给地址——那就是"本机上另起的那个 dsh"。
   */
  baseUrl: string
  /** token 所在的环境变量名；空串 = 不带鉴权头（同源本地通常不需要）。 */
  tokenEnv: string
  /** 单次上游请求超时（ms）。默认 {@link DEFAULT_TIMEOUT_MS}。 */
  timeoutMs: number
}

/**
 * 解析后的配置形状。
 *
 * 为什么要**显式**写下它（而不是只用 `Schemastery.TypeT` 推）：`z.array(z.object(...))`
 * 的源码类型是 schemastery 内部的 `Dict`（来自 `@deepseek-ai/cosmokit`），
 * 导出的 schema 需要生成 .d.ts 时编译器无法用可移植的名字引用它（TS2742）。
 * 显式标注反而多一层保险：schema 的字段与这里不一致会**编译报错**。
 */
export interface MonitorConfigShape {
  routePrefix: string
  targets: TargetConfig[]
}

/** 卡66-1：`targets` 是唯一可配的东西——id/name/kind/baseUrl/tokenEnv/timeoutMs。 */
export const MonitorConfig: Schemastery<MonitorConfigShape, MonitorConfigShape> = z.object({
  /** 面板与 API 的前缀；改它要同时确认与其它插件不冲突。 */
  routePrefix: z.string().default(DEFAULT_ROUTE_PREFIX),

  /** 被监控的目标。空数组合法：面板能开，只是没有可看的东西。 */
  targets: z
    .array(
      z.object({
        id: z.string().default(''),
        name: z.string().default(''),
        kind: z.union([z.const('local'), z.const('remote')]).default('local'),
        baseUrl: z.string().default(''),
        tokenEnv: z.string().default(''),
        timeoutMs: z.number().default(DEFAULT_TIMEOUT_MS),
      }),
    )
    .default([]),
})

export type MonitorConfig = Schemastery.TypeT<typeof MonitorConfig>

/** 规范化后的配置。 */
export interface ResolvedConfig {
  routePrefix: string
  targets: TargetConfig[]
  /**
   * 配置里被丢掉的东西及原因（空 id / 重复 id / remote 缺 baseUrl / baseUrl 不是 http(s)）。
   *
   * 为什么不直接抛：插件加载失败会让**整个 dsh 起不来**，
   * 那个代价远大于"少监控一个目标"。这里丢掉坏目标、把原因交给组合根记日志。
   */
  issues: string[]
}

/** 把 patch 里的原始值补全成完整配置。 */
export function resolveConfig(config: Partial<MonitorConfig> = {}): ResolvedConfig {
  const issues: string[] = []
  const targets: TargetConfig[] = []
  const seen = new Set<string>()

  for (const raw of config.targets ?? []) {
    const id = (raw.id ?? '').trim()
    if (id === '') {
      issues.push('目标缺少 id，已跳过（id 是前端切换目标用的键，不能自动生成）')
      continue
    }
    if (seen.has(id)) {
      issues.push(`目标 id 重复：${id}（只保留第一个）`)
      continue
    }
    const kind: TargetConfig['kind'] = raw.kind === 'remote' ? 'remote' : 'local'
    const baseUrl = (raw.baseUrl ?? '').trim().replace(/\/+$/, '')
    if (kind === 'remote' && baseUrl === '') {
      issues.push(`目标 ${id} 是 remote 但没配 baseUrl，已跳过（远端必须有地址）`)
      continue
    }
    if (baseUrl !== '' && !isHttpUrl(baseUrl)) {
      issues.push(`目标 ${id} 的 baseUrl 不是 http(s) 地址，已跳过：${baseUrl}`)
      continue
    }
    targets.push({
      id,
      name: (raw.name ?? '').trim() || id,
      kind,
      baseUrl,
      tokenEnv: (raw.tokenEnv ?? '').trim(),
      timeoutMs: positiveMs(raw.timeoutMs, DEFAULT_TIMEOUT_MS),
    })
    seen.add(id)
  }

  return {
    routePrefix: normalizePrefix(config.routePrefix ?? DEFAULT_ROUTE_PREFIX),
    targets,
    issues,
  }
}

/** 路由前缀规范化：必须有前导 `/`，且不能以 `/` 结尾（拼路径时不会出现 `//`）。 */
function normalizePrefix(prefix: string): string {
  let p = prefix.trim()
  if (p === '') return DEFAULT_ROUTE_PREFIX
  if (!p.startsWith('/')) p = `/${p}`
  while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1)
  return p
}

/** 超时必须是一个正数；否则退回默认（0 / 负数 / NaN 会让请求立刻超时或永远不超时）。 */
function positiveMs(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

/** 只认 http(s)：别的协议 fetch 也做不了，早点在配置期说清楚。 */
function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}
