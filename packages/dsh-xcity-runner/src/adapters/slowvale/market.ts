/**
 * R567-04：/game/market —— 行情板（每日回顾里的「行情」卡片与市场面板）。
 *
 * ## 前端读什么（MarketBoard / MarketMerchantDetail / MarketFreshness / 回顾卡片）
 *
 * - rows[]：品种行 —— key / name / category / pricing / unit_price / price_history /
 *   days（全局价格历）/ hand_quantity / stall_quantity / grocery_quantity /
 *   supermarket_stock / stocked / price_source / stall_offers[] / grocery_offers[]；
 * - merchants[]：商家 —— merchant_id / kind（stall | grocery | system）/ name / place_name / quantity；
 * - 全局：days / day_number / real_stock / system_supermarket_enabled / supermarket_history /
 *   catalog_updated_at / history_day / history_updated_at。
 *
 * ## 为什么没有 rows，只有 merchants
 *
 * 行情板是**商品**板：每一行都要有价格与价格历史。这座小镇没有物品实例、没有货币结算、
 * 没有供需结算——拍一个「白菜 12 元，昨天 11 元」出来，会立刻画出走势图与涨跌箭头，
 * 而那是凭空造出来的经济。所以 rows 给空数组：面板自己会显示「没有匹配的商品」。
 *
 * 能真给的是**商家**：世界里的店铺地点是真的（原版地图里的便利店/杂货店），
 * 所以 merchants 从 places 里筛出零售场所，一个地点一家，不带任何销量数字。
 *
 * ## 三个时间字段为什么是 null
 *
 * catalog_updated_at / history_* 是「价格目录上次更新」的时间，前端用**相对时间**渲染它。
 * 世界的时间轴是游戏历（第 1 天 = 0001-01-01，见 game-clock.ts），拿去算相对时间会得到
 * 一个荒唐的「多少年前」。宁可不显示这一段（前端对该字段有 v-if 兜底）。
 */

import { clockOf } from './project.js'
import type { WorldLike } from './types.js'

/**
 * 零售场所的资产名（places[].asset）。
 *
 * 只认**店铺**：便利店 / 超市 / 杂货店 / 市场。餐馆与酒吧不在此列——
 * 它们卖的是餐，行情板的「居民超市」口径容不下，硬塞进来等于给商家编一个身份。
 */
const RETAIL_ASSET = /(?:^|_)(?:store|market|shop|grocery|supermarket)(?:_|$)/

/** 行情响应。字段与空态同形，前端按同一份读取代码走。 */
export interface MarketBody {
  rows: Record<string, unknown>[]
  merchants: Record<string, unknown>[]
  symbols: Record<string, unknown>[]
  bars: Record<string, unknown>[]
  items: Record<string, unknown>[]
  entries: Record<string, unknown>[]
  listings: Record<string, unknown>[]
  snapshot: null
  balance: number
  holdings: Record<string, unknown>[]
  freshness: null
  days: number[]
  day_number: number
  real_stock: boolean
  system_supermarket_enabled: boolean
  supermarket_history: number[]
  catalog_updated_at: null
  history_day: null
  history_updated_at: null
  source: string
  note: string
}

export function projectMarket(world: WorldLike | null): MarketBody {
  const dayNumber = world === null ? 1 : clockOf(world).day_number
  const merchants = (world?.places ?? [])
    .filter((place) => RETAIL_ASSET.test(place.asset))
    .map((place) => ({
      merchant_id: place.id,
      kind: 'grocery',
      name: place.name,
      place_name: place.name,
      // 前端在商家卡片右侧显示「库存」；本镇没有库存账本，null 会渲染成「—」。
      quantity: null,
      price_multiplier: 1,
    }))
  return {
    rows: [],
    merchants,
    symbols: [],
    bars: [],
    items: [],
    entries: [],
    listings: [],
    snapshot: null,
    balance: 0,
    holdings: [],
    freshness: null,
    days: [],
    day_number: dayNumber,
    real_stock: false,
    system_supermarket_enabled: false,
    supermarket_history: [],
    catalog_updated_at: null,
    history_day: null,
    history_updated_at: null,
    source: 'world.places',
    note: '本镇没有在售商品：世界没有物品实例与价格结算，这里只列真实存在的店铺。',
  }
}
