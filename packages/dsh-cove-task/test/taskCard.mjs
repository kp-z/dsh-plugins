/**
 * 面板卡片桥（阶段 5 后）：panel.html 的 taskNode 只剩一条路——
 * 调共享模块 buildTaskCardModel + renderTaskCard，面板行为通过 handlers / 扩展位注入。
 *
 * 这里不渲染真实 DOM：把 sharedCard 换成桩，验证「传进去的 model 上下文」和
 * 「handler 接回了哪些面板函数」；卡片本身的渲染在 test/taskCardView.mjs。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const html = readFileSync(new URL('../panel.html', import.meta.url), 'utf8')
const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')

function extract(name) {
  const start = script.search(new RegExp('^  (?:async )?function ' + name + '\\(', 'm'))
  assert.ok(start >= 0, '缺函数 ' + name)
  const next = script.slice(start + 3).search(/^  (?:async )?function /m)
  return script.slice(start, next >= 0 ? start + 3 + next : start + 4000)
}
class Node extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.attrs = {}; this.textContent = ''; this.className = ''; this.style = {} }
  setAttribute(key, value) { this.attrs[key] = String(value); if (key === 'class') this.className = String(value) }
  getAttribute(key) { return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null }
  removeAttribute(key) { delete this.attrs[key] }
  #parent
  appendChild(node) { this.children.push(node); node.#parent = this; return node }
  remove() { this.#parent.children = this.#parent.children.filter((node) => node !== this) }
  focus() {}
  select() {}
  click() { if (!this.disabled) this.dispatchEvent(new Event('click')) }
}
const el = (tag, attrs, kids) => {
  const node = new Node(tag)
  for (const key of Object.keys(attrs || {})) {
    const value = attrs[key]
    if (value == null) continue
    if (key === 'class') node.className = String(value)
    else if (key === 'text') node.textContent = String(value)
    else node.setAttribute(key, value)
  }
  for (const child of [].concat(kids || [])) if (child != null) node.appendChild(child)
  return node
}

const calls = []
const context = {
  el,
  app: {
    currentSessionId: 'sess-1',
    busyTask: { 't-1': true },
    sessions: {},
    sharedList: '共享清单',
    settings: { taskFields: { priority: '优先级', doc: '文档' } },
  },
  nowMs: () => 1763000000000,
  /* 优先级选项在面板里是模块级常量：抽出来的函数要用，vm 里得给同一份。 */
  PRIORITY_OPTIONS: ['P0', 'P1', 'P2', 'P3'],
  PRIORITY_LABEL: { P0: 'P0 最紧急', P1: 'P1 高', P2: 'P2 中', P3: 'P3 低' },
  toast: (text) => calls.push(['toast', text]),
  normPriority: (value) => String(value || '').toUpperCase(),
  cardCommentsControl: () => ({ button: new Node('comment-button'), section: new Node('comments-section') }),
  suspensionControlNode: () => new Node('suspend-control'),
  openPriorityMenu: (anchor, current, pick) => { calls.push(['priority', current]); context.menu = anchor },
  setPriority: (id, value) => calls.push(['setPriority', id, value]),
  startTitleEdit: (task, title, head) => calls.push(['rename', task.id]),
  showSessionTip: (chip, sid, state) => calls.push(['tip', sid, state]),
  scheduleSessionTipHide: () => calls.push(['tipHide']),
  sessionActivityLabel: () => '空闲',
  currentActivityTask: (task) => task,
  /* 两个浮层现在收 options 对象（卡片传 { task }，新建任务卡传 { onSave }）。 */
  openSchedulePopover: (anchor, options) => calls.push(['schedule', options && options.task && options.task.id]),
  openEtaPopover: (anchor, options) => calls.push(['eta', options && options.task && options.task.id]),
  openWorkspaceMenu: (anchor, task) => calls.push(['workspace', task.id]),
  onStart: (task) => calls.push(['start', task.id]),
  onBind: (task) => calls.push(['bind', task.id]),
  onComplete: (task) => calls.push(['complete', task.id]),
  openTaskDocumentMenu: (anchor, task) => calls.push(['docMenu', task.id]),
  onSyncTask: (task) => calls.push(['sync', task.id]),
  openTaskMoreMenu: (anchor, task) => calls.push(['more', task.id]),
  openDoc: (url) => calls.push(['openDoc', url]),
  startDocLinkEdit: (task, doc) => calls.push(['docEdit', doc.url]),
  onUnbindDoc: (task, doc) => calls.push(['docUnbind', doc.url]),
  onOpenSession: (...args) => calls.push(['openSession', ...args]),
  onCopySession: (sid) => calls.push(['copySession', sid]),
  sharedCard: null,
}
vm.createContext(context)
for (const name of ['panelScopedCard', 'panelCardPlaceholder', 'panelCardFieldHiddenNames', 'panelCardSessionClick', 'bindPanelCardSession', 'taskNode']) {
  vm.runInContext(extract(name), context)
}

