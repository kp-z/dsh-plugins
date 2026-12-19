/**
 * 任务卡渲染测试：结构、类名、事件接线。
 *
 * 用一套极小的 Node 桩（不依赖浏览器），只验证「模型 → DOM」这一跳：
 * 该有的类名和文本在、没 handler 的控件不可点、动作行只在有 handler 时出现。
 */
import assert from 'node:assert/strict'
import { buildTaskCardModel } from '../src/card/taskCardModel.js'
import { renderTaskCard } from '../src/card/taskCardView.js'
import { NOW, minimalTask, fullTask } from './fixtures/tasks.mjs'

let passed = 0
const failures = []
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok  ' + name)
  } catch (error) {
    failures.push(name)
    console.log('  FAIL ' + name)
    console.log(String((error && error.stack) || error).split('\n').slice(0, 5).map((line) => '       ' + line).join('\n'))
  }
}

const documentStub = { activeElement: null, documentElement: { clientWidth: 420, clientHeight: 260 } }

class StubNode {
  constructor(tag) {
    this.tag = tag
    this.children = []
    this.attrs = {}
    this.listeners = {}
    this.textContent = ''
    this.disabled = false
    this.style = { setProperty() {} }
    this.className = ''
    this.ownerDocument = documentStub
    this.offsetWidth = 160
    this.offsetHeight = 40
  }
  setAttribute(key, value) {
    this.attrs[key] = String(value)
    if (key === 'class') this.className = String(value)
    if (key === 'disabled') this.disabled = true
  }
  appendChild(node) { this.children.push(node); return node }
  addEventListener(type, fn) { this.listeners[type] = fn }
  fire(type, event) { const fn = this.listeners[type]; return fn ? fn(Object.assign({ stopPropagation() {}, preventDefault() {} }, event)) : undefined }
  getBoundingClientRect() { return { left: 25, right: 300, top: 20, bottom: 45 } }
  showPopover() { this.popoverOpen = true }
  hidePopover() { this.fire('beforetoggle', { newState: 'closed' }); this.popoverOpen = false }
  focus() {
    if (documentStub.activeElement === this) return
    documentStub.activeElement?.fire('blur')
    documentStub.activeElement = this
    this.fire('focus')
  }
  get text() {
    const own = this.textContent || ''
    return own + this.children.map((child) => (typeof child === 'string' ? child : child.text)).join('')
  }
  findAll(predicate) {
    const out = []
    const walk = (node) => {
      if (!(node instanceof StubNode)) return
      if (predicate(node)) out.push(node)
      for (const child of node.children) walk(child)
    }
    walk(this)
    return out
  }
}

function h(tag, attrs, children) {
  const node = new StubNode(tag)
  const map = attrs && typeof attrs === 'object' ? attrs : {}
  for (const key of Object.keys(map)) {
    const value = map[key]
    if (value == null || value === false) continue
    if (key === 'text') { node.textContent = String(value); continue }
    if (key === 'className' || key === 'class') { node.setAttribute('class', String(value)); continue }
    node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of [].concat(children == null ? [] : children)) {
    if (child == null || child === false) continue
    node.appendChild(child)
  }
  return node
}

const render = (task, handlers, ctx) => renderTaskCard(
  buildTaskCardModel(task, Object.assign({ now: NOW }, ctx)),
  { el: h, task, handlers: handlers || {} },
)

