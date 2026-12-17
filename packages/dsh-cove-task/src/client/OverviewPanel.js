/**
 * 总览页容器 —— 工厂组件，模块顶层不 import react。
 *
 * 职责（也是它唯一的「副作用面」）：
 * - 通过**注入的 api** 取快照（api.overview / api.revision / api.groupAction），自己不做 fetch、
 *   不碰 localStorage（走注入的 store）、不写 document.body、不做 DOM 查询；
 * - 持有纯视图状态：当前 scope、目录折叠、展开的详情、右键菜单、拖拽高亮、就地重命名/新建；
 * - 按 revision 变化轮询刷新（间隔下限 15s，宿主侧是瘦快照）；
 * - 把树 / 图 / 详情三个子组件按同一份 {React, h, model} 实例化并接线（卡片区已删：
 *   图上的节点就是任务列表，再列一遍只是重复）。
 *
 * 兼容两套注入命名（lead 早期冻结名与最终名都吃）：
 *   api.overview | api.loadOverview；api.groupAction | api.saveGroups；api.revision() → 值或 {revision}
 *   store.get(key, fallback) / store.set(key, value)，本组件只写 'selection' / 'collapsed' / 'keyword' /
 *   'feature' / 'scope' / 'rail' / 'nodePos'（最后一个是画布上拖动过的节点位置）
 *   宿主能力位 deps.host：canOpenSession() → {ok,reason}、openSession(id, title) → Promise<{ok,reason}>
 *
 * props（都可选）：api、store、host、pollMs、title、subtitle、api 覆写。
 * deps.standalone：本面板是否就是独立海湾页（已经在浏览器里）。为 true 时左下角
 * 不再渲染「在浏览器打开」——那个按钮的用途就是把面板送到浏览器，独立页里点它只会再开一个自己。
 */

import * as modelModule from '../overview/model.js'
import * as layoutModule from '../overview/layout.js'
import { coveMark } from './coveLogo.js'
import { createDetailPanel } from './DetailPanel.js'
import { createFeatures, featureById } from './features.js'
import { createOrganizeDrawer } from './OrganizeDrawer.js'
import { renderIcon, searchIcons, suggestIcons, iconLabel, emojiGroups, searchEmojiGroups, ICON_COLORS, normalizeIcon, ICON_IDS } from './projectIcons.js'
import { BUILD_LABEL } from './buildInfo.js'
import { hostIsDark, surfaceIsDark, watchHostTheme } from './hostTheme.js'
import { openPanelInBrowser } from './browserOpen.js'
import { subscribeSharedChanges } from './changeSync.js'
import { useStateSnapshot } from './stateStore.js'

const MIN_POLL_MS = 3000 // 侧栏「变了才刷」轮询下限：15s → 3s（瘦快照，代价可忽略）
/* 侧栏可拖范围：太窄放不下「运行/洞察/关系」三个字，太宽会把正文挤没 */
const RAIL_MIN = 160
const RAIL_MAX = 420
const DEFAULT_POLL_MS = 6000 // 30s → 6s

const asArray = (value) => (Array.isArray(value) ? value : [])

/* 配置抽屉里装的是同一条面板路由的嵌入模式（?embed=config）：
   它复用右侧栏面板的准备/认证 + 配置区，不再维护第二套认证表单。
   明暗由 hostTheme 判（看宿主令牌，不看类名）—— iframe 是独立文档，拿不到宿主令牌，
   所以首帧用 URL 参数带过去，之后宿主换主题再 postMessage 推。 */
function configFrameSrc(anchor) {
  /* anchor = 面板根节点：以它自己画出来的底色为准，读不到才退回 body 上的令牌。 */
  const fromSurface = surfaceIsDark(anchor)
  const dark = fromSurface === null ? hostIsDark() : fromSurface
  return '/dsh-cove-task/panel?embed=config&theme=' + (dark ? 'dark' : 'light')
}

function adaptApi(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const fn = (name) => (typeof source[name] === 'function' ? (...args) => source[name](...args) : null)
  return {
    overview: typeof source.overview === 'function'
      ? () => source.overview()
      : (typeof source.loadOverview === 'function' ? () => source.loadOverview() : null),
    revision: typeof source.revision === 'function' ? () => source.revision() : null,
    groupAction: typeof source.groupAction === 'function'
      ? (body) => source.groupAction(body)
      : (typeof source.saveGroups === 'function' ? (body) => source.saveGroups(body) : null),
    /* 一键整理（task-16）：旧宿主没有这四个方法时是 null —— 按钮不渲染，而不是点了报错。 */
    organize: fn('organize'),
    organizeView: fn('organizeView'),
    organizeAccept: fn('organizeAccept'),
    organizeReject: fn('organizeReject'),
    organizeUndo: fn('organizeUndo'),
    /* 会话已查看：开完会话把未读水位抬到这一轮（旧宿主没有就跳过，不影响跳转）。 */
    markSessionSeen: fn('markSessionSeen'),
    /* 关系写回（手动连边 / 断开、建议「同步到飞书」重试）：旧宿主没有就退化成 null。 */
    relationWrite: fn('relationWrite'),
    /* OKR 的 O/KR：能力位保留给**显式动作**；建议流程不再自动调用它。 */
    okrAuto: fn('okrAuto'),
    taskStatus: fn('taskStatus'),
    taskPriority: fn('taskPriority'),
    taskStartTime: fn('taskStartTime'),
    taskEta: fn('taskEta'),
    taskSchedule: fn('taskSchedule'),
    workspaceBind: fn('workspaceBind'),
    okrApply: fn('okrApply'),
    okrCreate: fn('okrCreate'),
    okrUpdate: fn('okrUpdate'),
    /* 历史指标（task-21）：洞察页要「更全面」时用它取 /api/insight/stats；
       旧宿主没有这个方法就是 null —— 洞察页自己降级成「只有快照口径」，不报错。 */
    insightStats: fn('insightStats'),
    /* AI 诊断（洞察页顶部）：读上次结果 / 触发后台诊断 / 轮询 / 把一条结论写回评论。
       漏一项就等于页面看不到对应按钮（白名单不做兜底探测）。 */
    insight: fn('insight'),
    insightDiagnose: fn('insightDiagnose'),
    insightAi: fn('insightAi'),
    insightExport: fn('insightExport'),
    saveInsightSettings: fn('saveInsightSettings'),
    /* 项目图标（纯本地展示）：旧宿主没有就退化成 null，气泡回退到任务编号 */
    setWorkspaceLogo: fn('setWorkspaceLogo'),
    /* 系统健康（运行页的「系统健康」卡）：featureCtx.api 传的是**这个白名单对象**，
       漏一项就等于功能页看不到宿主方法。v0.22.0 就漏了 health —— 卡片永远停在「读取中…」。
       加方法时务必同时加到这里（功能页自己不做兜底探测）。 */
    health: fn('health'),
    /* 任务来源（本地/飞书）与本地任务：旧宿主没有这些方法时是 null，入口只提示不报错。 */
    setTaskMode: fn('setTaskMode'),
    createTask: fn('createTask'),
    deleteTask: fn('deleteTask'),
    linkTaskToFeishu: fn('linkTaskToFeishu'),
  }
}

/** revision 是不透明值（宿主的 sha256 前 16 位）：只用来比「变没变」，不参与算术。 */
function revisionOf(value) {
  if (value == null) return null
  if (typeof value === 'object') return value.revision == null ? null : value.revision
  return value
}

function unwrap(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('宿主没有返回总览快照')
  if (payload.ok === false) throw new Error(String(payload.error || '读取总览快照失败'))
  return payload
}

function readStore(store, key) {
  if (!store || typeof store.get !== 'function') return null
  try { return store.get(key, null) } catch (error) { return null }
}

function writeStore(store, key, value) {
  if (!store || typeof store.set !== 'function') return
  try { store.set(key, value) } catch (error) { /* 隐私模式/超限：忽略 */ }
}

function clockOf(now) {
  const value = Number(now)
  if (!isFinite(value) || value <= 0) return ''
  try { return new Date(value).toLocaleTimeString() } catch (error) { return '' }
}

/**
 * 宿主能力位：`host.canOpenSession() → {ok, reason}`（lead 在 client.js 注入）。
 * 可能整个缺失、返回形状不对、或直接抛 —— 一律折成 `{ok:false, reason}`，
 * 绝不让 undefined 漏到节点上（那样按钮会「看着能点、点了没反应」）。
 */
function hostCapability(host) {
  const fallback = { ok: false, reason: '当前宿主不支持打开会话' }
  if (!host || typeof host.canOpenSession !== 'function') return fallback
  try {
    const res = host.canOpenSession()
    if (!res || typeof res !== 'object') return fallback
    const ok = res.ok === true
    return { ok, reason: String(res.reason || (ok ? '' : '当前宿主不支持打开会话')) }
  } catch (error) {
    return { ok: false, reason: String((error && error.message) || fallback.reason) }
  }
}

/** 本地拖动位置（store 键 nodePos）：形状坏掉就整块丢掉，别让坏数据把画布画歪。 */
function readNodePos(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out = {}
  Object.keys(value).forEach((graphKey) => {
    const bag = value[graphKey]
    if (!bag || typeof bag !== 'object' || Array.isArray(bag)) return
    const clean = {}
    Object.keys(bag).forEach((id) => {
      const pos = bag[id]
      if (!pos || typeof pos !== 'object') return
      const x = Number(pos.x)
      const y = Number(pos.y)
      if (!isFinite(x) || !isFinite(y)) return
      clean[id] = { x, y }
    })
    if (Object.keys(clean).length) out[graphKey] = clean
  })
  return out
}

/* ---------------- 右键菜单（纯展示，动作由 runMenu 决定） ----------------
 * 键盘口径与宿主菜单一致：↑↓ 在当前层移动、→ 进子菜单、← 退回主层、Enter 执行、Esc 关闭；
 * 鼠标悬停即切换当前项。两层各有自己的游标，子菜单项同样可达。
 */
function Menu(props) {
  const { React, h, menu, onRun, onClose } = props
  const { useEffect, useRef, useState } = React
  const [cursor, setCursor] = useState(-1)
  const [subCursor, setSubCursor] = useState(-1)
  const [subOpen, setSubOpen] = useState(false)
  const rootRef = useRef(null)
  const subRef = useRef(null)
  const items = asArray(menu.items)

  useEffect(() => {
    const onDown = (event) => {
      const root = rootRef.current
      const subRoot = subRef.current
      const inside = (root && typeof root.contains === 'function' && root.contains(event.target))
        || (subRoot && typeof subRoot.contains === 'function' && subRoot.contains(event.target))
      if (!inside) onClose()
    }
    const onKey = (event) => { if (event.key === 'Escape') { event.preventDefault(); onClose() } }
    const onMove = () => onClose()
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('mousedown', onDown, true)
      document.addEventListener('keydown', onKey, true)
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('resize', onMove)
      window.addEventListener('scroll', onMove, true)
    }
    return () => {
      if (typeof document !== 'undefined' && document.removeEventListener) {
        document.removeEventListener('mousedown', onDown, true)
        document.removeEventListener('keydown', onKey, true)
      }
      if (typeof window !== 'undefined' && window.removeEventListener) {
        window.removeEventListener('resize', onMove)
        window.removeEventListener('scroll', onMove, true)
      }
    }
  }, [onClose])

  const parent = cursor >= 0 ? items[cursor] : null
  const subItems = parent && Array.isArray(parent.submenu) ? parent.submenu : []
  const level = subOpen && subItems.length ? subItems : items
  const active = subOpen && subItems.length ? subCursor : cursor
  const isRunnable = (item) => !!item && item.kind !== 'separator' && item.disabled !== true

  const setActive = (next) => { if (subOpen && subItems.length) setSubCursor(next); else setCursor(next) }
  const step = (delta) => {
    let next = active
    for (let i = 0; i < level.length; i += 1) {
      next = (next + delta + level.length) % level.length
      if (isRunnable(level[next])) break
    }
    setActive(next)
  }
  const enterSub = () => {
    if (!subItems.length) return
    let index = subItems.findIndex(isRunnable)
    if (index < 0) index = 0
    setSubCursor(index)
    setSubOpen(true)
  }

  const maxX = typeof window !== 'undefined' && window.innerWidth ? Math.max(8, window.innerWidth - 220) : menu.x
  const maxY = typeof window !== 'undefined' && window.innerHeight ? Math.max(8, window.innerHeight - 40 - items.length * 26) : menu.y
  const left = Math.min(Math.max(8, menu.x), maxX)
  const top = Math.min(Math.max(8, menu.y), Math.max(8, maxY))

  const renderItems = (list, levelIndex) => list.map((item, index) => {
    if (item.kind === 'separator') return h('div', { key: `sep:${levelIndex}:${index}`, className: 'fo-menu-sep' })
    const hasSub = Array.isArray(item.submenu) && item.submenu.length > 0
    const isActive = levelIndex === 0
      ? (!subOpen || !subItems.length) && cursor === index
      : subOpen && subCursor === index
    return h('button', {
      key: `${levelIndex}:${item.id || index}`,
      type: 'button',
      className: 'fo-menu-item',
      disabled: item.disabled === true,
      'data-id': item.id || '',
      'data-danger': item.danger === true ? '1' : '0',
      'data-open': isActive ? '1' : '0',
      onMouseEnter: () => {
        if (levelIndex === 0) { setCursor(index); setSubOpen(hasSub) } else setSubCursor(index)
      },
      onClick: () => {
        if (hasSub) { setCursor(index); enterSub(); return }
        onRun(item, menu.row)
      },
    },
      h('span', { className: 'fo-menu-check' }, item.checked === true ? '✓' : ''),
      h('span', null, item.label),
      hasSub ? h('span', { className: 'fo-menu-more' }, '▸') : null,
    )
  })

  return h('div', {
    ref: rootRef,
    className: 'fo-menu',
    role: 'menu',
    style: { left, top },
    onKeyDown: (event) => {
      if (event.key === 'ArrowDown') { event.preventDefault(); step(1) }
      else if (event.key === 'ArrowUp') { event.preventDefault(); step(-1) }
      else if (event.key === 'ArrowRight') { event.preventDefault(); enterSub() }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); setSubOpen(false) }
      else if (event.key === 'Escape') { event.preventDefault(); onClose() }
      else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        const item = active >= 0 ? level[active] : null
        if (!isRunnable(item)) return
        if (Array.isArray(item.submenu) && item.submenu.length && !subOpen) { setCursor(items.indexOf(item)); enterSub(); return }
        onRun(item, menu.row)
      }
    },
  },
    renderItems(items, 0),
    subOpen && subItems.length
      ? h('div', {
        ref: subRef,
        className: 'fo-menu fo-menu-sub',
        role: 'menu',
        style: {
          left: Math.min(left + 190, typeof window !== 'undefined' && window.innerWidth ? window.innerWidth - 200 : left + 190),
          top: Math.min(Math.max(8, top + Math.max(0, cursor) * 26 + 4), typeof window !== 'undefined' && window.innerHeight ? Math.max(8, window.innerHeight - 140) : top),
        },
      }, renderItems(subItems, 1))
      : null,
  )
}

