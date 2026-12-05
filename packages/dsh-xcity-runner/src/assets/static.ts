/**
 * 内置前端（仓库里的 `web/`）的静态服务（task-72）。
 *
 * ## 为什么读盘放在这里，而不是 routes
 *
 * `routes` 是传输层：只做"解析路径 → 交给别人 → 序列化响应"。读盘、MIME、越界判定
 * 都是实现细节，放进传输层就等于让 `node:fs` 成为 HTTP 层的依赖（`usage/` 当初被
 * 赶出去是同一条理由）。所以这一层是**独立的资产模块**：不认识 world / sim / content，
 * 也不认识传输层，由组合根建好注入给 routes（见 `src/protocol/boundaries.ts` 的 `assets` 规则）。
 *
 * ## 两个挂载点，一份代码
 *
 * - `/agent-world/web/*`        → `lib/web/*`（`web/` 由 `scripts/build-assets.mjs` 拷过来）；
 * - `/agent-world/web/vendor/*` → `lib/vendor/*`（phaser 与像素素材）。
 *
 * vendor 必须挂在**同一个前缀**下：前端用相对路径引资源（index.html 的 importmap 指
 * `./vendor/phaser/…`、main.js 的 assetBase 是 `./vendor/`）。另开一个
 * `/agent-world/vendor/` 的话，`./vendor/x` 会解析到那个地址，接着就是"页面看着加载了、
 * Phaser 却 404"——最难查的那一类半坏。
 *
 * ## 越界与白名单
 *
 * 路径来自 URL，是可写的字符串。**先解码、再按段判**（顺序很重要：先判后解码的话，
 * `%2e%2e`、`..%2f` 都能混过"看起来没有上跳"的检查）：
 * - 解码失败（坏的百分号编码）直接拒；
 * - 逐段拒绝 `..`、反斜杠、空字节；
 * - 最后再按"解析后的绝对路径必须以 root + 分隔符开头"兜一道（不靠单点正确）；
 * - 扩展名只放行 content-type 表里的那些：不服务的类型老实 404，而不是让浏览器去猜
 *   （`vendor/…/LICENSE` 这类文件不该因为"它就在目录里"而可读）。
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ServerResponse } from 'node:http'

/** 扩展名 → content-type。**同时是白名单**：不在这里的一律 404。 */
export const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

/** 扩展名 → content-type；不服务的类型返回 null。 */
export function contentTypeOf(file: string): string | null {
  return CONTENT_TYPES[extname(file).toLowerCase()] ?? null
}

/** 一次静态请求的结局。路由据此翻状态码——这一层不编业务错误体。 */
export type StaticOutcome = 'served' | 'missing' | 'forbidden'

/**
 * 内置前端的静态口。
 *
 * `src/routes/index.ts` 只用到 `serve`，并在那里本地声明端口形状（不 import 本模块——
 * 传输层不许碰实现）；`ready` 是给组合根判断 `frontendPath` 用的。
 */
export interface StaticAssets {
  /** `lib/web/index.html` 在不在（= 前端可用）。`GET /api/lifecycle` 的 frontendPath 据此给 null。 */
  readonly ready: boolean
  /**
   * 服务一个请求。
   *
   * @param rest - `/web` 之后的路径（`''` 或 `'/'` = index.html）。
   * @param res - 由这里写头与体；返回 `'served'` 时调用方不要再写响应。
   */
  serve(rest: string, res: ServerResponse): Promise<StaticOutcome>
}

/** 编译产物布局：本文件在 `lib/assets/static.js`，所以上一级就是 `lib/`。 */
const LIB = fileURLToPath(new URL('..', import.meta.url))
const WEB_ROOT = resolve(LIB, 'web')
const VENDOR_ROOT = resolve(LIB, 'vendor')
/** vendor 的挂载段：`/web/vendor/…` 才落进 `lib/vendor`。 */
const VENDOR_SEGMENT = 'vendor'

type Located = { file: string } | { problem: 'forbidden' | 'missing' }

/**
 * 把一段 URL 路径落到某个根下的真实文件。
 *
 * 只做"安全归约 + 拼路径"，**不做 IO**：是否存在由调用方读的时候自然暴露
 * （目录、竞态删掉都表现为读失败 = missing），不必先 stat 一遍再读一遍。
 */
function locate(root: string, rest: string): Located {
  const segments: string[] = []
  for (const raw of rest.split('/')) {
    if (raw === '' || raw === '.') continue
    // `..` 已经解码过了，所以 `%2e%2e` 也逃不过这一条。
    if (raw === '..' || raw.includes('\\') || raw.includes('\0')) return { problem: 'forbidden' }
    segments.push(raw)
  }
  const name = segments.length === 0 ? 'index.html' : segments.join('/')
  const file = resolve(root, name)
  // 双保险：逐段判定哪天被绕开，也不许读到 root 之外。
  if (file !== root && !file.startsWith(root + sep)) return { problem: 'forbidden' }
  return { file }
}

/**
 * 建内置前端的静态服务。
 *
 * 根目录**不由调用方传**：它跟着编译产物走（`lib/web`、`lib/vendor`），
 * 组合根因此不必知道路径怎么拼——换布局只改这一处。
 */
export function createStaticAssets(): StaticAssets {
  return {
    // 每次现查而不是构造时固定：开发期重新 `npm run build` 之后不必重启插件。
    get ready() {
      return existsSync(resolve(WEB_ROOT, 'index.html'))
    },

    async serve(rest, res) {
      // 解码放在这里而不是交给调用方：越界判定归本模块，安全就不该依赖"上游记得解码"。
      let decoded: string
      try {
        decoded = decodeURIComponent(rest)
      } catch {
        return 'forbidden' // 坏编码没有合法含义，按越界拒掉，不猜它想读什么
      }
      const path = decoded.startsWith('/') ? decoded.slice(1) : decoded
      const isVendor = path === VENDOR_SEGMENT || path.startsWith(`${VENDOR_SEGMENT}/`)
      const root = isVendor ? VENDOR_ROOT : WEB_ROOT
      const inner = isVendor ? path.slice(VENDOR_SEGMENT.length) : path

      const located = locate(root, inner)
      if ('problem' in located) return located.problem

      const type = contentTypeOf(located.file)
      if (type === null) return 'missing'

      try {
        const body = await readFile(located.file)
        res.writeHead(200, {
          'content-type': type,
          'content-length': body.byteLength,
          // 开发期：改完 `web/` 一刷新就要看到，不要让浏览器缓存替你做决定。
          'cache-control': 'no-store',
        })
        res.end(body)
        return 'served'
      } catch {
        return 'missing'
      }
    },
  }
}
