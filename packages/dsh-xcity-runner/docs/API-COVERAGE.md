# 前端接口覆盖账本

> 口径：**每个非 admin 端点一行**，状态只有四类，不许含糊。
> 生成依据：前端构建产物 `slowvale-site/assets/app-*.js` 的 API 层（`H.get/post/...`）
> 与 `GameView-*.js` 的读取代码，不是设计稿推测。
>
> - **真实**：数据来自世界（agents / activities / episodes / logs / places）或玩家输入；
> - **派生**：由世界数据推算（外观、熟悉度、目录）；
> - **空态**：世界里确实没有这个系统，返回**结构完整**的空响应 + 明确 `code`，并说明为什么空；
> - **未实现**：静默回 `{}` 让前端自己吞。**本表此类必须为 0**（契约测试强制）。

## 0. 结论（本轮）

| 项 | 数值 |
| --- | --- |
| 任务卡列出的"缺口" | 41 |
| 其中是**本服务 API** 的 | 34 |
| 其中是前端路由 / 第三方服务的（不是我们的端点，见 §3） | 7 |
| 清零后"未实现" | **0** |
| 静默 `{}` 兜底 | **已删除**：未知路径一律 501 + `detail.code` + allow 列表 |
| 路由拆分模块 | role-dossier / player-panel / notes / shop / platform / worlds / availability |

**为什么只有 34 条是真 API**：任务卡那 41 条是从 bundle 里扫 `"/xxx"` 字面量得到的，
把 vue-router 的页面路径（`/worlds`、`/world/:worldId`…）和第三方 Surveys SDK 的
`/api/surveys/?token=` 也算了进去。证据见 §3，每条都给出 bundle 里的原文位置。

## 1. 缺口清零明细（34 条 API）

| 端点 | 方法 | 前端面板 | 状态 | 数据来源 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `/game/role-memories` | GET | 角色档案·记忆页签 | 真实 | `world.agents[].episodes` | 按天从新到旧分页；与玩家同场的情节标 `player_bond` |
| `/game/role-changes` | GET | 角色档案·变化页签 | 真实 | `world.activities` | 每段活动一条里程碑；`summaries` 给空数组（本镇没有每日财务结算） |
| `/game/player/sticky-note` | POST | 互动面板·便利贴 | 真实 | `NoteStore`（玩家输入） | 回 `{world_id, role_id, action_id}`；快照 `role.player_note` 同步 |
| `/game/player/sticky-note/clear` | POST | 互动面板·便利贴 | 真实 | `NoteStore` | `cleared:false` 表示本来就没有，不假装清过 |
| `/game/player/urgent-message` | POST | 会话·紧急留言 | 真实 | 写入该角色短信线程 | 会触发回复器；不是空回执 |
| `/game/report` | POST | 举报 | 真实 | 请求 + 服务日志 | 回 `report_id`，并写一行日志 |
| `/game/player/wallet/sync` | POST | 钱包·同步 | 真实 | 本地固定钱包 | 与快照 `viewer.phone.wallet` 同源 |
| `/game/player/outfit-suggestion` | POST | 互动面板·换装建议 | 派生 | `appearanceOf` + 性格卡 | 描述角色当前这身，不编商品 |
| `/game/player/stance` | GET | 互动面板·姿态（预留） | 派生 | `world.agents[].affinity` | 当前 bundle 无渲染调用点，形状仍对回世界 |
| `/registry/:id` | GET | 物品/配方详情 | 派生 | `registry.ts` 目录 | 同时给 `entry` 与 `entries`，查不到给 code |
| `/game/player/shop` | GET | 互动面板·玩家商店 | 空态 | 无商品体系 | `products/items` 结构完整 + `shop_not_available` |
| `/shop/overview` | POST | 商店首页 | 空态 | 无商品体系 | 原来 **501**，现在空态 + code，UI 不再报错 |
| `/shop/entries` | GET | 能量/流水 | 空态 | 无商城流水 | 空列表 + code |
| `/shop/month-card` | GET | 月卡 | 空态 | 不售卖月卡 | `month_card:null` + code |
| `/shop/orders` | GET | 订单 | 空态 | 无订单体系 | 空列表 + code |
| `/shop/energy` | POST | 能量余额 | 空态 | 无能量体系 | `{energy:0, entries:[]}` + code |
| `/shop/checkout` | POST | 结算 | 空态 | 无支付通道 | 显式拒绝 `ok:false, code=shop_not_available` |
| `/shop/cancel-checkout` | POST | 取消结算 | 空态 | 无支付通道 | 显式拒绝 |
| `/shop/entry-ticket` | POST | 入场券 | 空态 | 无票务体系 | 显式拒绝 |
| `/shop/items/use` | POST | 使用道具 | 空态 | 无商品体系 | 显式拒绝 |
| `/shop/boost` | POST | 商店加速 | 空态 | 无商品体系 | 显式拒绝 |
| `/shop/refresh` | POST | 刷新订单 | 空态 | 无订单体系 | 显式拒绝 |
| `/shop/apple/checkout` | POST | App Store 下单 | 空态 | 无内购通道 | 显式拒绝 |
| `/shop/apple/cancel` | POST | App Store 取消 | 空态 | 无内购通道 | 显式拒绝 |
| `/shop/apple/transaction` | POST | App Store 收据 | 空态 | 无内购通道 | 显式拒绝 |
| `/game/player/wallet/pay` | POST | 钱包·支付 | 空态 | 无支付通道 | 显式拒绝 `wallet_pay_unsupported` |
| `/game/player/personality-reset` | POST | 互动面板·性格重置 | 空态 | 无持久层 | 性格由世界字段派生，显式拒绝 `personality_reset_unsupported` |
| `/role/create` | POST | 角色创建 | 空态 | 角色=真实 subagent | 显式拒绝 `role_create_unsupported` |
| `/role/:id/delete` | POST | 角色删除 | 空态 | 角色=真实 subagent | 显式拒绝 `role_delete_unsupported` |
| `/world/create` | POST | 建世界 | 空态 | 世界=真实工作区 | 显式拒绝 `world_create_unsupported` |
| `/push/devices` | POST | 推送注册 | 空态 | 平台功能，本镇不支持 | `{devices:[], registered:false}` + `push_unsupported` |
| `/push/devices/:id/opened` | POST | 推送已读 | 空态 | 平台功能，本镇不支持 | `opened:false` + code |
| `/widget/session` | POST | 外部挂件 | 空态 | 无挂件宿主 | `session:null` + `widget_unsupported` |
| `/survey/current/submit` | POST | 问卷提交 | 空态 | 无在跑的问卷 | 显式拒绝 `no_active_survey` |

