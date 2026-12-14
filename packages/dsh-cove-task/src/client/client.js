/**
 * dsh-cove-task 的 **Client 半体**（构建入口，产物是 lib/client.iife.js）。
 *
 * 它只做「宿主侧的装配与注册」，**不装视图**：
 *   1. 右侧栏「Cove Task」页签 —— iframe（panel.html 是上一代整页面板）；
 *   2. 主面板「Cove Task」—— 注册到 `main` 的 React 组件；
 *   3. 会话输入框上方的「存为飞书任务」dock。
 *
 * 视图从哪来（这条很重要）：
 *   不在这个包里静态 import 组件树，而是运行时 `import('/dsh-cove-task/tasks/src/ui.js')`。
 *   原因是面板有两条入口 —— 宿主里的客户端半体，和浏览器里的独立页（tasksBoot.js）。
 *   两个入口如果各自静态 import，构建产物就内联了一份界面快照：改了 src/client/*.js
 *   之后独立页（直接吃源码）立刻变、宿主里还是旧包，非要重构建加重载插件才动。
 *   界面的唯一来源因此是 src/client/ui.js：宿主侧动态 import 它，独立页静态 import 它，
 *   改完刷新页面两边一起变。这个包里剩下的只有宿主接缝（页签、桥、注册）。
 *
 * 构建：`pnpm --filter dsh-cove-task build:client`（tsdown → lib/client.iife.js）。
 * 本文件改完需要重载插件；视图改完只要刷新页面。
 */

import { createSidebarHalf, TAB_ID as COVE_TAB_ID } from './sidebar-tab.js'
import { installSessionBridge } from './sessionBridge.js'
import { createStateStore } from './stateStore.js'
import { ACTIVITY_PATH } from './stateStore.js'

/* 视图装配模块在插件自己的路由上（/tasks/src/<file>.js → src/client/<file>.js）。
   用变量接住地址：构建期不能把这个动态 import 当成静态依赖解析掉。 */
const UI_MODULE_PATH = '/dsh-cove-task/tasks/src/ui.js'

/**
 * 装配模块的绝对地址。
 *
 * 必须按 **document.baseURI** 解析，不能直接 import('/dsh-cove-task/...')：
 * 桌面外壳的页面 origin 是 dsh-app://app/，直接写路径会把「/dsh-cove-task」当成主机名
 * 解析成 dsh-app://dsh-cove-task/...（那条协议只服务 app 这个主机，必然 404）。
 * 相对 baseURI 解析得到 dsh-app://app/dsh-cove-task/...，和 /api/file 那类路由同一条路；
 * 而 Web 端（http://127.0.0.1:PORT/）解析结果不变。
 */
function uiModuleUrl() {
  try {
    const base = typeof document !== 'undefined' && document.baseURI ? document.baseURI : undefined
    if (base) return new URL(UI_MODULE_PATH, base).href
  } catch (error) {
    /* 落到下面的裸路径 */
  }
  return UI_MODULE_PATH
}

const OVERVIEW_KEY = 'cove-task-overview'
/* 面板在左侧栏显示的名字：插件改名 Cove Task 后跟随；面板内部的品牌标是「Cove」。 */
const OVERVIEW_LABEL = 'Cove Task'

/* 取可选服务：cordis 里访问未声明的服务会直接抛，两段分开 try。 */
function serviceOf(ctx, name) {
  if (!ctx) return undefined
  try {
    if (ctx[name]) return ctx[name]
  } catch (error) {
    /* 没有 inject 权限，走 ctx.get */
  }
  try {
    return typeof ctx.get === 'function' ? ctx.get(name) : undefined
  } catch (error) {
    return undefined
  }
}

