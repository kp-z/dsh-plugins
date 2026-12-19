/**
 * 任务卡渲染（DOM）—— 只把 taskCardModel 的模型拼成节点，不做业务判断。
 *
 * 与 panel.html 里 taskNode() 的关系：结构和类名 1:1 照搬（.task / .task-main /
 * .task-head / .task-meta / .chip / .badge / .task-actions …），所以面板原有 CSS
 * 只要套一层 `.tc-scope` 就能直接生效；关系画布把同样的类名映射到 `--tc-*` 变量。
 *
 * 事件一律来自 deps.handlers：没有对应 handler 的元素就渲染成不可点（span/disabled），
 * 不假装能点。这样「画布上没有同步/文档」不需要在渲染层写 if 业务分支。
 */

import * as commentsModule from './taskCardComments.js'

const str = (value) => (value == null ? '' : String(value))

/** 默认的建节点工具（测试里可注入自己的 el）。 */
const SVG_NS = 'http://www.w3.org/2000/svg'
/* 这几个标签必须走 createElementNS：用 createElement 建出来的是 HTML 未知元素，浏览器不会绘制，量出来是 0×0。 */
const SVG_TAGS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'text'])

function defaultEl(doc) {
  return function el(tag, attrs, children) {
    const svg = SVG_TAGS.has(String(tag).toLowerCase()) && typeof doc.createElementNS === 'function'
    const node = svg ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag)
    const map = attrs && typeof attrs === 'object' ? attrs : {}
    for (const key of Object.keys(map)) {
      const value = map[key]
      if (value == null || value === false) continue
      if (key === 'text') { node.textContent = str(value); continue }
      if (key === 'className' || key === 'class') { node.setAttribute('class', str(value)); continue }
      if (key === 'style' && typeof value === 'object') {
        for (const prop of Object.keys(value)) node.style.setProperty(prop, str(value[prop]))
        continue
      }
      node.setAttribute(key, value === true ? '' : str(value))
    }
    for (const child of [].concat(children == null ? [] : children)) {
      if (child == null || child === false) continue
      /* 字符串先包成文本节点：默认工厂要能接住 h('span', null, '已挂起') 这种写法。 */
      node.appendChild(child && typeof child === 'object' && child.nodeType ? child : doc.createTextNode(str(child)))
    }
    return node
  }
}

/**
 * 执行者图标的绝对地址。
 *
 * 不能直接写 /dsh-cove-task/... ：桌面外壳的页面 origin 是 dsh-app://app/，
 * 以 / 开头的路径会被解析成 dsh-app://dsh-cove-task/...（那条协议只服务 app 这个主机，必然 404）。
 * 按 document.baseURI 解析，Web 端（http://127.0.0.1:PORT/）结果不变。
 */
export function modelIconSrc(icon, deps) {
  const id = str(icon).trim()
  if (!id) return ''
  const path = '/dsh-cove-task/tasks/assets/models/' + id + '.svg'
  const doc = (deps && deps.document) || (typeof document !== 'undefined' ? document : null)
  try {
    const base = doc && doc.baseURI
    if (base) return new URL(path, base).href
  } catch (error) {
    /* 落回裸路径：浏览器按当前 origin 解析，Web 端是对的 */
  }
  return path
}

/**
 * 一组人/执行者前面的角色标记：一个 emoji（👤 负责人 / 👥 关注人 / 🧠 执行者）。
 * 模型里给什么 emoji 就画什么；没给就不画 —— 不再有第二套 SVG 线条图标，
 * 卡片上所有「前缀标记」（📅 📁 ⏰ ⏳）因此是同一种语言。
 */
function roleMark(h, group, ariaLabel) {
  const mark = h('span', {
    className: 'people-role-icon',
    tabindex: '0',
    'data-tip': group.tip,
    'aria-label': ariaLabel,
  })
  mark.textContent = group.emoji || ''
  return mark
}

