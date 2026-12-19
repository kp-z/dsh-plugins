import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const html = await readFile(new URL('../panel.html', import.meta.url), 'utf8')
const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
new vm.Script(script)
const registry = new Map()
class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.value = ''; this.textContent = ''; this.hidden = false; this.disabled = false; this.style = { setProperty() {} }; this.classList = { toggle() {} } }
  appendChild(n) { n.parent = this; this.children.push(n); return n }
  insertBefore(n, anchor) { n.parent = this; const i = this.children.indexOf(anchor); this.children.splice(i < 0 ? this.children.length : i, 0, n); return n }
  removeChild(n) { const i = this.children.indexOf(n); if (i >= 0) this.children.splice(i, 1) }
  remove() { this.parent?.removeChild(this) }
  get firstChild() { return this.children[0] }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') registry.set(v, this) }
  getAttribute(k) { return this.attrs[k] }
  addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn) }
  focus() { context.document.activeElement = this }
  fire(k) { for (const fn of this.listeners[k] || []) fn.call(this, { target: this }) }
}
for (const id of ['filterFacets', 'filterPresets', 'filterResult', 'filterKeyword', 'taskFilterBar', 'filterViewName', 'filterViewNew', 'filterViewSave', 'filterViewReset', 'filterClear', 'filterClose']) {
  const n = new Node('div'); n.setAttribute('id', id)
}
registry.get('filterPresets').appendChild(registry.get('filterViewNew'))
const store = new Map()
const messages = []
const context = {
  toast: (text) => messages.push(text),
  app: { filter: null, filterEditorOpen: false, filterNameDraft: '', filterViews: [], filterOpen: false },
  window: { localStorage: {}, prompt: () => null, innerWidth: 432, innerHeight: 800 },
  localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  document: { activeElement: null },
  $: (id) => registry.get(id),
  clear(n) { while (n.firstChild) n.removeChild(n.firstChild) },
  el(tag, attrs = {}) { const n = new Node(tag); Object.entries(attrs).forEach(([k, v]) => k === 'text' ? n.textContent = v : n.setAttribute(k, v)); return n },
  makeButton(text, cls, busy, disabled, fn) { const n = new Node('button'); n.textContent = text; if (cls) n.setAttribute('class', cls); n.disabled = !!disabled; n.addEventListener('click', fn); return n },
}
vm.createContext(context)
const start = script.indexOf('  var FILTER_STORE =')
const end = script.indexOf('  /* 宿主旧代码', start)
assert.ok(start > 0 && end > start)
vm.runInContext(script.slice(start, end), context)
const plain = (x) => JSON.parse(JSON.stringify(x))
const tasks = [
  { id: 'a', status: 'todo', title: 'Build', workspaceId: 'one', workspaceTitle: 'Shared', workspacePath: '/one', project: 'Alpha', priority: 'P0', relations: { ready: true } },
  { id: 'b', status: 'in_progress', title: 'Review', workspaceId: 'two', workspaceTitle: 'Shared', workspacePath: '/two', customFields: [{ name: '项目', value: ' Alpha ' }], priority: 'P1', relations: { ready: false } },
  { id: 'c', status: 'completed', sessionId: 'bound', project: 'Beta', suspension: { active: true }, priority: 'strange', relations: null },
  { id: 'd', status: 'suspended', title: 'Paused', boundOnly: true, project: '', customFields: [{ name: '项目', value: '旧项目' }], suspension: { active: true }, relations: {} },
  { id: 'e', status: 'todo', title: 'Other', suspension: { active: false }, priority: '', relations: { ready: 'true' } },
]
context.renderTasks = () => context.renderFilterOptions(tasks)
const ids = () => context.filterTasksForPanel(tasks).map((t) => t.id).join(',')
const set = (id, mode, values) => { context.app.filter.facets[id] = { mode, values } }
const savedViews = () => plain(context.app.filterViews)

context.loadFilter()
context.renderFilterOptions(tasks)
assert.equal(ids(), 'a,b,e')
context.app.selectedTaskId = 'a'
assert.equal(ids(), 'a,b,e', '当前选中任务符合筛选时不能被隐藏')
context.app.selectedTaskId = ''
assert.equal(context.app.filter.facets.status.mode, 'include')
assert.equal(context.app.filterEditorOpen, false)
assert.equal(registry.get('taskFilterBar').hidden, true)

