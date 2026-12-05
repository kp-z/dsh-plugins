/**
 * 监控插件的代理内核。
 *
 * ## 为什么是一个"纯函数 + 注入 fetch"的模块
 *
 * 这一层不认识 `http.IncomingMessage`，只认得 `{method, pathname, query, body, host}`。
 * 好处有两个：测试不需要起服务器、也不需要联网（打桩 fetch 即可）；
 * 传输细节（读 body、写头）全留在 `index.ts`，业务判断只有这一份。
 *
 * ## 代理纪律（这是本插件唯一的权限面）
 *
 * - **白名单**：只开放 `GET /api/health`、`GET /api/targets`、`GET /api/world`、`POST /api/command`、
 *   `GET /api/lifecycle`、`POST /api/lifecycle`、`GET /api/tokens`。其它一律 404 —— 监控插件不该有别的能力。
 * - 上游只转发这五条：`/agent-world/api/world`、`/agent-world/api/command`、
 *   `/agent-world/api/lifecycle`（GET 读状态 / POST 起停）、`/agent-world/api/tokens`。
 * - token 只从 `process.env[tokenEnv]` 读，塞进 `Authorization: Bearer` 头发给上游；
 *   **不落日志、不回浏览器**（返回体里永远没有它）。
 * - 失败只用 code 表达（`target-timeout` 等），前端按 code 渲染，不解析文案。
 */
import type { ResolvedConfig, TargetConfig } from './config.js'

/** 上游固定挂载点：与 dsh-xcity 的 `routePrefix` 默认值一致（`/agent-world`）。 */
const UPSTREAM = {
  world: '/agent-world/api/world',
  command: '/agent-world/api/command',
  lifecycle: '/agent-world/api/lifecycle',
  tokens: '/agent-world/api/tokens',
} as const

/**
 * 错误码表。**这是对前端的契约**，不要在别处另写一份字符串。
 *
 * | code | HTTP | 含义 |
 * | --- | --- | --- |
 * | `route-not-found` | 404 | 不在白名单里的端点 |
 * | `target-unknown` | 404 | `target` 参数缺省或不在配置里 |
 * | `target-token-missing` | 503 | 配了 `tokenEnv` 但环境变量为空 |
 * | `target-timeout` | 504 | 上游超过 `timeoutMs` 没回应 |
 * | `target-unreachable` | 502 | 连不上上游（DNS / 拒绝连接 / 连接被中断） |
 * | `target-bad-response` | 502 | 上游回的不是 JSON |
 * | `target-config` | 500 | 本机配置不足（local 目标拿不到宿主端口等） |
 * | `target-http-<status>` | 200 | 探测时上游回了非 2xx（只在 `/api/targets` 里出现） |
 * | `body-too-large` | 413 | 请求体超过 64KB |
 * | `body-not-json` | 400 | 请求体不是合法 JSON |
 * | `internal-error` | 500 | 传输层自己抛了意外异常（原始信息只进日志） |
 */
export const ERROR = {
  routeNotFound: 'route-not-found',
  targetUnknown: 'target-unknown',
  tokenMissing: 'target-token-missing',
  timeout: 'target-timeout',
  unreachable: 'target-unreachable',
  badResponse: 'target-bad-response',
  config: 'target-config',
  /** 探测时上游非 2xx 的码前缀（后面拼具体状态码）。 */
  httpPrefix: 'target-http-',
  bodyTooLarge: 'body-too-large',
  bodyNotJson: 'body-not-json',
  internalError: 'internal-error',
} as const

/** 一个目标的探测结果（`GET /api/targets` 的元素）。 */
export interface ProbeStatus {
  id: string
  name: string
  kind: TargetConfig['kind']
  /** 配置里的目标地址（空串 = 同源）；前端据此把相对前端路径拼成绝对地址。 */
  baseUrl: string
  ok: boolean
  latencyMs: number
  /** 上游快照里的协议版本（dsh-xcity 的 `PROTOCOL_VERSION`）；探测失败时为 null。 */
  protocol: string | null
  /** 本次探测完成时刻（ISO 8601）。 */
  lastAt: string
  /** 失败时的错误码；成功时**没有这个字段**（不是空串）。 */
  error?: string
}

