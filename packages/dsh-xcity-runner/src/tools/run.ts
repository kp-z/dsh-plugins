/**
 * `xcity_run`：在角色自己的目录里跑一条命令。
 *
 * ## 为什么需要它而不是宿主的 bash
 *
 * 实测（R712）：agent 作用域根本不继承宿主 bash，restrict 也加不宽。而 GIGAFLOW 这件事
 * 离不开 git clone、python、pip——只给读写的 xcity_files 到不了"开始干活"。
 *
 * ## 边界（硬约束）
 *
 * 1. cwd 必须在自己的工作区里（复用 resolveInArea，.. 绕不出去）；
 * 2. 只跑白名单里的可执行文件；
 * 3. 超时 + 输出上限，超了杀掉并如实说"超时"；
 * 4. 每次调用往 out/commands.log 记一行，事后可复盘。
 *
 * 仍然存在的风险：进程跑在宿主用户下，/tmp 与网络它看得见。这个工具的边界是"防手滑"，
 * 不是"防恶意"——后者要靠容器。
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { resolveInArea } from './files.js'

export const RUN_ALLOWLIST: readonly string[] = [
  'git', 'python', 'python3', 'pip', 'pip3', 'make',
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'find', 'pwd', 'echo',
  'nvidia-smi',
]

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 180_000
const MAX_OUTPUT_CHARS = 16_000

export interface WorkspaceRunPort {
  areaOf(agentSessionId: string): string | null
}

/** 命令的第一个词；带路径的（./x、/bin/sh）一律不支持。 */
export function commandName(command: string): string {
  return command.trim().split(/\s+/)[0] ?? ''
}

export function assertAllowed(command: string): string {
  const name = commandName(command)
  if (name === '') throw new Error('命令是空的。')
  if (!RUN_ALLOWLIST.includes(name)) {
    throw new Error('只允许跑这些命令：' + RUN_ALLOWLIST.join(' / ') + '；收到 ' + JSON.stringify(name) + '。')
  }
  return name
}

export function registerWorkspaceRunTool(ctx: Context, run: WorkspaceRunPort): void {
  ctx.tools.register(
    defineTool({
      name: 'xcity_run',
      description:
        '在你自己的工作区里跑一条命令（有副作用）。只允许 ' + RUN_ALLOWLIST.join('/') + '；' +
        'cwd 相对你自己的目录，默认 repo。用于 git clone、看代码、跑 python；超时会杀掉并如实报超时。',
      parameters: {
        command: { type: 'string', required: true, description: '要跑的命令，例如 "git clone <url> ."' },
        cwd: { type: 'string', description: '相对自己工作区的目录，默认 repo。' },
        timeoutMs: { type: 'number', description: '超时毫秒，默认 60000，上限 180000。' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const sessionId = exec.agent?.id
        if (typeof sessionId !== 'string' || sessionId === '') {
          throw new Error('xcity_run 只能由已绑定的角色会话调用：执行上下文里没有 agent id。')
        }
        const area = run.areaOf(sessionId)
        if (area === null) throw new Error('这个会话没有工作区（不在花名册里）。')

        const command = String(args.command ?? '')
        assertAllowed(command)
        const relCwd = typeof args.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd.trim() : 'repo'
        const cwd = resolveInArea(area, relCwd)
        const asked = typeof args.timeoutMs === 'number' ? args.timeoutMs : DEFAULT_TIMEOUT_MS
        const timeoutMs = Math.min(Math.max(asked, 1000), MAX_TIMEOUT_MS)

        const startedAt = Date.now()
        const result = await new Promise<{ code: number | null; out: string; timedOut: boolean }>((resolve) => {
          const child = spawn(command, [], { cwd, shell: '/bin/bash', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
          let out = ''
          let timedOut = false
          const timer = setTimeout(() => {
            timedOut = true
            child.kill('SIGKILL')
          }, timeoutMs)
          const collect = (chunk: Buffer): void => {
            if (out.length < MAX_OUTPUT_CHARS) out += chunk.toString('utf8')
          }
          child.stdout.on('data', collect)
          child.stderr.on('data', collect)
          child.on('error', (error: Error) => {
            clearTimeout(timer)
            resolve({ code: null, out: out + '\n[spawn 失败] ' + error.message, timedOut })
          })
          child.on('close', (code: number | null) => {
            clearTimeout(timer)
            resolve({ code, out, timedOut })
          })
        })

        const elapsed = Date.now() - startedAt
        try {
          mkdirSync(join(area, 'out'), { recursive: true })
          appendFileSync(
            join(area, 'out', 'commands.log'),
            new Date().toISOString() + ' cwd=' + relCwd + ' code=' + String(result.code) +
              (result.timedOut ? ' TIMEOUT' : '') + ' ms=' + String(elapsed) + ' cmd=' + command + '\n',
          )
        } catch { /* 记账失败不拦这次执行 */ }

        const body = result.out.length > MAX_OUTPUT_CHARS
          ? result.out.slice(0, MAX_OUTPUT_CHARS) + '\n…（输出超过 ' + String(MAX_OUTPUT_CHARS) + ' 字符，已截断）'
          : result.out
        const head = result.timedOut
          ? '超时（' + String(timeoutMs) + 'ms）被杀了，下面的输出可能不完整。'
          : '退出码 ' + String(result.code) + '，用时 ' + String(elapsed) + 'ms。'
        return [head, 'cwd: ' + relCwd, body.trim() === '' ? '（没有输出）' : body].join('\n')
      },
    }),
  )
}