context.applyTemplate('all')
assert.equal(ids(), 'a,b,c,d,e')
set('status', 'include', ['completed']); assert.equal(ids(), 'c')
set('status', 'include', ['suspended']); assert.equal(ids(), 'd')
set('status', 'include', ['todo']); assert.equal(ids(), 'a,e')
context.app.filter = context.createFilter('all')
set('dependency', 'include', ['ready']); assert.equal(ids(), 'a')
set('dependency', 'include', ['blocked']); assert.equal(ids(), 'b')
set('dependency', 'include', ['unknown']); assert.equal(ids(), 'c,d,e')
set('dependency', 'exclude', []); assert.equal(ids(), 'a,b,c,d,e')
context.app.filter = context.createFilter('all')
set('priority', 'include', ['P0', 'P1']); assert.equal(ids(), 'a,b')
set('priority', 'include', ['unknown']); assert.equal(ids(), 'c')
set('priority', 'include', ['none']); assert.equal(ids(), 'd,e')
context.app.filter = context.createFilter('all')
set('project', 'include', ['name:Alpha']); assert.equal(ids(), 'a,b')
set('project', 'include', ['none']); assert.equal(ids(), 'd,e')
set('project', 'exclude', ['name:Alpha']); assert.equal(ids(), 'c,d,e')
context.app.filter = context.createFilter('all')
set('workspace', 'include', ['id:one']); assert.equal(ids(), 'a')
set('workspace', 'include', ['legacy:Shared']); assert.equal(ids(), 'a,b')
set('workspace', 'include', ['none']); assert.equal(ids(), 'c,d,e')
context.app.filter = context.createFilter('all')
set('priority', 'include', ['P0', 'P1']); set('dependency', 'include', ['blocked']); assert.equal(ids(), 'b')
context.app.filter = context.createFilter('all')
context.app.filter.keyword = 'review'; assert.equal(ids(), 'b')
context.app.filter.keyword = 'nope'; assert.equal(ids(), '')

// 选中标签只切换已保存方案，不打开编辑器。
context.applyTemplate('all')
assert.equal(context.app.activeViewId, 'all')
assert.equal(context.app.filterEditorOpen, false)
assert.equal(registry.get('taskFilterBar').hidden, true)
context.beginEditFilter('all')
assert.equal(context.app.filterEditorOpen, true)
registry.get('filterPresets').children.find((node) => node.getAttribute('data-view') === 'daily').fire('click')
assert.equal(context.app.filterEditorOpen, false, '点击 tab 只切方案')
assert.equal(context.app.activeViewId, 'daily')
assert.equal(registry.get('taskFilterBar').hidden, true)

// 新建方案：草稿未保存时修改不会覆盖任何已保存模板。
context.beginEditFilter('all')
assert.equal(context.app.filterEditorOpen, true)
assert.equal(registry.get('taskFilterBar').hidden, false)
assert.equal(registry.get('filterViewName').value, '')
const beforeDraft = JSON.stringify(savedViews())
set('priority', 'include', ['P0'])
assert.equal(ids(), 'a')
assert.equal(JSON.stringify(savedViews()), beforeDraft, '草稿不写模板')
context.cancelFilterDraft()
assert.equal(context.app.filterEditorOpen, false)
assert.equal(registry.get('taskFilterBar').hidden, true)
assert.equal(ids(), 'a,b,c,d,e', '取消恢复已保存 all 方案')
assert.equal(context.app.activeViewId, 'all')

// 自定义方案：保存、重开、编辑、重置、清空、取消。
context.beginEditFilter('all')
registry.get('filterViewName').value = '只看P0'
set('priority', 'include', ['P0'])
assert.equal(context.saveFilterDraft(), true)
assert.equal(context.app.filterViews.length, 1)
const customId = context.app.filterViews[0].id
assert.equal(context.app.activeViewId, customId)
assert.equal(context.app.filterEditorOpen, false)
assert.equal(ids(), 'a')
assert.deepEqual(plain(context.app.filterViews[0].filter.facets.priority), { mode: 'include', values: ['P0'] })
assert.equal(context.loadFilterViews() ?? context.app.filterViews[0].id, customId)