/** 传输层递进来的一次请求（已剥掉路由前缀）。 */
export interface ProxyRequest {
  method: string
  pathname: string
  query: URLSearchParams
  body: unknown
  /** 浏览器打的 Host（`127.0.0.1:49970`）。只用于 local 目标的同源兜底，见 {@link baseFor}。 */
  host?: string
}

/** 代理的产出：状态码 + 要序列化成 JSON 的体。 */
export interface ProxyResult {
  status: number
  body: unknown
}

/** 上游响应里我们真正用到的那两个能力（测试的假响应也能满足）。 */
export interface FetchResponseLike {
  status: number
  text(): Promise<string>
}

/** 注入的 fetch 形状：比全局 fetch 窄，避免把 DOM 类型拖进来。 */
export type FetchImpl = (
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body?: string
    signal?: AbortSignal
  },
) => Promise<FetchResponseLike>

export interface ProxyDeps {
  config: ResolvedConfig
  fetchImpl: FetchImpl
  /** 同源地址（`http://127.0.0.1:<port>`）；宿主没暴露端口时返回 null。 */
  localBaseUrl: () => string | null
  /** 时钟（测试注入，用来断言 lastAt）。 */
  now?: () => Date
}

export interface Proxy {
  handle(request: ProxyRequest): Promise<ProxyResult>
  /** 探一遍所有目标（`GET /api/targets` 用它）。 */
  probe(request: ProxyRequest): Promise<ProbeStatus[]>
}

/** 超时哨兵：与"连不上"区分开（两者要回不同的状态码）。 */
class UpstreamTimeout extends Error {}

/**
 * 建代理。
 *
 * @param deps - 配置 + 注入的能力（fetch、同源地址、时钟）。
 */
