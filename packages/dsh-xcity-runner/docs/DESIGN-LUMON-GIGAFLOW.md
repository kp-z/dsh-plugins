# Lumon 公司 · GIGAFLOW 训练框架（R700）

> 用户定下的方向：办公室叫 **Lumon公司**；核心业务是 **GIGAFLOW 的强化学习模型训练**；
> workspace 里每个 Agent 有自己的小 workspace，再分开放各自的配置。
> 这一页只讲**框架**：目录、数据怎么流、任务怎么分。不含训练脚本本身（还没开始做）。

## 1. 城里发生了什么

| 项 | 值 |
| --- | --- |
| 公司名 | `Lumon公司`（`place:office.tech_company_1` 的 label） |
| 在哪儿干活 | 办公室的工位（28 个座位，坐满才回家干） |
| 谁在做 | 五个居民，各自一个 DSH 会话，各有独立的 workspace |

## 2. 工作区布局

```
workspace/
├── tasks/<taskId>/<hash>.md      # 工单交付件（系统写，人不碰）
└── agents/<agentId>/             # ← R700 新增：每人一张桌子
    ├── repo/                     # clone 下来的代码（GIGAFLOW 放在这里）
    ├── config/                   # 他自己的训练配置、超参、实验开关
    ├── notes/                    # 读代码/读论文的结论
    ├── out/                      # 产物：日志、检查点清单、报告
    └── README.md                 # 第一次创建时写，之后不覆盖
```

固定约定：

- **只写自己的目录**；要用别人的成果，读它的 `out/`，不改它；
- `repo/` 是**自己的树**，不共享 —— 两个人同时改同一份代码是灾难；
- 目录在启动时按世界里的角色创建（幂等）；没有工作区根时函数返回 `null`，不编路径；
- 目录名做了字符过滤，`../` 之类的 id 不会跑出 `agents/`。

## 3. 角色怎么知道自己的桌子

两处提示词都会写明绝对路径：

| 场景 | 提示词里出现的话 |
| --- | --- |
| 执行工单 | 「你自己的桌子是 `/…/agents/agent-3`：repo/ 放 clone 的代码，config/ 放你这个人的配置，notes/ 放结论，out/ 放产物；不要写别人的目录。」 |
| 回短信 | 同上（后续接） |

## 4. GIGAFLOW 的工作怎么分

目标：从「没摸过」走到「能自己跑一次小规模训练」。五个阶段，**每个阶段一张工单**，
前一张的交付件就是后一张的输入（`upstreamOf()` 会把上游正文塞进下一条提示词）：

| # | 工单 | 产出（写进 out/ 或交付正文） |
| --- | --- | --- |
| 1 | 把 GIGAFLOW 仓库 clone 到自己的 `repo/` | 仓库路径 + 目录结构 + 关键入口文件 |
| 2 | 读代码：训练入口、配置系统、数据管线 | `notes/gigaflow-架构.md` |
| 3 | 写一份能跑的最小配置 | `config/smoke.yaml` + 为什么这些参数 |
| 4 | 跑通冒烟训练（小步数、小模型） | 命令 + 日志片段 + 跑通/卡住的确切位置 |
| 5 | 提出第一组真正的训练实验 | `config/exp-001.yaml` + 预期与判断标准 |

依赖是**真的依赖**：没有仓库就没法读代码。这也意味着前置失败会冻住后面 —— 板子上
已经能看到这个问题（`stuckOnFailed`），同一批单不该再排成直线。

## 5. 不做的事

- 不改前端产物（slowvale 站点）；
- 不共享 `repo/`；不写到工作区外；
- 不给额度开后门（短信 40/角色、工单 20/角色，天上限仍是 150）；
- 不在这一页里承诺训练结果 —— 阶段 4 能不能跑通是真实未知。
## 6. 项目背景（从飞书文档读来的，不是猜的）

来源：《GIGAFLOW Reward 调研文档》《GIGAFLOW 仿真器》。已复制到每个人的 notes/PROJECT-GIGAFLOW.md，
也放在共享的 workspace/lumon/PROJECT.md。

- 闭环 RL：学的是 R(s_t, a_t, s_{t+1})，每帧 10Hz；
- Reward 九项加权（goal / crash / offroad / redlight / comfort / l-align / speed / progress / yield），
  权重按区间随机化求多样性；12 个可配置参数；
- 已点名的分歧：现有 DLP 算的是单帧规划轨迹的奖励，不是闭环所需的状态-动作奖励；
- 仿真侧：GPUDrive 格式 Mapping、msim_xviz 仓库的转换与 rosbag 模块。

