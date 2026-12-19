/**
 * 面板 UI 的**唯一装配点**（宿主内嵌面板 与 浏览器独立页 共用同一份）。
 *
 * 为什么要有这个文件：
 *   面板的界面有两条入口 —— 宿主里的客户端半体（lib/client.iife.js）和独立页
 *   （tasksBoot.js）。如果两个入口各自静态 import 组件树，构建产物就会内联一份
 *   快照：改了 src/client/*.js 之后，独立页（直接吃源码）立刻变，宿主里却还是旧包，
 *   直到有人重跑构建并重载插件。那正是「浏览器里改了、DSH 里没变化」的成因。
 *   现在两个入口都**在运行时**取这棵树：宿主侧通过 /dsh-cove-task/tasks/src/ui.js
 *   动态 import，独立页静态 import 同一个文件。界面只有一份源码，改完刷新即可。
 *
 * 约束：
 *   - 本模块必须能在浏览器里直接跑（纯相对 import，无 node 内置、无裸包名）；
 *   - React / ReactDOM 由调用方传入（宿主侧是 ModuleLoader 的 require，独立页是 window）；
 *   - 样式表随装配注入一次（幂等），返回的 styleIds 供卸载时清理。
 *
 * 这里只做装配，不含任何视图逻辑：视图在 OverviewPanel / taskCreateDock / features。
 */
import { REACTFLOW_UMD } from './reactflowVendor.js'
import { createOverviewPanel } from './OverviewPanel.js'
import { createTaskCreateDock } from './taskCreateDock.js'
import { createApi } from './api.js'
import { ACTIVITY_PATH, createStateStore } from './stateStore.js'
import { subscribeSharedChanges } from './changeSync.js'
import { CSS as OVERVIEW_CSS, STYLE_ID as OVERVIEW_STYLE_ID } from './styles.js'
import { CSS as DASHBOARD_CSS, STYLE_ID as DASHBOARD_STYLE_ID } from './dashboardStyles.js'
import { CSS as RUNS_CSS, STYLE_ID as RUNS_STYLE_ID } from './runsExactStyles.js'
import { CSS as DOCK_CSS, STYLE_ID as DOCK_STYLE_ID } from './taskCreateDockStyles.js'

/* 面板自己的样式表：id 固定，注入幂等，卸载时按 id 摘掉。 */
const SHEETS = [
  [OVERVIEW_STYLE_ID, OVERVIEW_CSS],
  [DASHBOARD_STYLE_ID, DASHBOARD_CSS],
  [RUNS_STYLE_ID, RUNS_CSS],
  [DOCK_STYLE_ID, DOCK_CSS],
]

/** 注入全部样式表（幂等）。 */
export function injectUiStyles(doc) {
  const target = doc || (typeof document === 'undefined' ? null : document)
  if (!target || !target.head) return
  for (const [id, css] of SHEETS) {
    if (!id || target.getElementById(id)) continue
    const style = target.createElement('style')
    style.id = id
    style.textContent = css
    target.head.appendChild(style)
  }
}

/** 摘掉注入过的样式表（插件卸载时用；重复调用无副作用）。 */
export function removeUiStyles(doc) {
  const target = doc || (typeof document === 'undefined' ? null : document)
  if (!target || typeof target.getElementById !== 'function') return
  for (const [id] of SHEETS) {
    const node = target.getElementById(id)
    if (node && node.parentNode) node.parentNode.removeChild(node)
  }
}

/** React Flow 的 UMD 要 createContext；宿主/页面的 React 版本不够时直接放弃。 */
function canBootReactFlow(React) {
  return Boolean(React && typeof React.createContext === 'function')
}

/**
 * React Flow 的 UMD：它要注入 react / react-dom 才能跑起来。
 * 宿主侧的 require 与独立页的 window 都走这里。
 */
function bootReactFlow(React, ReactDOM) {
  if (!canBootReactFlow(React)) return null
  try {
    const umd = { exports: {} }
    const requireImpl = (name) => (name === 'react' ? React : name === 'react-dom' ? ReactDOM : undefined)
    new Function('exports', 'require', 'module', REACTFLOW_UMD)(umd.exports, requireImpl, umd)
    return umd.exports
  } catch (error) {
    /* 关系图会退回旧画布，不出白屏 */
    return null
  }
}


/**
 * 装配面板 UI。
 * @param {object} deps
 * @param {object} deps.React 宿主或页面提供的 React
 * @param {object} [deps.ReactDOM] React Flow 需要；缺了就退回旧画布
 * @param {Function} [deps.h] createElement（默认 React.createElement）
 * @param {object} [deps.api] 接口层（默认按当前 origin 新建）
 * @param {object} [deps.store] get/set 存储（默认无）
 * @param {object} [deps.host] canOpenSession / openSession 能力位（默认无）
 * @param {object} [deps.stateStore] 共享的 Cove 状态源
 * @param {boolean} [deps.standalone] 是否就是独立页（隐藏「在浏览器打开」）
 * @param {number} [deps.pollMs] 轮询间隔
 * @param {Function} [deps.fetchImpl] 接口层注入点（单测用）
 * @param {object} [deps.document] 注入样式用的文档（单测用）
 */
