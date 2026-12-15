/**
 * dsh-xcity-monitor —— host 入口（**只做监控，不跑世界**）。
 *
 * 装配逻辑一句话：读配置 → 等 `webServer` → 挂一个前缀路由 → 全部判断交给 `proxy.ts`。
 *
 * `webServer` 用 `ctx.inject` 而不是写进顶层 `inject`：没有 HTTP 服务（headless profile）时
 * 这个插件就不挂路由，但也不该让 profile 起不来。
 *
 * 路由表（全部在 `routePrefix` 之下，默认 `/xcity-monitor`）：
 * - `GET  /api/health`   —— 自身存活
 * - `GET  /api/targets`  —— 每个目标的探测状态（数组）
 * - `GET  /api/world`    —— 透传上游 `/agent-world/api/world`
 * - `POST /api/command`  —— 透传上游 `/agent-world/api/command`
 * - `GET  /api/lifecycle`—— 透传上游 `/agent-world/api/lifecycle`（引擎是否在跑 / 是否暂停）
 * - `POST /api/lifecycle`—— 透传上游同上（body `{action:'start'|'stop'}`，真启停）
 * - `GET  /api/tokens`   —— 透传上游 `/agent-world/api/tokens?window=24h|all`
 * - `GET  /assets/slowvale-walk.jpg` —— XCity 实景入口卡的固定缩略图（本插件内嵌，只读直出）；
 * - `GET  /assets/slowvale-walk.jpg` —— XCity 入口大卡的固定实景图；
 * - `GET  /vendor/echarts.js` —— 卡71-2：图表运行时的**只读直出**（`lib/echartsVendor.js`），
 *   不经过代理、也不进白名单：它是插件自己的静态资产，不是上游能力。
 *
 * 错误码表见 `proxy.ts` 的 `ERROR`。
 */
import { readFileSync } from 'node:fs'
import type http from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { MonitorConfig, resolveConfig, type MonitorConfig as MonitorConfigInput } from './config.js'
import { createProxy, fail, ERROR, type ProxyRequest, type ProxyResult } from './proxy.js'

export { MonitorConfig }
export const name = 'xcity-monitor'

/** 请求体上限。命令很小，超过这个尺寸的多半是打错了端点。 */
const MAX_BODY_BYTES = 64 * 1024

/**
 * 卡71-2：图表运行时（ECharts）的静态路径，挂在路由前缀之下。
 *
 * 为什么不用代理：vendor 是本包自己的 `lib/` 产物（build-assets 从
 * `src/client/echartsVendor.js` 同步），和上游没有关系。走代理等于给白名单开一个
 * 「转发任意静态文件」的口子，而这里只需要直出**一个**固定文件。
 */
const VENDOR_PATH = '/vendor/echarts.js'
const GAME_IMAGE_PATH = '/assets/slowvale-walk.jpg'

let gameImage: Buffer | null = null

function readGameImage(): Buffer {
  if (gameImage === null) gameImage = readFileSync(new URL('./slowvale-walk.jpg', import.meta.url))
  return gameImage
}

/** vendor 的内容只随构建变，进程里读一次就够（1MB，不必每个请求都读盘）。 */
let vendorScript: Buffer | null = null

function readVendorScript(): Buffer {
  if (vendorScript === null) vendorScript = readFileSync(new URL('./echartsVendor.js', import.meta.url))
  return vendorScript
}

/** webServer 服务的窄视图（只声明用到的东西）。 */
interface WebServerLike {
  register(spec: {
    kind: 'exact' | 'prefix'
    path: string
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
    /**
     * R594：0.2.3 起宿主对未声明 auth 的路由默认 required（实测全部 401）。
     * 监控页是本地面板，保持旧行为：anonymous。
     */
    auth?: 'anonymous' | 'required' | 'deny'
  }): () => void
  /** 不同版本把监听端口挂在不同位置，见 {@link resolveLocalBase}。 */
  port?: number
  server?: { address?: () => unknown }
  httpServer?: { address?: () => unknown }
}

/** 日志器（只用到两档；插件不该因为日志接口不同而加载失败）。 */
interface Logger {
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
}

/** 传输层自己产生的错误（与上游无关）：读体超限 / 坏 JSON。 */
class BadRequest extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}

export function apply(ctx: Context, config: Partial<MonitorConfigInput> = {}): void {
  const resolved = resolveConfig(config)
  const logger = ctx.logger('xcity-monitor') as unknown as Logger

  // 坏目标不阻断加载：全丢掉也要让面板能开、能把"为什么没东西"说清楚。
  for (const issue of resolved.issues) logger.warn(`配置：${issue}`)
  if (resolved.targets.length === 0) {
    logger.warn('没有可用的 targets：面板能打开，但没有可监控的目标（在 cordis.patch.yml 的 targets 里加一个）。')
  }

  // 卡66-2：一个前缀座位，四条路由全在它下面。
  ctx.inject(['webServer'], (host) => {
    const webServer = (host as unknown as { webServer?: WebServerLike }).webServer
    if (webServer === undefined || typeof webServer.register !== 'function') return

    const proxy = createProxy({
      config: resolved,
      fetchImpl: (url, init) => fetch(url, init),
      localBaseUrl: () => resolveLocalBase(webServer),
    })

    const handler = createHttpHandler(resolved.routePrefix, proxy, logger)
    const dispose = webServer.register({ kind: 'prefix', path: resolved.routePrefix, handler, auth: 'anonymous' })
    host.effect(() => dispose, 'xcity-monitor: http routes')

    logger.info(
      `监控代理挂在 ${resolved.routePrefix}/（目标：${resolved.targets.map((row) => row.id).join('、') || '无'}）· ` +
        'GET /api/health · GET /api/targets · GET /api/world · POST /api/command · ' +
        'GET/POST /api/lifecycle · GET /api/tokens · ' +
        `GET ${resolved.routePrefix}${VENDOR_PATH}`,
    )
  })
}

