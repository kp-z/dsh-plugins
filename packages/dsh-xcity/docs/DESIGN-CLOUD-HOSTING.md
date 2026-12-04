# 云端运行 XCity + 本地只看板：设计方案

> 目标：小镇（模拟 + 角色"脑子"）跑在云端机，本地 DSH 只留一个**监控/控制面板**。
> 本文只讲设计与取舍，不含实现。所有"现状"都有代码/实测出处。

## 0. 结论先行（三句话）

1. **可以做，而且改动不大**：插件对宿主的硬依赖只有 `tools`（`src/index.ts:81`），`webServer` 是软依赖（`:1487-1490`），
   所以"没有界面的云端 DSH"本来就能跑；我们做冒烟测试时用的 `dsh --profile xcity-3 --port 3190 --no-open` 就是这套。
2. **云托管本身不省 token**。现在烧 token 的是**角色脑子**（DSH 角色会话，每轮把整段历史重发，实测 96% 命中缓存、
   机器级 1.9B cached/24h）。把进程搬到云上，单价一样；**真正要改的是"脑子怎么叫"**（见 §6）。
3. 推荐分两阶段：**阶段 0 云端跑整套 DSH（今天就能做，零代码）→ 阶段 2 抽出无头服务 + 有界脑**（省 token、去掉全局 DSH 依赖）。

## 1. 现状基线（事实）

| 事实 | 出处 | 对云化的含义 |
|---|---|---|
| 插件硬依赖只有 `tools` | `src/index.ts:81` | headless profile 可加载 |
| `webServer` 软依赖，没有它世界照跑 | `src/index.ts:1487-1490` | 云端可以只跑模拟不挂 HTTP（但我们要挂） |
| 全部 HTTP 收在单前缀 `/agent-world` | `src/routes/index.ts:5`、`router.ts:149` | 反向代理只需一条规则 |
| 世界状态落 `<workspace>/<stateDir>`，单一写者 | `src/state.ts`、`docs/ARCHITECTURE.md` | 只能有**一个**进程写世界，云与本地不能同时跑 |
| slowvale 前端自带端口（默认 7788，可配 host） | `src/config.ts:182-190` | 云端可直接对外提供小镇画面 |
| 角色"脑子"= DSH 会话 + bindings | `src/bridge/character-bridge.ts`、`bindings.json` | 云化必须决定：会话也搬上云，还是换成直连模型 |
| `autoStart` 已设为 false（R545） | `packages/dsh-xcity/cordis.patch.yml` | 上云后要显式打开，避免"部署即烧钱" |

## 2. 三种拆法

| 维度 | **A. 云端整套 DSH** | **B. 抽出无头服务** | **C. 混合（云 sim + 本地脑）** |
|---|---|---|---|
| 云端跑什么 | `dsh --profile xcity-cloud`（插件 + 角色会话） | 独立进程：sim + HTTP + 直连模型 | 云跑 sim，本地 DSH 提供角色会话 |
| 代码改动 | **0**（只有配置） | 中：拆 `sim/`+`routes/`+脑调用，破 cordis 依赖 | 大：跨网络投递会话，状态机复杂 |
| 本地 DSH 角色 | 纯客户端（代理 + 看板） | 纯客户端 | 仍是执行者（token 仍烧本地） |
| token 影响 | 不变 | **可降**（有界 prompt + 摘要） | 不变 |
| 运维复杂度 | 低（DSH 已会装） | 中（自管进程/依赖/升级） | 高（两处状态） |
| 主要风险 | 云端要有模型凭证与 DSH 版本一致性 | 边界拆分期回归风险 | 半断网时两边都半死 |

**取舍**：先 A 验证"云端托管 + 本地面板"这条路（今天就能跑通，零代码），同时把 B 的**省 token**部分（有界脑）
在 A 上先做——两者不冲突：脑的实现可以换，托管形态不用变。C 直接排除：它把 token 留在本地，还多一层网络状态机。

## 3. 推荐架构

