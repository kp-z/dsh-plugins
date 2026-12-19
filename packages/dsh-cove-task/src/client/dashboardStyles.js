/**
 * 仪表盘/洞察页的样式层（与总览的 `fo-` 完全隔离，类前缀 `fd-`）。
 *
 * 红线（与 `fo-` 那套同样严格）：
 * - **零字面量颜色**：没有任何 #hex / rgb() / hsl()，半透明一律
 *   `color-mix(in oklab, var(--dsw-alias-*) X%, transparent)`；
 *   唯一例外是 `light-dark(浅, 深)` —— 便签纸那种没有宿主令牌的材质色，
 *   必须成对给两套值（测试会逐个检查每个 light-dark 都有两个参数）；
 * - **只引用宿主那 14 个 `--dsw-*` 令牌**，不自造调色板；
 * - 所有选择器都以 `.fd-` 类为根。
 *
 * 注入方式与 `styles.js` 一致：`injectStyles(doc)` 幂等（按 id 判断），无 document 时返回 false。
 */

export const STYLE_ID = 'dsh-cove-task-dashboard-style'

/** 半透明助手：宿主令牌 + 百分比 → color-mix，避免任何字面量颜色。 */
const g = (token, pct) => `color-mix(in oklab, var(--dsw-alias-${token}) ${pct}%, transparent)`

