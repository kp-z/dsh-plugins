/**
 * 飞书任务集 · 关系图几何层（纯函数）
 *
 * 输入 `{tasks, relations, groups, workspaces, scope}` → 输出可以直接喂给 SVG 的
 * `{graphs[], nodes, edges, bands, width, height}`。
 *
 * 关键设计（task-13 起；task-18 把坐标交给 graph/engine.js）：
 * - **一个自定义目录 = 恰好一张画布、一套坐标系，且不再按项目分块**：目录内的全部任务
 *   在这里先算出结构（节点/边/ghost/图例）与一份保底坐标；**实际坐标由 GraphView 在筛掉不可见
 *   任务后再调用 relayoutGraph 重排**（连通分量 + 孤立网格 + 紧凑打包），避免预留空位。
 *   项目身份由**节点分色**（`colorRef` → --fo-deco-N）与**图头图例**（`legend`）承担。
 * - 泳道（bands）已废弃：返回值里保留 `bands: []` 只是为了让形状稳定，组件不再画泳道。
 * - scope=all：每个目录一张图（graphs[] 多张）；scope=group：恰好一张；scope=project：
 *   恰好一张且只含该项目任务。
 * - 边的端点只要有一个不在本图的可见任务里，就补一个 **ghost 节点**（kind:'ghost'）：
 *   任务表里根本没有这个 id → `missing:true`（真缺失）；任务存在但属于别的目录 → `missing:false`
 *   （组外锚点）。这样依赖方向不会断链。
 * - 几何不变量：节点两两不重叠、都在 `[0,width]×[0,height]` 内；band 也不越界。
 *   all 模式下各图的 y 是**全局累加**的（graphs[i].top/height 是本图的纵向切片），
 *   所以把所有图的节点拼起来看也不重叠。
 *
 * 纯 ESM、零副作用、任何输入都不抛。
 */

import {
  GROUP_PREFIX,
  arr,
  collapse,
  isObj,
  lanesForScope,
  measure,
  normScope,
  normalizeEdges,
  num,
  rank,
  refsOf,
  stateOf,
  statsOf,
  str,
  suspendedOf,
  taskNo,
  titleHints,
  truncateTitle,
  workspaceOf,
} from './model.js'

/** 几何口径：间距/圆角与宿主列表页同量级，节点尺寸按「放得下 T编号 + 标题 + 一行元信息」定。 */
export const GEOMETRY = {
  /** 节点卡片宽：与飞书任务卡同一个语言（标题行 + 徽标行 + 页脚行），横向放得下 19 个汉字。 */
  /* 画布卡片宽度：340 时标题/元信息容易挤到换行，放宽到 420（仍是 1:1 真实卡片）。 */
  NODE_W: 420,
  NODE_H: 84,
  GAP_X: 56,
  GAP_Y: 14,
  PAD: 20,
  /** 标题预算（measure 口径：一个汉字 1、一个 ASCII 0.56）。238px / 12.5px 字号 ≈ 19 */
  TITLE_WIDTH: 19,
  /** 拖动吸附网格：与参考站 WorkflowEditor 的 GRID_SIZE 一致，也是画布格线间距（--fo-grid-size）。 */
  GRID: 40,
}

/**
 * 节点卡片内部口径（task-15：参考项目 workflow 式的「左动作列 | 中信息 | 右状态」三段结构）。
 *
 * 坐标系是**节点局部**的：`cardGeometry(node)` 把 node.x/node.y 也算进去，返回各处可直接喂给
 * SVG 的绝对坐标。这样纯函数层就能断言「三段不重叠 / 动作列留够 / 都在卡片内」，
 * 组件只负责把 svg rect / text / path 摆到这些坐标上（拖动时用新位置重算一次即可）。
 */