/* ---- 结构 ---- */
check('最简：根节点 .task，优先级落到 data-priority', () => {
  const node = render(minimalTask)
  assert.equal(node.className, 'task')
  assert.equal(node.attrs['data-priority'], 'P2')
  assert.equal(node.attrs['aria-current'], undefined)
})
check('当前任务只高亮，不展示当前对话徽标', () => {
  const node = render({ ...minimalTask, sessionId: 'active' }, {}, { currentSessionId: 'active' })
  assert.ok(node.className.includes('task-current'))
  assert.equal(node.attrs['aria-current'], 'true')
  assert.ok(!node.text.includes('当前对话'))
})
check('最简：标题/优先级/工作区都渲染出来', () => {
  const node = render(minimalTask)
  const text = node.text
  assert.ok(text.includes('排查访客地图无数据'))
  assert.ok(text.includes('P2'))
  assert.ok(text.includes('blog_dev'))
})
check('最简：有标题行与信息行（task-head / task-meta）', () => {
  const node = render(minimalTask)
  assert.equal(node.findAll((n) => n.className.includes('task-head')).length, 1)
  assert.equal(node.findAll((n) => n.className.includes('task-meta')).length, 1)
})
check('时间轴：一格一轮，颜色即状态（不画图例/刻度）', () => {
  const task = {
    ...minimalTask,
    sessionId: 's1',
    schedule: {
      summary: '每小时',
      short: '每小时',
      nextText: '2026-11-15 12:00',
      timeline: {
        covered: true,
        cells: [
          { at: Date.parse('2026-11-15T08:00:00+08:00'), state: 'ok' },
          { at: Date.parse('2026-11-15T09:00:00+08:00'), state: 'miss' },
          { at: Date.parse('2026-11-15T10:00:00+08:00'), state: 'late' },
          { at: Date.parse('2026-11-15T11:00:00+08:00'), state: 'fail', error: 'boom' },
          { at: Date.parse('2026-11-15T11:30:00+08:00'), state: 'run' },
        ],
        tally: { ok: 1, late: 1, miss: 1, fail: 1, run: 1, idle: 0, nodata: 0 },
      },
    },
  }
  const node = render(task)
  const strip = node.findAll((n) => n.className === 'task-timeline')
  assert.equal(strip.length, 1)
  assert.equal(strip[0].attrs.role, 'group')
  assert.ok(strip[0].attrs['aria-label'].includes('1 漏跑'))
  assert.ok(strip[0].attrs['aria-label'].includes('1 失败'))
  assert.equal(strip[0].findAll((n) => n.className.includes('tl-cell')).length, 5)
  assert.equal(strip[0].findAll((n) => n.className.includes('tl-miss')).length, 1)
  assert.equal(strip[0].findAll((n) => n.className.includes('tl-late')).length, 1)
  assert.equal(strip[0].findAll((n) => n.className.includes('tl-fail')).length, 1)
  assert.equal(strip[0].findAll((n) => n.className.includes('tl-run')).length, 1)
  assert.equal(strip[0].findAll((n) => n.className.includes('tl-ok')).length, 1)
  /* 图例不上卡片：条里没有任何文字节点 */
  assert.equal(strip[0].text, '')
})

check('周期排期首次触发前：一格灰色并说明下次投递', () => {
  const nextText = '12-14 10:00'
  const node = render({
    ...minimalTask,
    schedule: {
      recurring: true,
      nextText,
      timeline: { cells: [{ at: Date.parse('2026-12-14T10:00:00+08:00'), state: 'idle' }], tally: { idle: 1 } },
    },
  })
  const [strip] = node.findAll((n) => n.className === 'task-timeline')
  assert.equal(strip.attrs['aria-label'], '尚未触发 · 下次 ' + nextText)
  assert.equal(strip.findAll((n) => n.className === 'tl-cell tl-idle').length, 1)
})

