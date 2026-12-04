/**
 * 把 tsc 不会处理的资产同步进 lib。
 *
 * 现在只有一件：`src/client/client.js` → `lib/client.iife.js`。
 * 客户端半体是宿主通过 `exports['./client']` 加载的 IIFE（不经 tsc），
 * 在构建里生成，就不需要手工维护两份一模一样的文件。
 *
 * 文件不存在时**跳过并警告**，不是失败：服务端半体必须能独立构建
 * （客户端半体是另一条写域，任一半先落地都不该把另一半的构建卡住）。
 */
import { copyFile, mkdir } from 'node:fs/promises'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const lib = join(root, 'lib')
const source = join(root, 'src', 'client', 'client.js')
const target = join(lib, 'client.iife.js')

await mkdir(lib, { recursive: true })
try {
  await access(source)
} catch {
  console.warn('[build] 跳过 client.iife.js：src/client/client.js 还不存在')
  process.exit(0)
}

await copyFile(source, target)
console.log('[build] client.iife.js 已同步到 lib')
