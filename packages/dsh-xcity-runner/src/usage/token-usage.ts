/**
 * token 用量（task-68）。**只读**：只读 DSH 会话日志，不写任何文件。
 *
 * ## 为什么要在这一侧算
 *
 * token 数在 DSH 的会话日志里（`assistant/message` 的 `data.usage`），而云端是**另一台机器**：
 * 监控面板在本地、日志在云端，面板不可能去读别人的硬盘。所以由**跑在那一侧**的运行插件
 * 自己扫、自己算，再经 HTTP 暴露出去（`GET /agent-world/api/tokens`）。
 *
 * ## 口径与 `tools/measure-tokens.mjs` 逐项一致
 *
 * - 优先 provider 真实 usage（`assistant/message` 的 `data.usage`；`data.message.usage` 也认）；
 * - 只有**没带 usage 的轮次**（如 interrupted）才按 `chars / 4` 估算，并计入 `turnsEstimated`；
 * - `billableTokens = inputTokens + outputTokens + estimatedTokens`（**不含** cacheRead，
 *   cacheRead 单独一行报）——provider 的 `inputTokens` 本来就不含缓存命中。
 *
 * 改口径必须两处一起改：`test/token-usage.test.js` 用同一份夹具钉住了期望值。
 *
 * ## 数据源
 *
 * `$DSH_HOME/sessions/<workspace-slug>/<sessionId>/session.v4.jsonl.zstd`（`zstd -dc` 解）
 * 与未压缩的 `*.jsonl`。同一会话两样都在时**只读一份**（压缩优先），否则会算两遍。
 *
 * ## 失败要显式，但不要 500
 *
 * zstd 不在 PATH、文件坏、日志正在写导致半行——都只**跳过并计数**（`unreadableFiles` /
 * `badLines`）。这类失败是常态（云端可能没装 zstd），把它变成 500 会让面板整张卡消失；
 * 而隐瞒它会让"0 token"看起来像事实。计数是第三条路：降级但可查。
 */
import { execFile } from 'node:child_process'
import * as zlib from 'node:zlib'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** zstd 帧魔数（0xFD2FB528，小端写入）。多帧追加写的日志要靠它切开。 */
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/**
 * 逐帧解压 zstd（R577）。
 *
 * 为什么不用 `zstdDecompressSync(buf)` 一把梭：它只解**第一帧**，而 DSH 的会话日志
 * 是每批追加一帧，后面的内容会被静默丢掉（云端实测：56KB 文件只解出 166 字节）。
 *
 * 返回 null 表示"这篇读不了"（Node 没有内置 zstd、文件坏、解出超过上限），由调用方计数。
 */
export function decompressFrames(raw: Buffer): string | null {
  const zstd = (zlib as unknown as { zstdDecompressSync?: (input: Buffer) => Buffer }).zstdDecompressSync
  if (typeof zstd !== 'function') return null
  const parts: Buffer[] = []
  let offset = 0
  let total = 0
  while (offset < raw.length) {
    const next = raw.indexOf(ZSTD_MAGIC, offset + 4)
    const end = next === -1 ? raw.length : next
    try {
      const chunk = zstd(raw.subarray(offset, end))
      total += chunk.length
      if (total > MAX_BUFFER) return null
      parts.push(chunk)
    } catch {
      // 单帧坏（正在写）不该让整篇作废：跳过这帧继续。
    }
    if (next === -1) break
    offset = next
  }
  return parts.length === 0 ? null : Buffer.concat(parts).toString('utf8')
}

/** 与 measure-tokens 同一个常量：缺 usage 时的 chars/4 估算口径。 */
const CHARS_PER_TOKEN = 4
/** 单次扫描的文件上限：云端会话可能上千，一次全读会把端点拖死。 */
const MAX_FILES = 500
/** 结果缓存（ms）。面板 30s 轮询一次，扫日志比轮询贵得多。 */
const CACHE_MS = 30_000
/** 解压上限：实测会话日志几十 MB 撑死，超了就当读不了（计数，不抛）。 */
const MAX_BUFFER = 64 * 1024 * 1024
/** 目录递归上限：`sessions/<slug>/<sessionId>/file` 三层，留一点余量。 */
const MAX_DEPTH = 4
/** 解压并发：zstd 是子进程，串行 500 个要好几秒。 */
const READ_CHUNK = 8

/** 统计窗口。 */
export type TokenWindow = '24h' | 'all'

