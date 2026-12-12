/**
 * 任务元数据解析 + 自动开工选择的单元测试。
 *
 * 这两块是纯函数，是最值得单独测的地方：解析错一个词，任务就会在错误的工作区里开工；
 * 选择逻辑错一次，就会在不该开工的时候烧 token。
 *
 * 跑法：node test/meta.mjs
 */
import { mkdtemp, writeFile, utimes, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  adoptPreviousState,
  describeTask,
  progressCommentBody,
  progressDigest,
  turnFailureOf,
  deriveTaskDraft,
  resolveTaskCreateTitle,
  isPlaceholderTaskTitle,
  autoTaskTitleFromProject,
  docFieldValue,
  docxIdOf,
  pickTaskEmoji,
  stripLeadingEmoji,
  leadingEmojiOf,
  stripTaskNo,
  taskNoInTitle,
  feishuTaskNo,
  sessionTitleOrigin,
  buildTaskTitle,
  formatTaskTitle,
  sanitizeTaskDescription,
  evaluateAutoStart,
  parseAutoFlag,
  parseTaskMeta,
  parseTrigger,
  selectAutoStartCandidates,
  tasklistNameOf,
  DEFAULT_MORNING_PROMPT,
  DEFAULT_INSIGHT_PROMPT,
  PROMPT_REV,
} from '../index.js'

let failures = 0
function check(name, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) {
    failures += 1
    console.error(`✗ ${name}\n  期望 ${e}\n  实际 ${a}`)
  } else {
    console.log(`✓ ${name}`)
  }
}

/* ── 解析：中文键 ── */
check(
  '中文键：工作区 + 自动开工',
  parseTaskMeta({ summary: '修一下搜索', description: '工作区：dsh-plugins\n自动开工：是' }),
  { workspace: 'dsh-plugins', project: '', auto: true, source: 'description' },
)

/* ── 解析：英文键 / 等号 / 列表前缀 ── */
check(
  '英文键与等号',
  parseTaskMeta({ summary: 'x', description: '- workspace = ~/dsh-plugins\n* auto: on' }),
  { workspace: '~/dsh-plugins', project: '', auto: true, source: 'description' },
)

/* ── 解析：标题标记 ── */
check(
  '标题里的 [ws:...] 标记',
  parseTaskMeta({ summary: '[ws:dviz] 对齐侧边栏', description: '' }),
  { workspace: 'dviz', project: '', auto: undefined, source: 'title' },
)

check(
  '项目和工作区是独立字段，不能用项目名开工作区',
  parseTaskMeta({ summary: 'x', description: '项目: Demo\n工作区: 临时目录' }),
  { workspace: '临时目录', project: 'Demo', auto: undefined, source: 'description' },
)
check('只有项目不补工作区', parseTaskMeta({ description: 'project: DSH' }).workspace, '')

/* ── 显式关掉 ── */
check('自动开工：否', parseTaskMeta({ summary: 'x', description: '自动开工: 否' }).auto, false)
check('auto=false', parseAutoFlag('false'), false)
check('auto=关闭', parseAutoFlag('关闭'), false)
check('auto=乱七八糟', parseAutoFlag('也许吧'), undefined)

/* ── 描述优先于标题标记 ── */
check(
  '描述里的工作区优先',
  parseTaskMeta({ summary: '[ws:标题里的] x', description: '工作区: 描述里的' }).workspace,
  '描述里的',
)

/* ── 清单名兜底 ── */
check('清单名：对象数组', tasklistNameOf({ tasklists: [{ guid: 't', name: '感知平台' }] }), '感知平台')
check('清单名：字符串数组', tasklistNameOf({ tasklists: ['仿真'] }), '仿真')
check('清单名：空', tasklistNameOf({ tasklists: [] }), '')

/* ── 描述里的坏链（飞书会 400） ── */
check('本地路径链接降级为文字', sanitizeTaskDescription('见 [file](~/a.js) 改完'), '见 file 改完')
check('锚点链接降级为文字', sanitizeTaskDescription('[行号](#L24)'), '行号')
check('合法链接保留地址', sanitizeTaskDescription('[文档](https://example.com/x)'), '文档 https://example.com/x')