const task = { id: 't-1', title: '测试任务', sessionId: 'sess-1', sessionAlive: true, sessionPhase: 'running', docs: [{ url: 'https://feishu.cn/docx/a', title: 'A' }], members: [], customFields: [], meta: {} }

/* ---- 模块未就绪 ---- */
const placeholder = context.taskNode(task)
assert.equal(placeholder.className, 'fo-node', '卡片外层是画布节点包装 .fo-node')
assert.equal(placeholder.children[0].className, 'tc-scope', '节点内套一层 .tc-scope（与画布同一份样式作用域）')
assert.equal(placeholder.children[0].children[0].className, 'task')
assert.ok(JSON.stringify(placeholder.children).includes('测试任务'))

/* ---- 桥：model 上下文 + handler 接线 ---- */
const renders = []
context.sharedCard = {
  buildTaskCardModel: (input, ctx) => ({ input, ctx }),
  renderTaskCard: (model, deps) => { renders.push({ model, deps }); return new Node('card') },
}
const card = context.taskNode(task)
assert.equal(renders.length, 1, '应该调一次共享渲染')
const { model, deps } = renders[0]
assert.equal(model.input, task, '任务原样交给模型')
assert.equal(model.ctx.currentSessionId, 'sess-1')
assert.equal(model.ctx.busy, true, 'busyTask 透传')
assert.equal(model.ctx.sharedListName, '共享清单')
assert.ok(model.ctx.hiddenFieldNames.includes('优先级'), '隐藏字段包含优先级')
assert.ok(model.ctx.hiddenFieldNames.includes('文档'), '写回列（文档）不重复展示')

assert.equal(deps.handlers.priority(task, 'P0'), undefined)
assert.deepEqual(calls.pop(), ['priority', 'P0'])
deps.handlers.chip.eta(task)
assert.deepEqual(calls.pop(), ['eta', 't-1'])
deps.handlers.chip.schedule(task)
assert.deepEqual(calls.pop(), ['schedule', 't-1'])
deps.handlers.chip.workspace(task)
assert.deepEqual(calls.pop(), ['workspace', 't-1'])
deps.handlers.action.docs(task)
assert.deepEqual(calls.pop(), ['docMenu', 't-1'])
deps.handlers.action.sync(task)
assert.deepEqual(calls.pop(), ['sync', 't-1'])
deps.handlers.action.more(task)
assert.deepEqual(calls.pop(), ['more', 't-1'])
deps.handlers.action.complete(task)
assert.deepEqual(calls.pop(), ['complete', 't-1'])
deps.handlers.renameTitle(task, new Node('title'), new Node('head'))
assert.deepEqual(calls.pop(), ['rename', 't-1'])
deps.handlers.doc(task, { url: 'https://feishu.cn/docx/a' })
assert.deepEqual(calls.pop(), ['openDoc', 'https://feishu.cn/docx/a'])
deps.handlers.docUnbind(task, { url: 'https://feishu.cn/docx/a' })
assert.deepEqual(calls.pop(), ['docUnbind', 'https://feishu.cn/docx/a'])

/* 会话胶囊：当前对话只提示；未加载也走宿主打开路径。 */
deps.handlers.session(task, 'sess-1')
assert.deepEqual(calls.pop(), ['toast', '这就是当前对话'])
deps.handlers.session(task, 'sess-2')
/* 第三个 true = 这次跳转要求右侧栏停在「Cove Task」卡片页。 */
assert.deepEqual(calls.pop(), ['openSession', 'sess-2', '测试任务', true, 't-1'])
deps.handlers.session({ id: 'x', title: 'x', sessionAlive: false }, 'sess-dead')
assert.deepEqual(calls.pop(), ['openSession', 'sess-dead', 'x', true, 'x'])

