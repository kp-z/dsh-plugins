/* 流程 1：把 Lark 任务状态字段隔离在协议适配边界。 */
export const LarkAdapter = Object.freeze({
  taskStatusFromRemote(raw) {
    const completedAt = String(raw?.completed_at ?? '')
    if ((completedAt && completedAt !== '0') || String(raw?.status ?? '').trim().toLowerCase() === 'done') return 'completed'
    const status = String(raw?.status ?? '').trim().toLowerCase()
    return ['todo', 'in_progress', 'suspended', 'deprecated'].includes(status) ? status : 'todo'
  },
})