context.beginEditFilter(customId)
registry.get('filterViewName').value = '只看P0改'
set('priority', 'include', ['P1'])
assert.equal(ids(), 'b')
assert.equal(context.app.filterViews[0].filter.facets.priority.values[0], 'P0', '编辑中不写模板')
context.resetFilterDraft()
assert.equal(ids(), 'a')
assert.equal(registry.get('filterViewName').value, '只看P0')
assert.equal(context.app.filterViews[0].filter.facets.priority.values[0], 'P0')
context.clearFilterConditions()
assert.equal(ids(), 'a,b,c,d,e')
assert.equal(context.app.filterEditorOpen, true)
assert.equal(context.app.filterViews[0].filter.facets.priority.values[0], 'P0', '清空只清草稿')
context.cancelFilterDraft()
assert.equal(ids(), 'a')
assert.equal(context.app.filterViews[0].filter.facets.priority.values[0], 'P0')

// 修改现有方案名称并保存。
context.beginEditFilter(customId)
registry.get('filterViewName').value = '只看P0新'
set('priority', 'include', ['P0'])
assert.equal(context.saveFilterDraft(), true)
assert.equal(context.app.filterViews.length, 1)
assert.equal(context.app.filterViews[0].name, '只看P0新')
assert.equal(context.app.filterEditorOpen, false)

// 新建默认未命名并进入编辑；删除只删方案。
assert.equal(context.newFilterView(), true)
assert.equal(context.app.filterViews.length, 2)
const newId = context.app.activeViewId
assert.equal(context.app.filterViews.at(-1).name, '未命名')
assert.equal(context.app.filterEditorOpen, true)
registry.get('filterViewName').value = '新建方案'
assert.equal(context.saveFilterDraft(), true)
assert.equal(context.app.filterViews.at(-1).name, '新建方案')
assert.equal(context.deleteFilterView(newId), true)
assert.equal(context.app.filterViews.length, 1)
assert.equal(context.app.activeViewId, 'daily')
assert.equal(context.deleteFilterView('all'), false, '内置方案不能删除')

// 名称校验。
context.beginEditFilter('all')
registry.get('filterViewName').value = ''
assert.equal(context.saveFilterDraft(), false)
registry.get('filterViewName').value = 'x'.repeat(25)
assert.equal(context.saveFilterDraft(), false)
registry.get('filterViewName').value = '日常'
assert.equal(context.saveFilterDraft(), false)
context.cancelFilterDraft()

assert.doesNotMatch(script, /renameFilterView|重命名筛选视图/)

// 已保存选择重开恢复；编辑中 loadFilter(true) 不覆盖草稿。
context.applyTemplate(customId)
context.saveFilter()
context.loadFilter()
assert.equal(context.app.activeViewId, customId)
assert.equal(ids(), 'a')
context.beginEditFilter(customId)
set('priority', 'include', ['P1'])
context.loadFilter(true)
assert.equal(context.app.filterEditorOpen, true)
assert.equal(ids(), 'b')
assert.equal(context.app.filterViews[0].filter.facets.priority.values[0], 'P0')
context.cancelFilterDraft()

// 项目内置方案仍按当前工作区上下文解析。
context.app.snap = { tasks }
context.app.currentWorkspace = { id: 'one', path: '/two' }
context.applyTemplate('project')
assert.equal(ids(), 'a')
context.app.currentWorkspace = { id: 'two' }
assert.equal(ids(), 'b')

assert.match(html, /id="taskFilterBar"[^>]*hidden/)
assert.match(html, /data-filter-icon="save"[^>]*>保存/)
assert.match(html, /data-filter-icon="reset"[^>]*>重置/)
assert.match(html, /data-filter-icon="clear"[^>]*>清空/)
assert.match(html, /data-filter-icon="cancel"[^>]*>收起/)
assert.ok(html.indexOf('id="filterFacets"') < html.indexOf('id="filterViewSave"'), '按钮位于筛选字段下方')
assert.doesNotMatch(html, /id="filterViewDelete"/)
assert.doesNotMatch(script, /saveFilterView\(|openFilterViewNaming|closeFilterViewNaming|submitFilterViewName|restoreBuiltinFilter|filterDefaults/)

console.log('FILTER_PANEL_OK: state machine, facets, AND/OR, keyword, project context, persistence, names, icons')
