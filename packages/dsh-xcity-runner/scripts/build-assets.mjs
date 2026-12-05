/**
 * 把 tsc 不会处理的资产同步进 lib。
 *
 * 三件东西以前是"手工拷过一次、之后靠记得"的：
 * 1. src/vendor/**：原样使用的 vendored 代码（easystar 等）。tsc 只编 .ts，不会带走它们，
 *    少了它寻路 import 直接 ERR_MODULE_NOT_FOUND；
 * 2. src/client/client.js -> lib/client.iife.js：DSH 客户端半体的入口。
 *    这里生成，就不需要再手工维护两份一模一样的文件；
 * 3. web/** -> lib/web/**（task-72）：内置前端本体，运行插件直接把它服务出去
 *    （`/agent-world/web/`）。与 vendor 同理：tsc 不碰 .js/.html/.css 这些静态文件。
 */
import { cp, mkdir, copyFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const lib = join(root, 'lib')

await mkdir(lib, { recursive: true })
await cp(join(root, 'src', 'vendor'), join(lib, 'vendor'), { recursive: true })
// 先清空再拷：web/ 改名/删文件之后，lib/web 里留着的旧副本会被静态服务照样发出去
// （表现为"改了没生效"或引用到一个已删除的文件）。整棵目录重拷最省心。
await rm(join(lib, 'web'), { recursive: true, force: true })
await cp(join(root, 'web'), join(lib, 'web'), { recursive: true })
await copyFile(join(root, 'src', 'client', 'client.js'), join(lib, 'client.iife.js'))
console.log('[build] vendor + web + client.iife.js 已同步到 lib')