export const CARD = {
  /** 与面板里的任务卡同一套：1px 描边、9px 圆角、7/10 内边距。 */
  RADIUS: 12,
  BORDER: 1,
  PAD_X: 10,
  PAD_Y: 7,
  /** 三行的顶边（相对卡片左上角）：优先级+标题 / 徽标 / 页脚（编号 + 动作）。 */
  ROW_TITLE: 7,
  ROW_META: 32,
  ROW_FOOT: 58,
  ROW_H: 18,
  /** 标题基线（行内垂直居中）。 */
  TITLE_BASELINE: 21,
  /** 徽标（状态 / 计数 / 项目）高 18、圆角 5，和面板 .badge 一致。 */
  BADGE_H: 18,
  BADGE_RADIUS: 5,
  /** 优先级徽标：与面板 .prio 同尺寸（最小 26-28 宽、18 高、圆角 5）。 */
  PRIO_W: 26,
  PRIO_H: 18,
  /** 会话胶囊：与面板 .sess-inline 同形（16 高、全圆角）。 */
  SESSION_W: 58,
  SESSION_H: 16,
  SESSION_RADIUS: 8,
  /** 页脚右侧两个动作按钮（20×20）。 */
  ACTION_SIZE: 20,
  ACTION_GAP: 4,
  ACTION_RADIUS: 6,
  ACTION_RESERVE: 44,
  /** 间距。 */
  COL_GAP: 8,
  CHIP_GAP: 5,
  /** meta 行的截断预算（measure 口径）。 */
  META_WIDTH: 20,
}

/** 吸附到网格（参考站 `Math.round(v / GRID_SIZE) * GRID_SIZE`；GRID=40）。 */
export function snapToGrid(value, grid) {
  const step = num(grid, GEOMETRY.GRID) > 0 ? num(grid, GEOMETRY.GRID) : GEOMETRY.GRID
  return Math.round(num(value, 0) / step) * step
}

/**
 * 节点卡片几何：三行结构（与面板任务卡一致，不做简化）。
 *   row1 优先级徽标 + 标题 + 会话胶囊
 *   row2 状态 / 前置 / 后置 / 时间 / 项目 徽标
 *   row3 编号 + 右侧动作按钮
 * ghost 没有优先级、会话与动作，三行收成标题 + 徽标。
 */
export function cardGeometry(node) {
  const n = isObj(node) ? node : {}
  const x = num(n.x, 0)
  const y = num(n.y, 0)
  const w = num(n.w, GEOMETRY.NODE_W)
  const h = num(n.h, GEOMETRY.NODE_H)
  const ghost = n.ghost === true
  const hasSession = !ghost && !!str(n.sessionId)
  const hasPrio = !ghost && /^P[0-3]$/.test(str(n.priority))
  const prio = hasPrio
    ? { x: x + CARD.PAD_X, y: y + CARD.ROW_TITLE, w: CARD.PRIO_W, h: CARD.PRIO_H, radius: CARD.BADGE_RADIUS }
    : null
  const session = hasSession
    ? { x: x + w - CARD.PAD_X - CARD.SESSION_W, y: y + CARD.ROW_TITLE, w: CARD.SESSION_W, h: CARD.SESSION_H, radius: CARD.SESSION_RADIUS }
    : null
  const titleX = x + CARD.PAD_X + (prio ? CARD.PRIO_W + CARD.CHIP_GAP : 0)
  const titleRight = session ? session.x - CARD.COL_GAP : x + w - CARD.PAD_X
  const actionX = x + w - CARD.PAD_X - CARD.ACTION_SIZE
  const actionY = y + CARD.ROW_FOOT
  const buttons = ghost ? [] : [
    { key: 'open', x: actionX - CARD.ACTION_SIZE - CARD.ACTION_GAP, y: actionY, w: CARD.ACTION_SIZE, h: CARD.ACTION_SIZE, radius: CARD.ACTION_RADIUS },
    { key: 'focus', x: actionX, y: actionY, w: CARD.ACTION_SIZE, h: CARD.ACTION_SIZE, radius: CARD.ACTION_RADIUS },
  ]
  const footRight = ghost ? x + w - CARD.PAD_X : actionX - CARD.ACTION_SIZE - CARD.ACTION_GAP - CARD.COL_GAP
  return {
    x, y, w, h, ghost,
    radius: CARD.RADIUS,
    border: CARD.BORDER,
    prio,
    title: {
      x: titleX,
      right: titleRight,
      w: Math.max(24, titleRight - titleX),
      baseline: y + CARD.TITLE_BASELINE,
    },
    session,
    meta: {
      x: x + CARD.PAD_X,
      right: ghost ? x + w - CARD.PAD_X : x + w - CARD.PAD_X,
      w: Math.max(24, w - CARD.PAD_X * 2),
      y: y + CARD.ROW_META,
      h: CARD.BADGE_H,
    },
    foot: {
      x: x + CARD.PAD_X,
      right: footRight,
      y: y + CARD.ROW_FOOT,
      h: CARD.ROW_H,
      baseline: y + CARD.ROW_FOOT + 13,
    },
    action: {
      h: CARD.ACTION_SIZE,
      size: CARD.ACTION_SIZE,
      gap: CARD.ACTION_GAP,
      radius: CARD.ACTION_RADIUS,
      buttons,
    },
  }
}

