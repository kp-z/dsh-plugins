/**
 * 关系图例（画布右上角浮层）—— 前置 / 来源 / 时间 三种边各是什么，一眼对得上画布上的线。
 *
 * 为什么要有：画布上的边只有线型差别（实线 / 长虚线 / 点线）和箭头方向，
 * 没有说明时用户只能猜；而「这条线会不会挡我开工」正是关系图里最需要讲清的事。
 * 例：两条边都从 A 指向 B，实线是「B 要等 A 完成」，虚线只是「B 由 A 派生」。
 *
 * [R1] 只读 props：边由上层按「两端节点都可见」筛过再传进来，图例不自己筛数据。
 * [R2] 计数 = 这张画布上真实可见的边数；前置/来源恒列（说明语义），时间只在历史数据里出现。
 * [R3] 图例是浮层：pointer 事件在根上停住，不能把拖动画布 / 点击空白取消选中的手势吃掉。
 */
const KIND_ROWS = [
  { kind: 'depends_on', label: '前置', hint: '必须等它完成，才能开工', dash: null },
  { kind: 'derived_from', label: '来源', hint: '由它派生，不阻塞开工', dash: '5 4' },
  { kind: 'temporal', label: '时间', hint: '只是先后顺序，不阻塞', dash: '1 4' },
]

/** 图例里只解释前两种（来源/前置）加上「有数据时才出现」的时间边。 */
const ALWAYS = new Set(['depends_on', 'derived_from'])

export function createEdgeLegend(deps) {
  const { React, h } = deps || {}
  const { useState } = React

  return function EdgeLegend(props) {
    const edges = Array.isArray(props && props.edges) ? props.edges : []
    const [open, setOpen] = useState(true)
    const counts = { depends_on: 0, derived_from: 0, temporal: 0 }
    for (const edge of edges) {
      if (edge && Object.prototype.hasOwnProperty.call(counts, edge.kind)) counts[edge.kind] += 1
    }
    const total = edges.length
    const rows = KIND_ROWS.filter((row) => ALWAYS.has(row.kind) || counts[row.kind] > 0)
    const stop = (event) => { if (event && typeof event.stopPropagation === 'function') event.stopPropagation() }
    return h('aside', {
      className: 'fo-edge-legend',
      'data-open': open ? '1' : '0',
      'aria-label': '关系图例',
      onPointerDown: stop,
      onPointerUp: stop,
      onClick: stop,
    },
      h('button', {
        type: 'button',
        className: 'fo-edge-legend-toggle',
        'aria-expanded': open ? 'true' : 'false',
        title: open ? '收起关系图例' : '展开关系图例',
        onClick: () => setOpen((value) => !value),
      },
        h('span', { className: 'fo-edge-legend-title' }, '关系图例'),
        h('span', { className: 'fo-edge-legend-total' }, total ? total + ' 条' : '暂无'),
        h('svg', { className: 'fo-edge-legend-chevron', viewBox: '0 0 12 12', 'aria-hidden': 'true' },
          h('path', { d: 'M3 4.5 6 7.5 9 4.5', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })),
      ),
      open
        ? h('ul', { className: 'fo-edge-legend-rows' }, rows.map((row) => h('li', {
          key: row.kind,
          className: 'fo-edge-legend-row',
          'data-kind': row.kind,
          'data-empty': counts[row.kind] ? '0' : '1',
        },
          h('svg', { className: 'fo-edge-sample', viewBox: '0 0 44 12', 'aria-hidden': 'true' },
            h('line', {
              x1: 1, y1: 6, x2: 33, y2: 6,
              stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round',
              ...(row.dash ? { 'stroke-dasharray': row.dash } : {}),
            }),
            h('path', { d: 'M32 2.2 40 6 32 9.8 Z', fill: 'currentColor' })),
          h('span', { className: 'fo-edge-legend-copy' },
            h('b', null, row.label),
            h('span', null, row.hint)),
          h('span', { className: 'fo-edge-legend-count' }, String(counts[row.kind])),
        )))
        : null,
      open && !total
        ? h('p', { className: 'fo-edge-legend-empty' }, '暂无关系。拖动卡片右侧圆点到另一张卡片左侧，就建立一条前置。')
        : null,
    )
  }
}