/** 一份 token 用量快照（`GET /api/tokens` 的响应体）。 */
export interface TokenUsageReport {
  /** 主口径：新增计费量 = input + output + 估算（不含 cacheRead）。 */
  billableTokens: number
  /** provider 口径的未命中缓存提示词 token。 */
  inputTokens: number
  outputTokens: number
  /** 命中上下文缓存的提示词 token。**不进** billableTokens，单独报。 */
  cacheReadTokens: number
  /** assistant 消息条数（= 模型调用次数）。 */
  turns: number
  /** 带 provider usage 的轮次（真值）。 */
  turnsWithUsage: number
  /** 没带 usage、按 chars/4 兜底的轮次。 */
  turnsEstimated: number
  /** 窗口小时数；`all` 没有窗口，是 null。 */
  windowHours: number | null
  /** 窗口起点（ISO）；`all` 是 null。 */
  since: string | null
  /** 统计时刻（ISO）。 */
  until: string
  /** 真正读过的日志文件数。 */
  scannedFiles: number
  /** **窗口内**的日志文件数；`scannedFiles < totalFiles` 说明被上限截断。 */
  totalFiles: number
  /** 解析不了的行数（截断/正在写）。 */
  badLines: number
  /** 读不了的文件数（zstd 缺失、文件损坏、超过解压上限）。 */
  unreadableFiles: number
}

/**
 * 一个会话的用量（R579）。
 *
 * ## 为什么按会话拆
 *
 * 报表要按**角色**聚合，而「会话 ↔ 角色」的对应在绑定表里（xcity/bindings.json），
 * 日志里没有。所以这一层只回答「每个会话花了多少」，映射留给上层——
 * 两件事分开，谁都不必知道对方的细节。
 */
export interface SessionUsageRow {
  /** DSH 会话 id：就是日志所在的目录名。 */
  sessionId: string
  /** assistant 消息条数（= 模型调用次数）。 */
  calls: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  /** 缺 usage 的轮次按 chars/4 估出来的量。 */
  estimatedTokens: number
  /** 与 TokenUsageReport.billableTokens 同口径：input + output + 估算（不含 cacheRead）。 */
  billableTokens: number
  /** 这一会话**最后一次**模型调用的型号（message.source.model）；日志没带就是 null。 */
  model: string | null
  provider: string | null
  /**
   * false = 这篇日志读不了（zstd 缺失 / 损坏 / 超限）。
   *
   * 这样的行**仍然出现在结果里**（计数全 0）：少一行会被读成「这个角色没花钱」，
   * 而真相是「不知道」——两种事在报表里不能长成一样。
   */
  readable: boolean
}

/** 按会话拆开的一次扫描（与 TokenUsageReport 同一次扫描，不重复读盘）。 */
export interface SessionUsageScan {
  windowHours: number | null
  since: string | null
  until: string
  /** 按计费量从大到小；同量按会话 id 排，保证两次扫描顺序一致。 */
  sessions: SessionUsageRow[]
  scannedFiles: number
  totalFiles: number
  badLines: number
  unreadableFiles: number
}

/** 建用量统计的选项。 */
export interface TokenUsageOptions {
  /** DSH home；默认 `$DSH_HOME`，再退 `~/.dsh`。 */
  home?: string
  /** 当前时刻（ms）。测试注入用。 */
  now?: () => number
  /** 单次扫描上限，默认 500。 */
  maxFiles?: number
  /** 缓存时长（ms），默认 30s；`0` = 不缓存。 */
  cacheMs?: number
}

/** token 用量读数（一个窗口一份）。 */
export interface TokenUsage {
  read(window: TokenWindow): Promise<TokenUsageReport>
  /**
   * 同一份扫描按**会话**拆开（R579）。
   *
   * @param hours - 窗口小时数；null = 不限窗口（all）。与 read() 共用缓存：同一个窗口只扫一次盘。
   */
  readSessions(hours: number | null): Promise<SessionUsageScan>
}

/** 一篇日志的候选。 */
interface LogFile {
  readonly path: string
  /** 最后写时间：早于窗口起点就不必读（里面不可能有窗口内的事件）。 */
  readonly mtimeMs: number
}

/** 累加器。字段与 measure-tokens 的 summarize() 同名同义。 */
interface Tally {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  estimatedTokens: number
  turns: number
  turnsWithUsage: number
  turnsEstimated: number
}

/** 一条 provider usage（缺字段按 0，与 measure-tokens 的 count() 一致）。 */
interface UsageSample {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
}

