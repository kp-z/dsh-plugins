/**
 * 把 tsc 不会处理的资产同步进 lib。
 *
 * 三件东西以前是"手工拷过一次、之后靠记得"的：
 * 1. src/vendor/**：原样使用的 vendored 代码（easystar 等）。tsc 只编 .ts，不会带走它们，
 *    少了它寻路 import 直接 ERR_MODULE_NOT_FOUND；
 * 2. src/client/client.js -> lib/client.iife.js：DSH 客户端半体的入口。
 *    这里生成，就不需要再手工维护两份一模一样的文件。
 *
 * 另外**清掉 lib/web**：那是 task-72 内置前端的旧产物（已随 `web/` 源码一起删除）。
 * 构建不删的话，旧副本会一直躺在安装目录里，看着像"还有前端"。
 */
import { cp, mkdir, copyFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const lib = join(root, 'lib')

await mkdir(lib, { recursive: true })
// R561：先清再拷——源里删掉的 vendor 包（phaser / pixi / pixel）不该继续留在 lib 里被发布；
// cp 是增量的，不清就会留着上一版的副本。
await rm(join(lib, 'vendor'), { recursive: true, force: true })
await cp(join(root, 'src', 'vendor'), join(lib, 'vendor'), { recursive: true })
// 内置前端已删除；旧构建留下的 lib/web 必须清掉，否则安装目录里还挂着一份页面副本。
await rm(join(lib, 'web'), { recursive: true, force: true })
await copyFile(join(root, 'src', 'client', 'client.js'), join(lib, 'client.iife.js'))
console.log('[build] vendor + client.iife.js 已同步到 lib（lib/web 已清掉）')