```
云端机（唯一写者）                         本地
┌──────────────────────────────┐      ┌───────────────────────┐
│ dsh --profile xcity-cloud    │      │ xcity 看板（远程模式） │
│   ├─ sim 循环（1tick=1游戏分）│◄─────│   └─ 本地代理           │
│   ├─ 角色脑（会话/直连模型） │ HTTPS│      /agent-world/*   │
│   ├─ world.json / events.jsonl│ +Bearer└───────────────────────┘
│   └─ slowvale 前端 :7788     │◄──── 浏览器（直接看画面）
└──────────────────────────────┘
```

两条数据路径要分清：
- **看板路径**：本地 DSH →（代理）→ 云端 `/agent-world/api/*`，只读快照 + 命令转发；
- **画面路径**：浏览器 → 云端 slowvale 端口（`/world/index.html`），本地不参与渲染。

## 4. 本地看板的"远程模式"（最小改动）

现状：看板用**相对路径**打 `/agent-world/api/world`，所以只要让本地插件的这几个路由**变成代理**，面板一行都不用改。

新增配置（`src/config.ts`）：

```yaml
xcity:
  mode: local            # local | remote
  remote:
    baseUrl: https://town.example.com
    tokenEnv: XCITY_REMOTE_TOKEN   # 不落盘，从环境变量读
    timeoutMs: 8000
  # 远程模式下这些必须为空/关闭，避免第二次写世界：
  stateDir: .xcity-remote-readonly
  autoStart: false
```

规则（按重要性）：
1. `mode: remote` 时**不建世界、不跑 sim、不绑定会话**；`currentWorld()` 只来自远端快照缓存。
2. 所有 `/agent-world/api/*` 请求原样转发（方法/查询串/体），只加 `Authorization: Bearer`。
3. 远端不可达 → 返回 `503 {error:{code:"remote-unreachable"}}`，看板显示"云端离线"并**保留上一份快照**（不要清空成空白）。
4. `mode: remote` 下拒绝任何会写本地存档的路径（防御性，防止配置写错双写）。

## 5. 接口契约（云端对外）

| 端点 | 方法 | 用途 | 备注 |
|---|---|---|---|
| `/agent-world/api/world` | GET | 世界快照（含 agents/tasks/activities/intentStats/skills） | 看板 2s 轮询 |
| `/agent-world/api/events` | GET(SSE) | 增量事件流 | 代理要支持长连接与心跳 |
| `/agent-world/api/command` | POST | `pause/resume/reset/setSpeed/dispatch/hire/...` | 白名单转发 |
| `/agent-world/api/say` | POST | 让某角色说一句 | 用于面板调试说话泡 |
| `/agent-world/api/bridge` | GET | 前端该连哪个 slowvale 端口 | 云端返回**公网**地址 |

契约纪律：
- **只增不改**：字段加可选键；面板忽略未知键（现有 `agents[].skills` 就是这么加的）。
- **版本头**：响应带 `x-xcity-protocol: <n>`；本地代理发现主版本不一致时只读降级并提示。
- **幂等**：`command` 带客户端生成的 `command_id`，重试不重复执行。

## 6. token 账（云托管省不了，脑设计才省）

实测基线（本机 24h，机器级）：输入 49.0M / 输出 4.88M / **缓存读 1.896B** / 9017 轮；xcity 约占 1/3。

| 动作 | 现在 | 云端以后 | 说明 |
|---|---|---|---|
| sim tick | **0 调用** | 0 | `1 tick = 1 游戏分钟`，纯 CPU |
| 角色说话/决策（DSH 会话） | 每次全量历史重发 | 同左（**除非**换脑） | 这是大头 |
| 有界脑（推荐） | — | persona + 记忆摘要 + 最近 6 轮，硬上限 | 预计降到现有 1/4~1/5；需实测 |
| 睡/闲时主动搭话 | 睡眠门槛已降 | 保持 | `SLEEP_TICKS=300` + `energy<60` |

