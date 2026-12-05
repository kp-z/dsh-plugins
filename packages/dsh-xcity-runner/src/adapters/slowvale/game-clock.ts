/**
 * 游戏历：第 1 天 = 0001-01-01。
 *
 * R565-01：前端把 game_time.current_datetime 直接换算成「第 N 天 HH:MM」——
 * format.js 的 pr() = (年-1)*365 + 闰年数 + 月累计 + 日，即**从 0001-01-01 起的天数**。
 * 所以游戏日期必须以 0001-01-01 为原点：用现实日期（2026-01-19）会被算成「第 739635 天」。
 * 现实时间字段（world.created_at / role.last_active_at）不走这里。
 */
import { MINUTES_PER_DAY } from './types.js'

const GAME_EPOCH_MS = Date.parse('0001-01-01T00:00:00Z')
const MS_PER_DAY = 86400000

export interface GameClock {
  /** 第几天，从 1 起（前端 common.day_n 用它）。 */
  dayNumber: number
  /** 第几天，从 0 起（day_of_week 等内部换算用）。 */
  dayIndex: number
  minuteOfDay: number
  /** HH:MM。 */
  modernTime: string
  /** 让前端 pr() 算得出第 dayNumber 天的 ISO 游戏时间。 */
  currentDatetime: string
}

/** 游戏分钟（世界 tick 换算后的分钟数）→ 游戏历。 */
export function gameClockOf(minutes: number): GameClock {
  const total = Math.max(0, Math.floor(minutes))
  const dayIndex = Math.floor(total / MINUTES_PER_DAY)
  const minuteOfDay = total - dayIndex * MINUTES_PER_DAY
  const hh = String(Math.floor(minuteOfDay / 60)).padStart(2, '0')
  const mi = String(minuteOfDay % 60).padStart(2, '0')
  const modernTime = hh + ':' + mi
  return {
    dayNumber: dayIndex + 1,
    dayIndex,
    minuteOfDay,
    modernTime,
    // 前端按 "YYYY-MM-DDTHH:MM:00" 读（正则 + pr() 都只认这个形状）。
    currentDatetime: new Date(GAME_EPOCH_MS + dayIndex * MS_PER_DAY).toISOString().slice(0, 10) + 'T' + modernTime + ':00',
  }
}
