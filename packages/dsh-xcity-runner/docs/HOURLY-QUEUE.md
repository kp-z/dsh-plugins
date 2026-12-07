# 每小时队列

> 每轮从头部取 2–3 项；完成勾掉；新发现追加到尾部并标 `来源：本轮发现`。

## 进行中
- [x] W2-1 任务状态机（既有链路 + 成本护栏 R579 前已通）
- [x] W2-2 指派后角色会话跑一轮并写回结果（云实测 task-1 done）
- [x] W2-4 任务级 usage 落到 Task 上（R581，增量口径；未记到为 null 不是 0）
- [x] W3-4 `taskMaxCallsPerDay` 配置项（R581，每角色 20 / 全局不限）

## 待办
- [x] W2-3 失败原因带稳定前缀（R586：`[timeout]` / `[stale]` / `[undelivered]`）
- [x] W2-3b 失败原因码化（R587，协议层 + /api/tasks 暴露 failureCode）
- [ ] W2-3c 剩余三处失败原因走 taskFailure（无会话 / 额度 / 前置未满足）
- [x] W3-1 角色会话工具白名单（R585，写进提示词；权限在宿主侧，注释已写明）
- [x] W3-2 上下文分层注入（R586，四层标题 + 记忆最多 3 条）
- [x] W3-3 任务轮次超时（R582，默认 120s，可配；同角色串行已由调度保证）
- [x] W3-3b 全局并发 2（R584，taskMaxConcurrent，0=不限；排队不计入）
- [ ] W4-2 回复失败可见原因（会话缺失/预算/超时）
- [x] W4-1 模型回复写进活动账本（R576，云端实测成对出现）
- [x] W5-3a token 读日志改 Node 逐帧解压（R577，云端无 zstd 也能读）
- [x] W4-3 重启恢复验证（R589：重启后 tick 13030 / bound 5 / 预算计数 / 3 张工单全在）
- [x] W4-4 幂等评估（R586：内容级去重会吞合法消息，需客户端幂等键；决定见 DECISIONS D6）
- [x] W5-1 `GET /agent-world/api/tasks`（R579）
- [x] W5-2 `GET /agent-world/api/health`（R579，lastError 接内容层错误 R580）
- [x] W5-3 token 报表（按角色，R579；按天待做）
- [ ] W5-4 日志轮转
- [x] W5-5 `tools/cloud-start.sh|cloud-stop.sh|cloud-smoke.sh`（R583）
- [x] W1-1 工作与工位绑定（R588：不在工位所在场所不涨进度）
- [x] W6-1 契约测试：新端点都在账本里（R574 起生效，含允许清单校验）
- [x] W6-3 运维文档（R591：三脚本 + 只读端点 + waitingFor 语义）
- [x] W6-2 死代码清理（R585，全树扫描：仅 2 个真死导出，已删）

## 本轮发现（待排期）
- [x] 会话日志读取（R625）：tools/read-session.mjs，必须用云端自带 node（系统 node 20 没有 zlib.zstd*）
- [x] 改绑把 kp 弄哑（R626）：新会话没选模型 → 一轮只有 turn/start+turn/end、无任何消息；
      已加"改绑后补选模型"，并把 kp 恢复回原会话（聊天已验证："在，正睡着呢，有事明早说。"）
- [ ] **角色工具集仍未知（R624 之后）**：探针读不到 agent 作用域的工具有哪些（names()/get() 都不可用），
      canWrite 已改为 null。可信证据只有模型自己的话「本会话只有 xcity_* 工具」。
      已向 kp 发问"列出你的工具名"，SMS 额度计数 +1（说明模型轮次确实跑了），
      但回复没出现在短信线程预览里；会话日志是 zstd（session.v4.jsonl.zstd），还没解码确认。
      下一步：解码会话日志看它到底回答了哪些工具名。
- [ ] 备选方案 A：由 xcity 插件**自注册**一个写文件的工具（如 xcity_write），角色调用它交付，
      不依赖宿主的文件工具策略。属新增概念，等确认。
- [x] 冒烟加派单资格与地图数据检查（R619），避免"看起来正常、其实整块没数据"
- [x] 清理 /mnt/data/xcity-staging（840MB，升级已完成，7801 已停）— 磁盘回到 130G 可用
- [x] 角色没有真实工作区（R599：home/workspace，按任务分区 tasks/<taskId>、每人 agents/<agentId>）
- [ ] **升级后工单没人接**：任务 ready 不派单。已补"读不到模型时自动补选"（R600），仍无效 → 下一步给 available() 加诊断输出（哪个门挡的：无 sessions 服务 / 无模型 / 非空闲）
- [ ] 只加载会话 cwd 仍是 home/xcity（老会话）；新会话应指向 workspace，需要重建绑定
- [x] 城市地图完全可用（R611/R613/R614/R615/R616）：真名、人数、街区→场所列表、场所详情在场名单、点击进入。
      办公区摘要也在场所改为可进入场景后正常显示（"科技公司 · 办公室 1 人"）。
- [x] 城市地图六点 id（R611）：前端产物静态表 Zr/Ba 给出真实 id：place:office/residential/commercial/downtown/outdoor/agriculture。
      已按此建街区，「0 片街区」→「6 片街区」。
- [ ] **地图节点名仍显示「某处」**：名字取 E.getLocationName(id)（世界 store），同样的函数对我们的真实场所（place:office.tech_company_1）是正常的，
      说明这六个 id 的条目被客户端丢掉了（换 place_type 街道/venue、换 scene 都试过，无效）。
      下一步：在页面里把 world store 的 places keys 打出来（注入式调试或 devtools 断点），确认客户端到底收了哪些 id。
      已排除的条目形状（R612 实测，别再试）：place_type=street / venue、scene=街道或 company、
      带 asset + parent_id=null、加 id 字段（加 id 反而让地图面板直接报错 → 已回退）。
- [ ] **旧街区条**（已废弃）：：已补 district 层、x/y、type、place_counts、/config.world_map，
      地图仍显示「0 片街区 · 全城 0 人 · 某处」。已排除：world_map.positions 驱动（改坐标无效）、
      裸名与 place: 前缀 id（apartment/office/shop/downtown/park/farm 都试过，无匹配）。
      下一步：从产物里抽出构造这六个条目的组件，读出它的 id 方案，别再猜
- [x] 玩家明确命令服从度低（R596：命令立即执行 + 答复一致化，云实测 sleeping→working）
- [ ] 命令打断工单后的收尾：现在靠 timeout 判 failed，可以改成 `[interrupted-by-order]` 立即结单
- [x] 云端 DSH 版本导致设置写不进（R593：升级到 0.2.3-alpha.4，隔离实例先验证）
- [x] 升级后插件路由 401（R594：显式 auth anonymous）
- [ ] 清理 `/mnt/data/xcity-staging`（约 700MB，留作下次升级的验证环境）
- [x] 工单"为什么不动"不可见（R590：waitingFor 五种状态，纯推导）
- [ ] 消息气泡时间显示「第739955天」：前端把真实 ISO 喂给游戏历换算；服务端可给独立游戏时间字段（不改前端，需查前端读哪个字段）
- [ ] 云端未装 zstd：会话日志需 Node 逐帧解压（验证脚本已排 W4）
- [ ] `attachToWorkspace` 返回 false：角色会话不在工作区列表里（不影响链路，但影响可观测）