export function createOverviewPanel(deps) {
  const { React, h } = deps || {}
  const model = (deps && deps.model) || modelModule
  const layout = (deps && deps.layout) || layoutModule
  const api = adaptApi(deps && deps.api)
  const store = (deps && deps.store) || null
  /* 宿主能力位（openSession / canOpenSession）：由 lead 在 client.js 注入，本组件只依赖接口本身。 */
  const host = (deps && deps.host) || null
  const stateStore = (deps && deps.stateStore) || null
  /* 独立海湾页（tasksBoot.js）已经在浏览器里：左下角「打开页面」没有意义，直接不渲染。 */
  const standalone = deps && deps.standalone === true
  const pollMs = Math.max(MIN_POLL_MS, Number(deps && deps.pollMs) || DEFAULT_POLL_MS)

  const DetailPanel = createDetailPanel({ React, h, model })
  const OrganizeDrawer = createOrganizeDrawer({ React, h, model })
  /* 功能注册表：rail 导航项、正文渲染、activeFeature 全从它派生。
     `features` 允许注入（测试用它加一个假功能验证「注册表驱动」与切换）。 */
  const features = Array.isArray(deps && deps.features) && deps.features.length
    ? deps.features
    : createFeatures({ React, h, model, layout, api, store, stateStore, ReactFlow: deps && deps.ReactFlow })

  const { useCallback, useEffect, useMemo, useRef, useState } = React
  /* 「接受建议后临时展开已完成」的时长；测试注入小值，线上 3 秒。 */
  const REVEAL_MS = Number(deps && deps.revealMs) > 0 ? Number(deps.revealMs) : 3000

  return function OverviewPanel(props) {
    const options = props || {}
    /* 只有「看起来确实像 api」的 props 覆写才生效：槽位渲染时塞进来的其它 props 不能顶掉注入的接口。 */
    const override = options.api && typeof options.api === 'object'
      && (typeof options.api.overview === 'function' || typeof options.api.loadOverview === 'function')
      ? adaptApi(options.api)
      : null
    const apiRef = useRef(override || api)
    const alive = useRef(true)

    const overviewSelector = useCallback((snapshot) => snapshot.overview, [])
    const sharedOverview = stateStore ? useStateSnapshot(React, stateStore, overviewSelector) : null
    const [standaloneState, setStandaloneState] = useState({ status: 'loading', error: '', data: null })
    const state = stateStore ? sharedOverview : standaloneState
    const setState = stateStore ? (update) => {
      const current = stateStore.getSnapshot().overview
      stateStore.updateOverview(typeof update === 'function' ? update(current) : update)
    } : setStandaloneState
    const selectionSelector = useCallback((snapshot) => snapshot.selection, [])
    const sharedState = stateStore ? useStateSnapshot(React, stateStore, selectionSelector) : null
    /* 流程 1：任务选中态只认共享 Store；本组件所有点击/跳转都从这里发布，避免局部 focusedId 与右侧面板脱节。 */
    const selectSharedTask = useCallback((taskId, filterViewId = '', sessionId = '') => {
      if (!stateStore) return
      const scopeSessionId = model.str(sessionId) || stateStore.getSnapshot().host.sessionId
      stateStore.update({ selection: { sessionId: scopeSessionId, taskId: model.str(taskId), filterViewId: model.str(filterViewId) } })
    }, [stateStore])
    const [scope, setScope] = useState(() => model.normScope(readStore(store, 'selection')))
    const [activeFeatureId, setActiveFeatureId] = useState(() => {
      /* ① 记住的页签可能是窄屏才有的「建议/配置」：宽屏打开时退回默认页 */
      const savedFeature = model.str(readStore(store, 'feature'))
      const usable = savedFeature === 'suggest' || savedFeature === 'config' ? '' : savedFeature
      const hit = featureById(features, usable)
      return hit ? hit.id : ''
    })

    /* rail 两级菜单：有二级菜单的一级项只是分组，展开态落 store 键 nav（如 { graph: true }）；
       当前页打开时默认展开，否则默认收起（点一级项只展开，不切页面）。 */
    const [navOpen, setNavOpen] = useState(() => {
      const saved = readStore(store, 'nav')
      return model.isObj(saved) ? saved : {}
    })
    const [railOpen, setRailOpen] = useState(() => readStore(store, 'rail') !== false)
    /* 拖动侧栏右边缘调宽度：从当前实测宽度起算，clamp 到 [RAIL_MIN, RAIL_MAX]，松手即落 store */
    const beginRailResize = (event) => {
      if (!event || (event.button != null && event.button !== 0)) return
      const handle = event.currentTarget
      const aside = handle && handle.parentElement
      if (!aside) return
      event.preventDefault()
      /* 指针捕获：把手只有 6px，一拖出把手（甚至拖出 iframe）就丢 pointermove，必须显式捕获。 */
      if (handle && typeof handle.setPointerCapture === 'function' && event.pointerId != null) {
        try { handle.setPointerCapture(event.pointerId) } catch (error) { /* 指针已释放就算了 */ }
      }
      const startX = Number(event.clientX) || 0
      const startWidth = aside.getBoundingClientRect().width
      const move = (moveEvent) => {
        const next = Math.round(startWidth + (Number(moveEvent.clientX) || 0) - startX)
        setRailWidth(Math.max(RAIL_MIN, Math.min(RAIL_MAX, next)))
      }
      const finish = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', finish)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', finish)
    }
    const [collapsed, setCollapsed] = useState(() => {
      const value = readStore(store, 'collapsed')
      return model.isObj(value) ? value : {}
    })
    const [detailId, setDetailId] = useState('')
    /* 右侧只有一个 dock：详情/建议切换，避免两栏互相挤到下面或重叠。 */
    const [rightTab, setRightTab] = useState('detail')
    /* 画布聚焦：点节点/按 F 都会落到这里；点空白或 Esc 取消。纯前端瞬态，不进 store。 */
    const [focusedId, setFocusedId] = useState('')
    /* 本地拖动位置：{ 图 key: { 任务 id: {x,y} } }，落 store（键 nodePos），「复位布局」清图。 */
    const [nodePos, setNodePos] = useState(() => readNodePos(readStore(store, 'nodePos')))
    /* 宿主动作（打开会话）失败时的可读提示：role=status，绝不静默。 */
    const [hostNote, setHostNote] = useState('')
    /* 侧栏「打开任务页」的瞬时回执：只改按钮文字（用户口径：不要正文头提示）。
       opened / openFailed，1.8 秒后自动回到默认。独立页不渲染这个按钮，状态自然也不用。 */
    const [railAction, setRailAction] = useState('')
    const railTimer = useRef(null)
    /* 项目图标选择器：{ key, title } | null（纯本地展示配置，不写飞书） */
    const [logoPicker, setLogoPicker] = useState(null)
    /* 任务来源（本地/飞书）与「新建本地任务」：v0.26 起飞书是可选项。 */
    /* 顶栏「配置」：从右侧展开，装的是面板的嵌入配置（认证/同步规则/文档等）。 */
    const [configOpen, setConfigOpen] = useState(false)
    const [createOpen, setCreateOpen] = useState(false)
    const [createForm, setCreateForm] = useState({ title: '', priority: '', workspaceId: '' })
    const [modeBusy, setModeBusy] = useState(false)
    /* 配置抽屉里的 iframe 是独立文档：宿主换主题它看不见，只能由这里推给它。
       流程 ① 首帧靠 ?theme 参数 ② 加载完再推一次（参数被路由吃掉也不怕）
       ③ 宿主主题变化时推 ④ 关抽屉停监听。 */
    /* 面板根节点：配置抽屉的首帧主题按**面板自己画出来的底色**判，比读 body 令牌准。 */
    const rootRef = useRef(null)
    const configFrameRef = useRef(null)
    /* src 在「打开抽屉」那一刻定死：抽屉开着时改 src 会整页重载，把没保存的表单冲掉。
       之后宿主换主题只走 postMessage 热切，不动地址。 */
    const configSrcRef = useRef('')
    /* ① 配置与建议互斥：同一时间只开一个，否则两个浮层叠在一起 */
    const openConfig = useCallback(() => {
      configSrcRef.current = configFrameSrc(rootRef.current)
      setConfigOpen(true)
      setOrg((prev) => (prev.open ? { ...prev, open: false } : prev))
    }, [])
    useEffect(() => {
      if (!configOpen) return undefined
      /* 以**抽屉自己画出来的底色**为准，读不到才退回宿主令牌：
         用户实测过「抽屉是深色、iframe 里是浅色」—— body 上的令牌和眼睛看到的不总是一回事。 */
      const currentDark = () => {
        const frame = configFrameRef.current
        const surface = frame && frame.parentElement
        const fromSurface = surfaceIsDark(surface)
        return fromSurface === null ? hostIsDark() : fromSurface
      }
      const push = () => {
        const frame = configFrameRef.current
        const win = frame && frame.contentWindow
        if (!win || typeof win.postMessage !== 'function') return
        try {
          win.postMessage({ type: 'dsh-cove-task:theme', dark: currentDark() }, '*')
        } catch (error) { /* 推不过去就由面板自己兜底，不为一条消息把抽屉弄崩 */ }
      }
      const frame = configFrameRef.current
      if (frame && typeof frame.addEventListener === 'function') frame.addEventListener('load', push)
      push()
      const stop = watchHostTheme(() => push())
      return () => {
        if (frame && typeof frame.removeEventListener === 'function') frame.removeEventListener('load', push)
        stop()
      }
    }, [configOpen])
    /* 图标选择器的临时状态：搜索词 / 图标或 emoji 页 / 选中的颜色 */
    const [logoQuery, setLogoQuery] = useState('')
    const [logoTab, setLogoTab] = useState('icon')
    const [logoColor, setLogoColor] = useState('')
    /* 一键整理（task-16）：抽屉开关 + 最近一批建议 + 逐条失败原因。整块状态放一个对象里，
       因为「跑」是异步的，分开的 setState 会出现抽屉和 batch 短暂对不上的中间态。 */
    const [org, setOrg] = useState(() => {
      const saved = readStore(store, 'organize')
      /* 范围只由底部输入里的 @分类 决定：没选 = 全部任务。
         看板页看的是哪个范围，打开时自动 @ 它（分类 / 项目）；运行 / 洞察页看全局，默认全部任务。 */
      const pageScope = model.normScope(scope)
      return {
        open: model.isObj(saved) ? saved.open === true : false,
        batchId: model.isObj(saved) ? model.str(saved.batchId) : '',
        batch: null,
        groups: [],
        visible: 1,
        mention: activeFeatureId === 'graph' && pageScope.kind !== 'all'
          ? { kind: pageScope.kind, id: pageScope.id }
          : null,
        status: 'idle',
        /* running 的细分：organize=正在生成建议；accept=正在接受/拒绝/撤销。 */
        phase: '',
        error: '',
        failed: {},
        droppedOpen: false,
      }
    })
    /** @ 里的分类 / 项目 = 建议范围；没选 = 全部任务。批次读写、生成、轮询都按这个范围走。 */
    const scopeOfMention = useCallback((mention) => {
      const m = mention && typeof mention === 'object' ? mention : null
      const kind = m && (m.kind === 'group' || m.kind === 'project') ? m.kind : ''
      const id = model.str(m && m.id)
      return kind && id ? { kind, id, members: [] } : { kind: 'all', id: '', members: [] }
    }, [])
    const mentionScope = useMemo(() => scopeOfMention(org.mention), [scopeOfMention, org.mention])
    const [keyword, setKeyword] = useState(() => model.str(readStore(store, 'keyword')))
    /* 全局搜索：cove 的做法是先一个 42px 图标按钮，点开才是输入框（⌘K 直接展开并聚焦） */
    const searchRef = useRef(null)
    const [searchOpen, setSearchOpen] = useState(false)
    /* 侧栏宽度可拖：0 = 用 CSS 默认（展开 192 / 窄面板 196）；拖过就记住，双击把手复位。 */
    const [railWidth, setRailWidth] = useState(() => {
      const saved = Math.round(Number(readStore(store, 'railWidth')))
      return saved >= RAIL_MIN && saved <= RAIL_MAX ? saved : 0
    })
    useEffect(() => { if (railWidth) writeStore(store, 'railWidth', railWidth) }, [railWidth])
    /* 侧栏计数口径：默认只数未完成（开关已不放在画布上，已完成改由每张图的「筛选 → 已完成」控制）。 */
    const [hideDone] = useState(() => readStore(store, 'hideDone') !== false)
    /* 「临时看一眼已完成」：接受整理建议后，命中的关系可能落在已完成任务上（默认不画）。
       这时只把**命中的具体几个节点**亮几秒让人确认关系真的写进去了，再自动收回。 */
    const [revealIds, setRevealIds] = useState([])
    const revealTimer = useRef(null)
    const revealDoneTemporarily = useCallback((ms = 3000) => {
      if (revealTimer.current) clearTimeout(revealTimer.current)
      revealTimer.current = setTimeout(() => { revealTimer.current = null; setRevealIds([]) }, ms)
    }, [])
    useEffect(() => () => { if (revealTimer.current) clearTimeout(revealTimer.current) }, [])
    /* 「在浏览器打开」的按钮文字回执：不弹正文提示，只在按钮上闪一下。 */
    const flashRailAction = useCallback((value) => {
      setRailAction(value)
      if (railTimer.current) clearTimeout(railTimer.current)
      railTimer.current = setTimeout(() => { railTimer.current = null; setRailAction('') }, 1800)
    }, [])
    useEffect(() => () => { if (railTimer.current) clearTimeout(railTimer.current) }, [])
    const [renamingId, setRenamingId] = useState('')
    const [creating, setCreating] = useState(false)
    const [creatingFor, setCreatingFor] = useState('')
    const [menu, setMenu] = useState(null)
    const [dragKey, setDragKey] = useState('')
    const [dropKey, setDropKey] = useState('')
    const [busy, setBusy] = useState(false)
    const revision = useRef(sharedOverview && sharedOverview.revision != null ? sharedOverview.revision : null)
    if (sharedOverview && sharedOverview.revision != null) revision.current = sharedOverview.revision
    /* 单调自增的请求序号：只让**最后一次** load 的回包落地。
       没有它就会有这个竞态：目录写操作改了 revision，而「写之前发出的那次 load」在写之后才返回，
       于是旧快照盖掉本地 patch（还顺手把 revision.current 拉回旧值，要等下一轮轮询才自愈）。 */
    const requestSeq = useRef(0)
    const sharedLoadTimer = useRef(null)

    const load = useCallback((silent, quietFailure = false) => {
      if (stateStore) {
        if (!apiRef.current.overview) {
          stateStore.updateOverview((prev) => ({ ...prev, status: prev.data ? 'ready' : 'error', error: '宿主接口不可用（缺少 api.overview）' }))
          return Promise.resolve(null)
        }
        return typeof deps.refreshOverview === 'function' ? deps.refreshOverview() : Promise.resolve(null)
      }
      clearTimeout(sharedLoadTimer.current)
      sharedLoadTimer.current = null
      const fn = apiRef.current.overview
      if (!fn) {
        setState((prev) => ({ ...prev, status: prev.data ? 'ready' : 'error', error: '宿主接口不可用（缺少 api.overview）' }))
        return undefined
      }
      const seq = requestSeq.current + 1
      requestSeq.current = seq
      if (!silent) setState((prev) => ({ ...prev, status: prev.data ? 'ready' : 'loading' }))
      return Promise.resolve()
        .then(() => fn())
        .then((payload) => {
          /* 过期回包：直接丢。既不改数据，也不改 revision.current。 */
          if (seq !== requestSeq.current) return null
          const data = unwrap(payload)
          revision.current = revisionOf(payload)
          if (stateStore && seq < stateStore.getSnapshot().overview.request) return null
          if (stateStore) stateStore.updateOverview((prev) => prev.request > seq ? prev : ({ status: 'ready', error: '', data, revision: revision.current, request: seq }))
          else if (alive.current) setState({ status: 'ready', error: '', data })
          return data
        })
        .catch((error) => {
          /* 过期的失败也别报：它描述的是已经被更新请求取代的那一次。 */
          if (seq !== requestSeq.current) return null
          const message = String((error && error.message) || error) || '读取总览快照失败'
          if (stateStore) stateStore.updateOverview((prev) => quietFailure && prev.data ? prev : ({ ...prev, status: prev.data ? 'ready' : 'error', error: message }))
          else if (alive.current) setState((prev) => quietFailure && prev.data ? prev : ({ status: prev.data ? 'ready' : 'error', error: message, data: prev.data }))
          return null
        })
    }, [stateStore])

    useEffect(() => {
      alive.current = true
      if (!stateStore) load(false)
      return () => { alive.current = false; requestSeq.current += 1 }
    }, [load, stateStore])

    useEffect(() => () => {
      clearTimeout(sharedLoadTimer.current)
      sharedLoadTimer.current = null
    }, [])

    /* 变了才刷：先问轻量 revision，值不同才重拉瘦快照。 */
    useEffect(() => {
      if (stateStore) return undefined
      const id = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return
        const ask = apiRef.current.revision
        if (!ask) { load(true); return }
        const seq = requestSeq.current
        Promise.resolve()
          .then(() => ask())
          .then((value) => {
            if (!alive.current || seq !== requestSeq.current) return
            const next = revisionOf(value)
            if (next == null) return
            /* 服务端 revision !== 本地 revision.current 才重拉；本地写成功后会由写路径立刻 load(true)
               把 revision.current 修正成写后的值，所以这里不会因为「自己刚写的」而白拉一次。 */
            if (revision.current !== next) load(true)
          })
          .catch(() => { /* 轮询失败不打扰用户，下一轮再来 */ })
      }, pollMs)
      return () => clearInterval(id)
    }, [load, pollMs, stateStore])

    /* 回到前台补一次：后台期间的变更不会等下一次轮询。 */
    useEffect(() => {
      if (stateStore || typeof document === 'undefined' || !document.addEventListener) return undefined
      const onVisible = () => { if (!document.hidden) load(true) }
      document.addEventListener('visibilitychange', onVisible)
      return () => document.removeEventListener('visibilitychange', onVisible)
    }, [load, stateStore])

    /* ── 任务来源（本地 / 飞书）：空态和顶栏徽标的三个动作 ──
       都走注入的 api；旧宿主没有这些方法时只给提示，不静默。 */
    const switchMode = useCallback((next) => {
      const fn = apiRef.current.setTaskMode
      if (typeof fn !== 'function') { setHostNote('当前宿主版本不支持切换任务来源，请升级插件'); return Promise.resolve(null) }
      setModeBusy(true)
      return Promise.resolve()
        .then(() => fn(next))
        .then((res) => {
          if (!res || res.ok !== true) throw new Error(model.str(res && res.error) || '切换任务来源失败')
          setConfigOpen(false)
          if (alive.current) setHostNote(next === 'local' ? '已切换到本地模式：新建任务只存在本机' : '已切换到飞书模式：后台正在体检与同步')
          return load(false)
        })
        .catch((error) => { if (alive.current) setHostNote(String((error && error.message) || error) || '切换任务来源失败') })
        .finally(() => { if (alive.current) setModeBusy(false) })
    }, [load])

    const submitCreate = useCallback(() => {
      const fn = apiRef.current.createTask
      if (typeof fn !== 'function') { setHostNote('当前宿主版本不支持新建本地任务，请升级插件'); return Promise.resolve(null) }
      const title = model.str(createForm.title).trim()
      if (!title) { setHostNote('任务名不能为空'); return Promise.resolve(null) }
      setBusy(true)
      return Promise.resolve()
        .then(() => fn({
          title,
          priority: model.str(createForm.priority),
          workspaceId: model.str(createForm.workspaceId),
        }))
        .then((res) => {
          if (!res || res.ok !== true) throw new Error(model.str(res && res.error) || '新建任务失败')
          setCreateOpen(false)
          setCreateForm({ title: '', priority: '', workspaceId: '' })
          if (alive.current) setHostNote('已新建本地任务')
          return load(false)
        })
        .catch((error) => { if (alive.current) setHostNote(String((error && error.message) || error) || '新建任务失败') })
        .finally(() => { if (alive.current) setBusy(false) })
    }, [createForm, load])

    /** 把本地任务链接到飞书：成功后本地 id 换成飞书 guid；失败只提示，不删本地任务。 */
    const linkToFeishu = useCallback((taskId) => {
      const fn = apiRef.current.linkTaskToFeishu
      if (typeof fn !== 'function') { setHostNote('当前宿主版本不支持链接到飞书，请升级插件'); return Promise.resolve(null) }
      setBusy(true)
      return Promise.resolve()
        .then(() => fn(taskId))
        .then((res) => {
          if (!res || res.ok !== true) throw new Error(model.str(res && res.error) || '链接到飞书失败')
          setDetailId(model.str(res.taskId) || '')
          if (alive.current) setHostNote(res.warning ? `已链接到飞书；${res.warning}` : '已链接到飞书：本地 id 已换成飞书任务 id')
          return load(false)
        })
        .catch((error) => { if (alive.current) setHostNote(String((error && error.message) || error) || '链接到飞书失败') })
        .finally(() => { if (alive.current) setBusy(false) })
    }, [load])

    /** 删除本地任务：二次确认；会话只解绑。飞书任务不给删（去飞书里删）。 */
    const deleteLocalTask = useCallback((taskId) => {
      const fn = apiRef.current.deleteTask
      if (typeof fn !== 'function') { setHostNote('当前宿主版本不支持删除本地任务，请升级插件'); return Promise.resolve(null) }
      let confirmed = true
      try {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
          confirmed = window.confirm('删除这条本地任务？会话不会被删除，只会解绑。')
        }
      } catch (error) {
        confirmed = true
      }
      if (!confirmed) return Promise.resolve(null)
      return Promise.resolve()
        .then(() => fn(taskId))
        .then((res) => {
          if (!res || res.ok !== true) throw new Error(model.str(res && res.error) || '删除失败')
          setDetailId('')
          setFocusedId('')
          if (alive.current) setHostNote('已删除本地任务')
          return load(false)
        })
        .catch((error) => { if (alive.current) setHostNote(String((error && error.message) || error) || '删除失败') })
    }, [load])

    /** 打开右侧栏「Cove Task」页签（授权/安装都在那里）。 */
    const openFeishuTab = useCallback(() => {
      let opened = false
      try {
        opened = host && typeof host.openFeishuTab === 'function' ? host.openFeishuTab() === true : false
      } catch (error) {
        opened = false
      }
      if (!opened) setHostNote('当前宿主不支持打开右侧栏页签，无法打开飞书授权页')
    }, [])

    /* 选中项与折叠状态是纯视图状态：交给注入的 store（组件不碰 localStorage）。 */
    useEffect(() => { writeStore(store, 'selection', scope) }, [scope])
    useEffect(() => {
      if (!stateStore || !sharedState) return undefined
      const snapshot = stateStore.getSnapshot()
      if (sharedState.sessionId && snapshot.host.sessionId && sharedState.sessionId !== snapshot.host.sessionId) return undefined
      if (sharedState.taskId) {
        setDetailId(sharedState.taskId)
        setFocusedId(sharedState.taskId)
      } else {
        setDetailId('')
        setFocusedId('')
      }
    }, [stateStore, sharedState])
    useEffect(() => { writeStore(store, 'collapsed', collapsed) }, [collapsed])
    useEffect(() => { writeStore(store, 'keyword', keyword) }, [keyword])
    useEffect(() => { writeStore(store, 'hideDone', hideDone) }, [hideDone])
    /* ① 「建议」「配置」是窄屏才有的整页：不写进记住的页签，免得宽屏重开后停在一个进不去的页 */
    useEffect(() => {
      if (activeFeatureId === 'suggest' || activeFeatureId === 'config') return
      writeStore(store, 'feature', activeFeatureId)
    }, [activeFeatureId])
    useEffect(() => { writeStore(store, 'nav', navOpen) }, [navOpen])
    useEffect(() => { writeStore(store, 'rail', railOpen) }, [railOpen])
    useEffect(() => { writeStore(store, 'nodePos', nodePos) }, [nodePos])
    useEffect(() => {
      writeStore(store, 'organize', { open: org.open, batchId: org.batchId })
    }, [org.open, org.batchId])

    /* ⌘K / Ctrl+K：聚焦全局搜索（Search 是 Header 的固定入口，快捷键只是加速） */
    useEffect(() => {
      if (typeof window === 'undefined') return undefined
      const onKeyDown = (event) => {
        if ((event.metaKey || event.ctrlKey) && String(event.key).toLowerCase() === 'k') {
          event.preventDefault()
          setSearchOpen(true)
          /* 输入框下一帧才渲染，等一拍再聚焦 */
          setTimeout(() => { if (searchRef.current && typeof searchRef.current.focus === 'function') searchRef.current.focus() }, 0)
        }
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [])

    useEffect(() => {
      if (!detailId || typeof document === 'undefined' || !document.addEventListener) return undefined
      const onKey = (event) => { if (event.key === 'Escape') { setDetailId(''); setFocusedId(''); selectSharedTask('') } }
      document.addEventListener('keydown', onKey)
      return () => document.removeEventListener('keydown', onKey)
    }, [detailId, selectSharedTask])

    const data = state.data
    const activitySelector = useCallback((snapshot) => snapshot.sessionActivity, [])
    const sessionActivity = stateStore ? useStateSnapshot(React, stateStore, activitySelector) : null
    /* 流程 3：卡片、画布、运行页共用这份实时状态；没有活动数据时读原任务快照。 */
    const tasks = useMemo(() => asArray(data && data.tasks).filter((task) => model.isObj(task) && model.str(task.id)).map((task) => {
      const session = task.sessionId && sessionActivity?.[task.sessionId]
      if (!session) return task
      const pending = session.alive ? (session.pending ?? task.sessionPending) : ''
      return { ...task, sessionAlive: session.alive, sessionPhase: session.phase, sessionTurn: session.turn,
        sessionUnread: task.status !== 'completed' && task.status !== 'done' && session.unread, sessionPending: pending, running: session.alive && !pending && session.phase === 'running' }
    }), [data, sessionActivity])
    /* 任务来源 + 连接状态：旧宿主没有 mode 时按「飞书且已连接」处理，保持旧空态文案。 */
    const mode = model.isObj(data && data.mode)
      ? {
        task: data.mode.task === 'local' ? 'local' : 'feishu',
        connected: data.mode.connected === true,
        authDetail: model.str(data.mode.authDetail),
      }
      : { task: 'feishu', connected: true, authDetail: '' }
    const priorityOptions = useMemo(() => {
      const rows = asArray(data && data.priorityOptions).map((item) => model.str(item)).filter(Boolean)
      return rows.length ? rows : ['P0', 'P1', 'P2', 'P3']
    }, [data])
    const relations = useMemo(() => asArray(data && data.relations), [data])
    const groups = useMemo(() => asArray(data && data.groups), [data])
    const workspaces = useMemo(() => asArray(data && data.workspaces), [data])
    /* 搜索：命中标题 / id / 编号 / 项目名，收窄的范围与树、图、卡片一致。
       过滤期间不把 workspaces 交给 buildTree/layoutScope —— 否则「0 个匹配的 项目」也会出现在树上。 */
    const keywordNeedle = model.collapse(keyword).toLowerCase()
    const visibleTasks = useMemo(() => {
      if (!keywordNeedle) return tasks
      return tasks.filter((task) => {
        const no = model.taskNo(task)
        const hay = `${model.collapse(task.title)} ${model.str(task.id)} ${model.collapse(task.workspaceTitle)} ${no > 0 ? `t${no} #${no} ${no}` : ''}`.toLowerCase()
        return hay.indexOf(keywordNeedle) >= 0
      })
    }, [tasks, keywordNeedle])
    const tasksById = useMemo(() => {
      const map = {}
      tasks.forEach((task) => { map[model.str(task.id)] = task })
      return map
    }, [tasks])
    const scopeWorkspaces = keywordNeedle ? [] : workspaces
    const tree = useMemo(() => model.buildTree(groups, visibleTasks, { collapsed, selection: scope, workspaces: scopeWorkspaces }), [groups, visibleTasks, collapsed, scope, scopeWorkspaces])

    /* 画布任务集：**已完成也一起交给布局**，由每个项目自己决定画不画。
       （之前是在这里就滤掉，导致「某个项目想看已完成」根本拿不到那些节点。） */
    const graphTasks = visibleTasks
    /* 哪些项目单独开了「显示已完成」（按图 key） */
    const [doneGraphs, setDoneGraphs] = useState({})
    const toggleGraphDone = useCallback((graph) => {
      const key = model.str(graph && graph.key)
      if (!key) return
      setDoneGraphs((prev) => ({ ...prev, [key]: prev[key] !== true }))
    }, [])
    /* 边两端都必须在画布上：否则每条指向已完成任务的边都会长出一个 ghost 节点，
       等于「隐藏了卡片但把线头留在原地」，比不隐藏更乱。 */
    /* 边也全给：GraphView 会按「两端节点是否画出来」再过滤一遍（每个项目各管各的） */
    const graphRelations = relations
    /* 结构由 layoutScope 准备（范围/节点/边/ghost/图例/卡片高度）。
       坐标**不在这里排**：GraphView 要先按每张图的筛选去掉不可见任务，再交给 relayoutGraph，
       否则被筛掉的节点会留下空位（网格里全是洞），这对「显示已完成」尤其明显。 */
    const drawing = useMemo(() => layout.layoutScope({ tasks: graphTasks, relations: graphRelations, groups, workspaces: scopeWorkspaces, scope }), [graphTasks, graphRelations, groups, scopeWorkspaces, scope, layout])
    /* 搜索时只留有节点的图：空目录不必在筛选态下占一屏 */
    const graphs = useMemo(() => {
      const list = asArray(drawing && drawing.graphs)
      /* 搜索时只留有节点的图。隐藏已完成**不**删空图：目录本身还在（重命名/删除入口在卡片上），
         一个「只剩已完成」的目录仍要看得见，只是没有节点。 */
      return keywordNeedle ? list.filter((graph) => asArray(graph.nodes).length > 0) : list
    }, [drawing, keywordNeedle])
    const scopedTasks = useMemo(() => model.scopeTasks(visibleTasks, scope, groups), [visibleTasks, scope, groups])

    /* 当前功能（rail 选中项）：Header 标题、搜索是否收窄数据、正文渲染都用它 */
    const activeFeature = featureById(features, activeFeatureId)
    /* 只有注册了 search:true 的功能（关系）才让搜索收窄页面数据；运行/洞察只弹浮层 */
    const filtersBySearch = Boolean(activeFeature && activeFeature.search === true)
    /* 运行/洞察页的搜索不走「过滤页面数据」，只在 Header 下弹结果（点一条直接开会话/详情） */
    const searchHits = useMemo(() => {
      const needle = model.collapse(keyword).toLowerCase()
      if (!needle || filtersBySearch) return []
      return tasks
        .filter((item) => model.collapse(`${model.str(item.title)} ${model.taskNo(item) || ''} ${model.str(item.workspaceTitle)}`).toLowerCase().includes(needle))
        .slice(0, 6)
    }, [keyword, filtersBySearch, tasks])
    const colorOf = useMemo(() => {
      const map = {}
      asArray(tree && tree.lanes).forEach((lane) => {
        asArray(lane.projects).forEach((project) => { map[project.key] = project.colorIndex })
      })
      return map
    }, [tree])

    /* scope 指向的目录/项目已经不在快照里（被删/改名）→ 退回「全部任务」，别停在空图上。 */
    useEffect(() => {
      if (state.status !== 'ready' || !data || scope.kind === 'all' || keywordNeedle) return
      const first = graphs[0]
      if (!first || first.kind === 'empty') setScope({ kind: 'all', id: '' })
    }, [state.status, data, scope, graphs, keywordNeedle])

    const runGroup = useCallback((body) => {
      const fn = apiRef.current.groupAction
      if (!fn) { setState((prev) => ({ ...prev, error: '宿主接口不可用（缺少目录写接口）' })); return Promise.resolve(null) }
      setBusy(true)
      return Promise.resolve()
        .then(() => fn(body))
        .then((res) => {
          if (!res || res.ok !== true) throw new Error(String((res && res.error) || '目录操作失败'))
          if (alive.current) {
            /* 先用返回的 groups 立刻反映到界面上（用户不该等一次网络往返才看到自己的操作）。 */
            const updateGroups = (prev) => {
              if (!prev.data) return { ...prev, error: '' }
              const next = Array.isArray(res.groups) ? res.groups : prev.data.groups
              return { ...prev, error: '', data: { ...prev.data, groups: next } }
            }
            if (stateStore) stateStore.updateOverview(updateGroups)
            else setState(updateGroups)
          }
          /* 写成功后立刻拉一次权威快照：既校正 revision.current（不再停留在写前值），
             也让「写之前发出的那次 load」因为请求序号更旧而被丢掉（见 load 里的 requestSeq）。 */
          if (alive.current) load(true)
          return res
        })
        .catch((error) => {
          const message = String((error && error.message) || error) || '目录操作失败'
          if (alive.current) setState((prev) => ({ ...prev, error: message }))
          return null
        })
        .then((res) => { if (alive.current) setBusy(false); return res })
    }, [load])

    const runMenu = useCallback((item, row) => {
      setMenu(null)
      if (!item || item.disabled === true || !row) return
      const id = String(item.id || '')
      if (id === 'refresh') { load(true); return }
      if (id === 'rename') { setRenamingId(row.id); return }
      if (id === 'new-group') { setCreatingFor(''); setCreating(true); return }
      if (id === 'move-new') { setCreatingFor(row.id); setCreating(true); return }
      if (id === 'focus') { setScope({ kind: 'project', id: row.id }); return }
      if (id === 'logo') {
        /* 目录和项目共用一张本地配置表：目录的 key 加 group: 前缀，避免和 workspace key 撞 */
        const isGroup = String(row.kind) === 'group'
        const key = isGroup ? 'group:' + String(row.id || '') : String(row.id || '')
        const current = isGroup
          ? (Array.isArray(groups) ? groups.find((group) => String(group.id || '') === String(row.id || '')) : null)
          : (Array.isArray(workspaces) ? workspaces.find((w) => String(w.key || '') === String(row.id || '')) : null)
        setLogoPicker({ key, title: String(row.label || row.id || '') })
        setLogoQuery('')
        setLogoTab('icon')
        setLogoColor(String((current && current.logoColor) || ''))
        return
      }
      if (id === 'delete') {
        runGroup({ action: 'delete', id: row.id }).then((res) => {
          if (res && scope.kind === 'group' && scope.id === row.id) setScope({ kind: 'all', id: '' })
        })
        return
      }
      if (id.indexOf('move:') === 0) {
        runGroup({ action: 'add', id: item.groupId, member: { key: row.id, label: row.label } })
        return
      }
      if (id === 'remove') {
        const owner = model.normalizeGroups(groups).find((def) => def.members.indexOf(row.id) >= 0)
        if (owner) runGroup({ action: 'remove', id: owner.id, key: row.id })
      }
    }, [groups, load, runGroup, scope])

    /** 选一个项目图标（空串 = 清除）；失败写 hostNote，成功重拉快照让气泡立刻换图标 */
    const applyLogo = useCallback((iconId, colorId) => {
      const picker = logoPicker
      if (!picker || !picker.key) return Promise.resolve(false)
      const fn = apiRef.current.setWorkspaceLogo
      if (!fn) { setHostNote('当前宿主不支持设置项目图标'); return Promise.resolve(false) }
      const color = colorId === undefined ? logoColor : colorId
      return Promise.resolve()
        .then(() => fn(picker.key, iconId || '', color || ''))
        .then((res) => {
          if (res && res.ok === true) { setLogoPicker(null); setLogoQuery(''); setLogoColor(''); load(true); return true }
          setHostNote((res && res.error) || '设置项目图标失败')
          return false
        })
        .catch((error) => { setHostNote(String((error && error.message) || error) || '设置项目图标失败'); return false })
    }, [load, logoPicker, logoColor])

    /* 点二级页（目录 / 项目）= 打开看板页并切到该范围。
       一级「看板」只负责展开/收起这棵二级树，不再自己开页面。 */
    const onSelectRow = useCallback((row) => {
      if (!row) return
      setActiveFeatureId('graph')
      setNavOpen((prev) => ({ ...prev, graph: true }))
      if (row.kind === 'project') {
        setScope({ kind: 'project', id: row.id })
        return
      }
      /* 点目录行 = 只切换范围（不展开）。展开/收起是行首图标的事，见 TreeNav 的 onToggle。 */
      setScope({ kind: 'group', id: row.id })
    }, [])

    /* 折叠键是三态的（true 收 / false 开 / 没记录 = 用模型默认）。
       目录默认是「收起」，所以第一次点图标必须是**展开** —— 直接取反会算成 true（还是收着）。 */
    const onToggleRow = useCallback((row) => {
      if (!row) return
      setCollapsed((prev) => {
        const current = prev[row.key]
        if (typeof current === 'boolean') return { ...prev, [row.key]: !current }
        return { ...prev, [row.key]: row.kind !== 'group' }
      })
    }, [])

    const onMenu = useCallback((row, at) => {
      if (!row) return
      const items = model.rowMenu(row, groups, scope)
      if (!items.length) return
      setMenu({ row, items, x: at && at.x ? at.x : 40, y: at && at.y ? at.y : 40 })
    }, [groups, scope])

    const onDrop = useCallback((projectKey, targetRow) => {
      setDragKey('')
      setDropKey('')
      const key = String(projectKey || '').replace(/^project:/, '')
      if (!key) return
      if (targetRow && targetRow.kind === 'group' && targetRow.ungrouped !== true) {
        if (targetRow.configured === false) return
        const row = tree && tree.byKey ? Object.values(tree.byKey).find((item) => item.kind === 'project' && item.id === key) : null
        runGroup({ action: 'add', id: targetRow.id, member: { key, label: row ? row.label : key } })
        return
      }
      const owner = model.normalizeGroups(groups).find((def) => def.members.indexOf(key) >= 0)
      if (owner) runGroup({ action: 'remove', id: owner.id, key })
    }, [groups, runGroup, tree])

    const onCreateCommit = useCallback((name) => {
      const pending = creatingFor
      setCreating(false)
      setCreatingFor('')
      const row = pending && tree && tree.byKey ? tree.byKey[`project:${pending}`] : null
      const body = { action: 'create', name }
      if (pending) {
        body.members = [pending]
        body.labels = row ? { [pending]: row.label } : {}
      }
      runGroup(body).then((res) => { if (res && res.group && res.group.id) setScope({ kind: 'group', id: res.group.id }) })
    }, [creatingFor, runGroup, tree])

    const onRenameCommit = useCallback((id, name) => {
      setRenamingId('')
      runGroup({ action: 'rename', id, name })
    }, [runGroup])

    const openTask = useCallback((id) => {
      const key = model.str(id)
      if (!key) return
      setDetailId(key)
      setRightTab('detail')
      /* 点节点 = 选中 + 聚焦（task-15）：其余节点随之降透明度。 */
      setFocusedId(key)
    }, [])

    const focusTask = useCallback((id) => {
      const key = model.str(id)
      if (!key) return
      setFocusedId(key)
      selectSharedTask(key)
    }, [selectSharedTask])

    /** 点画布空白 / Esc：取消聚焦（详情也一起收起来，两个状态本来就是一回事的两面）。 */
    const blurCanvas = useCallback(() => {
      setFocusedId('')
      setDetailId('')
      selectSharedTask('')
      if (org.open) setRightTab('suggest')
    }, [org.open, selectSharedTask])

    /* 拖动落位：松手时 GraphView 已经吸附过网格，这里只负责按「图 key + 任务 id」存下来。 */
    const moveNode = useCallback((graphKey, id, pos) => {
      const gk = model.str(graphKey)
      const key = model.str(id)
      if (!gk || !key || !pos) return
      const x = Number(pos.x)
      const y = Number(pos.y)
      if (!isFinite(x) || !isFinite(y)) return
      setNodePos((prev) => ({ ...prev, [gk]: { ...(prev[gk] || {}), [key]: { x, y } } }))
    }, [])

    /* 复位布局：只清这张图的本地位置，回到 layout 给的坐标。 */
    const resetLayout = useCallback((graphKey) => {
      const gk = model.str(graphKey)
      setNodePos((prev) => {
        if (!gk) return {}
        if (!prev[gk]) return prev
        const next = { ...prev }
        delete next[gk]
        return next
      })
    }, [])

    /**
     * 打开会话：host.openSession 是「尽力而为 + 读回核对」的异步动作，
     * 失败（含返回 false / 抛错）一律给一条 role=status 的可读提示，不静默。
     */
    const openSession = useCallback((sessionId, expectedTitle) => {
      const key = model.str(sessionId)
      if (!key) { setHostNote('这个任务没有绑定会话'); return Promise.resolve(false) }
      const bound = tasks.find((task) => model.str(task && task.sessionId) === key)
      /* 流程 4：先把选中态归到目标会话，宿主切完 session 后不会被「跨会话清空」逻辑抹掉。 */
      selectSharedTask(bound ? bound.id : '', '', key)
      if (!host || typeof host.openSession !== 'function') {
        setHostNote(hostCapability(host).reason)
        return Promise.resolve(false)
      }
      return Promise.resolve()
        .then(() => host.openSession(key, model.str(expectedTitle)))
        .then((res) => {
          if (res && res.ok === true) {
            setHostNote('')
            /* 打开会话 = 看过了：把未读水位抬到这一轮，气泡右上角的小绿点在下一拍快照里消失。 */
            const turn = Number(bound && bound.sessionTurn) || 0
            if (turn > 0 && apiRef.current && typeof apiRef.current.markSessionSeen === 'function') {
              void Promise.resolve(apiRef.current.markSessionSeen(key, turn))
                .then(() => load(true))
                .catch(() => { /* 标记失败不阻塞打开会话；下一轮轮询还会再试 */ })
            }
            return true
          }
          const reason = (res && model.str(res.reason)) || '宿主没能打开这条会话'
          if (alive.current) setHostNote(reason)
          return false
        })
        .catch((error) => {
          const reason = model.str((error && error.message) || error) || '宿主没能打开这条会话'
          if (alive.current) setHostNote(reason)
          return false
        })
    }, [host, tasks, load])

    /* ---------------- 一键整理（task-16）：只出建议、人点了才落库 ---------------- */

    /* 轮询不能只看 batchId/组数：同一组里 accepted/rejected/warning 变了也要落地，
       否则别的面板或 agent 处理过的结果永远刷不进来。 */
    const organizeGroupsFingerprint = (groups) => asArray(groups).map((group) => {
      const items = asArray(group && group.items)
      return [
        model.str(group && group.batchId),
        model.str(group && group.pending),
        model.str(group && group.accepted),
        model.str(group && group.rejected),
        model.str(group && group.undone),
        items.map((item) => [
          model.str(item && item.id),
          model.str(item && item.status),
          model.str(item && item.warning) ? 'w' : '',
        ].join(':')).join(','),
      ].join('|')
    }).join('||')

    /* 把最近一批/历史组写回抽屉状态（挂载、轮询、回前台共用）。
       scopeArg 是这次读取用的范围：输入里的 @项目 已经换掉时，旧回包不能顶上来。 */
    const applyOrganizeView = useCallback((res, scopeArg) => {
      /* 兼容旧宿主/测试桩：直接返回 batch 对象时当成 { batch }。 */
      const batch = res && res.batch ? res.batch : (res && (res.batchId || Array.isArray(res.items)) ? res : null)
      const batches = asArray(res && res.batches)
      if (!batch && !batches.length) return
      const groups = batches.length ? batches : (batch ? [batch] : [])
      const newestId = model.str((groups[0] && groups[0].batchId) || (batch && batch.batchId))
      const fingerprint = organizeGroupsFingerprint(groups)
      const wantKey = scopeArg ? model.scopeKey(scopeArg) : ''
      setOrg((prev) => {
        /* 本地正在跑时不要被上一次查询的旧结果覆盖。 */
        if (prev.status === 'running') return prev
        /* 过期回包：范围已经换了（用户改了 @项目），按旧范围读回的批次不能覆盖屏幕。 */
        if (wantKey && wantKey !== model.scopeKey(scopeOfMention(prev.mention))) return prev
        const prevNewest = model.str((prev.groups && prev.groups[0] && prev.groups[0].batchId) || prev.batchId)
        const sameNewest = newestId === prevNewest
        if (sameNewest && organizeGroupsFingerprint(prev.groups) === fingerprint) return prev
        return {
          ...prev,
          batch,
          groups,
          /* 同组内容更新（例如另一个面板接受了条目）不要把「加载更多」的历史折叠回去。 */
          visible: sameNewest ? prev.visible : 1,
          batchId: newestId || prev.batchId,
          status: 'ready', phase: '',
        }
      })
    }, [scopeOfMention])

    /* 读某范围最近一批建议。范围永远由调用方明确给出（= 输入里的 @项目），不读页面范围。 */
    const organizeRequest = useRef(0)
    const refreshOrganizeView = useCallback((scopeArg) => {
      const fn = apiRef.current.organizeView
      if (!fn) return Promise.resolve(null)
      const scopeToRead = model.normScope(scopeArg)
      const generation = ++organizeRequest.current
      return Promise.resolve()
        .then(() => fn({ kind: scopeToRead.kind, id: scopeToRead.id }))
        .then((res) => {
          if (alive.current && generation === organizeRequest.current) applyOrganizeView(res, scopeToRead)
          return res
        })
        .catch(() => null)
    }, [applyOrganizeView])

    /* 首次挂载 / 换 @项目：把该范围最近一批建议取回来（没有就是 null）。
       项目批次不会被 all 范围的轮询覆盖：轮询也用同一个范围。 */
    useEffect(() => {
      refreshOrganizeView(mentionScope)
      return () => { organizeRequest.current += 1 }
    }, [refreshOrganizeView, mentionScope])

    /* 面板打开时轮询 + 回前台补拉：在别的页面等生成结果，切回来也能看到新组。 */
    useEffect(() => {
      if (org.open !== true) return undefined
      // ② 批次通知只刷新打开的建议抽屉，不重置 @范围或输入。
      const unsubscribe = subscribeSharedChanges((path) => {
        if (path === '/api/overview/organize' || path.startsWith('/api/overview/organize/')) refreshOrganizeView(mentionScope)
      })
      const timer = setInterval(() => { refreshOrganizeView(mentionScope) }, 4000)
      const onVisible = () => { if (typeof document !== 'undefined' && document.visibilityState === 'visible') refreshOrganizeView(mentionScope) }
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
      return () => {
        unsubscribe()
        clearInterval(timer)
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
      }
    }, [org.open, refreshOrganizeView, mentionScope])

    /* 建议栏：默认「自动」（宽屏固定成列、窄面板变浮层），用户可以手动钉成固定或浮层。
       值落 store 键 organizeDock：'1' 固定 / '0' 浮层 / 未设置 = 自动。 */
    const [organizeDock, setOrganizeDock] = useState(() => {
      const saved = model.str(readStore(store, 'organizeDock'))
      return saved === '1' || saved === '0' ? saved : ''
    })
    useEffect(() => { writeStore(store, 'organizeDock', organizeDock) }, [organizeDock])
    /* 建议栏宽度：拖动左边缘调整（280~560），落 store，刷新后保持。 */
    const ORGANIZE_W_MIN = 280
    const ORGANIZE_W_MAX = 560
    const [organizeWidth, setOrganizeWidth] = useState(() => {
      const saved = Number(readStore(store, 'organizeWidth'))
      return Number.isFinite(saved) && saved > 0 ? Math.min(ORGANIZE_W_MAX, Math.max(ORGANIZE_W_MIN, saved)) : 340
    })
    useEffect(() => { writeStore(store, 'organizeWidth', organizeWidth) }, [organizeWidth])
    const resizeOrganize = useCallback((next) => {
      const width = Number(next)
      if (!Number.isFinite(width)) return
      setOrganizeWidth(Math.min(ORGANIZE_W_MAX, Math.max(ORGANIZE_W_MIN, Math.round(width))))
    }, [])
    /* 当前**实际**是固定还是浮层：容器查询会按面板宽度自动切换，光看 organizeDock 判断不了。
       直接量布局（position === 'static' 就是占列的固定模式），按钮文案与切换目标都按它来。 */
    const [organizeEffective, setOrganizeEffective] = useState('dock')
    useEffect(() => {
      if (org.open !== true) return undefined
      const el = typeof document !== 'undefined' ? document.querySelector('.fo-organize') : null
      if (!el) return undefined
      const read = () => setOrganizeEffective(window.getComputedStyle(el).position === 'static' ? 'dock' : 'float')
      read()
      const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(read) : null
      if (ro) ro.observe(el)
      window.addEventListener('resize', read)
      return () => {
        if (ro) ro.disconnect()
        window.removeEventListener('resize', read)
      }
    }, [org.open, organizeDock, state.status])

    /* 按钮 = 切到另一种模式：现在是固定 → 钉成浮层；现在是浮层 → 钉成固定。 */

    const toggleOrganizeDock = useCallback(() => {
      setOrganizeDock(organizeEffective === 'dock' ? '0' : '1')
    }, [organizeEffective])

    const toggleOrganize = useCallback(() => {
      const opening = org.open !== true
      setRightTab(opening ? 'suggest' : 'detail')
      setOrg((prev) => ({ ...prev, open: prev.open !== true }))
    }, [org.open])

    const closeOrganize = useCallback(() => {
      setOrg((prev) => ({ ...prev, open: false }))
      if (detailId) setRightTab('detail')
    }, [detailId])

    /* ① 开建议面板的唯一入口（宽屏右上角按钮、窄屏整页两条路都走它）：
       范围写进 @，和上次一致就只展开、不重读。 */
    const openSuggest = useCallback((nextMention) => {
      const same = model.scopeKey(mentionScope) === model.scopeKey(scopeOfMention(nextMention))
      setRightTab('suggest')
      setConfigOpen(false)
      setOrg((prev) => (same ? { ...prev, open: true } : {
        ...prev, open: true, mention: nextMention, groups: [], batch: null,
        batchId: '', visible: 1, status: 'idle', phase: '', error: '', failed: {},
      }))
      if (!same) refreshOrganizeView(scopeOfMention(nextMention))
    }, [mentionScope, scopeOfMention, refreshOrganizeView])

    /* ② 宽屏右上角「建议」：已开则收起；点开时带上看板页的范围当 @（其它页不带）。 */
    const openSuggestPanel = useCallback(() => {
      if (configOpen) setConfigOpen(false)
      if (org.open) { toggleOrganize(); return }
      const pageScope = model.normScope(scope)
      openSuggest(activeFeatureId === 'graph' && pageScope.kind !== 'all'
        ? { kind: pageScope.kind, id: pageScope.id }
        : null)
    }, [configOpen, org.open, toggleOrganize, scope, activeFeatureId, openSuggest])

    /* ③ 窄屏（底部 dock）点「建议」= 整页：进页面前把数据准备好。 */
    useEffect(() => {
      if (activeFeatureId !== 'suggest' || org.open) return
      const pageScope = model.normScope(scope)
      openSuggest(pageScope.kind !== 'all' ? { kind: pageScope.kind, id: pageScope.id } : null)
    }, [activeFeatureId])
    useEffect(() => {
      if (activeFeatureId !== 'config') return
      if (!configSrcRef.current) configSrcRef.current = configFrameSrc(rootRef.current)
      setConfigOpen(true)
      /* ① 进「配置」页时把建议面板收掉：两个浮层不共存 */
      setOrg((prev) => (prev.open ? { ...prev, open: false } : prev))
    }, [activeFeatureId])

    /* ① 离开「建议 / 配置」页时把它们收掉：整页只属于那一页，不要跟着漂到别的页面上。
       只在「上一页是建议/配置」时动手 —— 宽屏右上角打开的右栏是常驻的，切页要留着。 */
    const prevFeatureRef = useRef(activeFeatureId)
    useEffect(() => {
      const prev = prevFeatureRef.current
      prevFeatureRef.current = activeFeatureId
      if (prev !== 'suggest' && prev !== 'config') return
      if (activeFeatureId === 'suggest' || activeFeatureId === 'config') return
      setOrg((state) => (state.open ? { ...state, open: false } : state))
      setConfigOpen(false)
    }, [activeFeatureId])

    /* @ 的可选范围 = 看板上的那几个分类（自定义目录 / 未分类），与看板卡片一一对应。 */
    const organizeScopes = useMemo(() => model.groupByCustom(groups, tasks, workspaces).map((lane) => ({
      id: lane.ungrouped === true ? model.UNGROUPED_KEY : model.str(lane.id),
      label: model.str(lane.label) || (lane.ungrouped === true ? model.UNGROUPED_LABEL : model.str(lane.id)),
    })).filter((row) => row.id), [groups, tasks, workspaces])

    /* 范围胶囊上的名字：项目用工作区标题，分类用目录名；数据没到时先显示 id。 */
    const mentionLabel = useMemo(() => {
      const m = org.mention
      if (!m) return ''
      if (m.kind === 'project') {
        const hit = workspaces.find((row) => model.str(row && (row.key || row.id)) === m.id)
        const path = model.str(hit && hit.path).replace(/\/+$/u, '').split('/').pop() || ''
        return model.str(hit && (hit.title || hit.label)) || path || m.id
      }
      const hit = organizeScopes.find((row) => row.id === m.id)
      return hit ? hit.label : (m.id === model.UNGROUPED_KEY ? model.UNGROUPED_LABEL : m.id)
    }, [org.mention, workspaces, organizeScopes])

    /* @ 范围：换了就清掉旧批次，再按新范围读回最近一批（见上面的 effect）。 */
    const setMention = useCallback((next) => {
      const m = next && typeof next === 'object' && model.str(next.id)
        ? { kind: next.kind === 'project' ? 'project' : 'group', id: model.str(next.id) }
        : null
      setOrg((prev) => {
        const keyOf = (value) => (value ? value.kind + ':' + value.id : 'all')
        if (keyOf(prev.mention) === keyOf(m)) return prev
        return {
          ...prev,
          mention: m,
          groups: [],
          batch: null,
          batchId: '',
          visible: 1,
          status: 'idle',
          phase: '',
          error: '',
          failed: {},
        }
      })
    }, [])

    const loadMoreGroups = useCallback(() => {
      setOrg((prev) => ({ ...prev, visible: Math.max(1, Number(prev.visible) || 1) + 3 }))
    }, [])

    const toggleDropped = useCallback(() => {
      setOrg((prev) => ({ ...prev, droppedOpen: prev.droppedOpen !== true }))
    }, [])

    /** 跑一次分析：零副作用，只出建议；失败给 role=alert 的错误条（重试按钮再跑一次）。 */
    const runOrganize = useCallback((scopeArg, hintArg, modeArg) => {
      const fn = apiRef.current.organize
      if (!fn) return Promise.resolve(null)
      /* 底部对话框补的要求：只随这一次生成发出去，发完即清空输入框，
         但留在 org.hint 里供组头回看「这组是照哪句话重生成的」。 */
      const hintText = typeof hintArg === 'string' ? hintArg.trim() : ''
      /* 关注点只认这三个值，和 service 端的白名单一致。 */
      const focus = ['all', 'relation', 'okr'].includes(modeArg) ? modeArg : 'all'
      setRightTab('suggest')
      /* 生成和读取必须是同一个范围（= 底部输入里的 @项目）；调用方直接交当前范围进来。
         否则项目批次的 batchId 不在 all 的 batches 里，下一次轮询会把刚生成的那组整组替换掉。 */
      const scopeToRun = model.normScope(scopeArg)
      const mentionToRun = scopeToRun.kind === 'all' ? null : { kind: scopeToRun.kind, id: scopeToRun.id }
      /* 点「建议」就**立刻**把右侧建议栏打开（分析可能要几十秒 —— 先给用户一个在跑的侧栏，
         而不是让按钮干转、什么也没发生）。 */
      setOrg((prev) => ({ ...prev, open: true, mention: mentionToRun, hint: hintText, hintMode: focus, status: 'running', phase: 'organize', error: '', failed: {} }))
      return Promise.resolve()
        .then(() => fn(scopeToRun, hintText, focus))
        .then((res) => {
          if (!alive.current) return null
          const batch = res && res.batch ? res.batch : null
          const batchScope = model.normScope((batch && batch.scope) || scopeToRun)
          const scopeKey = model.scopeKey(batchScope)
          setOrg((prev) => {
            const sameScope = (group) => model.scopeKey(group && group.scope) === scopeKey
            const previous = asArray(prev.groups).filter((group) => group && group.batchId !== (batch && batch.batchId) && sameScope(group))
            return {
              ...prev,
              open: true,
              mention: batchScope.kind === 'all' ? null : { kind: batchScope.kind, id: batchScope.id },
              batch,
              groups: batch ? [batch, ...previous] : previous,
              visible: 1,
              hint: model.str(batch && batch.hint) || '',
              batchId: model.str(batch && batch.batchId) || prev.batchId,
              status: 'ready', phase: '',
              error: '',
              failed: {},
            }
          })
          return batch
        })
        .catch((error) => {
          const message = model.str((error && error.message) || error) || '一键整理失败'
          if (alive.current) setOrg((prev) => ({ ...prev, status: 'error', error: message }))
          return null
        })
    }, [])

    /**
     * 手动连边 / 断开：走宿主的 /api/overview/relations（与建议接受同一条落库路径）。
     * 成功就重拉快照；远端没同步上时宿主会给 warning，用同一条结论条说清楚。
     */
    const writeRelation = useCallback((payload) => {
      const fn = typeof apiRef.current.relationWrite === 'function' ? apiRef.current.relationWrite : null
      if (!fn) { setHostNote('当前宿主版本不支持手动改关系，请升级插件。'); return Promise.resolve(null) }
      const verb = payload && payload.action === 'remove' ? '断开' : '添加'
      setHostNote('')
      return Promise.resolve()
        .then(() => fn(payload || {}))
        .then((res) => {
          if (!alive.current) return null
          const warning = model.str(res && res.warning)
          setHostNote(warning ? `关系已存到本机；${warning}` : `已${verb}一条关系，画布已更新。`)
          load(true)
          return res
        })
        .catch((error) => {
          const message = model.str((error && error.message) || error) || `${verb}关系失败`
          if (alive.current) setHostNote(`${verb}关系失败：${message}`)
          return null
        })
    }, [load])

    /** 重试成功后清掉这一条的「未同步」标记（服务端 batch 已经落库，重试本身不会再改 warning）。 */
    const clearOrganizeWarning = useCallback((batchId, itemId) => {
      const key = model.str(batchId)
      if (!key || !itemId) return
      const clearItems = (items) => asArray(items).map((item) => (
        model.str(item && item.id) === itemId
          ? { ...item, warning: '', retryAction: '' }
          : item
      ))
      setOrg((prev) => ({
        ...prev,
        groups: asArray(prev.groups).map((group) => (
          model.str(group && group.batchId) === key
            ? { ...group, items: clearItems(group.items) }
            : group
        )),
        batch: prev.batch && model.str(prev.batch.batchId) === key
          ? { ...prev.batch, items: clearItems(prev.batch.items) }
          : prev.batch,
      }))
    }, [])

    /** 落库成功但飞书没同步上的关系：再点一次「同步」补写（接受）或补删（撤销）。 */
    const retrySyncItem = useCallback((item, batch) => {
      const target = item && typeof item === 'object' ? item : {}
      if (!model.str(target.to) || !model.str(target.from)) return Promise.resolve(null)
      const action = model.str(target.retryAction) === 'remove' ? 'remove' : 'add'
      return writeRelation({
        action,
        taskId: model.str(target.to),
        otherId: model.str(target.from),
        kind: model.str(target.kind) || 'depends_on',
        /* 让宿主知道这条重试对应哪个建议条目，成功后清掉持久化的 warning。 */
        batchId: model.str(batch && batch.batchId),
        itemId: model.str(target.id),
      }).then((res) => {
        if (res && res.ok === true && !model.str(res.warning)) {
          clearOrganizeWarning(model.str(batch && batch.batchId), model.str(target.id))
        }
        return res
      })
    }, [writeRelation, clearOrganizeWarning])

    const addRelation = useCallback((input) => writeRelation({ ...input, action: 'add', taskId: detailId }), [writeRelation, detailId])
    const removeRelation = useCallback((input) => writeRelation({ ...input, action: 'remove', taskId: detailId }), [writeRelation, detailId])

    /** 用服务端返回的 batch 替换时间轴里同一组（并同步 batch 别名）。 */
    const replaceOrgGroup = useCallback((prev, batch) => {
      const id = model.str(batch && batch.batchId)
      if (!id) return prev
      const groups = (prev.groups || []).map((group) => (model.str(group && group.batchId) === id ? batch : group))
      return {
        ...prev,
        groups,
        batch: model.str(prev.batch && prev.batch.batchId) === id ? batch : prev.batch,
      }
    }, [])

    /** 接受若干条（空数组 = 全部待处理）：只作用于传入的组，并重拉快照让新边立刻上画布。 */
    const acceptOrganize = useCallback((batchIdArg, itemIds) => {
      const fn = apiRef.current.organizeAccept
      const batchId = model.str(batchIdArg) || org.batchId
      if (!fn || !batchId) return Promise.resolve(null)
      setOrg((prev) => ({ ...prev, status: 'running', phase: 'accept' }))
      return Promise.resolve()
        .then(() => fn(batchId, itemIds || []))
        .then((res) => {
          const batch = res && res.batch ? res.batch : null
          const failed = {}
          asArray(res && res.results).forEach((row) => {
            if (!row || row.ok === true) return
            failed[model.str(row.id)] = model.str(row.error) || '写入失败'
          })
          if (alive.current) {
            setOrg((prev) => {
              const next = replaceOrgGroup(prev, batch || prev.batch)
              return {
                ...next,
                batchId: model.str(batch && batch.batchId) || prev.batchId,
                status: 'ready', phase: '',
                failed,
              }
            })
            /* 已完成的任务默认不画，落在它们身上的关系在画布上看不见 —— 明确说一句，
               否则用户会以为「接受了但没生效」。
               注意：临时展开必须等**新快照落地之后**再开计时，否则 3 秒在 refetch 期间就走完了，
               等边真的画上来时已经又收起来（这正是「接受了但画布没变化」的原因之一）。 */
            const accepted = asArray(res && res.results).filter((row) => row && row.ok === true)
            const doneIds = new Set(tasks.filter((task) => task.status === 'completed' || task.status === 'done').map((task) => model.str(task.id)))
            /* 判定用 batch 里的条目（带 from/to），results 只保证 ok/id —— 宿主两种都给了，
               但 worker 只保证 batch，所以以 batch 为准，results 兜底。 */
            const acceptedIds = new Set(accepted.map((row) => model.str(row.id)))
            const acceptedItems = asArray(res && res.batch && res.batch.items)
              .filter((item) => item && acceptedIds.has(model.str(item.id)))
            const pairs = (acceptedItems.length ? acceptedItems : accepted)
              .map((item) => [model.str(item.from), model.str(item.to)])
            const hiddenHits = pairs.filter(([from, to]) => doneIds.has(from) || doneIds.has(to)).length
            if (hiddenHits > 0) {
              /* 立刻亮一次（用户马上能看到反馈），快照落地后再续一次计时（见下面 then）。
                 没有页顶提示条了：反馈就是画布上真的多出来的节点/边。 */
              setRevealIds(pairs.filter(([from, to]) => doneIds.has(from) || doneIds.has(to)).map(([from, to]) => (doneIds.has(from) ? from : to)))
              revealDoneTemporarily(REVEAL_MS)
            }
            /* 先重拉快照让新边进数据，**再**开始临时展开的计时 —— 顺序反了就等于没展开。 */
            Promise.resolve(load(true)).then(() => {
              if (alive.current && hiddenHits > 0) revealDoneTemporarily(REVEAL_MS)
              /* 引擎落库/写回偶尔比第一次快照稍慢：800ms 后再补拉一次，避免「接受了但关系没出现」。 */
              if (alive.current) setTimeout(() => { if (alive.current) load(true) }, 800)
            })
          }
          return res
        })
        .catch((error) => {
          const message = model.str((error && error.message) || error) || '接受建议失败'
          if (alive.current) setOrg((prev) => ({ ...prev, status: 'error', error: message }))
          return null
        })
    }, [load, org.batchId, tasks, revealDoneTemporarily, REVEAL_MS])

    const rejectOrganize = useCallback((batchIdArg, itemIds) => {
      const fn = apiRef.current.organizeReject
      const batchId = model.str(batchIdArg) || org.batchId
      if (!fn || !batchId) return Promise.resolve(null)
      setOrg((prev) => ({ ...prev, status: 'running', phase: 'accept' }))
      return Promise.resolve()
        .then(() => fn(batchId, itemIds || []))
        .then((res) => {
          const batch = res && res.batch ? res.batch : null
          if (alive.current) {
            setOrg((prev) => {
              const next = replaceOrgGroup(prev, batch || prev.batch)
              return {
                ...next,
                batchId: model.str(batch && batch.batchId) || prev.batchId,
                status: 'ready', phase: '',
              }
            })
          }
          return res
        })
        .catch((error) => {
          const message = model.str((error && error.message) || error) || '拒绝建议失败'
          if (alive.current) setOrg((prev) => ({ ...prev, status: 'error', error: message }))
          return null
        })
    }, [org.batchId])

    /**
     * 撤销已接受的建议：接受必须可回退（写错一条 depends_on，那条后继就永远开不了工）。
     * 与接受同一条路径：撤销成功后也拉一次权威快照，让边立刻从画布上消失。
     */
    const undoOrganize = useCallback((batchIdArg, itemIds) => {
      const fn = apiRef.current.organizeUndo
      const batchId = model.str(batchIdArg) || org.batchId
      if (!fn || !batchId) return Promise.resolve(null)
      setOrg((prev) => ({ ...prev, status: 'running', phase: 'accept' }))
      return Promise.resolve()
        .then(() => fn(batchId, itemIds || []))
        .then((res) => {
          const batch = res && res.batch ? res.batch : null
          const failed = {}
          asArray(res && res.results).forEach((row) => {
            if (!row || row.ok === true) return
            failed[model.str(row.id)] = model.str(row.error) || '撤销失败'
          })
          if (alive.current) {
            setOrg((prev) => {
              const next = replaceOrgGroup(prev, batch || prev.batch)
              return {
                ...next,
                batchId: model.str(batch && batch.batchId) || prev.batchId,
                status: 'ready', phase: '',
                failed,
              }
            })
            load(true)
          }
          return res
        })
        .catch((error) => {
          const message = model.str((error && error.message) || error) || '撤销建议失败'
          if (alive.current) setOrg((prev) => ({ ...prev, status: 'error', error: message }))
          return null
        })
    }, [load, org.batchId])

    /** 关系里点过来的任务：能点过去就一定让它可见（不在当前 scope 里就切回全部）。 */
    const jumpToTask = useCallback((id) => {
      const key = model.str(id)
      if (!key || !tasksById[key]) return
      setDetailId(key)
      setRightTab('detail')
      setFocusedId(key)
      selectSharedTask(key)
      if (!scopedTasks.some((task) => model.str(task.id) === key)) setScope({ kind: 'all', id: '' })
    }, [scopedTasks, tasksById, selectSharedTask])

    const detailTask = detailId ? tasksById[detailId] || null : null
    const detailNode = useMemo(() => {
      if (!detailId) return null
      const nodes = asArray(drawing && drawing.nodes)
      return nodes.find((node) => node.id === detailId && node.ghost !== true) || nodes.find((node) => node.id === detailId) || null
    }, [detailId, drawing])
    const detailOpen = Boolean(detailTask || detailNode)
    /* ① 「建议」整页时不再开右侧浮层：那一页本身就是完整建议面板；配置打开时也让位（互斥） */
    const rightDockOpen = detailOpen || (org.open && activeFeatureId !== 'suggest' && !configOpen)
    const showDetail = detailOpen && (!org.open || rightTab !== 'suggest')
    const showOrganize = org.open && (!detailOpen || rightTab === 'suggest')

    /* task-15 冗余审计：正文头部只留「当前范围（面包屑）+ 搜索框 + 必要动作」。
       - 功能名删掉：它已经在 rail 品牌区、功能项、以及这里的第三次出现 —— 三处只留功能项。
       - `.fo-stats` 计数胶囊整串删掉：图数/节点数/阻塞数在树上、图头、节点 meta 上各有一份，
         同一份信息只该出现在离它描述的对象最近的那一处。
       - 副标题不再重复范围名；只留这份视图独有的上下文（revision / 快照时钟）。 */
    const scopeName = model.scopeLabel(scope, groups)

     /* 用户口径：「Demo / revision 6d8e44d9 · 09:28:57」也不需要。
        revision 是不透明指纹、时钟是快照时刻 —— 排错信息，不该占版面。
        Header 也不显示页面名：在哪一页看 rail 的选中态就够了。 */
    /* 骨架只负责「数据层面还没法渲染功能页」的几种状态；有数据时正文交给功能注册表。 */
    let shellNode = null
    if (state.status === 'loading' && !data) {
      shellNode = h('div', { className: 'fo-skeleton', 'aria-hidden': 'true' }, [0, 1, 2].map((i) => h('div', { key: i, className: 'fo-skeleton-row' })))
    } else if (!data) {
      shellNode = h('div', { className: 'fo-placeholder', role: 'status' },
        h('div', { className: 'fo-placeholder-title' }, '读不到飞书任务数据'),
        h('div', { className: 'fo-placeholder-body' }, state.error || '宿主接口没有返回快照。'),
        h('button', { type: 'button', className: 'fo-btn', 'data-variant': 'primary', onClick: () => load(false) }, '重试'),
      )
    } else if (!tasks.length) {
      /* 三种空态：本地模式 / 飞书模式未连接 / 飞书模式已连接但没任务。 */
      const localMode = mode.task === 'local'
      const title = localMode || mode.connected ? '还没有任何任务' : '还没连接飞书'
      const body = localMode
        ? '本地模式：任务只存在本机。可以先新建一条；需要同步飞书时再连接。'
        : (mode.connected
          ? '插件同步到飞书任务后，这里会按「自定义目录」把多个项目合在一张关系图里画。'
          : '不连接飞书也能用：先建本地任务；连接飞书后才会拉取、写回任务与文档。')
      shellNode = h('div', { className: 'fo-placeholder', role: 'status' },
        h('div', { className: 'fo-placeholder-title' }, title),
        h('div', { className: 'fo-placeholder-body' }, body),
        h('div', { className: 'fo-empty-actions' },
          localMode
            ? h('button', { type: 'button', className: 'fo-btn', 'data-variant': 'primary', onClick: () => setCreateOpen(true) }, '新建任务')
            : null,
          h('button', { type: 'button', className: 'fo-btn', 'data-variant': localMode ? undefined : 'secondary', onClick: openFeishuTab }, '连接飞书'),
          localMode
            ? null
            : h('button', { type: 'button', className: 'fo-btn', 'data-variant': 'ghost', disabled: modeBusy, onClick: () => switchMode('local') }, '先用本地'),
        ),
      )
    } else if (keywordNeedle && !visibleTasks.length) {
      shellNode = h('div', { className: 'fo-placeholder', role: 'status' },
        h('div', { className: 'fo-placeholder-title' }, '没有匹配的任务'),
        h('div', { className: 'fo-placeholder-body' }, `没有标题 / 编号 / 项目名包含「${model.collapse(keyword)}」的任务。`),
        h('button', { type: 'button', className: 'fo-btn', 'data-variant': 'primary', onClick: () => setKeyword('') }, '清除搜索'),
      )
    }

    const featureComponent = activeFeature && typeof activeFeature.Component === 'function' ? activeFeature.Component : null
    const featureHint = activeFeature ? model.str(activeFeature.hint) : ''
    const hostCan = hostCapability(host)

    /** Plan 拖拽改状态：交给宿主真实写飞书；失败只提示，不本地假装成功。 */
    const changeTaskStatus = useCallback((taskId, status) => {
      const fn = apiRef.current.taskStatus
      if (!fn) { setHostNote('当前宿主版本不支持在 Plan 里改状态，请升级插件。'); return Promise.resolve(null) }
      const label = { done: '已完成', suspended: '已挂起', todo: '待办', 'in-progress': '进行中' }[status] || status
      setHostNote(`正在把任务改为「${label}」…`)
      return Promise.resolve(fn(taskId, status))
        .then((result) => {
          if (result && result.ok) {
            setHostNote(`已改为「${label}」`)
            /* 流程：完成 → 下一个该做的。
               ① 只在正看着这条任务时跟，别处不抢焦点；
               ② 跟哪条由 model.nextUpTask 定：优先级 → 预期完成 → 编号；
               ③ 挑不到就把详情收起来。 */
            if (status === 'done' && model.str(detailId) === model.str(taskId)) {
              const next = model.nextUpTask(scopedTasks, taskId)
              if (next) openTask(next.id)
              else blurCanvas()
            }
            load(true)
          } else {
            setHostNote((result && result.error) || `改为「${label}」失败`)
          }
          return result
        })
        .catch((error) => {
          setHostNote((error && error.message) || `改为「${label}」失败`)
          return null
        })
    }, [load, detailId, scopedTasks, openTask, blurCanvas])

    /* 功能页的 ctx：数据 + 交互全在这里，功能组件自己不取数据、不碰 store。 */
    /* ① 收起所有二级菜单（选了范围 / 切到无二级的页之后都会用到） */
    const closeSubnavs = useCallback(() => {
      setNavOpen((prev) => {
        const next = { ...prev }
        features.forEach((row) => { if (typeof row.SubNav === 'function') next[row.id] = false })
        return next
      })
    }, [features])

    const featureCtx = {
      featureHint,
      /* 功能页要自己取数的能力面（运行页的「系统健康」用它读 /api/health） */
      api: apiRef.current,
      sessionActivity,
      graphs,
      /* 选中态跟随「聚焦」而不是「详情」：点击卡片现在只聚焦（不再弹详情侧栏），
         但节点高亮 + 相关边提亮仍要跟着点击走，所以用 focusedId 驱动。 */
      selectedId: focusedId,
      focusedId,
      nodePos,
      hostReady: hostCan.ok,
      hostReason: hostCan.reason,
      onOpenTask: (id) => {
        selectSharedTask(id)
        openTask(id)
      },
      onFocusTask: focusTask,
      onTaskStatus: changeTaskStatus,
      onTaskUpdated: () => load(true),
      onNodeMove: moveNode,
      onResetLayout: resetLayout,
      onBlur: blurCanvas,
      onOpenSession: openSession,
      /* 画布卡片要用完整任务字段：按 id 给一份索引。 */
      taskById: tasks.reduce((acc, task) => {
        if (task && task.id) acc[model.str(task.id)] = task
        return acc
      }, {}),
      revealIds,
      /* 仪表盘页（洞察 / 运行）看的是**全局**：不受当前范围、也不受搜索词影响，
         所以要传未过滤的 tasks（复核 R1：传 visibleTasks 会让搜索时 ghosts 虚高、KPI 总数缩水）。 */
      tasks,
      relations,
      groups,
      workspaces,
      okr: data && data.okr && typeof data.okr === 'object' ? data.okr : { objectives: [], keyResults: [] },
      stats: model.isObj(data && data.stats) ? data.stats : {},
      now: Number(data && data.now) || Date.now(),
      treeProps: {
        tree,
        /* 收起态只列目录（二级），项目（三级）不展开 */
        railCollapsed: !railOpen,
        renamingId,
        creating,
        creatingFor,
        dragKey,
        dropKey,
        busy,
        /* ① 选了范围（二级菜单里的目录/项目）就把二级菜单收起来，别挡住页面 */
        onSelect: (row) => { onSelectRow(row); closeSubnavs() },
        onToggle: onToggleRow,
        onMenu,
        onDragKey: setDragKey,
        onDropKey: setDropKey,
        onDrop,
        onRenameStart: (row) => setRenamingId(row.id),
        onRenameCommit,
        onRenameCancel: () => setRenamingId(''),
        onCreateStart: (projectKey) => { setCreatingFor(projectKey || ''); setCreating(true) },
        onCreateCommit,
        onCreateCancel: () => { setCreating(false); setCreatingFor('') },
      },
    }

    const organizeNode = showOrganize
      ? h(OrganizeDrawer, {
      open: true,
      batch: org.batch,
      groups: org.groups && org.groups.length ? org.groups : (org.batch ? [org.batch] : []),
      visible: org.visible,
      status: org.status,
      phase: org.phase,
      error: org.error,
      failed: org.failed,
      droppedOpen: org.droppedOpen,
      onLoadMore: loadMoreGroups,
      onAcceptGroup: acceptOrganize,
      onRejectGroup: rejectOrganize,
      onUndoGroup: undoOrganize,
      /* 本机已接受但飞书没同步上的关系：抽屉里逐条「同步」。 */
      onRetrySync: retrySyncItem,
      onClose: closeOrganize,
      onToggleDropped: toggleDropped,
      /* 右侧 dock 内固定；宽度由 dock 控制，拖动/浮层按钮由 CSS 隐藏。 */
      docked: true,
      width: organizeWidth,
      onResize: resizeOrganize,
      onToggleDock: toggleOrganizeDock,
      /* 范围 = 底部输入里的 @分类：列出看板上的分类，没选就是全部任务。 */
      scopes: organizeScopes,
      mention: org.mention,
      mentionLabel,
      onMention: setMention,
      onRerun: () => runOrganize(mentionScope),
      /* 底部对话框：带上这一句只重跑当前这一组（同一个范围 = 同一条 cove 会话）。 */
      onHintSubmit: (text, mode) => { void runOrganize(mentionScope, text, mode) },
    })
    : null

    /* ① 宿主没有 organize 接口时，rail 里不出现「建议」这一项（和原来按钮整块不渲染同一口径） */
    const railFeatures = typeof apiRef.current.organize === 'function'
      ? features
      : features.filter((row) => row.action !== 'suggest')

    const panelNode = h('div', {
      ref: rootRef,
      className: 'fo-root',
      'data-detail': detailOpen ? '1' : '0',
      'data-rightdock': rightDockOpen ? '1' : '0',
      'data-busy': busy ? '1' : '0',
      'data-scope': scope.kind,
      'data-rail': railOpen ? '1' : '0',
      'data-feature': activeFeatureId,
      /* ① 「建议」整页时建议面板已经嵌在页里，不再让外层栅格为它留一列 */
      'data-organize': org.open && activeFeatureId !== 'suggest' ? '1' : '0',
      /* 构建号：DevTools 里 document.querySelector('.fo-root').dataset.build 就能确认跑的是哪次构建 */
      'data-build': BUILD_LABEL,
      /* 建议栏位置：'1' 固定成列 / '0' 浮层 / 不写 = 按容器宽度自动 */
      'data-organize-dock': organizeDock || undefined,
      /* 只有用户真的拖过才写行内变量：没拖过就让 CSS 默认值（含窄面板的容器查询）生效。
         收起态固定 80px：行内 --fo-rail-w 只对展开态生效，否则拖过宽度后再收起会留一条宽栏。 */
      style: ((railOpen && railWidth) || organizeWidth !== 340)
        ? {
          ...(railOpen && railWidth ? { '--fo-rail-w': railWidth + 'px' } : {}),
          ...(organizeWidth !== 340 ? { '--fo-dock-w': organizeWidth + 'px' } : {}),
        }
        : undefined,
    },
      /* 侧栏三段：品牌 / 功能导航 / 底部固定区（折叠按钮在这里，折起来 rail 变 56px 图标条） */
      h('aside', { className: 'fo-rail', 'aria-label': '功能导航' },
        h('div', { className: 'fo-brand' },
          /* 折叠按钮就是 logo 本身（用户口径：折叠按钮放在侧边栏上方的 logo）。
             收起后它和下面的一级项一样是正方形图标块，点一下展开。 */
          h('button', {
            type: 'button',
            className: 'fo-brand-logo',
            'aria-expanded': railOpen ? 'true' : 'false',
            'aria-label': railOpen ? '收起侧栏' : '展开侧栏',
            title: railOpen ? '收起侧栏' : '展开侧栏',
            onClick: () => setRailOpen((prev) => prev !== true),
          },
            /* 品牌标（cove）：这个方块本身仍是「收起 / 展开 rail」的按钮 */
            coveMark(h, 22),
          ),
          /* cove 的品牌区是「logo + 一行名字」：副标题不再占第二行，降级成 title 提示 */
          h('span', { className: 'fo-brand-text', title: model.str(options.subtitle) || 'DeepSeek Harness' },
            h('span', { className: 'fo-brand-title' }, model.str(options.title) || 'Cove'),
          ),
        ),
        /* 功能导航 = 两级菜单：一级项是功能（数量 = 注册表长度），可展开的项下面是它的二级菜单
           （「看板」下面是范围树）。一级项只是展开/收起器，不打开页面；
           有子菜单的一级项当前页打开时默认展开，否则点一下才展开。 */
        h('nav', { className: 'fo-featnav', 'aria-label': '功能' },
          railFeatures.map((feature) => {
            const active = feature.id === activeFeatureId
            const expandable = typeof feature.SubNav === 'function'
            const explicit = navOpen[feature.id]
            /* 有二级菜单的一级项只是**分组**：点一下只展开二级，不切页面。
               二级里没有「全部」页：scope=all 时没有可高亮的行，所以默认收起；
               当前页是某个目录/项目时才默认展开并显示选中行。 */
            const groupPageActive = active && scope.kind !== 'all'
            /* 一级分组只负责展开/收起二级菜单：展开态显示「图标 + 文字」，
               收起态 rail 只有 80px，同一棵菜单就只留图标（文字由 CSS 隐藏）。
               当前页属于这个分组时默认展开。 */
            const open = expandable && (explicit === true || (explicit !== false && groupPageActive))
            return h('div', { key: feature.id, className: 'fo-featnav-group' },
              h('button', {
                type: 'button',
                className: 'fo-featnav-item',
                'data-active': active ? '1' : '0',
                'data-id': feature.id,
                'data-expandable': expandable ? '1' : '0',
                'data-expanded': open ? '1' : '0',
                /* 一级分组不是页面：aria-current 只给没有二级菜单的功能项。 */
                'aria-current': active && !expandable ? 'page' : undefined,
                'aria-expanded': expandable ? (open ? 'true' : 'false') : undefined,
                title: expandable
                  ? (model.str(feature.hint) || model.str(feature.label)) + ' · 点击展开/收起二级菜单'
                  : model.str(feature.hint) || model.str(feature.label),
                onClick: () => {
                  if (expandable) {
                    /* ① 点「看板」= 进这一页 + 高亮它，顺带展开/收起二级菜单
                       （原来只展开菜单、不切页，看着像点了没反应） */
                    setActiveFeatureId(feature.id)
                    const currentlyOpen = explicit === true || (explicit !== false && groupPageActive)
                    setNavOpen((prev) => {
                      const next = { ...prev, [feature.id]: !currentlyOpen }
                      /* 同时只展开一组二级菜单，避免 inactive 分组把树拉得很长。 */
                      if (next[feature.id]) {
                        features.forEach((row) => { if (row.id !== feature.id) next[row.id] = false })
                      }
                      return next
                    })
                    return
                  }
                  setActiveFeatureId(feature.id)
                  /* 切到没有二级菜单的页面 = 当前分组不再展开（避免别的功能的树留在 rail 里）。 */
                  setNavOpen((prev) => {
                    const next = { ...prev }
                    features.forEach((row) => { if (typeof row.SubNav === 'function') next[row.id] = false })
                    return next
                  })
                },
              },
                typeof feature.icon === 'function' ? feature.icon(h) : null,
                h('span', { className: 'fo-nav-label' }, model.str(feature.label) || feature.id),
                /* cove 的 NavGroup 没有展开箭头：一级项就是图标 + 文字，
                   展开由「点一级项」控制，展开与否看二级容器在不在。 */
              ),
              open ? h(feature.SubNav, { key: 'sub', ...featureCtx }) : null,
            )
          }),
        ),
        /* 右边缘拖动把手：调宽窄（双击复位成 CSS 默认）。折叠态没有把手。 */
        railOpen
          ? h('div', {
            className: 'fo-rail-resizer',
            role: 'separator',
            'aria-orientation': 'vertical',
            'aria-label': '拖动调整侧栏宽度',
            title: '拖动调整宽度 · 双击复位',
            onPointerDown: beginRailResize,
            onDoubleClick: () => setRailWidth(0),
          })
          : null,
        /* 左下角「打开页面」只属于嵌入式面板：独立海湾页已经在浏览器里，不再渲染
           （点它只会再开一个自己）。 */
        standalone
          ? null
          : h('div', { className: 'fo-rail-foot' },
            h('button', {
              type: 'button',
              className: 'fo-rail-action fo-rail-open',
              title: '在浏览器打开 Cove 页',
              'aria-label': '在浏览器打开 Cove 页',
              onClick: () => {
                void (async () => {
                  let opened = null
                  try {
                    opened = await openPanelInBrowser()
                  } catch (error) {
                    opened = null
                  }
                  flashRailAction(opened && opened.ok ? 'opened' : 'openFailed')
                })()
              },
            },
              h('svg', {
                className: 'fo-nav-icon',
                width: 18, height: 18, viewBox: '0 0 24 24',
                fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
                strokeLinecap: 'round', strokeLinejoin: 'round',
                'aria-hidden': 'true',
              },
                h('path', { d: 'M15 3h6v6' }),
                h('path', { d: 'M10 14 21 3' }),
                h('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }),
              ),
              h('span', { className: 'fo-nav-label' },
                railAction === 'opened' ? '已打开' : railAction === 'openFailed' ? '打开失败' : '打开页面'),
            ),
          ),
      ),
      h('div', { className: 'fo-body' },
        h('div', { className: 'fo-main' },
          /* 全局 Header：与左上品牌栏严格齐平（同为 48px + 同一条底边线）。
             三页共用：左=页面名，中=全局搜索，右=建议 + 刷新。 */
          h('header', { className: 'fo-main-head' },
            /* Header 不放页面名：当前在哪一页由 rail 的选中态表达（cove 的 TopBar 也不放标题）。 */
            /* 搜索全局常驻。只有注册了 search:true 的功能（关系）会**收窄页面数据**；
               运行/洞察只弹结果浮层 —— 免得 KPI 与图表被搜索悄悄改掉。 */
            /* 搜索（cove TopBar 同款）：默认只是 42px 圆形图标，点开变 320px 胶囊；Esc 收起 */
            h('div', { className: 'fo-search-wrap', 'data-open': searchOpen ? '1' : '0' },
              h('button', {
                type: 'button',
                className: 'fo-search-toggle',
                title: '搜索（⌘K）',
                'aria-label': searchOpen ? '收起搜索' : '搜索',
                'aria-expanded': searchOpen ? 'true' : 'false',
                onClick: () => {
                  if (searchOpen) setKeyword('')
                  setSearchOpen((prev) => prev !== true)
                },
              },
                h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                  h('circle', { cx: 11, cy: 11, r: 7 }),
                  h('path', { d: 'm20 20-3.6-3.6' }),
                ),
              ),
              searchOpen
                ? h('input', {
                  ref: searchRef,
                  className: 'fo-search',
                  type: 'text',
                  value: keyword,
                  placeholder: '搜索…',
                  'aria-label': '搜索任务',
                  onChange: (event) => setKeyword(event.currentTarget.value),
                  onKeyDown: (event) => {
                    if (event.key !== 'Escape') return
                    setKeyword('')
                    setSearchOpen(false)
                  },
                })
                : null,
              searchOpen && keyword && !filtersBySearch
                ? h('div', { className: 'fo-search-pop', role: 'listbox', 'aria-label': '搜索结果' },
                  searchHits.length
                    ? searchHits.map((item) => h('button', {
                      key: model.str(item.id),
                      type: 'button',
                      className: 'fo-search-hit',
                      role: 'option',
                      onClick: () => { setKeyword(''); setSearchOpen(false); openTask(model.str(item.id)) },
                    },
                      h('span', { className: 'fo-search-hit-no' }, 'T' + (model.taskNo(item) || '')),
                      h('span', { className: 'fo-search-hit-title' }, model.str(item.title) || model.str(item.id)),
                    ))
                    : h('div', { className: 'fo-search-pop-empty' }, '没有匹配的任务'))
                : null,
              searchOpen && keyword && filtersBySearch
                ? h('span', { className: 'fo-search-hint' }, `匹配 ${scopedTasks.length} 条`)
                : null,
            ),
            h('div', { className: 'fo-head-actions' },
              /* 顶栏「配置」：展开右侧配置抽屉（认证 / 同步规则 / 任务来源）。 */
              h('button', {
                type: 'button',
                className: 'fo-mode-chip',
                'data-mode': mode.task,
                'data-connected': mode.connected ? '1' : '0',
                'aria-haspopup': 'dialog',
                'aria-expanded': configOpen ? 'true' : 'false',
                title: '配置：飞书授权、同步规则与任务来源',
                onClick: openConfig,
              },
                h('span', { className: 'fo-mode-chip-dot', 'aria-hidden': 'true' }),
                '配置',
              ),
              typeof apiRef.current.organize === 'function'
                ? h('button', {
                  type: 'button', className: 'fo-btn fo-suggest-btn', 'data-size': 'sm', 'data-variant': 'ghost',
                  'data-action': 'organize',
                  'data-active': org.open ? '1' : '0',
                  'data-running': org.status === 'running' && org.phase === 'organize' ? '1' : '0',
                  'aria-expanded': org.open ? 'true' : 'false',
                  'aria-controls': 'fo-suggest-panel',
                  title: org.open ? '收起建议面板' : '打开建议面板（在这里生成/查看建议）',
                  onClick: () => { openSuggestPanel() },
                },
                  org.status === 'running' && org.phase === 'organize'
                    ? h('span', { className: 'fo-spinner', 'aria-hidden': 'true' })
                    : h('svg', { width: 14, height: 14, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                      h('path', { d: 'M10 2.4l1.5 4.1 4.1 1.5-4.1 1.5L10 13.6 8.5 9.5 4.4 8l4.1-1.5z' }),
                      h('path', { d: 'M15.6 13.4l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7z' }),
                    ),
                  h('span', { className: 'fo-suggest-label' }, org.status === 'running' && org.phase === 'organize' ? '分析中' : '建议'),
                  Number(org.batch && org.batch.pending) > 0 && !org.open
                    ? h('span', { className: 'fo-suggest-badge' }, String(Number(org.batch.pending)))
                    : null,
                )
                : null,
            ),
          ),
          /* 宿主动作失败的提示（role=status）：打开会话没成功时给一句人话，别静默。 */
          hostNote
            ? h('div', { className: 'fo-note', role: 'status' },
              h('span', null, hostNote),
              h('button', { type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-variant': 'ghost', onClick: () => setHostNote('') }, '知道了'),
            )
            : null,
          state.error
            ? h('div', { className: 'fo-banner', role: 'alert' },
              h('span', null, state.error),
              h('button', { type: 'button', className: 'fo-btn', 'data-size': 'sm', onClick: () => load(false) }, '重试'),
              h('button', { type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-variant': 'ghost', onClick: () => setState((prev) => ({ ...prev, error: '' })) }, '知道了'),
            )
            : null,
          /* 一键整理失败：同一套错误条口径（role=alert + 重试），不静默。 */
          /* 面板打开时错误显示在面板里（不被抽屉挡在背后），关闭时才用页面横幅。 */
          org.error && !org.open
            ? h('div', { className: 'fo-banner', role: 'alert' },
              h('span', null, org.error),
              h('button', { type: 'button', className: 'fo-btn', 'data-size': 'sm', onClick: () => runOrganize(mentionScope) }, '重试'),
              h('button', { type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-variant': 'ghost', onClick: () => setOrg((prev) => ({ ...prev, error: '' })) }, '知道了'),
            )
            : null,
          /* 正文 = 当前功能页；功能从注册表来，骨架不认识任何具体功能 */
          h('div', { className: 'fo-feature-host', 'data-feature': activeFeatureId },
            shellNode || (featureComponent
              ? h(featureComponent, featureCtx)
              : activeFeatureId === 'config'
                ? h('div', { className: 'fo-page fo-page-config' },
                  h('iframe', {
                    ref: configFrameRef,
                    className: 'fo-page-frame',
                    src: configSrcRef.current,
                    title: 'Cove 配置',
                  }))
                : activeFeatureId === 'suggest'
                  ? h('div', { className: 'fo-page fo-page-suggest' }, organizeNode)
                  : null),
          ),
        ),
        rightDockOpen
          ? h('div', { className: 'fo-rightdock' },
            detailOpen && org.open ? h('div', { className: 'fo-rightdock-tabs', role: 'tablist', 'aria-label': '右侧面板' },
              h('button', {
                type: 'button', className: 'fo-rightdock-tab', role: 'tab',
                'data-active': showDetail ? '1' : '0',
                'aria-selected': showDetail ? 'true' : 'false',
                onClick: () => setRightTab('detail'),
              }, '详情'),
              h('button', {
                type: 'button', className: 'fo-rightdock-tab', role: 'tab',
                'data-active': showOrganize ? '1' : '0',
                'aria-selected': showOrganize ? 'true' : 'false',
                onClick: () => setRightTab('suggest'),
              }, '建议', Number(org.batch && org.batch.pending) > 0 ? h('span', { className: 'fo-rightdock-badge' }, String(Number(org.batch.pending))) : null),
            ) : null,
            showDetail
              ? h(DetailPanel, {
                task: detailTask,
                node: detailNode,
                tasksById,
                colorOf,
                hostReady: hostCan.ok,
                hostReason: hostCan.reason,
                onOpenSession: openSession,
                onDeleteTask: deleteLocalTask,
                onLinkToFeishu: linkToFeishu,
                canLinkToFeishu: mode.task === 'feishu' && mode.connected,
                linkBlockedReason: mode.task !== 'feishu'
                  ? '先切换到飞书模式'
                  : (mode.connected ? '' : '飞书还没连接：先去右侧栏完成安装与授权'),
                onClose: () => { setDetailId(''); setFocusedId(''); if (org.open) setRightTab('suggest') },
                onSelectTask: jumpToTask,
                onFocusProject: (key) => setScope({ kind: 'project', id: key }),
                onAddRelation: addRelation,
                onRemoveRelation: removeRelation,
                /* 候选：全部任务，最近的在前（关系图里连边常常是跨目录的，所以不做范围裁剪） */
                candidates: tasks.map((item) => ({ id: model.str(item.id), label: `T${model.taskNo(item) || ''} ${model.collapse(item.title)}`.trim() })),
              })
              : null,
            showOrganize ? organizeNode : null,
          )
          : null,
      ),
      configOpen && activeFeatureId !== 'config'
        ? h('div', {
          className: 'fo-config-backdrop',
          onClick: () => setConfigOpen(false),
        },
          h('aside', {
            className: 'fo-config-drawer',
            role: 'complementary',
            'aria-label': 'Cove Task 配置',
            onClick: (event) => { if (event && event.stopPropagation) event.stopPropagation() },
          },
            h('div', { className: 'fo-config-head' },
              h('div', { className: 'fo-config-title' }, '配置'),
              /* 构建号：容器里的视图是运行时取的，刷新就该变 —— 显示在这里省得「到底生效没有」靠猜。 */
              h('span', { className: 'fo-config-build', title: '当前客户端构建（未提交时会带工作区指纹）' }, BUILD_LABEL),
              h('button', {
                type: 'button', className: 'fo-config-close', 'aria-label': '关闭配置', title: '关闭配置',
                onClick: () => setConfigOpen(false),
              }, '×'),
            ),
            h('div', { className: 'fo-config-mode' },
              h('div', { className: 'fo-config-mode-head' },
                h('span', { className: 'fo-config-mode-title' }, '任务来源'),
                h('span', { className: 'fo-config-mode-state' }, mode.task === 'local' ? '本地模式' : (mode.connected ? '飞书已连接' : '飞书未连接')),
              ),
              h('div', { className: 'fo-config-mode-row' },
                h('button', {
                  type: 'button', className: 'fo-choice fo-config-mode-btn',
                  'data-active': mode.task === 'local' ? '1' : '0', disabled: modeBusy,
                  onClick: () => { if (mode.task !== 'local') switchMode('local') },
                },
                  h('span', { className: 'fo-choice-title' }, '本地'),
                  h('span', { className: 'fo-choice-desc' }, '只存本机，不依赖飞书 CLI'),
                ),
                h('button', {
                  type: 'button', className: 'fo-choice fo-config-mode-btn',
                  'data-active': mode.task === 'feishu' ? '1' : '0', disabled: modeBusy,
                  onClick: () => { if (mode.task !== 'feishu') switchMode('feishu') },
                },
                  h('span', { className: 'fo-choice-title' }, '飞书'),
                  h('span', { className: 'fo-choice-desc' }, mode.connected ? '同步任务与文档' : '切过去后再完成授权'),
                ),
              ),
              h('div', { className: 'fo-config-mode-note' }, '切换不会删除任务；评论与文档只在飞书模式可用。'),
            ),
            /* 抽屉里装的是面板同一套「准备/认证 + 配置」：复用面板实现，避免两套认证表单。 */
            h('iframe', {
              ref: configFrameRef,
              className: 'fo-config-frame',
              src: configSrcRef.current || configFrameSrc(rootRef.current),
              title: 'Cove Task 配置（认证 / 同步规则）',
            }),
          ),
        )
        : null,
      createOpen
        ? h('div', {
          className: 'fo-modal-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-label': '新建本地任务',
          onClick: () => { if (!busy) setCreateOpen(false) },
        },
          h('div', { className: 'fo-modal', onClick: (event) => { if (event && event.stopPropagation) event.stopPropagation() } },
            h('div', { className: 'fo-modal-head' },
              h('div', { className: 'fo-modal-title' }, '新建本地任务'),
              h('div', { className: 'fo-modal-sub' }, '只存在本机；绑定会话、排期、洞察都可用，评论/文档需要连接飞书。'),
            ),
            h('label', { className: 'fo-field' },
              h('span', { className: 'fo-field-label' }, '任务名'),
              h('input', {
                className: 'fo-input', type: 'text', autoFocus: true, maxLength: 60,
                value: createForm.title, placeholder: '例如：修登录跳转',
                onChange: (event) => setCreateForm((prev) => ({ ...prev, title: event.currentTarget.value })),
                onKeyDown: (event) => { if (event.key === 'Enter' && !busy) submitCreate() },
              }),
            ),
            h('label', { className: 'fo-field' },
              h('span', { className: 'fo-field-label' }, '优先级'),
              h('select', {
                className: 'fo-select', value: createForm.priority,
                onChange: (event) => setCreateForm((prev) => ({ ...prev, priority: event.currentTarget.value })),
              },
                h('option', { value: '' }, '不设置'),
                priorityOptions.map((option) => h('option', { key: option, value: option }, option)),
              ),
            ),
            h('label', { className: 'fo-field' },
              h('span', { className: 'fo-field-label' }, '项目'),
              h('select', {
                className: 'fo-select', value: createForm.workspaceId,
                onChange: (event) => setCreateForm((prev) => ({ ...prev, workspaceId: event.currentTarget.value })),
              },
                h('option', { value: '' }, '不指定'),
                asArray(data && data.workspaces).map((workspace) => h('option', {
                  key: model.str(workspace.id) || model.str(workspace.key),
                  value: model.str(workspace.id),
                }, model.str(workspace.title) || model.str(workspace.path) || '未命名项目')),
              ),
            ),
            h('div', { className: 'fo-modal-actions' },
              h('button', { type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-variant': 'ghost', disabled: busy, onClick: () => setCreateOpen(false) }, '取消'),
              h('button', { type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-variant': 'primary', disabled: busy, onClick: submitCreate }, busy ? '创建中…' : '创建'),
            ),
          ),
        )
        : null,
      menu ? h(Menu, { React, h, menu, onRun: runMenu, onClose: () => setMenu(null) }) : null,
      logoPicker
        ? h('div', { className: 'fo-logo-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-label': '设置项目图标', onClick: () => setLogoPicker(null) },
          h('div', { className: 'fo-logo-pop', onClick: (event) => { if (event && event.stopPropagation) event.stopPropagation() } },
            h('div', { className: 'fo-logo-head' },
              h('span', { className: 'fo-logo-title' }, `项目图标 · ${ICON_IDS.length} 个`),
              h('span', { className: 'fo-logo-sub' }, model.str(logoPicker.title)),
              /* 构建号放这里：图标选择器是这次改动的核心，能直接确认是否加载了新包 */
              h('span', { className: 'fo-logo-build', title: '当前客户端构建' }, BUILD_LABEL),
            ),
            /* 搜索：英文 id 与中文别名都能搜（1400+ 图标直接铺出来找不到） */
            h('div', { className: 'fo-logo-search' },
              h('input', {
                className: 'fo-logo-input',
                type: 'text',
                value: logoQuery,
                placeholder: logoTab === 'icon' ? '搜索图标：代码 / 数据 / cloud / chart…' : '搜索 Emoji 分类…',
                'aria-label': '搜索图标',
                autoFocus: true,
                onChange: (event) => setLogoQuery(event.currentTarget.value),
                onKeyDown: (event) => { if (event.key === 'Escape') setLogoPicker(null) },
              }),
              h('div', { className: 'fo-logo-tabs', role: 'tablist' },
                h('button', { type: 'button', className: 'fo-logo-tab', 'data-active': logoTab === 'icon' ? '1' : '0', onClick: () => setLogoTab('icon') }, '图标'),
                h('button', { type: 'button', className: 'fo-logo-tab', 'data-active': logoTab === 'emoji' ? '1' : '0', onClick: () => setLogoTab('emoji') }, 'Emoji'),
              ),
            ),
            /* 按项目名推荐：打开就给出几个「像这个项目」的图标 */
            logoTab === 'icon' && !logoQuery.trim()
              ? h('div', { className: 'fo-logo-section' },
                h('span', { className: 'fo-logo-section-title' }, '按项目名推荐'),
                h('div', { className: 'fo-logo-grid' }, suggestIcons(logoPicker.title, 8).map((id) => h('button', {
                  key: `s-${id}`,
                  type: 'button',
                  className: 'fo-logo-cell',
                  title: iconLabel(id),
                  onClick: () => { applyLogo(`lucide:${id}`) },
                }, renderIcon({ h }, `lucide:${id}`, 18)))))
              : null,
            logoTab === 'icon'
              ? h('div', { className: 'fo-logo-section' },
                h('span', { className: 'fo-logo-section-title' }, logoQuery.trim() ? '搜索结果' : '全部图标（可搜索）'),
                h('div', { className: 'fo-logo-grid fo-logo-grid-scroll' }, searchIcons(logoQuery, 240).map((id) => h('button', {
                  key: id,
                  type: 'button',
                  className: 'fo-logo-cell',
                  title: iconLabel(id),
                  onClick: () => { applyLogo(`lucide:${id}`) },
                }, renderIcon({ h }, `lucide:${id}`, 18)))))
              : h('div', { className: 'fo-logo-section fo-logo-emoji-scroll' },
                searchEmojiGroups(logoQuery).map((group) => h('div', { key: group.key, className: 'fo-logo-emoji-group' },
                  h('span', { className: 'fo-logo-section-title' }, group.label),
                  h('div', { className: 'fo-logo-emoji-grid' }, group.items.map((ch) => h('button', {
                    key: `${group.key}-${ch}`,
                    type: 'button',
                    className: 'fo-logo-emoji-cell',
                    onClick: () => { applyLogo(`emoji:${ch}`) },
                  }, ch))))),
              ),
            h('div', { className: 'fo-logo-foot' },
              h('button', { type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-variant': 'ghost', 'data-action': 'logo-clear', onClick: () => { applyLogo('', '') } }, '清除（回到任务编号）'),
              h('button', { type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-action': 'logo-close', onClick: () => setLogoPicker(null) }, '关闭'),
            ),
          ))
        : null,
    )
    /* ① 容器查询的锚点放在外层：@container 只能样式化容器的后代，写在自己身上不生效
       （rail 落到底部当 dock 那条规则就吃这个亏）。 */
    return h('div', { className: 'fo-frame' }, panelNode)
  }
}

export default createOverviewPanel