/* ── 会话 → 任务草稿（脚本路径） ── */
const draft = deriveTaskDraft('## 结论\n\n**已完成**：面板同步卡接上。\n\n验证：npm test 全绿。')
check('草稿标题取第一行并去 markdown', draft.title, '结论')
check('草稿描述保留全文', draft.description.includes('npm test 全绿'), true)
check('空文本给兜底标题', deriveTaskDraft('', 'feishu-abc123').title, '会话工作整理（abc123）')
check('超长标题截断', deriveTaskDraft('一'.repeat(60)).title.length, 30)
const withFence = deriveTaskDraft('已提交。\n\n```dsh-ui\n{\"a\":1}\n```\n\n收尾。')
check('草稿剔除代码围栏', withFence.description.includes('dsh-ui'), false)
check('剔除围栏后描述保留正文', withFence.description.includes('收尾'), true)

/* ── 同步为飞书任务：只要会话存在就一定给得出标题 ── */
check('建任务标题：正文可用时优先用正文', resolveTaskCreateTitle('结论', '会话标题', 'session-abc123'), '结论')
check('建任务标题：没有正文时退到会话标题', resolveTaskCreateTitle('会话工作整理（abc123）', 'Cove Task 插件项目关系配置限制', 'session-abc123'), 'Cove Task 插件项目关系配置限制')
check('建任务标题：会话标题也是占位符时用短 id', resolveTaskCreateTitle('会话工作整理（abc123）', '会话工作整理（abc123）', 'session-abc123'), '会话任务（abc123）')
check('建任务标题：全空也不拒绝', resolveTaskCreateTitle('', '', 'session-abc123'), '会话任务（abc123）')
check('建任务标题：DSH 新会话默认名不算有效名字', resolveTaskCreateTitle('', '新会话', 'session-abc123'), '会话任务（abc123）')
check('建任务标题：有项目名时用项目兜底', resolveTaskCreateTitle('', '新对话', 'session-abc123', 'dsh-plugin'), 'dsh-plugin · 新任务')
check('建任务标题：正文优先于项目名', resolveTaskCreateTitle('修复登录', '新会话', 'session-abc123', 'dsh-plugin'), '修复登录')
check('占位标题识别：新会话', isPlaceholderTaskTitle('新会话'), true)
check('占位标题识别：真实标题', isPlaceholderTaskTitle('修复登录'), false)
check('项目兜底标题：空项目为空串', autoTaskTitleFromProject(''), '')
const fakedNo = buildTaskTitle('🐛 T999-伪造编号', 516001)
check('任务名里手打的编号会被剥掉，换成飞书真号', fakedNo, '🐛 T516001-伪造编号')
check('手打的假编号不会留在标题里', fakedNo.includes('T999'), false)

/* ── 触发条件（新三态） ── */
check('trigger=自动执行', parseTrigger('自动执行'), 'auto')
check('trigger=按时执行', parseTrigger('按时执行'), 'scheduled')
check('trigger=人工触发', parseTrigger('人工触发'), 'manual')
check('trigger=旧字段 是', parseTrigger('是'), 'auto')
check('trigger=旧字段 否', parseTrigger('否'), 'manual')
check('trigger=空', parseTrigger(''), undefined)