check('时间轴：后段加分隔，悬停、触摸、键盘复用同一个浮层', () => {
  const node = render({ ...minimalTask, schedule: { recurring: true, summary: '每天', timeline: { cells: [
    { at: NOW, state: 'miss' },
    { at: NOW + 86_400_000, state: 'idle', forecast: 'confirmed', afterExpected: true },
    { at: NOW + 2 * 86_400_000, state: 'idle', forecast: 'estimated' },
  ] } } })
  const [history, next, estimate] = node.findAll((n) => n.tag === 'button' && n.className.startsWith('tl-cell'))
  assert.equal(next.className, 'tl-cell tl-idle tl-confirmed tl-split')
  assert.equal(estimate.className, 'tl-cell tl-idle tl-estimated')
  const tips = node.findAll((n) => n.attrs.role === 'tooltip')
  assert.equal(tips.length, 1)
  const [tip] = tips
  assert.equal(tip.attrs.popover, 'auto')
  assert.equal(history.attrs.tabindex, '0')
  assert.equal(next.attrs.tabindex, '-1')

  history.fire('pointerenter', { pointerType: 'mouse' })
  assert.equal(tip.popoverOpen, true)
  assert.match(tip.text, /漏跑.*确认应投递/)
  history.fire('pointerleave')
  assert.equal(tip.popoverOpen, false)
  next.fire('pointerenter', { pointerType: 'touch' })
  assert.equal(tip.popoverOpen, false)
  const stopped = []
  next.fire('pointerdown', { stopPropagation: () => stopped.push('drag') })
  next.fire('click', { stopPropagation: () => stopped.push('click') })
  assert.deepEqual(stopped, ['drag', 'click'])
  assert.match(tip.text, /下一次.*晚于预期完成/)
  assert.match(next.attrs['aria-label'], /晚于预期完成/)

  // [01] 原生轻触外部关闭后，活动格要一起恢复。
  tip.hidePopover()
  assert.equal(next.attrs['aria-expanded'], 'false')
  history.focus()
  history.fire('keydown', { key: 'ArrowRight' })
  assert.equal(documentStub.activeElement, next)
  assert.equal(history.tabIndex, -1)
  assert.equal(next.tabIndex, 0)
  // [02] 未获得文档焦点的 iframe 只更新 activeElement，不派发 focus。
  estimate.focus = () => { documentStub.activeElement = estimate }
  next.fire('keydown', { key: 'ArrowRight' })
  assert.equal(next.tabIndex, -1)
  assert.equal(estimate.tabIndex, 0)
  assert.match(tip.text, /预计.*按当前排期规则推算/)
  estimate.fire('keydown', { key: 'Escape' })
  assert.equal(tip.popoverOpen, false)
  assert.equal(estimate.attrs['aria-expanded'], 'false')
  assert.equal(documentStub.activeElement, estimate)
  documentStub.activeElement = null
})

check('最简：没有 handler 时动作行不渲染（不留空行）', () => {
  const node = render(minimalTask)
  assert.equal(node.findAll((n) => n.className.includes('task-actions')).length, 0)
})
check('最简：没有 handler 的 chip 是 span，不是假按钮', () => {
  const node = render(minimalTask)
  const ws = node.findAll((n) => n.className.includes('chip-workspace'))[0]
  assert.equal(ws.tag, 'span')
  assert.equal(ws.attrs['aria-disabled'], 'true')
})

