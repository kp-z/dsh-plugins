/**
 * dsh-xcity-monitor 客户端半体：DSH 主区的深色指挥台大屏。
 *
 * ## 组件结构（R546）
 *
 *   Dashboard（状态与采样都在这里，不往下传）
 *     ├─ Header      标题 + 目标切换器 + 连接状态点 + 最后更新 + 错误码
 *     ├─ KPI 行      第几天 / 世界时间 / tick / 角色数 / 运行·暂停徽章
 *     ├─ Card 平均需求    Ring ×3（体力 / 社交 / 饥饿）
 *     ├─ Card 时间序列    tick 速率 + 需求均值（两张 SVG 面积图）
 *     ├─ Card 成长        agents[].skills（派生熟练度，只读）
 *     ├─ Card 动机        runtime.intentStats.byDriver（候选次数）
 *     ├─ Card Token 消耗  billable / input / output / cacheRead + 轮数（24h / 全部）
 *     └─ 控制             启动 / 停止（lifecycle）+ 重开（command）
 *
 * ## 三种节奏（卡69-4）
 *
 * world 2 秒（要跟手）、lifecycle 5 秒（它决定按钮能不能点）、tokens 30 秒
 * （上游扫日志算出来的，跟着 2 秒轮询只会烧 CPU）。三个各自成环：慢的那个挂了，
 * 不该把快的那两个一起拖住。
 *
 * ## 为什么探活不在这里做
 *
 * 大屏要同时看本地和云端两份世界，云端在别的机器上；浏览器直连会被 CORS 和证书挡住，
 * 主机名/IP 更不能写进客户端（正式与测试环境的地址不同）。所以探活、代理、
 * 错误码归一化全在服务端半体，客户端只认一个同源前缀 /xcity-monitor/api。
 *
 * ## 为什么掉线不清空
 *
 * 掉线恰恰是看板最需要被看见的时刻，把面板清空等于把证据删掉。快照按目标缓存在
 * cacheRef 里，失败只更新状态点与错误码，数据留在屏幕上（并标出最后更新时间）。
 * Token 卡同理（卡69-4）：拉不到就留着上一次成功的四个数 + 错误码，绝不清空；
 * 但**换目标就清空**——A 的消耗不能挂到 B 头上。
 *
 * ## 视觉层（卡70）
 *
 * 不再逐处写内联样式：token + 规则收在下面那一份 `CSS` 里，apply 时注入
 * document.head（幂等，卸载摘掉）。组件只挂类名与色调键（xm-tone-*），
 * 颜色一律走宿主 --dsw-alias-* 令牌的 color-mix，写法与数值照抄
 * packages/dsh-cove-task 的 styles.js / dashboardStyles.js。
 */
