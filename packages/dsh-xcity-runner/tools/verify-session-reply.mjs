#!/usr/bin/env node
/**
 * task-81：从 DSH 会话日志里把"模型到底回了什么"捞出来（只读）。
 *
 * 为什么需要它：短信回复走的是会话那一路，玩家在游戏里看到的只有 <xcity-reply> 里那一句，
 * 而"他没回""他回错""token 到底花了多少"都只能从会话日志回答。云端部署没有 zstd 命令
 * （which zstd → not found），所以**不调用任何系统解压器**：zstd 帧由 Node 的
 * zlib.zstdDecompressSync 逐帧解（Node ≥ 22.15 / 23.8 才有；没有就说"未验证"）。
 *
 * ## 会话日志的形状（实测，Node v24.9.0 / DSH 0.2.x）
 *
 * $DSH_HOME/sessions/<workspace-slug>/<sessionId>/session.v4.jsonl.zstd，
 * 内容是**追加写的多个 zstd 帧**拼接——一次性 zstdDecompressSync 只会解出第一帧
 * （实测 29 帧里只拿到 166 字节），所以这里按帧魔数切开逐帧解。
 * 解压后一行一个 JSON 事件；模型回复在 assistant/message：
 *   data.message.content[]  → type='text' 的 text 就是回复原文（含 <xcity-reply> 标记）
 *   data.message.source     → { provider, model }
 *   data.usage              → { inputTokens, outputTokens, totalTokens, cacheReadTokens }
 *
 * ## 解不出来就说解不出来
 *
 * 缺 zstd 支持、帧损坏、日志正在写导致半行——都不猜：逐项计数，并在结尾明确打印
 * 「该环节未验证」。宁可少一行结论，也不要编一个看起来成立的 token 数。
 *
 * 用法：
 *   node tools/verify-session-reply.mjs                       # 最近一个有过模型回复的会话，最后 3 条
 *   node tools/verify-session-reply.mjs --session rolechen    # 按会话 id 片段挑
 *   node tools/verify-session-reply.mjs --home /mnt/data/xcity-cloud/home --limit 5
 *   node tools/verify-session-reply.mjs --json                # 机器可读
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'

/** zstd 帧魔数（小端 0xFD2FB528）。 */
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd]
/** 目录递归上限：sessions/<slug>/<sessionId>/file 三层，留一点余量。 */
const MAX_DEPTH = 3

function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name)
  if (index === -1) return fallback
  const value = process.argv[index + 1]
  return value === undefined || value.startsWith('--') ? true : value
}

const home = String(arg('home', process.env['DSH_HOME'] ?? join(homedir(), '.dsh')))
const sessionFilter = arg('session', null)
const limit = Math.max(1, Number(arg('limit', 3)) || 3)
const asJson = process.argv.includes('--json')

/** 递归找会话日志（压缩与未压缩都算；同一会话优先压缩那份）。 */
async function findLogs(dir, depth = 0, out = []) {
  if (depth > MAX_DEPTH) return out
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await findLogs(full, depth + 1, out)
      continue
    }
    if (!entry.name.endsWith('.jsonl') && !entry.name.endsWith('.jsonl.zstd')) continue
    try {
      out.push({ path: full, mtimeMs: (await stat(full)).mtimeMs })
    } catch {
      // 扫描途中被删/改名：跳过。
    }
  }
  return out
}

/** 同一会话的压缩/未压缩两份只留一份（压缩优先，与 usage/token-usage.ts 同口径）。 */
function dedupe(logs) {
  const bySession = new Map()
  for (const log of logs) {
    const key = log.path.endsWith('.zstd') ? log.path.slice(0, -'.zstd'.length) : log.path
    const existing = bySession.get(key)
    if (existing === undefined || (!existing.path.endsWith('.zstd') && log.path.endsWith('.zstd'))) {
      bySession.set(key, log)
    }
  }
  return [...bySession.values()]
}

/** 按帧魔数切分（追加日志 = 多个帧拼接；整块解只拿得到第一帧）。 */
function splitZstdFrames(buffer) {
  const starts = []
  for (let i = 0; i + 3 < buffer.length; i += 1) {
    if (
      buffer[i] === ZSTD_MAGIC[0] && buffer[i + 1] === ZSTD_MAGIC[1] &&
      buffer[i + 2] === ZSTD_MAGIC[2] && buffer[i + 3] === ZSTD_MAGIC[3]
    ) starts.push(i)
  }
  const frames = []
  for (let index = 0; index < starts.length; index += 1) {
    const end = index + 1 < starts.length ? starts[index + 1] : buffer.length
    frames.push(buffer.subarray(starts[index], end))
  }
  return frames
}

/**
 * 读一篇日志。返回 { text, frames, badFrames, reason }：
 * reason !== null 表示"这篇没解出来"，调用方据此报未验证，而不是当成 0 条回复。
 */