/** 状态胶囊里那两三个字（大写口径，与参考站右栏的 RUN/OK/WAIT 同量级）。 */
export function statusLabel(node) {
  const n = isObj(node) ? node : {}
  if (n.ghost === true || n.state === 'ghost') return n.missing === true ? '缺失' : '组外'
  if (n.state === 'done') return '完成'
  if (n.state === 'blocked') return '阻塞'
  if (n.state === 'suspended') return '挂起'
  return '就绪'
}

/** 一个任务 → 结构化节点；x/y/列/泳道由摆位阶段填。 */
export function nodeOf(task, options) {
  const o = isObj(options) ? options : {}
  const t = isObj(task) ? task : {}
  const id = str(t.id)
  const title = truncateTitle(collapse(t.title) || id, o.titleWidth ?? GEOMETRY.TITLE_WIDTH)
  const ws = workspaceOf(t)
  const state = stateOf(t)
  return {
    key: `task:${id}`,
    id,
    kind: 'task',
    ghost: false,
    missing: false,
    role: '',
    label: title.text,
    fullTitle: title.full,
    truncated: title.truncated,
    no: taskNo(t),
    /* 本地任务没有飞书编号：卡片用它显示「本地」而不是「任务」。 */
    origin: t.origin === 'local' ? 'local' : 'feishu',
    done: t.done === true,
    blocked: state === 'blocked',
    ready: state === 'open',
    suspended: state === 'suspended',
    started: t.started === true,
    state,
    sessionId: str(t.sessionId),
    priority: /^P[0-3]$/.test(str(t.priority)) ? str(t.priority) : '',
    workspaceKey: ws.key,
    workspaceLabel: ws.label,
    workspacePath: ws.path,
    refs: refsOf(t),
    w: GEOMETRY.NODE_W,
    h: GEOMETRY.NODE_H,
    x: 0,
    y: 0,
    depth: 0,
    column: 0,
    subColumn: 0,
    row: 0,
    graphKey: '',
    colorRef: null,
  }
}

/**
 * 本图之外的关系端点 → ghost 节点。
 * `missing:true` = 任务表里压根没有这个 id（真缺失依赖）；
 * `missing:false` = 任务存在、只是不在本图的分组里（跨目录锚点）。
 */
export function ghostNode(id, graphKey, known, role, hints, options) {
  const o = isObj(options) ? options : {}
  const hit = known && known.get ? known.get(id) || null : null
  const hintTitle = hints && hints.get ? hints.get(id) || '' : ''
  const title = truncateTitle(hit ? (collapse(hit.title) || id) : (hintTitle || id), o.titleWidth ?? GEOMETRY.TITLE_WIDTH)
  const ws = hit ? workspaceOf(hit) : { key: '', label: '' }
  return {
    key: `ghost:${graphKey}:${role}:${id}`,
    id,
    kind: 'ghost',
    ghost: true,
    missing: !hit,
    role,
    label: title.text,
    fullTitle: title.full,
    truncated: title.truncated,
    no: hit ? taskNo(hit) : 0,
    done: !!hit && hit.done === true,
    blocked: false,
    ready: false,
    suspended: !!hit && suspendedOf(hit),
    started: false,
    state: 'ghost',
    sessionId: hit ? str(hit.sessionId) : '',
    workspaceKey: ws.key,
    workspaceLabel: ws.label,
    workspacePath: hit ? str(hit.workspacePath) : '',
    refs: hit ? refsOf(hit) : { predecessors: [], successors: [], sourceTasks: [], derivedTasks: [], blockedBy: [] },
    w: GEOMETRY.NODE_W,
    h: GEOMETRY.NODE_H,
    x: 0,
    y: 0,
    depth: 0,
    column: 0,
    subColumn: 0,
    row: 0,
    graphKey,
    colorRef: null,
  }
}

