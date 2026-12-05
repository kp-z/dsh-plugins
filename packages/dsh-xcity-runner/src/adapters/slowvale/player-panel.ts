/**
 * 流程 4：玩家面板（互动 / 姿态 / 换装建议 / 钱包 / 玩家商店）。
 *
 * ## 契约从哪来
 *
 * 全部从 GameView 的读取代码里抄下来，不是猜的：
 * - conversation 必须带 6 个数组：messages / pending_gifts / declutter_requests /
 *   calls / sticky_notes / interactions（少一个前端直接 throw）；
 * - interaction-quota 读的是一组**具名**额度（uses_left_today / interaction_daily_limit /
 *   gesture_cost / urgent_message_cost / call_cost / sticky_note_cost /
 *   sticky_note_max_chars / sticky_note_valid_days）；
 * - sticky-note 页读快照里的 role.player_note = {content, valid_through_day}。
 *
 * ## 数字从哪来（不编）
 *
 * 本镇没有经济与体力系统，所以**所有互动成本都是 0**：这是真话（不是编一个价格），
 * 效果是面板上的按钮可用、不会因为余额不足被挡住。额度上限也如实写 0——没有配额系统。
 */
import { CODES } from './availability.js'
import { STICKY_NOTE_MAX_CHARS, STICKY_NOTE_VALID_DAYS, type NoteStore } from './notes.js'
import { appearanceOf } from './project.js'
import type { WorldAgentLike, WorldLike } from './types.js'

/** 本镇所有的互动成本（没有经济系统，全部为 0）。 */
const NO_COST = 0

/**
 * 互动额度：字段名与前端逐字对齐。
 *
 * 注意 left 与 cost 都是 0：前端判断 `left < cost` 才挡，0 < 0 为假，所以按钮正常可用。
 */
export function projectInteractionQuota(): Record<string, unknown> {
  return {
    uses_left_today: 0,
    interaction_daily_limit: 0,
    gesture_cost: NO_COST,
    urgent_message_cost: NO_COST,
    call_cost: NO_COST,
    sticky_note_cost: NO_COST,
    sticky_note_max_chars: STICKY_NOTE_MAX_CHARS,
    sticky_note_valid_days: STICKY_NOTE_VALID_DAYS,
    code: 'no_interaction_economy',
    message: '本镇不设互动额度与花费',
  }
}

/** 会话详情：6 个必须数组一个不少；便利贴来自玩家真实输入。 */
export function projectConversation(notes: NoteStore, roleId: string | null): Record<string, unknown> {
  return {
    messages: [],
    suggestions: [],
    topics: [],
    pending_gifts: [],
    declutter_requests: [],
    calls: [],
    sticky_notes: roleId === null ? [] : notes.eventsFor(roleId),
    urgent_messages: [],
    interactions: [],
    notes: [],
    can_operate: true,
  }
}

/**
 * 姿态：由角色对别人的熟悉度（affinity）派生，不是编一段关系。
 *
 * 当前 bundle 里没有渲染调用点（API 层预留），所以形状以"能对回世界"为准：
 * 每个对象都带 affinity 与它对应的 label。
 */
export function projectStance(world: WorldLike | null, roleId: string): Record<string, unknown> {
  const agent = world?.agents.find((candidate) => candidate.id === roleId) ?? null
  if (agent === null) {
    return { role_id: roleId, overall: null, toward: [], code: CODES.noRole, message: '世界里没有这个角色' }
  }
  const toward = Object.entries(agent.affinity ?? {})
    .map(([peerId, affinity]) => {
      const peer = world?.agents.find((candidate) => candidate.id === peerId)
      return {
        role_id: peerId,
        name: peer?.name ?? peerId,
        affinity,
        label: stanceLabel(affinity),
      }
    })
    .sort((left, right) => right.affinity - left.affinity)
  return {
    role_id: roleId,
    overall: toward.length === 0 ? null : stanceLabel(Math.round(toward.reduce((sum, row) => sum + row.affinity, 0) / toward.length)),
    toward,
    ...(toward.length === 0 ? { code: 'no_affinity_recorded', message: '这个角色还没有对别人形成熟悉度' } : {}),
  }
}

/** affinity(0–100) → 三档标签（与关系图的 closeness 同一口径）。 */
function stanceLabel(affinity: number): string {
  if (affinity >= 80) return 'close'
  if (affinity >= 50) return 'frequent'
  return 'known'
}

/**
 * 换装建议：按角色外观（确定性派生）与性格卡给一条"保持当前风格"的建议。
 *
 * 不编商品：本镇没有衣柜。建议内容是**描述这个角色已经在穿什么**，
 * 前端只读 action_id，所以额外的 suggestion 字段不会造成渲染问题。
 */
export function projectOutfitSuggestion(world: WorldLike | null, roleId: string): Record<string, unknown> {
  const agent: WorldAgentLike | null = world?.agents.find((candidate) => candidate.id === roleId) ?? null
  if (agent === null) {
    return { action_id: null, suggestion: null, code: CODES.noRole, message: '世界里没有这个角色' }
  }
  const appearance = appearanceOf(agent)
  return {
    action_id: null,
    suggestion: {
      role_id: agent.id,
      outfit_style: appearance.outfit_style,
      outfit_variant: appearance.outfit_variant,
      note: '保持当前这身（第 ' + String(appearance.outfit_style) + ' 款）',
    },
    code: 'derived_from_appearance',
    message: '建议由角色外观派生，本镇没有衣柜商品',
  }
}

/** 钱包同步：本地钱包是固定账本（与快照 viewer.phone.wallet 同源）。 */
export function projectWalletSync(wallet: { balance: number; currency: string }): Record<string, unknown> {
  return {
    wallet,
    money: wallet.balance,
    entries: [],
    has_more: false,
    next_before_id: null,
    synced_at: new Date().toISOString(),
    code: CODES.walletLocal,
    message: '本地钱包，无外部支付账户',
  }
}

/** 玩家商店：本镇没有商品体系，返回结构完整空态（前端才能画"没有商品"）。 */
export function projectPlayerShop(): Record<string, unknown> {
  return {
    products: [],
    items: [],
    purchasable: false,
    currency: 'CNY',
    shop: null,
    code: CODES.noShopSystem,
    message: '本镇没有商品与价格体系',
  }
}
