/**
 * R700：每个 Agent 自己的工作区（用户要求：workspace 里每人一个小 workspace，再分配置）。
 *
 * 为什么单独一个模块：这件事有两个使用方（工单提示、短信提示）和一个生命周期
 *（启动时建好、缺了随时补）。写在 prompt 里就会变成两处各说一套。
 *
 * 目录约定（**只加目录，不加状态、不进存档**）：
 *
 *   workspace/agents/<agentId>/
 *     repo/     clone 下来的代码（GIGAFLOW 之类）
 *     config/   这个人的训练配置、超参、实验开关
 *     notes/    研究笔记、读代码的结论
 *     out/      产物：日志、检查点清单、报告
 *     README.md 一页说明（第一次创建时写，之后不覆盖——人会改它）
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const AGENT_WORKSPACE_DIRS = ['repo', 'config', 'notes', 'out'] as const

/** 合法的 agentId → 目录名（只留安全字符，防目录穿越）。 */
function safeId(agentId: string): string {
  const cleaned = agentId.replace(/[^A-Za-z0-9_.-]/g, '_')
  return cleaned === '' ? 'unknown' : cleaned
}

/** 这个 agent 的工作区绝对路径；`root` 为空表示没配工作区（返回 null，不编路径）。 */
export function agentAreaOf(workspaceRoot: string | undefined | null, agentId: string): string | null {
  if (workspaceRoot === undefined || workspaceRoot === null || workspaceRoot === '') return null
  return join(resolve(workspaceRoot), 'agents', safeId(agentId))
}

/**
 * 建好（幂等）。返回路径，失败也返回路径——调用方要能把"用哪儿"写进提示词，
 * 建目录失败会在真正写文件时报出来，不在这里吞。
 */
export function ensureAgentArea(workspaceRoot: string | undefined | null, agentId: string, name?: string): string | null {
  const area = agentAreaOf(workspaceRoot, agentId)
  if (area === null) return null
  try {
    mkdirSync(area, { recursive: true })
    for (const dir of AGENT_WORKSPACE_DIRS) mkdirSync(join(area, dir), { recursive: true })
    const readme = join(area, 'README.md')
    if (!existsSync(readme)) {
      writeFileSync(readme, [
        '# ' + (name ?? agentId) + ' 的工作区',
        '',
        '| 目录 | 放什么 |',
        '| --- | --- |',
        '| `repo/` | clone 下来的代码（例如 GIGAFLOW），这里是你的树，别人不该改 |',
        '| `config/` | 你自己的训练配置、超参、实验开关 |',
        '| `notes/` | 读代码/读论文的结论，写给明天的自己看 |',
        '| `out/` | 产物：日志、检查点清单、报告 |',
        '',
        '规矩：只在自己的目录里写东西；要用别人的成果，读它的 `out/`，不要改它。',
        '',
      ].join('\n'), 'utf8')
    }
  } catch { /* 建不出来在写的时候会报；这里不拦启动 */ }
  return area
}