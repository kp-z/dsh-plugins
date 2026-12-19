import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
const html = await readFile(new URL('../panel.html', import.meta.url), 'utf8')
const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
new vm.Script(script)
const registry = new Map()
class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.value = ''; this.style = { setProperty() {} }; this.classList = { toggle() {} } }
  appendChild(n) { n.parent = this; this.children.push(n); return n }
  insertBefore(n, anchor) { n.parent = this; this.children.splice(this.children.indexOf(anchor), 0, n); return n }
  removeChild(n) { this.children.splice(this.children.indexOf(n), 1) }
  remove() { this.parent?.removeChild(this) }
  get firstChild() { return this.children[0] }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') registry.set(v, this) }
  getAttribute(k) { return this.attrs[k] }
  addEventListener(k, fn) { this.listeners[k] = fn }
  focus() { context.document.activeElement = this }
  fire(k) { this.listeners[k]?.call(this) }
}
for (const id of ['filterFacets', 'filterPresets', 'filterResult', 'filterKeyword', 'taskFilterBar', 'filterToggle', 'filterViewNaming', 'filterViewName', 'filterViewSaveAs']) { const n = new Node('div'); n.setAttribute('id', id) }
registry.get('filterPresets').appendChild(registry.get('filterToggle'))
const store = new Map()
const messages = []
const context = {
  toast: (text) => messages.push(text),
  app: { filter: null, filterOpen: false },
  window: { localStorage: {} }, localStorage: { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v) },
  document: { activeElement: null },
  $: (id) => registry.get(id),
  clear(n) { while (n.firstChild) n.removeChild(n.firstChild) },
  el(tag, attrs = {}) { const n = new Node(tag); Object.entries(attrs).forEach(([k, v]) => k === 'text' ? n.textContent = v : n.setAttribute(k, v)); return n },
  makeButton(text, cls, busy, disabled, fn) { const n = new Node('button'); n.textContent = text; if (cls) n.setAttribute('class', cls); n.addEventListener('click', fn); return n },
}
vm.createContext(context)
const start = script.indexOf("  var FILTER_STORE =")
const end = script.indexOf('  /* 宿主旧代码', start)
vm.runInContext(script.slice(start, end), context)
const plain = (x) => JSON.parse(JSON.stringify(x))
const tasks = [
  { id: 'a', done: false, title: 'Build', workspaceId: 'one', workspaceTitle: 'Shared', workspacePath: '/one', project: 'Alpha', priority: 'P0', relations: { ready: true } },
  { id: 'b', done: false, title: 'Review', started: true, workspaceId: 'two', workspaceTitle: 'Shared', workspacePath: '/two', customFields: [{ name: '项目', value: ' Alpha ' }], priority: 'P1', relations: { ready: false } },
  { id: 'c', done: true, sessionId: 'bound', project: 'Beta', suspension: { active: true }, priority: 'strange', relations: null },
  { id: 'd', done: false, boundOnly: true, project: '', customFields: [{ name: '项目', value: '旧项目' }], suspension: { active: true }, relations: {} },
  { id: 'e', done: 'false', started: 'false', suspension: { active: 'false' }, priority: '', relations: { ready: 'true' } },
]
context.renderTasks = () => context.renderFilterOptions(tasks)
const ids = () => context.filterTasksForPanel(tasks).map((t) => t.id).join(',')
const set = (id, mode, values) => { context.app.filter.facets[id] = { mode, values } }
context.loadFilter()
assert.equal(ids(), 'a,b,e')
assert.equal(context.app.filter.facets.completion.mode, 'exclude')
context.app.filter = context.createFilter('all')
assert.equal(ids(), 'a,b,c,d,e')
set('priority', 'include', ['P0', 'P1'])
assert.equal(ids(), 'a,b')
set('dependency', 'include', ['blocked'])
assert.equal(ids(), 'b')
set('priority', 'exclude', ['P1'])
assert.equal(ids(), '')
context.app.filter = context.createFilter('all')
set('dependency', 'include', ['unknown'])
assert.equal(ids(), 'c,d,e')
set('dependency', 'include', [])
assert.equal(ids(), '')
set('dependency', 'exclude', [])
assert.equal(ids(), 'a,b,c,d,e')
set('progress', 'include', ['bound'])
assert.equal(ids(), 'c,d')
set('progress', 'include', ['started'])
assert.equal(ids(), 'b')
context.app.filter = context.createFilter('all')
set('workspace', 'include', ['id:one'])
assert.equal(ids(), 'a')
tasks[0].workspaceTitle = 'Renamed'
assert.equal(ids(), 'a')
set('workspace', 'include', ['legacy:Shared'])
assert.equal(ids(), 'b')
set('workspace', 'include', ['none'])
assert.equal(ids(), 'c,d,e')
set('workspace', 'include', ['id:missing'])
assert.equal(ids(), '')
assert.ok(context.facetOptions(context.FACET_DEFS.find((d) => d.id === 'workspace'), tasks).some((row) => row.value === 'id:missing'))
tasks[0].workspaceTitle = 'Shared'
const ws = context.workspaceOptions(tasks, [])
assert.equal(ws.filter((row) => row.label.startsWith('Shared ·')).length, 2)