/* 总览图标：三个节点连成一条链（关系图的抽象），与页签纸飞机区分。宿主会给 {size, active}。 */
function overviewIcon(h, props) {
  const size = props && typeof props.size === 'number' ? props.size : 16
  return h('svg', {
    width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.4,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
    style: { display: 'block', opacity: props && props.active === false ? 0.75 : 1 },
  },
    h('path', { d: 'M3.5 12.5 8 8l4.5-4.5' }),
    h('circle', { cx: 3.4, cy: 12.6, r: 1.7 }),
    h('circle', { cx: 8, cy: 8, r: 1.7 }),
    h('circle', { cx: 12.6, cy: 3.4, r: 1.7 }))
}

/* 视图偏好（选中项、折叠）只落本地，且必须走 store，方便测试替换。 */
function createStore() {
  const prefix = 'fo:'
  return {
    get(key, fallback) {
      try {
        const raw = window.localStorage.getItem(prefix + key)
        return raw == null ? fallback : JSON.parse(raw)
      } catch (error) {
        return fallback
      }
    },
    set(key, value) {
      try {
        window.localStorage.setItem(prefix + key, JSON.stringify(value))
      } catch (error) {
        /* 隐私模式等场景写不进去就算了，视图偏好不值得报错 */
      }
    },
  }
}

/**
 * 宿主能力位：面板是宿主页面里的 React 组件，拿不到 iframe 那套 postMessage，
 * 所以「打开会话」直接调宿主的 uiWorkspace 服务。ctx 只有在 apply 时才有，
 * 因此用一个**晚绑定**的 holder：装配时先把它交给面板，apply 时再填实现。
 */
/**
 * 让宿主把一条会话加载回来（DSH 重启后所有 agent 都关了，只切视图不会加载）。
 * client 半体走插件恢复路由；旧宿主缺路由时仍允许直接跳转。
 */
function resumeHostSession(sessionId) {
  try {
    if (typeof fetch !== 'function' || !sessionId) return Promise.resolve(null)
    const base = typeof document !== 'undefined' && document.baseURI
      ? document.baseURI
      : (typeof location !== 'undefined' ? String(location.href) : '')
    if (!base) return Promise.resolve(null)
    const url = new URL('/dsh-cove-task/api/sessions/resume', base).href
    return fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    }).then((response) => (response && response.status !== 404 ? response.json() : null)).catch(() => null)
  } catch (error) {
    return Promise.resolve(null)
  }
}

/**
 * 人在看哪条会话 → 把它的未读清掉。
 *
 * 面板只在它自己可见时清；人在主区看会话、右侧栏没开时，绿点就一直挂着。
 * 这里跟着宿主当前选中的会话每 3 秒问一次（宿主的 markSessionSeen 幂等，
 * 没新轮次就直接跳过，不写盘）。
 */
function installSeenWatcher(ctx) {
  let ui = null
  try { ui = serviceOf(ctx, 'uiWorkspace') } catch (error) { ui = null }
  if (!ui || !ui.selection || typeof ui.selection.getSnapshot !== 'function') return null
  let timer = 0
  const mark = (sessionId) => {
    try {
      const base = typeof document !== 'undefined' && document.baseURI
        ? document.baseURI
        : (typeof location !== 'undefined' ? String(location.href) : '')
      if (!base || typeof fetch !== 'function') return
      const url = new URL('/dsh-cove-task/api/sessions/seen', base).href
      void fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      }).catch(() => undefined)
    } catch (error) { /* 清不掉就下次再清 */ }
  }
  const tick = () => {
    try {
      if (typeof document !== 'undefined' && document.hidden) return
      const snap = ui.selection.getSnapshot()
      const sid = snap && typeof snap.sessionId === 'string' ? snap.sessionId : ''
      if (sid) mark(sid)
    } catch (error) { /* 读不到选中会话就跳过这一轮 */ }
  }
  timer = setInterval(tick, 3000)
  if (typeof timer === 'object' && timer && typeof timer.unref === 'function') timer.unref()
  tick()
  return () => { if (timer) clearInterval(timer) }
}