(function () {
  window.__ModuleLoader__.load({
    id: 'dsh-xcity-monitor',
    factory: function (require) {
      const React = require('react')
      const h = React.createElement

      const KEY = 'xcity-monitor'
      const API = '/xcity-monitor/api'
      // 卡69-4：三种数据三种节奏，别用一个常量把它们绑在一起。
      const WORLD_MS = 2000
      const LIFECYCLE_MS = 5000
      const TOKENS_MS = 30000
      const HISTORY_MAX = 60

      /* ── 视觉层（卡70）─────────────────────────────────────────────
       *
       * 照抄 packages/dsh-cove-task/src/client/styles.js + dashboardStyles.js 的规则：
       * 深色玻璃卡片 = color-mix(宿主 --dsw-alias-bg-layer-1 92%) + 1px 描边 +
       * 紧投影 + 轻模糊；刻度（圆角/间距/页边距）收成一组 --xm-* 变量，组件只引用。
       * 零字面量颜色：明暗两套跟着宿主令牌走，不再写死 #hex。
       * 类名统一前缀 xm-，样式表由 ensureStyles 注入一次（幂等），卸载时摘掉。
       */
      const STYLE_ID = 'dsh-xcity-monitor-style'

      const CSS = `
.xm {
  /* 玻璃三件套 + 状态令牌（与 cove 同一条口径：结构线用 label-primary 的百分比，
     不另开灰阶）。
     宿主令牌带兜底值：宿主里永远不会用到（令牌已定义），只有脱离宿主的独立页
     （tools/standalone）才落到兜底 —— 否则 var() 解析失败会把底色/描边整块吃掉。
     兜底值取的就是 cove 深色档的同一组数，不是新色板。 */
  --xm-line: color-mix(in oklab, var(--dsw-alias-border-l2, rgba(255, 255, 255, .12)) 55%, transparent);
  --xm-line-hover: color-mix(in oklab, var(--dsw-alias-label-primary, #f9fafb) 45%, transparent);
  --xm-surface: color-mix(in oklab, var(--dsw-alias-bg-layer-1, #232324) 92%, transparent);
  --xm-sub: color-mix(in oklab, var(--dsw-alias-label-primary, #f9fafb) 5%, transparent);
  --xm-sunken: color-mix(in oklab, var(--dsw-alias-label-primary, #f9fafb) 4%, transparent);
  --xm-text: var(--dsw-alias-label-primary, #f9fafb);
  --xm-dim: var(--dsw-alias-label-secondary, var(--dsw-alias-label-primary, #cfd3d6));
  --xm-brand: var(--dsw-alias-brand-primary, #f9fafb);
  --xm-ok: var(--dsw-alias-state-success-primary, #22c55e);
  --xm-warn: var(--dsw-alias-state-warn-primary, #e0a458);
  --xm-danger: var(--dsw-alias-state-error-primary, #ef4444);
  --xm-idle: var(--dsw-alias-state-idle-primary, var(--dsw-alias-label-secondary, #81858c));
  /* 卡投影必须紧：blur 一大，暗色里就变成发光 */
  --xm-shadow: 0 1px 2px color-mix(in oklab, var(--dsw-alias-label-primary, #f9fafb) 7%, transparent), 0 8px 24px -14px color-mix(in oklab, var(--dsw-alias-label-primary, #f9fafb) 12%, transparent);
  --xm-blur: blur(10px);
  /* 刻度：侧栏窄，圆角取参考的小档（主卡 20 → 16，卡内小格 12，按钮 8） */
  --xm-gutter: 14px;
  --xm-gap: 12px;
  --xm-radius: 16px;
  --xm-radius-sm: 12px;
  --xm-radius-xs: 8px;
  --xm-ease: cubic-bezier(.2, .8, .2, 1);
  --xm-dur: 180ms;
  --xm-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;

  box-sizing: border-box;
  min-height: 100%;
  display: flex;
  flex-direction: column;
  gap: var(--xm-gap);
  padding: var(--xm-gutter);
  /* 面板宽度由宿主决定：响应式一律按「面板自己多宽」判断，不用 @media */
  container-type: inline-size;
  container-name: xmpanel;
  background-color: var(--dsw-alias-bg-base, #151517);
  /* 画布底与 cove 同一配方：底色 55% + layer-1 35% 的斜向渐变，卡片浮在上面才有层次 */
  background-image: linear-gradient(135deg, color-mix(in oklab, var(--dsw-alias-bg-base, #151517) 55%, transparent), color-mix(in oklab, var(--dsw-alias-bg-layer-1, #232324) 35%, transparent));
  color: var(--xm-text);
  font: 12px/1.5 system-ui, -apple-system, "PingFang SC", sans-serif;
}
.xm *, .xm *::before, .xm *::after { box-sizing: border-box; }
.xm :focus-visible { outline: 2px solid var(--xm-brand); outline-offset: 1px; }

/* 色调槽：组件只挂 tone 类，规则里只读 --xm-tone（cove 的 .fd-tone-* 同构） */
.xm-tone-brand { --xm-tone: var(--xm-brand); }
.xm-tone-ok { --xm-tone: var(--xm-ok); }
.xm-tone-warn { --xm-tone: var(--xm-warn); }
.xm-tone-danger { --xm-tone: var(--xm-danger); }
.xm-tone-idle { --xm-tone: var(--xm-idle); }

/* ============ 头：标题 / 目标切换 / 连接状态 ============ */
.xm-head {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  padding-bottom: 10px; border-bottom: 1px solid var(--xm-line);
}
.xm-brand { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.xm-brand-title { font-size: 14px; font-weight: 600; letter-spacing: .1em; white-space: nowrap; }
.xm-brand-sub { font-size: 10px; letter-spacing: .12em; color: var(--xm-dim); white-space: nowrap; }
.xm-note { font-size: 11px; color: var(--xm-dim); }
.xm-note.is-error { color: var(--xm-danger); }

/* 目标切换：胶囊组；选中态用 cove 的 selected-bg 12% / selected-line 24% */
.xm-tabs { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
.xm-tab {
  display: inline-flex; align-items: center; gap: 5px;
  height: 24px; padding: 0 9px; border-radius: 999px;
  border: 1px solid var(--xm-line); background: transparent;
  color: var(--xm-dim); font: inherit; font-size: 11px; cursor: pointer;
  transition: background-color var(--xm-dur) var(--xm-ease), border-color var(--xm-dur) var(--xm-ease), color var(--xm-dur) var(--xm-ease);
}
.xm-tab:hover { color: var(--xm-text); border-color: var(--xm-line-hover); background: var(--xm-sub); }
.xm-tab[data-active="1"] {
  color: color-mix(in oklab, var(--xm-brand) 60%, var(--xm-text));
  background: color-mix(in oklab, var(--xm-brand) 12%, transparent);
  border-color: color-mix(in oklab, var(--xm-brand) 24%, transparent);
}
.xm-dot {
  flex: 0 0 5px; width: 5px; height: 5px; border-radius: 50%;
  background: var(--xm-tone);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--xm-tone) 20%, transparent);
}
.xm-status {
  margin-left: auto; display: flex; align-items: center; gap: 6px;
  flex-wrap: wrap; font-size: 11px; color: var(--xm-dim);
}
.xm-live {
  flex: 0 0 6px; width: 6px; height: 6px; border-radius: 50%;
  background: var(--xm-tone);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--xm-tone) 22%, transparent);
}
.xm-status-text { color: var(--xm-tone); }
.xm-code {
  font: 10px/1.4 var(--xm-mono); padding: 1px 6px; border-radius: 999px;
  color: var(--xm-danger);
  background: color-mix(in oklab, var(--xm-danger) 14%, transparent);
  border: 1px solid color-mix(in oklab, var(--xm-danger) 32%, transparent);
}

/* ============ KPI 行：小格网（不是一排裸文本） ============
   固定 5 列（= 五格 KPI），不是 auto-fit：auto-fit 在 400 宽上会排成 4 列，
   第五格自己独占一行（实机量过）。窄面板按容器查询降到 3 列。 */
.xm-kpis { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; }
.xm-kpi {
  display: flex; flex-direction: column; gap: 2px; min-width: 0;
  padding: 7px 10px; border-radius: var(--xm-radius-sm);
  background: var(--xm-sunken); border: 1px solid var(--xm-line);
}
.xm-kpi-label {
  font-size: 10px; letter-spacing: .06em; color: var(--xm-dim);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* 15px 与环形里的数字同一档：400 宽侧栏下一格只有 68px（内容 48px），
   16px 的三个汉字刚好顶到边，会触发省略号。 */
.xm-kpi-value {
  font-size: 15px; font-weight: 600; line-height: 1.25;
  font-variant-numeric: tabular-nums;
  color: var(--xm-tone, var(--xm-text));
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* ============ 卡片：玻璃 + 卡头（cove 的 .fd-panel / .fd-panel-head） ============ */
.xm-card {
  display: flex; flex-direction: column; gap: 8px; min-width: 0;
  padding: 12px 14px; border-radius: var(--xm-radius);
  border: 1px solid var(--xm-line);
  background: var(--xm-surface);
  box-shadow: var(--xm-shadow);
  backdrop-filter: var(--xm-blur); -webkit-backdrop-filter: var(--xm-blur);
  overflow: hidden;
}
.xm-card-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.xm-card-title { font-size: 12px; font-weight: 600; letter-spacing: .02em; white-space: nowrap; }
.xm-card-note {
  margin-left: auto; min-width: 0; font-size: 10px; color: var(--xm-dim);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* 下半区：窄了自动单列 */
.xm-lower { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: var(--xm-gap); }

/* ============ 环形：只换配色/描边/字号，dashoffset 机制不动 ============ */
.xm-rings { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; justify-items: center; }
.xm-ring { display: flex; flex-direction: column; align-items: center; gap: 3px; min-width: 0; }
.xm-ring-box { position: relative; width: 70px; height: 70px; }
.xm-ring-svg { display: block; width: 70px; height: 70px; transform: rotate(-90deg); }
.xm-ring-track { fill: none; stroke: color-mix(in oklab, var(--xm-text) 9%, transparent); stroke-width: 3; }
.xm-ring-arc {
  fill: none; stroke: var(--xm-tone); stroke-width: 3; stroke-linecap: round;
  transition: stroke-dashoffset 400ms var(--xm-ease);
}
.xm-ring-num {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  font: 600 15px/1 var(--xm-mono); font-variant-numeric: tabular-nums; color: var(--xm-text);
}
.xm-ring-num[data-empty="1"] { color: var(--xm-idle); }
.xm-ring-label { font-size: 10px; letter-spacing: .04em; color: var(--xm-dim); }

/* ============ 面积图：网格只画真实刻度并压暗，刻度文字保持可读 ============ */
.xm-series { display: flex; flex-direction: column; gap: 10px; }
.xm-chart-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 10px; color: var(--xm-dim); }
.xm-chart-value { font: 600 11px/1 var(--xm-mono); font-variant-numeric: tabular-nums; color: var(--xm-tone); }
.xm-chart { display: block; width: 100%; overflow: visible; }
.xm-chart-grid { stroke: color-mix(in oklab, var(--xm-text) 10%, transparent); stroke-width: 1; }
.xm-chart-tick { fill: var(--xm-dim); font: 8px var(--xm-mono); }
.xm-chart-line { fill: none; stroke: var(--xm-tone); stroke-width: 1.6; stroke-linejoin: round; stroke-linecap: round; }
.xm-chart-stop-a { stop-color: var(--xm-tone); stop-opacity: .3; }
.xm-chart-stop-b { stop-color: var(--xm-tone); stop-opacity: 0; }
.xm-chart-dot { fill: var(--xm-tone); }
.xm-wait {
  display: flex; align-items: center; justify-content: center;
  border: 1px dashed var(--xm-line); border-radius: var(--xm-radius-sm);
  color: var(--xm-idle); font-size: 10px;
}

/* ============ 两栏 KV 行（Token 卡） ============ */
.xm-rows { display: flex; flex-direction: column; gap: 3px; }
.xm-row {
  display: flex; align-items: baseline; justify-content: space-between; gap: 8px;
  padding-bottom: 3px; border-bottom: 1px solid color-mix(in oklab, var(--xm-text) 6%, transparent);
}
.xm-row:last-child { padding-bottom: 0; border-bottom: 0; }
.xm-row-label { font-size: 10px; letter-spacing: .02em; color: var(--xm-dim); font-family: var(--xm-mono); }
.xm-row-value {
  font-size: 12px; font-weight: 600; font-family: var(--xm-mono);
  font-variant-numeric: tabular-nums; color: var(--xm-tone, var(--xm-text));
}

/* 成长清单 / 动机计数 */
.xm-list { display: flex; flex-direction: column; gap: 5px; }
.xm-grow { display: flex; align-items: baseline; gap: 8px; min-width: 0; font-size: 11px; }
.xm-grow-name {
  flex: 0 0 auto; width: 46px; color: var(--xm-dim);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.xm-grow-skills {
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: var(--xm-mono); color: var(--xm-text);
}
.xm-drivers { display: flex; flex-wrap: wrap; gap: 6px; }
.xm-driver {
  display: inline-flex; align-items: baseline; gap: 5px;
  padding: 2px 8px; border-radius: 999px;
  border: 1px solid var(--xm-line); background: var(--xm-sub);
}
.xm-driver-key { font: 10px/1.4 var(--xm-mono); color: var(--xm-dim); }
.xm-driver-value { font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--xm-tone, var(--xm-text)); }
.xm-hint { font-size: 10px; line-height: 1.6; color: var(--xm-dim); }
.xm-note-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 10px; line-height: 1.6; color: var(--xm-dim); }

/* ============ 按钮（cove 的 .fo-btn：26 高 / 8 圆角 / 描边态） ============ */
.xm-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  height: 26px; padding: 0 12px; border-radius: var(--xm-radius-xs);
  font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer;
  color: var(--xm-text); background: var(--xm-sub); border: 1px solid var(--xm-line);
  transition: transform var(--xm-dur) var(--xm-ease), border-color var(--xm-dur) var(--xm-ease), background-color var(--xm-dur) var(--xm-ease), color var(--xm-dur) var(--xm-ease);
}
.xm-btn:hover:not(:disabled) { border-color: var(--xm-line-hover); transform: translateY(-1px); }
/* 主按钮：实心品牌底 + bg-base 字（cove 实测两个主题都高对比的那一组） */
.xm-btn[data-variant="primary"] { background: var(--xm-brand); border-color: var(--xm-brand); color: var(--dsw-alias-bg-base, #151517); }
.xm-btn[data-variant="primary"]:hover:not(:disabled) { background: color-mix(in oklab, var(--xm-brand) 88%, var(--dsw-alias-bg-base, #151517)); border-color: color-mix(in oklab, var(--xm-brand) 88%, var(--dsw-alias-bg-base, #151517)); }
/* 次按钮（停止/重开）：描边态，色相走 --xm-tone */
.xm-btn[data-variant="outline"] { background: transparent; border-color: color-mix(in oklab, var(--xm-tone) 42%, transparent); color: var(--xm-tone); }
.xm-btn[data-variant="outline"]:hover:not(:disabled) { background: color-mix(in oklab, var(--xm-tone) 12%, transparent); border-color: color-mix(in oklab, var(--xm-tone) 60%, transparent); }
/* 卡70：禁用态不靠「压暗到看不清」——塌成空心态 + 虚线边 + 次级文字，和能点的按钮一眼分得开。
   放在三档底色之后：同特异性下后者胜，主按钮禁用时也会退成空心态。 */
.xm-btn:disabled, .xm-btn[aria-disabled="1"] {
  background: transparent; border-style: dashed; border-color: var(--xm-line);
  color: var(--xm-dim); cursor: not-allowed; transform: none; opacity: 1;
}

/* 胶囊（状态 / 错误码）：cove 的 .fd-item-badge 形态 —— 999 圆角 + 16% 底 + 32% 边 */
.xm-pill {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 1px 8px; border-radius: 999px; font-size: 10px;
  font-variant-numeric: tabular-nums; white-space: nowrap;
  color: var(--xm-tone);
  background: color-mix(in oklab, var(--xm-tone) 16%, transparent);
  border: 1px solid color-mix(in oklab, var(--xm-tone) 32%, transparent);
}
.xm-pill[data-mono="1"] { font-family: var(--xm-mono); }

/* 时间窗切换：一段式胶囊（两个按钮，语义不变） */
.xm-seg {
  display: inline-flex; gap: 2px; padding: 2px; border-radius: 999px;
  border: 1px solid var(--xm-line); background: var(--xm-sunken);
}
.xm-seg-btn {
  height: 20px; padding: 0 9px; border: 0; border-radius: 999px;
  background: transparent; color: var(--xm-dim);
  font: inherit; font-size: 10px; cursor: pointer;
  transition: background-color var(--xm-dur) var(--xm-ease), color var(--xm-dur) var(--xm-ease);
}
.xm-seg-btn:hover { color: var(--xm-text); }
.xm-seg-btn[data-active="1"] { background: color-mix(in oklab, var(--xm-brand) 14%, transparent); color: var(--xm-text); }

/* ============ 控制条：一条玻璃带，按钮在左、状态胶囊在右 ============ */
.xm-controls {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  padding: 10px 12px; border-radius: var(--xm-radius);
  border: 1px solid var(--xm-line); background: var(--xm-surface);
  box-shadow: var(--xm-shadow);
}
.xm-pending { font-size: 10px; color: var(--xm-dim); }

/* ============ 空态：给原因，不留一屏横杠 ============ */
.xm-empty {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 6px; padding: 20px 16px; text-align: center;
  border: 1px dashed var(--xm-line); border-radius: var(--xm-radius);
  background: var(--xm-sub); color: var(--xm-dim);
}
.xm-empty-title { font-size: 12px; font-weight: 600; color: var(--xm-text); }
.xm-empty-body { max-width: 340px; font-size: 11px; line-height: 1.6; }
.xm-empty-line { font-size: 11px; color: var(--xm-dim); }
.xm-empty.is-error { border-color: color-mix(in oklab, var(--xm-danger) 40%, transparent); }
.xm-empty.is-error .xm-empty-title { color: var(--xm-danger); }

/* ============ 脚注 ============ */
.xm-foot { padding-top: 10px; border-top: 1px solid var(--xm-line); font-size: 10px; line-height: 1.7; color: var(--xm-dim); }

/* 窄面板再收一档。注意：**不要在容器自己的 @container 里改它的 padding**——
   容器的内容盒会被这条规则改小，形成自指（实测 Chrome 直接不应用）。所以只动卡片内边距
   与 KPI 列数，页边距保持 14。
   阈值 = 内容宽度：360 宽侧栏 → 332（3 列），400 → 372（5 列刚好放下 68px 一格），
   440 → 412（5 列 76px）。 */
@container xmpanel (max-width: 359px) {
  .xm-card { padding: 10px 12px; }
  .xm-kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (prefers-reduced-motion: reduce) {
  .xm-tab, .xm-btn, .xm-seg-btn, .xm-ring-arc { transition: none; }
}
`

      /** 注入样式表（幂等）：卸载时 dropStyles 摘掉，重复 apply 不会叠两份。 */
      function ensureStyles() {
        if (typeof document === 'undefined' || !document.head) return null
        const existing = document.getElementById(STYLE_ID)
        if (existing !== null) return existing
        const node = document.createElement('style')
        node.id = STYLE_ID
        node.textContent = CSS
        document.head.appendChild(node)
        return node
      }

      function dropStyles() {
        if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return
        const node = document.getElementById(STYLE_ID)
        if (node !== null && node.parentNode !== null) node.parentNode.removeChild(node)
      }

      /* 色调槽：组件只挂键名，具体颜色由样式表的 .xm-tone-* 决定（卡70）。 */
      const toneClass = function (tone) { return 'xm-tone-' + tone }

      const NEED_KEYS = [
        { key: 'energy', label: '体力', tone: 'ok' },
        { key: 'social', label: '社交', tone: 'brand' },
        { key: 'hunger', label: '饥饿', tone: 'warn' },
      ]

      /* ── 小工具 ──────────────────────────────────────────────────────── */

      function pad2(value) {
        return value < 10 ? '0' + String(value) : String(value)
      }

      function clockText(at) {
        const date = new Date(at)
        return pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds())
      }

      function fail(code, message) {
        const error = new Error(message)
        error.code = code
        return error
      }

      function codeOf(error) {
        return error !== null && error !== undefined && typeof error.code === 'string' && error.code !== ''
          ? error.code
          : 'network-error'
      }

      function messageOf(error) {
        return error !== null && error !== undefined && error.message ? String(error.message) : String(error)
      }

      /**
       * 同源请求：非 2xx 时把服务端的错误码（target-timeout / target-offline …）
       * 原样抛出来——大屏要回答「为什么没数据」，而不是一行 Failed to fetch。
       */
      function fetchJSON(url, init) {
        return fetch(url, init).then(
          function (response) {
            if (response.ok) return response.json()
            return response.text().then(function (raw) {
              let code = 'http-' + String(response.status)
              let message = 'HTTP ' + String(response.status)
              try {
                const body = raw === '' ? null : JSON.parse(raw)
                const inner = body === null || body === undefined ? null : body.error
                const rawCode = body === null || body === undefined
                  ? null
                  : body.code || (inner && inner.code) || (typeof inner === 'string' ? inner : null)
                if (typeof rawCode === 'string' && rawCode !== '') code = rawCode
                const rawMessage = body === null || body === undefined
                  ? null
                  : body.message || (inner && inner.message)
                if (typeof rawMessage === 'string' && rawMessage !== '') message = rawMessage
              } catch (ignored) {
                if (raw !== '') message = raw.slice(0, 120)
              }
              throw fail(code, message)
            })
          },
          function (cause) {
            throw fail('network-error', messageOf(cause))
          },
        )
      }

      function clampPercent(value) {
        if (typeof value !== 'number' || !isFinite(value)) return 0
        return Math.max(0, Math.min(100, value))
      }

      /** 卡69-2：大数字按千分位断开；非数字一律 —（真的 0 要显示成 0，不能和「没有值」混）。 */
      function countText(value) {
        if (typeof value !== 'number' || !isFinite(value)) return '—'
        return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
      }

      /** 卡69-1：布尔字段的中文读数——拿不到就是 —，不能把它说成「否」。 */
      function flagText(value) {
        return value === null ? '—' : value ? '是' : '否'
      }

      /**
       * 卡69-4：降级保留旧值——只在**同一个目标**内部保留。
       * 换目标必须清空，否则会把 A 的消耗/状态挂到 B 头上（比空着更糟）。
       */
      function keepIfSameTarget(previous, targetId) {
        if (previous === null || previous.id !== targetId) return { data: null, at: 0 }
        return { data: previous.data, at: previous.at }
      }

      /** 角色需求的均值；一个可读的数都没有时返回 null（不是 0——0 会被读成「真的饿死了」）。 */
      function meanNeed(agents, key) {
        let sum = 0
        let count = 0
        for (let index = 0; index < agents.length; index += 1) {
          const agent = agents[index] === null || agents[index] === undefined ? null : agents[index]
          const needs = agent === null ? null : agent.needs
          const value = needs === null || needs === undefined ? undefined : needs[key]
          if (typeof value === 'number' && isFinite(value)) {
            sum += value
            count += 1
          }
        }
        return count === 0 ? null : sum / count
      }

      function meanAllNeeds(agents) {
        let sum = 0
        let count = 0
        NEED_KEYS.forEach(function (item) {
          const value = meanNeed(agents, item.key)
          if (value !== null) {
            sum += value
            count += 1
          }
        })
        return count === 0 ? null : sum / count
      }

      /* R549：采样点自带派生量（tick 速率 / 需求均值），渲染层只取值，不重算口径。 */
      function appendSample(previous, snapshot) {
        const world = snapshot.world
        if (world === null || world === undefined || typeof world.tick !== 'number') return previous
        const agents = Array.isArray(world.agents) ? world.agents : []
        const last = previous.length === 0 ? null : previous[previous.length - 1]
        const span = last === null ? 0 : snapshot.at - last.at
        // 重开后 tick 往回跳，速率没有意义：夹到 0，不画负值。
        const rate = last === null || span <= 0 ? 0 : Math.max(0, ((world.tick - last.tick) * 1000) / span)
        const mean = meanAllNeeds(agents)
        return previous.concat([{
          tick: world.tick,
          at: snapshot.at,
          rate: rate,
          // 场上没有角色时沿用上一个点，别用 0 把曲线拽下去。
          mean: mean === null ? (last === null ? 0 : last.mean) : mean,
        }]).slice(-HISTORY_MAX)
      }

      /* ── 环形进度（R547）─────────────────────────────────────────────
       *
       * spellbook: progress-ring-dashoffset。
       * r=15.9155 让周长正好 100，于是 dasharray / dashoffset 可以直接写百分数，
       * 不用和 2πr 纠缠；rotate(-90deg) 把起点挪到 12 点方向；
       * 圆头 linecap 让 0% 时仍留一个小圆点——那是圆头本身的面积，不是 bug。
       * 百分比先夹到 0..100：dashoffset 越界不报错，只会把弧画到意料之外的位置。
       */
      function Ring(props) {
        const raw = props.value
        const hasValue = typeof raw === 'number' && isFinite(raw)
        const percent = clampPercent(raw)
        // 卡70：几何与机制不动（r=15.9155 / dashoffset=100-pct / rotate(-90) / 圆头），
        // 只把描边、字号、配色交给样式表；色调由 .xm-tone-* 决定。
        return h('div', { className: 'xm-ring ' + toneClass(props.tone) },
          h('div', { className: 'xm-ring-box' },
            h('svg', {
              className: 'xm-ring-svg',
              viewBox: '0 0 36 36',
              width: '70',
              height: '70',
              'aria-hidden': 'true',
            },
              h('circle', { className: 'xm-ring-track', cx: 18, cy: 18, r: 15.9155 }),
              h('circle', {
                className: 'xm-ring-arc',
                cx: 18, cy: 18, r: 15.9155,
                strokeDasharray: '100 100',
                strokeDashoffset: String(100 - percent),
              })),
            h('span', {
              className: 'xm-ring-num',
              'data-empty': hasValue ? undefined : '1',
            }, hasValue ? String(Math.round(percent)) : '—')),
          h('span', { className: 'xm-ring-label' }, props.label))
      }

      /* ── 暗场面积图（R548）───────────────────────────────────────────
       *
       * spellbook: chart-dark-subtle-gridlines。
       * 只在实际刻度上画水平网格（需求 0/50/100，速率 0/中位/峰值），把网格压暗，
       * 但刻度文字保持可读；数据线青色、末值琥珀点——读值靠刻度，看趋势靠线色。
       */
      function seriesChart(values, options) {
        const opts = options === null || options === undefined ? {} : options
        const plotW = 240
        const plotH = opts.height === undefined ? 52 : opts.height
        const min = opts.min === undefined ? 0 : opts.min
        const max = opts.max === undefined ? 100 : opts.max
        const tone = opts.tone === undefined ? 'brand' : opts.tone
        if (values.length < 2) {
          return h('div', { className: 'xm-wait', style: { height: plotH + 'px' } }, '等待采样…')
        }
        const span = Math.max(1e-9, max - min)
        const pointX = function (index) { return (index / (values.length - 1)) * plotW }
        const pointY = function (value) {
          const clampedValue = Math.max(min, Math.min(max, value))
          return plotH - ((clampedValue - min) / span) * plotH
        }
        let line = ''
        for (let index = 0; index < values.length; index += 1) {
          line += (index === 0 ? 'M' : 'L') + pointX(index).toFixed(1) + ' ' + pointY(values[index]).toFixed(1) + ' '
        }
        line = line.trim()
        const area = line + ' L' + plotW.toFixed(1) + ' ' + plotH.toFixed(1) + ' L0 ' + plotH.toFixed(1) + ' Z'
        const gradientId = 'xm-grad-' + String(opts.id || 'series')
        const ticks = Array.isArray(opts.ticks) ? opts.ticks : []
        const children = [
          h('defs', { key: 'defs' },
            h('linearGradient', { id: gradientId, x1: 0, y1: 0, x2: 0, y2: 1 },
              h('stop', { className: 'xm-chart-stop-a', offset: '0%' }),
              h('stop', { className: 'xm-chart-stop-b', offset: '100%' }))),
        ]
        ticks.forEach(function (tick) {
          const y = pointY(tick)
          children.push(h('g', { key: 'tick-' + String(tick) },
            h('line', { className: 'xm-chart-grid', x1: 0, y1: y, x2: plotW, y2: y }),
            h('text', {
              className: 'xm-chart-tick',
              x: 3, y: Math.max(8, Math.min(plotH - 1, y - 3)),
            }, String(tick))))
        })
        children.push(h('path', { key: 'area', d: area, fill: 'url(#' + gradientId + ')' }))
        children.push(h('path', { key: 'line', className: 'xm-chart-line', d: line }))
        // 卡70：末值点跟线同色调（参考里也没有第二种强调色）。
        children.push(h('circle', {
          key: 'dot', className: 'xm-chart-dot', cx: plotW, cy: pointY(values[values.length - 1]), r: 2.6,
        }))
        return h('svg', {
          className: 'xm-chart ' + toneClass(tone),
          width: '100%',
          height: String(plotH),
          viewBox: '0 0 ' + plotW + ' ' + plotH,
          preserveAspectRatio: 'none',
          role: 'img',
          'aria-label': opts.label === undefined ? '' : opts.label,
        }, children)
      }

      /* 卡70：卡片的形态只有样式表说了算——玻璃底 / 1px 结构线 / 紧投影 / 16px 圆角。
         组件只管结构（卡头 + 内容）与 tone，不再写内联样式。 */
      function Card(props) {
        return h('section', { className: 'xm-card' },
          h('header', { className: 'xm-card-head' },
            h('span', { className: 'xm-card-title' }, props.title),
            props.note === undefined || props.note === null
              ? null
              : h('span', { className: 'xm-card-note' }, props.note)),
          props.children)
      }

      /* 卡70：KPI 是小格网里的一格（sunken 底 + 12px 圆角），数字等宽并右对齐口径。 */
      function Kpi(props) {
        return h('div', {
          className: 'xm-kpi' + (props.tone === undefined ? '' : ' ' + toneClass(props.tone)),
          title: props.title,
        },
          h('span', { className: 'xm-kpi-label' }, props.label),
          h('b', { className: 'xm-kpi-value' }, props.value))
      }

      /* 卡69-2：Token 卡的一行——口径名在左、数字在右（等宽右对齐，方便逐行比大小）。 */
      function MetricRow(props) {
        return h('div', {
          className: 'xm-row' + (props.tone === undefined ? '' : ' ' + toneClass(props.tone)),
        },
          h('span', { className: 'xm-row-label' }, props.label),
          h('b', { className: 'xm-row-value' }, countText(props.value)))
      }

      /* ── 大屏 ──────────────────────────────────────────────────────── */

      function Dashboard() {
        const [targets, setTargets] = React.useState([])
        const [targetsError, setTargetsError] = React.useState(null)
        const [targetId, setTargetId] = React.useState(null)
        const [snapshot, setSnapshot] = React.useState(null)
        const [error, setError] = React.useState(null)
        const [history, setHistory] = React.useState([])
        const [pending, setPending] = React.useState(false)
        // 卡69-1：lifecycle = 引擎真实的开关状态（running / paused），和 command 是两套数据。
        const [lifecycle, setLifecycle] = React.useState(null)
        // 卡69-2：token 消耗 + 当前时间窗（24h / all）；失败时保留旧值，不清空。
        const [tokens, setTokens] = React.useState(null)
        const [tokenWindow, setTokenWindow] = React.useState('24h')
        // R550：按目标缓存最后一份好快照——掉线时留着，切目标时也不会张冠李戴。
        const cacheRef = React.useRef({})

        const fetchWorld = React.useCallback(function (id) {
          return fetchJSON(API + '/world?target=' + encodeURIComponent(id)).then(function (payload) {
            return {
              id: id,
              world: payload === null || payload === undefined || payload.world === undefined ? null : payload.world,
              runtime: payload === null || payload === undefined || payload.runtime === undefined ? null : payload.runtime,
              at: Date.now(),
            }
          })
        }, [])

        const accept = React.useCallback(function (next) {
          cacheRef.current[next.id] = next
          setSnapshot(next)
          setError(null)
          setHistory(function (previous) { return appendSample(previous, next) })
        }, [])

        const loadTargets = React.useCallback(function () {
          return fetchJSON(API + '/targets').then(
            function (payload) {
              const list = Array.isArray(payload)
                ? payload
                : payload !== null && payload !== undefined && Array.isArray(payload.targets)
                  ? payload.targets
                  : []
              setTargets(list)
              setTargetsError(null)
              return list
            },
            function (cause) {
              setTargetsError({ code: codeOf(cause), message: messageOf(cause) })
              return []
            },
          )
        }, [])

        React.useEffect(function () {
          let alive = true
          loadTargets().then(function (list) {
            if (!alive || list.length === 0) return
            setTargetId(function (current) {
              if (current !== null) return current
              // 默认停在第一个可达的目标上；全都不通时也选一个，好让错误码显出来。
              const online = list.find(function (item) { return item.ok === true })
              return online === undefined ? list[0].id : online.id
            })
          })
          return function () { alive = false }
        }, [loadTargets])

        // R549：切目标即重拉；每 2 秒一个采样点，历史跟着目标走（切走就清）。
        React.useEffect(function () {
          if (targetId === null) return undefined
          let alive = true
          setHistory([])
          setError(null)
          const tick = function () {
            fetchWorld(targetId).then(
              function (next) { if (alive) accept(next) },
              function (cause) {
                if (alive) setError({ code: codeOf(cause), message: messageOf(cause), at: Date.now() })
              },
            )
          }
          tick()
          const timer = setInterval(tick, WORLD_MS)
          return function () { alive = false; clearInterval(timer) }
        }, [targetId, fetchWorld, accept])

        /**
         * 卡69-4：lifecycle / tokens 共用的落账口。成功换新值；失败把上一次的值留着，
         * 只额外记一个错误码——卡片不许因为一次请求失败就变成空白。
         */
        const settle = function (setter, id, payload, cause) {
          if (cause === null) {
            setter({ id: id, data: payload, error: null, at: Date.now() })
            return
          }
          setter(function (previous) {
            const kept = keepIfSameTarget(previous, id)
            return {
              id: id,
              data: kept.data,
              error: { code: codeOf(cause), message: messageOf(cause) },
              at: kept.at,
            }
          })
        }

        /* 卡69-3：lifecycle 每 5 秒一问——按钮能不能点取决于它，所以比 tokens 勤、比 world 稀。 */
        React.useEffect(function () {
          if (targetId === null) return undefined
          let alive = true
          setLifecycle(null)
          const tick = function () {
            fetchJSON(API + '/lifecycle?target=' + encodeURIComponent(targetId)).then(
              function (payload) { if (alive) settle(setLifecycle, targetId, payload, null) },
              function (cause) { if (alive) settle(setLifecycle, targetId, null, cause) },
            )
          }
          tick()
          const timer = setInterval(tick, LIFECYCLE_MS)
          return function () { alive = false; clearInterval(timer) }
        }, [targetId])

        /* 卡69-4：tokens 每 30 秒一问（上游扫日志算的）。切时间窗按新口径重算，不沿用旧值。 */
        React.useEffect(function () {
          if (targetId === null) return undefined
          let alive = true
          setTokens(null)
          const query =
            '/tokens?target=' + encodeURIComponent(targetId) + '&window=' + encodeURIComponent(tokenWindow)
          const tick = function () {
            fetchJSON(API + query).then(
              function (payload) { if (alive) settle(setTokens, targetId, payload, null) },
              function (cause) { if (alive) settle(setTokens, targetId, null, cause) },
            )
          }
          tick()
          const timer = setInterval(tick, TOKENS_MS)
          return function () { alive = false; clearInterval(timer) }
        }, [targetId, tokenWindow])

        /* 卡69-1：真启停。POST 之后立刻补一次 GET，别等下一个 5 秒。 */
        const sendLifecycle = function (action) {
          if (targetId === null) return
          setPending(true)
          fetchJSON(API + '/lifecycle?target=' + encodeURIComponent(targetId), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: action }),
          })
            .then(function () {
              return fetchJSON(API + '/lifecycle?target=' + encodeURIComponent(targetId))
            })
            .then(function (payload) { settle(setLifecycle, targetId, payload, null) })
            .catch(function (cause) { settle(setLifecycle, targetId, null, cause) })
            .then(function () { setPending(false) })
        }

        // R551：命令下发后立刻重拉一次，别等下一个 2 秒。
        const send = function (kind) {
          if (targetId === null) return
          setPending(true)
          fetchJSON(API + '/command?target=' + encodeURIComponent(targetId), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ command: { kind: kind } }),
          })
            .then(function () { return fetchWorld(targetId) })
            .then(accept)
            .catch(function (cause) {
              setError({ code: codeOf(cause), message: messageOf(cause), at: Date.now() })
            })
            .then(function () { setPending(false) })
        }

        const currentTarget = targets.find(function (item) { return item.id === targetId })
        const shown = snapshot !== null && snapshot.id === targetId
          ? snapshot
          : targetId === null ? null : cacheRef.current[targetId] || null
        const world = shown === null ? null : shown.world
        const runtime = shown === null ? null : shown.runtime
        const agents = world !== null && Array.isArray(world.agents) ? world.agents : []
        const tickValue = world !== null && typeof world.tick === 'number' ? world.tick : null
        const day = tickValue === null ? null : Math.floor(tickValue / 1440) + 1
        const minuteOfDay = tickValue === null ? null : tickValue % 1440
        const worldClock = minuteOfDay === null
          ? '—'
          : pad2(Math.floor(minuteOfDay / 60)) + ':' + pad2(minuteOfDay % 60)
        const paused = world !== null && world.paused === true

        // 卡69-1：启停以 lifecycle 为准（引擎的真实开关），拿不到才退回快照里的 paused。
        const lc = lifecycle !== null && lifecycle.id === targetId ? lifecycle : null
        const lcData = lc === null ? null : lc.data
        const runningFlag = lcData !== null && typeof lcData.running === 'boolean' ? lcData.running : null
        const pausedFlag = lcData !== null && typeof lcData.paused === 'boolean' ? lcData.paused : null
        // 卡69-2：token 卡的数据与当前目标/时间窗绑定；绑定不上就当作「还没读到」，不张冠李戴。
        const tk = tokens !== null && tokens.id === targetId ? tokens : null
        const tkData = tk === null ? null : tk.data

        // 卡70：状态只表达色调键（done/ok/warn/danger/idle），颜色全在样式表里。
        let status = { text: '读取中', tone: 'idle' }
        if (error !== null) {
          const timedOut = String(error.code).indexOf('timeout') >= 0
          status = { text: timedOut ? '超时' : '离线', tone: timedOut ? 'warn' : 'danger' }
        } else if (shown !== null) {
          status = { text: '已连接', tone: 'ok' }
        }
        const updatedText = shown === null ? '—' : clockText(shown.at)

        // 卡69-1：三种结局分开说——运行中 / 已暂停 / 已停止。「停了」与「暂停了」不是一回事。
        let stateBadge = { text: '—', tone: 'idle' }
        if (runningFlag !== null) {
          stateBadge = runningFlag === false
            ? { text: '已停止', tone: 'danger' }
            : pausedFlag === true
              ? { text: '已暂停', tone: 'warn' }
              : { text: '运行中', tone: 'ok' }
        } else if (world !== null) {
          stateBadge = paused ? { text: '已暂停', tone: 'warn' } : { text: '运行中', tone: 'ok' }
        }

        const rateSeries = history.map(function (sample) { return sample.rate })
        const meanSeries = history.map(function (sample) { return sample.mean })
        const ratePeak = rateSeries.length === 0 ? 1 : Math.max.apply(null, rateSeries)
        const rateMax = Math.max(1, Math.ceil(ratePeak))
        // 去重：速率为 0 时中位与峰值会撞在一起，重复的 key 会让 React 报警。
        const rateTicks = Array.from(new Set([0, Math.round(rateMax / 2), rateMax]))
        const latest = history.length === 0 ? null : history[history.length - 1]

        const growthRows = agents.map(function (agent) {
          const skills = Array.isArray(agent.skills) ? agent.skills : []
          return { name: String(agent.name === undefined ? agent.id : agent.name), skills: skills.slice(0, 3) }
        })
        const intentStats = runtime === null || runtime.intentStats === undefined ? null : runtime.intentStats
        const byDriver = intentStats === null || intentStats.byDriver === undefined ? null : intentStats.byDriver
        const drivers = ['need', 'duty', 'routine'].map(function (key) {
          return { key: key, value: byDriver === null ? 0 : Number(byDriver[key] || 0) }
        })

        const switcher = targets.map(function (item) {
          const active = item.id === targetId
          const latency = typeof item.latencyMs === 'number' ? String(item.latencyMs) + 'ms' : '—'
          const hint = item.ok === true
            ? (typeof item.protocol === 'string' && item.protocol !== '' ? item.protocol + ' · ' + latency : latency)
            : '不可达' + (typeof item.error === 'string' ? ' · ' + item.error : '')
          return h('button', {
            key: item.id,
            type: 'button',
            title: hint,
            className: 'xm-tab',
            'data-active': active ? '1' : undefined,
            onClick: function () {
              setTargetId(item.id)
              setError(null)
              loadTargets()
            },
          },
            h('span', {
              'aria-hidden': 'true',
              className: 'xm-dot ' + toneClass(item.ok === true ? 'ok' : 'danger'),
            }),
            item.name === undefined || item.name === null || item.name === '' ? String(item.id) : String(item.name))
        })

        /* 卡69-1：按钮只表达「能不能点」——能不能点由 lifecycle 说，不由按钮猜。
           卡70：主按钮（启动）= 实心品牌底，次按钮（停止/重开）= 描边态，色调走 --xm-tone。 */
        const control = function (label, variant, tone, enabled, onClick) {
          return h('button', {
            key: label,
            type: 'button',
            disabled: !enabled,
            className: 'xm-btn ' + toneClass(tone),
            'data-variant': variant,
            onClick: enabled ? onClick : undefined,
          }, label)
        }

        /* 卡69-3：running / paused 与错误码共用一种小胶囊——状态和故障一眼能分开。 */
        const chip = function (key, text, tone) {
          return h('span', {
            key: key,
            className: 'xm-pill ' + toneClass(tone),
            'data-mono': '1',
          }, text)
        }

        /* 卡69-2：时间窗切换。24h 与「全部」的口径不同，所以一次只显示一个。 */
        const windowPick = function (value, label) {
          const active = tokenWindow === value
          return h('button', {
            key: value,
            type: 'button',
            className: 'xm-seg-btn',
            'data-active': active ? '1' : undefined,
            onClick: function () { setTokenWindow(value) },
          }, label)
        }

        // 卡69-1：停着的点不了「停止」；正在跑且没暂停时点「启动」也没用——直接禁掉。
        const canStart = runningFlag === false || (runningFlag === true && pausedFlag === true)
        const canStop = runningFlag === true

        /* 卡70：空态说清「为什么空」——一句标题 + 一句原因，不留一屏横杠。 */
        const emptyTitle = error !== null
          ? '暂无快照'
          : targetId === null
            ? (targetsError === null ? '读取目标清单…' : '目标清单不可用')
            : '正在读取世界快照…'
        const emptyBody = error !== null
          ? error.code + (error.message ? ' · ' + error.message : '')
          : targetId === null
            ? (targetsError === null ? '正在向服务端要目标列表' : targetsError.code)
            : '第一次采样还没回来（每 2 秒一次）'

        // R546：布局靠 auto-fit 网格自己收，不挂 ResizeObserver——大屏与窄侧栏共用一套。
        // 卡70：整页只剩结构，视觉全在注入的样式表里（.xm / .xm-card / .xm-kpi …）。
        return h('div', { className: 'xm' },
          h('header', { className: 'xm-head' },
            h('div', { className: 'xm-brand' },
              h('b', { className: 'xm-brand-title' }, 'XCITY MONITOR'),
              h('span', { className: 'xm-brand-sub' }, '指挥台')),
            targets.length === 0
              ? h('span', {
                className: 'xm-note' + (targetsError === null ? '' : ' is-error'),
              }, targetsError === null ? '读取目标…' : '目标清单不可用 · ' + targetsError.code)
              : h('div', { className: 'xm-tabs' }, switcher),
            h('div', { className: 'xm-status ' + toneClass(status.tone) },
              h('span', { className: 'xm-live', 'aria-hidden': 'true' }),
              h('span', { className: 'xm-status-text' }, status.text),
              h('span', null, '· 最后更新 ' + updatedText),
              currentTarget === undefined || typeof currentTarget.latencyMs !== 'number'
                ? null
                : h('span', null, '探活 ' + String(currentTarget.latencyMs) + 'ms'),
              error === null
                ? null
                : h('code', { className: 'xm-code' }, error.code))),

          h('div', { className: 'xm-kpis' },
            h(Kpi, { key: 'day', label: '第几天', value: day === null ? '—' : 'D' + String(day) }),
            h(Kpi, { key: 'clock', label: '世界时间', value: worldClock }),
            h(Kpi, { key: 'tick', label: 'tick', value: tickValue === null ? '—' : String(tickValue) }),
            h(Kpi, { key: 'agents', label: '角色', value: String(agents.length) }),
            h(Kpi, { key: 'state', label: '状态', value: stateBadge.text, tone: stateBadge.tone })),

          // R552：没有数据时给一句话说清「为什么空」，而不是一整屏的横杠。
          shown === null
            ? h('div', { className: 'xm-empty' + (error === null ? '' : ' is-error') },
              h('b', { className: 'xm-empty-title' }, emptyTitle),
              h('span', { className: 'xm-empty-body' }, emptyBody))
            : null,

          h(Card, { key: 'needs', title: '平均需求', note: '0–100 · 全角色均值' },
            h('div', { className: 'xm-rings' },
              NEED_KEYS.map(function (item) {
                return h(Ring, {
                  key: item.key,
                  label: item.label,
                  tone: item.tone,
                  value: meanNeed(agents, item.key),
                })
              }))),

          h(Card, { key: 'series', title: '时间序列', note: '近 ' + String(history.length) + ' 个采样 · 每 2 秒' },
            h('div', { className: 'xm-series' },
              h('div', { className: toneClass('ok') },
                h('div', { className: 'xm-chart-head' },
                  h('span', null, 'tick 速率（tick/s）'),
                  h('b', { className: 'xm-chart-value' },
                    latest === null ? '—' : latest.rate.toFixed(2))),
                seriesChart(rateSeries, {
                  id: 'rate', height: 46, min: 0, max: rateMax, ticks: rateTicks,
                  tone: 'ok', label: 'tick 速率',
                })),
              h('div', { className: toneClass('brand') },
                h('div', { className: 'xm-chart-head' },
                  h('span', null, '需求均值'),
                  h('b', { className: 'xm-chart-value' },
                    latest === null ? '—' : latest.mean.toFixed(1))),
                seriesChart(meanSeries, {
                  id: 'need', height: 52, min: 0, max: 100, ticks: [0, 50, 100],
                  tone: 'brand', label: '平均需求',
                })))),

          h('div', { key: 'lower', className: 'xm-lower' },
            h(Card, { title: '成长（派生熟练度）', note: '滚动窗口' },
              growthRows.length === 0
                ? h('span', { className: 'xm-empty-line' }, '还没有角色')
                : h('div', { className: 'xm-list' },
                  growthRows.map(function (row) {
                    return h('div', { key: row.name, className: 'xm-grow' },
                      h('span', { className: 'xm-grow-name', title: row.name }, row.name),
                      h('span', { className: 'xm-grow-skills' },
                        row.skills.length === 0
                          ? '—'
                          : row.skills.map(function (skill) {
                            return String(skill.label) + ' ' + String(skill.level) + ' 级 · ' + String(skill.sample) + ' 次'
                          }).join(' · ')))
                  })),
              h('span', { className: 'xm-hint' },
                '按最近的活动窗口派生，窗口滚动会回落——是窗口语义，不是惩罚。')),
            h(Card, { title: '动机（候选次数）', note: '不是落地次数' },
              h('div', { className: 'xm-drivers' },
                drivers.map(function (item) {
                  return h('span', { key: item.key, className: 'xm-driver' },
                    h('span', { className: 'xm-driver-key' }, item.key),
                    h('b', { className: 'xm-driver-value' }, String(item.value)))
                })),
              h('span', { className: 'xm-hint' },
                byDriver === null
                  ? '还没有归因数据（重启后开始累计）'
                  : '分母 = 给出的意图条数；一次决策可给 2~3 条')),

            // 卡69-2：Token 卡。30 秒一刷；拉不到就留着上一次成功的四个数 + 错误码。
            h(Card, { title: 'Token 消耗', note: tokenWindow === '24h' ? '近 24 小时' : '全部' },
              h('div', { className: 'xm-seg' },
                windowPick('24h', '24h'),
                windowPick('all', '全部')),
              tkData === null
                ? h('span', { className: 'xm-empty-line' },
                  tk !== null && tk.error !== null ? '读不到 · ' + tk.error.code : '正在读取…')
                : h('div', { className: 'xm-rows' },
                  h(MetricRow, { key: 'billable', label: 'billable', value: tkData.billableTokens, tone: 'ok' }),
                  h(MetricRow, { key: 'input', label: 'input', value: tkData.inputTokens }),
                  h(MetricRow, { key: 'output', label: 'output', value: tkData.outputTokens }),
                  h(MetricRow, { key: 'cacheRead', label: 'cacheRead', value: tkData.cacheReadTokens, tone: 'brand' }),
                  h(MetricRow, { key: 'turns', label: '轮数', value: tkData.turns })),
              h('div', { className: 'xm-note-row' },
                h('span', null, 'billable = input + output，不含缓存命中'),
                tk !== null && tk.error !== null
                  ? chip('tokens-error', 'tokens · ' + tk.error.code + ' · 显示上次值', 'danger')
                  : null,
                tk !== null && tk.at > 0 ? h('span', null, '上次成功 ' + clockText(tk.at)) : null))),

          h('div', { key: 'controls', className: 'xm-controls' },
            control('▶ 启动', 'primary', 'brand', !pending && canStart, function () { sendLifecycle('start') }),
            control('⏹ 停止', 'outline', 'warn', !pending && canStop, function () { sendLifecycle('stop') }),
            control('↻ 重开', 'outline', 'danger', !pending && shown !== null, function () { send('reset') }),
            // 卡69-3：两个字段分开给——只显示一个「暂停中」分不出是停了还是挂了暂停。
            chip('running', 'running ' + flagText(runningFlag),
              runningFlag === null ? 'idle' : runningFlag ? 'ok' : 'danger'),
            chip('paused', 'paused ' + flagText(pausedFlag),
              pausedFlag === true ? 'warn' : 'idle'),
            pending ? h('span', { className: 'xm-pending' }, '指令已发出，正在重拉…') : null,
            lc !== null && lc.error !== null
              ? chip('lifecycle-error', 'lifecycle · ' + lc.error.code, 'danger')
              : null),

          h('footer', { className: 'xm-foot' },
            h('div', null, '采样节奏：世界 2 秒 / 启停状态 5 秒 / Token 30 秒（上游扫日志算的，慢是刻意的）。'),
            h('div', null, '目标掉线时保留上一份快照与上一次 Token 数，只更新状态点与错误码。'),
            h('div', null, '启动/停止走 lifecycle，是真的开关引擎；重开会丢弃当前世界（command）。')))
      }

      function Panel() {
        return h(Dashboard, null)
      }

      function Icon() {
        return h('svg', {
          width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true',
        },
          h('rect', { x: 2, y: 3.2, width: 12, height: 8, rx: 1.4, stroke: 'currentColor', strokeWidth: 1.3 }),
          h('path', {
            d: 'M4.4 7.6h1.5l1-1.9 1.5 3.3 1-1.4h1.7',
            stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round',
          }),
          h('path', { d: 'M6.6 13.2h2.8', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }))
      }

      function apply(ctx) {
        try {
          // 卡70：样式表在注册前注入一次（幂等）；卸载时摘掉，不留孤儿 <style>。
          ensureStyles()
          const slots = ctx.slots || (ctx.get && ctx.get('slots'))
          if (!slots) {
            console.warn('[dsh-xcity-monitor] 宿主没有 slots 服务，大屏不可用')
            return
          }
          const disposers = []
          slots.inject('sidebar.panellist', function () {
            disposers.push(slots.register({
              name: 'sidebar.panellist',
              id: KEY,
              order: 25,
              label: function () { return '监控' },
            }, Icon))
          })
          slots.inject('main', function () {
            disposers.push(slots.register({ name: 'main', key: KEY }, Panel))
          })
          ctx.effect(function () {
            return function () {
              for (let index = 0; index < disposers.length; index += 1) {
                try { disposers[index]() } catch (ignored) { /* 卸载时不要抛 */ }
              }
              dropStyles()
            }
          })
        } catch (error) {
          console.warn('[dsh-xcity-monitor] 客户端半体注册失败：' + String(error))
        }
      }

      return { name: 'dsh-xcity-monitor', inject: ['slots'], apply: apply }
    },
  })
})()
