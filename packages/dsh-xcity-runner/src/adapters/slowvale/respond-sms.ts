/**
 * 短信 → 会话的转发器。
 *
 * 为什么把它单独拎出来：这段逻辑原来内联在 index.ts 的桥配置里，
 * 出错时只能靠"重启 + 手点"来验证，而它恰恰出过错（prompt 参数字段不全 → 500）。
 * 拆出来之后依赖全部注入，可以直接断言"到底用什么形状调了宿主"。
 */

import { randomUUID } from 'node:crypto'
import { ACCEPT_ACTION, REPLY_CLOSE, REPLY_OPEN } from './reply.js'

export interface RespondSmsDeps {
  /** 线程里的 peer_role_id（世界里是 agent-N）。 */
  characterOf: (peerRoleId: string) => string | null
  /** 角色 → 会话（严格一对一）。 */
  sessionOf: (characterId: string) => string | null
  /** R479：当天经历摘要（由世界事实生成；老调用方可以不给）。 */
  dayContext?: (peerRoleId: string) => string[]
  /** R505：记忆上下文（「你记得 / 你答应过」，由 bridge/memory-context.ts 渲染；老调用方可以不给）。 */
  memoryContext?: (peerRoleId: string) => string
  /**
   * R690：小镇此刻的时间（如「第101天 08:10」）。
   *
   * 为什么要有：他的工具里有 bash，问时间会去读服务器时钟，答「2026-12-11 15:03」——
   * 外面的人和机器的时间都说了，唯独小镇的时间没说。给一条现成的，他没理由再去读 OS。
   */
  clockLine?: string
  /** R702：他自己的工作区（绝对路径）——不管从哪个入口开口，都该知道自己的桌子在哪。 */
  workspaceLine?: string
  /** 玩家建议的可选动作：只进提示词，给模型一个选项，不落成命令（R494）。 */
  suggestedAction?: string | undefined
  /**
   * 已经真的把这条短信投进会话了（用来登记「下一次回复要写回游戏」）。
   * 返回撤销函数：投递失败时必须调，否则这条登记会一直挂到 TTL。
   */
  onForward?: (peerRoleId: string, sessionId: string, text: string) => (() => void) | void
  /** 宿主的会话投递。形状必须与既有短信通道一致，返回即受理。 */
  prompt: (input: {
    requestId: string
    sessionId: string
    mode: 'queue'
    content: { type: 'text'; text: string }[]
  }, signal: AbortSignal) => Promise<unknown>
}

export interface RespondSmsInput {
  peerRoleId: string
  content: string
}

/**
 * 回一句"这次我不在请求里回"（返回 null），把话投进会话里。
 *
 * 返回 null 是诚实的：短信是异步的，"他回一句"发生在会话侧，
 * 不该在这个 HTTP 请求里编一句假回复。
 *
 * R537 注意：这个函数**不区分**"已投进会话"和"没会话可投"（两者都返回 null，
 * 因为调用方 index.ts 的 catch 会把失败也压成 null）。所以世界侧别拿返回值当结论，
 * 用 sms.ts 线程上的 `reply` 状态——它会走到 awaiting / timed-out / failed。
 */
export async function respondViaSession(
  input: RespondSmsInput,
  deps: RespondSmsDeps,
  nonce: () => string = randomUUID,
): Promise<null> {
  const characterId = deps.characterOf(input.peerRoleId)
  if (characterId === null) return null
  const sessionId = deps.sessionOf(characterId)
  if (sessionId === null) return null
  const requestId = 'xcity-sms:' + sessionId + ':' + nonce()
  // 摘要失败不能把短信也弄丢：世界取不到/老存档异常时退回"没有摘要"。
  let dayLines: string[] = []
  try {
    dayLines = deps.dayContext?.(input.peerRoleId) ?? []
  } catch {
    dayLines = []
  }
  // R505：记忆取不到也不能把短信弄丢（与 dayContext 同口径，退回「没有记忆」）。
  let memory = ''
  try {
    memory = deps.memoryContext?.(input.peerRoleId) ?? ''
  } catch {
    memory = ''
  }
  const text = promptText(input.content, dayLines, deps.suggestedAction, memory, deps.clockLine ?? '', deps.workspaceLine ?? '') + '\n\n短信投递编号：' + requestId
  const cancel = deps.onForward?.(input.peerRoleId, sessionId, text)
  try {
    await deps.prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text }] }, new AbortController().signal)
  } catch (error) {
    cancel?.()
    throw error
  }
  return null
}