context.app.filter = context.createFilter('all')
set('project', 'include', ['name:Alpha'])
assert.equal(ids(), 'a,b', '同一项目可以跨工作区，也兼容卡片展示的旧项目列')
set('workspace', 'include', ['id:two'])
assert.equal(ids(), 'b', '项目与工作区可叠加')
set('workspace', 'exclude', [])
set('project', 'exclude', ['name:Alpha'])
assert.equal(ids(), 'c,d,e')
set('project', 'include', ['none'])
assert.equal(ids(), 'd,e', '明确未归属时不回退到旧列')
set('project', 'include', ['name:Beta', 'name:Missing'])
context.saveFilter()
context.loadFilter()
assert.equal(ids(), 'c')
const projectFacet = context.FACET_DEFS.find((d) => d.id === 'project')
assert.deepEqual(plain(context.facetOptions(projectFacet, tasks).map((row) => row.label)), ['未归属项目', 'Alpha', 'Beta', 'Missing（当前快照未出现）'])
assert.equal(context.normalizeFilter({ version: 2, facets: {} }).facets.project.mode, 'exclude', '旧筛选规则不受影响')

const old = context.normalizeFilter({ status: 'suspended', showSuspended: false, workspace: 'Missing', keyword: 'k' })
assert.deepEqual(plain(old.facets.completion), { mode: 'exclude', values: [] })
assert.deepEqual(plain(old.facets.handling), { mode: 'include', values: ['suspended'] })
assert.deepEqual(plain(old.facets.workspace), { mode: 'include', values: ['legacy:Missing'] })
assert.equal(context.normalizeFilter({ status: 'all', showSuspended: true }).facets.handling.mode, 'exclude')
for (const bad of [null, [], { version: 9 }, { version: 2, facets: { completion: { mode: 'bad', values: [] } } }]) assert.equal(context.normalizeFilter(bad).facets.completion.mode, 'exclude')
for (const values of [null, ['done', 7], new Array(2)]) {
  assert.equal(context.normalizeFilter({ version: 2, facets: { completion: { mode: 'include', values } } }).facets.completion.mode, 'exclude')
}
const valid = context.createFilter('all')
valid.facets.priority = { mode: 'include', values: ['future', 'future'] }
assert.deepEqual(plain(context.normalizeFilter(valid).facets.priority.values), ['future'])
context.app.filter = context.normalizeFilter(valid)
context.app.filterOpen = true
context.saveFilter()
assert.equal(JSON.parse(store.get('dsh-cove-task:filter')).version, 2)
context.app.filter = null
context.loadFilter()
assert.equal(context.app.filterOpen, false)
assert.equal(JSON.parse(store.get('dsh-cove-task:filter')).open, undefined)
assert.deepEqual(plain(context.app.filter.facets.priority.values), ['future'])
store.set('dsh-cove-task:filter', '{bad')
context.loadFilter()
assert.equal(context.app.filter.facets.handling.mode, 'exclude')

