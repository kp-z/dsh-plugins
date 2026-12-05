/**
 * 流程 7：世界与角色的写操作（建世界 / 建角色 / 删角色）。
 *
 * ## 为什么不假装成功
 *
 * 这三个动作在这套世界里**没有语义**：
 * - 世界来自真实工作区（一个工作区一座小镇），不能凭空再建一个；
 * - 角色就是真实的 subagent，由会话/绑定产生，不是玩家捏出来的；
 * - 删角色等于删一个正在工作的 agent，不是一条 HTTP 请求能做的事。
 *
 * 所以明确拒绝（ok:false + code），而不是回一个假 id 让前端跳进一个不存在的世界。
 * 读接口（world/list、world/:id/info、role/list…）仍然照常给真数据。
 */
import { CODES, refused } from './availability.js'

export function projectWorldCreateRefusal(): Record<string, unknown> {
  return refused(CODES.noWorldCreate, '世界由真实工作区派生，不能通过 HTTP 新建')
}

export function projectRoleCreateRefusal(): Record<string, unknown> {
  return refused(CODES.noRoleCreate, '角色就是真实的 subagent，由会话绑定产生，不能在游戏里新建')
}

export function projectRoleDeleteRefusal(roleId: string): Record<string, unknown> {
  return refused(CODES.noRoleDelete, '角色就是真实的 subagent，不能在游戏里删除：' + roleId, { role_id: roleId })
}
