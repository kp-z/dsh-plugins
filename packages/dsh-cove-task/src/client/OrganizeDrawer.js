/**
 * 「整理」建议抽屉 —— 工厂组件，模块顶层不 import react。
 *
 * 现在是**时间轴 + 分组**：每次「整理」= 一组（一批建议），默认只展开/显示最新一组，
 * 「加载更多」往上翻旧组；一组处理完（没有 pending）自动归档成只读（可撤销）。
 * 「接受以上」只作用于**当前（最新）这一组**，按钮上直接写条数。
 *
 * props：
 *   open, groups（新→旧）, visible, status, failed
 *   scopes               @ 可选的分类 [{ id, label }]（看板上的自定义目录 / 未分类）
 *   mention              当前范围 { kind:'group'|'project', id }；null = 全部任务
 *   mentionLabel        范围胶囊上显示的名字
 *   onMention(next)     选分类（null = 不限范围）
 *   onLoadMore() onAcceptGroup(batchId, ids) onRejectGroup(batchId, ids) onUndoGroup(batchId, ids)
 *   onRetrySync(item) onRerun() onClose() onToggleDock() docked
 */
import * as modelModule from '../overview/model.js'

const KIND_LABEL = { depends_on: '前置', derived_from: '来源', temporal: '时间', eta: '预期完成', okr: 'O/KR', milestone: '里程碑' }

