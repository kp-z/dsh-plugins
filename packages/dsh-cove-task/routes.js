/**
 * 流程 1：Cove Task HTTP 接口路由。
 *
 * 只负责请求解析、响应编码和把请求交给 engine；
 * 纯辅助函数由 index.js 通过 deps 注入，避免反向依赖插件入口。
 */
import { readFile, rename, open, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { focusDshWindow, launchUrl, openTaskPageFor, probeUrl } from './openBrowser.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const MOUNT = '/dsh-cove-task'

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

function readBody(req, parse, limit = 256 * 1024) {
  return new Promise((resolve) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        resolve({})
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      resolve(parse(text) ?? {})
    })
    req.on('error', () => resolve({}))
  })
}

export function mountRoutes(ctx, engine, deps = {}) {
  const { asString, parseJson, nowMs, escapeHtml, pluginVersion, SERVER_FEATURES, DEFAULT_MORNING_PROMPT, DEFAULT_INSIGHT_PROMPT, service, clampInt } = deps
  const panelFile = join(HERE, 'panel.html')
  return ctx.webServer.register({
    kind: 'prefix',
    path: MOUNT,
    handler: (req, res) => {
      void (async () => {
        const url = new URL(req.url ?? MOUNT, 'http://localhost')
        const route = url.pathname.slice(MOUNT.length) || '/'

        try {
          if (req.method === 'GET' && (route === '/' || route === '/panel')) {
            const html = await readFile(panelFile, 'utf8')
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
            res.end(req.method === 'HEAD' ? undefined : html)
            return
          }

          /* 在系统浏览器打开**独立任务页**（/dsh-cove-task/tasks），不跳 DSH 本身。
             地址用 DSH_WEB_URL 解析（桌面端页面在 dsh-app:// 下，客户端自己拼是错的），
             但这一页是插件的公开路由，不需要 Web UI 的 token，也就没有鉴权页。 */
          if (req.method === 'POST' && route === '/api/open-panel') {
            const target = openTaskPageFor({ req })
            if (!target.ok) {
              sendJson(res, 400, { ok: false, error: target.error })
              return
            }
            /* 独立任务页是插件自己的公开路由：没有 token、没有鉴权页，探一下只是为了
               在服务没起来时给按钮一个明确的失败回执，而不是打开一个空页。 */
            const reachable = await probeUrl(target.url)
            if (reachable === 'unreachable') {
              sendJson(res, 200, { ok: false, error: '任务页暂时不可用（宿主没响应）' })
              return
            }
            const result = await launchUrl(target.url)
            sendJson(res, result.ok ? 200 : 500, result.ok ? { ok: true, url: target.url } : { ok: false, error: result.error || '无法启动浏览器' })
            return
          }

          /* 独立海湾页（/dsh-cove-task/tasks）：不加载 DSH 外壳、不需要 Web UI 的 token。
             它跑的是**面板自己的组件**，所以这里要直出 boot / 迷你 React / 以及 src/client 整棵模块树。 */
          if (req.method === 'GET' && (route === '/tasks' || route === '/tasks/')) {
            const html = await readFile(join(HERE, 'tasks.html'), 'utf8')
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
            res.end(html)
            return
          }

          const TASK_FILES = {
            '/tasks/boot.js': [join(HERE, 'tasksBoot.js'), 'text/javascript; charset=utf-8'],
            '/tasks/logo.png': [join(HERE, 'logo.png'), 'image/png'],
            /* 品牌标：客户端组件（侧栏 logo）用它，放在插件根下，
               与「独立任务页地址」区分开 —— 客户端源码里不该出现 /tasks 前缀。 */
            '/logo.png': [join(HERE, 'logo.png'), 'image/png'],
            /* 洞察卡上的头像：用户 blog-cn 仓库 profile 页那张动图（animated WebP，55 帧）。
               扩展名是 .webp、内容是动图——按 image/webp 出，浏览器自己会播。 */
            '/tasks/assets/kp-avatar.webp': [join(HERE, 'assets', 'img', 'kp-avatar.webp'), 'image/webp'],
            /* 官方 React（vendor 在 lib/vendor），面板组件跑在它上面 */
            '/tasks/vendor/react.js': [join(HERE, 'lib', 'vendor', 'react.production.min.js'), 'text/javascript; charset=utf-8'],
            '/tasks/vendor/react-dom.js': [join(HERE, 'lib', 'vendor', 'react-dom.production.min.js'), 'text/javascript; charset=utf-8'],
          }
          /* 执行者头像（模型厂商图标）：/tasks/assets/models/<id>.svg。
              单独一条通配而不是塞进 TASK_FILES：图标是「按选项名取文件」的一组资源，逐个列进表里容易漏。
              id 只认 [a-z0-9]+（不含 / 和 .），所以读的永远是 assets/models/ 下的 .svg，不会越目录。 */
          const modelIcon = req.method === 'GET' && route.match(/^\/tasks\/assets\/models\/([a-z0-9]+)\.svg$/)
          if (modelIcon) {
            const iconFile = join(HERE, 'assets', 'models', modelIcon[1] + '.svg')
            try {
              const source = await readFile(iconFile)
              res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store' })
              res.end(source)
            } catch (error) {
              res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
              res.end('not found')
            }
            return
          }

          if (req.method === 'GET' && TASK_FILES[route]) {
            const [file, type] = TASK_FILES[route]
            /* 按 Buffer 读：logo.png 是二进制，用 utf8 读会把字节改坏（EF BF BD 替换字符） */
            const source = await readFile(file)
            res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
            res.end(source)
            return
          }

          /* 面板的组件树直出：/tasks/src/<文件>.js → src/client/<文件>.js，
             /tasks/overview/<文件>.js → src/overview/<文件>.js（组件会 ../overview 引纯模型）。
             组件之间是相对 import，按同样的相对路径直出，浏览器自己能解析。
             只放行单层 .js 文件名（不允许 ../、不允许子目录）。 */
          const srcMatch = req.method === 'GET' && (
            /* 独立海湾页的模块树：client / overview / card（GraphView 会 ../card/... 引共享卡片） */
            route.match(/^\/tasks\/(src|overview|card|graph|vendor)\/([A-Za-z0-9_-]+\.js)$/)
            /* 面板（阶段 4 起）也要直接加载共享卡片模块：/panel/src/card|overview/<file>.js */
            || route.match(/^\/panel\/src\/(card|overview)\/([A-Za-z0-9_-]+\.js)$/)
          )
          if (srcMatch) {
            const dir = ['overview', 'card', 'graph', 'vendor'].includes(srcMatch[1]) ? srcMatch[1] : 'client'
            const file = join(HERE, 'src', dir, srcMatch[2])
            try {
              const source = await readFile(file, 'utf8')
              res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
              res.end(source)
            } catch (error) {
              res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
              res.end('not found')
            }
            return
          }



          /* 「系统健康」卡的数据面：同步 / 授权 / CLI，不夹带整份 state。 */
          if (req.method === 'GET' && route === '/api/health') {
            sendJson(res, 200, { ok: true, ...(await engine.healthView()) })
            return
          }

          /* 总览页的数据面：React 组件在宿主页面里直接渲染，只从这里取数。 */
          if (req.method === 'GET' && route === '/api/overview') {
            sendJson(res, 200, { ok: true, ...engine.overviewView() })
            return
          }

          if (req.method === 'GET' && route === '/api/overview/revision') {
            sendJson(res, 200, { ok: true, revision: engine.overviewView().revision })
            return
          }

          /* 一键整理：GET 看某范围最近一批建议；POST 跑一次（零副作用）；accept/reject 逐条处理。 */
          if (req.method === 'GET' && route === '/api/overview/organize') {
            const query = new URL(req.url || '/', 'http://127.0.0.1')
            const scope = {
              kind: asString(query.searchParams.get('kind')) || 'all',
              id: asString(query.searchParams.get('id')),
            }
            sendJson(res, 200, { ok: true, batch: engine.viewOrganize(scope), batches: engine.listOrganize(scope) })
            return
          }

          if (req.method === 'POST' && route === '/api/overview/organize') {
            const body = await readBody(req, parseJson)
            const result = await engine.organizeScope(body?.scope, { hint: body?.hint, mode: body?.mode })
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (req.method === 'POST' && route === '/api/overview/organize/accept') {
            const body = await readBody(req, parseJson)
            const result = await engine.acceptOrganizeItems(asString(body?.batchId), Array.isArray(body?.itemIds) ? body.itemIds : [], { writeBack: body?.writeBack !== false })
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (req.method === 'POST' && route === '/api/overview/organize/undo') {
            const body = await readBody(req, parseJson)
            const result = await engine.undoOrganizeItems(asString(body?.batchId), Array.isArray(body?.itemIds) ? body.itemIds : [])
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (req.method === 'POST' && route === '/api/overview/organize/reject') {
            const body = await readBody(req, parseJson)
            const result = await engine.rejectOrganizeItems(asString(body?.batchId), Array.isArray(body?.itemIds) ? body.itemIds : [])
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (req.method === 'POST' && route === '/api/overview/relations') {
            const body = await readBody(req, parseJson)
            const result = await engine.writeRelationManually(body || {})
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (req.method === 'POST' && route === '/api/overview/okr/suggest') {
            const body = await readBody(req, parseJson)
            const result = await engine.suggestOkrLabels(Array.isArray(body?.taskIds) ? body.taskIds : [])
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (req.method === 'POST' && route === '/api/overview/okr/apply') {
            const body = await readBody(req, parseJson)
            const result = await engine.applyOkrLabels(Array.isArray(body?.items) ? body.items : [])
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (req.method === 'POST' && route === '/api/overview/okr/auto') {
            const body = await readBody(req, parseJson)
            const result = await engine.autoAssignOkr(Array.isArray(body?.taskIds) ? body.taskIds : [])
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (req.method === 'POST' && route === '/api/overview/okr/create') {
            const body = await readBody(req, parseJson)
            const result = await engine.createOkrNode(body || {})
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (req.method === 'POST' && route === '/api/overview/okr/update') {
            const body = await readBody(req, parseJson)
            const result = await engine.updateOkrNode(body || {})
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/capabilities' && req.method === 'GET') {
            sendJson(res, 200, { ok: true, version: pluginVersion(), features: SERVER_FEATURES })
            return
          }

          if (route === '/api/sessions/activity' && req.method === 'GET') {
            engine.activityFeed.open(req, res)
            return
          }

          /* 独立页 → DSH 的「切到这条会话」：SSE 长连接给 DSH 客户端，POST 给独立页。
             没有客户端连着时先挂起，独立页紧接着把 DSH 桌面端叫到前台。 */
          if (route === '/api/nav/events' && req.method === 'GET') {
            engine.navChannel.open(req, res)
            return
          }

          if (route === '/api/open-session' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const sessionId = asString(body?.sessionId)
            if (!sessionId) {
              sendJson(res, 400, { ok: false, error: '缺少 sessionId' })
              return
            }
            const result = engine.navChannel.request(sessionId, asString(body?.title))
            /* 独立页在系统浏览器里；把 DSH 桌面端叫到前台，用户才看得见切过去的会话。 */
            focusDshWindow()
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/state' && req.method === 'GET') {
            /* 先刷 DSH 自动化目录再出快照。
               以前是 fire-and-forget：首屏永远用上一轮缓存，卡片上「定时」只能看到空态，
               要等第二次刷新才出现规则。TTL 10 秒内不真读盘，代价可以忽略。 */
            await engine.refreshDshSchedules()
            const snap = engine.snapshot()
            sendJson(res, 200, {
              ok: true,
              version: snap.version,
              settings: snap.settings,
              /* 面板设置页要「预填默认提示词」，所以把两份默认值一起发过去 */
              promptDefaults: {
                morning: DEFAULT_MORNING_PROMPT,
                insight: DEFAULT_INSIGHT_PROMPT,
              },
              state: { ...snap.state, clis: await engine.cliStatus() },
              workspaces: snap.workspaces,
              now: nowMs(),
            })
            return
          }

          if (route === '/api/settings' && req.method === 'POST') {
            const patch = await readBody(req, parseJson)
            const settings = await engine.saveSettings(patch)
            sendJson(res, 200, { ok: true, settings })
            return
          }

          /* 任务来源切换：'feishu' ⇄ 'local'。走专用接口而不是 /api/settings，
             因为切模式有副作用（备份、体检、同步），需要一次明确的动作。 */
          if (route === '/api/task-mode' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.setTaskMode(asString(body.mode))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/sync' && req.method === 'POST') {
            const already = engine.snapshot().state.syncing
            if (already) {
              sendJson(res, 200, { ok: true, started: false, reason: 'syncing' })
              return
            }
            void engine.sync({ source: 'panel' })
            sendJson(res, 200, { ok: true, started: true })
            return
          }

          /* 一键安装 CLI（面板第 1 步）：body.backend 指定装哪套，缺省用当前后端。 */
          if (route === '/api/cli/install' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.installCli(asString(body.backend || body.cliBackend) || undefined)
            sendJson(res, 200, { ok: true, ...result })
            return
          }

          /* 面板切换 CLI 后端：改设置后立刻重新探活 + 体检，返回新快照。 */
          if (route === '/api/backend/switch' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.switchBackend(asString(body.cliBackend ?? body.backend))
            sendJson(res, 200, result)
            return
          }

          if (route === '/api/auth/check' && req.method === 'POST') {
            const auth = await engine.checkAuth()
            sendJson(res, 200, { ok: true, auth })
            return
          }

          /* 授权链接的二维码：面板 <img src> 直接用，省得把链接甩给人。 */
          if (route === '/api/auth/qrcode' && req.method === 'GET') {
            const stage = new URL(req.url, 'http://127.0.0.1').searchParams.get('stage') || 'login'
            const qr = await engine.authQr(stage)
            if (!qr.ok) {
              sendJson(res, 404, { ok: false, error: qr.error })
              return
            }
            try {
              const png = await readFile(qr.file)
              res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' })
              res.end(png)
            } catch (error) {
              sendJson(res, 500, { ok: false, error: String(error).slice(-300) })
            }
            return
          }

          /* 浏览器新标签/脚本直接打开这条：服务端发起登录并 302 到飞书页面。
             面板不再依赖它（桌面端 dsh-app:// 页面里 window.open 相对路径会被宿主拦），
             改为 POST /api/auth/login 拿链接后内联展示；这条保留给外部浏览器/脚本。 */
          if (route === '/api/auth/open' && req.method === 'GET') {
            const force = new URL(req.url, 'http://127.0.0.1').searchParams.get('force') === '1'
            try {
              const result = await engine.startLogin({ force })
              if (result.ok && result.url) {
                res.writeHead(302, { location: result.url, 'cache-control': 'no-store' })
                res.end()
                return
              }
              const message = escapeHtml(
                result.already
                  ? '已经登录了，回面板刷新即可。'
                  : result.error || result.detail || '没拿到飞书登录链接：可以回面板点「重新登录」，或看终端里 lark-cli 的输出。'
              )
              res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
              res.end('<!doctype html><meta charset="utf-8"><title>飞书登录</title><body style="font:14px/1.6 -apple-system,sans-serif;padding:32px;max-width:640px"><h3>飞书登录</h3><p>' + message + '</p><p><a href="/dsh-cove-task/panel">回到面板</a></p></body>')
            } catch (error) {
              sendJson(res, 500, { ok: false, error: String(error).slice(-300) })
            }
            return
          }

          if (route === '/api/auth/login' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.startLogin({ force: body.force === true })
            sendJson(res, 200, {
              ok: result.ok,
              url: result.url ?? null,
              error: result.error ?? null,
              already: result.already === true,
              stage: result.stage ?? null,
              detail: result.detail ?? null,
              expiresAt: result.expiresAt ?? null,
            })
            return
          }

          if (route === '/api/tasks/start' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.startTask(asString(body.id), 'panel', {
              sessionId: asString(body.sessionId),
            })
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/tasks/suspension' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.changeTaskSuspension(asString(body.taskId ?? body.id), body)
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/tasks/status' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.changeTaskWorkflowStatus(asString(body.taskId ?? body.id), asString(body.status || body.target))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          /* 自定义目录（工作区分组）：只改本地组织方式，不碰飞书、不碰任务本身。 */
          if (route === '/api/workspace-groups' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.setWorkspaceGroups(body)
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/workspace-logos' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.setWorkspaceLogo(
              asString(body?.workspaceKey ?? body?.id),
              asString(body?.icon ?? body?.logo),
              asString(body?.color),
            )
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/tasks/relations' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const taskId = asString(body.taskId ?? body.id)
            let result
            if (body.action === 'suggest') result = await engine.suggestTaskRelations(taskId)
            else if (body.action === 'get') {
              const remote = body.refresh === true ? await engine.refreshTaskRelations(taskId) : null
              result = { ok: true, relations: engine.relationView(taskId), remote }
            } else result = await engine.setTaskRelations(taskId, body)
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/tasks/link' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.linkTask(asString(body.taskId ?? body.id), asString(body.sessionId), 'manual')
            sendJson(res, result.ok ? 200 : 400, result.ok ? { ok: true, task: result.task } : result)
            return
          }

          if (route === '/api/tasks/sync' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.syncTaskFields(asString(body.taskId ?? body.id))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }
          /* 手动绑定 / 解绑一篇文档：写本地 + 立刻写回飞书「文档」字段。 */
          if (route === '/api/tasks/bind-doc' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.bindTaskDoc(asString(body.taskId ?? body.id), asString(body.url), {
              remove: body.remove === true,
            })
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/tasks/create-doc' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.createTaskDoc(asString(body.taskId ?? body.id))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          /* 改卡片上已绑定文档的链接，改完立刻重写飞书「文档」字段。 */
          if (route === '/api/tasks/edit-doc' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.editTaskDoc(
              asString(body.taskId ?? body.id),
              asString(body.url),
              asString(body.nextUrl),
            )
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          /* 设置优先级：写本地 + 写回飞书清单的「优先级」单选字段（字段不存在就建）。 */
          if (route === '/api/tasks/start-time' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.setTaskStartTime(asString(body.taskId ?? body.id), body.at)
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/tasks/priority' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.setTaskPriority(asString(body.taskId ?? body.id), asString(body.value))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/tasks/complete' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.completeTask(asString(body.taskId ?? body.id), { deferArchiveFor: asString(body.deferArchiveFor) })
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/tasks/archive-completed-session' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.archiveCompletedTaskSession(asString(body.taskId), asString(body.sessionId))
            sendJson(res, result?.ok ? 200 : 400, result ?? { ok: false, error: '插件正在重载，未归档' })
            return
          }

          if (route === '/api/tasks/delete-session' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.deleteSessionForTask(asString(body.taskId ?? body.id))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/tasks/unlink' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.unlinkTask(asString(body.taskId ?? body.id))
            sendJson(res, result.ok ? 200 : 400, result.ok ? { ok: true, previous: result.previous } : result)
            return
          }

          if (route === '/api/sessions' && req.method === 'GET') {
            const agents = service(ctx, 'agents')
            const live = []
            try {
              for (const agent of agents?.list?.() ?? []) {
                if (!agent || typeof agent.id !== 'string') continue
                const title =
                  (typeof agent.session?.title === 'string' && agent.session.title) ||
                  (typeof agent.title === 'string' && agent.title) ||
                  ''
                live.push({ id: agent.id, title })
              }
            } catch {
              /* 拿不到就当空列表 */
            }
            sendJson(res, 200, { ok: true, sessions: live })
            return
          }

          if (route === '/api/tasks/suggest-title' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.suggestTaskTitle(asString(body.taskId ?? body.id))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/tasks/rename' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.renameTask(asString(body.taskId ?? body.id), asString(body.title))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/insight' && req.method === 'GET') {
            /* 连同「今天已经诊断过的那份」一起给，刷新面板不用重新烧 token */
            const { insightIgnore, insightButtons } = engine.getSettings()
            sendJson(res, 200, {
              ok: true,
              local: engine.insightLocal(),
              ai: engine.cachedInsight(),
              results: engine.insightResults(),
              longTerm: engine.longTermView(),
              settings: { insightIgnore, insightButtons },
              promptDefaults: { morning: DEFAULT_MORNING_PROMPT, insight: DEFAULT_INSIGHT_PROMPT },
            })
            return
          }

          if (route === '/api/insight/stats' && req.method === 'GET') {
            await engine.recordDailyMetrics(false).catch(() => undefined)
            const span = Number(url.searchParams.get('days') || 14)
            sendJson(res, 200, {
              ok: true,
              stats: { ...engine.insightStats(span), datasets: engine.insightChartData() },
            })
            return
          }

          if (route === '/api/insight/diagnose' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            /* 默认后台跑：立刻返回，面板轮询 /api/insight/ai；带 wait:true 才同步等结果 */
            if (body.wait === true) {
              const result = await engine.diagnoseInsight(body.force === true, asString(body.prompt), asString(body.mode), asString(body.buttonId))
              sendJson(res, result.ok ? 200 : 400, result)
              return
            }
            const started = engine.startInsightJob(body.force === true, asString(body.prompt), asString(body.mode), asString(body.buttonId))
            sendJson(res, 200, started)
            return
          }

          if (route === '/api/sessions/seen' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            sendJson(res, 200, await engine.markSessionSeen(body.sessionId, body.turn))
            return
          }

          if (route === '/api/insight/ai' && req.method === 'GET') {
            sendJson(res, 200, { ok: true, ...engine.insightJobState() })
            return
          }

          if (route === '/api/insight/export' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.exportInsight(asString(body.taskId), asString(body.text))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/tasks/normalize-titles' && req.method === 'POST') {
            const result = await engine.normalizeTaskTitles()
            sendJson(res, 200, result)
            return
          }

          if (route === '/api/sessions/orphans' && req.method === 'POST') {
            const orphans = await engine.orphanSessions()
            sendJson(res, 200, { ok: true, orphans })
            return
          }

          if (route === '/api/sessions/orphans/archive' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.archiveOrphans(body.ids)
            sendJson(res, 200, result)
            return
          }

          if (route === '/api/sessions/task' && req.method === 'GET') {
            const result = engine.sessionTaskView(url.searchParams.get('sessionId') || '')
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/sessions/promote' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            /* title 有值 = 人填的任务名；空串 = 自动命名。编号由飞书任务号决定，接口不收编号。 */
            const result = await engine.promoteSessionToTask(asString(body.sessionId), {
              title: asString(body.title),
              lark: body.lark !== false,
            })
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/sessions/task-intent' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = engine.setTaskCreateIntent(asString(body.sessionId), {
              enabled: body.enabled === true,
              title: asString(body.title),
              priority: asString(body.priority),
              emoji: asString(body.emoji),
              /* 选了已有任务时只认 taskId；空串 = 新建 */
              taskId: asString(body.taskId),
            })
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/sessions/sync' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.syncCurrentSession(asString(body.sessionId), {
              complete: body.complete === true,
            })
            sendJson(
              res,
              result.ok ? 200 : 400,
              result.ok ? { ok: true, task: result.task, chars: result.chars, completed: result.completed } : result,
            )
            return
          }

          if (route === '/api/tasks/comments' && req.method === 'GET') {
            const taskId = url.searchParams.get('taskId') || ''
            const detail = await engine.loadTaskDetail(taskId, { refresh: url.searchParams.get('refresh') === 'true' })
            if (!detail.ok) { sendJson(res, 400, detail); return }
            const entries = await engine.comments.list({ taskId })
            const ledger = await engine.comments.status()
            for (const row of Object.values(ledger.outbound)) {
              if (row.taskId === taskId && row.status === 'sent' && !entries.some((entry) => entry.commentId === row.commentId)) entries.push({ taskId, commentId: row.commentId, status: 'ignored', reason: 'outbound-ledger' })
            }
            sendJson(res, 200, { ok: true, comments: detail.detail.comments, entries, diagnostic: await engine.comments.diagnostic(taskId), sessionId: detail.task.sessionId || '', enabled: engine.getSettings().comments.enabled })
            return
          }
          if (route === '/api/comments' && req.method === 'GET') {
            sendJson(res, 200, { ok: true, entries: await engine.comments.list() })
            return
          }
          if (route === '/api/comments/action' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = body.action === 'submit'
              ? await engine.comments.submit(asString(body.taskId), asString(body.commentId), engine.getSettings().comments)
              : body.action === 'ignore'
              ? await engine.comments.ignore(asString(body.taskId), asString(body.commentId))
              : body.action === 'retry'
                ? await engine.comments.retry(asString(body.taskId), asString(body.commentId))
                : { ok: false, error: '不支持的评论操作' }
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }
          if (route === '/api/tasks/report' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.reportTask(asString(body.taskId ?? body.id), {
              text: asString(body.text),
              complete: body.complete === true,
            })
            sendJson(res, result.ok ? 200 : 400, result.ok ? { ok: true } : result)
            return
          }

          if (route === '/api/tasks/create-and-bind' && req.method === 'POST') {
            const result = await engine.createAndBindTask(await readBody(req, parseJson))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          /* 新建任务面板的模型候选：与对话下拉框同一个宿主目录来源。 */
          if (route === '/api/tasks/create-options' && req.method === 'GET') {
            sendJson(res, 200, await engine.createOptions())
            return
          }

          /* 流程 3：AI 生成治理指标（进程内；成功/失败/超时/取消/耗时）。 */
          if (route === '/api/ai/metrics' && req.method === 'GET') {
            sendJson(res, 200, { ok: true, metrics: engine.aiMetrics() })
            return
          }

          /* 流程 1：Prompt 优化走 askDsh；标题或 Prompt 任一非空即可，支持附带澄清回答。 */
          if (route === '/api/tasks/optimize-prompt' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.optimizeTaskPrompt({
              jobId: asString(body.jobId),
              title: asString(body.title),
              prompt: asString(body.prompt),
              clarifications: Array.isArray(body.clarifications) ? body.clarifications : [],
              sessionId: asString(body.sessionId),
            })
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          /* 流程 2：需求澄清问题走 askDsh，返回带选项的结构化问题。 */
          if (route === '/api/tasks/clarify-questions' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.generateClarifyQuestions({
              jobId: asString(body.jobId),
              title: asString(body.title),
              prompt: asString(body.prompt),
            })
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          /* 流程 2：需求澄清取消时归档临时会话。 */
          if (route === '/api/tasks/ai-session/close' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.closeAiSession(asString(body.sessionId))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          /* 本地模式：面板空态/创建表单直接建一条本地任务（无会话）。 */
          if (route === '/api/tasks/create' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.createLocalTask({
              title: body.title ?? body.summary,
              description: body.description,
              priority: body.priority,
              workspaceId: body.workspaceId,
              dueAt: body.dueAt,
            })
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          /* 把本地任务链接到飞书：建飞书任务成功后，本地 id 换成飞书 guid。 */
          if (route === '/api/tasks/link-feishu' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.linkLocalTaskToFeishu(asString(body.taskId ?? body.id))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          /* 删除本地任务（飞书任务不提供删除入口）。 */
          if (route === '/api/tasks/delete' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.deleteTask(asString(body.taskId ?? body.id))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/tasks/dismiss' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const task = engine.setTaskFlag(asString(body.id), { isNew: false })
            if (!task) {
              sendJson(res, 404, { ok: false, error: '没有这条任务' })
              return
            }
            await engine.persistState()
            sendJson(res, 200, { ok: true })
            return
          }

          /* ── 逾期归因：手动触发（诊断卡上的「重新归因」/ 测试用）── */
          if (route === '/api/delay/attribute' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.attributeOverdueTasks({
              force: body.force === true,
              taskId: asString(body.taskId),
              max: Number(body.max) || 3,
            })
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          /* ── 工作区：任务换绑（面板点标签下拉）── */
          if (route === '/api/workspaces/bind' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const result = await engine.bindWorkspace(asString(body.taskId), asString(body.workspaceId))
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          /* ── 工作区：手动对账一次（补绑定 / 检测改名）── */
          if (route === '/api/workspaces/reconcile' && req.method === 'POST') {
            const changed = await engine.reconcileWorkspaces()
            sendJson(res, 200, { ok: true, changed })
            return
          }

          /* ── 工作区：把未登记的绝对路径登记成工作区并绑上 ── */
          if (route === '/api/workspaces/register' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const taskId = asString(body.taskId)
            const task = engine.getState().tasks.find((item) => item.id === taskId)
            if (!task) {
              sendJson(res, 404, { ok: false, error: '没有这条任务' })
              return
            }
            const result = await engine.registerWorkspace(taskId, asString(body.path || task.meta?.workspace), body.title)
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          /* ── 排期（AI 时间自动化）── */
          if (route === '/api/schedules' && req.method === 'GET') {
            sendJson(res, 200, { ok: true, items: engine.listSchedules() })
            return
          }

          if (route === '/api/tasks/schedule' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const taskId = asString(body.taskId)
            const action = asString(body.action).trim() || 'preview'
            if (!taskId) {
              sendJson(res, 400, { ok: false, error: '需要 taskId' })
              return
            }
            let spec = body.spec
            if (typeof spec === 'string') {
              try {
                spec = spec.trim() ? JSON.parse(spec) : undefined
              } catch {
                sendJson(res, 400, { ok: false, error: 'spec 不是合法 JSON' })
                return
              }
            }
            if (action === 'clear') {
              const result = await engine.clearTaskSchedule(taskId)
              sendJson(res, result.ok ? 200 : 400, { ...result, task: { id: taskId, schedule: null } })
              return
            }
            if (action === 'pause' || action === 'resume') {
              const result = await engine.setSchedulePaused(taskId, action === 'pause')
              const task = engine.getState().tasks.find((item) => item.id === taskId)
              sendJson(res, result.ok ? 200 : 400, {
                ...result,
                task: task ? { id: taskId, schedule: engine.scheduleViewOf(task) } : undefined,
              })
              return
            }
            if (action === 'preview') {
              const result = engine.previewTaskSchedule(taskId, { when: body.when, spec, delivery: body.delivery })
              sendJson(res, result.ok ? 200 : 400, result)
              return
            }
            const result = await engine.setTaskSchedule(taskId, {
              when: body.when,
              spec,
              writeBack: body.writeBack,
              delivery: body.delivery,
            })
            const task = engine.getState().tasks.find((item) => item.id === taskId)
            sendJson(res, result.ok ? 200 : 400, {
              ...result,
              task: task ? { id: taskId, schedule: engine.scheduleViewOf(task) } : undefined,
            })
            return
          }

          /* ── 履约：预期完成 ── */
          if (route === '/api/tasks/eta' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const taskId = asString(body.taskId)
            const action = asString(body.action).trim() || 'set'
            if (!taskId) {
              sendJson(res, 400, { ok: false, error: '需要 taskId' })
              return
            }
            const attach = (result) => {
              const task = engine.getState().tasks.find((item) => item.id === taskId)
              return task
                ? { ...result, task: { id: taskId, commitment: engine.commitmentOf(task) } }
                : result
            }
            if (action === 'preview') {
              const result = engine.previewTaskEta(taskId, { at: body.at })
              sendJson(res, result.ok ? 200 : 400, attach(result))
              return
            }
            /* clear 就是「把预期清空」，走同一条 promiseUpdate（会记一条承诺变更） */
            const result = await engine.setTaskEta(taskId, {
              at: action === 'clear' ? '' : body.at,
              reason: asString(body.reason),
            })
            sendJson(res, result.ok ? 200 : 400, attach(result))
            return
          }

          if (route === '/api/fulfillment' && req.method === 'GET') {
            const days = clampInt(url.searchParams.get('days'), 0, 365, 28)
            const { summary } = engine.fulfillment(days)
            sendJson(res, 200, { ok: true, days, summary })
            return
          }

          if (route === '/api/plan' && req.method === 'GET') {
            const settingsNow = engine.getSettings()
            sendJson(res, 200, {
              ok: true,
              candidates: engine.planCandidates(),
              capacity: settingsNow.schedule?.dailyCapacityMinutes ?? 360,
              workHours: settingsNow.schedule?.workHours ?? { start: '09:00', end: '19:00' },
              quietHours: settingsNow.schedule?.quietHours ?? [],
            })
            return
          }

          if (route === '/api/plan/commit' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            let plan = body.plan
            if (typeof plan === 'string') {
              try {
                plan = JSON.parse(plan)
              } catch {
                sendJson(res, 400, { ok: false, error: 'plan 不是合法 JSON 数组' })
                return
              }
            }
            const result = await engine.commitPlan(Array.isArray(plan) ? plan : [], {
              startFrom: body.startFrom,
              writeBack: body.writeBack,
            })
            sendJson(res, result.ok ? 200 : 400, result)
            return
          }

          if (route === '/api/docs/read' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const target = asString(body.url)
            if (!/^https?:\/\//.test(target)) {
              sendJson(res, 400, { ok: false, error: '需要一个 http(s) 文档链接' })
              return
            }
            const result = await engine.readDocMarkdown(target)
            if (!result.ok) {
              sendJson(res, 502, { ok: false, error: result.error })
              return
            }
            sendJson(res, 200, { ok: true, markdown: result.markdown.slice(0, 20_000) })
            return
          }

          if (route === '/api/docs/watch' && req.method === 'POST') {
            const body = await readBody(req, parseJson)
            const target = asString(body.url).trim()
            const settings = engine.getSettings()
            const watch = new Set(settings.docs.watch)
            if (body.remove === true) {
              watch.delete(target)
            } else if (/^https?:\/\//.test(target)) {
              watch.add(target)
            } else {
              sendJson(res, 400, { ok: false, error: '文档链接需要以 http(s):// 开头' })
              return
            }
            const next = await engine.saveSettings({ docs: { watch: [...watch] } })
            sendJson(res, 200, { ok: true, watch: next.docs.watch })
            return
          }

          sendJson(res, 404, { ok: false, error: `没有这个接口：${req.method} ${route}` })
        } catch (error) {
          sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      })()
    },
  })
}