## 2. 原有已实现端点（30 条；含本轮补真的额度/会话/日志）

| 端点 | 方法 | 前端面板 | 状态 | 数据来源 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `/auth/login` | POST | 登录 | 真实 | 本地固定账号 | 错误密码 401 + code |
| `/auth/me` | GET | 账号页 | 真实 | 本地账号 | — |
| `/auth/select-role` | POST | 角色选择 | 真实 | 进程内记住选择 | R570：真的切换 viewer_role_id |
| `/config` | GET | 全局 | 真实 | `REAL_CONFIG` + 场景表 | 前端硬校验的键全在 |
| `/registry/items` | GET | 背包/目录 | 派生 | 工位能力 + 活动落账 | R567-01 |
| `/registry/recipes` | GET | 配方 | 派生 | 工位种类 + 已完成活动时长 | 没有样本不出条目 |
| `/admission-invites/check` | POST | 准入 | 真实 | 本地单机 | 恒允许 |
| `/survey/current` | GET | 问卷闸门 | 空态 | 本地无问卷 | `questions:[]` + `no_active_survey` |
| `/world/list` | GET | 世界列表 | 真实 | `world` | — |
| `/world/:id/info` | GET | 世界信息 | 真实 | `world` + 角色卡 | 角色页真正读的 roles 在这里 |
| `/world/:id/bulletins` | GET | 快讯 | 真实 | 活动账本 | campaigns 恒空（无赛事系统） |
| `/role/list` | GET | 角色列表 | 真实 | `world.agents` | — |
| `/role/creation-tags` | GET | 性格页 | 派生 | 性格维度表 | R569 |
| `/role/world/:id/characters` | GET | 角色页 | 真实 | `world.agents` | — |
| `/auth/refresh` | GET | 刷新会话 | 真实 | 本地账号派生 token | 与 login 同源 |
| `/game/state/world` | GET | 游戏主界面 | 真实 | 世界快照投影 | 无世界时 503 + code |
| `/game/state/scene` | GET | 场景切换 | 真实 | 世界快照投影 | 按 ?scene= 回显 |
| `/game/phone/sms/threads` | GET | 手机·短信 | 真实 | 短信线程存储 | R474 preview 字段齐全 |
| `/game/phone/sms/thread` | GET | 手机·短信详情 | 真实 | 短信线程存储 | 缺线程给合法空态 |
| `/game/logs/recent` | GET | 日志 | 真实 | 活动 + 世界公告 | R567 |
| `/game/logs/catch-up` | GET | 日志补拉 | 真实 | 同上 | 同一份投影 |
| `/game/recap` | GET | 每日回顾 | 真实 | world.activities | R565-03 游戏历 |
| `/game/player/conversation` | GET | 互动面板·会话 | 真实 | 短信线程 + NoteStore | 6 个必须数组齐全 |
| `/game/player/message` | POST | 互动面板·说话 | 真实 | 短信线程存储 | 左下角/短信两种入参 |
| `/game/role-profile` | GET | 角色档案 | 真实 | 角色卡 + 世界数据 | R570 world_id 校验 |
| `/game/blocks` | GET | 屏蔽列表 | 空态 | 无持久层 | 空列表（写操作回执） |
| `/game/market` | GET | 行情 | 真实 | 真实店铺 + 空行情 | R567-04 |
| `/game/relationship-map` | GET | 关系图 | 真实 | affinity + episodes | R567-02 |
| `/game/stream-ticket` | POST | 实时流票据 | 真实 | 本地 token | 流本身在 server.ts |
| `/game/player/interaction-quota` | GET | 互动面板·额度 | 真实 | 本镇无经济系统 | 成本全 0，字段与前端逐字对齐 |