/* ---- 评论 / 挂起：通过扩展位挂回卡片 ---- */
const extraNodes = deps.extraActions.map((item) => item.node)
assert.ok(extraNodes.includes(card._cardComments.button), '评论按钮挂进动作行')
assert.ok(extraNodes.some((node) => node.tag === 'suspend-control'), '挂起控件挂进动作行')
assert.equal(deps.extraBody.length, 1)
assert.equal(card._cardComments.section, deps.extraBody[0])
assert.ok(deps.extraActions.every((item) => item.slot === 'before-spacer' || item.slot === 'after-spacer'))

/* ---- 卡片切换会话：标题单击与双击互斥 ---- */
const timers = new Map()
Object.assign(context, {
  setTimeout: (callback) => {
    const id = Symbol()
    timers.set(id, callback)
    return id
  },
  clearTimeout: (id) => timers.delete(id),
})
function flushTitleClicks() {
  for (const [id, callback] of timers) {
    timers.delete(id)
    callback()
  }
}
context.window = { parent: {} }
context.setPanelSelectedTask = () => {}
const linkedTask = { ...task, sessionId: 'sess-2', sessionAlive: false }
const linkedCard = context.taskNode(linkedTask).children[0].children[0]
linkedCard.isConnected = true
assert.equal(linkedCard.attrs['data-open-session'], '')
function cardPointer(node, type, detail, targetSelector) {
  const event = new Event(type)
  const target = { closest: (selector) => selector.split(', ').includes(targetSelector) ? target : null }
  Object.defineProperties(event, { target: { value: target }, detail: { value: detail } })
  node.dispatchEvent(event)
}
cardPointer(linkedCard, 'click', 1, '.task-meta')
assert.deepEqual(calls.splice(0), [['openSession', 'sess-2', task.title, true, 't-1']])
for (const control of ['button', 'a', 'input', '.title-edit']) cardPointer(linkedCard, 'click', 1, control)
assert.deepEqual(calls, [])
cardPointer(linkedCard, 'click', 1, '.task-title')
assert.deepEqual(calls, [])
flushTitleClicks()
assert.deepEqual(calls.splice(0), [['openSession', 'sess-2', task.title, true, 't-1']])
cardPointer(linkedCard, 'click', 1, '.task-title')
cardPointer(linkedCard, 'click', 2, '.task-title')
cardPointer(linkedCard, 'dblclick', 2, '.task-title')
flushTitleClicks()
assert.deepEqual(calls, [])
const unboundCard = context.taskNode({ ...task, sessionId: '' }).children[0].children[0]
assert.equal(unboundCard.attrs['data-open-session'], undefined)
cardPointer(unboundCard, 'click', 1, '.task-meta')
assert.deepEqual(calls, [])

/* ---- 改名只由保存提交 ---- */
let now = 0
let rejectRename = true
const requests = []
Object.assign(context, {
  Date: { now: () => now },
  load: () => calls.push(['load']),
  api: async (route, payload) => {
    requests.push([route, JSON.parse(JSON.stringify(payload))])
    if (route === 'tasks/suggest-title') return { title: 'AI 草稿', ai: true }
    if (rejectRename) throw new Error('改名请求失败')
    return { sessionRenamed: true }
  },
  setTimeout,
})
for (const name of ['makeButton', 'startTitleEdit']) vm.runInContext(extract(name), context)
const title = new Node('title')
const head = new Node('head')
deps.handlers.renameTitle(task, title, head)
const [editor] = head.children
const [input, ai, save] = editor.children
input.value = '手动草稿'
const keydown = (key, isComposing = false) => Object.assign(new Event('keydown', { cancelable: true }), { key, isComposing })
assert.equal(input.dispatchEvent(keydown('Enter', true)), true, '回车可确认输入法候选')
assert.equal(input.dispatchEvent(keydown('Enter')), false, '普通回车不触发默认动作')
input.dispatchEvent(keydown('Escape'))
input.dispatchEvent(new Event('mouseleave'))
input.dispatchEvent(new Event('blur'))
await new Promise((resolve) => setTimeout(resolve, 220))
assert.equal(head.children[0], editor)
assert.equal(context.app.titleEditing, true)
assert.equal(input.value, '手动草稿')
assert.deepEqual(requests, [])

now = 401
ai.click()
await new Promise(setImmediate)
assert.equal(input.value, 'AI 草稿')
assert.equal(head.children[0], editor)
assert.deepEqual(requests, [['tasks/suggest-title', { taskId: task.id }]])