/** 组内分层：只用 depends_on 定层；有环也不抛，把环上的节点沉到最后一列。 */
export function depthOf(ids, edges) {
  const inLane = new Set(ids)
  const depth = new Map()
  const indeg = new Map()
  const out = new Map()
  ids.forEach((id) => { depth.set(id, 0); indeg.set(id, 0); out.set(id, []) })
  edges.forEach((edge) => {
    if (edge.kind !== 'depends_on') return
    if (!inLane.has(edge.from) || !inLane.has(edge.to)) return
    out.get(edge.from).push(edge.to)
    indeg.set(edge.to, indeg.get(edge.to) + 1)
  })
  const queue = ids.filter((id) => indeg.get(id) === 0)
  let settled = 0
  for (let i = 0; i < queue.length; i += 1) {
    settled += 1
    const cur = queue[i]
    out.get(cur).forEach((next) => {
      if (depth.get(next) < depth.get(cur) + 1) depth.set(next, depth.get(cur) + 1)
      indeg.set(next, indeg.get(next) - 1)
      if (indeg.get(next) === 0) queue.push(next)
    })
  }
  if (settled < ids.length) {
    let max = 0
    depth.forEach((value) => { if (value > max) max = value })
    ids.forEach((id) => { if (indeg.get(id) > 0) depth.set(id, max + 1) })
  }
  return depth
}

/** 正交折线：右缘出发 → 横向 → 纵向 → 目标左缘；同列/回折时绕右侧再折回。 */
export function edgePath(a, b) {
  const x1 = Math.round(a.x + a.w)
  const y1 = Math.round(a.y + a.h / 2)
  let x2 = Math.round(b.x)
  const y2 = Math.round(b.y + b.h / 2)
  if (x2 - x1 < 24) {
    const endX = Math.round(b.x + b.w)
    const bend = Math.max(x1, endX) + 22
    return { path: `M${x1} ${y1} H${bend} V${y2} H${endX}`, x1, y1, x2: endX, y2 }
  }
  const mid = Math.round(x1 + Math.max(20, (x2 - x1) / 2))
  return { path: `M${x1} ${y1} H${mid} V${y2} H${x2}`, x1, y1, x2, y2 }
}

function emptyGraph(key, label) {
  return {
    key,
    id: '',
    label,
    name: label,
    kind: 'empty',
    custom: true,
    ungrouped: false,
    singleProject: false,
    scopeId: '',
    index: 0,
    projects: [],
    missingMembers: [],
    tasks: [],
    taskCount: 0,
    nodes: [],
    edges: [],
    bands: [],
    legend: [],
    width: GEOMETRY.PAD * 2,
    height: GEOMETRY.PAD * 2,
    top: 0,
    stats: statsOf([], []),
  }
}

/**
 * 卡片高度估算（DOM 卡的节点框用）。
 *
 * 画布上的节点现在是真实 DOM 卡片（foreignObject），内容行数不固定：chips 多少、有没有文档行
 * 都会改变高度。布局在浏览器里量不到 DOM，所以用一个保守估算，**同一张图取最大值**，
 * 让整张画布的节点等高（等高比参差好看，也不会因为估算偏小压住下一行）。
 */