context.renderFilterOptions(tasks)
assert.equal(registry.get('filterFacets').children.length, 7)
assert.equal(registry.get('filterFacet-project').attrs['aria-label'], '项目')
assert.equal(registry.get('filterValues-project').children.find((n) => n.attrs['data-value'] === 'name:Alpha').children[1].textContent, 'Alpha')
assert.equal(registry.get('filterPresets').children.length, 4)
const presets = registry.get('filterPresets')
const gear = registry.get('filterToggle')
assert.deepEqual(presets.children.slice(0, -1).map((n) => n.textContent), ['日常', '全部', '项目'])
assert.equal(presets.children.at(-1), gear)
assert.match(html, /id="filterToggle"[^>]*aria-label="筛选设置"[^>]*aria-controls="taskFilterBar"/)
const [dailyView, allView] = presets.children
allView.fire('click')
assert.equal(context.app.activeViewId, 'all')
assert.equal(registry.get('taskFilterBar').hidden, true, '选择视图不展开编辑区')
context.app.filterOpen = true
context.renderFilterToggle()
dailyView.fire('click')
assert.equal(context.app.activeViewId, 'daily')
assert.equal(registry.get('taskFilterBar').hidden, false, '选择视图不收起编辑区')
context.app.filterOpen = false
context.renderFilterToggle()
assert.equal(registry.get('taskFilterBar').hidden, true)
assert.doesNotMatch(html, /id="filterSummary"/)
assert.equal(registry.get('filterPresets').children[0].attrs['aria-pressed'], 'true')
const mode = registry.get('filterMode-completion')
assert.deepEqual(mode.children.map((n) => n.textContent), ['只看', '不看'])
mode.focus()
mode.value = 'include'
mode.fire('change')
assert.equal(context.document.activeElement, mode)
assert.equal(registry.get('filterMode-completion'), mode)
assert.equal(registry.get('filterPresets').children[0].attrs['aria-pressed'], 'true')
assert.equal(registry.get('filterPresets').children[0].textContent, '日常 · 已修改')
const valueRoot = registry.get('filterValues-completion')
const done = valueRoot.children.find((n) => n.getAttribute('data-value') === 'done').children[0]
done.checked = false
done.focus()
done.fire('change')
assert.equal(context.document.activeElement, done)
assert.equal(valueRoot.children.find((n) => n.getAttribute('data-value') === 'done').children[0], done)
assert.equal(registry.get('filterNote-completion').textContent, '未选值，暂无匹配')
assert.equal(ids(), '')
context.clearFilterConditions()
assert.equal(ids(), 'a,b,c,d,e')
assert.equal(context.app.activeViewId, '')
context.loadFilter()
context.renderFilterOptions(tasks)
assert.equal(context.app.activeViewId, '', '清空并重开后不会误选「全部」模板')
assert.equal(registry.get('filterPresets').children.filter((node) => node.attrs['aria-pressed'] === 'true').length, 0)
context.applyFilterPreset('suspended')
assert.equal(ids(), 'c,d') // done included by this explicit preset
assert.equal(context.app.filter.facets.completion.mode, 'exclude')
context.applyFilterPreset('all')
assert.equal(ids(), 'a,b,c,d,e')
context.applyFilterPreset('daily')
assert.equal(ids(), 'a,b,e')