async function readLog(log) {
  if (!log.path.endsWith('.zstd')) {
    try {
      return { text: await readFile(log.path, 'utf8'), frames: 0, badFrames: 0, reason: null }
    } catch (error) {
      return { text: '', frames: 0, badFrames: 0, reason: '读不了：' + String(error.message ?? error) }
    }
  }
  if (typeof zlib.zstdDecompressSync !== 'function') {
    return {
      text: '',
      frames: 0,
      badFrames: 0,
      reason: '这个 Node（' + process.version + '）没有 zlib.zstdDecompressSync，且不依赖系统 zstd',
    }
  }
  let buffer
  try {
    buffer = await readFile(log.path)
  } catch (error) {
    return { text: '', frames: 0, badFrames: 0, reason: '读不了：' + String(error.message ?? error) }
  }
  const frames = splitZstdFrames(buffer)
  const chunks = []
  let badFrames = 0
  for (const frame of frames) {
    try {
      chunks.push(zlib.zstdDecompressSync(frame))
    } catch {
      // 最后一帧可能正在写（截断）；中间帧坏了也照样跳，不猜内容。
      badFrames += 1
    }
  }
  if (frames.length === 0) return { text: '', frames: 0, badFrames: 0, reason: '没有 zstd 帧（空文件或格式不符）' }
  // 一帧都解不出来 → 这篇就是没验证，别拿空文本冒充"他没有回复"。
  if (chunks.length === 0) {
    return { text: '', frames: frames.length, badFrames, reason: frames.length + ' 帧全部解压失败' }
  }
  return { text: Buffer.concat(chunks).toString('utf8'), frames: frames.length, badFrames, reason: null }
}

/** assistant/message 里纯文本块拼起来（与 bridge 的 textOfBlocks 同口径）。 */
function textOf(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '')
    .map((block) => block.text.trim())
    .join('\n\n')
}

/** usage：provider 真值优先（data.usage），兼容 data.message.usage。 */
function usageOf(event) {
  const raw = event?.data?.usage ?? event?.data?.message?.usage ?? null
  if (raw === null || typeof raw !== 'object') return null
  const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
  return {
    input: count(raw.inputTokens),
    output: count(raw.outputTokens),
    cacheRead: count(raw.cacheReadTokens),
    total: count(raw.totalTokens),
  }
}

/** 解析日志文本 → 事件数组（坏行计数）。 */
function parseLines(text) {
  const events = []
  let badLines = 0
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      events.push(JSON.parse(line))
    } catch {
      // 日志正在写导致半行：跳过并计数。
      badLines += 1
    }
  }
  return { events, badLines }
}

/** 一个会话的 assistant 回复（跳过 reasoning / tool-call，只留他对玩家说的话）。 */
function repliesOf(events) {
  const replies = []
  for (const event of events) {
    if (event?.type !== 'assistant/message') continue
    const message = event.data?.message ?? {}
    const text = textOf(message)
    if (text === '') continue
    replies.push({
      at: typeof event.time === 'number' ? new Date(event.time).toISOString() : null,
      model: message?.source?.model ?? null,
      provider: message?.source?.provider ?? null,
      text,
      usage: usageOf(event),
    })
  }
  return replies
}

const logs = dedupe(await findLogs(join(home, 'sessions')))
  .filter((log) => (sessionFilter === null ? true : log.path.includes(String(sessionFilter))))
  .sort((left, right) => right.mtimeMs - left.mtimeMs)

const result = {
  home,
  sessionFilter,
  scanned: 0,
  session: null,
  path: null,
  verified: false,
  reason: null,
  replies: [],
  frames: 0,
  badFrames: 0,
  badLines: 0,
}

if (logs.length === 0) {
  result.reason =
    '在 ' + join(home, 'sessions') + ' 下没找到会话日志' +
    (sessionFilter === null ? '' : '（筛选：' + String(sessionFilter) + '）')
} else {
  for (const log of logs) {
    result.scanned += 1
    const read = await readLog(log)
    if (read.reason !== null) {
      // 记住失败原因：全都没有回复时，结论必须是"没解出来"，不是"他没说话"。
      result.reason = log.path + '：' + read.reason
      continue
    }
    const { events, badLines } = parseLines(read.text)
    const replies = repliesOf(events)
    if (replies.length === 0) continue
    // 会话 id = 日志所在目录名（DSH 的会话 id）。
    result.session = log.path.split('/').slice(-2, -1)[0] ?? null
    result.path = log.path
    result.verified = true
    result.reason = null
    result.replies = replies.slice(-limit)
    result.frames = read.frames
    result.badFrames = read.badFrames
    result.badLines = badLines
    break
  }
  if (!result.verified && result.reason === null) {
    result.reason = '读到的会话日志里没有 assistant 文本（这些都还没有模型回复）'
  }
}

if (asJson) {
  console.log(JSON.stringify(result, null, 2))
} else {
  console.log('DSH home      : ' + home)
  console.log('扫描会话文件  : ' + result.scanned + (result.session === null ? '' : '（命中：' + result.session + '）'))
  if (result.verified) {
    console.log('日志          : ' + result.path)
    console.log('解压          : ' + result.frames + ' 帧' + (result.badFrames === 0 ? '，全解' : '，坏 ' + result.badFrames + ' 帧'))
    if (result.badLines > 0) console.log('坏行          : ' + result.badLines + '（日志正在写，已跳过）')
    const latest = result.replies.at(-1) ?? {}
    console.log('模型          : ' + (latest.provider ?? '(未知)') + ' / ' + (latest.model ?? '(未知)'))
    console.log('回复条数      : ' + result.replies.length + '（取最近 ' + limit + ' 条）')
    for (const reply of result.replies) {
      const usage = reply.usage
      const tokens = usage === null
        ? '无 usage（该条 token 未验证）'
        : 'in=' + usage.input + ' out=' + usage.output + ' cacheRead=' + usage.cacheRead + ' total=' + usage.total
      console.log('')
      console.log('── ' + (reply.at ?? '(无时间)') + ' · ' + tokens)
      console.log(reply.text)
    }
  } else {
    console.log('会话回复      : 该环节未验证 —— ' + result.reason)
    process.exitCode = 2
  }
}