function makeHostHolder() {
  return {
    /** 面板用它决定「打开会话」按钮是否可用；返回原因便于 tooltip。 */
    canOpenSession() {
      const ui = serviceOf(this.__ctx, 'uiWorkspace')
      if (!ui) return { ok: false, reason: '当前宿主没有 uiWorkspace 服务' }
      if (typeof ui.openSession !== 'function') return { ok: false, reason: '当前宿主不支持打开会话' }
      return { ok: true }
    },
    /* 流程 4：会话跳转后打开当前 Session 的 Cove Task 原生页签。 */
    __focusCardsTab() {
      const sidebar = serviceOf(this.__ctx, 'sidebarRight')
      if (!sidebar || typeof sidebar.openTab !== 'function') return
      sidebar.openTab(COVE_TAB_ID)
    },
    openFeishuTab() {
      const sidebar = serviceOf(this.__ctx, 'sidebarRight')
      if (!sidebar || typeof sidebar.openTab !== 'function') return false
      sidebar.openTab(COVE_TAB_ID)
      return true
    },
    /**
     * 打开某条会话。openSession 是「尽力而为」的：宿主解析不到时不一定抛错，
     * 所以切过去后读回宿主真正选中的会话核对一次，对不上就把真相告诉调用方。
     * 返回 Promise<{ok, reason}>。
     */
    async openSession(sessionId, expectedTitle) {
      const ui = serviceOf(this.__ctx, 'uiWorkspace')
      if (!ui || typeof ui.openSession !== 'function') {
        return { ok: false, reason: '当前宿主不支持打开会话' }
      }
      /* DSH 重启后 agent 全关了：先把它加载回来，再切视图 —— 否则点卡片进去是一条空会话。
         旧宿主无此路由时返回 null，兼容原行为；明确恢复失败则停止跳转并把原因反馈。 */
      const resumed = await resumeHostSession(sessionId)
      if (resumed && resumed.ok === false) {
        return { ok: false, reason: resumed.error || '恢复会话失败' }
      }
      try {
        ui.openSession(sessionId)
        /* ① 跳会话的同时把右侧栏切回「Cove Task」卡片面板：
          主区被会话占掉之后，用户要看的仍是这张卡对应的任务列表，而不是别的页签。 */
        this.__focusCardsTab()
      } catch (error) {
        return { ok: false, reason: (error && error.message) || '打开会话失败' }
      }
      return new Promise((resolve) => {
        const settle = typeof setTimeout === 'function' ? setTimeout : null
        const check = () => {
          let actual = ''
          try {
            const snap = ui.selection && typeof ui.selection.getSnapshot === 'function' ? ui.selection.getSnapshot() : null
            if (snap && typeof snap.sessionId === 'string') actual = snap.sessionId
          } catch (error) {
            actual = ''
          }
          if (actual) {
            if (actual === sessionId) {
              /* 切过去之后再把右侧栏亮一次 Cove Task：新会话的页签只是登记、不会自动显示
                 （用户口径 2026-12-05：跳新会话要停在 Cove Task）。 */
              this.openFeishuTab(sessionId)
              resolve({ ok: true })
            } else {
              resolve({ ok: false, reason: `宿主切到了 ${actual}，不是这条会话` })
            }
            return
          }
          /* 读不到 selection 时退回窗口标题（会话名默认 = 任务名）；无从判断就算成功。 */
          let docTitle = ''
          try {
            docTitle = document && document.title ? String(document.title) : ''
          } catch (error) {
            docTitle = ''
          }
          const snippet = String(expectedTitle || '').replace(/\s+/g, '').slice(0, 8)
          if (!snippet || !docTitle) {
            resolve({ ok: true })
            return
          }
          resolve(docTitle.replace(/\s+/g, '').includes(snippet) ? { ok: true } : { ok: false, reason: `窗口标题是「${docTitle.slice(0, 28)}」，对不上这张卡的任务名` })
        }
        if (settle) settle(check, 260)
        else check()
      })
    },
  }
}