// Navigation selects the saved view containing the target task before card focus.
context.app.snap = { tasks }
context.filterViews = [{ id: 'view-priority', name: '高优先级', filter: (() => { const f = context.createFilter('all'); f.facets.priority = { mode: 'include', values: ['P1'] }; f.keyword = 'Review'; return f })() }]
store.set('dsh-cove-task:filter-views', JSON.stringify(context.filterViews))
assert.equal(context.selectFilterViewForTask('a', 'all'), true, 'preferred view wins when it includes target')
assert.equal(context.app.activeViewId, 'all')
context.app.filter.keyword = 'Build'
assert.equal(context.selectFilterViewForTask('b', 'missing-preference'), false, 'unknown source view is not replaced with an unrelated view')
assert.equal(context.app.activeViewId, 'all')
const activeFilterBeforeMissingTask = JSON.stringify(context.app.filter)
assert.equal(context.selectFilterViewForTask('missing', 'all'), false, 'missing task leaves current filter intact')
assert.equal(JSON.stringify(context.app.filter), activeFilterBeforeMissingTask)
set('handling', 'exclude', [])
context.renderFilterOptions(tasks)
assert.equal(registry.get('filterNote-handling').textContent, '')
assert.match(html, /清空全部条件/)
assert.match(html, /恢复默认/)
assert.match(html, /\.filter-value[^}]*max-width: 100%/)
assert.match(html, /\.filter-presets button[^}]*overflow-wrap: anywhere/)
assert.match(html, /\.filter-facet[^}]*min-width: 0/)
assert.doesNotMatch(script, /app\.filter\.status|\$\('filterWorkspace'\)/)
context.app.snap = { tasks }
context.app.filter = context.createFilter('all')
set('handling', 'include', ['suspended'])
assert.equal(context.saveFilterView('挂起任务', false), true)
const savedId = context.app.activeViewId
assert.equal(context.app.filterViews.length, 2)
assert.equal(context.saveFilterView('挂起任务', false), false)
assert.match(messages.at(-1), /名称已存在/)
context.app.filter.keyword = 'edited'
assert.equal(context.app.filterViews.find((view) => view.name === '挂起任务').filter.keyword, '') // independent clone
context.renderSavedFilterViews()
assert.equal(context.saveFilterView('', true), true)
assert.equal(context.app.filterViews.find((view) => view.name === '挂起任务').filter.keyword, 'edited')
context.applyFilterPreset('all')
context.app.filterOpen = true
presets.children.find((node) => node.attrs['data-view'] === savedId).fire('click')
assert.equal(context.app.filterOpen, true, '已保存的视图也只切换规则')
assert.equal(context.app.filter.keyword, 'edited')
const rulesBeforeDelete = JSON.stringify(context.app.filter)
assert.equal(context.deleteFilterView(false), false)
assert.equal(context.app.filterDeleteConfirm, true)
assert.equal(context.deleteFilterView(true), true)
assert.equal(context.app.filterViews.length, 1)
assert.equal(JSON.stringify(context.app.filter), rulesBeforeDelete)
assert.equal(context.app.activeViewId, '')
assert.equal(registry.get('filterPresets').children.length, 5)
assert.equal(context.saveFilterView('x'.repeat(25), false), false)
assert.equal(context.saveFilterView('日常', false), false)
assert.equal(context.saveFilterView('', true), false)
context.app.filterViews = Array.from({ length: 20 }, (_, i) => ({ id: String(i), name: String(i), filter: context.createFilter('all') }))
assert.equal(context.saveFilterView('overflow', false), false)
assert.match(messages.at(-1), /20/)
context.app.filterViews = []
const originalSet = context.localStorage.setItem
context.localStorage.setItem = () => { throw new Error('quota') }
assert.equal(context.saveFilterView('Failed', false), false)
assert.equal(context.app.filterViews.length, 0)
assert.match(messages.at(-1), /保存失败.*quota/)
context.localStorage.setItem = originalSet
store.set('dsh-cove-task:filter-views', JSON.stringify([null, {}, { id: 'bad', name: 'Bad', filter: {} }]))
context.loadFilterViews()
assert.equal(context.app.filterViews.length, 0)
context.app.filter = context.createFilter('all')
assert.equal(context.saveFilterView('All clone', false), true)
const legacyAll = plain(context.app.filter)
legacyAll.facets.completion = { mode: 'all', values: ['done'] }
assert.equal(context.filterRuleSignature(legacyAll), context.filterRuleSignature(context.app.filterViews[0].filter))
assert.deepEqual(plain(context.normalizeFilter(legacyAll).facets.completion), { mode: 'exclude', values: [] })
context.saveFilter()
context.app.filterOpen = true
context.loadFilter()
assert.equal(context.app.filterOpen, false)
assert.equal(context.app.activeViewId, context.app.filterViews[0].id)
assert.deepEqual(plain(context.FILTER_PRESETS), [['daily', '日常'], ['all', '全部'], ['project', '项目']])
context.app.snap = { tasks }
context.app.currentWorkspace = { id: 'one', path: '/two' }
context.app.filter = context.createFilter('project')
assert.equal(ids(), 'a', 'project id wins over path and same title')
context.app.currentWorkspace = { id: 'two' }
assert.equal(ids(), 'b', 'project follows changed context')
context.app.currentWorkspace = { path: '/one' }
context.app.workspaces = [{ id: 'one', path: '/one' }]
assert.equal(ids(), 'a', 'path resolves registered id')
context.app.currentWorkspace = {}
context.app.currentSessionId = ''
assert.equal(ids(), '', 'unknown project must not mean all')
context.app.currentSessionId = 'project-session'
tasks[0].sessionId = 'project-session'
assert.equal(ids(), 'a', 'bound task supplies legacy context')
context.saveFilter()
context.app.filter = null
context.loadFilter()
assert.equal(context.app.filter.project, true)
assert.equal(ids(), 'a')
assert.equal(context.saveFilterView('Project snapshot', false), true)
assert.equal(context.app.filterViews.at(-1).filter.project, undefined)
assert.deepEqual(plain(context.app.filterViews.at(-1).filter.facets.workspace.values), ['id:one'])
for (const id of ['daily', 'all', 'project']) {
  context.applyFilterPreset(id)
  context.app.filter.facets.priority = { mode: 'include', values: ['P0'] }
  assert.equal(context.saveFilterView('', true), true)
  assert.deepEqual(plain(context.builtinFilter(id).facets.priority.values), ['P0'])
  assert.equal(context.restoreBuiltinFilter(true), true)
  assert.equal(context.builtinFilter(id).facets.priority.mode, 'exclude')
}
context.applyFilterPreset('all')
context.app.filter.facets.completion = { mode: 'include', values: ['done'] }
assert.equal(context.saveFilterView('', true), true)
assert.equal(context.builtinFilter('all').facets.completion.mode, 'include')
assert.equal(context.createFilter('all').facets.completion.mode, 'exclude')
context.loadFilterDefaults()
assert.equal(context.builtinFilter('all').facets.completion.mode, 'include')
context.app.activeViewId = 'all'
assert.equal(context.deleteFilterView(true), false)
context.restoreBuiltinFilter(true)
context.app.workspaces = [{ id: 'one', title: 'Unique', path: '/one' }]
context.app.currentWorkspace = { id: 'one' }
const newTask = { id: 'new-task', done: false, meta: { workspace: 'Unique' } }
const doneTask = { id: 'done-task', done: true, workspacePath: '/one/' }
context.app.snap.tasks = [newTask, doneTask]
context.applyFilterPreset('project')
assert.equal(context.filterTasksForPanel(context.app.snap.tasks).length, 2, 'new title-only and path-only project tasks included')
context.app.filter.facets.completion = { mode: 'include', values: ['open'] }
assert.equal(context.saveFilterView('', true), true)
context.applyFilterPreset('all')
context.applyFilterPreset('project')
assert.deepEqual(plain(context.filterTasksForPanel(context.app.snap.tasks).map(t => t.id)), ['new-task'])
context.loadFilterDefaults()
context.app.filter = context.builtinFilter('project')
assert.deepEqual(plain(context.filterTasksForPanel(context.app.snap.tasks).map(t => t.id)), ['new-task'])
context.app.workspaces.push({ id: 'two', title: 'Unique', path: '/two' })
assert.equal(context.workspaceKey(newTask), 'legacy:Unique', 'ambiguous titles do not guess')
const changedProject = context.createFilter('project')
changedProject.facets.completion = { mode: 'include', values: ['done'] }
store.set('dsh-cove-task:filter-defaults', JSON.stringify({ project: changedProject }))
context.app.filterDefaults = {}
context.applyFilterPreset('project')
assert.deepEqual(plain(context.app.filter.facets.completion.values), ['done'], 'template selection reloads overrides saved by another panel')
// 用旧版方案验证缺少「项目」不会让已保存视图消失。
const legacyView = context.createFilter('daily')
delete legacyView.facets.project
legacyView.facets.completion = { mode: 'all', values: ['done'] }
store.set('dsh-cove-task:filter-views', JSON.stringify([{ id: 'legacy-view', name: '旧方案', filter: legacyView }]))
context.loadFilterViews()
assert.equal(context.app.filterViews[0].id, 'legacy-view')
assert.deepEqual(plain(context.app.filterViews[0].filter.facets.project), { mode: 'exclude', values: [] })
assert.deepEqual(plain(context.app.filterViews[0].filter.facets.completion), { mode: 'exclude', values: [] })
context.selectFilterView('legacy-view')
const nameRow = registry.get('filterViewNaming')
const nameInput = registry.get('filterViewName')
nameRow.hidden = true
context.openFilterViewNaming(false)
assert.equal(nameRow.hidden, false)
assert.equal(context.document.activeElement, nameInput)
assert.equal(context.app.activeViewId, 'legacy-view')
context.submitFilterViewName()
assert.equal(nameRow.hidden, false, '名称无效时不关闭输入')
nameInput.value = '旧方案副本'
context.submitFilterViewName()
assert.equal(nameRow.hidden, true)
assert.deepEqual(plain(context.app.filterViews.at(-1).filter), plain(context.app.filterViews[0].filter))
const copyId = context.app.activeViewId
context.loadFilter()
assert.equal(context.app.activeViewId, copyId, '保存后重开仍选中新方案')
context.openFilterViewNaming(true)
assert.equal(nameRow.hidden, false)
assert.equal(nameInput.value, '')
assert.equal(context.app.activeViewId, '')
assert.equal(ids(), 'a,b,c,d,e', '新建从空条件开始')
nameInput.value = '空白方案'
context.submitFilterViewName()
assert.equal(context.app.filterViews.at(-1).name, '空白方案')
assert.equal(nameRow.hidden, true)

