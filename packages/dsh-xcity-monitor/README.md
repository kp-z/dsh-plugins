# @kpeace/dsh-xcity-monitor

只读监控插件：**一块面板同时盯本机与云端的 xcity**。

它和 `dsh-xcity`（运行插件）是两件事：

| | @kpeace/dsh-xcity-runner（运行） | @kpeace/dsh-xcity-monitor（监控） |
|---|---|---|
| 干什么 | 跑世界、推进模拟、驱动角色 | 只读快照 + 转发 pause/resume/reset |
| 写世界 | 是（唯一写者） | **不写**，连存档目录都不需要 |
| 装在哪 | 云端 / 本机都行 | 你观察用的那台机器 |
| 依赖 | 内容库、会话、可选 webServer | 只要 webServer（软依赖） |

## 它怎么看见世界

监控插件只做代理：浏览器 → 本地 `/xcity-monitor/api/*` →（带 token）→ 目标机器的 `/agent-world/api/*`。
所以 token 只在服务端出现，**永远不进浏览器**。

```
GET  /xcity-monitor/api/targets                   目标清单 + 探活（ok/latencyMs/protocol/error）
GET  /xcity-monitor/api/world?target=<id>         透传世界快照（形状与运行插件一致）
POST /xcity-monitor/api/command?target=<id>       透传世界命令（pause/resume/reset …）
GET  /xcity-monitor/api/lifecycle?target=<id>     读运行状态 {running, paused, tickMs, autoStart}
POST /xcity-monitor/api/lifecycle?target=<id>     真正启停 {action:"start"|"stop"}
GET  /xcity-monitor/api/tokens?target=<id>        token 用量（window=24h|all）
GET  /xcity-monitor/api/health                    自身存活
```

**`command` 与 `lifecycle` 不是一回事**：`pause/resume` 只改世界的 `paused` 标志；`lifecycle` 起停的是**推进定时器**。
`autoStart:false` 的部署里光 `resume` 不会让 tick 动起来——面板上的「启动」走的是 lifecycle，并且会顺手解冻：
否则用户看到的是 `running:true` 但 tick 不走，等于按钮没反应。

白名单之外一律 404 —— 监控插件不该有别的能力。

## 配置（`cordis.patch.yml`）

```yaml
- insert:
    - id: xcity-monitor
      name: "@kpeace/dsh-xcity-monitor"
      config:
        routePrefix: /xcity-monitor
        targets:
          - id: local            # 同进程的 dsh-xcity
            name: 本地
            kind: local
            baseUrl: ""          # 留空 = 宿主自己的 127.0.0.1:<port>

          - id: cloud            # 另一台机器
            name: 云端
            kind: remote
            baseUrl: http://127.0.0.1:7799   # 建议走 SSH 隧道，不要公网裸奔
            tokenEnv: XCITY_CLOUD_TOKEN      # 只写变量名，token 放启动环境
            timeoutMs: 8000
```

**token 纪律**：配置里只出现环境变量名。缺变量时接口返回 503 `target-token-missing`，不会去猜。

**本地目标怎么找同源端口**（R549 决定）：依次尝试 `webServer.port` → `server.address().port` → **loopback Host 头**（仅 `127.0.0.1` / `localhost` / `[::1]`），都拿不到才 500 `target-config`。
保留第三条是因为仓库里没有插件读得到宿主端口的公开字段，只靠前两条会让"本地监控"开箱即死；
而非 loopback 的 Host 一律不认，避免伪造 Host 把代理指到别处。

## 安装

```bash
cd packages/dsh-xcity-monitor && npm run build
./tools/install.sh desktop      # 需要写 ~/.dsh 的权限
```

`install.sh` 做四件事：构建 → `dsh plugin add file:<本目录>` → 把包名加进 profile 的 `dsh.profile.bundles`（顺带删掉运行插件补丁里那块临时挂载，避免同 id 加载两次）→ 打印重启提示。

> 运行插件已改名为 `@kpeace/dsh-xcity-runner`（目录名仍是 `packages/dsh-xcity`，插件 id 仍是 `xcity`，HTTP 前缀仍是 `/agent-world`）。
装完重启 DSH，左侧多一个「监控」tab。

## 验收（可复算）

1. `node --test test/` → 23 项全绿（代理透传、token 缺失、超时、不可达、白名单、探活降级）。
2. 面板里切「本地 / 云端」，状态点与 `最后更新` 跟着变；断网时**保留上一份快照**并显示错误码。
3. 点暂停后目标机器 `paused:true`、tick 停住；再点启动恢复。

## 明确不做

- 不写世界、不存档、不建会话；
- 不做多目标聚合（一块面板一次看一个目标，切换即可）；
- 不在浏览器里直连远端（CORS 与 token 都是坑，代理更简单）。