/* 兼容 DSH 的「聚合脚本 + web-boot 单条 import」双载：同一个 bundle 可能执行两次，
   第二次注册同 id 会抛 duplicate factory。id 用带作用域的包名，并吞掉重复注册，
   避免整条 import 被判定失败（旧 id 还可能命中 0.25 的缓存工厂）。 */
try {
  window.__ModuleLoader__.load({
  id: '@kpeace/dsh-cove-task',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    let ReactDOM = null
    try {
      ReactDOM = require('react-dom')
    } catch (error) {
      /* 没有 react-dom 时 React Flow 退回旧画布，面板其余部分照常 */
    }

    const sidebar = createSidebarHalf({ React, h })
    const host = makeHostHolder()
    const store = createStore()
    const stateStore = createStateStore()
    sidebar.setStateStore(stateStore)

    /* 视图装配：第一次需要时取一次，之后复用；失败只记警告（面板显示空白而不是拖垮宿主）。 */
    const ui = {
      module: null,
      promise: null,
      load(doc) {
        if (this.promise) return this.promise
        const url = uiModuleUrl()
        let loading
        try {
          loading = import(url)
        } catch (error) {
          /* 动态 import 本身不可用（极老的宿主/受限 CSP）：当作加载失败，面板显示一行原因 */
          warn(error)
          return Promise.resolve(null)
        }
        this.promise = loading
          .then((module) => {
            this.module = module
            return module.createUi({ React, ReactDOM, h, store, host, stateStore, document: doc, standalone: false })
          })
          .then((created) => {
            this.created = created
            return created
          })
          .catch((error) => {
            this.promise = null
            warn(error)
            return null
          })
        return this.promise
      },
      get() {
        return this.created || null
      },
      dispose(doc) {
        const module = this.module
        this.module = null
        this.created = null
        this.promise = null
        try {
          if (module && typeof module.removeUiStyles === 'function') module.removeUiStyles(doc)
        } catch (error) {
          /* 宿主页面已经没了就算了 */
        }
      },
    }

    /* 懒视图：注册同步完成，渲染时才等装配。加载中渲染空；失败渲染一行原因
       （否则视图加载不到时用户只看到一块空白，分不清是慢还是坏）。 */
    function lazyView(loader, key) {
      return function CoveLazyView(props) {
        const state = React.useState(0)
        const tick = state[0]
        const setTick = state[1]
        const failure = React.useState(null)
        const error = failure[0]
        const setError = failure[1]
        React.useEffect(() => {
          if (loader.get()) return undefined
          let live = true
          loader.load(document).then((created) => {
            if (!live) return
            if (created) setTick((n) => n + 1)
            else setError('视图模块没加载起来：' + uiModuleUrl() + '（详见控制台）')
          })
          return () => { live = false }
        }, [tick])
        const created = loader.get()
        if (created && typeof created[key] === 'function') return h(created[key], props)
        if (!error) return null
        return h('div', {
          style: {
            margin: '24px',
            font: '13px/1.6 -apple-system, BlinkMacSystemFont, sans-serif',
            color: 'var(--dsw-alias-label-secondary, #61666b)',
          },
        }, `Cove Task 面板：${error}`)
      }
    }

    const LazyOverviewPanel = lazyView(ui, 'OverviewPanel')
    const LazyTaskCreateDock = lazyView(ui, 'TaskCreateDock')

    function installOverview(ctx) {
      host.__ctx = ctx
      host.stateStore = stateStore
      const uiWorkspace = serviceOf(ctx, 'uiWorkspace')
      const publishHostSnapshot = () => {
        try {
          const selected = uiWorkspace && uiWorkspace.selection && typeof uiWorkspace.selection.getSnapshot === 'function' ? uiWorkspace.selection.getSnapshot() : null
          stateStore.update({ host: { sessionId: selected && typeof selected.sessionId === 'string' ? selected.sessionId : '', workspace: selected && selected.workspace ? { id: selected.workspace.id || '', path: selected.workspace.path || '' } : stateStore.getSnapshot().host.workspace } })
        } catch (error) {
          /* Hosted session selection is optional in older Web profiles. */
        }
      }
      publishHostSnapshot()
      const stopHostState = uiWorkspace && uiWorkspace.selection && typeof uiWorkspace.selection.subscribe === 'function' ? uiWorkspace.selection.subscribe(publishHostSnapshot) : null
      const slots = serviceOf(ctx, 'slots')
      if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') {
        if (typeof stopHostState === 'function') stopHostState()
        return false
      }
      /* 视图装配提前开跑：面板一般在用户点开之前就绪（失败也只是面板空着）。 */
      void ui.load(document)
      /* 独立页 → DSH 的切会话通道：连接本身不依赖 uiWorkspace 是否已挂载（客户端插件加载顺序不定），
         事件到达时 host.openSession 会现查服务；SSE 断开由 EventSource 自己重连。 */
      const disposeSessionBridge = installSessionBridge({
        openSession: (sessionId, title) => host.openSession(sessionId, title),
      })
      /* 正在看的那条会话要清未读：主区看会话时右侧栏可能根本没开。 */
      const disposeSeenWatcher = installSeenWatcher(ctx)
      let activitySource = null
      try {
        if (typeof EventSource === 'function') {
          activitySource = new EventSource(new URL(ACTIVITY_PATH, document.baseURI).href)
          activitySource.addEventListener('activity', (event) => {
            try {
              const packet = JSON.parse(event.data)
              const sessions = {}
              for (const item of Array.isArray(packet.sessions) ? packet.sessions : []) if (item && typeof item.id === 'string') sessions[item.id] = { alive: item.alive === true, phase: item.phase || 'idle', turn: Number(item.turn) || 0, unread: item.unread === true }
              stateStore.update({ sessions })
            } catch (error) { /* the next complete activity snapshot repairs state */ }
          })
        }
      } catch (error) { activitySource = null }
      const disposers = [
        slots.inject('main', () => slots.register({ name: 'main', key: OVERVIEW_KEY }, LazyOverviewPanel)),
      ]
      /* 会话 composer 上方的任务创建条是增量入口：旧宿主没有这个槽时只丢它，不连累总览。 */
      try {
        disposers.push(slots.inject('conversation.input.dock', () => slots.register(
          { name: 'conversation.input.dock', id: 'cove-task-create', order: 40 },
          LazyTaskCreateDock,
        )))
      } catch (error) {
        warn(error)
      }
      if (ctx.effect) {
        ctx.effect(() => () => {
          for (const dispose of disposers) if (typeof dispose === 'function') dispose()
          if (typeof disposeSessionBridge === 'function') disposeSessionBridge()
          if (typeof disposeSeenWatcher === 'function') disposeSeenWatcher()
          if (activitySource) activitySource.close()
          if (typeof stopHostState === 'function') stopHostState()
          sidebar.setStateStore(null)
          ui.dispose(document)
        })
      }
      return true
    }

    function apply(ctx) {
      try {
        sidebar.apply(ctx)
      } catch (error) {
        warn(error)
      }
      try {
        installOverview(ctx)
      } catch (error) {
        /* 总览是增量入口：注册失败不能连右侧栏页签一起丢掉 */
        warn(error)
      }
    }

    function warn(error) {
      try {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[dsh-cove-task] 客户端半体初始化失败，已忽略（不影响宿主启动）：', error)
        }
      } catch (ignored) {
        /* 连 console 都没有就只能静默 */
      }
    }

    return { name: '@kpeace/dsh-cove-task', inject: ['slots', 'sidebarRightTabs', 'sidebarRight', 'uiWorkspace'], apply }
  },
  })
} catch (error) {
  if (!/duplicate factory/i.test(String((error && error.message) || error))) throw error
}