// 共享方案变化只跟新未修改的视图，不覆盖本地草稿、不回写。
context.selectFilterView('legacy-view')
const following = plain(context.app.filter)
following.keyword = 'Build'
const sharedViewsKey = 'dsh-cove-task:filter-views'
const filterKey = 'dsh-cove-task:filter'
const persistedBeforeSync = store.get(filterKey)
store.set(sharedViewsKey, JSON.stringify([{ id: 'legacy-view', name: '共享改名', filter: following }]))
context.syncFilterLibrary()
assert.equal(context.app.activeViewId, 'legacy-view')
assert.equal(context.app.filter.keyword, 'Build')
assert.equal(context.app.filterViews[0].name, '共享改名')
assert.equal(store.get(filterKey), persistedBeforeSync)
context.app.filter.keyword = '本地草稿'
following.keyword = 'Review'
store.set(sharedViewsKey, JSON.stringify([{ id: 'legacy-view', name: '共享改名', filter: following }]))
context.syncFilterLibrary()
assert.equal(context.app.filter.keyword, '本地草稿')
assert.match(presets.children.find((node) => node.attrs['data-view'] === 'legacy-view').textContent, /已修改/)
store.set(sharedViewsKey, '[]')
context.syncFilterLibrary()
assert.equal(context.app.activeViewId, '')
assert.equal(context.app.filter.keyword, '本地草稿')