/* ── 何时该自动开工 ── */
const base = { id: 't', isNew: true, started: false, done: false }
const NOW = 1_000_000_000_000
check('off 一律不开', evaluateAutoStart({ ...base, meta: { trigger: 'auto' } }, { autoStartMode: 'off' }, NOW).start, false)
check('人工触发不开', evaluateAutoStart({ ...base, meta: { trigger: 'manual' } }, { autoStartMode: 'all' }, NOW).start, false)
check('自动执行立刻开', evaluateAutoStart({ ...base, meta: { trigger: 'auto' } }, { autoStartMode: 'tagged' }, NOW).start, true)
check(
  '按时执行：还没到点',
  evaluateAutoStart({ ...base, meta: { trigger: 'scheduled' }, startTs: NOW + 60_000 }, { autoStartMode: 'tagged' }, NOW),
  { start: false, reason: '未到开始时间', waitMs: 60_000 },
)
check(
  '按时执行：窗口内',
  evaluateAutoStart({ ...base, meta: { trigger: 'scheduled' }, startTs: NOW - 1, endTs: NOW + 1 }, { autoStartMode: 'tagged' }, NOW).start,
  true,
)
check(
  '按时执行：已过结束时间',
  evaluateAutoStart({ ...base, meta: { trigger: 'scheduled' }, startTs: NOW - 100, endTs: NOW - 1 }, { autoStartMode: 'tagged' }, NOW).start,
  false,
)
check(
  '按时执行：没填开始时间',
  evaluateAutoStart({ ...base, meta: { trigger: 'scheduled' } }, { autoStartMode: 'tagged' }, NOW).start,
  false,
)
check('未标注 + tagged 不开', evaluateAutoStart({ ...base, meta: {} }, { autoStartMode: 'tagged' }, NOW).start, false)
/* 有 DSH 自动化任务 = 到点由宿主投递；插件再开一条就是双会话，所以一律不开。 */
check(
  '有排期视图时插件不开工（投递归 DSH）',
  evaluateAutoStart({ ...base, meta: { trigger: 'auto' }, started: false }, { autoStartMode: 'all' }, NOW, { summary: '每天 09:00', paused: false }).start,
  false,
)
check('未标注 + all 开', evaluateAutoStart({ ...base, meta: {} }, { autoStartMode: 'all' }, NOW).start, true)

/* ── 自动开工选择 ── */
const tasks = [
  { id: 'a', isNew: true, started: false, done: false, meta: { trigger: 'auto', workspace: 'w' } },
  { id: 'b', isNew: true, started: false, done: false, meta: {} },
  { id: 'c', isNew: true, started: false, done: false, meta: { trigger: 'manual' } },
  { id: 'd', isNew: true, started: true, done: false, meta: { trigger: 'auto' } },
  { id: 'e', isNew: false, started: false, done: false, meta: { trigger: 'auto' } },
]
const ids = (list) => list.map((t) => t.id)

check('mode=off 不开工', ids(selectAutoStartCandidates(tasks, { autoStartMode: 'off' })), [])
check('mode=tagged 只开标注的', ids(selectAutoStartCandidates(tasks, { autoStartMode: 'tagged' })), ['a'])
check(
  'mode=all 排除显式关闭',
  ids(selectAutoStartCandidates(tasks, { autoStartMode: 'all', maxAutoStartPerRun: 10 })),
  ['a', 'b'],
)
check(
  'mode=all 受上限约束',
  ids(selectAutoStartCandidates(tasks, { autoStartMode: 'all', maxAutoStartPerRun: 1 })),
  ['a'],
)
check(
  '已开工/旧任务不会被重复挑中',
  ids(selectAutoStartCandidates(tasks, { autoStartMode: 'tagged', maxAutoStartPerRun: 10 })),
  ['a'],
)

/* ---------- 文档：字段值拼装 + docx id 提取 ---------- */

check(
  '文档字段：去重 + 一行一个',
  docFieldValue({
    docs: [
      { url: 'https://a.feishu.cn/docx/AAA' },
      { url: 'https://a.feishu.cn/docx/AAA' },
      { url: ' https://a.feishu.cn/wiki/BBB ' },
      { url: '' },
      { title: '没链接' },
    ],
  }),
  'https://a.feishu.cn/docx/AAA\nhttps://a.feishu.cn/wiki/BBB',
)
check('文档字段：没有文档 → 空串', docFieldValue({}), '')
check('文档字段：task 为 undefined 不抛', docFieldValue(undefined), '')
check('docxIdOf：docx 链接', docxIdOf('https://x.feishu.cn/docx/Oj8ZdoWRFonRfIxkbfFcCiU0nBc'), 'Oj8ZdoWRFonRfIxkbfFcCiU0nBc')
check('docxIdOf：docx 链接带查询串', docxIdOf('https://x.feishu.cn/docx/abc123?from=chat'), 'abc123')
check('docxIdOf：wiki 链接返回空串', docxIdOf('https://x.feishu.cn/wiki/WikcnAbc'), '')
check('docxIdOf：空值不抛', docxIdOf(undefined), '')