/* ---- 事件接线 ---- */
check('优先级：有 handler 时是 button，点击回调带上当前值', () => {
  const calls = []
  const node = render(minimalTask, { priority: (task, value) => calls.push([task.id, value]) })
  const prio = node.findAll((n) => n.className.includes('prio'))[0]
  assert.equal(prio.tag, 'button')
  prio.fire('click')
  assert.deepEqual(calls, [['t-min', 'P2']])
})
check('chip：有 handler 的 chip 是 button，点击回调 key', () => {
  const calls = []
  const node = render(minimalTask, { chip: { workspace: (task, key) => calls.push(['ws', task.id, key]) } })
  const ws = node.findAll((n) => n.className.includes('chip-workspace'))[0]
  assert.equal(ws.tag, 'button')
  ws.fire('click')
  assert.deepEqual(calls, [['ws', 't-min', 'workspace']])
})
check('动作：只渲染有 handler 的动作，并在最后放 ···', () => {
  const calls = []
  const node = render(minimalTask, { action: { complete: (task) => calls.push(task.id), more: () => calls.push('more') } })
  const actions = node.findAll((n) => n.className.includes('task-actions'))[0]
  const labels = actions.children.filter((child) => child.tag === 'button').map((child) => child.text)
  assert.deepEqual(labels, ['完成', '···'])
  assert.equal(actions.children.some((child) => child.className.includes('task-action-spacer')), true)
  actions.children.find((child) => child.text === '完成').fire('click')
  assert.deepEqual(calls, ['t-min'])
})
check('会话胶囊：有 handler 时可点，回调带会话 id', () => {
  const calls = []
  const node = render(fullTask, { session: (task, sid) => calls.push([task.id, sid]) })
  const chip = node.findAll((n) => n.className.includes('sess-inline'))[0]
  assert.equal(chip.tag, 'button')
  chip.fire('click')
  assert.deepEqual(calls, [['t-full', 'sess-1']])
})
check('会话胶囊：已同步飞书用 Lark 标志替换状态点，未同步保持状态点', () => {
  const synced = render({ ...fullTask, origin: 'feishu' })
  const chip = synced.findAll((n) => n.className.includes('sess-inline'))[0]
  assert.equal(chip.attrs['data-lark-synced'], 'true')
  assert.ok(chip.attrs['aria-label'].includes('已同步到 Lark'))
  const logo = chip.findAll((n) => n.className === 'sess-lark')[0]
  assert.ok(logo)
  assert.equal(logo.findAll((n) => n.tag === 'path').length, 2)
  assert.equal(chip.findAll((n) => n.className.includes('lamp-')).length, 0, '状态点已被 Lark 标志替换')
  for (const task of [{ ...fullTask, origin: 'local' }, { ...fullTask, origin: 'feishu', creationPending: true }, fullTask]) {
    const node = render(task)
    const plain = node.findAll((n) => n.className.includes('sess-inline'))[0]
    assert.equal(plain.attrs['data-lark-synced'], undefined)
    assert.equal(plain.findAll((n) => n.className === 'sess-lark').length, 0)
    assert.equal(plain.findAll((n) => n.className.includes('lamp-')).length, 1, '未同步保留状态点')
  }
})
check('会话胶囊：悬停标题同时给 session 编号和工作区路径（画布上工作区 chip 是隐藏的）', () => {
  const node = render({ ...fullTask, sessionId: 'sess-1', workspacePath: '/Users/kp/DEV/Demo' })
  const chip = node.findAll((n) => n.className.includes('sess-inline'))[0]
  assert.ok(chip.attrs.title.includes('sess-1'))
  assert.ok(chip.attrs.title.includes('/Users/kp/DEV/Demo'))
})
check('会话灯：运行中给 lamp-running', () => {
  const node = render(fullTask)
  const lamp = node.findAll((n) => n.className.includes('lamp-'))[0]
  assert.equal(lamp.className, 'lamp lamp-running')
})
check('文档：有 handler 时可点，编辑/解绑按钮跟着出现', () => {
  const calls = []
  const node = render(fullTask, {
    doc: (task, doc) => calls.push(['open', doc.url]),
    docEdit: (task, doc) => calls.push(['edit', doc.url]),
    docUnbind: (task, doc) => calls.push(['unbind', doc.url]),
  })
  const docs = node.findAll((n) => n.className.includes('task-docs'))[0]
  assert.equal(docs.children.length, 2)
  const open = docs.children[0].children[0]
  open.fire('click')
  assert.deepEqual(calls, [['open', 'https://feishu.cn/docx/abc123']])
  assert.equal(docs.children[0].children.filter((n) => n.className.includes('doc-tool')).length, 2)
})
check('全字段：优先级色条/徽标在，未同步跟在预期 chip 里', () => {
  const node = render(fullTask)
  const eta = node.findAll((n) => n.className.includes('chip-eta'))[0]
  assert.ok(eta.text.includes('📅 预期 · 11-18 18:00'))
  assert.equal(eta.children.some((child) => child.className === 'chip-eta-sync'), true)
})
check('角色标记：负责人 👤、关注人 👥，是 emoji 不是 SVG', () => {
  const node = render(fullTask)
  const groups = node.findAll((n) => n.className === 'people-group')
  const tagOf = (node) => String((node && (node.tag || node.tagName)) || '').toLowerCase()
  const markOf = (group) => group.findAll((n) => n.className === 'people-role-icon')[0]
  assert.equal(markOf(groups[0]).text, '👤', '负责人')
  assert.equal(markOf(groups[1]).text, '👥', '关注人')
  /* 不再有第二套线条图标：角色标记和 📅 📁 ⏰ 是同一种语言 */
  for (const group of groups) assert.equal(group.findAll((n) => tagOf(n) === 'svg').length, 0)
})
check('「已绑定」徽标已去掉：绑定状态由标题行的 Session 胶囊表达', () => {
  const node = render({ ...fullTask, boundOnly: true, started: false })
  assert.equal(node.text.includes('已绑定'), false)
})
check('全字段：人、文档、关系都上屏', () => {
  const node = render(fullTask)
  assert.equal(node.findAll((n) => n.className === 'people-group').length, 2)
  assert.equal(node.findAll((n) => n.className.includes('doc-chip-group')).length, 2)
  assert.ok(node.text.includes('飞书接口限流') === false)
})