// 无论换会话还是恢复缓存侧栏，都沿用最近选择；项目仍按目标工作区解析。
context.app.currentSessionId = 'sidebar-a'
context.app.currentWorkspace = { id: 'one' }
context.applyFilterPreset('project')
context.app.filter.keyword = 'Build'
context.saveFilter()
context.app.currentSessionId = 'sidebar-b'
context.app.currentWorkspace = { id: 'two' }
context.loadFilter(true)
context.renderFilterOptions(tasks)
assert.equal(presets.children.find((node) => node.attrs['aria-pressed'] === 'true').attrs['data-view'], 'project')
assert.equal(context.app.filter.keyword, 'Build')
assert.equal(context.app.filter.facets.workspace.values[0], 'id:two')
context.applyFilterPreset('all')
context.app.currentSessionId = 'sidebar-a'
context.app.currentWorkspace = { id: 'one' }
context.loadFilter(true)
assert.equal(context.app.activeViewId, 'all', '切回 A 时也使用 B 刚选的标签')
const sharedDefaults = JSON.parse(store.get('dsh-cove-task:filter-defaults') || '{}')
sharedDefaults.all = plain(context.createFilter('all'))
sharedDefaults.all.keyword = '共享方案更新'
store.set('dsh-cove-task:filter-defaults', JSON.stringify(sharedDefaults))
context.loadFilter(true)
assert.equal(context.app.filter.keyword, '共享方案更新', '干净的选择在恢复时跟随共享方案更新')