export const CSS = `
/* ============ 仪表盘根：auto-fit 网格填满主区（最后一列/行自动拉满） ============ */
.fd-page, .fd-today {
  --fd-line: ${g('border-l2', 55)};
  --fd-line-strong: ${g('border-l2', 80)};
  --fd-surface: ${g('bg-layer-1', 92)};
  --fd-surface-2: ${g('label-primary', 6)};
  --fd-sunken: ${g('label-primary', 4)};
  --fd-text: var(--dsw-alias-label-primary);
  --fd-dim: var(--dsw-alias-label-secondary);
  --fd-brand: var(--dsw-alias-brand-primary);
  --fd-ok: var(--dsw-alias-state-success-primary);
  --fd-warn: var(--dsw-alias-state-warn-primary);
  --fd-danger: var(--dsw-alias-state-error-primary);
  /* 同 styles.js：令牌缺失时退成次级文字色，而不是让描边/底色整块失效 */
  --fd-idle: var(--dsw-alias-state-idle-primary, var(--dsw-alias-label-secondary));
}
.fd-page {
  flex: 1 1 auto; min-height: 0; min-width: 0;
  /* 页面 = 「KPI 带 + 网格」两段式：KPI 那一条按内容定高（auto），
     其余面板在下面的网格里平分剩余高度。
     原来整页是一个 4 行等高的 grid，KPI 卡被拉到和图表卡一样高（约 250px），
     里面只有一排 70px 的小卡，下半截全是空 —— 用户口径「最上面这个卡片太高了」。 */
  display: flex;
  flex-direction: column;
  /* 页边距/卡间距走刻度（以前这一页是 12/12，运行页是 16-20-28/24，看板是 10/12） */
  gap: var(--fo-gap, 16px);
  padding: var(--fo-gutter, 14px);
  overflow: auto;
  color: var(--fd-text);
  /* 列数/行高都按「页面自己的宽度」判断（面板会被拖窄），所以这里当容器 */
  container-type: inline-size;
  container-name: fdpage;
}
.fd-grid {
  /* grow 但不 shrink：内容比一屏高时让整页滚动，而不是把面板压扁（压扁会裁内容） */
  flex: 1 0 auto; min-height: 0; min-width: 0;
  display: grid;
  /* 固定 4 列（不是 auto-fit）：宽屏下 auto-fit 会排出 5~6 列，卡片被挤到 240px，
     图例和项目名开始省略（实机截图里「已…」「阻…」）。窄了按容器查询降列。 */
  grid-template-columns: repeat(4, minmax(0, 1fr));
  /* 行高按内容（min-content）+ 卡片各自贴合内容（align-items: start）：
     原来 grid-auto-rows: 1fr 让每行平分视口高度，内容 100px 的卡片被撑到 600px，
     整页一半是空白 —— 用户口径「好多区域空白太多了」。 */
  grid-auto-rows: min-content;
  align-content: start;
  gap: var(--fo-gap, 16px);
}
@container fdpage (max-width: 1099px) {
  .fd-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@container fdpage (max-width: 819px) {
  .fd-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container fdpage (max-width: 539px) {
  .fd-grid { grid-template-columns: minmax(0, 1fr); }
}

.fd-top { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: var(--fo-gap, 16px); }
.fd-top > .fd-panel { min-width: 0; }

/* ============ 活跃日历（GitHub 贡献图：周列 × 7 行 + 月标 + 图例） ============ */
.fd-cal { display: flex; flex-direction: column; gap: 8px; min-height: 0; flex: 1 1 auto; }
/* 日历固定一栏（27 周 × 10px ≈ 340）：热力图不需要占满整卡，右边留给 AI 提示 */
.fd-cal-main { display: flex; gap: 18px; align-items: flex-start; flex-wrap: nowrap; min-height: 0; }
/* 卡片变窄时：日历让位（格子跟着缩），提示语始终在右边 —— 换行的是文字，不是这一行 */
.fd-cal-calendar { flex: 0 1 342px; min-width: 168px; display: flex; flex-direction: column; gap: 6px; }
.fd-cal-hints {
  /* 提示语有下限宽度：再窄就让日历缩，而不是把字挤成一列 */
  flex: 1 1 0; min-width: 140px; display: flex; flex-direction: column; gap: 6px;
  padding-left: 16px; border-left: 1px solid var(--fd-line); justify-content: center;
}
.fd-cal-hints-head { display: flex; align-items: center; gap: 6px; font-size: 10px; color: var(--fd-dim); }
.fd-cal-ai {
  font-size: 9px; font-weight: 700; letter-spacing: .04em; padding: 1px 5px; border-radius: 5px;
  color: var(--fd-brand); background: color-mix(in oklab, var(--fd-brand) 16%, transparent);
}
.fd-cal-hints-list { margin: 0; padding-left: 14px; display: flex; flex-direction: column; gap: 4px; font-size: 11px; line-height: 1.45; color: var(--fd-text); }
.fd-cal-hints-list li { overflow-wrap: anywhere; word-break: break-word; }
.fd-cal-hints-list li::marker { color: var(--fd-dim); }
.fd-cal-scroll { overflow-x: auto; overflow-y: hidden; min-height: 0; scrollbar-width: thin; }
/* 两列：左边星期标签，右边月标 + 周网格；列数由 --fd-cal-weeks 决定，格子 1fr 撑满卡片宽度 */
.fd-cal-inner {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr);
  grid-template-rows: auto auto;
  column-gap: 6px; row-gap: 5px;
  align-items: start;
  width: 100%;
}
.fd-cal-months {
  grid-column: 2; grid-row: 1;
  display: grid;
  grid-template-columns: repeat(var(--fd-cal-weeks, 27), minmax(0, 1fr));
  column-gap: 2px;
  height: 13px; font-size: 9px; color: var(--fd-dim);
}
.fd-cal-month { grid-row: 1; white-space: nowrap; }
.fd-cal-dows { grid-column: 1; grid-row: 2; display: grid; grid-template-rows: repeat(7, minmax(0, 1fr)); gap: 3px; font-size: 9px; color: var(--fd-dim); }
.fd-cal-dows > span { display: flex; align-items: center; justify-content: flex-end; line-height: 1; }
.fd-cal-grid {
  grid-column: 2; grid-row: 2;
  display: grid;
  grid-template-columns: repeat(var(--fd-cal-weeks, 27), minmax(0, 1fr));
  column-gap: 2px;
  min-width: 0;
}
/* 一列 = 一周：7 个方格竖排，格子宽度由列宽决定、高度跟着宽度（aspect-ratio: 1） */
.fd-cal-week { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.fd-cal-grid .fd-cal-cell { width: 100%; height: auto; aspect-ratio: 1; }
.fd-cal-cell {
  display: block; width: 12px; height: 12px; border-radius: 3px;
  background: color-mix(in oklab, var(--fd-text) 7%, transparent);
  outline: 1px solid transparent;
}
.fd-cal-cell[data-level="1"] { background: color-mix(in oklab, var(--fd-ok) 28%, transparent); }
.fd-cal-cell[data-level="2"] { background: color-mix(in oklab, var(--fd-ok) 48%, transparent); }
.fd-cal-cell[data-level="3"] { background: color-mix(in oklab, var(--fd-ok) 70%, transparent); }
.fd-cal-cell[data-level="4"] { background: var(--fd-ok); }
.fd-cal-cell.is-empty { background: transparent; }
.fd-cal-legend { display: flex; align-items: center; gap: 4px; font-size: 10px; color: var(--fd-dim); }

/* ============ 面板：玻璃卡 + 头/体 ============ */
.fd-panel {
  display: flex; flex-direction: column; min-width: 0; min-height: 0;
  padding: 14px; border-radius: var(--fo-card-radius);
  border: 1px solid var(--fo-line);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--fo-taskcard-shadow);
  overflow: hidden;
  animation: fd-rise 180ms cubic-bezier(.22, .61, .36, 1) backwards;
  animation-delay: calc(var(--fd-i, 0) * 24ms);
  transition: border-color 180ms cubic-bezier(.22, .61, .36, 1);
}
/* 流程 1：今日洞察在宿主固定位置间移动时，不重播全卡入场动画。 */
.fd-panel.fd-today { animation: none; }
.fd-panel:hover { border-color: var(--fo-line-hover); }
/* KPI 带按内容定高：窄面板下 6 个小卡会折成两行，绝不能被父级 flex 压扁裁掉 */
.fd-page > .fd-panel, .fd-page > .fd-top { flex: 0 0 auto; }
.fd-panel[data-span="all"] { grid-column: 1 / -1; }
.fd-panel-head {
  display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap;
  margin-bottom: 10px; min-width: 0;
}
.fd-panel-title { font-size: 12px; font-weight: 600; letter-spacing: .02em; }
.fd-panel-hint { font-size: 11px; color: var(--fd-dim); }
.fd-panel-extra { margin-left: auto; font-size: 11px; color: var(--fd-dim); white-space: nowrap; }
.fd-panel-body { flex: 1 1 auto; min-height: 0; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.fd-scroll { overflow: auto; min-height: 0; }

/* ============ 色调：一律走 --fd-tone，不许写死颜色 ============ */
.fd-tone-brand { --fd-tone: var(--fd-brand); }
.fd-tone-ok { --fd-tone: var(--fd-ok); }
.fd-tone-warn { --fd-tone: var(--fd-warn); }
.fd-tone-danger { --fd-tone: var(--fd-danger); }
.fd-tone-idle { --fd-tone: var(--fd-idle); }

/* ============ KPI 气泡行：圆形色圈 + 大数字 + 标签 + 细进度条 ============ */
.fd-kpis {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(148px, 1fr));
  gap: 10px; align-content: start;
}
.fd-kpi {
  display: flex; align-items: center; gap: 10px; min-width: 0;
  padding: 8px 10px; border-radius: 12px;
  background: var(--fd-sunken);
  border: 1px solid var(--fd-line);
}
.fd-kpi-bubble {
  flex: 0 0 auto; width: 54px; height: 54px; border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 17px; font-weight: 600; letter-spacing: -.02em;
  font-variant-numeric: tabular-nums;
  color: var(--fd-tone, var(--fd-brand));
  /* 参考站是 rounded-full + border-2 + bg-<色>/20 + 同色光晕 */
  background: color-mix(in oklab, var(--fd-tone, var(--fd-brand)) 20%, transparent);
  border: 2px solid color-mix(in oklab, var(--fd-tone, var(--fd-brand)) 45%, transparent);
  box-shadow: 0 0 20px color-mix(in oklab, var(--fd-tone, var(--fd-brand)) 28%, transparent);
}
.fd-kpi-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1 1 auto; }
.fd-kpi-label { font-size: 11px; color: var(--fd-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fd-kpi-note { font-size: 10px; color: var(--fd-dim); }
.fd-bar {
  display: block; position: relative; height: 4px; border-radius: 999px; overflow: hidden;
  /* 进度条底槽：border-l1 在亮色下只有 ~1.4% 黑，等于没有槽 —— 用 label 8% */
  background: color-mix(in oklab, var(--dsw-alias-label-primary) 8%, transparent);
}
.fd-bar > i {
  display: block; height: 100%; border-radius: inherit; width: 0;
  background: var(--fd-tone, var(--fd-brand));
  transition: width 260ms cubic-bezier(.22, .61, .36, 1);
}

/* ============ 状态 donut ============ */
.fd-donut { display: flex; align-items: center; gap: 14px; min-height: 0; }
.fd-donut-svg { flex: 0 0 auto; width: 132px; height: 132px; display: block; }
.fd-donut-track { fill: none; stroke: color-mix(in oklab, var(--dsw-alias-label-primary) 8%, transparent); stroke-width: 12; }
.fd-donut-arc {
  fill: none; stroke-width: 12; stroke-linecap: butt;
  stroke: var(--fd-tone, var(--fd-idle));
  transition: stroke-dasharray 320ms cubic-bezier(.22, .61, .36, 1);
}
.fd-donut-center { fill: var(--fd-text); font-size: 20px; font-weight: 600; }
.fd-donut-caption { fill: var(--fd-dim); font-size: 10px; }
.fd-legend { display: flex; flex-direction: column; gap: 7px; min-width: 0; flex: 1 1 auto; }
.fd-legend-row { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 11px; }
.fd-legend-dot {
  flex: 0 0 8px; width: 8px; height: 8px; border-radius: 50%;
  background: var(--fd-tone, var(--fd-idle));
  box-shadow: 0 0 0 2px color-mix(in oklab, var(--fd-tone, var(--fd-idle)) 22%, transparent);
}
.fd-legend-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fd-legend-value { margin-left: auto; color: var(--fd-dim); font-variant-numeric: tabular-nums; }
.fd-legend-pct { flex: 0 0 34px; text-align: right; font-variant-numeric: tabular-nums; }

/* ============ 横向条（项目分布 / 阻塞榜 / 关系概览） ============ */
.fd-list { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.fd-list-row { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 11px; }
.fd-list-label { flex: 0 0 84px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fd-dim); }
.fd-list-bar { flex: 1 1 auto; min-width: 24px; }
.fd-list-value { flex: 0 0 56px; text-align: right; font-variant-numeric: tabular-nums; }
.fd-list-meta { flex: 0 0 auto; font-size: 10px; color: var(--fd-dim); font-variant-numeric: tabular-nums; }
/* 叠加完成率：细条里再画一段更亮的 */
.fd-bar-split { display: block; position: relative; height: 8px; border-radius: 999px; overflow: hidden; background: color-mix(in oklab, var(--dsw-alias-label-primary) 8%, transparent); }
.fd-bar-split > i { position: absolute; inset: 0 auto 0 0; background: color-mix(in oklab, var(--fd-tone, var(--fd-brand)) 55%, transparent); }
.fd-bar-split > b { position: absolute; inset: 0 auto 0 0; background: var(--fd-tone, var(--fd-brand)); border-radius: 999px; }

/* ============ 关系概览：四行 KV ============ */
.fd-kv { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 8px; }
.fd-kv-item {
  display: flex; flex-direction: column; gap: 2px; min-width: 0;
  padding: 8px 10px; border-radius: 12px;
  background: var(--fd-sunken); border: 1px solid var(--fd-line);
}
.fd-kv-label { font-size: 10px; color: var(--fd-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fd-kv-value { font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--fd-tone, var(--fd-text)); }
.fd-kv-hint { font-size: 10px; color: var(--fd-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* ============ 阻塞榜 / 最近动态：可点行 ============ */
.fd-item {
  display: flex; align-items: center; gap: 8px; min-width: 0; width: 100%;
  padding: 6px 8px; border-radius: 9px; text-align: left;
  font: inherit; font-size: 11px; color: var(--fd-text);
  background: transparent; border: 1px solid transparent; cursor: pointer;
  transition: background-color 180ms cubic-bezier(.22, .61, .36, 1), border-color 180ms cubic-bezier(.22, .61, .36, 1);
}
.fd-item:hover { background: var(--fd-surface-2); border-color: var(--fd-line); }
.fd-item:focus-visible { outline: none; border-color: color-mix(in oklab, var(--fd-tone, var(--fd-brand)) 55%, transparent); }
.fd-item-rank {
  flex: 0 0 18px; height: 18px; border-radius: 6px;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 10px; font-variant-numeric: tabular-nums;
  color: var(--fd-tone, var(--fd-brand));
  background: color-mix(in oklab, var(--fd-tone, var(--fd-brand)) 18%, transparent);
}
.fd-item-main { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 1px; }
.fd-item-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fd-item-sub { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10px; color: var(--fd-dim); }
.fd-item-badge {
  flex: 0 0 auto; font-size: 10px; padding: 1px 6px; border-radius: 999px;
  color: var(--fd-tone, var(--fd-dim));
  background: color-mix(in oklab, var(--fd-tone, var(--fd-dim)) 16%, transparent);
  border: 1px solid color-mix(in oklab, var(--fd-tone, var(--fd-dim)) 32%, transparent);
}
.fd-live-dot {
  flex: 0 0 6px; width: 6px; height: 6px; border-radius: 50%;
  background: var(--fd-ok);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--fd-ok) 22%, transparent);
}

/* ============ 最近动态：三列小清单 ============ */
/* 行高必须由内容决定（max-content）：原来 auto 行 + 列上的 min-height:0 会让行塌到 0，
   三行「最近完成」被压进 110px，标题和下一组的组名直接叠字（实机截图可见）。 */
/* 质量 / 周期：全宽卡要横向排（左图例、右分位），别把内容全挤在顶部 */
.fd-quality { flex-direction: row; align-items: center; gap: 32px; }
.fd-quality .fd-legend { flex: 1 1 auto; max-width: 420px; }
.fd-quality .fd-kv { flex: 1 1 auto; grid-template-columns: repeat(2, minmax(0, 1fr)); margin: 0; }

.fd-recent { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; grid-auto-rows: max-content; align-content: start; min-height: 0; }
.fd-recent-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; min-height: 0; }
.fd-recent-title { font-size: 10px; letter-spacing: .06em; text-transform: uppercase; color: var(--fd-dim); }
.fd-empty-line { font-size: 11px; color: var(--fd-dim); padding: 4px 0; }
/* 空态在卡片里垂直居中：卡片按行等高时，空态贴顶会让下半截看起来像没加载完 */
.fd-panel-body > .fd-empty-line:only-child { margin: auto; text-align: center; max-width: 320px; line-height: 1.6; }

/* ============ 空态 ============ */
.fd-empty {
  flex: 1 1 auto; grid-column: 1 / -1; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 8px; padding: 40px 20px; text-align: center; color: var(--fd-dim);
}
.fd-empty-title { font-size: 14px; font-weight: 600; color: var(--fd-text); }
.fd-empty-body { font-size: 12px; max-width: 420px; }

/* ============ 入场 ============ */
@keyframes fd-rise {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: none; }
}


/* ============ AI 诊断：小助手 + 一句话判断 + 结论卡 ============ */
/* 洞察卡的外观与其它卡片完全一致：不设专属边框/底色，只保留定位上下文。 */
.fd-panel[data-mod="ai"] { position: relative; }

/* 两栏：左=状态（上）+ 人物（下），右=判断与明细。 */
.fd-ins {
  display: grid; grid-template-columns: 236px minmax(0, 1fr); gap: 18px 22px;
  min-height: 0; align-items: stretch;
}
.fd-ins-rail {
  display: flex; flex-direction: column; justify-content: space-between; gap: 16px;
  min-width: 0; padding-right: 18px; border-right: 1px solid var(--fd-line);
}
.fd-ins-main { display: flex; flex-direction: column; gap: 10px; min-width: 0; }

.fd-ins-status { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.fd-ins-figure { display: flex; justify-content: center; align-items: flex-end; }
/* 3D 层：加载好之后盖在 SVG 上；没加载好就什么都不显示，SVG 继续当着 */
/* 动图自带透明通道：按原始比例摆，不加底色/外框/圆角，也不裁切。
   SVG 兜底与动图叠在同一格里，否则两者相加会把左栏撑高。 */
.fd-figure { display: grid; grid-template-areas: 'fig'; place-items: center; }
.fd-figure > .fd-bot { grid-area: fig; }
.fd-figure-img {
  grid-area: fig; display: block; width: 168px; max-width: 100%; height: auto;
  border: 0; border-radius: 0; background: none;
  pointer-events: none;
  /* 不用淡入：真实浏览器里 opacity 过渡会卡在 0（CSSTransition currentTime 恒为 0），
     结果就是「图加载了但看不见」。改成加载完直接显示，宁可少一个淡入。 */
  display: none;
}
.fd-figure[data-ready="1"] .fd-figure-img { display: block; }
.fd-figure[data-ready="1"] .fd-bot { display: none; }

/* SVG 兜底时居中；动图有透明底，这一层不需要任何底色、圆角或透视 */
.fd-ins-face { display: grid; place-items: center; }
.fd-ins-headline { font-size: 19px; font-weight: 650; letter-spacing: -.015em; line-height: 1.35; color: var(--fd-text); }
.fd-ins-summary { font-size: 12.5px; line-height: 1.75; color: var(--fd-dim); max-width: 72ch; }

/* ---- 下一步 / 要处理·做得对 / 脚注：结论卡的正文块 ---- */
.fd-ins-next {
  display: flex; flex-direction: column; gap: 4px; min-width: 0;
  padding: 9px 12px; border-radius: 10px;
  border: 1px solid color-mix(in oklab, var(--fd-brand) 26%, var(--fd-line));
  background: color-mix(in oklab, var(--fd-brand) 8%, transparent);
}
.fd-ins-next-tag { font-size: 10px; letter-spacing: .08em; color: var(--fd-brand); }
.fd-ins-next-text { margin: 0; font-size: 12.5px; line-height: 1.7; color: var(--fd-text); overflow-wrap: anywhere; }
.fd-ins-next > .fd-ai-jump { align-self: flex-start; }

/* ---- 长期结论：事实（灰）→ 假设 → if-then 动作；只在宽形态出现 ---- */
.fd-ins-longterm {
  display: flex; flex-direction: column; gap: 5px; min-width: 0;
  padding: 9px 12px; border-radius: 10px;
  border: 1px solid color-mix(in oklab, var(--fd-brand) 22%, var(--fd-line));
  background: color-mix(in oklab, var(--fd-brand) 5%, transparent);
}
.fd-ins-longterm-head { display: flex; align-items: center; gap: 6px; font-size: 10px; letter-spacing: .08em; color: var(--fd-dim); }
.fd-ins-longterm-head > b { margin-left: auto; font-weight: 600; font-variant-numeric: tabular-nums; }
.fd-ins-longterm-fact { margin: 0; font-size: 11px; color: var(--fd-dim); overflow-wrap: anywhere; }
.fd-ins-longterm-hyp { margin: 0; font-size: 12.5px; color: var(--fd-text); overflow-wrap: anywhere; }
.fd-ins-longterm-action { margin: 0; font-size: 12px; line-height: 1.6; color: var(--fd-brand); overflow-wrap: anywhere; }
.fd-ins-longterm-review { display: flex; align-items: center; gap: 8px; font-size: 10.5px; color: var(--fd-dim); }
/* ---- 侧栏头行 / 摘要 / 图表 / 脚注（从旧版恢复） ---- */
/* 卡片自己当容器：@container fdtoday 那两条规则以前从来没生效过（没有元素声明 fdtoday 这个名字），
   于是侧栏里正文一直是「摘要 | 图表」两列、每列 150px。顺手补上卡片内的行间距 ——
   .fd-panel 只有 padding 没有 gap，头行/正文/底部按钮原来是三块贴在一起的。 */
.fd-today {
  container-type: inline-size; container-name: fdtoday; gap: 10px;
  /* 便签纸 = 照 prompt-notes 的簿面搬过来（黄纸 + 棕墨 + 顶部胶口）。
     这里是**唯一**允许字面量颜色的地方：纸色没有对应的宿主令牌，掺令牌只会掺出「土黄」。
     每条都用 light-dark(浅, 深) 写死两套值，所以暗色主题下自动变成深色牛皮纸，
     不会出现「浅色纸上浅字」——这也是测试允许字面量的前提（必须成对给）。 */
  --fd-paper-a: light-dark(#fffdf0, #332d1f);
  --fd-paper-b: light-dark(#fbf3d4, #2b2618);
  --fd-glue-a: light-dark(#f1e4a6, #3d3420);
  --fd-glue-b: light-dark(#fbf0c0, #352e1c);
  --fd-ink: light-dark(#2f2410, #f4ead3);
  --fd-rule: light-dark(#3c2d0a1f, #f5e6c01f);
  --fd-paper-hi: light-dark(#ffffff99, #ffffff14);
  --fd-paper-shadow: light-dark(#0000002e, #00000066);
  /* 摘要盒与图表盒共用一个**固定高度**：两栏永远等高，内容超出在自己盒子里滚动。
     200 = 图表内部（主图 158 + 切换行 24）+ 上下内边距 16 + 边框 2 —— 再小图就会被裁掉。
     要调高度只改这一个值，两边一起变。 */
  --fd-note-h: 200px;
}
.fd-today-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.fd-today-avatar { width: 22px; height: 22px; flex: none; border-radius: 50%; overflow: hidden; background: var(--fd-sunken); display: grid; place-items: center; }
.fd-today-weather { display: flex; align-items: center; gap: 4px; min-width: 0; font-size: 10.5px; color: var(--fd-dim); }
.fd-today-weather .fd-weather-scene { width: 18px; height: 18px; flex: none; }
.fd-today-weather-inline { gap: 3px; font-size: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fd-today-weather-inline .fd-weather-scene { width: 16px; height: 16px; }
.fd-today-avatar-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.fd-today-title { font-size: 13px; font-weight: 600; color: var(--fd-text); border: 0; background: none; padding: 0; cursor: pointer; }
.fd-today-title.is-static { cursor: default; }
.fd-today-tabs { display: flex; align-items: center; gap: 2px; margin-left: auto; }
.fd-today-head-actions { display: flex; align-items: center; gap: 4px; }
.fd-today-body { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px; min-width: 0; }
.fd-today-summary { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
/* 摘要盒和右边图表盒**同一套外壳**：1px 描边、10px 圆角、8px 内边距 —— 左右两栏看起来是一对。
   阅读态就是一页纸：正文直接铺在盒子里，鼠标移上去底色微亮、描边加深，提示可以点进去改；
   编辑态同尺寸、同内边距、同文字位置，只是底色再深一档，写的时候字不会跳。 */
/* 外壳在**容器**上（不是文字层）：描边、圆角、纸色渐变、投影都在这一层，
   里面的 .fd-today-md 只管文字并自己滚动 —— 这样胶口不会被滚走。 */
.fd-today-editor-wrap {
  position: relative; display: flex; flex-direction: column;
  flex: 0 0 auto; height: var(--fd-note-h); min-width: 0;
  border: 1px solid var(--fd-line); border-radius: 10px;
  background: linear-gradient(var(--fd-paper-a), var(--fd-paper-b));
  box-shadow: inset 0 1px 0 var(--fd-paper-hi), 0 1px 2px var(--fd-paper-shadow);
  overflow: hidden;
}
.fd-today-glue {
  flex: none; height: 12px;
  border-bottom: 1px dashed var(--fd-rule);
  background: linear-gradient(var(--fd-glue-a), var(--fd-glue-b));
}
.fd-today-md {
  flex: 1 1 auto; min-height: 0; height: 100%; max-height: none; overflow: auto;
  padding: 10px 14px; border: 0; border-radius: 0; background: transparent;
  font-size: 13px; line-height: 1.72; letter-spacing: .01em; color: var(--fd-ink); cursor: text;
  transition: background-color .14s ease;
}
.fd-today-md.is-hidden { visibility: hidden; }
.fd-today-md-empty { color: var(--fd-dim); }
.fd-md-p { margin: 0 0 6px; }
.fd-today-md > :last-child { margin-bottom: 0; }
.fd-md-h { margin: 0; font-size: 13px; font-weight: 600; line-height: inherit; }
.fd-md-list { margin: 0 0 6px; padding-left: 16px; }
.fd-md-quote { margin: 0 0 6px; padding-left: 8px; border-left: 2px solid var(--fd-line); color: var(--fd-dim); }
.fd-md-pre { margin: 0 0 6px; padding: 6px 8px; background: var(--fd-sunken); border-radius: 6px; overflow: auto; font-size: 11px; }
.fd-md-code-inline { padding: 1px 4px; background: var(--fd-sunken); border-radius: 4px; font-size: 11px; }
.fd-md-link { color: var(--fd-brand); text-decoration: underline; }
.fd-md-hr { border: 0; border-top: 1px solid var(--fd-line); margin: 8px 0; }
.fd-today-editor { position: absolute; left: 0; right: 0; bottom: 0; top: 12px; resize: none; box-sizing: border-box; padding: 10px 14px; opacity: 0; pointer-events: none;

  /* 铺在胶口以下的纸面上，没有自己的边框：写字时不叠出第二层壳 */
  border: 0; border-radius: 0; background: var(--fd-paper-b); color: var(--fd-ink);
  font: 13px/1.72 inherit; letter-spacing: .01em; }
.fd-today-editor.is-editing { opacity: 1; pointer-events: auto; }
.fd-today-editor:focus-visible { outline: none; border-color: color-mix(in oklab, var(--fd-brand) 38%, transparent); }
@media (hover: hover) and (pointer: fine) {
  .fd-today-md:hover { background: var(--fd-rule); }
}
.fd-today-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.fd-today-note { margin: 0; font-size: 10.5px; color: var(--fd-dim); }
.fd-today-chart { min-width: 0; height: var(--fd-note-h); border: 1px solid var(--fd-line); border-radius: 10px; padding: 8px 10px; overflow: hidden; }
.fd-today-foot { display: flex; justify-content: flex-end; margin-left: auto; }
.fd-today-fold-text { font-size: 11px; color: var(--fd-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.fd-today-split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: stretch; gap: 12px; min-width: 0; }
.fd-today-split > * { min-width: 0; }
.fd-today-dash { gap: 12px; }
.fd-today-head-inline { align-items: center; margin-bottom: 0; }
.fd-today-head-inline .fd-ins-headline { flex: 1 1 auto; min-width: 0; }
.fd-today-dash .fd-today-editor { min-height: 84px; }
@container fdtoday (max-width: 560px) {
  .fd-today-body, .fd-today-split { grid-template-columns: minmax(0, 1fr); }
}
@container fdtoday (max-width: 640px) {
  .fd-today-dash .fd-ins { grid-template-columns: minmax(0, 1fr); }
  .fd-today-dash .fd-ins-rail { padding-right: 0; padding-bottom: 12px; border-right: 0; border-bottom: 1px solid var(--fd-line); }
}

/* ---- 总览右栏：问题 / 做得对 / 脚注 ---- */
.fd-ins-block { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.fd-ins-block-head { display: flex; align-items: center; gap: 6px; font-size: 10.5px; color: var(--fd-dim); }
.fd-ins-block-head > b { margin-left: auto; font-weight: 600; font-variant-numeric: tabular-nums; }
.fd-ins-block-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--fd-dim); flex: none; }
.fd-ins-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.fd-ins-row { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; gap: 6px; align-items: start; }
.fd-ins-mark { width: 16px; height: 16px; border-radius: 50%; font-size: 9.5px; display: grid; place-items: center;
  background: var(--fd-sunken); color: var(--fd-dim); }
.fd-tone-danger .fd-ins-mark { background: color-mix(in oklab, var(--fd-danger) 18%, transparent); color: var(--fd-danger); }
.fd-tone-warn .fd-ins-mark { background: color-mix(in oklab, var(--fd-warn) 18%, transparent); color: var(--fd-warn); }
.fd-tone-ok .fd-ins-mark { background: color-mix(in oklab, var(--fd-ok) 18%, transparent); color: var(--fd-ok); }
.fd-ins-row-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.fd-ins-row-text { font-size: 12px; line-height: 1.6; color: var(--fd-text); overflow-wrap: anywhere; }
.fd-ins-row-ev { font-size: 10.5px; color: var(--fd-dim); overflow-wrap: anywhere; }
.fd-ins-acts { display: flex; align-items: center; gap: 4px; }
.fd-ins-foot { display: flex; flex-direction: column; gap: 8px; padding-top: 8px; border-top: 1px solid var(--fd-line); }
.fd-ins-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.fd-ins-chip { font-size: 10.5px; color: var(--fd-dim); padding: 2px 8px; border-radius: 999px; background: var(--fd-sunken); }

/* ---- 按钮系统：次要 = 描边，主要 = 实心；浮起只给指针设备 ---- */
.fd-today .fd-ai-jump,
.fd-today .fd-ai-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  height: 24px; padding: 0 10px; border-radius: 7px;
  border: 1px solid var(--fd-line); background: transparent; color: var(--fd-dim);
  font: inherit; font-size: 11px; line-height: 1; white-space: nowrap; cursor: pointer;
  transition: background-color .14s ease, color .14s ease, border-color .14s ease, transform .14s ease;
}
.fd-today .fd-ai-btn {
  background: var(--fd-brand); border-color: transparent;
  color: var(--dsw-alias-bg-base); font-weight: 600;
}
.fd-today .fd-ai-jump:disabled,
.fd-today .fd-ai-btn:disabled { opacity: .5; cursor: not-allowed; }
.fd-today button:focus-visible { outline: 2px solid var(--fd-brand); outline-offset: 2px; }
@media (hover: hover) and (pointer: fine) {
  .fd-today .fd-ai-jump:hover { background: var(--fd-sunken); color: var(--fd-text); border-color: var(--fd-line-strong); }
  .fd-today .fd-ai-btn:hover { background: color-mix(in oklab, var(--fd-brand) 86%, var(--dsw-alias-bg-base)); }
}
.fd-today .fd-ai-jump:active,
.fd-today .fd-ai-btn:active { transform: translateY(1px); }

/* tabs = 分段控件：容器一块浅底，选中项浮起 */
.fd-today-tabs { display: flex; align-items: center; gap: 0; margin-left: auto; padding: 2px; border-radius: 8px; background: var(--fd-sunken); }
.fd-today-tabs .fd-ai-jump { height: 22px; padding: 0 9px; border: 0; border-radius: 6px; background: transparent; color: var(--fd-dim); }
.fd-today-tabs .fd-ai-jump[aria-pressed="true"] {
  background: var(--fd-surface); color: var(--fd-text); font-weight: 600;
  box-shadow: 0 1px 2px color-mix(in oklab, var(--fd-text) 14%, transparent);
}

/* ---- 推理链：事实 → 假设 → 反证 → 动作 → 验收 ---- */
.fd-ins-chain { position: relative; display: flex; flex-direction: column; gap: 6px; margin-top: 3px; padding-left: 15px; }
.fd-ins-chain::before { content: ''; position: absolute; left: 3px; top: 6px; bottom: 8px; width: 1px; background: var(--fd-line-strong); }
.fd-ins-chain-row { position: relative; display: grid; grid-template-columns: 28px minmax(0, 1fr); gap: 8px; align-items: start; }
.fd-ins-chain-row::before {
  content: ''; position: absolute; left: -15px; top: 4px; width: 6px; height: 6px;
  border-radius: 50%; background: var(--fd-surface); border: 1.5px solid var(--fd-brand); box-sizing: border-box;
}
.fd-ins-chain-row.is-action::before { background: var(--fd-brand); }
.fd-ins-chain-label { font-size: 10px; letter-spacing: .04em; color: var(--fd-dim); padding-top: 1px; }
.fd-ins-longterm-falsifier { margin: 0; font-size: 11.5px; line-height: 1.6; color: var(--fd-dim); overflow-wrap: anywhere; }
.fd-ins-longterm-metric { margin: 0; font-size: 11px; line-height: 1.6; color: var(--fd-dim); overflow-wrap: anywhere; }
.fd-ins-longterm .fd-ins-longterm-action { font-size: 12.5px; font-weight: 600; }
.fd-ins-headline { font-size: 20px; }

/* ---- 分区：记录 / 深度 / 关联任务 / 标签与操作 ---- */
.fd-zone { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding: 10px 12px;
  border: 1px solid var(--fd-line); border-radius: 10px; background: var(--fd-surface); }
.fd-zone-record { gap: 8px; }
.fd-zone-deep { gap: 8px; }
.fd-today-dash { width: 100%; box-sizing: border-box; padding: 12px; border-radius: 16px; align-self: start; }
.fd-today-dash .fd-tic-insight-charts { min-height: 96px; }
.fd-today-dash .fd-today-editor-wrap { min-height: 76px; }
.fd-zone-tasks .fd-ins-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 16px; }
.fd-today-dash .fd-ins-longterm-fact,
.fd-today-dash .fd-ins-longterm-hyp,
.fd-today-dash .fd-ins-longterm-action,
.fd-today-dash .fd-ins-longterm-falsifier,
.fd-today-dash .fd-ins-longterm-metric { font-size: 11px; line-height: 1.5; }
.fd-today-dash .fd-today-chart { padding: 8px 10px; }
.fd-today-dash .fd-ins-chain { gap: 2px; }
.fd-today-dash .fd-ins-chain-label { font-size: 9.5px; }
.fd-today-dash .fd-ins-longterm { gap: 3px; }
.fd-today-dash .fd-ins-longterm-head { font-size: 9.5px; }
.fd-today-dash .fd-ins-longterm-review { font-size: 10px; }
.fd-today-dash .fd-ins-next { padding: 7px 10px; }
.fd-today-dash .fd-ins-next-text { font-size: 12px; line-height: 1.55; }
.fd-today-dash .fd-mini-bars { height: 34px; }
.fd-today-dash .fd-ring { width: 52px; height: 52px; }
.fd-today-dash .fd-deep-body { gap: 8px 18px; }
.fd-today-dash .fd-deep-minis { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.fd-today-dash .fd-zone { gap: 6px; }
.fd-today-dash .fd-ins-chain-row p { line-height: 1.45; }
.fd-today-dash .fd-ins-longterm-fact { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.fd-zone-tasks { gap: 6px; }
.fd-zone-foot { flex-direction: row; align-items: center; justify-content: space-between; gap: 10px; }
.fd-zone-foot .fd-ins-chips { flex: 1 1 auto; min-width: 0; }
.fd-zone-foot .fd-today-foot { margin-left: auto; flex: none; }
.fd-zone-head { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 10.5px; color: var(--fd-dim); }
.fd-zone-head > b { font-size: 11px; font-weight: 600; color: var(--fd-text); }
.fd-zone-empty { margin: 0; font-size: 11px; color: var(--fd-dim); }
.fd-ico { flex: none; width: 13px; height: 13px; color: var(--fd-dim); }
.fd-ico path { fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }

/* 深度：一张卡，内部是一个 grid（bento 机制：少轨道、同一 gap、按区域挂块），不画分割线 */
.fd-deep-body {
  display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
  grid-template-areas: 'main side';
  gap: 10px 24px; align-items: start;
}
.fd-deep-main { grid-area: main; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.fd-deep-side { grid-area: side; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.fd-zone-deep .fd-ins-next,
.fd-zone-deep .fd-ins-longterm { border: 0; background: transparent; padding: 0; border-radius: 0; }
.fd-deep-minis { display: flex; flex-direction: column; gap: 10px; }
.fd-mini { margin: 0; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.fd-mini figcaption { display: flex; align-items: center; gap: 4px; font-size: 9.5px; letter-spacing: .04em; color: var(--fd-dim); }
.fd-mini-bars { display: flex; align-items: flex-end; gap: 3px; height: 46px; }
.fd-mini-col { flex: 1; display: flex; align-items: flex-end; gap: 1px; height: 100%; }
.fd-mini-col i { flex: 1; min-height: 1px; display: block; border-radius: 2px 2px 0 0; }
.fd-mini-col i.is-created { background: color-mix(in oklab, var(--fd-brand) 28%, transparent); }
.fd-mini-col i.is-done { background: var(--fd-brand); }
.fd-mini-note { margin: 0; font-size: 9.5px; color: var(--fd-dim); font-variant-numeric: tabular-nums; }
.fd-mini-ring { align-items: center; }
.fd-ring { --p: 0%; width: 64px; height: 64px; border-radius: 50%; display: grid; place-items: center; position: relative;
  background: conic-gradient(var(--fd-brand) var(--p), var(--fd-sunken) 0); }
.fd-ring::after { content: ''; position: absolute; inset: 6px; border-radius: 50%; background: var(--fd-surface); }
.fd-ring b { position: relative; z-index: 1; font-size: 12px; font-variant-numeric: tabular-nums; }
.fd-mini-ring figcaption { justify-content: center; }

/* 天气：动画 + hover tooltip */
.fd-weather-card { position: relative; display: flex; flex-direction: column; gap: 4px; padding: 8px 9px;
  border-radius: 10px; border: 1px solid var(--fd-line); background: var(--fd-surface); }
.fd-weather-row { display: flex; align-items: center; gap: 9px; min-width: 0; width: 100%; }
.fd-weather-updated { margin-left: auto; padding-left: 6px; font-size: 9.5px; color: var(--fd-dim); white-space: nowrap; }
.fd-weather-row .fd-weather-scene { width: 44px; height: 44px; flex: none; }
.fd-weather-scene { flex: none; width: 34px; height: 34px; color: var(--fd-dim); overflow: visible; }
.fd-weather-copy { display: flex; flex-direction: column; min-width: 0; }
.fd-weather-copy b { font-size: 11.5px; font-weight: 600; color: var(--fd-text); }
.fd-weather-copy span { font-size: 10px; color: var(--fd-dim); }
.fd-weather-tip { position: absolute; left: 0; top: calc(100% + 6px); z-index: 30; width: 264px;
  display: none; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: 9px;
  background: var(--fd-text); color: var(--dsw-alias-bg-base); font-size: 10.5px; line-height: 1.55;
  box-shadow: 0 8px 20px color-mix(in oklab, var(--fd-text) 28%, transparent); }
.fd-weather-tip b { font-size: 10.5px; }
/* 天气含义表：列宽随内容，今天那一行整行高亮，和悬浮卡里的天气词对上 */
.fd-weather-tip-table { width: 100%; border-collapse: collapse; font-size: 10px; line-height: 1.45; }
.fd-weather-tip-table th, .fd-weather-tip-table td { padding: 3px 4px; text-align: left; vertical-align: top;
  border-bottom: 1px solid color-mix(in oklab, currentColor 18%, transparent); }
.fd-weather-tip-table thead th { font-weight: 500; opacity: .68;
  border-bottom-color: color-mix(in oklab, currentColor 30%, transparent); }
.fd-weather-tip-table tbody tr:last-child th, .fd-weather-tip-table tbody tr:last-child td { border-bottom: 0; }
.fd-weather-tip-table th[scope="row"] { width: 52px; min-width: 52px; white-space: nowrap; font-weight: 600; }
.fd-weather-tip-icon { font-size: 14px; line-height: 1; margin-right: 2px; }
.fd-weather-tip-table tr[data-current="1"] { background: color-mix(in oklab, currentColor 14%, transparent); }
.fd-weather-now { margin-left: 4px; padding: 0 3px; border-radius: 4px; font-size: 8.5px; font-weight: 500;
  opacity: .82; box-shadow: inset 0 0 0 1px color-mix(in oklab, currentColor 45%, transparent); }
.fd-weather-card:hover .fd-weather-tip,
.fd-weather-card:focus-visible .fd-weather-tip { display: flex; }
.fd-weather-card:focus-visible { outline: 2px solid var(--fd-brand); outline-offset: 2px; }
.fd-w-sun { fill: color-mix(in oklab, var(--fd-warn) 24%, transparent); stroke: var(--fd-warn); stroke-width: 1.2; }
.fd-w-rays { transform-origin: 20px 20px; animation: fd-spin 24s linear infinite; stroke: var(--fd-warn); stroke-width: 1.2; fill: none; }
.fd-w-cloud { fill: color-mix(in oklab, var(--fd-dim) 18%, transparent); stroke: var(--fd-dim); stroke-width: 1; animation: fd-drift 6s ease-in-out infinite; }
.fd-w-drop { stroke: color-mix(in oklab, var(--fd-idle) 80%, transparent); stroke-width: 1.4; stroke-linecap: round; animation: fd-fall 1.2s linear infinite; }
.fd-w-drop:nth-of-type(2) { animation-delay: .3s; }
.fd-w-drop:nth-of-type(3) { animation-delay: .6s; }
.fd-w-bolt { fill: var(--fd-warn); stroke: none; animation: fd-flash 2.4s steps(1) infinite; }
@keyframes fd-spin { to { transform: rotate(360deg); } }
@keyframes fd-drift { 0%, 100% { transform: translateX(0); } 50% { transform: translateX(2px); } }
@keyframes fd-fall { 0% { opacity: 0; transform: translateY(-2px); } 30% { opacity: 1; } 100% { opacity: 0; transform: translateY(4px); } }
@keyframes fd-flash {
  0% { opacity: 0; }
  82% { opacity: 0; }
  86% { opacity: 1; }
  90% { opacity: 1; }
  100% { opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .fd-w-rays, .fd-w-cloud, .fd-w-drop, .fd-w-bolt { animation: none !important; }
}
@media (max-width: 640px) {
  .fd-deep-body { grid-template-columns: minmax(0, 1fr); grid-template-areas: 'main' 'side'; }
}
@media (max-width: 560px) {
  .fd-deep-minis { grid-template-columns: minmax(0, 1fr); }
}

/* 天气与下方文字左对齐：去掉卡片内边距与描边，只留内容和 tooltip */
.fd-weather-card { border: 0; background: transparent; padding: 0; }

/* 左栏「今日结构」：ECharts 环图 + 图例（今天只画今天，和右侧趋势不重复） */
.fd-rail-chart { margin: 0; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.fd-rail-chart-box { height: 190px; min-width: 0; }
.fd-rail-chart-legend { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 10px; font-size: 9.5px; color: var(--fd-dim); }
.fd-rail-chart-legend i { display: inline-block; width: 6px; height: 6px; border-radius: 2px; margin-right: 4px; vertical-align: middle; background: var(--fd-dim); }
.fd-rail-chart-legend i.fd-tone-ok { background: var(--fd-ok); }
.fd-rail-chart-legend i.fd-tone-brand { background: var(--fd-brand); }
.fd-rail-chart-legend i.fd-tone-danger { background: var(--fd-danger); }
.fd-rail-chart-legend i.fd-tone-idle { background: var(--fd-idle); opacity: .55; }
.fd-rail-flow { margin: 0; display: flex; flex-direction: column; gap: 2px; color: var(--fd-brand); min-width: 0; }
.fd-flow-box { height: 108px; min-width: 0; }
.fd-flow-box .fd-tic-chart-canvas { height: 100%; }
.fd-river-legend { display: flex; flex-wrap: wrap; justify-content: center; gap: 2px 8px; font-size: 9px; color: var(--fd-dim); }
.fd-river-legend span { display: flex; align-items: center; gap: 3px; max-width: 74px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fd-river-legend i { width: 6px; height: 6px; border-radius: 2px; flex: none; }
.fd-rail-flow-note { margin: 0; font-size: 9px; color: var(--fd-dim); text-align: center; }
.fd-rail-flow-empty { margin: 0; font-size: 9px; color: var(--fd-dim); }
.fd-rail-empty { margin: 0; font-size: 10px; color: var(--fd-dim); }

`

/** 幂等注入：宿主文档里已有同 id 的 <style> 就不重复插。 */
export function injectStyles(doc) {
  const d = doc && typeof doc.createElement === 'function' ? doc : (typeof document === 'undefined' ? null : document)
  if (!d || typeof d.getElementById !== 'function') return false
  if (d.getElementById(STYLE_ID)) return false
  const el = d.createElement('style')
  el.id = STYLE_ID
  el.textContent = CSS
  const host = d.head || d.documentElement
  if (!host) return false
  host.appendChild(el)
  return true
}

export default CSS