/* 面板里的按钮全部用图标；文案只放在 title / aria-label 里。 */
const ICON_PATHS = {
  dock: ['M4 4h16v16H4z', 'M15 4v16'],
  sparkles: ['M12 3l1.7 4.3L18 9l-4.3 1.7L12 15l-1.7-4.3L6 9l4.3-1.7z', 'M18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8z'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  check: ['M5 13l4 4L19 7'],
  reject: ['M6 6l12 12', 'M18 6L6 18'],
  undo: ['M9 7H5v4', 'M5 11a7 7 0 1 0 2.5-5.4'],
  more: ['M6 14l6-6 6 6'],
  sync: ['M20 12a8 8 0 1 1-2.3-5.7', 'M20 4v5h-5'],
  /* 底部对话框的模式按钮（对齐 cove 的 agent 输入框图标语义） */
  target: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'],
  /* @ 菜单里的分类图标（文件夹）；「全部任务」沿用 sparkles。 */
  folder: ['M3.5 7a2 2 0 0 1 2-2h4.2l2 2h8.3a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2z'],
  link: ['M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1', 'M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1'],
  send: ['M4 12l16-8-6 8 6 8z'],
}

/** 时间戳 → 「10-30 18:00」。 */
export function etaText(value) {
  const n = Number(value)
  if (!isFinite(n) || n <= 0) return ''
  const d = new Date(n)
  if (Number.isNaN(d.getTime())) return ''
  const p = (x) => String(x).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function confidenceText(value) {
  const n = Number(value)
  if (!isFinite(n) || n <= 0) return ''
  const pct = Math.max(1, Math.min(100, Math.round(n > 1 ? n : n * 100)))
  return `${pct}%`
}

function countOf(batch, items, key, status) {
  const raw = batch ? batch[key] : undefined
  const n = Number(raw)
  if (raw !== null && raw !== undefined && raw !== '' && isFinite(n) && n >= 0) return n
  return items.filter((item) => item.status === status).length
}

export function createOrganizeDrawer(deps) {
  const { h, React } = deps || {}
  const model = (deps && deps.model) || modelModule
  const { useState, useEffect, useRef } = React || {}

  const icon = (name) => h('svg', {
    className: 'fo-org-icon', width: 14, height: 14, viewBox: '0 0 24 24',
    fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': 'true',
  }, (ICON_PATHS[name] || []).map((d, i) => h('path', { key: i, d })))

  /* 默认只放图标；options.text 给组级主动作补一句可见文字（title / aria-label 仍保留完整说明）。 */
  const iconBtn = (action, name, title, onClick, options = {}) => {
    const label = model.str(options.text)
    return h('button', {
      type: 'button', className: 'fo-icon-btn' + (label ? ' has-label' : ''), 'data-action': action,
      title, 'aria-label': title,
      disabled: options.disabled === true,
      'aria-pressed': options.pressed === undefined ? undefined : (options.pressed ? 'true' : 'false'),
      onClick,
    },
      icon(name),
      label ? h('span', { className: 'fo-icon-btn-label' }, label) : null,
    )
  }

  return function OrganizeDrawer(props) {
    const p = props || {}
    if (p.open !== true) return null
    const status = model.str(p.status) || 'idle'
    const failed = p.failed
    const running = status === 'running'
    /* 只有「生成建议」才显示分析动画；接受/拒绝/撤销的 running 不算。 */
    const generating = running && model.str(p.phase) === 'organize'
    const docked = p.docked === true
    const visible = Math.max(1, Number(p.visible) || 1)
    const groups = Array.isArray(p.groups) && p.groups.length
      ? p.groups
      : (p.batch ? [p.batch] : [])
    const latest = groups[0] || null
    const latestItems = Array.isArray(latest && latest.items) ? latest.items : []


    /* 底部对话框：这一轮要模型怎么改（「KR 写得更可验收」「只看 Demo」…）。
       只随提交那一次发给服务端，不落 store —— 它属于「这一组建议」而不是视图偏好。 */
    const [hintText, setHintText] = useState('')
    /* 刚发出去、还没等到回包的那句话：先当「我说的话」画成气泡 —— 否则按下发送后
       输入框清空、回包要几十秒，屏幕上什么都没有，用户以为消息丢了。 */
    const [sentHint, setSentHint] = useState('')
    /* 输入框形态照 cove 的 agent composer：左下「工具」与「模式」两个 34×34 方按钮、
       中间单行文本域（可展开到多行）、右下发送；顶部各带一个向上弹出的菜单。 */
    const [modeMenuOpen, setModeMenuOpen] = useState(false)
    const [composerMode, setComposerMode] = useState('all')
    const composerInputRef = useRef ? useRef(null) : { current: null }
    const modeMenuRef = useRef ? useRef(null) : { current: null }
    const [expanded, setExpanded] = useState({})
    /* 范围：底部输入里打 @ 选分类；不选 = 全部任务。选择只走 onMention，抽屉不自己存范围。 */
    const scopes = Array.isArray(p.scopes) ? p.scopes : []
    const mention = p.mention && typeof p.mention === 'object' ? p.mention : null
    const mentionId = model.str(mention && mention.id)
    const mentionLabel = mentionId ? (model.str(p.mentionLabel) || mentionId) : ''
    const [mentionOpen, setMentionOpen] = useState(false)
    const [mentionQuery, setMentionQuery] = useState('')
    const [mentionIndex, setMentionIndex] = useState(0)
    const mentionMenuRef = useRef ? useRef(null) : { current: null }
    /* 「当前组」= 用户正在看/展开的那一组（默认最新）。接受以上只作用于它。 */
    const latestId = model.str(latest && latest.batchId)
    const [activeId, setActiveId] = useState(latestId)
    const listRef = useRef ? useRef(null) : null
    useEffect(() => { if (latestId) setActiveId(latestId) }, [latestId])

    /* 只在打开 / 出新组 / 刚发出一句话时滚到最底（最新一组在底部）。接受、拒绝、撤销也会让 status
       从 running 变回 ready，但那时不应该把正在看旧组的用户拽回底部。 */
    useEffect(() => {
      const node = listRef && listRef.current
      if (!node) return
      node.scrollTop = node.scrollHeight
    }, [p.open, latestId, sentHint])

    /* 回包到了：临时气泡交给批次自己的 hint 接手，别留一份重复的。
       失败时把那句话退回输入框 —— 不能让人刚打的字跟着报错一起消失。 */
    useEffect(() => {
      if (generating || !sentHint) return
      if (status === 'error') setHintText(sentHint)
      setSentHint('')
    }, [generating, status])

    const toggleGroup = (batchId) => {
      const opening = !isOpen({ batchId })
      if (opening) setActiveId(batchId)
      setExpanded((prev) => ({ ...prev, [batchId]: !(prev[batchId] === true) }))
    }
    const isOpen = (batch) => {
      const id = model.str(batch && batch.batchId)
      if (Object.prototype.hasOwnProperty.call(expanded, id)) return expanded[id] === true
      /* 处理完（无 pending 且有已接受/已拒绝）的组默认收起成「已归档」，点组头可再展开回看。 */
      const items = Array.isArray(batch && batch.items) ? batch.items : []
      const pending = items.filter((item) => item.status === 'pending').length
      const processed = items.filter((item) => item.status === 'accepted' || item.status === 'rejected').length
      if (pending === 0 && processed > 0) return false
      return batch === latest
    }

    /* 用户说的那句话 = 一轮对话里的「我」：右对齐气泡。没说话就不画，不留空泡泡。 */
    const askNode = (key, text) => {
      const said = model.str(text)
      return said
        ? h('div', { key, className: 'fo-org-user' }, h('p', { className: 'fo-org-user-text' }, said))
        : null
    }

    const itemNode = (item, batch) => {
      const kindLabel = KIND_LABEL[item.kind] || model.str(item.kind)
      const conf = confidenceText(item.confidence)
      const impact = model.isObj(item.impact) ? item.impact : {}
      const blocked = Array.isArray(impact.blocked) ? impact.blocked.filter((row) => model.str(row)) : []
      /* 失败原因优先用本次操作的内存回包；刷新后内存没了，就回退到批次里持久化的 reason。
         撤销失败也走这里：条目会停在 accepted，reason 记的是「撤销失败」。 */
      const failure = model.str(failed && typeof failed === 'object' ? failed[item.id] : '')
        || model.str(item.reason)
      const isPending = item.status === 'pending'
      const children = [
        h('div', { key: 'top', className: 'fo-org-top' },
          h('span', { className: 'fo-org-kind', 'data-kind': item.kind }, kindLabel),
          conf ? h('span', { className: 'fo-org-conf', title: '模型自评的把握' }, conf) : null,
        ),
        /* O/KR 建议：一条任务一条，展示「给哪条任务、写成什么」，不画 from → to。 */
        item.kind === 'okr'
          ? h('div', { key: 'route', className: 'fo-org-route fo-org-okr-suggest' },
            h('span', { className: 'fo-org-from', title: item.from || '' }, model.str(item.fromTitle) || model.str(item.from)),
            h('span', { className: 'fo-org-okr-pair' },
              h('span', { className: 'fo-org-okr-o', title: 'Objective' }, 'O：' + model.str(item.objective)),
              h('span', { className: 'fo-org-okr-kr', title: 'Key Result' }, 'KR：' + model.str(item.keyResult)),
            ),
          )
          : item.kind === 'milestone'
          ? h('div', { key: 'route', className: 'fo-org-route' },
            h('span', { className: 'fo-org-from', title: item.from || '' }, model.str(item.fromTitle) || model.str(item.from)),
            h('span', { className: 'fo-org-to' }, '标为里程碑'),
          )
          : item.kind === 'eta'
          ? h('div', { key: 'route', className: 'fo-org-route' },
            h('span', { className: 'fo-org-from', title: item.from || '' }, model.str(item.fromTitle) || model.str(item.from)),
            h('span', { className: 'fo-org-arrow', 'aria-hidden': 'true' }, '→'),
            h('span', { className: 'fo-org-to', title: '预期完成' }, etaText(item.value)),
          )
          : h('div', { key: 'route', className: 'fo-org-route' },
            h('span', { className: 'fo-org-from', title: item.from || '' }, model.str(item.fromTitle) || model.str(item.from)),
            h('span', { className: 'fo-org-arrow', 'aria-hidden': 'true' }, '→'),
            h('span', { className: 'fo-org-to', title: item.to || '' }, model.str(item.toTitle) || model.str(item.to)),
          ),
      ]
      /* 改写轮：这条任务原来的 O（合并前它属于哪个 O）。补空轮没有 beforeOkr，不显示。 */
      if (item.kind === 'okr' && model.isObj(item.beforeOkr) && model.str(item.beforeOkr.objective)) {
        children.push(h('p', { key: 'was', className: 'fo-org-impact', 'data-tone': 'warn' },
          '原 O：' + model.str(item.beforeOkr.objective)))
      }
      if (model.str(item.evidence)) {
        children.push(h('blockquote', { key: 'evidence', className: 'fo-org-evidence' }, model.str(item.evidence)))
      }
      if (blocked.length) {
        children.push(h('p', { key: 'impact', className: 'fo-org-impact', 'data-tone': 'warn' },
          `会让《${blocked[0]}》变成阻塞：前置没完成它就开不了工`))
      } else if (model.str(impact.note)) {
        children.push(h('p', { key: 'impact', className: 'fo-org-impact', 'data-tone': 'idle' }, model.str(impact.note)))
      }
      if (failure) {
        children.push(h('p', { key: 'fail', className: 'fo-org-fail', role: 'alert' }, `没落库：${failure}`))
      } else if (model.str(item.warning)) {
        children.push(h('p', { key: 'warn', className: 'fo-org-impact', 'data-tone': item.kind === 'okr' ? 'warn' : 'idle' },
          item.kind === 'okr' ? '写回飞书失败，本地值已回滚：' + model.str(item.warning) : model.str(item.warning)))
        if (typeof p.onRetrySync === 'function' && item.kind !== 'eta') {
          children.push(h('div', { key: 'sync', className: 'fo-org-item-actions' },
            iconBtn('retry-sync', 'sync', model.str(item.retryAction) === 'remove' ? '重试撤销同步' : '同步到飞书', () => p.onRetrySync(item, batch), { disabled: running, text: model.str(item.retryAction) === 'remove' ? '重试撤销' : '同步' }),
          ))
        }
      }
      if (isPending) {
        const batchId = model.str(batch && batch.batchId)
        children.push(h('div', { key: 'actions', className: 'fo-org-item-actions' },
          iconBtn('accept', 'check', '接受这条', () => { if (typeof p.onAcceptGroup === 'function') p.onAcceptGroup(batchId, [item.id]) }, { disabled: running }),
          iconBtn('reject', 'reject', '拒绝这条', () => { if (typeof p.onRejectGroup === 'function') p.onRejectGroup(batchId, [item.id]) }, { disabled: running }),
        ))
      } else {
        children.push(h('span', { key: 'done', className: 'fo-org-done' },
          item.status === 'accepted' ? '已接受'
            : (item.status === 'undone' ? '已撤销'
              : (item.status === 'rejected' ? '已拒绝' : (item.status === 'dropped' ? '已丢弃' : '')))))
      }
      return h('article', {
        key: item.id,
        className: 'fo-org-item',
        'data-id': item.id,
        'data-kind': item.kind,
        'data-status': item.status,
      }, children)
    }

    const groupNode = (batch) => {
      const allItems = Array.isArray(batch && batch.items) ? batch.items : []
      /* dropped 是「校验阶段被丢弃」的条目，不混进正常卡片列表（只在顶部折叠区展示原因）。 */
      const items = allItems.filter((item) => item.status !== 'dropped')
      const pending = items.filter((item) => item.status === 'pending')
      const accepted = items.filter((item) => item.status === 'accepted')
      const rejected = items.filter((item) => item.status === 'rejected')
      const undone = items.filter((item) => item.status === 'undone')
      const unsynced = accepted.filter((item) => model.str(item.warning))
      const failedItems = items.filter((item) => model.str(item.reason))
      const current = batch === latest
      const open = isOpen(batch)
      const batchId = model.str(batch && batch.batchId)
      const isActive = !!batchId && batchId === (activeId || latestId)
      /* 处理完就归档；但「已接受未同步」要留在展开态，否则警告和重试入口会被一起收起。 */
      const archived = pending.length === 0
        && (accepted.length + rejected.length + undone.length) > 0
        && unsynced.length === 0
        && failedItems.length === 0
      const counts = []
      if (pending.length) counts.push(`待处理 ${pending.length}`)
      if (accepted.length) counts.push(`已接受 ${accepted.length}`)
      if (rejected.length) counts.push(`已拒绝 ${rejected.length}`)
      if (undone.length) counts.push(`已撤销 ${undone.length}`)
      if (unsynced.length) counts.push(`未同步 ${unsynced.length}`)
      if (failedItems.length) counts.push(`失败 ${failedItems.length}`)
      if (archived) counts.push('已归档')
      return h('section', {
        key: batchId,
        className: 'fo-org-group' + (current ? ' is-current' : '') + (archived ? ' is-archived' : '') + (isActive ? ' is-active' : ''),
        'data-group': batchId,
        'data-current': current ? '1' : '0',
        'data-active': isActive ? '1' : '0',
      },
        /* 这一组照哪句话生成：那句话就是一轮对话里「我」说的，气泡在组头之上 ——
           下面的建议组是回答。回看旧组时也能一眼看出「当时我要的是什么」。 */
        askNode('ask', batch.hint),
        h('div', { className: 'fo-org-group-head' },
          h('button', {
            type: 'button', className: 'fo-org-group-toggle', 'data-action': 'toggle-group',
            'aria-expanded': open ? 'true' : 'false',
            onClick: () => toggleGroup(batchId),
          },
            h('span', { className: 'fo-org-group-time' }, etaText(batch.at)),
            h('span', { className: 'fo-org-group-counts' }, counts.join(' · ')),
          ),
          /* 归档后收起时，撤销仍留在组头，避免必须先展开才能回退。 */
          !open && accepted.length && typeof p.onUndoGroup === 'function'
            ? h('div', { className: 'fo-org-group-actions' },
              iconBtn('undo-accepted', 'undo', `撤销本组已接受（${accepted.length} 条）`, () => p.onUndoGroup(batchId, []), { disabled: running, text: '撤销' }))
            : null,
        ),
        open
          ? h('div', { className: 'fo-org-group-body' },
            items.length
              ? items.map((item) => itemNode(item, batch))
              : h('p', { className: 'fo-org-empty' + (generating ? ' is-loading' : '') },
                generating ? h('span', { className: 'fo-spinner', 'aria-hidden': 'true' }) : null,
                h('span', null, generating ? '正在生成…' : '没有找到可靠的建议')),
            /* 只有存在可操作/可撤销的条目时才显示组操作行；空组不再放两个灰按钮。 */
            (pending.length || accepted.length)
              ? h('div', { className: 'fo-org-group-actions' },
              iconBtn('accept-all', 'check', `接受本组全部（${pending.length} 条）`, () => {
                if (typeof p.onAcceptGroup === 'function') p.onAcceptGroup(batchId, [])
              }, { disabled: running || !pending.length, text: '接受全部' }),
              iconBtn('reject-all', 'reject', `拒绝本组全部（${pending.length} 条）`, () => {
                if (typeof p.onRejectGroup === 'function') p.onRejectGroup(batchId, [])
              }, { disabled: running || !pending.length, text: '拒绝全部' }),
              accepted.length && typeof p.onUndoGroup === 'function'
                ? iconBtn('undo-accepted', 'undo', `撤销本组已接受（${accepted.length} 条）`, () => p.onUndoGroup(batchId, []), { disabled: running, text: '撤销' })
                : null,
            )
              : null,
          )
          : null,
      )
    }

    /* 拖左边缘改宽度：往左拖变宽。挂 window 监听，指针移出面板也不断。 */
    const resizeCleanup = useRef(null)
    useEffect(() => () => { if (resizeCleanup.current) resizeCleanup.current() }, [])
    const beginResize = (event) => {
      if (event.button != null && Number(event.button) !== 0) return
      if (typeof event.preventDefault === 'function') event.preventDefault()
      /* 指针捕获：与侧栏把手同一口径，拖出 6px 把手也不断 pointermove。 */
      const handle = event.currentTarget
      if (handle && typeof handle.setPointerCapture === 'function' && event.pointerId != null) {
        try { handle.setPointerCapture(event.pointerId) } catch (error) { /* 指针已释放就算了 */ }
      }
      const startX = Number(event.clientX) || 0
      const startWidth = Number(p.width) || 340
      const move = (moveEvent) => {
        const next = startWidth - ((Number(moveEvent.clientX) || 0) - startX)
        if (typeof p.onResize === 'function') p.onResize(next)
      }
      const stop = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', stop)
        if (typeof document !== 'undefined') document.body.style.cursor = ''
        resizeCleanup.current = null
      }
      if (resizeCleanup.current) resizeCleanup.current()
      resizeCleanup.current = stop
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', stop)
      if (typeof document !== 'undefined') document.body.style.cursor = 'col-resize'
    }

    /* 「模式」= 这一轮让模型往哪个方向改（照 cove 的 Normal/Code/Markdown 切换位）。
       选中项以 accent 色表达，提交时把关注点作为一句短前缀并进要求里。 */
    const COMPOSER_MODES = [
      { id: 'all', label: '全部', icon: 'sparkles', accent: 'brand' },
      { id: 'relation', label: '关系', icon: 'link', accent: 'idle' },
      { id: 'okr', label: 'O/KR', icon: 'target', accent: 'success' },
    ]
    const activeMode = COMPOSER_MODES.find((row) => row.id === composerMode) || COMPOSER_MODES[0]
    const composerPlaceholder = generating ? '生成中…' : '修改建议…'

    /* @ 菜单：空查询时「全部任务」排第一（选它 = 清除范围）；有关键词就只在分类里找。 */
    const mentionRowsOf = (query) => {
      const needle = model.str(query).toLowerCase()
      if (!needle) return [{ id: '', label: '全部任务' }].concat(scopes)
      return scopes.filter((row) => model.str(row && row.id).toLowerCase().indexOf(needle) >= 0
        || model.collapse(row && row.label).toLowerCase().indexOf(needle) >= 0)
    }
    const mentionRows = mentionRowsOf(mentionQuery)

    /* 关闭菜单 = 放弃这次 @：输入框里残留的「@关键词」只是触发器，不能跟着要求发给模型。 */
    const closeMentionMenu = () => {
      setMentionOpen(false)
      setMentionQuery('')
      setMentionIndex(0)
      setHintText((prev) => model.str(prev).replace(/@[^\s@]*$/u, ''))
    }

    /* 选中的行 → 范围：有 id = 按这个分类出建议；「全部任务」= 清除范围。 */
    const pickMention = (row) => {
      if (running) return
      const id = model.str(row && row.id)
      if (typeof p.onMention === 'function') p.onMention(id ? { kind: 'group', id } : null)
      closeMentionMenu()
      const node = composerInputRef && composerInputRef.current
      if (node && typeof node.focus === 'function') node.focus()
    }

    /* 输入末尾的「@关键词」= 打开分类菜单；后面出现空格/换行就不再算触发。 */
    const changeHint = (event) => {
      const value = model.str(event && event.currentTarget && event.currentTarget.value)
      setHintText(value)
      const trailing = /@([^\s@]*)$/u.exec(value)
      if (trailing && !running) {
        setMentionOpen(true)
        setMentionQuery(trailing[1])
        /* 默认高亮当前分类：打 @ 再回车是「重新选」，不该把范围清成全部。 */
        const hit = mentionRowsOf(trailing[1]).findIndex((row) => model.str(row && row.id) === mentionId)
        setMentionIndex(hit > 0 ? hit : 0)
      } else if (mentionOpen) {
        setMentionOpen(false)
        setMentionQuery('')
        setMentionIndex(0)
      }
    }

    /* ↑↓ 移动、Enter/Tab 选中、Esc 放弃；菜单开着时 Enter 不能提交这一轮要求。 */
    const keyHint = (event) => {
      const key = model.str(event && event.key)
      if (mentionOpen) {
        const last = mentionRows.length - 1
        if (key === 'ArrowDown' || key === 'ArrowUp') {
          if (event && event.preventDefault) event.preventDefault()
          setMentionIndex((prev) => Math.max(0, Math.min(last, prev + (key === 'ArrowDown' ? 1 : -1))))
          return
        }
        if (key === 'Enter' || key === 'Tab') {
          const row = mentionRows[Math.max(0, Math.min(last, mentionIndex))]
          if (row) {
            if (event && event.preventDefault) event.preventDefault()
            pickMention(row)
            return
          }
          /* 没有匹配项时 Enter 只关菜单，不要把「@关键词」当这一轮要求发出去。 */
          if (key === 'Enter') {
            if (event && event.preventDefault) event.preventDefault()
            closeMentionMenu()
            return
          }
        }
        if (key === 'Escape') {
          if (event && event.preventDefault) event.preventDefault()
          closeMentionMenu()
          return
        }
      }
      /* Enter 发送、Shift+Enter 换行（cove 的 composer 同一手势）。 */
      if (key === 'Enter' && !(event && event.shiftKey)) {
        if (event && event.preventDefault) event.preventDefault()
        submitHint()
      }
    }

    /*
     * 提交 = 「生成建议」。
     *
     * 用户口径：右上角那个「提供新的建议」按钮去掉，能力并到底部发送键上 ——
     * 发送键本身就是自动生成入口：
     *   - 有文字：按这句话 + 当前关注点重新生成一组；
     *   - 空着直接发：等价于原来的「提供新的建议」（按默认口径再生成一组）。
     * 所以它不再是「没字就不能点」。
     */
    const submitHint = () => {
      if (running) return
      /* 菜单开着时末尾的「@关键词」只是选分类的触发器，不能混进这一轮要求。 */
      const raw = mentionOpen ? model.str(hintText).replace(/@[^\s@]*$/u, '') : model.str(hintText)
      const text = raw.trim()
      if (typeof p.onHintSubmit === 'function') {
        /* 先把自己说的那句放进对话，再去生成：回包慢的时候屏幕上也不能是空的。 */
        if (text) { setSentHint(text); setHintText('') }
        p.onHintSubmit(text, activeMode.id)
        return
      }
      if (typeof p.onRerun === 'function') p.onRerun()
    }

    /* 点空白处收起模式菜单（菜单不阻断输入，点外即关）。 */
    useEffect(() => {
      if (!modeMenuOpen) return undefined
      if (typeof document === 'undefined' || !document.addEventListener) return undefined
      const onDocDown = (event) => {
        const target = event && event.target
        const inMode = modeMenuRef.current && target && modeMenuRef.current.contains(target)
        if (!inMode) setModeMenuOpen(false)
      }
      document.addEventListener('pointerdown', onDocDown)
      return () => document.removeEventListener('pointerdown', onDocDown)
    }, [modeMenuOpen])

    /* 点空白处收起 @ 菜单（与模式菜单同一口径）：关掉时顺手清掉输入框里残留的触发词。 */
    useEffect(() => {
      if (!mentionOpen) return undefined
      if (typeof document === 'undefined' || !document.addEventListener) return undefined
      const onDocDown = (event) => {
        const target = event && event.target
        const inMenu = mentionMenuRef.current && target && mentionMenuRef.current.contains(target)
        if (!inMenu) closeMentionMenu()
      }
      document.addEventListener('pointerdown', onDocDown)
      return () => document.removeEventListener('pointerdown', onDocDown)
    }, [mentionOpen])

    const shown = groups.slice(0, visible).reverse()

    const more = groups.length - visible
    const latestBatch = latest || {}
    const latestDropped = latestItems.filter((item) => item.status === 'dropped')
    const droppedOpen = p.droppedOpen === true

    return h('aside', { id: 'fo-suggest-panel', className: 'fo-organize', 'aria-label': '整理建议', 'aria-busy': running ? 'true' : 'false' },
      h('div', {
        className: 'fo-org-resize', 'data-action': 'resize-organize',
        role: 'separator', 'aria-orientation': 'vertical',
        'aria-label': '拖动调整建议栏宽度', title: '拖动调整建议栏宽度',
        onPointerDown: beginResize,
      }),
      h('div', { className: 'fo-org-head' },
        /* 范围不在标题上显示：底部输入里的 @分类 才是范围的唯一表达。 */
        h('div', { className: 'fo-org-head-main' },
          h('span', { className: 'fo-org-title' }, '建议'),
        ),
        h('div', { className: 'fo-org-head-actions' },
          iconBtn('dock', 'dock',
            docked ? '现在固定在右侧，点击改成浮层' : '现在是浮层，点击固定到右侧',
            () => { if (typeof p.onToggleDock === 'function') p.onToggleDock() },
            { pressed: docked }),
          iconBtn('close', 'close', '关闭建议栏', () => { if (typeof p.onClose === 'function') p.onClose() }),
        ),
      ),
      h('div', { className: 'fo-org-list', ref: listRef },
        more > 0
          ? h('div', { className: 'fo-org-load-more' },
            h('button', {
              type: 'button', className: 'fo-btn fo-org-load-more-btn', 'data-size': 'sm', 'data-variant': 'ghost',
              'data-action': 'load-more',
              title: `加载更多（还有 ${more} 组已归档，可回看）`,
              onClick: () => { if (typeof p.onLoadMore === 'function') p.onLoadMore() },
            },
              icon('more'),
              h('span', null, '加载'),
            ))
          : null,
        model.str(p.error)
          ? h('div', { className: 'fo-org-notes', 'data-tone': 'error', role: 'alert' },
            h('span', null, model.str(p.error)),
            typeof p.onRerun === 'function'
              ? h('button', {
                type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-variant': 'ghost',
                'data-action': 'retry-error', onClick: () => p.onRerun(),
              }, '重试')
              : null)
          : null,

        latestDropped.length
          ? h('div', { className: 'fo-org-dropped' },
            h('button', {
              type: 'button', className: 'fo-btn', 'data-size': 'sm', 'data-variant': 'ghost',
              'aria-expanded': droppedOpen ? 'true' : 'false',
              onClick: () => { if (typeof p.onToggleDropped === 'function') p.onToggleDropped() },
            }, `已丢弃 ${latestDropped.length} 条（含原因）`),
            droppedOpen
              ? h('div', { className: 'fo-org-dropped-list' }, latestDropped.map((item) => h('div', {
                key: item.id, className: 'fo-org-dropped-item', 'data-id': item.id,
              },
                h('span', { className: 'fo-org-dropped-route' }, `${model.str(item.from) || '?'} → ${model.str(item.to) || '?'}`),
                h('span', { className: 'fo-org-dropped-reason' }, model.str(item.reason) || '未通过校验'),
              )))
              : null,
          )
          : null,
        shown.length
          ? shown.map(groupNode)
          : (generating ? null : h('p', { className: 'fo-org-empty' }, '暂无建议')),
        /* 生成中 = 对话的下一拍：先画我刚发的那句，再画「正在生成」。
           这也是唯一的在跑指示（原先列表为空时另有一个居中 spinner）。 */
        generating
          ? h('div', { key: 'pending', className: 'fo-org-turn' },
            askNode('pending-ask', sentHint),
            h('div', { className: 'fo-org-typing', role: 'status', 'aria-label': '正在生成建议' },
              h('span', { className: 'fo-spinner', 'aria-hidden': 'true' }),
              h('span', null, '正在生成建议…')))
          : null,
      ),
      /* 底部对话框：形态照 cove 的 agent Composer —— 左下「工具」+「模式」两个方按钮，
         中间单行文本域（可展开多行），右下发送；两个按钮各带一个向上弹出的菜单。
         语义只对当前范围的这一组生效，提交后重新生成一组。 */
      typeof p.onHintSubmit === 'function'
        ? h('form', {
          className: 'fo-org-composer',
          'data-mode': activeMode.id,
          onSubmit: (event) => {
            if (event && event.preventDefault) event.preventDefault()
            submitHint()
          },
        },
          /* 选中的 @分类 = 这一轮的范围；不选 = 全部任务。范围只在这里表达，不再写在标题上。 */
          mentionId
            ? h('div', { className: 'fo-org-composer-scope' },
              h('span', { className: 'fo-org-composer-scope-tag', title: `本轮建议的范围：${mentionLabel}` },
                h('span', { className: 'fo-org-composer-scope-at', 'aria-hidden': 'true' }, '@'),
                h('span', { className: 'fo-org-composer-scope-name' }, model.collapse(mentionLabel)),
              ),
              h('button', {
                type: 'button', className: 'fo-org-composer-scope-clear', 'data-action': 'composer-scope-clear',
                title: '不限范围（建议全部任务）', 'aria-label': '不限范围（建议全部任务）',
                disabled: running,
                onClick: () => pickMention(null),
              }, icon('close')),
            )
            : null,
          h('div', { className: 'fo-org-composer-row' },
            /* 模式按钮 + 菜单（acc 色表达当前关注点，照 cove 的 Normal/Code/Markdown）。
               底部只留两个按钮：模式 + 发送；高度靠拖拽输入框下缘调整（CSS resize）。 */
            h('div', { className: 'fo-org-composer-slot', ref: modeMenuRef },
              h('button', {
                type: 'button',
                className: 'fo-org-composer-square',
                'data-action': 'composer-mode',
                'data-accent': activeMode.accent,
                title: activeMode.label,
                'aria-label': activeMode.label,
                'aria-expanded': modeMenuOpen ? 'true' : 'false',
                disabled: generating,
                onClick: () => setModeMenuOpen((prev) => !prev),
              }, icon(activeMode.icon)),
              modeMenuOpen ? h('div', { className: 'fo-org-composer-menu', role: 'menu' },
                COMPOSER_MODES.map((row) => h('button', {
                  key: row.id,
                  type: 'button',
                  role: 'menuitemradio',
                  'aria-checked': row.id === activeMode.id ? 'true' : 'false',
                  className: 'fo-org-composer-menu-item',
                  'data-active': row.id === activeMode.id ? '1' : '0',
                  'data-accent': row.accent,
                  'data-action': 'composer-mode-' + row.id,
                  onClick: () => { setComposerMode(row.id); setModeMenuOpen(false) },
                },
                  h('span', { className: 'fo-org-composer-menu-icon' }, icon(row.icon)),
                  h('span', { className: 'fo-org-composer-menu-label' }, row.label),
                  row.id === activeMode.id ? h('span', { className: 'fo-org-composer-menu-dot', 'aria-hidden': 'true' }) : null,
                ))) : null,
            ),
            /* 输入框 + 打 @ 弹出的分类菜单（菜单挂在输入框上方，宽度跟随输入框）。 */
            h('div', { className: 'fo-org-composer-field', ref: mentionMenuRef },
              mentionOpen
                ? h('div', { className: 'fo-org-composer-menu fo-org-mention-menu', role: 'listbox', 'aria-label': '选择分类' },
                  mentionRows.length
                    ? mentionRows.map((row, i) => h('button', {
                      key: 'mention-' + (model.str(row.id) || 'all'),
                      type: 'button',
                      role: 'option',
                      'aria-selected': i === mentionIndex ? 'true' : 'false',
                      className: 'fo-org-composer-menu-item',
                      'data-active': i === mentionIndex ? '1' : '0',
                      'data-action': 'composer-mention-' + (model.str(row.id) || 'all'),
                      onMouseEnter: () => setMentionIndex(i),
                      onClick: () => pickMention(row),
                    },
                      h('span', { className: 'fo-org-composer-menu-icon' }, icon(model.str(row.id) ? 'folder' : 'sparkles')),
                      h('span', { className: 'fo-org-composer-menu-label' }, model.collapse(row.label)),
                      model.str(row.id) && model.str(row.id) === mentionId
                        ? h('span', { className: 'fo-org-composer-menu-dot', 'aria-hidden': 'true' })
                        : null,
                    ))
                    : h('div', { className: 'fo-org-composer-menu-empty' }, '没有匹配的分类'),
                )
                : null,
              h('textarea', {
                className: 'fo-org-composer-input',
                ref: composerInputRef,
                rows: 1,
                value: hintText,
                placeholder: composerPlaceholder,
                'aria-label': '修改建议（输入 @ 可选分类范围）',
                disabled: running,
                onChange: changeHint,
                onKeyDown: keyHint,
              }),
            ),
            /* 这是本栏唯一的「生成建议」入口：空着点也会按当前关注点重新生成一组。 */
            h('button', {
              type: 'submit',
              className: 'fo-org-composer-send',
              'data-action': 'composer-send',
              disabled: running,
              title: generating ? '生成中' : '生成建议',
              'aria-label': '生成建议',
            }, generating ? h('span', { className: 'fo-spinner' }) : icon('send')),
          ),
        )
        : null,
    )
  }
}

export default createOrganizeDrawer
