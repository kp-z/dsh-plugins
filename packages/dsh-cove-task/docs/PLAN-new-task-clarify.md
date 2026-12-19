# 新建任务体验优化计划

## 目标（本次只做新建任务，不改任务同步/卡片）
1. 运行 Prompt 保持现有右侧高度（不缩小），内容超过当前高度时在框内滚动。
2. Prompt 为空时，AI 优化仍可用任务标题生成。
3. 增加「需求澄清」：AI 生成 2–4 个带选项的问题，并支持自由文字回答。
4. 新建任务优先级默认 P3。

## 交互
- Prompt 文本域：继续占满右栏现有高度（不低于现有高度），不随内容撑高弹窗；内容超出时框内滚动。
- AI 优化：任务名或 Prompt 任一非空即可点；Prompt 为空时以任务名为主题生成完整 Prompt；已有 Prompt 时在原文上补全。
- 需求澄清按钮与 AI 优化并排放在 Prompt 栏右上角。点击后弹窗：AI 根据任务名+已有 Prompt 生成 3 个问题；每题给 3 个单选项 + 一个补充文字输入；底部「生成 Prompt」把选择/文字合成进 Prompt（可选择结合 AI 整理）。
- 优先级默认 P3；Lark 复选项保持默认不勾选。

## 接口改动
- `POST /api/tasks/optimize-prompt`：入参从 `{prompt}` 扩为 `{title, prompt}`；prompt 为空时用 title 生成；错误仍返回可读原因，不自动降级成假数据。
- 新增 `POST /api/tasks/clarify-questions`：入参 `{title, prompt}`；由同一模型链路返回 JSON `{questions:[{id, question, options:[string], allowText:true}]}`；服务端校验 2–4 题、每题 2–5 个选项并截断长度，解析失败返回错误。
- 提交澄清答案时复用 `optimize-prompt`，入参附带 `clarifications` 数组，让 AI 产出最终 Prompt；失败时提示用户，不静默丢内容。

## 代码位置
- 前端：[panel.html](../panel.html) 的新建任务弹窗（样式、按钮、澄清弹窗、状态与错误提示）。
- 后端：[index.js](../index.js) 的 `optimizeTaskPrompt()` 与新增澄清问题生成函数/路由。
- 测试：`test/taskCard.mjs` 覆盖默认 P3、空 Prompt 可用 AI、澄清交互与请求参数；`test/*` 覆盖接口 JSON 校验与失败路径。

## 验收
- 右侧 Prompt 区域高度不低于改动前，内容超出时框内滚动看到末尾，弹窗整体不增高。
- 标题非空、Prompt 为空时点 AI 优化能生成并填入 Prompt。
- 需求澄清弹窗可选项/自由文字回答，生成后写回 Prompt；无回答时给出提示。
- 打开新建任务时优先级为 P3；Lark 默认不勾选。

## 本次不做
- 不改创建接口、与 Lark 同步规则、已同步任务的回写逻辑。
- 不持久化澄清问答历史；只用于本次生成 Prompt。

## Demo
- 交互 Demo：`docs/demo-new-task.html`（可直接用浏览器打开，演示按钮、自动滚动、澄清弹窗）。
- 截图：`artifacts/new-task-demo-main.png`、`artifacts/new-task-demo-clarify.png`。
- 最新约定：右侧 Prompt 区高度保持现有高度，不缩小；Demo 已同步。