/**
 * HTTP 传输层出口（BACKLOG M3-3 / M3-5）。
 *
 * 把 API 路由与静态面板路由合成一个处理器，交给宿主 `webServer.register`。
 * **全部收在一个前缀下**（默认 `/agent-world`），所以只占一个路由座位，
 * 与其它插件不可能撞——而 `webServer.register` 撞了是会抛的。
 */
import type http from 'node:http'
import { createHttpHandler } from './router.js'
import type { RouteEntry } from './router.js'
import { apiRoutes } from './api.js'
import type { ApiDeps } from './api.js'

// 端口类型从这一个入口转出去：组合根（src/index.ts）只认 routes/index.js，
// 不必知道它们定义在 api.ts 里——换文件不动接线。
export type {
  ApiDeps,
  LifecyclePort,
  LifecycleResult,
  LifecycleStatus,
  TokenUsageSnapshot,
  TokenWindow,
} from './api.js'
import { createDialogueChannel, dialogueRoutes } from './dialogue.js'
import type { DialogueChannel } from './dialogue.js'
import type { DialoguePort } from './dialogue.js'
import { eventsRoutes } from './events.js'
import { HttpError } from './router.js'

import type { EventSourcePort } from '../protocol/index.js'

/**
 * 前端静态服务的端口（task-72）。
 *
 * 只有 `serve`：`ready`（前端在不在）由组合根自己读——它要用这个判断决定
 * `frontendPath` 给地址还是给 null，传输层不需要知道。
 */
export interface StaticAssetsPort {
  serve(rest: string, res: http.ServerResponse): Promise<'served' | 'missing' | 'forbidden'>
}

/** 内置前端的挂载点（task-72）：页面在 `/web/`，资源与 vendor 都在它下面。 */
const WEB_PREFIX = '/web'

/** 建传输层需要的依赖。 */
export interface HttpDeps extends ApiDeps {
  /** 事件来源（SSE 从它订阅）。 */
  source: EventSourcePort
  /**
   * 对话端口（M6-3）。**可选**：没有它时 `/api/say` 仍会登记对话，
   * 但会以 SSE `phase:'failed'` + 原因收场（headless profile 的真实路径）。
   *
   * 类型是 `routes` 本地声明的形状，所以传进来的可以是
   * `toDialoguePort(bridge)`（`src/index.ts` 负责接），而 `routes` 不必认识 `bridge`。
   */
  dialogue?: DialoguePort
  /** 覆盖"已唤醒角色"上限；不传则读 `service.config.maxLiveSessions`。 */
  maxLiveSessions?: number
  /** 等模型回复的超时（ms）；测试调短用。 */
  replyTimeoutMs?: number
  /** R340：把建好的对话通道交出去，供主会话事件注入。 */
  onDialogueChannel?: (channel: DialogueChannel) => void
  /** SSE 心跳间隔（ms）。默认 15 秒；测试会调短。 */
  heartbeatMs?: number
  /**
   * task-72：内置前端的静态服务口。实现是 `src/assets/static.ts`，由组合根建好注入——
   * routes 按边界规则**不 import 实现模块**（与 `usage` 同一种待遇），所以端口形状
   * 在这里本地声明。不注入时不挂 `/web/*`（headless 场景没有前端可服务）。
   */
  staticAssets?: StaticAssetsPort
}

/**
 * `/api/` 命名空间的兜底路由。
 *
 * 为什么需要它：没有它，`/api/wrld` 这种打错的端点得到的是路由层的
 * "没有匹配的路由"——那句话对排查毫无帮助（用户明明是在调 API）。
 * 兜底路由给出的是**已注册的 API 列表**，这才是能照做的信息。
 *
 * 停在 `/api/*` 这一段：`/web/*` 是静态资源，不归它管。
 */
function apiCatchAll(): RouteEntry[] {
  // R163：**这份清单必须与 `api.ts` 的路由表同步**。原先漏了 `/api/session`，
  // 于是打它得到一个 404，报错里还"权威地"说自己只注册了四条 —— 我就是照着这条报错
  // 判定"端点根本没实现"的，白查了一轮（真相是宿主没重启）。
  // **会误导人的报错比没有报错更贵**：它让人停止怀疑真正的原因。
  const list =
    'GET /api/world（快照）· POST /api/command（命令）· GET /api/lifecycle（启停状态）· POST /api/lifecycle（启动/停止）· GET /api/tokens（token 用量）· POST /api/say（搭话）· GET /api/events（事件流）· GET /api/scene（AI 场景资源）· POST /api/scene/command（AI 场景编辑）· GET /api/session（会话名）· POST /api/activate（切换会话世界）· POST /api/deactivate（收起会话世界）'
  const missing = (method: string): RouteEntry => ({
    method,
    pattern: '/api/*',
    handler: () => {
      throw new HttpError(404, `没有这个 API 端点。已注册：${list}`)
    },
  })
  return [missing('GET'), missing('POST')]
}