/** 流程 1：Lark/飞书的小标志（IconPark lark，Apache-2.0），双翼分品牌青/蓝两色。 */
function larkLogo(h) {
  return h('span', { className: 'sess-lark', 'data-lark-logo': 'true', 'aria-hidden': 'true' }, [
    h('svg', { viewBox: '0 0 48 48', width: '7', height: '7', focusable: 'false' }, [
      h('path', {
        fill: '#00C9B1',
        d: 'M41.0716 5.99409L3.31071 16.5187L12.3856 25.8126L20.7998 25.9594L30.4827 16.5187C30.2266 15.9943 30.0985 15.5552 30.0985 15.2013C30.0985 14.4074 30.4104 13.7786 30.8947 13.333C31.7241 12.57 32.7222 12.4558 33.8889 12.9905L41.0716 5.99409Z',
      }),
      h('path', {
        fill: '#3370FF',
        d: 'M42.1021 6.72842L31.5775 44.4893L22.2836 35.4144L22.1367 27.0002L31.5115 17.4816C32.0195 17.8454 32.5743 18.0105 33.1759 17.9769C34.0784 17.9264 34.6614 17.3813 34.9349 17.0602C35.2083 16.7392 35.5293 16.2051 35.5025 15.4113C35.4847 14.8821 35.3109 14.3941 34.9812 13.9472L42.1021 6.72842Z',
      }),
    ]),
  ])
}

