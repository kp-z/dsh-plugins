/**
 * R587：任务失败的**可机读**原因码。
 *
 * 为什么放在协议层：码是写给面板/报表消费的契约，而 routes 边界只许 import
 * protocol/runtime/scene。放在适配层会让"取码"这件事只能靠复制粘贴一份正则。
 *
 * 句子（`failureReason`）保留人话细节，码（`failureCode`）供统计——两者一起存，
 * 谁都不用猜。
 */
export const TASK_FAILURE_CODES = [
  'timeout',
  'stale',
  'undelivered',
  'no-session',
  'budget',
  'blocked',
  'rejected',
] as const

export type TaskFailureCode = (typeof TASK_FAILURE_CODES)[number]

/** 拼成 `[code] 人话`。已经带同码前缀的不重复加。 */
export function taskFailure(code: TaskFailureCode, message: string): string {
  return message.startsWith('[' + code + ']') ? message : '[' + code + '] ' + message
}

/** 从 `[code] ...` 里取码；没有或不认识就返回 null（老数据不编）。 */
export function failureCodeOf(reason: string | null | undefined): TaskFailureCode | null {
  if (typeof reason !== 'string') return null
  const match = /^\[([a-z-]+)\]/.exec(reason)
  if (match === null) return null
  const code = match[1] as TaskFailureCode
  return TASK_FAILURE_CODES.includes(code) ? code : null
}