check('评论：宿主给了状态 + handler 才渲染评论区', () => {
  const ctx = { comments: { open: true, loaded: true, items: [] }, commentsSupported: true }
  const withHandlers = render(minimalTask, { comments: { refresh() {} } }, ctx)
  assert.equal(withHandlers.findAll((n) => n.className.includes('task-card-comments')).length, 1)
  const withoutHandlers = render(minimalTask, {}, ctx)
  assert.equal(withoutHandlers.findAll((n) => n.className.includes('task-card-comments')).length, 0)
})

/* 默认工厂必须把字符串子节点包成文本节点：侧边栏用 document 默认工厂，
   之前直接 appendChild('feishu') 会让整页 TypeError。 */
class StrictNode extends StubNode {
  constructor(tag) { super(tag); this.nodeType = 1 }
  appendChild(node) {
    if (!node || typeof node !== 'object' || node.nodeType == null) throw new TypeError('appendChild: not a Node')
    return super.appendChild(node)
  }
}
const collectText = (node) => {
  if (!node) return ''
  if (node.nodeType === 3) return String(node.textContent || '')
  return (node.children || []).map(collectText).join('')
}

check('默认元素工厂：字符串子节点转成文本节点', () => {
  const doc = {
    createElement: (tag) => new StrictNode(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
  }
  const task = { ...minimalTask, sessionId: 'sess-1', sessionAlive: true, sessionPhase: 'idle' }
  const model = buildTaskCardModel(task, { now: NOW })
  const node = renderTaskCard(model, { document: doc, task })
  assert.ok(collectText(node).includes('Session'), '会话标签应成为文本节点')
})

check('项目标签可见文字只有图标和名称，不显示项目Key或项目字段名前缀', () => {
  const model = buildTaskCardModel({ id: 'p', title: '任务', project: 'Demo', customFields: [{ name: '项目', value: 'Demo' }, { name: '项目Key', value: 'hidden-id' }] }, { now: NOW })
  const card = renderTaskCard(model, { el: h })
  assert.ok(card.text.includes('📁 Demo'))
  assert.ok(!card.text.includes('项目 Demo'))
  assert.ok(!card.text.includes('项目Key'))
  assert.ok(!card.text.includes('hidden-id'))
})

console.log('\ntaskCardView.mjs: ' + passed + ' passed, ' + failures.length + ' failed')
if (failures.length) process.exit(1)