/**
 * 内置前端的静态路由（task-72）。
 *
 * `/web/*` 一条就够：`vendor/` 是 `lib/vendor` 的第二个挂载点，由 assets 层按段判断，
 * 传输层不必知道有几棵树。这里只做三件事：补斜杠、把路径交出去、把结局翻成状态码。
 *
 * 顺序上放在 `/api/*` 兜底之后也没关系——两段互不重叠（`/web/api/*` 在 router 的
 * 前缀解析处已经改写成 `/api/*`，根本不会走到这里）。
 */
function staticRoutes(deps: HttpDeps): RouteEntry[] {
  const assets = deps.staticAssets
  if (assets === undefined) return []
  return [
    {
      method: 'GET',
      pattern: '/web/*',
      handler: async (request) => {
        // 只给"挂载点本身"补斜杠：页面用相对路径引资源（`./vendor/phaser/…`、`./api/world`），
        // 而 `/agent-world/web` 没有结尾斜杠时浏览器会把基准目录上提一层——API 恰好还能通
        // （`/agent-world/api/world`），Phaser 却 404，这种"半坏"最难查。
        //
        // **只对 `/web` 这一段做**：别的路径（尤其带编码的越界尝试）不该被 302 反射回去，
        // 越界要在 assets 层得到 403/404，而不是一个跟在后面的斜杠。
        if (request.pathname === WEB_PREFIX) {
          const url = new URL(request.req.url ?? '/', 'http://localhost')
          request.res.writeHead(302, { location: url.pathname + '/' })
          request.res.end()
          return undefined
        }

        const outcome = await assets.serve(request.pathname.slice(WEB_PREFIX.length), request.res)
        if (outcome === 'served') return undefined
        throw outcome === 'forbidden'
          ? new HttpError(403, `前端资源路径越界了：${request.pathname}`)
          : new HttpError(404, `没有这个前端资源：${request.pathname}（路径或文件类型不在白名单里）`)
      },
    },
  ]
}

export function buildRoutes(deps: HttpDeps): RouteEntry[] {
  // 对话通道**只建一次**，同时交给 SSE 与 `/api/say`：
  // 两条路由必须是同一个对象，否则"说出去的话"就到不了"正在监听的那条流"。
  const dialogue = createDialogueChannel({
    service: deps.service,
    ...(deps.dialogue === undefined ? {} : { port: deps.dialogue }),
    ...(deps.maxLiveSessions === undefined ? {} : { maxLiveSessions: deps.maxLiveSessions }),
    ...(deps.replyTimeoutMs === undefined ? {} : { replyTimeoutMs: deps.replyTimeoutMs }),
  })

  deps.onDialogueChannel?.(dialogue)

  return [
    ...eventsRoutes({
      source: deps.source,
      service: deps.service,
      dialogue,
      ...(deps.heartbeatMs === undefined ? {} : { heartbeatMs: deps.heartbeatMs }),
    }),
    ...apiRoutes(deps),
    ...dialogueRoutes(dialogue),
    // task-72：内置前端本体。放在 API 之后：`/web/api/*` 已被改写成 `/api/*`，
    // 走到这里的只有真的静态资源。
    ...staticRoutes(deps),
    // `/api/*` 兜底放在所有 API 之后：打错的端点得到的是**可照做的清单**。
    // （它不再负责"挡住静态面板"——静态路由只认 `/web/*`，两段互不重叠。）
    ...apiCatchAll(),
  ]
}

/**
 * 造一个可以直接交给 `webServer.register` 的处理器。
 *
 * @param prefix - 本插件独占的路径前缀。
 * @param deps - 依赖。
 * @param onError - 出错回调（记日志用）；不影响响应。
 */
export function createHandler(
  prefix: string,
  deps: HttpDeps,
  onError?: (error: unknown, request: { method: string; pathname: string }) => void,
): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> {
  return createHttpHandler(prefix, buildRoutes(deps), onError)
}