function tallyNew(): Tally {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    estimatedTokens: 0,
    turns: 0,
    turnsWithUsage: 0,
    turnsEstimated: 0,
  }
}

/** `content` 里纯文本 part 的字符数；图片等非文本块不计。 */
function textChars(content: unknown): number {
  if (!Array.isArray(content)) return 0
  let chars = 0
  for (const part of content) {
    const block = part as { type?: unknown; text?: unknown } | null
    if (block?.type === 'text' && typeof block.text === 'string') chars += block.text.length
  }
  return chars
}

/** 一条 assistant 消息的**输出**字符数（text + reasoning + 工具参数）。 */
function outputChars(content: unknown): number {
  if (!Array.isArray(content)) return 0
  let chars = 0
  for (const part of content) {
    const block = part as { type?: unknown; text?: unknown; arguments?: unknown } | null
    if (block?.type === 'text' || block?.type === 'reasoning') {
      chars += typeof block.text === 'string' ? block.text.length : 0
    } else if (block?.type === 'tool-call') {
      chars += JSON.stringify(block.arguments ?? {}).length
    }
  }
  return chars
}

/** 把一条 usage 读成样本；不是对象就当作"没有 usage"。 */
function toUsage(raw: unknown): UsageSample | null {
  if (raw === null || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const count = (value: unknown): number => (Number.isFinite(Number(value)) ? Number(value) : 0)
  return {
    inputTokens: count(row['inputTokens']),
    outputTokens: count(row['outputTokens']),
    cacheReadTokens: count(row['cacheReadTokens']),
  }
}

/**
 * 解析并汇总一篇日志。
 *
 * @param text - 解压后的整篇文本。
 * @param sinceMs - 窗口起点（ms）；null = 不限窗口。
 */
function tallyOf(text: string, sinceMs: number | null): { tally: Tally; badLines: number; model: string | null; provider: string | null } {
  const tally = tallyNew()
  let badLines = 0
  let currentTurn = 0
  // R579：这一会话用在哪些型号上。取**最后一次**见到的：同一会话中途换模型时报最新那个。
  let model: string | null = null
  let provider: string | null = null
  // turn → 该轮新投递的输入字符数（只有缺 usage 的轮次才用得上，是兜底口径的分子）
  const turnChars = new Map<number, number>()
  const addInput = (turn: number, chars: number): void => {
    if (chars <= 0) return
    turnChars.set(turn, (turnChars.get(turn) ?? 0) + chars)
  }

  for (const line of text.split('\n')) {
    if (line === '') continue
    let event: { type?: unknown; time?: unknown; data?: Record<string, unknown> }
    try {
      event = JSON.parse(line) as typeof event
    } catch {
      // 坏行（日志被截断、正在写）：跳过并计数。**不要**抛——一条坏行不该让整张卡消失。
      badLines += 1
      continue
    }
    // 窗口裁剪：窗口外的事件整条不算（轮次与输入字符都不算）。
    // 没有 `time` 的事件在窗口模式下无从判定，按"窗口外"处理——宁可少算，不要凭空多算。
    if (sinceMs !== null) {
      const time = Number(event.time)
      if (!Number.isFinite(time) || time < sinceMs) continue
    }

    const type = typeof event.type === 'string' ? event.type : ''
    const data = event.data ?? {}
    const turn = Number(data['turn'])
    const eventTurn = Number.isFinite(turn) ? turn : currentTurn

    if (type === 'turn/start') {
      if (Number.isFinite(turn)) currentTurn = turn
      if (!turnChars.has(eventTurn)) turnChars.set(eventTurn, 0)
      continue
    }
    if (type === 'user/message') {
      addInput(eventTurn, textChars(data['content']))
      continue
    }
    if (type === 'tool/result' || type === 'system/message' || type === 'developer/message') {
      const message = data['message'] as { content?: unknown } | undefined
      addInput(eventTurn, textChars(message?.content))
      continue
    }
    if (type !== 'assistant/message') continue

    // ── 一轮模型调用 ──
    tally.turns += 1
    const message = data['message'] as { content?: unknown; usage?: unknown; source?: unknown } | undefined
    const outputCharsOfMessage = outputChars(message?.content)
    const source = message?.source as { model?: unknown; provider?: unknown } | undefined
    if (typeof source?.model === 'string' && source.model !== '') {
      model = source.model
      provider = typeof source.provider === 'string' && source.provider !== '' ? source.provider : provider
    }
    // usage 优先走 data.usage（实测命中都在这里）；data.message.usage 也认，实测 0 命中，留着兼容。
    const usage = toUsage(data['usage']) ?? toUsage(message?.usage)
    if (usage !== null) {
      tally.turnsWithUsage += 1
      tally.inputTokens += usage.inputTokens
      tally.outputTokens += usage.outputTokens
      tally.cacheReadTokens += usage.cacheReadTokens
      continue
    }
    tally.turnsEstimated += 1
    // 兜底：该轮新投递的输入 + 本条消息的输出，chars/4（下界）。
    tally.estimatedTokens += Math.ceil(((turnChars.get(eventTurn) ?? 0) + outputCharsOfMessage) / CHARS_PER_TOKEN)
  }

  return { tally, badLines, model, provider }
}

/** 递归找会话日志。读不到的目录当作空（全新 DSH_HOME 里可能还没有 sessions/）。 */
async function findLogs(dir: string, depth = 0, out: LogFile[] = []): Promise<LogFile[]> {
  if (depth > MAX_DEPTH) return out
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  const nested: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      nested.push(full)
      continue
    }
    // 压缩与未压缩两种会话日志；其余文件（标题、附件）不读。
    if (!entry.name.endsWith('.jsonl') && !entry.name.endsWith('.jsonl.zstd')) continue
    try {
      out.push({ path: full, mtimeMs: (await stat(full)).mtimeMs })
    } catch {
      // 扫描途中被删/被改名：跳过。
    }
  }
  for (const full of nested) await findLogs(full, depth + 1, out)
  return out
}

