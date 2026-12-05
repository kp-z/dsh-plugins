/**
 * 内置前端的静态服务（task-72）。
 *
 * ## 这个文件在钉什么
 *
 * 1. **真能出页面**：`/agent-world/web/` 是 index.html，子文件、vendor（phaser / 贴图）都在；
 * 2. **不许越界**：`..%2f`、`%2e%2e/` 这类编码绕过必须落在 403/404，且响应里不许出现
 *    包外文件的内容——"读到了但返回 200"是最坏的一种；
 * 3. **不服务的类型老实 404**：`vendor/phaser/LICENSE` 在磁盘上存在，但扩展名不在白名单里，
 *    所以不许被当成 octet-stream 发出去；
 * 4. **api 别名是同一套处理器**：`/web/api/world` 与 `/api/world` 必须逐字节一致，
 *    `/web/api/events` 也要能建立 SSE——复制一份 API 逻辑是这张卡明确禁止的做法。
 *
 * ## 为什么还要 rawGet
 *
 * `fetch` 会先按 URL 标准把 `..`、`%2e%2e` 规范化掉，于是**根本发不到服务器**——
 * 那样测到的是 Node 的 URL 解析器，不是我们的越界判定。所以要发"原样路径"时用
 * `node:http` 的 `request({ path })`（path 不过解析器）。
 */
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { test } from 'node:test'

import { createStaticAssets, contentTypeOf } from '../lib/assets/static.js'
import { resolveConfig } from '../lib/config.js'
import { createEventHub, createRuntime } from '../lib/runtime/index.js'
import { createHandler } from '../lib/routes/index.js'
import { rewriteFrontendApi } from '../lib/routes/router.js'
import { createPluginState } from '../lib/state.js'

const PREFIX = '/agent-world'
const WEB = `${PREFIX}/web`

async function withServer(handler, fn) {
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

/** 一套可用的依赖（真世界 + 真运行时 + 真路由 + 真静态服务）。 */
function makeDeps() {
  const service = createPluginState(resolveConfig({ autoStart: false, scene: 'scene.default-town' }))
  service.ensureWorld()
  const runtime = createRuntime({ service, tickMs: 100 })
  const hub = createEventHub()
  const handler = createHandler(PREFIX, {
    service,
    runtime,
    source: hub,
    tickMs: 100,
    staticAssets: createStaticAssets(),
  })
  return { service, runtime, hub, handler }
}

/**
 * 发一条**原样路径**的请求（不经 URL 规范化）。
 *
 * @returns `{ status, headers, body }`；body 是 UTF-8 文本。
 */
function rawGet(base, path, method = 'GET') {
  const { hostname, port } = new URL(base)
  return new Promise((resolve, reject) => {
    const req = request({ hostname, port, path, method }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
      )
    })
    req.on('error', reject)
    req.end()
  })
}

// ── 页面本体 ────────────────────────────────────────────────────────────────

test('task-72：/web/ 直出 index.html（text/html + no-store），且资源都是相对路径', async () => {
  const { handler } = makeDeps()
  await withServer(handler, async (base) => {
    const res = await fetch(base + WEB + '/')
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /^text\/html/)
    assert.equal(res.headers.get('cache-control'), 'no-store', '开发期：改完 web/ 一刷新就该看到')

    const html = await res.text()
    assert.match(html, /<script type="module" src="\.\/main\.js">/)
    assert.match(html, /\.\/vendor\/phaser\/phaser\.esm\.min\.js/, 'importmap 指向 vendor：挂载点必须覆盖它')
    assert.match(html, /\.\/styles\/base\.css/)
  })
})

test('task-72：子文件与 vendor 都能取到，content-type 按扩展名给', async () => {
  const { handler } = makeDeps()
  await withServer(handler, async (base) => {
    const cases = [
      ['/main.js', /^text\/javascript/, 0],
      ['/core/board-layout.js', /^text\/javascript/, 0],
      ['/styles/base.css', /^text\/css/, 0],
      // vendor 是第二个挂载点：前端 1.2MB 的 phaser 与像素素材都在这里。
      ['/vendor/phaser/phaser.esm.min.js', /^text\/javascript/, 1_000_000],
      ['/vendor/microverse/scene/office-colliders.json', /^application\/json/, 0],
      ['/vendor/kenney-mini-characters/Textures/colormap.png', /^image\/png/, 0],
    ]
    for (const [path, type, minBytes] of cases) {
      const res = await fetch(base + WEB + path)
      assert.equal(res.status, 200, `${path} 该被服务`)
      assert.match(res.headers.get('content-type') ?? '', type, `${path} 的 content-type 不对`)
      const bytes = (await res.arrayBuffer()).byteLength
      assert.ok(bytes > minBytes, `${path} 只有 ${bytes} 字节，太小了`)
    }
  })
})

