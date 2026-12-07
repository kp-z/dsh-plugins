# 会话重建方案（待确认）

## 为什么必须重建

五个角色会话是在"角色只该碰世界工具"的口径下建的：

```json
characterTools: ["xcity_status", "xcity_content", "xcity_dispatch"]
```

工具白名单只在**建会话时**生效，而且 `tools.restrict()` 只能收紧、不能放宽；
一旦收紧后，`scope.get('write')` 也看不到被屏蔽的工具（连"它本来有没有"都不可见）。

于是这批会话永久没有写文件能力，模型会如实回报：

```
[blocked] 本会话只有 xcity_* 工具，无读写工作区文件的能力
```

工单因此永远 `undelivered`，`workspace/tasks/<taskId>/` 只能是空目录。

## 要改成什么

新建会话时给这一份（已经写在 `src/index.ts` 的 `CHARACTER_TOOLS`）：

```
xcity_status · xcity_content · xcity_dispatch · read · write · edit · glob · grep
```

**不给 bash**：能写文件就够交付，给 shell 是多余的攻击面。
会话 cwd 指向工作区根（`/mnt/data/xcity-cloud/home/workspace`），文件工具的相对路径就落在
`tasks/` 与 `agents/` 下。

## 重建为什么不能走"改绑"捷径

`src/adapters/slowvale/xcity.ts` 顶部写明：

> 写入必须经过 `BindingTable`（1:1 校验、归档语义），而那是 dsh-slowvale 的职责。
> 适配层如果也维护一份规则，迟早两边不一致。

所以正确顺序是：**先有 BindingTable 这一层（校验 + 归档 + 原子写），再做改绑**。
绕过它改 `bindings.json` 会埋"一个会话绑两个人 / 谁说了算"的雷。

## 具体步骤（获批后执行）

1. 新增 `src/adapters/slowvale/bindings-table.ts`：
   - `load(path)` → 活绑定 + 归档行（保留原始字段）
   - `rebind(characterId, sessionId, tick)` → 纯函数，返回新的两张表
   - `save(path, table)` → 先写 `.tmp-<pid>` 再 `rename`（崩溃不半写）
   - 1:1 校验：一个角色同一时刻只有一条活绑定；旧的自动归档并记 `archivedReason: "rebind"`
2. 组合根加一个**受控入口**（不是后台自动跑）：
   `POST /agent-world/api/sessions/rebuild`，body `{"characterIds": ["agent-1"]}`（缺省=全部）
   - 对每个角色调 `bridge.wake(characterId)` 拿新会话（新策略自动生效）
   - `bindings-table` 改绑并落盘
   - 返回 `{ [agentId]: { sessionId, ok } }`
3. 先只对 **agent-1（kp）** 跑一次，验证：
   - `/api/dispatch` 里该角色 `canWrite: true`
   - 派一张单 → `workspace/tasks/<taskId>/` 出现交付文件 → 工单 `done`
4. 验证通过后再对另外四个执行。

## 影响与回滚

| 项 | 说明 |
|---|---|
| 旧会话 | **不删除**，磁盘上保留，只是不再绑定（归档行记录 `archivedAtTick`） |
| 人设 / 绑定关系 | 不变（角色 → 印象、关系、记忆都在世界侧，不在会话里） |
| 对话历史 | 新会话从零开始；旧会话仍可在 DSH 里打开查看 |
| 回滚 | 把 `bindings.json` 换回备份（每次改绑前自动留 `.bak-<tick>`） |

## 需要你确认的点

1. **是否同意新建会话 + 改绑**（旧会话保留、不销毁）；
2. 是否按"先 kp 一个、验证通过再其余四个"的节奏走（推荐）；
3. 如果连 kp 都不想动，那就保持现状：地图能看、短信能聊，**工单永远交不出文件**。