### 还没定的三件事（阻塞 clone，必须人给）

| # | 缺什么 | 为什么必须知道 |
| --- | --- | --- |
| 1 | GIGAFLOW 代码仓库地址 | 不能靠猜 URL 去 clone |
| 2 | 云端访问内网仓库的凭证 | 内网 devops.momenta.works 匿名访问被拒（401） |
| 3 | 冒烟训练的规模 | 决定阶段 4 的验收标准 |

## 7. 开工前的环境核对（R703，2026-12-12）

在云端 Gundam00 上实测，能做的和不能做的分开写：

| 检查 | 结果 |
| --- | --- |
| 内网仓库可达 | `devops.momenta.works` → **401**（DNS 解析到 10.11.0.100，18ms 响应；**网络通，只缺凭证**） |
| 外网可达 | `github.com` → **200** |
| 工作区可写 | `agents/agent-1/repo/` 写入探针成功 |
| 磁盘 | `/mnt/data` 1007G，已用 87%，剩 **131G** |
| git | 2.50.1 |
| python | 3.8.10（**GIGAFLOW 这类训练代码通常要 3.10+，先记着**） |

结论：**卡点只有两样**——仓库地址、访问凭证。其余环境齐了。

另外查过：公开网络上没有叫 GIGAFLOW 的对应仓库（搜到的是 Apple 的 self-play 论文与 SMARTS 等），
所以这个项目**只能从内网拿**，不能靠猜 URL。

## 8. 卡死的一轮（R706，2026-12-12 07:00 实测）

现场：

```
05:00  玩家短信到达，kp 的会话开始一轮
05:00  bash: .../notes/first-steps.md: Read-only file system   ← 写不进去
05:00  （他继续试，会话文件此后再无写入）
07:00  /api/dispatch → agent-1 idle:false, eligible:false       ← 两小时仍「在忙」
07:00  session.v4.jsonl.zstd 大小/时间停在 05:00
```

**结论：一轮可以永久卡住，且没有任何东西会把它收掉。** 后果是这个人对玩家永久沉默，
调度也不会再用他（eligible:false）——而玩家看到的只是「发了没反应」。

三条要修的（按优先级）：

1. **让角色能写**：会话权限档位给到 workspace-write（R705 的根因）；
2. **给一轮设上限**：超过 N 分钟没有新事件就判 stalled，释放会话（现在只有工单有 120s 超时，
   短信这条链路没有）；
3. **让玩家看得见**：线程里要能显示「对方正忙 / 这轮卡住了」——现在状态在服务端算出来了
   （replyStateOf → timed-out，10 分钟），但游戏界面不渲染它。
## 9. 角色没有手：agent 作用域不继承文件工具（R712，2026-12-12 16:00 定案）

`tool-policy.log` 里 **15 次尝试、0 次成功**，每次都是同一句：

```
tools.restrict() names unknown inherited tools "read", "write", "edit", "glob", "grep", "bash";
known inherited tools: team_task_create, team_task_get, team_task_list, team_task_update,
                      xcity_content, xcity_dispatch, xcity_open, xcity_report, xcity_status
```

三条事实（都有实测支撑）：

1. **agent 作用域只继承两类工具**：本插件的 `xcity_*` 和团队插件的 `team_task_*`；
2. 文件与 shell 工具**从来没进过这个作用域**，所以 `restrict` 一次传六个不认识的名字 → 整批作废；
3. `restrict` **只能收窄、不能加宽**（R609 已记录），所以对老会话再补一次也没用——
   `reapplyToolPolicy()` 从上线那天起就不可能成功。

### 结论

> 「让居民用 read/write/bash 干活」这条路在当前宿主里**走不通**，不是配置没调对。

### 两条可选路（需要人拍板）

| 方案 | 做法 | 代价 |
| --- | --- | --- |
| **A. 自己给手** | 插件注册 `xcity_files`（读/写/列目录）与 `xcity_run`（在自己工作区里跑命令），路径限定在 `agents/<id>/` | 我们要自己守住隔离；不依赖宿主作用域 |
| **B. 改宿主** | 让 fs/bash 插件对 agent 作用域可见 | 动的是 DSH 本身，不是这个插件的事 |

我倾向 A：它只影响小镇，不动宿主；而且「只能在你自己那棵树里写」这条边界能由我们自己保证。
bash 那一步要放开 git clone，需要单独想清楚（网络、超时、进程回收）。