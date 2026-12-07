/**
 * R622：绑定表的写入层（BindingTable）。
 *
 * ## 为什么单独一层
 *
 * `xcity.ts` 顶部写着：写入必须经过 BindingTable（1:1 校验、归档语义），适配层只读。
 * 之前只实现了"读"，于是会话建错之后**没有任何代码路径能换掉它**，只能人工改 JSON。
 * 这里把写入那半边补齐，并把它做成纯函数 + 一次原子落盘：
 *
 * - `rebind` 只算新表（不改磁盘）—— 好测，也不会半路失败留下烂状态；
 * - `save` 先写 `.tmp-<pid>` 再 `rename` —— 崩溃在写一半时，原文件仍然完整；
 * - 归档行原样保留（含 `archivedAtTick / archivedReason`），历史不销毁。
 *
 * ## 不变式
 *
 * 1. 一个角色同一时刻**只有一条活绑定**；
 * 2. 一个会话不会被两个角色同时占用（改绑前校验，冲突直接报错，不静默覆盖）；
 * 3. 归档行只增不减。
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

import type { XcityBinding } from './xcity.js'

/** 归档行：保留原始字段，另加归档时刻与原因。 */
export interface ArchivedBinding {
  sessionId: string
  characterId: string
  channel: string
  boundAtTick: number
  archivedAtTick: number
  archivedReason: string
}

export interface BindingTable {
  live: XcityBinding[]
  archived: ArchivedBinding[]
}

interface RawRow {
  sessionId?: unknown
  characterId?: unknown
  channel?: unknown
  boundAtTick?: unknown
  archivedAtTick?: unknown
  archivedReason?: unknown
}

interface RawFile {
  bindings?: RawRow[]
}

function normalizeChannel(value: unknown): string {
  return typeof value === 'string' && value !== '' ? value : 'all'
}

function normalizeTick(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * 读整张表（活的 + 归档的）。
 *
 * 与 `loadXcityBindings` 的区别：那个只给"活的"，这个还要把归档行原样带回来，
 * 否则一次保存就会把历史抹掉。文件缺失/损坏返回空表（不抛）。
 */
export function loadBindingTable(path: string): BindingTable {
  const empty: BindingTable = { live: [], archived: [] }
  if (!existsSync(path)) return empty
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as RawFile
    const live: XcityBinding[] = []
    const archived: ArchivedBinding[] = []
    for (const row of parsed.bindings ?? []) {
      if (typeof row.sessionId !== 'string' || typeof row.characterId !== 'string') continue
      const archivedAt = row.archivedAtTick
      if (typeof archivedAt === 'number') {
        archived.push({
          sessionId: row.sessionId,
          characterId: row.characterId,
          channel: normalizeChannel(row.channel),
          boundAtTick: normalizeTick(row.boundAtTick),
          archivedAtTick: archivedAt,
          archivedReason: typeof row.archivedReason === 'string' ? row.archivedReason : 'unknown',
        })
        continue
      }
      live.push({
        sessionId: row.sessionId,
        characterId: row.characterId,
        channel: normalizeChannel(row.channel),
        boundAtTick: normalizeTick(row.boundAtTick),
      })
    }
    return { live, archived }
  } catch {
    return empty
  }
}

/**
 * 把某个角色改绑到新会话（纯函数）。
 *
 * @throws 当这个会话已经绑在**另一个**角色上 —— 一个会话不能代表两个人，
 *         这种情况宁可停下报错，也不要静默覆盖（那会让"谁说的话算数"变得不可判定）。
 */
export function rebind(table: BindingTable, characterId: string, sessionId: string, tick: number): BindingTable {
  const holder = table.live.find((row) => row.sessionId === sessionId && row.characterId !== characterId)
  if (holder !== undefined) {
    throw new Error('会话 ' + sessionId + ' 已经绑在角色 ' + holder.characterId + ' 上：先解绑再改绑')
  }
  const live: XcityBinding[] = []
  const archived: ArchivedBinding[] = [...table.archived]
  for (const row of table.live) {
    if (row.characterId !== characterId) {
      live.push(row)
      continue
    }
    if (row.sessionId === sessionId) {
      // 已经是这条绑定：保持原样，不当成"改绑"记一次归档。
      live.push(row)
      continue
    }
    archived.push({
      sessionId: row.sessionId,
      characterId: row.characterId,
      channel: row.channel,
      boundAtTick: row.boundAtTick,
      archivedAtTick: tick,
      archivedReason: 'rebind',
    })
  }
  if (!live.some((row) => row.sessionId === sessionId && row.characterId === characterId)) {
    live.push({ sessionId, characterId, channel: 'all', boundAtTick: tick })
  }
  return { live, archived }
}

/** 原子落盘：先写临时文件再 rename，崩溃不半写。 */
export function saveBindingTable(path: string, table: BindingTable): void {
  const body = JSON.stringify(
    {
      bindings: [
        ...table.live.map((row) => ({
          sessionId: row.sessionId,
          characterId: row.characterId,
          channel: row.channel,
          boundAtTick: row.boundAtTick,
          archivedAtTick: null,
          archivedReason: null,
        })),
        ...table.archived.map((row) => ({ ...row })),
      ],
    },
    null,
    2,
  )
  const tmp = path + '.tmp-' + String(process.pid)
  writeFileSync(tmp, body + '\n', 'utf8')
  renameSync(tmp, path)
}