/**
 * 同一会话的压缩/未压缩两份**只留一份**（压缩优先）。
 *
 * 两份都读会把同一个会话算两遍；而"哪份存在"是部署时决定的（云端可能只写压缩）。
 * 键用去掉 `.zstd` 的路径：`a/session.v4.jsonl` 与 `a/session.v4.jsonl.zstd` 归同一个会话。
 */
function dedupe(logs: readonly LogFile[]): LogFile[] {
  const bySession = new Map<string, LogFile>()
  for (const log of logs) {
    const key = log.path.endsWith('.zstd') ? log.path.slice(0, -'.zstd'.length) : log.path
    const existing = bySession.get(key)
    if (existing === undefined || (!existing.path.endsWith('.zstd') && log.path.endsWith('.zstd'))) {
      bySession.set(key, log)
    }
  }
  return [...bySession.values()]
}

/** 读一篇日志的文本；压缩的走 `zstd -dc`。读不了返回 null（由调用方计数）。 */
async function readLog(log: LogFile): Promise<string | null> {
  if (!log.path.endsWith('.zstd')) {
    try {
      return await readFile(log.path, 'utf8')
    } catch {
      return null
    }
  }
  // R577：先用 Node 内置 zstd（21.7+ 有 zstdDecompressSync）。云端**没装系统 zstd**，
  // 以前这里永远失败，面板 token 一直是"读不了"。内置解压只能解第一帧，
  // 而 DSH 的会话日志是多帧追加写，所以按帧魔数切开逐帧解。
  const builtin = decompressFrames(await readFile(log.path))
  if (builtin !== null) return builtin
  try {
    // 兜底：老 Node 没有内置 zstd 时调系统命令。
    const { stdout } = await execFileAsync('/usr/bin/env', ['zstd', '-dc', log.path], {
      encoding: 'utf8',
      maxBuffer: MAX_BUFFER,
    })
    return stdout
  } catch {
    // 两条路都失败（文件坏、超限、正在写）：降级成"这篇没读到"，由调用方计数。
    return null
  }
}

/** DSH home：环境变量优先，退 `~/.dsh`（与插件其余默认路径同一口径）。 */
function defaultHome(): string {
  const fromEnv = process.env['DSH_HOME']
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : join(homedir(), '.dsh')
}

/** 把一个会话的累加器投影成一行（读不了的会话也出行，计数全 0）。 */
function rowOf(
  sessionId: string,
  tally: Tally,
  model: string | null,
  provider: string | null,
  readable: boolean,
): SessionUsageRow {
  return {
    sessionId,
    calls: tally.turns,
    inputTokens: tally.inputTokens,
    outputTokens: tally.outputTokens,
    cacheReadTokens: tally.cacheReadTokens,
    estimatedTokens: tally.estimatedTokens,
    billableTokens: tally.inputTokens + tally.outputTokens + tally.estimatedTokens,
    model,
    provider,
    readable,
  }
}

/**
 * 建 token 用量统计。
 *
 * 结果按窗口缓存（默认 30s）：端点会被面板定时轮询，而每次扫描要读几百篇日志。
 */
