
/**
 * 独立监控页（R553）：把 monitor 的**同一个 Panel 组件**用真 React 挂到一张空白页上，
 * 并把 /xcity-monitor/api/* 反代到目标运行插件（默认云端 127.0.0.1:7799，走 SSH 隧道）。
 *
 * 用途：不重启 DSH 也能看真实面板；也是"监控插件可以脱离宿主"的最小证明。
 * 用法：node tools/standalone/server.mjs [upstream] [port]
 */
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const upstream = process.argv[2] ?? 'http://127.0.0.1:7799'
const port = Number(process.argv[3] ?? 7802)

const page = readFileSync(join(here, 'index.html'), 'utf8')
const clientJs = readFileSync(join(here, '..', '..', 'lib', 'client.iife.js'), 'utf8')

const server = createServer(async (req, res) => {
  const url = req.url ?? '/'
  if (url === '/' || url.startsWith('/?')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(page)
    return
  }
  if (url === '/client.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    res.end(clientJs)
    return
  }
  if (url.startsWith('/xcity-monitor/')) {
    // api/* 与 vendor/*（echarts 等静态资源）都直通上游，独立页才能拉到同一份图表运行时。
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
      const target = new URL(url, upstream)
      const upstreamRes = await fetch(target, {
        method: req.method,
        headers: body ? { 'content-type': req.headers['content-type'] ?? 'application/json' } : {},
        body,
      })
      const text = await upstreamRes.text()
      res.writeHead(upstreamRes.status, { 'content-type': upstreamRes.headers.get('content-type') ?? 'application/json; charset=utf-8' })
      res.end(text)
    } catch (error) {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: { code: 'standalone-upstream-failed', message: String(error).slice(0, 200) } }))
    }
    return
  }
  res.writeHead(404)
  res.end('not found')
})

server.listen(port, '127.0.0.1', () => {
  console.log('monitor standalone: http://127.0.0.1:' + port + '/  (upstream ' + upstream + ')')
})