## 3. 任务卡里不是本服务 API 的 7 条（附证据）

| 字面量 | 真实身份 | 证据（bundle 位置） |
| --- | --- | --- |
| `/survey` | vue-router 页面路径 | `{path:"/survey",name:"survey",component:s3}`（app-*.js） |
| `/surveys/` | 第三方 Surveys SDK 的请求地址 | `endpointFor("api","/api/surveys/?token="+...)`（app-*.js） |
| `/world/`、`/world/:id` | vue-router 页面路径 | `{path:"/world/:worldId",name:"game",component:ZH}`（app-*.js） |
| `/worlds`、`/worlds/` | vue-router 页面路径 | `{path:"/worlds",name:"worlds",component:QH}`（app-*.js） |
| `/worlds/:id` | vue-router 页面路径 | `{path:"/worlds/:worldId/roles",name:"worldRoles",...}`（app-*.js） |

> 这 7 条**没有 HTTP 端点**，后端不需要实现；把它们记成"缺口"会让账本永远还不清。
> 任务卡里的 `/role/:id` 不是路由，它是 `POST /role/:id/delete` 的模板（已在 §1 实现并登记）。

## 4. 其余端点族（原有结构层，空态）

这些端点不在任务卡的 41 条里，前端会用到、目前由 `shapes.ts` 给合法空结构。
状态都是**空态**：本镇没有对应系统（UGC/报社/音乐/农场/外卖…），空数组 + 说明就是诚实回答。

| 端点族 | 方法 | 面板 | 状态 | 数据来源 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `/game/moments*`（列表/详情/评论/点赞/照片/活动/档案） | GET | 手机·朋友圈 | 空态 | 无 UGC 存储 | 世界只存活动与情节，不存帖子；响应带 `moments_not_available` |
| `/game/newspaper/issues*` | GET | 手机·新闻 | 空态 | 无报社账本 | 响应带 `newspaper_not_available` |
| `/game/phone/*`（联系人/群/外卖/购物/生意/歌手/应用） | GET | 手机各 App | 空态 | 无业务存储 | 这些业务没有世界侧数据 |
| `/game/music/*` | GET | 手机·唱歌 | 空态 | 无歌曲账本 | 没有歌曲/演出记录 |
| `/game/market/bars`、`/game/finance/transactions` | GET | 行情/资产 | 空态 | 无行情账本 | 没有行情与交易体系 |
| `/game/farm/report`、`/game/custom-dishes`、`/game/custom-drinks` | GET | 农场/自定义 | 空态 | 无农场系统 | 没有农场与自定义菜谱 |
| `/game/home/furniture-layout` | GET/PUT | 装修 | 空态 | 无家具系统 | PUT 回执 |
| `/game/player/calls`、`/declutter-quota`、`/gesture`、`/declutter` 等 | GET/POST | 互动 | 空态 | 无通话/清理实现 | 回执或空列表 |
| `/game/map/presences`、`/game/package`、`/game/blocks/*` | GET/POST/DELETE | 地图/背包/屏蔽 | 空态 | 无持久层 | 屏蔽列表可读写但无持久化 |
| `/auth/register` | POST | 注册页 | 空态 | 本地固定账号 | 显式拒绝 `account_register_unsupported` |
| `/auth/delete-account` | POST | 账号页·注销 | 空态 | 本地固定账号 | 显式拒绝 `account_delete_unsupported` |

## 5. 契约与测试

- **静默兜底已删除**：`handleApi` 末尾不再 `sendJson(res,200,{})`；
  未登记路径 → **501 + `{detail:{code:"not_implemented", message, allowed}}`**（`availability.notImplemented`）。
- **账本契约测试**（`test/api-coverage-contract.test.js`，3 条）：
  读本文件的表 §1/§2/§4，断言状态只取四类、`未实现` 行数为 **0**、
  且 `routes.ts` 导出的 allow 列表里每条路径都在账本里登记。
- **每端点行为测试**（`test/slowvale-api-coverage.test.js`，23 条）：
  用世界夹具直接打 `handleApi`，断言形状与内容（不联网、不起服务）；
  覆盖记忆/变化/便利贴/留言/钱包/额度/换装/姿态/商店读 + 写/推送/挂件/问卷/举报/目录/建世界建角色删角色/未知路径 501。
- 全量测试：`npm test` → **1015 tests / 1013 pass / 2 skip / 0 fail**（本轮前基线 986）。