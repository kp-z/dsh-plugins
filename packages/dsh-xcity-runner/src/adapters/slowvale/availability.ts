/**
 * 流程 1：本镇没有的能力，怎么回答前端。
 *
 * ## 三档，按"能不能真办事"分，不按路径分
 *
 * 1. 有真数据 → 正常 200 + 数据（各领域模块负责）；
 * 2. 世界里确实没有这个东西（商品/推送/问卷/朋友圈…）→ **结构完整的空态 + code + message**：
 *    前端能渲染空列表，人能在网络面板一眼看出"是本镇不支持"，而不是猜"是不是 bug"；
 * 3. 无法受理的写操作（没有支付通道、不能建世界）→ 200 + `{ok:false, code, message}`：
 *    不假装成功，也不让 UI 弹一个说不清原因的 5xx。
 *
 * 未登记的路径才走 501（见 notImplemented）：那是"我们不知道该返回什么"，
 * 和"知道但不支持"是两件事。**任何路径都不再静默回 {}。**
 */

/** 空态/拒绝响应里的机器码：写进账本，前端也能按 code 分支。 */
export const CODES = {
  noShopSystem: 'shop_not_available',
  noSocialFeed: 'moments_not_available',
  noNewspaper: 'newspaper_not_available',
  pushUnsupported: 'push_unsupported',
  widgetUnsupported: 'widget_unsupported',
  noActiveSurvey: 'no_active_survey',
  noPayment: 'wallet_pay_unsupported',
  noPersonalityReset: 'personality_reset_unsupported',
  noWorldCreate: 'world_create_unsupported',
  noRegister: 'account_register_unsupported',
  noAccountDelete: 'account_delete_unsupported',
  noRoleCreate: 'role_create_unsupported',
  noRoleDelete: 'role_delete_unsupported',
  noRole: 'role_not_found',
  noMemories: 'no_memories_recorded',
  noChanges: 'no_changes_recorded',
  reportLogged: 'report_logged',
  noteCleared: 'sticky_note_cleared',
  messageStored: 'urgent_message_stored',
  walletLocal: 'local_wallet',
} as const

export type Code = (typeof CODES)[keyof typeof CODES]

/** 结构完整空态 + 明确原因：读接口用这个，顶层 code/message 是给人看的。 */
export function annotated<T extends Record<string, unknown>>(body: T, code: string, message: string): T & { code: string; message: string } {
  return { ...body, code, message }
}

/** 无法受理的写操作：明确 ok:false，不假装成功。 */
export function refused(code: string, message: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { ok: false, code, message, ...extra }
}

/**
 * 账本里登记过的全部真实端点（只用于 501 的诊断信息）。
 *
 * 为什么放在 501 里：前端一旦请求了不在表里的路径，第一个问题永远是
 * "这条到底该不该有"。把 allow 列表回给它，比一句"未实现"可查得多。
 */
export const ALLOWED_PATHS: readonly string[] = [
  '/admission-invites/check',
  '/auth/delete-account',
  '/auth/register',
  '/auth/login',
  '/auth/me',
  '/auth/refresh',
  '/auth/select-role',
  '/config',
  '/game/blocks',
  '/game/logs/catch-up',
  '/game/logs/recent',
  '/game/market',
  '/game/player/conversation',
  '/game/player/interaction-quota',
  '/game/player/message',
  '/game/player/outfit-suggestion',
  '/game/player/personality-reset',
  '/game/player/shop',
  '/game/player/stance',
  '/game/player/sticky-note',
  '/game/player/sticky-note/clear',
  '/game/player/urgent-message',
  '/game/player/wallet/pay',
  '/game/player/wallet/sync',
  '/game/recap',
  '/game/relationship-map',
  '/game/report',
  '/game/role-changes',
  '/game/role-memories',
  '/game/role-profile',
  '/game/state/scene',
  '/game/state/world',
  '/game/stream-ticket',
  '/game/phone/sms/threads',
  '/game/phone/sms/thread',
  '/push/devices',
  '/push/devices/:id/opened',
  '/registry/:id',
  '/registry/items',
  '/registry/recipes',
  '/role/create',
  '/role/creation-tags',
  '/role/list',
  '/role/:id/delete',
  '/role/world/:id/characters',
  '/shop/entries',
  '/shop/apple/cancel',
  '/shop/apple/checkout',
  '/shop/apple/transaction',
  '/shop/boost',
  '/shop/cancel-checkout',
  '/shop/checkout',
  '/shop/entry-ticket',
  '/shop/items/use',
  '/shop/refresh',
  '/shop/month-card',
  '/shop/orders',
  '/shop/overview',
  '/survey/current',
  '/survey/current/submit',
  '/widget/session',
  '/world/create',
  '/world/list',
  '/world/:id/bulletins',
  '/world/:id/info',
]

/** 未登记路径：501 + code + allow 列表（不再 200 + {}）。 */
export function notImplemented(path: string): { status: number; body: Record<string, unknown> } {
  return {
    status: 501,
    body: {
      detail: {
        code: 'not_implemented',
        message: '这条路径没有登记：' + path,
        allowed: ALLOWED_PATHS,
      },
    },
  }
}