/**
 * 卡66-3：同源地址 `http://127.0.0.1:<port>`。
 *
 * 为什么容忍两种形状：宿主版本不同，端口可能在 `webServer.port` 上，也可能只在
 * 底层 server 的 `address()` 里。两处都没有就返回 null —— 由调用方报 `target-config`，
 * **不猜端口**（猜错会把请求打到别人的服务上）。
 */
function resolveLocalBase(webServer: WebServerLike): string | null {
  if (typeof webServer.port === 'number' && webServer.port > 0) return baseOf(webServer.port)
  for (const holder of [webServer.server, webServer.httpServer]) {
    const address = holder?.address?.()
    if (typeof address === 'object' && address !== null && 'port' in address) {
      const port = (address as { port?: unknown }).port
      if (typeof port === 'number' && port > 0) return baseOf(port)
    }
  }
  return null
}

function baseOf(port: number): string {
  return `http://127.0.0.1:${port}`
}

/**
 * 造宿主 `webServer.register` 要的处理器。
 *
 * 这一层只做"解析请求 → 调代理 → 序列化响应 → 异常翻状态码"，**任何业务判断都不在这里**
 * （那会在 `proxy.ts` 里，且被单测覆盖）。
 */
function createHttpHandler(
  prefix: string,
  proxy: { handle(request: ProxyRequest): Promise<ProxyResult> },
  logger: Logger,
): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> {
  const normalized = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix

  return async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      // 前缀按**整段**匹配：`/xcity-monitor-x` 不该落进这里。
      if (url.pathname !== normalized && !url.pathname.startsWith(`${normalized}/`)) {
        sendJson(res, 404, fail(ERROR.routeNotFound))
        return
      }
      const method = (req.method ?? 'GET').toUpperCase()
      // 卡71-2：vendor 直出放在代理之前——它不是上游能力，不进 proxy 的白名单。
      if (method === 'GET' && url.pathname === `${normalized}${GAME_IMAGE_PATH}`) {
        const image = readGameImage()
        res.statusCode = 200
        res.setHeader('content-type', 'image/jpeg')
        res.setHeader('content-length', image.length)
        res.setHeader('cache-control', 'public, max-age=86400, immutable')
        res.end(image)
        return
      }
      if (method === 'GET' && url.pathname === `${normalized}${VENDOR_PATH}`) {
        sendScript(res, readVendorScript())
        return
      }
      const request: ProxyRequest = {
        method,
        pathname: url.pathname.slice(normalized.length) || '/',
        query: url.searchParams,
        body: method === 'POST' ? await readJsonBody(req) : undefined,
        ...(typeof req.headers.host === 'string' ? { host: req.headers.host } : {}),
      }
      const result = await proxy.handle(request)
      sendJson(res, result.status, result.body)
    } catch (error) {
      if (res.headersSent) {
        res.end()
        return
      }
      if (error instanceof BadRequest) {
        sendJson(res, error.status, fail(error.code))
        return
      }
      // 走到这里说明是宿主/代码层面的意外：日志留下**方法+路径**，不带任何头发出去。
      logger.warn(`HTTP ${req.method ?? '?'} ${req.url ?? '?'} 出错：${error instanceof Error ? error.message : String(error)}`)
      sendJson(res, 500, fail(ERROR.internalError))
    }
  }
}

/** 读并解析 JSON 体。空体返回 undefined；超限 / 坏 JSON 抛 {@link BadRequest}。 */
async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    size += buf.length
    if (size > MAX_BODY_BYTES) throw new BadRequest(413, ERROR.bodyTooLarge)
    chunks.push(buf)
  }
  if (size === 0) return undefined
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new BadRequest(400, ERROR.bodyNotJson)
  }
}

/**
 * 卡71-2：写一个 JS 响应（vendor）。
 *
 * 禁缓存与 cove 的静态路由同口径：升级后不该继续跑上一版 vendor，
 * 而它只在观测页第一次打开时拉一次，重复下载的代价可以接受。
 */
function sendScript(res: http.ServerResponse, body: Buffer): void {
  res.writeHead(200, {
    'Content-Type': 'text/javascript; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

/** 写一个 JSON 响应。禁缓存：监控数据被浏览器缓存下来会表现为"面板不动了"。 */
function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}