test('task-72：扩展名不在白名单就 404（文件在磁盘上也不许发）', async () => {
  const { handler } = makeDeps()
  await withServer(handler, async (base) => {
    // vendor/phaser/LICENSE 确实存在，但没有扩展名 ⇒ 不服务。
    const res = await fetch(base + WEB + '/vendor/phaser/LICENSE')
    assert.equal(res.status, 404, '存在≠可读：白名单按扩展名判，不按文件在不在')

    const missing = await fetch(base + WEB + '/并没有这个文件.js')
    assert.equal(missing.status, 404)
  })
})

test('task-72：没有结尾斜杠时补一个（否则相对资源会被解析到上一层）', async () => {
  const { handler } = makeDeps()
  await withServer(handler, async (base) => {
    const res = await fetch(base + WEB, { redirect: 'manual' })
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), WEB + '/', '不带斜杠时页面里的 ./vendor/… 会升一层，Phaser 会 404')
  })
})

// ── 越界 ────────────────────────────────────────────────────────────────────

test('task-72：编码过的上跳（..%2f / %2e%2e）一律 403/404，且读不到包外的文件', async () => {
  const { handler } = makeDeps()
  await withServer(handler, async (base) => {
    const attacks = [
      `${WEB}/..%2f..%2fpackage.json`,
      `${WEB}/%2e%2e/package.json`,
      `${WEB}/%2e%2e%2f%2e%2e%2fpackage.json`,
      `${WEB}/..%2f..%2fsrc%2findex.ts`,
    ]
    for (const path of attacks) {
      const res = await rawGet(base, path)
      assert.ok(res.status === 403 || res.status === 404, `${path} 得到 ${res.status}，越界必须是 403/404`)
      assert.ok(
        !res.body.includes('@kpeace/dsh-xcity-runner') && !res.body.includes('devDependencies'),
        `${path} 把包外的文件读出来了`,
      )
    }
  })
})

// ── API 别名 ────────────────────────────────────────────────────────────────

test('task-72：/web/api/* 与 /api/* 走同一套处理器（快照逐字节一致）', async () => {
  const { handler } = makeDeps()
  await withServer(handler, async (base) => {
    const direct = await (await fetch(base + PREFIX + '/api/world')).json()
    const alias = await (await fetch(base + WEB + '/api/world')).json()
    assert.deepEqual(alias, direct, '别名不许是第二份实现——两份逻辑迟早漂移')

    // POST 也走同一条：命令真的被接受，而不是 404。
    const res = await fetch(base + WEB + '/api/command', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command: { kind: 'pause' } }),
    })
    assert.equal(res.status, 200)
    assert.equal((await res.json()).accepted, true)
  })
})

test('task-72：/web/api/events 能建立 SSE（长连接也得走别名）', async () => {
  const { handler } = makeDeps()
  await withServer(handler, async (base) => {
    const res = await fetch(base + WEB + '/api/events')
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)
    assert.match(res.headers.get('cache-control') ?? '', /no-cache/)
    // 主动断开：否则 server.close() 会一直等这条长连接。
    await res.body?.cancel()
  })
})

test('task-72：前缀改写只动 /web/api 这一段', () => {
  assert.equal(rewriteFrontendApi('/web/api/world'), '/api/world')
  assert.equal(rewriteFrontendApi('/web/api'), '/api')
  assert.equal(rewriteFrontendApi('/web/api/team/plan'), '/api/team/plan')
  assert.equal(rewriteFrontendApi('/web/vendor/phaser/x.js'), '/web/vendor/phaser/x.js', '静态资源不许被改写')
  assert.equal(rewriteFrontendApi('/web/apix/world'), '/web/apix/world')
  assert.equal(rewriteFrontendApi('/api/world'), '/api/world')
})

// ── 端口与类型表 ────────────────────────────────────────────────────────────

test('task-72：不注入静态口就不挂 /web/*（headless 场景没有前端可服务）', async () => {
  const service = createPluginState(resolveConfig({ autoStart: false, scene: 'scene.default-town' }))
  service.ensureWorld()
  const runtime = createRuntime({ service, tickMs: 100 })
  const handler = createHandler(PREFIX, { service, runtime, source: createEventHub(), tickMs: 100 })
  await withServer(handler, async (base) => {
    const res = await fetch(base + WEB + '/')
    assert.equal(res.status, 404)
    assert.match((await res.json()).error, /没有匹配的路由/)
  })
})

test('task-72：content-type 表覆盖前端实际会用的类型，其余一律不服务', () => {
  // 没有真实 svg/woff2 文件，直接钉表；有文件的那几张在上面的端到端里已经验过。
  assert.match(contentTypeOf('a.svg') ?? '', /^image\/svg\+xml/)
  assert.match(contentTypeOf('a.woff2') ?? '', /^font\/woff2/)
  assert.match(contentTypeOf('A.PNG') ?? '', /^image\/png/, '扩展名大小写不该影响判定')
  for (const name of ['LICENSE', 'x.exe', 'x.ts', 'x.md']) {
    assert.equal(contentTypeOf(name), null, `${name} 不该被服务`)
  }
})
