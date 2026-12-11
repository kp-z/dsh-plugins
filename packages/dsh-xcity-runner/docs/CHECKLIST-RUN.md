# 小镇怎么跑、怎么看（一页）

> 这份只回答“我现在想看看它 / 它好像不工作”两种情况。设计取舍见 `PLAN-HOURLY.md`，
> 历史发现见 `HOURLY-QUEUE.md`。

## 1. 三个地址

| 用途 | 地址 | 说明 |
| --- | --- | --- |
| 小镇本体（游戏画面） | http://127.0.0.1:7788/ | 需要登录，见 §3 |
| 监控页 | http://127.0.0.1:7799/agent-world/monitor | 不用登录，带启停按钮 |
| 数据接口 | http://127.0.0.1:7799/agent-world/api/... | health / digest / activity / tasks |

日报里 **`gaps`** 是「决策缺口」：今天挑意图时有多少次走投无路、卡在哪一档
（`no-work-station` / `night-no-rest` / `no-social-station`…）。`ok` 之外全是 0，
就说明街上那些「休息」是他自己选的，不是卡住。

两个端口都走 SSH 隧道到云端那台机器。**隧道断了，上面三个地址全部打不开**，见 §4。

## 2. 起停（只有两件事：开 / 关）

**开一次就一直跑**，不会因为你没发消息、没打开页面就自己停。判定永远是这一个接口：

```bash
curl -s http://127.0.0.1:7799/agent-world/api/lifecycle
# {"running":true,"paused":false,"tickMs":500,"autoStart":true,...}
```

`running` 就是答案；`autoStart:true` 表示**服务重启后也会继续跑**，不用再手动开一次。

```bash
# 开（之后一直保持运行）
curl -sS -X POST http://127.0.0.1:7799/agent-world/api/lifecycle \
  -H "content-type: application/json" -d '{"action":"start"}'

# 关（只有这条命令会让它停）
curl -sS -X POST http://127.0.0.1:7799/agent-world/api/lifecycle \
  -H "content-type: application/json" -d '{"action":"stop"}'
```

监控页右上角也是这两个按钮：http://127.0.0.1:7799/agent-world/monitor

速度：`tickMs = 500`，即 **一天 = 12 分钟真实时间**（1 格 = 500ms = 1 游戏分钟）。

```bash
# 启动（只让人动起来，不花模型调用）
curl -sS -X POST http://127.0.0.1:7799/agent-world/api/lifecycle \
  -H "content-type: application/json" -d '{"action":"start"}'

# 停止
curl -sS -X POST http://127.0.0.1:7799/agent-world/api/lifecycle \
  -H "content-type: application/json" -d '{"action":"stop"}'
```

也可以在监控页右上角点「启动 / 停止」。

速度：`tickMs = 500`，即 **一天 = 12 分钟真实时间**（1 格 = 500ms = 1 游戏分钟）。

## 3. 登录账号

游戏站点是**本地单机**模式，只认配置文件里的一个账号，不开放注册：

```yaml
slowvale:
  email: demo@slowvale.dev      # 默认值
  password: slowvale123         # 默认值
```

改它：编辑云端 `home/profiles/xcity-cloud/cordis.patch.yml` 的 `slowvale:` 段，重启生效。

## 4. 打不开时先看这三样

```bash
# ① 隧道在不在（最常断的就是它）
tools/cloud-tunnel.sh status     # 通的话打印 → 200
tools/cloud-tunnel.sh up         # 断了就起一条

# ② 服务在不在
curl -s -m 5 http://127.0.0.1:7799/agent-world/api/health

# ③ 世界在不在跑
curl -s -m 5 http://127.0.0.1:7799/agent-world/api/lifecycle
```

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 三个地址全打不开 | 隧道断了 | `tools/cloud-tunnel.sh up` |
| 页面能开，人不走 | 世界是停的 | 点「启动」或 POST lifecycle start |
| 监控页显示 `target-unreachable` | 隧道断了（服务端正常） | 同上 |
| 游戏页要登录 | 单机固定账号 | 见 §3 |
| 侧边栏没有「小镇监控」 | 面板注册没被宿主接受 | 直接用 §1 的监控页，不依赖宿主 |

## 5. 东西都落在哪

| 内容 | 路径（云端） |
| --- | --- |
| 工单交付件 | `home/workspace/tasks/<taskId>/*.md` |
| 角色 ↔ 会话绑定 | `home/xcity/bindings.json`（改前自动备份 `.bak-*`） |
| 世界存档 | `home/.xcity/`（按会话分目录） |
| 服务日志 | `logs/dsh.log`（超 20MB 自动轮转，留 5 份） |

## 6. 一张图说不清的几件事

- **人有多少**：由花名册席位决定（`roster.seats`），代码里没有上限；加席位就加人。
- **谁住哪**：`homeOf()` 按编号固定分配，不会轮流睡遍全城。
- **几点做什么**：`domain/dayplan.ts` 的三张作息表 + 周末表（周末没有上班段）。
- **他在干嘛**：监控页的「最近发生」是模拟内核自己记的活动，不是猜的。

## 7. 最省事的每日检查

```bash
cd <repo>/packages/dsh-xcity-runner && bash tools/cloud-smoke.sh
```

一次跑完：四个端点状态码、今日 token 用量、派单资格、地图数据完整性。全部只读，不花模型调用。