/* ---------- 换端口重启：状态继承 ---------- */

{
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cove-task-adopt-'))
  const oldFile = join(dir, 'state-11111.json')
  const newerFile = join(dir, 'state-22222.json')
  const currentFile = join(dir, 'state-33333.json')
  await writeFile(oldFile, JSON.stringify({ tasks: [{ id: 'a', sessionId: 's-1' }, { id: 'b' }] }))
  await writeFile(newerFile, JSON.stringify({ tasks: [{ id: 'a', sessionId: null }] }))
  await writeFile(currentFile, JSON.stringify({}))
  const past = new Date(Date.now() - 600_000)
  await utimes(oldFile, past, past)

  const adopted = await adoptPreviousState(currentFile)
  check('换端口后继承上一份带会话绑定的状态', adopted?.file, oldFile)
  check('不会被空绑定的新状态顶掉', adopted?.bound, 1)

  const none = await adoptPreviousState(oldFile)
  check('本端口的文件自己有绑定时不乱继承', none, null)
  await rm(dir, { recursive: true, force: true })
}

/* ---------- 任务档案渲染 ---------- */

{
  const task = {
    title: 'T7-做点事',
    status: 'todo',
    done: false,
    listName: '主线任务',
    members: [
      { id: 'ou_1', role: 'assignee', name: '张三' },
      { id: 'ou_2', role: 'follower', name: '李四' },
    ],
    creator: { id: 'ou_3', name: '王五' },
    start: '2026-10-20 10:00',
    due: '2026-10-25',
    createdAt: 1792691144226,
    customFields: [
      { name: '工作区', value: 'DSH 插件开发' },
      { name: '文档', value: '' },
    ],
    docs: [{ url: 'https://x.feishu.cn/docx/AAA', title: '设计稿' }],
    url: 'https://applink.feishu.cn/client/todo/detail?guid=1',
    subtaskCount: 3,
    origin: { title: 'deep-research' },
    repeatRule: '',
    description: '这里是说明',
  }
  const text = describeTask(task)
  check('档案含负责人/关注人/创建人', ['负责人：张三', '关注人：李四', '创建人：王五'].every((line) => text.includes(line)), true)
  check(
    '档案含自定义字段、空值字段不占行',
    text.includes('工作区：DSH 插件开发') && !text.split('\n').includes('- 文档：'),
    true,
  )
  check('档案含文档与子任务', text.includes('设计稿（https://x.feishu.cn/docx/AAA）') && text.includes('子任务：3 条'), true)
  check('档案默认不带描述', text.includes('这里是说明'), false)
  check('includeDescription 才带描述', describeTask(task, { includeDescription: true }).includes('任务说明'), true)
  check('includeDocs:false 时不列文档', describeTask(task, { includeDocs: false }).includes('设计稿'), false)
  check('已完成任务状态显示已完成', describeTask({ ...task, done: true }).includes('状态：已完成'), true)
}

/* ---------- 进度评论正文 ---------- */

{
  const now = Date.UTC(2026, 9, 23, 9, 0, 0)
  const body = progressCommentBody('做完了 A\n\n```js\ncode()\n```\n\n还有 B', {}, now)
  check('进度评论去掉代码块', body.includes('code()'), false)
  check('进度评论保留正文', body.includes('做完了 A') && body.includes('还有 B'), true)
  check('进度评论带时间戳', body.includes('【进度】'), true)
  check('空的正常轮次不写评论', progressCommentBody('   ', {}), '')
  check(
    '失败轮次写原因',
    progressCommentBody('', { failed: true, reason: 'tool timeout' }).includes('本轮失败') &&
      progressCommentBody('', { failed: true, reason: 'tool timeout' }).includes('tool timeout'),
    true,
  )
  const long = progressCommentBody('x'.repeat(900), {}, now)
  check('超长正文截断并标注', long.includes('已截断') && long.length < 900, true)
}