// 未选中的内置和自定义视图也按自己的规则显示实时运行标记。
store.delete('dsh-cove-task:filter-defaults')
context.app.currentWorkspace = { id: 'two' }
context.applyFilterPreset('daily')
const viewForBuild = context.createFilter('all')
viewForBuild.keyword = 'Build'
context.app.filterViews = [{ id: 'build-only', name: 'Build', filter: viewForBuild }]
const activeTabs = () => presets.children.filter((node) => node.attrs['data-running'] === 'true').map((node) => node.attrs['data-view'])
const runningBuild = { ...tasks[0], sessionAlive: true, sessionPhase: 'running' }
const runningDone = { ...tasks[2], workspaceId: 'two', sessionAlive: true, sessionPhase: 'running' }
context.renderFilterOptions([runningBuild, runningDone])
assert.deepEqual(activeTabs(), ['daily', 'all', 'project', 'build-only'])
context.app.filter.keyword = '无匹配'
context.renderFilterOptions([runningBuild, runningDone])
assert.deepEqual(activeTabs(), ['all', 'project', 'build-only'])
assert.match(allView.attrs['aria-label'], /有任务正在运行/)
context.renderTaskActivity([runningBuild, { ...runningDone, sessionPhase: 'idle' }], 0)
assert.deepEqual(activeTabs(), ['all', 'build-only'])
context.renderTaskActivity([{ ...runningBuild, sessionAlive: false }], 0)
assert.deepEqual(activeTabs(), [])
assert.equal(allView.attrs['aria-label'], '全部')

const filterMarkup = html.slice(html.indexOf('<div class="task-filter-card">'), html.indexOf('<div id="taskList"'))
assert.ok(filterMarkup.includes('id="filterToggle"') && filterMarkup.includes('id="taskFilterBar"'))
assert.ok(filterMarkup.indexOf('id="filterKeyword"') < filterMarkup.indexOf('id="filterFacets"'))
assert.ok(filterMarkup.indexOf('id="filterViewNew"') < filterMarkup.indexOf('id="filterViewName"'))
assert.ok(filterMarkup.indexOf('id="filterViewName"') < filterMarkup.indexOf('id="filterKeyword"'))
assert.ok(filterMarkup.indexOf('id="filterClear"') > filterMarkup.indexOf('id="taskFilterBar"'))
assert.match(filterMarkup, /task-filter-divider/)
assert.equal((html.match(/id="filterViewName"/g) || []).length, 1)
console.log('FILTER_PANEL_OK: facets OR/AND/empty/unknown, stable workspace, schema/migration/storage, DOM modes/chips/removal/presets/focus and narrow-width guards')
