/**
 * 短信走模型的每日额度（task-79）。
 *
 * ## 为什么需要
 *
 * 角色绑定会话之后，**一条短信 = 一次模型调用**。玩家手滑连发、或某个角色被反复搭话，
 * 都会真的记账；而这些调用多数花在"没人看的回话"上。所以要按天设两条线：
 * 每角色 N 次、全局 M 次（配置项 slowvale.smsMaxCallsPerDay，0 = 不限）。
 *
 * ## 超限为什么退回规则，而不是拒答
 *
 * 规则兜底（sim/smalltalk.ts 的 smsRuleReply）本来就是"没有模型时也得有人说话"那条路，
 * 已经写好、已经有测试。超预算只是它多了一个触发条件，**不是第三种答复方式**——
 * 多一条答复路径就多一套"他到底是谁"的解释。
 *
 * ## 为什么按墙上时间（UTC 日）而不是游戏日
 *
 * 额度管的是**真钱**，账单按自然日结。游戏日可以几分钟走完，"每天 40 次"会瞬间失去意义。
 * 用 UTC 而不是本地时区：云端容器的 TZ 不该改变预算的边界（测试也因此不必固定 TZ）。
 */

/** 两条线（次/天）。<= 0 表示不限。 */
export interface SmsMaxCallsPerDay {
  perRole: number
  global: number
}

/** 一次"要不要走模型"的结论；used 是**记账之后**的累计值（方便日志直接打出来）。 */
export type SmsCallVerdict =
  | { ok: true; roleUsed: number; globalUsed: number }
  | { ok: false; limit: 'role' | 'global'; roleUsed: number; globalUsed: number }

/** 一本账的只读快照（R579：`state()` 的返回形状单独命名，好让报表引用而不抄一份）。 */
export interface SmsBudgetState {
  /** 结算日（UTC，YYYY-MM-DD）。 */
  day: string
  globalUsed: number
  /** 角色 id → 用掉几次。 */
  roleUsed: Record<string, number>
  limits: SmsMaxCallsPerDay
}

const UNLIMITED: SmsMaxCallsPerDay = { perRole: 0, global: 0 }

/** UTC 日（YYYY-MM-DD）：预算的结算单位。 */
function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

/**
 * 每日调用额度计数器。
 *
 * **只在真的要调模型时记账**：allow() 每调一次就占一格，所以调用方必须先把
 * "有没有嘴"判掉（没绑会话时不占额度，规则兜底本来就不花钱）。
 */
export class SmsCallBudget {
  private readonly limits: SmsMaxCallsPerDay
  private readonly now: () => number
  private day: string
  private readonly roleUsed = new Map<string, number>()
  private globalUsed = 0

  constructor(limits: SmsMaxCallsPerDay = UNLIMITED, options: { now?: () => number } = {}) {
    this.limits = { perRole: limits.perRole, global: limits.global }
    this.now = options.now ?? (() => Date.now())
    this.day = utcDay(this.now())
  }

  private roll(): void {
    const today = utcDay(this.now())
    if (today === this.day) return
    // 换日：整份清零。不保留"昨天用剩"——额度不是储蓄。
    this.day = today
    this.roleUsed.clear()
    this.globalUsed = 0
  }

  /**
   * 问一次"这条短信还能不能走模型"，能就占一格。
   *
   * 占格发生在**投递前**：投递失败（宿主 500、会话忙）也算一次尝试——
   * 否则一个总是失败的会话可以无限重试，额度形同虚设。
   */
  allow(roleId: string): SmsCallVerdict {
    this.roll()
    const roleUsed = this.roleUsed.get(roleId) ?? 0
    const perRole = this.limits.perRole
    const globalMax = this.limits.global
    // 两条线任一先到就算"到顶"，并把**先到的**那条报出来（日志里要能看出是哪条线）。
    if (perRole > 0 && roleUsed >= perRole) {
      return { ok: false, limit: 'role', roleUsed, globalUsed: this.globalUsed }
    }
    if (globalMax > 0 && this.globalUsed >= globalMax) {
      return { ok: false, limit: 'global', roleUsed, globalUsed: this.globalUsed }
    }
    const nextRole = roleUsed + 1
    this.roleUsed.set(roleId, nextRole)
    this.globalUsed += 1
    return { ok: true, roleUsed: nextRole, globalUsed: this.globalUsed }
  }

  /** 只读快照（诊断/日志用；不记账）。 */
  state(): SmsBudgetState {
    this.roll()
    return {
      day: this.day,
      globalUsed: this.globalUsed,
      roleUsed: Object.fromEntries(this.roleUsed),
      limits: { ...this.limits },
    }
  }
}
