/**
 * 流程 5：商店（内购 / 能量 / 月卡 / 订单）。
 *
 * ## 结论：本镇没有商品体系，这一族只给结构完整的空态
 *
 * "空态"和"未实现"不是一回事：空态是**我们知道该怎么回答**——
 * 这个小镇没有商品、没有价格、没有支付通道，所以列表为空、可购买为 false。
 * 前端据此画"暂无商品"，而不是报错；网络面板里还能看到 code 说明原因。
 *
 * ## 为什么不再 501
 *
 * 501 会让前端把整块面板当失败。商店是**平台功能**，本地版按"不支持但可用"处理：
 * 读接口给空态 + code，写接口明确拒绝（ok:false + code），不假装成功。
 *
 * 契约（从 shopState 与 API 层读出来的）：
 * - POST /shop/overview → {products, items, purchasable, currency}，products/items 必须是数组；
 * - GET /shop/entries → {entries, has_more}；
 * - GET /shop/orders → {orders}；
 * - GET /shop/month-card → {month_card, expires_at}；
 * - POST /shop/energy → {energy, entries}。
 */
import { CODES, refused } from './availability.js'

/** 商店总览：没有商品，也没有可购买项。 */
export function projectShopOverview(): Record<string, unknown> {
  return {
    products: [],
    items: [],
    purchasable: false,
    currency: 'CNY',
    code: CODES.noShopSystem,
    message: '本镇没有商品与价格体系',
  }
}

/** 能量流水：没有商城就没有获得记录。 */
export function projectShopEntries(): Record<string, unknown> {
  return {
    entries: [],
    has_more: false,
    next_before_id: null,
    code: CODES.noShopSystem,
    message: '本镇没有能量/商品流水',
  }
}

/** 订单列表。 */
export function projectShopOrders(): Record<string, unknown> {
  return {
    orders: [],
    has_more: false,
    code: CODES.noShopSystem,
    message: '本镇没有订单体系',
  }
}

/** 月卡。 */
export function projectShopMonthCard(roleId: string | null): Record<string, unknown> {
  return {
    role_id: roleId,
    month_card: null,
    expires_at: null,
    code: CODES.noShopSystem,
    message: '本镇不售卖月卡',
  }
}

/** 能量余额。 */
export function projectShopEnergy(): Record<string, unknown> {
  return {
    energy: 0,
    entries: [],
    code: CODES.noShopSystem,
    message: '本镇没有能量体系',
  }
}

/** 写操作（下单/支付/使用道具/App Store 收据）：明确拒绝，不假装成功。 */
export function projectShopMutation(action: string): Record<string, unknown> {
  return refused(CODES.noShopSystem, '本镇没有商品与支付通道，无法受理：' + action, { action })
}