function resolveEl(deps) {
  if (deps && typeof deps.el === 'function') return deps.el
  const doc = (deps && deps.document) || (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new Error('renderTaskCard: 缺少 el() 或 document')
  return defaultEl(doc)
}

function addHandler(node, event, fn) {
  if (typeof node.addEventListener === 'function' && typeof fn === 'function') node.addEventListener(event, fn)
}

function renderTimeline(h, timeline) {
  const strip = h('div', {
    className: 'task-timeline' + (timeline.fill ? ' tl-fill' : ''),
    role: 'group',
    title: '',
    'aria-label': timeline.summary,
  })
  const label = h('strong')
  const detail = h('span')
  /* [02] 用原生顶层浮层绕过画布双层裁剪，保留卡片主题变量，也不参与卡片测量。 */
  const tip = h('div', { className: 'tl-tip', popover: 'auto', role: 'tooltip' }, [label, detail])
  let activeCell = null
  addHandler(tip, 'beforetoggle', (event) => {
    if (event.newState !== 'closed') return
    activeCell?.setAttribute('aria-expanded', 'false')
    activeCell = null
  })

  function show(button, cell) {
    label.textContent = cell.label
    detail.textContent = cell.detail || ''
    if (!activeCell) tip.showPopover()
    else activeCell.setAttribute('aria-expanded', 'false')
    activeCell = button
    button.setAttribute('aria-expanded', 'true')

    const bounds = button.getBoundingClientRect()
    const card = strip.getBoundingClientRect()
    const viewport = button.ownerDocument.documentElement
    const left = Math.max(8, Math.min(bounds.left, card.right - tip.offsetWidth, viewport.clientWidth - tip.offsetWidth - 8))
    const top = bounds.bottom + tip.offsetHeight + 8 <= viewport.clientHeight
      ? bounds.bottom : Math.max(8, bounds.top - tip.offsetHeight)
    tip.style.setProperty('left', left + 'px')
    tip.style.setProperty('top', top + 'px')
  }

  /* [03] 一条轨道只占一个 Tab 停靠点；键盘和点击留在色带，不触发画布开会话或拖动。 */
  let tabIndex = 0
  function selectCell(index) {
    const button = buttons[index]
    buttons[tabIndex].tabIndex = -1
    button.tabIndex = 0
    tabIndex = index
    show(button, timeline.cells[index])
  }
  const buttons = timeline.cells.map((cell, index) => {
    const button = h('button', {
      type: 'button',
      className: 'tl-cell tl-' + cell.state + (cell.forecast ? ' tl-' + cell.forecast : '') + (index === timeline.splitAt ? ' tl-split' : ''),
      tabindex: index === 0 ? '0' : '-1',
      'aria-label': [cell.label, cell.detail].filter(Boolean).join('。'),
      'aria-expanded': 'false',
    })
    addHandler(button, 'pointerdown', (event) => event.stopPropagation())
    addHandler(button, 'pointerenter', (event) => { if (event.pointerType !== 'touch') show(button, cell) })
    addHandler(button, 'pointerleave', () => {
      if (activeCell === button && button.ownerDocument.activeElement !== button) tip.hidePopover()
    })
    addHandler(button, 'focus', () => selectCell(index))
    addHandler(button, 'blur', () => { if (activeCell === button) tip.hidePopover() })
    addHandler(button, 'click', (event) => { event.stopPropagation(); show(button, cell) })
    addHandler(button, 'keydown', (event) => {
      event.stopPropagation()
      if (event.key === 'Escape') {
        if (!activeCell) return
        event.preventDefault()
        tip.hidePopover()
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        const nextIndex = index + (event.key === 'ArrowRight' ? 1 : -1)
        const next = buttons[nextIndex]
        if (!next) return
        next.focus()
        /* [04] 未获焦 iframe 会更新 activeElement，却不一定派发 focus。 */
        if (activeCell !== next || tabIndex !== nextIndex) selectCell(nextIndex)
      }
    })
    strip.appendChild(button)
    return button
  })
  strip.appendChild(tip)
  return strip
}

/**
 * @param {object} model buildTaskCardModel() 的输出
 * @param {object} deps
 *   - el(tag, attrs, children?) 自定义建节点（默认用 document）
 *   - handlers: {
 *       priority(model), session(model), openTask(model),
 *       chip: { start, end, schedule, eta, workspace },
 *       action: { start, bind, complete, docs, sync, comments, suspend, more },
 *       doc(model, doc), docEdit?, docUnbind?,
 *     }
 * @returns 根节点（class="task"）
 */
export function renderTaskCard(model, deps) {
  const h = resolveEl(deps)
  const handlers = (deps && deps.handlers) || {}
  const chipHandlers = handlers.chip || {}
  const actionHandlers = handlers.action || {}
  const m = model && typeof model === 'object' ? model : {}
  const task = (deps && deps.task) || { id: m.id, no: m.no, title: m.title }

  const root = h('div', {
    className: 'task' + (m.isCurrent ? ' task-current' : '') + (m.suspended ? ' is-suspended' : ''),
    'data-tone': '1',
    'data-priority': m.priority && m.priority.value ? m.priority.value : null,
    'aria-current': m.isCurrent ? 'true' : null,
    'data-session': m.session ? m.session.id : null,
  })
  const body = h('div', { className: 'task-body' })
  const main = h('div', { className: 'task-main' })

  /* ---- 标题行：优先级徽标 + 标题 + 会话胶囊 + 已挂起 ---- */
  const head = h('div', { className: 'task-head' })
  const prio = m.priority || {}
  /* 流程 2：原生面板收到活动流时原地更新这两个节点。 */
  const activityTask = m.session ? m.id : null
  const prioCls = 'prio' + (prio.value ? '' : ' prio-empty') + (prio.running ? ' is-running' : prio.unread ? ' is-unread' : '')
  const prioTitle = (prio.value ? '优先级 ' + prio.value : '未设置优先级')
    + (prio.running ? ' · 正在运行' : prio.unread ? ' · 运行结束，尚未查看' : '')
    + (typeof handlers.priority === 'function' ? '（点击修改优先级）' : '')
  if (typeof handlers.priority === 'function') {
    const btn = h('button', {
      type: 'button',
      className: prioCls,
      'data-value': prio.value || null,
      'data-activity-task': activityTask,
      title: prioTitle,
      'aria-label': prioTitle,
    }, null)
    btn.textContent = prio.value || '--'
    addHandler(btn, 'click', (event) => {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
      /* 第三个参数是锚点：宿主弹菜单时要用它定位 */
      handlers.priority(task, prio.value, btn)
    })
    head.appendChild(btn)
  } else {
    const span = h('span', { className: prioCls, 'data-value': prio.value || null, 'data-activity-task': activityTask, title: prioTitle, 'aria-label': prioTitle }, null)
    span.textContent = prio.value || '--'
    head.appendChild(span)
  }

  const title = h('div', { className: 'task-title', title: m.title }, null)
  title.textContent = str(m.title)
  if (typeof handlers.openTask === 'function') {
    addHandler(title, 'click', () => handlers.openTask(task))
  }
  if (typeof handlers.renameTitle === 'function') {
    addHandler(title, 'dblclick', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault()
      handlers.renameTitle(task, title, head)
    })
  }
  head.appendChild(title)

  if (m.session) {
    const s = m.session
    const sessCls = 'sess-inline' + (s.running ? ' is-running' : '')
    const larkSynced = s.larkSynced === true
    const label = '会话 ' + s.id + (str(s.workspacePath) ? ' · ' + str(s.workspacePath) : '') + (s.running ? '（正在运行）' : s.waiting ? (task.sessionState?.pending === 'approval' ? '（等你审批）' : '（等你回话）') : s.unread ? '（运行结束，尚未查看）' : s.alive ? '' : '（未加载）') + (larkSynced ? '（已同步到 Lark）' : '') + '（点击打开）'
    if (typeof handlers.session === 'function') {
      const chip = h('button', { type: 'button', className: sessCls, 'data-session': s.id, 'data-activity-task': activityTask, 'data-lark-synced': larkSynced ? 'true' : null, title: label, 'aria-label': label })
      chip.appendChild(larkSynced ? larkLogo(h) : h('span', { className: 'lamp lamp-' + s.lamp }))
      chip.appendChild(h('span', null, s.label))
      addHandler(chip, 'click', () => handlers.session(task, s.id, chip))
      if (typeof handlers.sessionTip === 'function') {
        addHandler(chip, 'mouseenter', () => handlers.sessionTip(task, s.id, chip))
        addHandler(chip, 'focus', () => handlers.sessionTip(task, s.id, chip))
      }
      if (typeof handlers.sessionTipHide === 'function') {
        addHandler(chip, 'mouseleave', () => handlers.sessionTipHide())
        addHandler(chip, 'blur', () => handlers.sessionTipHide())
      }
      head.appendChild(chip)
    } else {
      const chip = h('span', { className: sessCls, 'data-session': s.id, 'data-activity-task': activityTask, 'data-lark-synced': larkSynced ? 'true' : null, title: label, 'aria-label': label })
      chip.appendChild(larkSynced ? larkLogo(h) : h('span', { className: 'lamp lamp-' + s.lamp }))
      chip.appendChild(h('span', null, s.label))
      head.appendChild(chip)
    }
  }
  if (m.suspended) head.appendChild(h('span', { className: 'hint', title: '任务已挂起' }, '已挂起'))
  main.appendChild(head)

  if (m.timeline?.cells.length) main.appendChild(renderTimeline(h, m.timeline))

  /* ---- 信息行：徽标 + 人 + chips ---- */
  const meta = h('div', { className: 'task-meta' })
  if (m.due) meta.appendChild(h('span', { className: 'due' }, m.due))
  for (const badge of m.badges || []) {
    meta.appendChild(h('span', { className: badge.cls || 'badge', title: badge.title || null }, badge.label))
  }
  for (const group of m.people || []) {
    const box = h('span', { className: 'people-group', role: 'group', 'aria-label': group.label })
    box.appendChild(roleMark(h, group, group.label + '，' + (group.items.length + group.more) + ' 人'))
    for (const person of group.items) {
      const av = h('span', {
        className: 'avatar' + (person.anon ? ' is-anon' : ''),
        tabindex: '0',
        'data-tip': person.tip,
        'aria-label': person.ariaLabel,
      })
      if (person.avatar) {
        /* 有真头像就不显示首字（先不把首字放进节点，避免 textContent 清子节点时的差异）。 */
        const img = h('img', { src: person.avatar, alt: '', loading: 'lazy' })
        if (typeof img.addEventListener === 'function') {
          /* 头像 URL 过期或被拦时退回首字/人形，别在卡片上留一张破图。 */
          img.addEventListener('error', () => {
            if (img.parentNode === av && typeof av.removeChild === 'function') av.removeChild(img)
            av.textContent = person.anon ? '' : person.initial
          })
        }
        av.appendChild(img)
      } else {
        av.textContent = person.initial
      }
      box.appendChild(av)
    }
    if (group.more > 0) {
      box.appendChild(h('span', {
        className: 'avatar more',
        text: '+' + group.more,
        tabindex: '0',
        'aria-label': group.label + '，另有 ' + group.more + ' 人',
        'data-tip': group.label + '：' + group.moreTip,
      }))
    }
    meta.appendChild(box)
  }
  /* 执行者：和负责人同一行、同一个形状（前面一枚角色图标 + 后面叠放的 logo）。
     只画图标不带文字（名字进悬停提示），多个时靠负外边距叠压（见 taskCardStyles）。 */
  const executors = m.executors
  if (executors && executors.items.length) {
    const box = h('span', { className: 'people-group is-executor', role: 'group', 'aria-label': executors.label, 'data-tip': executors.tip })
    box.appendChild(roleMark(h, executors, executors.label + '，' + executors.items.length + ' 个'))
    for (const item of executors.items) {
      const av = h('span', {
        className: 'avatar is-executor-logo',
        tabindex: '0',
        'data-tip': item.name,
        'aria-label': '执行者：' + item.name,
      })
      const src = modelIconSrc(item.icon, deps)
      const imageSrc = item.avatar || src
      if (imageSrc) {
        const img = h('img', { src: imageSrc, alt: '', loading: 'lazy' })
        if (typeof img.addEventListener === 'function') {
          /* 图标或头像坏了就留空框，不回退成首字母。 */
          img.addEventListener('error', () => {
            if (img.parentNode === av && typeof av.removeChild === 'function') av.removeChild(img)
          })
        }
        av.appendChild(img)
      }
      box.appendChild(av)
    }
    meta.appendChild(box)
  }
  for (const chip of m.chips || []) {
    const handler = chip.action && typeof chipHandlers[chip.action] === 'function' ? chipHandlers[chip.action] : null
    const attrs = {
      className: chip.cls || 'chip',
      title: chip.title || null,
      'aria-label': chip.label,
    }
    if (handler) {
      const btn = h('button', Object.assign({ type: 'button' }, attrs, { 'aria-disabled': chip.disabled === true ? 'true' : 'false' }))
      btn.appendChild(h('span', null, chip.label))
      for (const part of chip.parts || []) btn.appendChild(h('span', { className: part.cls }, part.text))
      addHandler(btn, 'click', (event) => {
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
        handler(task, chip.key, btn)
      })
      meta.appendChild(btn)
    } else {
      /* 有动作但没 handler（比如画布上不给切换工作区）：渲染成不可点的 span，并明确 aria-disabled。 */
      const span = h('span', chip.action ? Object.assign({}, attrs, { 'aria-disabled': 'true' }) : attrs)
      span.appendChild(h('span', null, chip.label))
      for (const part of chip.parts || []) span.appendChild(h('span', { className: part.cls }, part.text))
      meta.appendChild(span)
    }
  }
  main.appendChild(meta)

  /* ---- 文档行：只有有文档才出现 ---- */
  if ((m.docs || []).length) {
    const docs = h('div', { className: 'task-docs' })
    for (const doc of m.docs) {
      const group = h('span', { className: 'doc-chip-group' })
      const open = h('button', {
        type: 'button',
        className: 'chip chip-doc doc-open',
        title: doc.url,
        'aria-label': '打开文档 ' + doc.label,
      }, '📄 ' + doc.label)
      if (typeof handlers.doc === 'function') addHandler(open, 'click', () => handlers.doc(task, doc))
      else open.setAttribute('aria-disabled', 'true')
      group.appendChild(open)
      if (typeof handlers.docEdit === 'function') {
        const pen = h('button', { type: 'button', className: 'doc-tool', text: '✎', title: '改文档链接（改完立刻同步到飞书「文档」字段）' })
        addHandler(pen, 'click', () => handlers.docEdit(task, doc, pen))
        group.appendChild(pen)
      }
      if (typeof handlers.docUnbind === 'function') {
        const del = h('button', { type: 'button', className: 'doc-tool doc-tool-del', text: '✕', title: '从这条任务解绑（不删除飞书里的文档）' })
        addHandler(del, 'click', () => handlers.docUnbind(task, doc, del))
        group.appendChild(del)
      }
      docs.appendChild(group)
    }
    /* 面板的「＋ 文档」在「文档」菜单里，不在卡片行上，这里不渲染（避免结构漂移）。 */
    main.appendChild(docs)
  }

  /* ---- 错误块：工作区没登记 / 任务本身报错 ---- */
  if (m.workspaceError) {
    const box = h('div', { className: 'task-err' })
    box.appendChild(h('span', null, m.workspaceError.text))
    if (m.workspaceError.canRegister && typeof handlers.workspaceRegister === 'function') {
      const btn = h('button', { type: 'button', className: 'btn btn-ghost btn-xs' }, '登记为工作区')
      addHandler(btn, 'click', () => handlers.workspaceRegister(task))
      box.appendChild(btn)
    }
    main.appendChild(box)
  }
  if (m.error) main.appendChild(h('div', { className: 'task-err', text: m.error }))

  /* ---- 动作行 ---- */
  const actions = h('div', { className: 'task-actions' })
  for (const action of m.actions || []) {
    if (action.slot === 'end') continue
    const handler = typeof actionHandlers[action.key] === 'function' ? actionHandlers[action.key] : null
    if (!handler) continue
    const btn = h('button', {
      type: 'button',
      className: action.cls || 'task-text-action',
      title: action.title || null,
      disabled: action.disabled === true ? 'disabled' : null,
    }, action.label)
    addHandler(btn, 'click', () => handler(task, btn))
    actions.appendChild(btn)
  }
  /* 宿主自己的控件（评论、挂起）：卡片只负责留位置，具体节点由宿主构造。 */
  for (const extra of deps && deps.extraActions ? deps.extraActions : []) {
    if (extra && extra.node && extra.slot !== 'after-spacer') actions.appendChild(extra.node)
  }
  actions.appendChild(h('span', { className: 'task-action-spacer' }))
  for (const action of m.actions || []) {
    if (action.slot !== 'end') continue
    const handler = typeof actionHandlers[action.key] === 'function' ? actionHandlers[action.key] : null
    if (!handler) continue
    const btn = h('button', { type: 'button', className: action.cls || 'task-text-action', title: action.title || null, 'aria-label': action.key === 'more' ? '更多任务操作' : action.label }, action.label)
    addHandler(btn, 'click', () => handler(task, btn))
    actions.appendChild(btn)
  }
  for (const extra of deps && deps.extraActions ? deps.extraActions : []) {
    if (extra && extra.node && extra.slot === 'after-spacer') actions.appendChild(extra.node)
  }

  /* ---- 评论区：只有宿主显式给了评论 handler 才渲染（画布模式默认不给） ---- */
  if (m.comments && handlers.comments && typeof handlers.comments === 'object') {
    const { renderCardComments } = commentsModule
    body.appendChild(renderCardComments(m.comments, { el: h, handlers: handlers.comments }))
  }

  const actionCount = actions.childNodes ? actions.childNodes.length : actions.children.length
  if (actionCount > 1) {
    body.appendChild(main)
    body.appendChild(actions)
  } else {
    body.appendChild(main)
  }
  /* 宿主自己的区块（比如面板的评论区）：卡片不管内容，只负责挂上去。 */
  for (const extra of deps && deps.extraBody ? deps.extraBody : []) {
    if (extra) body.appendChild(extra)
  }
  root.appendChild(body)
  return root
}

export default renderTaskCard