export function createProxy(deps: ProxyDeps): Proxy {
  const { config } = deps
  const now = deps.now ?? ((): Date => new Date())
  const byId = new Map(config.targets.map((target) => [target.id, target]))

  /** 卡66-2/3：白名单 = **唯一的**能力面。表的顺序就是 404 里报给前端的顺序。 */
  const allow = [
    'GET /api/health',
    'GET /api/targets',
    'GET /api/world',
    'POST /api/command',
    'GET /api/lifecycle',
    'POST /api/lifecycle',
    'GET /api/tokens',
  ] as const

  const handle = async (request: ProxyRequest): Promise<ProxyResult> => {
    const { method, pathname } = request

    if (method === 'GET' && pathname === '/api/health') {
      return {
        status: 200,
        body: { ok: true, plugin: 'dsh-xcity-monitor', targets: config.targets.length, at: now().toISOString() },
      }
    }

    if (method === 'GET' && pathname === '/api/targets') {
      return { status: 200, body: await probe(request) }
    }

    if (method === 'GET' && pathname === '/api/world') {
      const target = pick(request)
      if ('error' in target) return target.error
      return await call(target.value, request, 'GET', UPSTREAM.world, undefined)
    }

    if (method === 'POST' && pathname === '/api/command') {
      const target = pick(request)
      if ('error' in target) return target.error
      // 原样转发请求体：命令的形状是上游的契约，这里做任何改写都会与 xcity 漂移。
      return await call(target.value, request, 'POST', UPSTREAM.command, request.body)
    }

    // 卡69-1：真正的启停（lifecycle）。和 command 分开：command 是“对世界说话”，
    // lifecycle 是“把引擎开起来 / 停下来”，语义与失败面都不同，混用会互相污染。
    if ((method === 'GET' || method === 'POST') && pathname === '/api/lifecycle') {
      const target = pick(request)
      if ('error' in target) return target.error
      const body = method === 'POST' ? request.body : undefined
      const result = await call(target.value, request, method, UPSTREAM.lifecycle, body)
      // R558：上游只报「相对前端路径」（它不知道别人从哪个地址访问它），这里用**本进程**
      // 解析出来的目标地址把它拼成绝对地址再交给浏览器。浏览器不参与拼地址——
      // 浏览器地址栏里是监控的地址，不是运行插件的地址。
      return { status: result.status, body: absolutizeFrontend(result.body, target.value, request) }
    }

    // 卡69-2：token 消耗（上游扫日志算出来的）。`window` 是上游的契约，原样带过去；
    // 只转发这一个参数——请求里的 `target` 不能跟着漏到上游去。
    if (method === 'GET' && pathname === '/api/tokens') {
      const target = pick(request)
      if ('error' in target) return target.error
      const span = request.query.get('window')
      const upstreamPath =
        span === null ? UPSTREAM.tokens : UPSTREAM.tokens + '?window=' + encodeURIComponent(span)
      return await call(target.value, request, 'GET', upstreamPath, undefined)
    }

    return {
      status: 404,
      body: { error: { code: ERROR.routeNotFound, allow: [...allow] } },
    }
  }

  /** 卡66-3：从 `?target=` 取目标；缺省或未知都按 404（附上可用的 id，省一次猜）。 */
  const pick = (request: ProxyRequest): { value: TargetConfig } | { error: ProxyResult } => {
    const id = request.query.get('target')
    const target = id === null ? undefined : byId.get(id)
    if (target === undefined) {
      return {
        error: {
          status: 404,
          body: { error: { code: ERROR.targetUnknown, targets: config.targets.map((row) => row.id) } },
        },
      }
    }
    return { value: target }
  }

  const probe = async (request: ProxyRequest): Promise<ProbeStatus[]> =>
    await Promise.all(config.targets.map((target) => probeOne(target, request)))

  const probeOne = async (target: TargetConfig, request: ProxyRequest): Promise<ProbeStatus> => {
    const startedAt = Date.now()
    // R558：把 baseUrl 一起给前端，客户端才能把「相对前端路径」拼成能打开的绝对地址
    // （云端目标走隧道，前端自己不知道这个地址）。baseUrl 为空 = 同源，客户端用 location.origin。
    const base = { id: target.id, name: target.name, kind: target.kind, baseUrl: target.baseUrl, protocol: null, lastAt: '' }
    const done = (patch: Partial<ProbeStatus> & { ok: boolean }): ProbeStatus => ({
      ...base,
      latencyMs: Date.now() - startedAt,
      lastAt: now().toISOString(),
      ...patch,
    })

    const baseUrl = baseFor(target, request)
    if (baseUrl === null) return done({ ok: false, error: ERROR.config })
    const token = tokenFor(target)
    if (token === null) return done({ ok: false, error: ERROR.tokenMissing })

    try {
      const response = await callUpstream(target, baseUrl, token, 'GET', UPSTREAM.world, undefined)
      const parsed = parseJson(await response.text())
      if (parsed === undefined) return done({ ok: false, error: ERROR.badResponse })
      if (response.status < 200 || response.status >= 300) {
        return done({ ok: false, error: `${ERROR.httpPrefix}${response.status}` })
      }
      const protocol = readProtocol(parsed)
      if (protocol === null) return done({ ok: false, error: ERROR.badResponse })
      return done({ ok: true, protocol })
    } catch (error) {
      return done({ ok: false, error: errorCode(error) })
    }
  }

  /** 卡66-2：透传 —— 状态码与 JSON 体都按上游原样回（监控插件不做业务解释）。 */
  /**
   * 把 lifecycle 里的相对前端路径拼成绝对地址（R558）。
   *
   * 只在 GET 的 2xx、有 `frontendPath` 且没有绝对 `frontendUrl` 时动手；拼不出来就原样返回
   * （前端会退回 "没有前端" 的置灰态，而不是拿到一个半截地址）。
   */
  const absolutizeFrontend = (
    body: ProxyResult['body'],
    target: TargetConfig,
    request: ProxyRequest,
  ): ProxyResult['body'] => {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return body
    const record = body as Record<string, unknown>
    if (typeof record.frontendUrl === 'string' && record.frontendUrl !== '') return body
    const path = record.frontendPath
    if (typeof path !== 'string' || path === '') return body
    const baseUrl = baseFor(target, request)
    if (baseUrl === null) return body
    try {
      return { ...record, frontendUrl: new URL(path, baseUrl).toString() }
    } catch (error) {
      return body
    }
  }

  const call = async (
    target: TargetConfig,
    request: ProxyRequest,
    method: string,
    upstreamPath: string,
    body: unknown,
  ): Promise<ProxyResult> => {
    const baseUrl = baseFor(target, request)
    if (baseUrl === null) return { status: 500, body: fail(ERROR.config) }
    const token = tokenFor(target)
    if (token === null) return { status: 503, body: fail(ERROR.tokenMissing) }

    try {
      const response = await callUpstream(target, baseUrl, token, method, upstreamPath, body)
      const parsed = parseJson(await response.text())
      if (parsed === undefined) return { status: 502, body: fail(ERROR.badResponse) }
      return { status: response.status, body: parsed }
    } catch (error) {
      const code = errorCode(error)
      return { status: code === ERROR.timeout ? 504 : 502, body: fail(code) }
    }
  }

  /**
   * 一次上游请求 + 超时。
   *
   * 超时用 `Promise.race` 而不是只靠 `AbortSignal`：注入的 fetch 可能不理会 signal，
   * 只靠 signal 的话那种实现会让请求永远挂着（"超时"变成"卡死"）。
   */
  const callUpstream = async (
    target: TargetConfig,
    baseUrl: string,
    token: string,
    method: string,
    upstreamPath: string,
    body: unknown,
  ): Promise<FetchResponseLike> => {
    const headers: Record<string, string> = { accept: 'application/json' }
    const init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal } = {
      method,
      headers,
    }
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    if (token !== '') headers['authorization'] = `Bearer ${token}`

    const controller = new AbortController()
    init.signal = controller.signal
    let timer: ReturnType<typeof setTimeout> | undefined
    const guard = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new UpstreamTimeout())
      }, target.timeoutMs)
    })
    try {
      return await Promise.race([deps.fetchImpl(baseUrl + upstreamPath, init), guard])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /**
   * 上游根地址。三条路，按"越确定越靠前"排：
   *
   * 1. 目标自己配了 `baseUrl`（remote 必填；local 配了就是"本机另一个 dsh"）；
   * 2. 同进程：宿主 webServer 暴露的端口 → `http://127.0.0.1:<port>`；
   * 3. 浏览器打的 Host（**仅 loopback**）——同源请求本来就带着它，
   *    比"翻宿主对象找端口"更靠得住；非 loopback 一律不认（不能让一个伪造的 Host
   *    把代理指到别的机器上去）。
   *
   * 三条都不成立 = 配置不足，调用方回 `target-config`。
   */
  const baseFor = (target: TargetConfig, request: ProxyRequest): string | null => {
    if (target.baseUrl !== '') return target.baseUrl
    const local = deps.localBaseUrl()
    if (local !== null) return local
    if (request.host !== undefined && isLoopbackHost(request.host)) return `http://${request.host}`
    return null
  }

  return { handle, probe }
}