export function estimateCardHeight(task) {
  const t = isObj(task) ? task : {}
  const chips = []
  if (str(t.listName)) chips.push('list')
  if (isObj(t.meta) && str(t.meta.trigger)) chips.push('trigger')
  if (str(t.start) && !(isObj(t.schedule) && str(t.schedule.nextText))) chips.push('start')
  if (str(t.end)) chips.push('end')
  chips.push('schedule', 'eta')
  if (isObj(t.delayAttribution) && str(t.delayAttribution.reason)) chips.push('attribution')
  const fields = arr(t.customFields).filter((field) => isObj(field) && str(field.value) && str(field.name) !== '优先级')
  chips.push(...fields.slice(0, 4).map((field, i) => 'field' + i))
  if (str(t.workspaceTitle) || str(t.workspaceName)) chips.push('workspace')
  const badges = 1 /* 状态 */ + (t.done === true ? 1 : 0) + (t.isNew === true ? 1 : 0) + (t.isMilestone === true ? 1 : 0)
  /* chips 实际比 64px 宽（中文 + padding），一行按 3 个估；行高 19。宁可高估也不能低估（低估会裁掉内容）。 */
  const perRow = 3
  const lines = Math.max(1, Math.ceil((chips.length + badges) / perRow))
  let height = 16 /* 上下 padding */ + 24 /* 标题行 */ + lines * 19
  if (arr(t.docs).length) height += 28
  /* 画布卡片没有动作行（P1 之后去掉「打开会话 / 聚焦」），不再预留 34px。 */
  /* 挂起状态额外挂一行「已挂起」提示 */
  if (isObj(t.suspension) && t.suspension.active === true) height += 16
  height += 12 /* 缓冲：字体/换行差异 */
  /* 84 是 SVG 几何的最小值；DOM 卡片还有标题/徽标/页脚三行，至少给到 120，
     否则内容会被压到看不见（用户反馈过卡片 header 消失）。 */
  return Math.max(120, Math.min(260, Math.round(height)))
}