**结论**：把"脑"换成有界 prompt（我们已有 `bridge/plan-prompt.ts` 的预算写法可以照搬），是唯一能真正降 token 的改动；
托管只是让它跑在更稳的机器上。**先做脑，再谈云**，否则云化只会让账单换个机器付。

## 7. 部署

- **进程**：`dsh --profile xcity-cloud --port <p> --host 127.0.0.1 --no-open`（外网经 Caddy/Nginx 反代，不直接暴露）。
- **状态目录**：`<workspace>/.xcity`；挂持久卷；**只给云端进程写权限**。
- **健康检查**：`GET /agent-world/api/world` 返回 200 且 `tick` 前进；连续 3 次失败 → 重启进程（世界会从 checkpoint 续跑）。
- **日志**：`events.jsonl` 已有 177 MB 无轮转的教训 → 上云前必须按大小/日期轮转（例如 50 MB × 5）。
- **升级**：先在一台影子实例用**同一份存档副本**跑通 `npm run build && npm test`，再切流量。

## 8. 安全

- **传输**：只走 HTTPS（反代终结 TLS）；本地代理校验证书，不接受明文远程。
- **认证**：`Authorization: Bearer <token>`，token 从环境变量读、不入库、不入日志；只读 token 与命令 token 分开（看板可以只读）。
- **暴露面**：slowvale 前端与 API 都可公网，但 API 必须带 token；前端只读快照，不含写操作。
- **CORS**：不需要——看板走本地代理（同源），别为此开 `*`。
- **审计**：所有 `POST /command` 记 `at, kind, command_id, result`，保留 7 天。

## 9. 迁移步骤（每步可回滚）

| 步 | 做什么 | 验收 | 回滚 |
|---|---|---|---|
| 0 | 云端装 DSH + 拷 `world.json`；`autoStart:false` 起来，只读验证快照 | `tick` 与本地一致、tests 全绿 | 关进程，本地照旧 |
| 1 | 本地加 `mode: remote` 代理；面板指向云端 | 面板能看状态、能 pause/resume | 改回 `mode: local` |
| 2 | 云端开 `autoStart:true`，**停掉本地世界**（单一写者） | 24h 无重启、tick 连续、无重复写 | 停云端，重启本地 |
| 3 | 换有界脑（先在一个角色上 A/B） | 同等人格表现下 token 降 ≥50%，无"失忆"投诉 | 切回会话脑 |

## 10. 失效模式

| 故障 | 表现 | 处理 |
|---|---|---|
| 云本地网络断 | 面板显示"云端离线 + 最后快照时间" | 只读降级，不本地起世界 |
| 云端进程挂 | tick 停 | 健康检查重启；存档 checkpoint 续跑 |
| 两边同时跑（配置错） | 存档互相覆盖 | `mode: remote` 禁用本地写；启动时检测锁文件 |
| 模型额度耗尽 | 角色不说话但 sim 继续 | 脑失败要**显式**落到事件（已有 `reply.state=failed` 的先例） |

## 11. 明确不做

- 不做多实例集群/分片：这是三个角色的小镇，单进程足够。
- 不做云端渲染农场：`slowvale` 是浏览器渲染，服务端只发状态包。
- 不为云化加新协议：沿用现有 `/agent-world/api/*` + SSE，只加一个远程代理模式。
- 不在本地保留"影子世界"：双写是一切脏数据的源头。

## 12. 验收（可复算）

1. 云端 `GET /api/world` 连续 10 分钟 `tick` 单调递增，且本地看板显示同一 `tick`（差值 ≤ 1 个采样周期）。
2. 拔网线 30 秒：看板显示离线 + 最后 tick；恢复后 5 秒内自动续上。
3. 云端 `world.json` 的 mtime 只由云端进程更新；本地 `stateDir` 无任何写入。
4. 有界脑 A/B：同一存档跑 2 小时，token（input+cacheRead+output）低于会话脑的 50%，且承诺兑现率不下降。