/** 错误体：`{ error: { code } }`，全插件只有这一种失败形状。 */
export function fail(code: string): { error: { code: string } } {
  return { error: { code } }
}

/**
 * token 读取。
 *
 * 返回 `''` = 这个目标不需要鉴权；返回 `null` = **配了却拿不到**（不能默默不带头发出去，
 * 那会变成一次"看起来失败但其实是未授权"的调用，排起来很难）。
 */
function tokenFor(target: TargetConfig): string | null {
  if (target.tokenEnv === '') return ''
  const value = process.env[target.tokenEnv]
  if (value === undefined || value.trim() === '') return null
  return value.trim()
}

/** 把异常翻成错误码：只有"我们自己的超时"算超时，其它一律按连不上报。 */
function errorCode(error: unknown): string {
  return error instanceof UpstreamTimeout ? ERROR.timeout : ERROR.unreachable
}

/** 解析 JSON；不是 JSON 返回 undefined（不抛，调用方决定怎么报）。 */
function parseJson(text: string): unknown {
  if (text.trim() === '') return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

/**
 * 从上游快照里读协议版本。
 *
 * dsh-xcity 的 `GET /agent-world/api/world` 顶层就有 `v`（`PROTOCOL_VERSION`）。
 * 读不到就是"回了个 JSON 但不是 xcity 的快照"——按坏响应处理，而不是假装连上了。
 */
function readProtocol(parsed: unknown): string | null {
  if (typeof parsed !== 'object' || parsed === null) return null
  const v = (parsed as { v?: unknown }).v
  if (typeof v === 'string' && v !== '') return v
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return null
}

/** Host 是否指向本机。只认 loopback：别的主机名一律不拿来当同源地址。 */
function isLoopbackHost(host: string): boolean {
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : (host.split(':')[0] ?? '')
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1'
}