/** 一张图（= 一个目录 / 一个项目）的全部几何。originY 让多图在同一画布里纵向累加。 */
export function buildGraph(lane, edges, known, hints, index, originY, options) {
  const o = isObj(options) ? options : {}
  const g = GEOMETRY
  const tasks = arr(lane.tasks)
  const nodes = tasks.map((task) => nodeOf(task, o))
  /* 节点等高：取这张图里最高的一张卡（DOM 卡内容行数不固定）。 */
  const nodeH = Math.max(GEOMETRY.NODE_H, ...tasks.map((task) => estimateCardHeight(task)))
  nodes.forEach((node) => { node.h = nodeH })
  const ids = new Set(nodes.map((node) => node.id))
  const graphKey = lane.key

  const laneEdges = []
  const extPred = []
  const extSucc = []
  const seenPred = new Set()
  const seenSucc = new Set()
  edges.forEach((edge) => {
    const fromIn = ids.has(edge.from)
    const toIn = ids.has(edge.to)
    if (!fromIn && !toIn) return
    laneEdges.push(edge)
    if (!fromIn && !seenPred.has(edge.from)) { seenPred.add(edge.from); extPred.push(edge.from) }
    if (!toIn && !seenSucc.has(edge.to)) { seenSucc.add(edge.to); extSucc.push(edge.to) }
  })

  const ghosts = []
  const ghostByKey = new Map()
  const ghostFor = (id, role) => {
    const key = `${role}:${id}`
    let ghost = ghostByKey.get(key)
    if (!ghost) {
      ghost = ghostNode(id, graphKey, known, role, hints, o)
      ghostByKey.set(key, ghost)
      ghosts.push(ghost)
    }
    return ghost
  }
  extPred.forEach((id) => ghostFor(id, 'predecessor'))
  extSucc.forEach((id) => ghostFor(id, 'successor'))

  const all = nodes.concat(ghosts)
  /* ghost 也跟同一张图等高：虚线框比实卡矮一截会显得错位。 */
  all.forEach((node) => { node.h = nodeH })
  const depth = depthOf(all.map((node) => node.id), laneEdges)
  all.forEach((node) => {
    node.graphKey = graphKey
    node.depth = depth.get(node.id) ?? 0
  })

  const depthKeys = Array.from(new Set(all.map((node) => node.depth))).sort((a, b) => a - b)

  /* 节点分色：项目身份现在只靠颜色 + 图头图例（没有泳道了）。
     颜色索引来自 lane.colorOf（由 model.groupByCustom 按目录内项目顺序分配）。 */
  const colorOf = isObj(lane.colorOf) ? lane.colorOf : {}
  all.forEach((node) => {
    const hit = colorOf[node.workspaceKey]
    node.colorRef = hit == null || !isFinite(Number(hit)) ? null : Number(hit)
  })

  /* 合并布局：整张画布 = 该目录的全部任务 + ghost 一次性铺开，不再按项目切块。
     列 = 依赖深度（左→右就是依赖方向），行 = 列内序号；**列太长就折成多根物理列**，
     否则「40 个互不依赖的任务」会变成一条 40 行的细长条，铺满画布缩放后小到看不清。
     不重叠的理由：同一根物理列里行号各不相同；不同列 x 区间互不相交。 */
  const rowsPerColumn = Math.max(3, Math.min(14, Math.ceil(Math.sqrt(2 * Math.max(1, all.length)))))
  const columnNodes = new Map(depthKeys.map((depth) => [depth, []]))
  all.forEach((node) => { columnNodes.get(node.depth).push(node) })
  let physicalColumns = 0
  let maxRows = 0
  depthKeys.forEach((depth) => {
    const column = columnNodes.get(depth)
    column.sort((a, b) => {
      const ca = a.colorRef == null ? Infinity : a.colorRef
      const cb = b.colorRef == null ? Infinity : b.colorRef
      return (ca - cb)
        || (a.ghost === b.ghost ? 0 : (a.ghost ? 1 : -1))
        || (rank(a) - rank(b))
        || str(a.label).localeCompare(str(b.label))
        || str(a.id).localeCompare(str(b.id))
    })
    for (let offset = 0; offset < column.length; offset += rowsPerColumn) {
      const chunk = column.slice(offset, offset + rowsPerColumn)
      const physical = physicalColumns
      physicalColumns += 1
      if (chunk.length > maxRows) maxRows = chunk.length
      chunk.forEach((node, row) => {
        node.column = physical
        node.subColumn = Math.floor(offset / rowsPerColumn)
        node.row = row
        node.x = g.PAD + physical * (g.NODE_W + g.GAP_X)
        node.y = originY + g.PAD + row * (nodeH + g.GAP_Y)
      })
    }
  })
  /* 卡片三段几何：位置由上面的摆位阶段定，这里按最终 x/y 算一次，组件直接用（拖动时重算）。 */
  all.forEach((node) => { node.card = cardGeometry(node) })

  const width = Math.max(
    g.PAD * 2 + g.NODE_W,
    physicalColumns ? g.PAD * 2 + physicalColumns * g.NODE_W + (physicalColumns - 1) * g.GAP_X : g.PAD * 2,
  )
  const height = maxRows
    ? g.PAD * 2 + maxRows * nodeH + (maxRows - 1) * g.GAP_Y
    : g.PAD * 2 + nodeH

  /* 图头图例：没有泳道后，这是「哪个颜色 = 哪个项目」的唯一标识。 */
  const legend = arr(lane.projects)
    .filter((project) => arr(project.tasks).length > 0)
    .map((project, i) => ({
      key: project.key,
      label: project.label,
      colorRef: num(project.colorIndex, i),
      count: arr(project.tasks).length,
    }))

  const byId = new Map()
  all.forEach((node) => { byId.set(node.id, node) })
  const drawn = []
  laneEdges.forEach((edge) => {
    const a = byId.get(edge.from)
    const b = byId.get(edge.to)
    if (!a || !b) return
    const geo = edgePath(a, b)
    drawn.push({
      key: `${edge.kind}:${a.key}>${b.key}`,
      from: a.id,
      to: b.id,
      fromKey: a.key,
      toKey: b.key,
      kind: edge.kind,
      source: edge.source,
      /* 边为什么存在（AI 证据 / 时间排序 / 飞书原生依赖）：画布上悬停能读，不用点开。 */
      reason: str(edge.reason),
      path: geo.path,
      x1: geo.x1,
      y1: geo.y1,
      x2: geo.x2,
      y2: geo.y2,
      fromGhost: a.ghost === true,
      toGhost: b.ghost === true,
      viaGhost: a.ghost === true || b.ghost === true,
      crossProject: a.workspaceKey !== b.workspaceKey,
      graphKey,
    })
  })

  return {
    key: graphKey,
    id: str(lane.id),
    label: str(lane.label) || str(lane.name),
    name: str(lane.name) || str(lane.label),
    kind: lane.ungrouped === true ? 'ungrouped' : (lane.singleProject === true ? 'project' : 'group'),
    custom: lane.custom !== false,
    ungrouped: lane.ungrouped === true,
    singleProject: lane.singleProject === true,
    scopeId: str(lane.id),
    index,
    projects: arr(lane.projects).map((project) => ({
      key: project.key,
      label: project.label,
      path: project.path,
      colorIndex: num(project.colorIndex, 0),
      total: num(project.total, 0),
    })),
    missingMembers: arr(lane.missingMembers).map((row) => ({ key: str(row.key), label: str(row.label) || str(row.key) })),
    /* 泳道已废（task-13）：一张画布装一个目录的全部任务；空数组是为了形状稳定。 */
    legend,
    tasks: tasks.map((task) => str(task.id)),
    taskCount: tasks.length,
    nodes: all,
    edges: drawn,
    bands: [],
    width,
    height,
    top: originY,
    stats: statsOf(tasks, laneEdges),
  }
}

