/**
 * 流程 6：平台能力（推送 / 外部挂件 / 问卷 / 举报）。
 *
 * ## 这些是"平台功能，本镇不支持"
 *
 * 推送设备、外部挂件会话、每日问卷都是原版**运营侧**的能力：
 * 我们的世界是本地单机世界，没有推送服务、没有挂件宿主、没有问卷运营。
 * 所以一律给**合法空态 + code**，前端能正常打开面板并显示"暂无可用的…"。
 *
 * 举报是例外：受理本身是真的——写进服务日志并回一个回执号，便于用户/我们对照。
 */
import { CODES, refused } from './availability.js'

/** GET /push/devices：本机没有注册过设备。 */
export function projectPushDevices(): Record<string, unknown> {
  return {
    devices: [],
    registered: false,
    code: CODES.pushUnsupported,
    message: '本镇没有推送服务（平台功能）',
  }
}

/** POST /push/devices：注册请求被明确拒绝（不假装注册成功）。 */
export function projectPushRegister(): Record<string, unknown> {
  return refused(CODES.pushUnsupported, '本镇没有推送服务，设备不会注册', { devices: [] })
}

/** POST /push/devices/:id/opened：没有设备，就没有已读回执。 */
export function projectPushOpened(deviceId: string): Record<string, unknown> {
  return { device_id: deviceId, opened: false, code: CODES.pushUnsupported, message: '本镇没有推送服务（平台功能）' }
}

/** POST /widget/session：外部挂件没有宿主，就没有会话。 */
export function projectWidgetSession(): Record<string, unknown> {
  return {
    session: null,
    ticket: null,
    expires_at: null,
    code: CODES.widgetUnsupported,
    message: '本镇不提供外部挂件会话（平台功能）',
  }
}

/** GET /survey/current：没有在跑的问卷，questions 必须是数组。 */
export function projectSurveyCurrent(): Record<string, unknown> {
  return {
    id: null,
    submitted: true,
    questions: [],
    code: CODES.noActiveSurvey,
    message: '本镇没有正在进行的问卷（平台功能）',
  }
}

/** POST /survey/current/submit：没有问卷可交，明确拒绝。 */
export function projectSurveySubmit(): Record<string, unknown> {
  return refused(CODES.noActiveSurvey, '当前没有问卷，提交不会被受理')
}

/** POST /game/report：受理并记账，回一个可对照的回执号。 */
export function projectReportReceipt(input: { roleId: string | null; reason: string | null; now: string; seq: number }): Record<string, unknown> {
  return {
    ok: true,
    report_id: 'report-' + String(input.seq),
    role_id: input.roleId,
    reason: input.reason,
    received_at: input.now,
    code: CODES.reportLogged,
    message: '举报已记录到服务日志',
  }
}
/**
 * 流程 6b：注册 / 删号。
 *
 * 本地单机只有一个固定账号（账号来自配置，不是数据库），所以这两件事做不了。
 * 明确拒绝并给出 code，比"注册成功了但登不上"诚实，也比 501 让 UI 报未知错误好。
 */
export function projectRegisterRefusal(): Record<string, unknown> {
  return refused(CODES.noRegister, '本地单机只有一个固定账号，不开放注册')
}

export function projectDeleteAccountRefusal(): Record<string, unknown> {
  return refused(CODES.noAccountDelete, '本地账号由配置提供，不能在游戏里删除')
}
