/**
 * dialogue 域契约（2 条）。
 *
 * 对话：轮次、失败语义。
 *
 * 表格里的承诺、稳定性、验收与应用侧 `docs/CONTRACTS.md` 逐字一致；
 * `test/contracts.test.js` 会双向比对，改一边不改另一边会直接红。
 */
import type { ContractMeta } from './types.js'

export const DIALOGUE_CONTRACTS: readonly ContractMeta[] = [
  {
    id: "dialogue.turn",
    version: 1,
    stability: "standard",
    kind: "behavior",
    owner: "dialogue",
    summary: "`turnId` 归组；`thinking → acting* → replied/failed`，phases 不降级",
    // task-73：原来的验收文件 test/dialogue-state.test.js 测的是已删除的内置页面；
    // 这条契约本身仍活着（服务端发 SSE），改由 M6 验收测试钉住 turnId 与相位顺序。
    verify: "test/acceptance-m6.test.js",
  },
  {
    id: "dialogue.failure",
    version: 1,
    stability: "standard",
    kind: "behavior",
    owner: "dialogue",
    summary: "`failed` 必带原因；缺原因用兜底文案并记协议缺陷",
    verify: "test/acceptance-m6.test.js",
  },
  // task-73 删除：dialogue.ui（点选角色 → 底部面板 / Enter·Esc 开关）说的是已删除的
  // 内置页面；xcity 的对话界面现在由 slowvale 提供，不在本仓库，验收无处可挂。
]