/**
 * 总入口。
 *
 * scope.kind === 'all' → `{scope, graphs:[...], nodes, edges, bands, width, height, stats}`
 * 其余 → **单张图对象**（自带 nodes/edges/bands/width/height），额外挂 `graphs:[该图]`、
 * `scope`、`stats`、以及拼接后的 `nodes/edges/bands`（单图时与图自身相同）。
 *
 * 各图的 `nodes[].y` 已经在**同一个画布坐标系**里（graphs[i].top/height 是本图切片），
 * 所以 `nodes` 直接拼接也是全局不重叠的；渲染时用
 * `viewBox="0 {graph.top} {graph.width} {graph.height}"` 取本图那一窗即可
 * （task-13 起 SVG 铺满画布，preserveAspectRatio="xMidYMid meet" 自适应缩放）。
 *
 * `bands` 恒为 `[]`：泳道已废，一张画布装一个目录的全部任务，项目身份走颜色 + 图例。
 */
export function layoutScope(input) {
  const o = isObj(input) ? input : {}
  const list = arr(o.tasks).filter((task) => isObj(task) && str(task.id))
  const relations = arr(o.relations)
  const edges = normalizeEdges(relations)
  const known = new Map(list.map((task) => [str(task.id), task]))
  const hints = titleHints(list)
  const scope = normScope(o.scope)
  const lanes = lanesForScope(o.groups, list, scope, o.workspaces)
  const options = { titleWidth: num(o.titleWidth, GEOMETRY.TITLE_WIDTH) }

  const graphs = []
  let originY = 0
  lanes.forEach((lane, index) => {
    const graph = buildGraph(lane, edges, known, hints, index, originY, options)
    graphs.push(graph)
    originY += graph.height
  })

  const nodes = []
  const edgeList = []
  const bands = []
  graphs.forEach((graph) => {
    nodes.push(...graph.nodes)
    edgeList.push(...graph.edges)
    bands.push(...graph.bands)
  })
  const width = graphs.reduce((max, graph) => Math.max(max, graph.width), GEOMETRY.PAD * 2)
  const height = graphs.length ? originY : 0
  const stats = statsOf(list, relations)
  stats.groups = graphs.length
  stats.ghosts = nodes.filter((node) => node.ghost === true).length
  stats.missingGhosts = nodes.filter((node) => node.ghost === true && node.missing === true).length

  if (scope.kind === 'all') {
    return { scope, graphs, nodes, edges: edgeList, bands, width, height, stats }
  }
  const first = graphs.length ? graphs[0] : emptyGraph(`${GROUP_PREFIX}none`, scope.id)
  return { ...first, scope, graphs: graphs.length ? graphs : [first], stats, nodes, edges: edgeList, bands, width, height }
}