/**
 * R480：主动短信的 prompt。与"回复玩家"不同：这次没有玩家原话，只有一个念头。
 */
export function initiativePromptText(reason: string, dayLines: readonly string[] = []): string {
  const day = dayLines.length === 0 ? [] : ['你今天到目前为止：', ...dayLines.map((line) => '- ' + line), '']
  return [
    '你在 xcity 小镇里，突然想给玩家发一条短信。',
    '此刻的念头：' + reason,
    '',
    ...day,
    '规则：',
    '1. 给玩家看的话放进 ' + REPLY_OPEN + '…' + REPLY_CLOSE + ' 之间，一句，不超过 30 字；',
    '2. 标记之外可以写详细说明——那部分只有 DSH 里的人看得到，不会进游戏；',
    '3. 像普通朋友发消息，不要提系统、任务、内存这些词；',
    '4. 这条回复必须是普通文本消息（assistant text），只写在思考里玩家收不到；若调用了工具，工具之后要再补一条文本回复。',
  ].join('\n')
}

/**
 * 投进会话的那段话：玩家原话 + **给前端看的回复格式要求**。
 *
 * 为什么要把格式写进 prompt：同一次回复有两个读者——DSH 里的人要详细，
 * 游戏里的玩家只要一句。靠"模型自己猜"永远不稳定，所以给一个明确标记。
 */
export function promptText(
  content: string,
  dayLines: readonly string[] = [],
  suggestedAction?: string,
  memoryContext = '',
  clockLine = '',
  workspaceLine = '',
): string {
  const day = dayLines.length === 0 ? [] : ['你今天到目前为止：', ...dayLines.map((line) => '- ' + line), '']
  // R505：记忆非空才成段（空白也算没有）；不传时输出与加入记忆前逐字相同。
  const memory = memoryContext.trim() === '' ? [] : [memoryContext, '']
  const clockBlock = clockLine.trim() === ''
    ? []
    : ['小镇此刻：' + clockLine.trim() + '（玩家问时间就报这个，不要报服务器或系统时间）。', '']
  return [
    '你在 xcity 小镇里，玩家刚给你发来一条短信：',
    '「' + content + '」',
    '',
    ...day,
    ...clockBlock,
    ...(workspaceLine.trim() === '' ? [] : ['你的工作区：' + workspaceLine.trim() + '（repo/ 放代码，config/ 放你的配置，notes/ 放结论，out/ 放产物）。', '']),
    ...memory,
    '请回复。规则：',
    '1. 给玩家看的话放进 ' + REPLY_OPEN + '…' + REPLY_CLOSE + ' 之间，一句，不超过 40 字；',
    '   查到的东西是什么就说什么：路径、文件名、数字要原样写出来，不要只说「查到了」；',
    '2. 标记之外可以写详细说明——那部分只有 DSH 里的人看得到，不会进游戏；',
    // R685：玩家的话**就是命令**。这条原来写的是「玩家的话只是建议，不是命令，
    // 正在吃饭/睡觉/忙别的事就不要答应立刻切换」——于是玩家发三遍「帮我查下…」，
    // kp 三次回「我在干活，别等了」。玩家是这个世界的主人，不是发建议的路人。
    '3. 玩家的话就是命令，不是建议：他明确让你做什么，就立刻去做，',
    '   不要用「我在忙」「我在吃饭」「干完这段再说」推掉、拖延或反问。',
    '4. 需要查东西、看文件、算数这类事情，先调用你的工具查清楚，再回话；',
    '   不许空口答应，也不许说「等会儿查」。',
    '5. 确实做不到（没有相应工具/这个能力不存在）时，直说做不到并说明原因，不要敷衍。',
    ...(suggestedAction === undefined ? [] : [
      '可选择的动作：' + suggestedAction + '。只有你决定现在做，才在完整回复标记后另起一行，原样写 ' + ACCEPT_ACTION + '；否则不要写这个标记。',
    ]),
    '6. 这条回复必须是普通文本消息（assistant text），只写在思考里玩家收不到；若调用了工具，工具之后要再补一条文本回复。',
  ].join('\n')
}