/* ---------- turn/end 的失败判定 ---------- */

check('reason=null 不算失败', turnFailureOf(null).failed, false)
check('reason 缺失不算失败', turnFailureOf(undefined).failed, false)
check('kind=stop 不算失败', turnFailureOf({ kind: 'stop' }).failed, false)
check('kind=max-tokens 不算失败', turnFailureOf({ kind: 'max-tokens' }).failed, false)
check(
  'kind=error 才算失败且带出消息',
  turnFailureOf({ kind: 'error', error: { message: 'tool timeout' } }),
  { failed: true, text: 'tool timeout' },
)
check(
  'kind=error 没消息时给兜底文案',
  turnFailureOf({ kind: 'error' }).failed && turnFailureOf({ kind: 'error' }).text === '未知错误',
  true,
)
check('传布尔也不炸', turnFailureOf(true).failed, false)

/* ---------- 进展评论：只认硬证据 ---------- */

{
  const now = Date.UTC(2026, 9, 23, 12, 0, 0)
  check('只有闲聊的轮次不写评论', progressDigest({ text: '好的，我看了一下。' }, now), '')
  check(
    '改文件才算进展',
    progressDigest({ text: '改好了', edits: ['packages/dsh-cove-task/index.js'] }, now).includes('我改了 1 个文件'),
    true,
  )
  check(
    '标明是 AI 写的',
    progressDigest({ text: '', edits: ['a.js'] }, now).startsWith('进度 ·'),
    true,
  )
  check(
    '正文里的 commit 短码会被识别',
    progressDigest({ text: '已提交 5d2d362，收工。', edits: ['a.js'] }, now).includes('5d2d362'),
    true,
  )
  check(
    '没有 提交/commit 字样时不当哈希',
    progressDigest({ text: '版本 1234567abc', edits: ['a.js'] }, now).includes('我提交了 commit'),
    false,
  )
  check(
    '跑测试也算进展',
    progressDigest({ text: '测试通过', commands: ['node test/meta.mjs'] }, now).includes('我跑了测试'),
    true,
  )
  check(
    'git commit 命令即使没解析到哈希也算',
    progressDigest({ text: '', commands: ['git commit -m "x"'] }, now).includes('git commit'),
    true,
  )
  check(
    '失败轮次带标注',
    progressDigest({ text: '', edits: ['a.js'], failed: true }, now).includes('出错了'),
    true,
  )
  check('超长正文截断', progressDigest({ text: 'x'.repeat(900), edits: ['a.js'] }, now).length <= 720, true)
}

/* ---------- 自动命名的表情前缀 ---------- */

check('修复类任务给 bug 表情', pickTaskEmoji('修复登录接口报错'), '🐛')
check('测试类任务给试管', pickTaskEmoji('联调自动开工链路验证'), '🧪')
check('文档类任务给文档', pickTaskEmoji('更新 README 说明'), '📄')
check('游戏场景给手柄', pickTaskEmoji('DSH Agent world 游戏场景开发'), '🎮')
check('同一标题表情稳定', pickTaskEmoji('随便一个任务'), pickTaskEmoji('随便一个任务'))
check('未知类型也落在固定集合里', ['📌','🗂️','🧩','🛠️','📎','🎯'].includes(pickTaskEmoji('zzz')), true)
check('去掉已有表情前缀', stripLeadingEmoji('🐛 修复登录'), '修复登录')
check('没有表情时原样返回', stripLeadingEmoji('修复登录'), '修复登录')
check('带变体选择符的表情也能去掉', stripLeadingEmoji('🗂️ 整理文档'), '整理文档')

/* ---------- 表情排在最前 + 改名不丢表情 ---------- */

