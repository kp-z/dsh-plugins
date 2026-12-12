/**
 * `xcity_files`：角色自己的那棵树上的一双手。
 *
 * ## 为什么要有它
 *
 * 实测（R712）：agent 作用域只继承 `xcity_*` 与 `team_task_*`，宿主的 read/write/bash
 * **从来没进过这个作用域**；而 `tools.restrict()` 只要有一个名字不认识就整批作废。
 * 于是"每人一个工作区、clone 代码、写配置"这些事在角色那边一步也做不到。
 *
 * 与其等宿主开作用域，不如自己给一双手：**路径锁死在 `agents/<你的 id>/` 里面**。
 *
 * ## 边界（这是这个工具唯一重要的部分）
 *
 * - 只接受**相对路径**，绝对路径直接拒；
 * - 解析后的真实路径必须仍在自己的工作区内（`..` 绕不出去）；
 * - 读有大小上限，列表有数量上限；
 * - 不存在 `delete` / `move`：这个阶段不需要，少一个操作就少一处风险。
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

/** 单次读写的上限：够放配置和笔记，不至于把整个模型塞进上下文。 */
const MAX_READ_BYTES = 256 * 1024
const MAX_LIST_ENTRIES = 200

export interface WorkspaceFilesPort {
  /** 这个会话自己的工作区绝对路径；不属于任何角色时返回 null。 */
  areaOf(agentSessionId: string): string | null
}

/** 把「相对路径」解析进 area 里，绕出去就抛。 */
export function resolveInArea(area: string, relativePath: string): string {
  const rel = relativePath.trim()
  if (rel.startsWith('/') || rel.startsWith('\\')) {
    throw new Error('只接受相对路径：这个工具只能在你自己的工作区里活动。')
  }
  const root = resolve(area)
  const target = resolve(root, rel === '' ? '.' : rel)
  if (target !== root && !target.startsWith(root + sep)) {
    throw new Error('路径跑到工作区外面了，拒绝。相对路径里不要带 ..')
  }
  return target
}

export function registerWorkspaceFilesTool(ctx: Context, files: WorkspaceFilesPort): void {
  ctx.tools.register(
    defineTool({
      name: 'xcity_files',
      description:
        '在你**自己的工作区**里读、写、列目录（有副作用：write 会落盘）。' +
        '路径一律相对你的工作区根，例如 repo/README.md、notes/todo.md。' +
        '看不到别人目录，也删不了东西。想看自己在哪、里面有什么，就 op=list 且 path 留空。',
      parameters: {
        op: { type: 'string', required: true, description: 'list / read / write' },
        path: { type: 'string', description: '相对工作区的路径；list 时留空表示根目录。' },
        content: { type: 'string', description: 'write 时要写的内容。' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const sessionId = exec.agent?.id
        if (typeof sessionId !== 'string' || sessionId === '') {
          throw new Error('xcity_files 只能由已绑定的角色会话调用：执行上下文里没有 agent id。')
        }
        const area = files.areaOf(sessionId)
        if (area === null) {
          throw new Error('这个会话没有工作区（不在花名册里）。先在 xcity_status 里确认你是谁。')
        }
        const op = String(args.op ?? '').trim()
        const rel = typeof args.path === 'string' ? args.path : ''
        const target = resolveInArea(area, rel)

        if (op === 'list') {
          if (!statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
            throw new Error('要列的是目录，但 ' + (rel === '' ? '工作区根' : rel) + ' 不是目录（或不存在）。')
          }
          const entries = readdirSync(target, { withFileTypes: true })
            .slice(0, MAX_LIST_ENTRIES)
            .map((entry) => (entry.isDirectory() ? entry.name + '/' : entry.name))
          return ['工作区：' + area, '当前目录：' + (rel === '' ? '.' : rel), '', ...entries].join('\n')
        }

        if (op === 'read') {
          const stat = statSync(target, { throwIfNoEntry: false })
          if (stat === undefined || !stat.isFile()) throw new Error('没有这个文件：' + rel)
          if (stat.size > MAX_READ_BYTES) {
            throw new Error('文件太大（' + String(stat.size) + ' 字节，上限 ' + String(MAX_READ_BYTES) + '）。')
          }
          return readFileSync(target, 'utf8')
        }

        if (op === 'write') {
          const content = typeof args.content === 'string' ? args.content : ''
          mkdirSync(dirname(target), { recursive: true })
          writeFileSync(target, content, 'utf8')
          return '已写入 ' + join(relative(area, target)) + '（' + String(Buffer.byteLength(content, 'utf8')) + ' 字节）。'
        }

        throw new Error('op 只能是 list / read / write，收到 ' + JSON.stringify(op) + '。')
      },
    }),
  )
}