save.click()
assert.equal(context.app.titleEditing, true, '请求未完成时不允许刷新替换编辑器')
await new Promise(setImmediate)
assert.equal(head.children[0], editor)
assert.equal(input.value, 'AI 草稿')
assert.equal(save.disabled, false)
assert.equal(context.app.titleEditing, true)
assert.deepEqual(requests[1], ['tasks/rename', { taskId: task.id, title: 'AI 草稿' }])

rejectRename = false
save.click()
await new Promise(setImmediate)
assert.deepEqual(requests[2], requests[1])
assert.equal(head.children.length, 0)
assert.equal(context.app.titleEditing, false)
assert.equal(title.style.display, '')
assert.deepEqual(calls.at(-1), ['load'])

// 侧栏只创建一次；失败保留输入，同一请求重试成功后打开绑定会话。
for (const name of [
  'taskCreatePriorityOptions', 'taskModelIconSrc', 'taskModelKey', 'loadTaskCreateOptions',
  'taskCreatePriorityOf', 'renderTaskCreatePriority', 'syncTaskCreateMode',
  'updateTaskCreateModelIcon', 'fillTaskCreateExecutors', 'taskCreateModelPick',
  'taskCreateModelRow', 'openModelPicker',
  'applyTaskCreateOwnerAvatar', 'taskCreateOwnerOf', 'renderTaskCreateOwnerButton', 'fillTaskCreatePermissions', 'applyTaskCreateScheduleAvailability',
  'updateTaskCreateEtaText', 'taskCreateSpecSummary', 'updateTaskCreateScheduleText',
  'loadTaskMarkdown', 'markdownNodeToDom', 'editTaskPrompt', 'renderTaskPromptPreview',
  'setTaskCreateOpen', 'createSidebarTask',
]) vm.runInContext(extract(name), context)
assert.match(html, /<dialog id="taskCreatePopup"[^>]* aria-labelledby="taskCreateHeading"/)
assert.match(html, /id="taskCreateTitle"[^>]* autofocus/)
assert.match(html, /id="taskCreatePriority"[^>]*aria-label="优先级"/)
assert.match(html, /id="taskCreateClarify"[^>]*>需求澄清</)
assert.match(html, /id="clarifyDialog"/)
assert.match(html, /\.task-create-textarea \{[^}]*resize: none;[^}]*overflow-y: auto;/, 'Prompt 框内滚动且不撑高弹窗')
const createNodes = Object.fromEntries(['Toggle', 'Popup', 'Form', 'Error', 'Title', 'Workspace', 'Priority', 'Lark', 'Submit', 'Cancel'].map((key) => ['taskCreate' + key, new Node(key)]))
createNodes.taskCreateLark.checked = false
const createForm = createNodes.taskCreateForm
const popup = createNodes.taskCreatePopup
popup.open = false
popup.showModal = () => { popup.open = true }
popup.close = () => { popup.open = false }
const createTitle = createNodes.taskCreateTitle
const createWorkspace = createNodes.taskCreateWorkspace
const createPriority = createNodes.taskCreatePriority
createPriority.setAttribute('data-value', '')
createForm.reset = () => { createTitle.value = ''; createWorkspace.value = ''; createPriority.setAttribute('data-value', ''); createNodes.taskCreateLark.checked = false }
const createRequests = []
let settleCreate
const embedded = { parent: {} }
Object.assign(context, {
  $: (id) => createNodes[id],
  clear: (node) => { node.children = [] },
  crypto: { randomUUID: () => 'test-request' },
  window: embedded,
  api: (route, request) => {
    /* 打开弹窗会先拉宿主模型候选：它有确定答案，不该和创建请求抢同一个待定分支。 */
    if (route === 'tasks/create-options') return Promise.resolve({ ok: true, models: [], defaultModel: null, owner: null })
    createRequests.push([route, JSON.parse(JSON.stringify(request))])
    return new Promise((resolve, reject) => { settleCreate = { resolve, reject } })
  },
})
Object.assign(context.app, { busy: {}, currentWorkspace: { path: '/one' }, workspaces: [{ id: 'one', path: '/one', title: '工作区' }] })
context.setTaskCreateOpen(true)
assert.equal(createWorkspace.value, 'one')
assert.equal(popup.open, true)
assert.equal(createPriority.getAttribute('data-value'), 'P3', '新建任务优先级默认 P3')
createTitle.value = '   '
const submitCreate = () => context.createSidebarTask(new Event('submit', { cancelable: true }))
await submitCreate()
assert.equal(createRequests.length, 0)
createTitle.value = ' 写 任务 '
const pendingCreate = submitCreate()
await submitCreate()
assert.equal(createRequests.length, 1)
assert.equal(createTitle.disabled, true)
context.setTaskCreateOpen(false)
assert.equal(popup.open, true, '提交中不关闭弹窗')
settleCreate.reject(new Error('network'))
await pendingCreate
assert.equal(popup.open, true)
assert.equal(createTitle.value, ' 写 任务 ')
assert.equal(createTitle.disabled, false)
// 优先级和任务名一起送宿主：宿主建完任务再写回（与「新建话题后的任务条」同一条收尾）。
createPriority.setAttribute('data-value', 'P1')
const retryCreate = submitCreate()
settleCreate.resolve({ ok: true, taskId: 'new-task', sessionId: 'new-session' })
await retryCreate
assert.deepEqual(createRequests, [
  ['tasks/create-and-bind', { title: '写 任务', workspaceId: 'one', requestId: 'test-request', priority: 'P3', lark: false }],
  ['tasks/create-and-bind', { title: '写 任务', workspaceId: 'one', requestId: 'test-request', priority: 'P1', lark: false }],
])
assert.equal(popup.open, false)
assert.deepEqual(calls.at(-1), ['openSession', 'new-session', '', true])

