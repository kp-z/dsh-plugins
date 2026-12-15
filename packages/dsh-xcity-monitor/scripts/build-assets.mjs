/**
 * 把 tsc 不会处理的资产同步进 lib。
 *
 * 两件东西：
 *   - `src/client/client.js` → `lib/client.iife.js`（宿主通过 `exports['./client']` 加载）；
 *   - `src/client/echartsVendor.js` → `lib/echartsVendor.js`（卡71-2：观测页的图表运行时，
 *     由服务端半体的 `GET /xcity-monitor/vendor/echarts.js` 直出）。
 *
 * 文件不存在时**跳过并警告**，不是失败：服务端半体必须能独立构建
 * （客户端半体/图表 vendor 是另一条写域，任一半先落地都不该把另一半的构建卡住）。
 */
import { copyFile, mkdir } from 'node:fs/promises'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const lib = join(root, 'lib')

/** 需要从 src 同步到 lib 的资产：源相对路径 → 目标文件名。 */
const ASSETS = [
  { from: join(root, 'src', 'client', 'client.js'), to: join(lib, 'client.iife.js'), label: 'client.iife.js' },
  { from: join(root, 'src', 'client', 'echartsVendor.js'), to: join(lib, 'echartsVendor.js'), label: 'echartsVendor.js' },
  { from: join(root, '..', 'dsh-xcity-runner', 'artifacts', 'slowvale-walk.jpg'), to: join(lib, 'slowvale-walk.jpg'), label: 'slowvale-walk.jpg' },
]

await mkdir(lib, { recursive: true })

for (const asset of ASSETS) {
  try {
    await access(asset.from)
  } catch {
    console.warn('[build] 跳过 ' + asset.label + '：' + asset.from.replace(root + '/', '') + ' 还不存在')
    continue
  }
  await copyFile(asset.from, asset.to)
  console.log('[build] ' + asset.label + ' 已同步到 lib')
}
