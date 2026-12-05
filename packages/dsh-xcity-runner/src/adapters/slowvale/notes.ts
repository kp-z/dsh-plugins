/**
 * 流程 2：便利贴与紧急留言（玩家自己写的东西）。
 *
 * ## 为什么要有存储
 *
 * 这两条是**用户输入**，不是世界派生：不存下来，刷新就是空的，"发了等于没发"。
 * 小镇是单机单人，进程内存足够（世界重启后清空，与短信线程同一策略）。
 *
 * ## 契约（从前端产物里读出来的）
 *
 * - POST /game/player/sticky-note  → 前端读 `{world_id, role_id, action_id}`；
 * - POST /game/player/sticky-note/clear → 同上；
 * - 快照 `role.player_note` → `{content, valid_through_day}`（当前有效的那一条）；
 * - /game/player/conversation 的 `sticky_notes` → 每条含
 *   `{kind:'post'|'clear', content, action_id, delivered, created_at}`。
 *
 * 笔记按**玩家**保留最后一条（前端读的是单数 player_note），同时记录它写给谁；
 * 会话列表只回与该角色的往来记录。
 */

/** 一条有效笔记。 */
export interface StickyNote {
  content: string
  role_id: string
  action_id: string
  created_at: string
  valid_through_day: number
}

/** 一条笔记动作（写或清），会话流里按它渲染卡片。 */
export interface NoteEvent {
  kind: 'post' | 'clear'
  content: string
  role_id: string
  action_id: string
  created_at: string
  delivered: true
}

/** 笔记有效期（天）：与内容层无关，是本镇自己定的策略。 */
export const STICKY_NOTE_VALID_DAYS = 7
/** 笔记长度上限（前端会按这个限制输入框）。 */
export const STICKY_NOTE_MAX_CHARS = 140

/** 便利贴存储：单进程内存，最多保留 50 条动作记录。 */
export class NoteStore {
  private note: StickyNote | null = null
  private events: NoteEvent[] = []
  private seq = 0

  /** 写（或替换）当前笔记。 */
  post(input: { content: string; roleId: string; createdAt: string; dayNumber: number }): StickyNote {
    this.seq += 1
    const actionId = 'note-' + String(this.seq)
    this.note = {
      content: input.content,
      role_id: input.roleId,
      action_id: actionId,
      created_at: input.createdAt,
      valid_through_day: input.dayNumber + STICKY_NOTE_VALID_DAYS,
    }
    this.events.push({ kind: 'post', content: input.content, role_id: input.roleId, action_id: actionId, created_at: input.createdAt, delivered: true })
    this.trim()
    return this.note
  }

  /** 清空当前笔记；没有笔记就返回 null（前端据此知道"本来就没有"）。 */
  clear(input: { roleId: string; createdAt: string }): NoteEvent | null {
    if (this.note === null) return null
    this.seq += 1
    const actionId = 'clear-' + String(this.seq)
    const event: NoteEvent = { kind: 'clear', content: '', role_id: input.roleId, action_id: actionId, created_at: input.createdAt, delivered: true }
    this.note = null
    this.events.push(event)
    this.trim()
    return event
  }

  /** 当前有效笔记（快照的 role.player_note）。 */
  current(): StickyNote | null {
    return this.note
  }

  /** 与某个角色的笔记往来（会话详情用）。 */
  eventsFor(roleId: string, limit = 10): NoteEvent[] {
    return this.events.filter((event) => event.role_id === roleId).slice(-limit)
  }

  private trim(): void {
    if (this.events.length > 50) this.events = this.events.slice(this.events.length - 50)
  }
}

/** 快照里的 player_note：没有就给 null（前端判 null 显示空态，不抛错）。 */
export function projectPlayerNote(note: StickyNote | null): Record<string, unknown> | null {
  if (note === null) return null
  return {
    content: note.content,
    valid_through_day: note.valid_through_day,
    role_id: note.role_id,
    action_id: note.action_id,
  }
}