// 重开表单：Lark 默认不勾选；主动勾选才会同步到 Lark。
context.setTaskCreateOpen(true)
assert.equal(createNodes.taskCreateLark.checked, false, '每次打开默认不勾选 Lark')
createTitle.value = '同步任务'
createNodes.taskCreateLark.checked = true
const pendingSync = submitCreate()
await submitCreate()
settleCreate.resolve({ ok: true, taskId: 'sync-task', sessionId: 'sync-session' })
await pendingSync
assert.equal(createRequests[2][1].lark, true, '勾选 Lark 时请求带 true')

// ③ Prompt 仍可编辑；只有共享渲染器识别到格式时才显示预览。
assert.doesNotMatch(html, /id="taskCreatePrompt(?:Edit|Preview)"/)
context.document = { activeElement: null }
const promptInput = createNodes.taskCreatePrompt = {
  value: '普通文字\n继续输入',
  focus() { context.document.activeElement = this },
}
const promptView = createNodes.taskCreatePromptView = {
  replaceChildren(...children) { this.children = children },
}
const markdown = await import('../src/client/markdown.js')
context.loadTaskMarkdown = async () => markdown
context.markdownNodeToDom = (node) => node
await context.renderTaskPromptPreview()
assert.equal(promptView.hidden, true)
promptInput.value = '# 目标\n- **验收**'
await context.renderTaskPromptPreview()
assert.equal(promptView.hidden, false)
assert.deepEqual(Array.from(promptView.children[0], (node) => node.tag), ['h3', 'ul'])
assert.equal(promptInput.hidden, true)
context.editTaskPrompt()
assert.equal(promptInput.hidden, false)
assert.equal(promptView.hidden, true)
assert.equal(context.document.activeElement, promptInput)
assert.equal(promptInput.value, '# 目标\n- **验收**')
await context.renderTaskPromptPreview()
assert.equal(promptView.hidden, true, '编辑中不会被渲染打断')
context.document.activeElement = null
promptInput.value = ''
await context.renderTaskPromptPreview()
assert.equal(promptView.hidden, true)
assert.deepEqual(promptView.children, [])

// ④ 候选来自当前分类，按真实排序，不选挂起、已完成或无会话的条目。
const previous = { id: 'a', sessionId: 'previous' }
const current = { id: 'b', sessionId: 'sess-1' }
const next = { id: 'f', sessionId: 'next' }
context.app.snap = { tasks: [next, current, previous, { id: 'c', sessionId: 'hidden' },
  { id: 'd', sessionId: 'suspended', status: 'suspended' }, { id: 'e' },
  { id: 'ee', sessionId: 'done', status: 'completed' }] }
context.filterTasksForPanel = (tasks) => tasks.filter((row) => row.id !== 'c')
for (const name of ['sortPanelTasks', 'adjacentTaskSession']) vm.runInContext(extract(name), context)
assert.equal(context.adjacentTaskSession(current), next)
context.app.snap.tasks = context.app.snap.tasks.filter((row) => row !== next)
assert.equal(context.adjacentTaskSession(current), previous)
context.app.snap.tasks = context.app.snap.tasks.filter((row) => row !== previous)
assert.equal(context.adjacentTaskSession(current), null)

console.log('TASK_CARD_BRIDGE_OK: card handlers, save-only rename, and quick creation')