export function createTokenUsage(options: TokenUsageOptions = {}): TokenUsage {
  const home = options.home ?? defaultHome()
  const now = options.now ?? (() => Date.now())
  const maxFiles = options.maxFiles ?? MAX_FILES
  const cacheMs = options.cacheMs ?? CACHE_MS
  const sessionsDir = join(home, 'sessions')
  // R579：缓存存**整次扫描**（聚合 + 按会话），read() 与 readSessions() 因此不会各扫一遍。
  const cache = new Map<string, { at: number; report: TokenUsageReport; sessions: SessionUsageScan }>()

  const scan = async (hours: number | null, at: number): Promise<{ report: TokenUsageReport; sessions: SessionUsageScan }> => {
    const sinceMs = hours === null ? null : at - hours * 60 * 60 * 1000
    const found = dedupe(await findLogs(sessionsDir))
    // 窗口内的日志：mtime 早于窗口起点的文件里不可能有窗口内事件（mtime 是最晚一次写），不必读。
    const inWindow = (sinceMs === null ? found : found.filter((log) => log.mtimeMs >= sinceMs))
      .sort((left, right) => right.mtimeMs - left.mtimeMs)
    const selected = inWindow.slice(0, maxFiles)

    const totals = tallyNew()
    let badLines = 0
    let unreadableFiles = 0
    let scannedFiles = 0

    const rows: SessionUsageRow[] = []
    const consume = (log: LogFile, text: string | null): void => {
      // 会话 id 就是日志所在的目录名（`sessions/<slug>/<sessionId>/session.v4.jsonl`）。
      const sessionId = basename(dirname(log.path))
      if (text === null) {
        unreadableFiles += 1
        rows.push(rowOf(sessionId, tallyNew(), null, null, false))
        return
      }
      scannedFiles += 1
      const { tally, badLines: bad, model, provider } = tallyOf(text, sinceMs)
      badLines += bad
      totals.inputTokens += tally.inputTokens
      totals.outputTokens += tally.outputTokens
      totals.cacheReadTokens += tally.cacheReadTokens
      totals.estimatedTokens += tally.estimatedTokens
      totals.turns += tally.turns
      totals.turnsWithUsage += tally.turnsWithUsage
      totals.turnsEstimated += tally.turnsEstimated
      rows.push(rowOf(sessionId, tally, model, provider, true))
    }

    for (let i = 0; i < selected.length; i += READ_CHUNK) {
      const batch = selected.slice(i, i + READ_CHUNK)
      const texts = await Promise.all(batch.map((log) => readLog(log)))
      batch.forEach((log, index) => consume(log, texts[index] ?? null))
    }

    const report: TokenUsageReport = {
      billableTokens: totals.inputTokens + totals.outputTokens + totals.estimatedTokens,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      cacheReadTokens: totals.cacheReadTokens,
      turns: totals.turns,
      turnsWithUsage: totals.turnsWithUsage,
      turnsEstimated: totals.turnsEstimated,
      windowHours: hours,
      since: sinceMs === null ? null : new Date(sinceMs).toISOString(),
      until: new Date(at).toISOString(),
      scannedFiles,
      totalFiles: inWindow.length,
      badLines,
      unreadableFiles,
    }
    const sessions: SessionUsageScan = {
      windowHours: report.windowHours,
      since: report.since,
      until: report.until,
      sessions: rows.sort((left, right) =>
        right.billableTokens - left.billableTokens || left.sessionId.localeCompare(right.sessionId)),
      scannedFiles,
      totalFiles: inWindow.length,
      badLines,
      unreadableFiles,
    }
    return { report, sessions }
  }

  /** 同一个窗口只扫一次盘：read() 与 readSessions() 共用这份缓存。 */
  const scanOnce = async (hours: number | null) => {
    const at = now()
    const key = hours === null ? 'all' : String(hours)
    const cached = cache.get(key)
    if (cached !== undefined && cacheMs > 0 && at - cached.at < cacheMs) return cached
    const fresh = await scan(hours, at)
    const entry = { at, report: fresh.report, sessions: fresh.sessions }
    if (cacheMs > 0) cache.set(key, entry)
    return entry
  }

  return {
    async read(window: TokenWindow): Promise<TokenUsageReport> {
      return (await scanOnce(window === 'all' ? null : 24)).report
    },
    async readSessions(hours: number | null): Promise<SessionUsageScan> {
      return (await scanOnce(hours)).sessions
    },
  }
}