export function createUi(deps = {}) {
  const React = deps.React
  if (!React) throw new Error('[dsh-cove-task] createUi 需要 React')
  const h = deps.h || React.createElement
  const api = deps.api || createApi(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {})
  const stateStore = deps.stateStore || createStateStore()
  let activitySource = null
  let pollTimer = null
  let closed = false
  let overviewBusy = false
  let overviewDirty = false
  let checkingRevision = false
  let overviewRequest = 0
  const overviewWaiters = []
  const drainOverviewWaiters = () => { for (const resolve of overviewWaiters.splice(0)) resolve() }
  let stopSharedChanges = null
  const refreshOverview = async () => {
    if (closed || !stateStore || typeof api.overview !== 'function') { drainOverviewWaiters(); return }
    if (overviewBusy) { overviewDirty = true; overviewRequest += 1; return }
    if (checkingRevision) { overviewDirty = true; overviewRequest += 1; return }
    overviewBusy = true
    overviewDirty = false
    const request = ++overviewRequest
    const before = stateStore.getSnapshot().overview
    stateStore.updateOverview({ status: before.data ? 'ready' : 'loading', error: '' })
    try {
      const payload = await api.overview()
      if (closed || request !== overviewRequest) return
      const data = payload && payload.data && !Array.isArray(payload.tasks) ? payload.data : payload
      const revision = payload && payload.revision != null ? payload.revision : data && data.revision
      stateStore.updateOverview((prev) => prev.request > request ? prev : ({ status: 'ready', error: '', data, revision: revision == null ? prev.revision : revision, request }))
    } catch (error) {
      if (!closed && request === overviewRequest) stateStore.updateOverview((prev) => ({ ...prev, status: prev.data ? 'ready' : 'error', error: String((error && error.message) || error) }))
    } finally {
      overviewBusy = false
      if (overviewDirty && !closed) void refreshOverview()
      else drainOverviewWaiters()
    }
  }
  const syncOverview = () => {
    if (closed || !stateStore || (typeof document !== 'undefined' && document.hidden)) return
    if (overviewDirty) { void refreshOverview(); return }
    if (overviewBusy || checkingRevision) { overviewDirty = true; return }
    if (typeof api.revision !== 'function') { void refreshOverview(); return }
    const request = overviewRequest
    checkingRevision = true
    Promise.resolve().then(() => api.revision()).then((value) => {
      if (closed || request !== overviewRequest) return
      if (stateStore.getSnapshot().overview.revision !== value) overviewDirty = true
    }).catch(() => {}).finally(() => {
      checkingRevision = false
      if (overviewDirty && !closed) void refreshOverview()
    })
  }
  const onVisibility = () => { if (typeof document !== 'undefined' && !document.hidden) syncOverview() }
  const onFocus = () => syncOverview()
  const onSharedChange = (path) => {
    if (path === '/api/overview/organize' || path === '/api/overview/organize/reject' || path.startsWith('/api/insight/')) return
    if (typeof document !== 'undefined' && document.hidden) { overviewDirty = true; return }
    if (overviewBusy) { overviewDirty = true; overviewRequest += 1; return }
    if (checkingRevision) { overviewDirty = true; overviewRequest += 1; return }
    void refreshOverview()
  }
  const refreshAfterWrite = () => {
    if (closed || !stateStore || typeof api.overview !== 'function') return Promise.resolve()
    overviewDirty = true
    overviewRequest += 1
    if (typeof document !== 'undefined' && document.hidden) return Promise.resolve()
    if (overviewBusy || checkingRevision) return new Promise((resolve) => { overviewWaiters.push(resolve) })
    return refreshOverview().then(drainOverviewWaiters, drainOverviewWaiters)
  }
  const notifyOverviewChanged = refreshAfterWrite
  const startSync = () => {
    if (closed) return
    if (!pollTimer) {
      void refreshOverview()
      if (typeof api.revision === 'function') pollTimer = setInterval(syncOverview, Number(deps.pollMs) > 0 ? Number(deps.pollMs) : 15000)
      if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', onVisibility)
      if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('focus', onFocus)
    }
    if (!stopSharedChanges) stopSharedChanges = subscribeSharedChanges(onSharedChange)
    if (!activitySource && typeof EventSource === 'function') {
      try {
        activitySource = new EventSource(new URL(ACTIVITY_PATH, typeof document !== 'undefined' && document.baseURI ? document.baseURI : location.href).href)
        activitySource.addEventListener('activity', (event) => {
          try {
            const packet = JSON.parse(event.data)
            if (Array.isArray(packet?.sessions)) stateStore.replaceSessionActivity(packet.sessions)
          } catch (error) { /* next snapshot repairs malformed activity */ }
        })
        activitySource.addEventListener('error', () => stateStore.replaceSessionActivity([]))
      } catch (error) { activitySource = null }
    }
  }
  const stopSync = () => {
    closed = true
    overviewRequest += 1
    if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null }
    if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('visibilitychange', onVisibility)
    if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('focus', onFocus)
    if (activitySource) { activitySource.close(); activitySource = null }
    if (stopSharedChanges) { stopSharedChanges(); stopSharedChanges = null }
  }
  const ReactFlow = deps.ReactFlow || bootReactFlow(React, deps.ReactDOM)
  injectUiStyles(deps.document)

  const OverviewPanel = createOverviewPanel({
    React,
    h,
    api,
    refreshOverview: notifyOverviewChanged,
    ReactFlow,
    store: deps.store,
    stateStore,
    host: deps.host,
    standalone: deps.standalone === true,
    pollMs: deps.pollMs,
  })
  const TaskCreateDock = createTaskCreateDock({ React, h, api, host: deps.host })

  startSync()
  return { OverviewPanel, TaskCreateDock, api, stateStore, refreshOverview: notifyOverviewChanged, dispose: stopSync, styleIds: SHEETS.map(([id]) => id) }
}

export default createUi