/** 便捷：任务是否会被画进图里（供调用方过滤，保持与 layoutScope 同一口径）。 */
export function isRenderableTask(task) {
  return isObj(task) && !!str(task.id)
}

/** 便捷：节点可读描述（SVG 的 aria-label / HTML 的 title 用）。 */
export function describeNode(node) {
  const n = isObj(node) ? node : {}
  const meta = describeNodeMeta(n)
  if (n.ghost === true) {
    return `${n.missing === true ? '缺失任务' : '组外任务'} ${str(n.id)}：${n.fullTitle || ''}${meta ? `（${meta}）` : ''}`
  }
  return `${n.no > 0 ? `T${n.no} ` : ''}${n.fullTitle || n.id}${meta ? `，${meta}` : ''}`
}

export function describeNodeMeta(node) {
  const n = isObj(node) ? node : {}
  if (n.ghost === true) {
    if (n.missing === true) return '任务不存在 · 仅剩关系'
    const owner = n.workspaceLabel || '其他项目'
    return `属于 ${owner}`
  }
  const refs = isObj(n.refs) ? n.refs : {}
  const bits = []
  if (n.state === 'blocked') bits.push(`阻塞 ${arr(refs.blockedBy).length}`)
  else bits.push(n.state === 'open' ? '就绪' : (n.state === 'done' ? '已完成' : '已挂起'))
  const out = arr(refs.successors).length
  if (out) bits.push(`后置 ${out}`)
  return bits.join(' · ')
}

/**
 * 卡片中间信息列的 meta 行：**离这个节点最近的一份事实** —— 前置/后置/阻塞计数 + 项目名。
 * 与 describeNodeMeta 分开：那个是无障碍读屏用的完整句子，这个是画在 162px 里的一行小字。
 */
export function describeNodeCard(node) {
  const n = isObj(node) ? node : {}
  const refs = isObj(n.refs) ? n.refs : {}
  const bits = []
  const pre = arr(refs.predecessors).length
  const post = arr(refs.successors).length
  /* 时间先后单独计数：它不是依赖，不能并进「前置/后置」，
     但接受时间建议后卡片必须看得出变化（否则用户会以为没生效）。 */
  const time = arr(refs.earlierTasks).length + arr(refs.laterTasks).length
  if (pre) bits.push(`前置${pre}`)
  if (post) bits.push(`后置${post}`)
  if (time) bits.push(`时间${time}`)
  if (n.state === 'blocked') bits.push(`阻塞${arr(refs.blockedBy).length}`)
  if (n.ghost === true) {
    /* ghost：编号 eyebrow 走 id（右边状态胶囊已经说了「缺失/组外」，别再重复三遍）。 */
    bits.push(n.missing === true ? '任务不存在' : (n.workspaceLabel || '其它分组'))
    return truncateTitle(bits.join(' · '), CARD.META_WIDTH).text
  }
  if (!pre && !post) bits.push(n.state === 'done' ? '已完成' : (n.state === 'suspended' ? '已挂起' : '就绪'))
  bits.push(n.workspaceLabel || '未归属')
  return truncateTitle(bits.join(' · '), CARD.META_WIDTH).text
}

/** 便捷：节点标题在节点宽度内是否还需要 tooltip。 */
export function needsTooltip(node) {
  const n = isObj(node) ? node : {}
  return n.truncated === true || measure(n.fullTitle) > measure(n.label)
}

/* truncateTitle / stateOf / workspaceOf / measure 也在 model 里导出，这里再导出一次方便图上直接用。 */
export { truncateTitle, stateOf, workspaceOf, measure }