{
  /* withTaskNo 没导出，用 suggestTaskTitle 的同构断言：stripTaskNo 认得两种旧格式 */
  check('能取到开头的表情', leadingEmojiOf('🐛 T8-开发游戏场景'), '🐛')
  check('没有表情返回空串', leadingEmojiOf('T8-开发游戏场景'), '')
  check('旧格式（编号在前）也能剥掉编号', stripTaskNo('T8-🐛 开发游戏场景'), '开发游戏场景')
  check('新格式（表情在前）剥掉表情和编号', stripTaskNo('🐛 T8-开发游戏场景'), '开发游戏场景')
  check('没有编号时原样保留', stripTaskNo('开发游戏场景'), '开发游戏场景')
}

check('标题编号解析：新格式', taskNoInTitle('🐛 T8-开发游戏'), 8)
check('标题编号解析：旧格式', taskNoInTitle('T3-🐛 开发游戏'), 3)
check('标题编号解析：没有编号', taskNoInTitle('开发游戏'), 0)

/* ---------- 编号：唯一来源是飞书任务号（平台分配、改名不变） ---------- */

check('飞书任务号 → 数字', feishuTaskNo('t516027'), 516027)
check('飞书任务号：大写 T 也认', feishuTaskNo('T516027'), 516027)
check('飞书任务号：纯数字也认', feishuTaskNo('516027'), 516027)
check('飞书任务号：解析不出来给 0', feishuTaskNo('task-abc'), 0)
check('飞书任务号：空值给 0', feishuTaskNo(undefined), 0)
check('飞书任务号：太短的不当号（避免把随机串当编号）', feishuTaskNo('t12'), 0)

/* ---------- 统一命名：创建 / AI 起名 / 改名同一套 ---------- */

check('构建标题：表情在最前', buildTaskTitle('修复登录接口报错', 12), '🐛 T12-修复登录接口报错')
check('构建标题：自带的编号会被剥掉', buildTaskTitle('T3-同步主分支', 3).includes('T3-'), true)
check('构建标题：不重复自带编号', (buildTaskTitle('T3-同步主分支', 3).match(/T3-/g) || []).length, 1)
check('构建标题：用户自带表情优先', buildTaskTitle('🐛 修复登录', 5), '🐛 T5-修复登录')
check('构建标题：不会叠两个表情', (buildTaskTitle('🐛 修复登录', 5).match(/🐛/g) || []).length, 1)
check('构建标题：材料参与挑表情', buildTaskTitle('部署检查', 9, '发布上线').startsWith('🚀'), true)
check('格式化：无表情时纯编号', formatTaskTitle('做事', 2), 'T2-做事')
check('格式化：不知道飞书号时不写假编号', formatTaskTitle('做事', 0, '🧪'), '🧪 做事')
check('格式化：大号照写', formatTaskTitle('做事', 516027, '🧪'), '🧪 T516027-做事')

/* ---------- 编号不再本地生成：没有飞书号就不写编号 ---------- */

{
  check('无任务号 → 0（不假装有编号）', feishuTaskNo(''), 0)
  check('编号即飞书号：解析结果可直接当 T 号', formatTaskTitle('做事', feishuTaskNo('t516027')), 'T516027-做事')
}

/* ---------- 会话标题来源：AI 生成的名字不能反向覆盖任务名 ---------- */

{
  const events = [
    { type: 'session/title', data: { title: '兜底名', source: { kind: 'fallback' } } },
    { type: 'session/title', data: { title: '模型起的名字', source: { kind: 'provider' } } },
  ]
  check('会话标题来源：AI 生成', sessionTitleOrigin(events), { title: '模型起的名字', source: 'provider' })
  check('会话标题来源：人改的', sessionTitleOrigin([...events, { type: 'session/title', data: { title: '我改的', source: { kind: 'user' } } }]).source, 'user')
  check('会话标题来源：没有标题事件', sessionTitleOrigin([{ type: 'turn/start' }]), { title: '', source: '' })
  check('会话标题来源：空标题跳过', sessionTitleOrigin([{ type: 'session/title', data: { title: '  ', source: { kind: 'user' } } }]).title, '')
}


if (failures > 0) {
  console.error(`\n${failures} 项失败`)
  process.exit(1)
}
console.log('\nMETA_OK')
process.exit(0)
