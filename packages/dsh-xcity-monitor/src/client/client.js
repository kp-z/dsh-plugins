/**
 * dsh-xcity-monitor 客户端半体：DSH 主区的深色指挥台大屏。
 *
 * ## 组件结构（卡71）
 *
 *   Dashboard（状态与采样都在这里，不往下传）
 *     ├─ Header    品牌 + 连接状态点 + 最后更新 + 错误码
 *     ├─ Rail      左侧图标导航（44px、图标 + 选中态 + hover 文字）
 *     └─ View      只渲染选中的那一块（不做「三块全挂、隐藏两份」，图表实例不为隐藏区服务）
 *          ├─ 系统控制  目标切换 + 连接状态 + 启停三键（首屏可见）+ 世界运行态
 *          ├─ 任务状态  角色清单（state / 场所 / 活动 kind·skill / 剩余 tick / 需求三小条）+ 工单清单
 *          └─ 观测·成本 tick 速率 / 活动分布 / Token 消耗（ECharts）+ Token 明细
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
 * ## 视觉层（卡70 / 卡71）
 *
 * 不逐处写内联样式：token + 规则收在下面那一份 CSS 里，apply 时注入
 * document.head（幂等，卸载摘掉）。组件只挂类名与色调键（xm-tone-*），
 * 颜色一律走宿主 --dsw-alias-* 令牌的 color-mix，写法与数值照抄
 * packages/dsh-cove-task 的 styles.js / dashboardStyles.js。
 * 数据驱动的尺寸（需求条、进度条）走 CSS 变量 --xm-fill，不在组件里写宽度。
 *
 * ## 图表（卡71-2）
 *
 * 与 packages/dsh-cove-task 的 echartsRuntime.js 同一套：不静态 import 1MB 的
 * echarts，第一次进观测页时才 <script> 拉 /xcity-monitor/vendor/echarts.js
 * （服务端半体直出 lib/echartsVendor.js）。canvas 不认 var(--x)，所以挂载时用
 * 探针把 --xm-* 解析成具体颜色再喂给 option。
 */
(function () {
  // 宿主契约：entry 名 == **包名**（packages/client/modules/src/client/manifest.ts:
  // "Entry name == package name"）。这里原来写的是 'dsh-xcity-monitor'，与包名
  // @kpeace/dsh-xcity-monitor 不匹配，加载器就报「loaded without registering」，
  // 面板永远同步不上。改回带 scope 的包名。
  window.__ModuleLoader__.load({
    id: '@kpeace/dsh-xcity-monitor',
    factory: function (require) {
      const React = require('react')
      const h = React.createElement

      const KEY = 'xcity-monitor'
      const API = '/xcity-monitor/api'
      const GAME_IMAGE_URL = API + '/assets/slowvale-walk.jpg'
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
  --xm-gap: 8px;   /* R557：面板是信息密度优先，不是呼吸感优先 */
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

/* ============ 头：标题 / 连接状态 ============ */
.xm-head {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  padding-bottom: 10px; border-bottom: 1px solid var(--xm-line);
}
.xm-brand { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.xm-brand-title { font-size: 14px; font-weight: 600; letter-spacing: .1em; white-space: nowrap; }
.xm-note { font-size: 11px; color: var(--xm-dim); }
.xm-note.is-error { color: var(--xm-danger); }

/* 目标切换：胶囊组；选中态用 cove 的 selected-bg 12% / selected-line 24% */
.xm-tabs { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
.xm-tab {
  display: inline-flex; align-items: center; gap: 7px; min-height: 30px; padding: 4px 11px;
  border: 1px solid var(--xm-line); border-radius: var(--xm-radius-xs); background: var(--xm-sunken);
  color: var(--xm-text); font: inherit; font-size: 11px; font-weight: 600; cursor: pointer;
  transition: background-color var(--xm-dur) var(--xm-ease), border-color var(--xm-dur) var(--xm-ease), color var(--xm-dur) var(--xm-ease), transform var(--xm-dur) var(--xm-ease);
}
.xm-tab:hover { border-color: var(--xm-line-hover); background: var(--xm-sub); transform: translateY(-1px); }
.xm-tab[data-active="1"] {
  color: color-mix(in oklab, var(--xm-brand) 60%, var(--xm-text));
  background: color-mix(in oklab, var(--xm-brand) 16%, var(--xm-sunken));
  border-color: color-mix(in oklab, var(--xm-brand) 40%, transparent);
  box-shadow: inset 2px 0 0 var(--xm-brand);
}
.xm-tab:focus-visible { outline: 2px solid var(--xm-brand); outline-offset: 2px; }
.xm-open-btn { min-height: 26px; padding-inline: 10px; font-size: 11px; font-weight: 600; }
.xm-open-btn:disabled { opacity: .55; }
.xm-entry-card { padding: 0; overflow: hidden; }
.xm-game-entry {
  position: relative; display: flex; min-height: 218px; overflow: hidden; isolation: isolate;
  border: 1px solid var(--xm-line); border-radius: inherit; color: white; text-decoration: none;
  background: var(--xm-sunken);
}
.xm-game-entry-image { position: absolute; inset: 0; z-index: -2; width: 100%; height: 100%; object-fit: cover; object-position: center 52%; transition: transform 240ms var(--xm-ease); }
.xm-game-entry-overlay { position: absolute; inset: 0; z-index: -1; background: linear-gradient(180deg, rgba(8,12,13,.02) 8%, rgba(8,12,13,.76) 100%); }
.xm-game-entry-content { display: flex; flex-direction: column; justify-content: flex-end; align-items: flex-start; width: 100%; padding: 18px; }
.xm-game-entry:hover:not([aria-disabled="true"]) .xm-game-entry-image { transform: scale(1.035); }
.xm-game-entry:focus-visible { outline: 2px solid var(--xm-brand); outline-offset: 2px; }
.xm-game-entry[aria-disabled="true"] { cursor: not-allowed; filter: saturate(.55); }
.xm-game-entry-top { display: flex; align-items: center; gap: 7px; color: rgba(255,255,255,.88); font: 10px/1.4 var(--xm-mono); letter-spacing: .09em; }
.xm-game-entry-dot { width: 7px; height: 7px; flex: 0 0 7px; border-radius: 50%; background: var(--xm-ok); box-shadow: 0 0 0 3px rgba(255,255,255,.17); }
.xm-game-entry[aria-disabled="true"] .xm-game-entry-dot { background: var(--xm-warn); }
.xm-game-entry-title { margin-top: 5px; color: white; font-size: 24px; font-weight: 700; line-height: 1.12; }
.xm-game-entry-subtitle { margin-top: 5px; max-width: 38em; color: rgba(255,255,255,.88); font-size: 12px; }
.xm-game-entry-action { display: inline-flex; align-items: center; gap: 7px; margin-top: 14px; padding: 7px 11px; border-radius: 8px; background: white; color: #181a19; font-size: 11px; font-weight: 700; }
.xm-launch-card {
  position: relative; display: flex; flex-direction: column; justify-content: flex-end;
  min-height: 176px; overflow: hidden; isolation: isolate; padding: 15px;
  border: 1px solid var(--xm-line); border-radius: var(--xm-radius-sm);
  background: var(--xm-sunken); color: var(--xm-text); text-decoration: none;
  transition: border-color var(--xm-dur) var(--xm-ease), transform var(--xm-dur) var(--xm-ease);
}
.xm-launch-card::before {
  position: absolute; inset: 0; z-index: -2; content: '';
  background-image: var(--xm-game-shot); background-size: cover; background-position: center 54%;
  transition: transform 240ms var(--xm-ease);
}
.xm-launch-card::after {
  position: absolute; inset: 0; z-index: -1; content: '';
  background: linear-gradient(180deg, color-mix(in oklab, black 5%, transparent) 15%, color-mix(in oklab, black 76%, transparent) 100%);
}
.xm-launch-card:hover:not([aria-disabled="true"]) { border-color: var(--xm-line-hover); transform: translateY(-2px); }
.xm-launch-card:hover:not([aria-disabled="true"])::before { transform: scale(1.025); }
.xm-launch-card:focus-visible { outline: 2px solid var(--xm-brand); outline-offset: 3px; }
.xm-launch-card[aria-disabled="true"] { cursor: not-allowed; }
.xm-launch-kicker { color: rgba(255,255,255,.78); font: 10px/1.4 var(--xm-mono); letter-spacing: .11em; text-transform: uppercase; }
.xm-launch-title { margin-top: 3px; color: white; font-size: 21px; font-weight: 650; line-height: 1.2; }
.xm-launch-copy { margin-top: 4px; color: rgba(255,255,255,.82); font-size: 11px; }
.xm-launch-action { align-self: flex-start; margin-top: 11px; padding: 5px 10px; border-radius: 7px; background: rgba(255,255,255,.92); color: #171717; font-size: 11px; font-weight: 650; }
.xm-launch-offline { position: absolute; top: 10px; right: 10px; padding: 3px 7px; border-radius: 999px; background: rgba(0,0,0,.58); color: white; font-size: 10px; }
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

/* ============ 外壳：左导航 + 右内容（卡71-1）============ */
.xm-main { display: grid; grid-template-columns: 44px minmax(0, 1fr); min-height: 0; }
.xm-rail {
  display: flex; flex-direction: column; align-items: center; gap: 6px;
  padding: 2px 0; border-right: 1px solid var(--xm-line);
}
.xm-rail-item {
  position: relative; display: flex; align-items: center; justify-content: center;
  width: 32px; height: 32px; padding: 0;
  border: 1px solid transparent; border-radius: 9px;
  background: transparent; color: var(--xm-dim); cursor: pointer;
  transition: color var(--xm-dur) var(--xm-ease), background-color var(--xm-dur) var(--xm-ease), border-color var(--xm-dur) var(--xm-ease);
}
.xm-rail-item:hover { color: var(--xm-text); background: var(--xm-sub); }
.xm-rail-item[data-active="1"] {
  color: var(--xm-text);
  background: color-mix(in oklab, var(--xm-brand) 14%, transparent);
  border-color: color-mix(in oklab, var(--xm-brand) 26%, transparent);
}
/* 选中态左侧 2px 高亮条：item 在 44px 栏里左右各留 6px，-6px 正好落在栏的左边线 */
.xm-rail-item[data-active="1"]::before {
  content: ''; position: absolute; left: -6px; top: 50%; width: 2px; height: 18px;
  border-radius: 2px; background: var(--xm-brand); transform: translateY(-50%);
}
/* hover 文字：窄栏放不下字，浮到右侧（不占布局、不挤出滚动条） */
.xm-rail-item::after {
  content: attr(data-label); position: absolute; left: calc(100% + 8px); top: 50%;
  transform: translateY(-50%); padding: 3px 8px; border-radius: var(--xm-radius-xs);
  font-size: 10px; line-height: 1.4; white-space: nowrap; color: var(--xm-text);
  background: var(--xm-surface); border: 1px solid var(--xm-line); box-shadow: var(--xm-shadow);
  opacity: 0; pointer-events: none;
  transition: opacity var(--xm-dur) var(--xm-ease); z-index: 8;
}
.xm-rail-item:hover::after, .xm-rail-item:focus-visible::after { opacity: 1; }
.xm-view { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: auto; align-items: stretch; gap: var(--xm-gap); min-width: 0; padding-left: 12px; }
.xm-view > .xm-card { min-width: 0; min-height: 176px; height: 100%; box-sizing: border-box; }
.xm-view > .xm-card.xm-card-wide { grid-column: 1 / -1; min-height: 0; }
.xm-view > .xm-card > :last-child { flex: 1 1 auto; }

/* ============ KPI 小格网 ============
   6 格按 96px 最小宽自己排：360 宽侧栏（内容 332）落到 3 列 × 2 行，
   宽面板上一行放满 6 格。定死 3/6 两个断点会在 400 宽上把「tick 速率」这类长标签挤成省略号。 */
.xm-kpis, .xm-summary-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(70px, 1fr)); gap: 6px; }
.xm-summary-grid { align-content: start; }
.xm-machine-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
.xm-machine-targets { display: flex; flex-wrap: wrap; gap: 6px; margin-top: auto; padding-top: 8px; border-top: 1px solid var(--xm-line); }
.xm-machine-address { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 8px; padding: 7px 9px; background: var(--xm-sunken); border: 1px solid var(--xm-line); border-radius: var(--xm-radius-xs); }
.xm-machine-address-label { color: var(--xm-dim); font-size: 10px; }
.xm-machine-address code { min-width: 0; overflow: hidden; color: var(--xm-text); font: 10px/1.4 var(--xm-mono); text-overflow: ellipsis; white-space: nowrap; }
.xm-machine-error { margin-top: 8px; padding: 6px 8px; color: var(--xm-danger); background: color-mix(in oklab, var(--xm-danger) 10%, transparent); border: 1px solid color-mix(in oklab, var(--xm-danger) 26%, transparent); border-radius: var(--xm-radius-xs); font: 10px/1.4 var(--xm-mono); }
@container xmpanel (max-width: 359px) { .xm-machine-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.xm-kpi {
  display: flex; flex-direction: column; gap: 2px; min-width: 0;
  padding: 7px 10px; border-radius: var(--xm-radius-sm);
  background: var(--xm-sunken); border: 1px solid var(--xm-line);
}
.xm-kpi-label {
  font-size: 10px; letter-spacing: .06em; color: var(--xm-dim);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.xm-kpi-value {
  font-size: 15px; font-weight: 600; line-height: 1.25;
  font-variant-numeric: tabular-nums;
  color: var(--xm-tone, var(--xm-text));
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* ============ 卡片：玻璃 + 卡头（cove 的 .fd-panel / .fd-panel-head） ============ */
.xm-card {
  display: flex; flex-direction: column; gap: 6px; min-width: 0; min-height: 100%;
  padding: 10px 12px; border-radius: var(--xm-radius);
  border: 1px solid var(--xm-line);
  background: var(--xm-surface);
  box-shadow: var(--xm-shadow);
  backdrop-filter: var(--xm-blur); -webkit-backdrop-filter: var(--xm-blur);
  overflow: hidden;
}
.xm-card-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.xm-card-title { flex: 0 0 auto; font-size: 12px; font-weight: 600; letter-spacing: .02em; white-space: nowrap; }
.xm-card-note {
  margin-left: auto; min-width: 0; font-size: 10px; color: var(--xm-dim);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* 卡头的控件位（Token 的 24h/全部）：放在标题旁边而不是 note 的右边，
   和 note 同时出现时只有它吃掉剩余空间。 */
.xm-card-extra { margin-left: auto; display: flex; align-items: center; gap: 6px; }
/* R557：Token 明细改成 5 格 KPI，行式 KV 与它的样式一起删掉。 */
/* ============ 按钮（cove 的 .fo-btn：26 高 / 8 圆角 / 描边态） ============ */
.xm-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  height: 26px; padding: 0 12px; border-radius: var(--xm-radius-xs);
  font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer;
  color: var(--xm-text); background: var(--xm-sub); border: 1px solid var(--xm-line);
  transition: transform var(--xm-dur) var(--xm-ease), border-color var(--xm-dur) var(--xm-ease), background-color var(--xm-dur) var(--xm-ease), color var(--xm-dur) var(--xm-ease);
}
.xm-btn:hover:not(:disabled) { border-color: var(--xm-line-hover); transform: translateY(-1px); }
/* 主操作档：32 高、加粗——启停是这一页真正的动作，比普通小按钮高一级 */
.xm-btn[data-size="lg"] {
  height: 32px; padding: 0 10px; font-size: 12px; font-weight: 600; letter-spacing: .04em;
}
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
/* 启停三键一行：就三颗，固定三等分。auto-fit 在 360 窄侧栏（卡片内容 252）会退成两列，
   把「重开」挤到第二行——主操作不该换行。 */
.xm-actions { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; padding: 6px; border: 1px solid var(--xm-line); border-radius: var(--xm-radius-sm); background: var(--xm-sunken); }
.xm-actions .xm-btn { min-width: 0; }
.xm-control-meta { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--xm-line); border-radius: var(--xm-radius-sm); background: var(--xm-sunken); }
.xm-control-meta .xm-chips { min-width: 0; }
.xm-control-meta .xm-conn { justify-content: flex-end; }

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
.xm-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }

/* 连接状态行（系统控制卡里）：状态点 + 文字 + 最后更新 + 错误码 */
.xm-section-label { margin-top: 2px; color: var(--xm-dim); font: 10px/1.3 var(--xm-mono); letter-spacing: .09em; text-transform: uppercase; }
.xm-conn { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 10px; color: var(--xm-dim); }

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

/* ============ 角色清单（任务状态）============ */
.xm-agents { display: flex; flex-direction: column; gap: 6px; }   /* R557：紧凑 */
.xm-agent {
  display: flex; flex-direction: column; gap: 3px; min-width: 0;
  padding: 6px 8px; border-radius: var(--xm-radius-sm);
  background: var(--xm-sunken); border: 1px solid var(--xm-line);
}
.xm-agent-top { display: flex; align-items: center; gap: 6px; min-width: 0; }
.xm-agent-name {
  flex: 0 1 auto; min-width: 0; font-size: 12px; font-weight: 600;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.xm-agent-left {
  margin-left: auto; font: 10px/1.4 var(--xm-mono);
  font-variant-numeric: tabular-nums; color: var(--xm-dim); white-space: nowrap;
}
.xm-agent-sub { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; font-size: 10px; color: var(--xm-dim); min-width: 0; }
.xm-agent-place { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.xm-agent-act { font-family: var(--xm-mono); color: var(--xm-text); }

/* 需求三小条：label / 轨道 / 数值。宽度由 CSS 变量 --xm-fill（0..100）算，组件不写宽度。 */
.xm-needs { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.xm-need { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 4px; min-width: 0; }
.xm-need-label { font-size: 9px; color: var(--xm-dim); white-space: nowrap; }
.xm-need-track {
  height: 3px; border-radius: 999px; overflow: hidden;
  background: color-mix(in oklab, var(--xm-text) 9%, transparent);
}
.xm-need-fill {
  display: block; height: 100%; border-radius: 999px; background: var(--xm-tone);
  width: calc(var(--xm-fill) * 1%); transition: width 400ms var(--xm-ease);
}
.xm-need-num { font: 9px/1.4 var(--xm-mono); font-variant-numeric: tabular-nums; color: var(--xm-dim); }

/* ============ 工单清单（任务状态）============ */
.xm-tasks { display: flex; flex-direction: column; gap: 4px; }
.xm-group-head {
  display: flex; align-items: center; gap: 6px; margin-top: 2px;
  font-size: 10px; letter-spacing: .06em; color: var(--xm-dim);
}
.xm-task {
  display: flex; flex-direction: column; gap: 4px; min-width: 0;
  padding: 7px 10px; border-radius: var(--xm-radius-sm);
  background: var(--xm-sunken); border: 1px solid var(--xm-line);
}
.xm-task-top { display: flex; align-items: center; gap: 6px; min-width: 0; }
.xm-task-id { flex: 0 0 auto; font: 9px/1.4 var(--xm-mono); color: var(--xm-dim); }
.xm-task-title { min-width: 0; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.xm-task-top .xm-pill { margin-left: auto; }
.xm-task-meta { display: flex; flex-wrap: wrap; gap: 2px 10px; font-size: 10px; color: var(--xm-dim); }
.xm-progress {
  display: block; height: 3px; border-radius: 999px; overflow: hidden;
  background: color-mix(in oklab, var(--xm-text) 9%, transparent);
}
.xm-progress-fill {
  display: block; height: 100%; border-radius: 999px; background: var(--xm-tone);
  width: calc(var(--xm-fill) * 1%); transition: width 400ms var(--xm-ease);
}

/* ============ 图表（卡71-2）============
   容器宽度 100%，高度按图种给固定档：ECharts 自己按容器像素画，
   ResizeObserver 只在容器宽度真的变了时 resize，不出现横向滚动。 */
.xm-echart { width: 100%; }
.xm-echart[data-size="rate"] { height: 116px; }
/* 活动分布改成一条带（R557）：不再有 canvas，这条高度给紧凑的 inline 带让位 */
.xm-acts { display: flex; flex-wrap: wrap; gap: 6px 10px; padding-top: 2px; }
.xm-act-item { display: inline-flex; align-items: center; gap: 5px; font-size: 10px; color: var(--xm-dim); }
.xm-act-count { font-family: var(--xm-mono); font-variant-numeric: tabular-nums; font-size: 11px; color: var(--xm-text); }
.xm-act-empty { font-size: 10px; color: var(--xm-dim); }
.xm-echart[data-size="token"] { height: 116px; }
.xm-chart-empty { height: 96px; }
/* 图还没得画（等待采样 / 窗口内没有消耗）：虚线空盒 + 一句原因，不画一条假的 0 线 */
.xm-wait {
  display: flex; align-items: center; justify-content: center;
  border: 1px dashed var(--xm-line); border-radius: var(--xm-radius-sm);
  color: var(--xm-idle); font-size: 10px;
}
.xm-chart-fail { color: var(--xm-warn); }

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
.xm-note-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 10px; line-height: 1.6; color: var(--xm-dim); }

/* ============ 脚注 ============ */

/* 窄面板再收一档。注意：**不要在容器自己的 @container 里改它的 padding**——
   容器的内容盒会被这条规则改小，形成自指（实测 Chrome 直接不应用）。 */

@container xmpanel (max-width: 359px) {
  .xm-card { padding: 10px 12px; }
  .xm-view { grid-template-columns: minmax(0, 1fr); padding-left: 10px; }
}
@media (prefers-reduced-motion: reduce) {
  .xm-tab, .xm-btn, .xm-seg-btn, .xm-rail-item, .xm-need-fill, .xm-progress-fill { transition: none; }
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

      /* ── 词表（卡71-3）─────────────────────────────────────────────
       *
       * 只翻展示用的那几个字段；枚举本身是上游协议（AgentState / TaskStatus），
       * 认不出来的值原样显示 —— 宁可露出一个陌生的英文词，也不猜成「运行中」。
       */
      const AGENT_STATE_TONE = {
        idle: 'idle', walking: 'brand', traveling: 'brand', working: 'ok',
        talking: 'brand', blocked: 'danger', celebrating: 'ok', sleeping: 'warn',
      }
      const TASK_STATUS_TEXT = {
        pending: '待启动', ready: '就绪', in_progress: '进行中',
        blocked: '阻塞', done: '完成', failed: '失败',
      }
      const TASK_STATUS_TONE = {
        pending: 'idle', ready: 'brand', in_progress: 'ok',
        blocked: 'warn', done: 'ok', failed: 'danger',
      }
      /** 活动 kind → 展示名（分布图的图例用它）。 */
      const ACTIVITY_TEXT = { work: '工作', rest: '休息', sleep: '睡眠', meet: '会面', visit: '拜访', idle: '空闲' }
      /** 活动 kind → 色调键（分布图一个扇区一色，取值域只有这几个）。 */
      const ACTIVITY_TONE = { work: 'brand', rest: 'ok', sleep: 'ok', meet: 'warn', visit: 'danger', idle: 'idle' }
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
        const text = String(Math.round(value))
        const negative = text.charAt(0) === '-'
        const digits = negative ? text.slice(1) : text
        let grouped = ''
        for (let index = 0; index < digits.length; index += 1) {
          // 从右往左每三位插一个逗号：剩下的位数是 3 的倍数时，前一位后面就该断。
          if (index > 0 && (digits.length - index) % 3 === 0) grouped += ','
          grouped += digits.charAt(index)
        }
        return negative ? '-' + grouped : grouped
      }

      /** 卡71-3：图表轴上的大数缩写（canvas 里放不下千分位，只放得下 1.2k 这种）。 */
      function compactText(value) {
        if (typeof value !== 'number' || !isFinite(value)) return '0'
        if (value >= 1e9) return (value / 1e9).toFixed(1) + 'B'
        if (value >= 1e6) return (value / 1e6).toFixed(1) + 'M'
        if (value >= 1e4) return Math.round(value / 1e3) + 'k'
        return String(Math.round(value))
      }

      /** 卡69-1：布尔字段的中文读数——拿不到就是 —，不能把它说成「否」。 */
      function flagText(value) {
        return value === null || value === undefined ? '—' : value ? '是' : '否'
      }

      /**
       * 卡69-4：降级保留旧值——只在**同一个目标**内部保留。
       * 换目标必须清空，否则会把 A 的消耗/状态挂到 B 头上（比空着更糟）。
       */
      function keepIfSameTarget(previous, targetId) {
        if (previous === null || previous.id !== targetId) return { data: null, at: 0 }
        return { data: previous.data, at: previous.at }
      }

      /* R549：采样点自带派生量（tick 速率），渲染层只取值，不重算口径。
         卡71：需求均值连同那张卡一起删了 —— 只留「速率」一个派生量。 */
      function appendSample(previous, snapshot) {
        const world = snapshot.world
        if (world === null || world === undefined || typeof world.tick !== 'number') return previous
        const last = previous.length === 0 ? null : previous[previous.length - 1]
        const span = last === null ? 0 : snapshot.at - last.at
        // 重开后 tick 往回跳，速率没有意义：夹到 0，不画负值。
        const rate = last === null || span <= 0 ? 0 : Math.max(0, ((world.tick - last.tick) * 1000) / span)
        return previous.concat([{
          tick: world.tick,
          at: snapshot.at,
          rate: rate,
          label: clockText(snapshot.at).slice(3),
        }]).slice(-HISTORY_MAX)
      }

      /* ── 分区（卡71-1）──────────────────────────────────────────────
       *
       * 左侧图标导航的三块：系统控制（做决定）/ 任务状态（看谁在干什么）/
       * 观测·成本（看趋势与花费）。顺序就是用户说这话的顺序。
       * 图标都是 16px 线性图标，跟着 currentColor 走，hover/选中由 rail 的规则上色。
       */
      const ICONS = {
        control: function () {
          return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
            h('path', { d: 'M2.5 4h11M2.5 8h11M2.5 12h11', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }),
            h('circle', { cx: 5.5, cy: 4, r: 1.5, fill: 'currentColor' }),
            h('circle', { cx: 10.5, cy: 8, r: 1.5, fill: 'currentColor' }),
            h('circle', { cx: 6.5, cy: 12, r: 1.5, fill: 'currentColor' }))
        },
        tasks: function () {
          return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
            h('path', { d: 'M2.6 4.2 3.8 5.4 6 3.2', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' }),
            h('path', { d: 'M2.6 10.6 3.8 11.8 6 9.6', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' }),
            h('path', { d: 'M8 4.2h5.4M8 10.6h5.4', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }))
        },
        observe: function () {
          return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
            h('path', {
              d: 'M3 12.4V8.6M6.7 12.4V5.2M10.4 12.4v-2.6M14 12.4V2.8',
              stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round',
            }))
        },
      }

      const SECTIONS = [
        { id: 'control', label: '系统控制', icon: ICONS.control },
        { id: 'tasks', label: '任务状态', icon: ICONS.tasks },
        { id: 'observe', label: '观测 · 成本', icon: ICONS.observe },
      ]

      /* ── ECharts 运行时（卡71-2）───────────────────────────────────── */

      const VENDOR_URL = '/xcity-monitor/vendor/echarts.js'
      let echartsLoading = null

      /** 按需拉 vendor（并发只发一次）。失败要清掉缓存，允许下一张图重试。 */
      function loadEcharts() {
        if (typeof window === 'undefined' || typeof document === 'undefined') {
          return Promise.reject(new Error('没有可用的 document'))
        }
        if (window.echarts) return Promise.resolve(window.echarts)
        if (echartsLoading !== null) return echartsLoading
        echartsLoading = new Promise(function (resolve, reject) {
          const script = document.createElement('script')
          script.src = VENDOR_URL
          script.async = true
          script.onload = function () {
            if (window.echarts) {
              resolve(window.echarts)
              return
            }
            echartsLoading = null
            reject(new Error('vendor 没有挂上 window.echarts'))
          }
          script.onerror = function () {
            echartsLoading = null
            reject(new Error('拉不到 ' + VENDOR_URL))
          }
          document.head.appendChild(script)
        })
        return echartsLoading
      }

      /* 颜色令牌 → 具体颜色（canvas 不认 var(--x)）。
         这些令牌都是宿主变量的直通，探针解析出来就是 rgb()；解析不到时退回
         样式表里同一组兜底值（不是另开色板）。 */
      const FALLBACK_COLORS = {
        text: '#f9fafb', brand: '#f9fafb', ok: '#22c55e',
        warn: '#e0a458', danger: '#ef4444', idle: '#81858c',
      }
      const COLOR_TOKENS = [
        ['text', '--xm-text'], ['brand', '--xm-brand'], ['ok', '--xm-ok'],
        ['warn', '--xm-warn'], ['danger', '--xm-danger'], ['idle', '--xm-idle'],
      ]

      function resolveColors(host) {
        const found = {}
        let probe = null
        try {
          if (host !== null && host.ownerDocument && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
            probe = host.ownerDocument.createElement('span')
            probe.setAttribute('aria-hidden', 'true')
            probe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none'
            host.appendChild(probe)
            for (let index = 0; index < COLOR_TOKENS.length; index += 1) {
              const pair = COLOR_TOKENS[index]
              probe.style.color = 'var(' + pair[1] + ')'
              const value = window.getComputedStyle(probe).color
              if (typeof value === 'string' && value !== '' && value.indexOf('var(') < 0) found[pair[0]] = value
            }
          }
        } catch (ignored) {
          // 探针失败就用兜底：图表颜色错一点，好过整块不显示。
        }
        if (probe !== null && probe.parentNode !== null) probe.parentNode.removeChild(probe)
        return Object.assign({}, FALLBACK_COLORS, found)
      }

      /** rgb()/rgba() → rgba()（面积渐变要带透明度，ECharts 的 colorStops 只吃颜色字符串）。
          computed style 给的是 rgb(r, g, b) / rgba(r, g, b, a) 这两种逗号形式；
          解析不出来就原样返回——宁可渐变不透明，也不编一个颜色。 */
      function rgbaOf(color, alpha) {
        const text = String(color)
        const open = text.indexOf('(')
        const close = text.indexOf(')')
        if (open < 0 || close <= open) return color
        const parts = text.slice(open + 1, close).split(',')
        if (parts.length < 3) return color
        const channels = []
        for (let index = 0; index < 3; index += 1) {
          const channel = Number(String(parts[index]).trim())
          if (!isFinite(channel)) return color
          channels.push(String(Math.round(channel)))
        }
        return 'rgba(' + channels.join(',') + ',' + String(alpha) + ')'
      }

      /* 三张图都不挂 tooltip：数值在卡头/图例里已经能读到，暗色里浮层比内容更抢眼。
         网格线压暗到 8%，刻度字保留 55% —— 看趋势靠线，读值靠刻度（spellbook: chart-dark-subtle-gridlines）。 */
      function rateOption(rows, colors) {
        const values = rows.map(function (row) { return row.rate })
        const labels = rows.map(function (row) { return row.label })
        const peak = values.length === 0 ? 1 : Math.max.apply(null, values)
        return {
          animationDuration: 260,
          textStyle: { color: colors.text, fontSize: 9 },
          grid: { left: 2, right: 8, top: 10, bottom: 2, containLabel: true },
          xAxis: {
            type: 'category', data: labels, boundaryGap: false,
            axisLine: { show: false }, axisTick: { show: false }, axisLabel: { show: false },
          },
          yAxis: {
            type: 'value', min: 0, max: Math.max(1, Math.ceil(peak)), splitNumber: 2,
            axisLine: { show: false }, axisTick: { show: false },
            axisLabel: { color: colors.text, opacity: 0.55, fontSize: 9, margin: 4 },
            splitLine: { lineStyle: { color: colors.text, opacity: 0.08 } },
          },
          series: [{
            type: 'line', data: values, smooth: 0.2, symbol: 'none', silent: true,
            lineStyle: { width: 1.6, color: colors.ok },
            areaStyle: {
              color: {
                type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
                colorStops: [
                  { offset: 0, color: rgbaOf(colors.ok, 0.28) },
                  { offset: 1, color: rgbaOf(colors.ok, 0) },
                ],
              },
            },
          }],
        }
      }



      function tokenOption(input, output, colors) {
        return {
          animationDuration: 260,
          textStyle: { color: colors.text, fontSize: 9 },
          grid: { left: 2, right: 8, top: 8, bottom: 20, containLabel: true },
          legend: {
            bottom: 0, left: 'center', itemWidth: 8, itemHeight: 8, icon: 'roundRect', itemGap: 12,
            textStyle: { color: colors.text, opacity: 0.72, fontSize: 9 },
          },
          xAxis: {
            type: 'value', min: 0, splitNumber: 2,
            axisLine: { show: false }, axisTick: { show: false },
            axisLabel: { color: colors.text, opacity: 0.5, fontSize: 9, formatter: compactText },
            splitLine: { lineStyle: { color: colors.text, opacity: 0.08 } },
          },
          yAxis: { type: 'category', data: [''], show: false },
          series: [
            {
              name: 'input', type: 'bar', stack: 'token', barWidth: 16, silent: true,
              itemStyle: { color: colors.brand, borderRadius: [3, 0, 0, 3] }, data: [input],
            },
            {
              name: 'output', type: 'bar', stack: 'token', barWidth: 16, silent: true,
              itemStyle: { color: colors.ok, borderRadius: [0, 3, 3, 0] }, data: [output],
            },
          ],
        }
      }

      /**
       * 一张图一个实例：挂载时 load → init → setOption，数据变了就重新 setOption，
       * 容器宽度变了（侧栏拖动、窗口缩放）才 resize，卸载 dispose。
       * 颜色在挂载时解析一次——宿主换主题要重挂载才换色，这与 cove 的口径一致。
       */
      function EChart(props) {
        const hostRef = React.useRef(null)
        const chartRef = React.useRef(null)
        const colorsRef = React.useRef(null)
        const buildRef = React.useRef(props.build)
        buildRef.current = props.build
        const [failure, setFailure] = React.useState('')

        React.useEffect(function () {
          const host = hostRef.current
          if (host === null) return undefined
          let alive = true
          let chart = null
          let observer = null
          loadEcharts().then(
            function (echarts) {
              if (!alive) return
              colorsRef.current = resolveColors(host)
              chart = echarts.init(host, null, { renderer: 'canvas' })
              chartRef.current = chart
              chart.setOption(buildRef.current(colorsRef.current), true)
              if (typeof ResizeObserver === 'function') {
                observer = new ResizeObserver(function () {
                  if (chart !== null && typeof chart.resize === 'function') chart.resize()
                })
                observer.observe(host)
              }
            },
            function (cause) {
              if (alive) setFailure(messageOf(cause))
            },
          )
          return function () {
            alive = false
            chartRef.current = null
            if (observer !== null) observer.disconnect()
            if (chart !== null) chart.dispose()
          }
        }, [])

        React.useEffect(function () {
          const chart = chartRef.current
          if (chart === null || chart === undefined || colorsRef.current === null) return
          chart.setOption(buildRef.current(colorsRef.current), true)
        }, [props.build])

        if (failure !== '') {
          return h('div', { className: 'xm-wait xm-chart-empty xm-chart-fail' }, '图表不可用 · ' + failure)
        }
        return h('div', {
          ref: hostRef,
          className: 'xm-echart',
          'data-size': props.size,
          role: 'img',
          'aria-label': props.label,
        })
      }

      /* 卡70：卡片的形态只有样式表说了算——玻璃底 / 1px 结构线 / 紧投影 / 16px 圆角。
         组件只管结构（卡头 + 内容）与 tone，不再写内联样式。 */
      function Card(props) {
        return h('section', { className: 'xm-card' + (props.className === undefined ? '' : ' ' + props.className) },
          h('header', { className: 'xm-card-head' },
            h('span', { className: 'xm-card-title' }, props.title),
            props.extra === undefined || props.extra === null
              ? null
              : h('span', { className: 'xm-card-extra' }, props.extra),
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


      /* 卡71-4：需求一条（label + 3px 轨道 + 数值）。轨道宽度走 --xm-fill，
         组件不写宽度；没有值时是「—」且轨道空着，不假装 0%。 */
      function Need(props) {
        const hasValue = typeof props.value === 'number' && isFinite(props.value)
        const percent = hasValue ? clampPercent(props.value) : 0
        return h('span', {
          className: 'xm-need ' + toneClass(props.tone),
          title: props.label + ' ' + (hasValue ? String(Math.round(percent)) : '—'),
        },
          h('span', { className: 'xm-need-label' }, props.label),
          h('span', { className: 'xm-need-track' },
            h('span', { className: 'xm-need-fill', style: { '--xm-fill': String(percent) } })),
          h('span', { className: 'xm-need-num' }, hasValue ? String(Math.round(percent)) : '—'))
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
        // 卡71-1：只渲染选中的那一块。默认停在系统控制——启停是这一页的主操作。
        const [section, setSection] = React.useState('control')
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
        const tasks = world !== null && Array.isArray(world.tasks) ? world.tasks : []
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
        // R175：remote baseUrl 是 runner API，不是游戏 HTTP 地址；直接打开会进 API 端口。
        // 浏览器页面继续使用 runner 的 frontendUrl；它由 SSH 隧道映射到本机可达地址。
        const frontendUrl = lcData !== null && lcData.running === true &&
          typeof lcData.frontendUrl === 'string' && lcData.frontendUrl !== ''
          ? lcData.frontendUrl
          : null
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

        const latest = history.length === 0 ? null : history[history.length - 1]
        const worldTickMs = lcData !== null && typeof lcData.tickMs === 'number'
          ? lcData.tickMs
          : runtime !== null && typeof runtime.tickMs === 'number' ? runtime.tickMs : null
        const autoStart = lcData !== null && typeof lcData.autoStart === 'boolean' ? lcData.autoStart : null

        // 卡71-3：活动分布 = 每个人「此刻在干什么」。没有 activityKind 就是空闲（不编一个种类）。
        const activityRows = (function () {
          const order = ['work', 'meet', 'rest', 'sleep', 'visit', 'idle']
          const counts = {}
          for (let index = 0; index < agents.length; index += 1) {
            const agent = agents[index]
            const raw = agent === null || agent === undefined ? undefined : agent.activityKind
            const kind = typeof raw === 'string' && ACTIVITY_TEXT[raw] !== undefined ? raw : 'idle'
            counts[kind] = (counts[kind] || 0) + 1
          }
          return order
            .filter(function (kind) { return counts[kind] !== undefined })
            .map(function (kind) { return { kind: kind, label: ACTIVITY_TEXT[kind], count: counts[kind] } })
        })()

        // 场所 id → 名字（快照里就带了 places，不必另开一次请求）。
        const placeNames = {}
        if (world !== null && Array.isArray(world.places)) {
          for (let index = 0; index < world.places.length; index += 1) {
            const place = world.places[index]
            if (place !== null && place !== undefined && typeof place.id === 'string') placeNames[place.id] = place.name
          }
        }
        const agentNames = {}
        for (let index = 0; index < agents.length; index += 1) {
          const agent = agents[index]
          if (agent !== null && agent !== undefined && typeof agent.id === 'string') agentNames[agent.id] = agent.name
        }

        const gameEntry = h(frontendUrl === null ? 'div' : 'a', {
          className: 'xm-game-entry',
          href: frontendUrl === null ? undefined : frontendUrl,
          target: frontendUrl === null ? undefined : '_blank',
          rel: frontendUrl === null ? undefined : 'noopener noreferrer',
          'aria-disabled': frontendUrl === null ? 'true' : undefined,
          title: frontendUrl === null ? (lcData === null || lcData.running !== true ? '目标未运行' : 'XCity 前端地址未配置') : '在新标签页打开 XCity：' + frontendUrl,
        },
          h('img', { className: 'xm-game-entry-image', src: GAME_IMAGE_URL, alt: 'XCity 小镇实时游戏画面', loading: 'lazy' }),
          h('span', { className: 'xm-game-entry-overlay' }),
          h('span', { className: 'xm-game-entry-content' },
            h('span', { className: 'xm-game-entry-top' },
              h('span', { className: 'xm-game-entry-dot', 'aria-hidden': 'true' }),
              frontendUrl === null ? '世界离线' : '小镇在线 · ' + (currentTarget && currentTarget.name ? currentTarget.name : 'XCity')),
            h('strong', { className: 'xm-game-entry-title' }, '走进小镇'),
            h('span', { className: 'xm-game-entry-subtitle' }, frontendUrl === null
              ? (lcData === null || lcData.running !== true ? '世界尚未启动，启动后即可进入。' : '服务端尚未提供小镇页面地址。')
              : '查看居民、街道与此刻正在发生的生活'),
            h('span', { className: 'xm-game-entry-action' }, frontendUrl === null ? '暂不可进入' : '进入 XCity ↗')))

        const openTasks = tasks.filter(function (task) {
          return task !== null && task !== undefined && task.status !== 'done' && task.status !== 'failed'
        })
        const doneTasks = tasks.filter(function (task) {
          return task !== null && task !== undefined && (task.status === 'done' || task.status === 'failed')
        })

        /* ── 系统控制（卡71-1）──────────────────────────────────────── */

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
            'aria-pressed': active,
            onClick: function () {
              if (!active) setTargetId(item.id)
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
           卡71-1：启动 = 实心品牌底（主操作），停止 = danger 描边，重开 = 次级描边。 */
        const control = function (label, variant, tone, enabled, onClick) {
          return h('button', {
            key: label,
            type: 'button',
            disabled: !enabled,
            className: 'xm-btn ' + toneClass(tone),
            'data-variant': variant,
            'data-size': 'lg',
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

        const machineCard = h(Card, {
          key: 'machine',
          title: '云端机器',
          note: currentTarget === undefined ? '读取中' : (currentTarget.name || currentTarget.id),
        },
          h('div', { className: 'xm-machine-grid' },
            h(Kpi, { key: 'kind', label: '类型', value: currentTarget === undefined ? '—' : (currentTarget.kind === 'remote' ? '远端' : '本机') }),
            h(Kpi, { key: 'health', label: '连接', value: currentTarget === undefined ? '—' : currentTarget.ok === true ? '在线' : '离线', tone: currentTarget === undefined ? 'idle' : currentTarget.ok === true ? 'ok' : 'danger' }),
            h(Kpi, { key: 'latency', label: '延迟', value: currentTarget !== undefined && typeof currentTarget.latencyMs === 'number' ? String(currentTarget.latencyMs) + 'ms' : '—' }),
            h(Kpi, { key: 'protocol', label: '协议', value: currentTarget !== undefined && currentTarget.protocol ? String(currentTarget.protocol) : '—' })),
          h('div', { className: 'xm-machine-address' },
            h('span', { className: 'xm-machine-address-label' }, '访问地址'),
            h('code', null, currentTarget !== undefined && currentTarget.baseUrl ? String(currentTarget.baseUrl) : '同源 / 本机')), 
          targets.length > 1 ? h('div', { className: 'xm-machine-targets' }, switcher) : null,
          currentTarget !== undefined && currentTarget.ok !== true && currentTarget.error
            ? h('div', { className: 'xm-machine-error' }, String(currentTarget.error)) : null)

        const controlSection = [
          h(Card, { key: 'xcity-entry', title: '进入小镇', note: '真实游戏画面' }, gameEntry),
          machineCard,
          h(Card, { key: 'snapshot-summary', title: '当前快照', note: shown === null ? '等待数据' : '实时状态' },
            h('div', { className: 'xm-summary-grid' },
              h(Kpi, { key: 'people', label: '居民', value: String(agents.length), tone: agents.length > 0 ? 'ok' : 'idle' }),
              h(Kpi, { key: 'openTasks', label: '进行中工单', value: String(openTasks.length), tone: openTasks.length > 0 ? 'warn' : 'idle' }),
              h(Kpi, { key: 'places', label: '场所', value: world === null || !Array.isArray(world.places) ? '—' : String(world.places.length) }),
              h(Kpi, { key: 'activities', label: '活动类型', value: String(activityRows.length) }))),
          h(Card, {
            key: 'control',
            className: 'xm-card-wide',
            title: '控制台',
            note: currentTarget === undefined
              ? '连接与启停'
              : String(currentTarget.name === undefined ? currentTarget.id : currentTarget.name),
          },
            targets.length === 0
              ? h('span', { className: 'xm-note' + (targetsError === null ? '' : ' is-error') },
                targetsError === null ? '读取目标…' : '目标清单不可用 · ' + targetsError.code)
              : null,
            // 启停三键：首屏就在这里，不用滚动
            h('div', { className: 'xm-actions' },
              control('▶ 启动', 'primary', 'brand', !pending && canStart, function () { sendLifecycle('start') }),
              control('⏹ 停止', 'outline', 'danger', !pending && canStop, function () { sendLifecycle('stop') }),
              control('↻ 重开', 'outline', 'idle', !pending && shown !== null, function () { send('reset') })),
            h('div', { className: 'xm-control-meta' },
              h('div', { className: 'xm-chips' },
                chip('running', 'running ' + flagText(runningFlag), runningFlag === null ? 'idle' : runningFlag ? 'ok' : 'danger'),
                chip('paused', 'paused ' + flagText(pausedFlag), pausedFlag === true ? 'warn' : 'idle'),
                chip('state', stateBadge.text, stateBadge.tone),
                chip('pending', pending ? '指令已发出' : '就绪', pending ? 'brand' : 'idle'),
                lc !== null && lc.error !== null ? chip('lifecycle-error', 'lifecycle · ' + lc.error.code, 'danger') : null),
              h('div', { className: 'xm-conn ' + toneClass(status.tone) },
              currentTarget === undefined || typeof currentTarget.latencyMs !== 'number'
                ? h('span', null, '探活 —')
                : h('span', null, '探活 ' + String(currentTarget.latencyMs) + 'ms'),
              error === null ? null : h('code', { className: 'xm-code' }, error.code))),
            h('div', { key: 'world-kpis', className: 'xm-section-label' }, '世界指标'),
            h('div', { key: 'kpis', className: 'xm-kpis' },
            h(Kpi, { key: 'day', label: '第几天', value: day === null ? '—' : 'D' + String(day) }),
            h(Kpi, { key: 'clock', label: '世界时间', value: worldClock }),
            h(Kpi, { key: 'tick', label: 'tick', value: tickValue === null ? '—' : String(tickValue) }),
            h(Kpi, {
              key: 'rate',
              label: 'tick 速率',
              value: latest === null ? '—' : latest.rate.toFixed(2),
              title: '每秒推进多少 tick（近 60 次采样）',
            }),
            h(Kpi, {
              key: 'autoStart',
              label: 'autoStart',
              value: flagText(autoStart),
              tone: autoStart === true ? 'ok' : 'idle',
              title: '上游开机自动启动（lifecycle.autoStart）',
            }),
            h(Kpi, {
              key: 'tickMs',
              label: 'tickMs',
              value: worldTickMs === null ? '—' : String(worldTickMs),
              title: '一个 tick 的毫秒数（lifecycle.tickMs）',
            }))),

          // R552：没有数据时给一句话说清「为什么空」，而不是一整屏的横杠。
          shown === null
            ? h('div', { key: 'empty', className: 'xm-empty' + (error === null ? '' : ' is-error') },
              h('b', { className: 'xm-empty-title' }, emptyTitle),
              h('span', { className: 'xm-empty-body' }, emptyBody))
            : null,
        ]

        /* ── 任务状态（卡71-4）──────────────────────────────────────── */

        const agentRow = function (agent) {
          const state = typeof agent.state === 'string' ? agent.state : 'idle'
          const placeId = typeof agent.placeId === 'string' ? agent.placeId : ''
          const placeName = placeNames[placeId] === undefined
            ? (placeId === '' ? '未知场所' : placeId)
            : placeNames[placeId]
          const kind = typeof agent.activityKind === 'string' ? agent.activityKind : ''
          const skill = typeof agent.activitySkill === 'string' ? agent.activitySkill : ''
          const activity = kind === '' ? '无活动' : kind + (skill === '' ? '' : ' · ' + skill)
          const until = typeof agent.activityUntil === 'number' ? agent.activityUntil : null
          const left = until === null || tickValue === null ? null : until - tickValue
          const needs = agent.needs === null || agent.needs === undefined ? null : agent.needs
          return h('div', { key: String(agent.id), className: 'xm-agent' },
            h('div', { className: 'xm-agent-top' },
              h('b', {
                className: 'xm-agent-name',
                title: String(agent.name === undefined ? agent.id : agent.name),
              }, String(agent.name === undefined ? agent.id : agent.name)),
              h('span', {
                className: 'xm-pill ' + toneClass(AGENT_STATE_TONE[state] === undefined ? 'idle' : AGENT_STATE_TONE[state]),
                'data-mono': '1',
              }, state),
              left === null ? null : h('span', { className: 'xm-agent-left' }, '剩 ' + String(Math.max(0, left)) + 't')),
            h('div', { className: 'xm-agent-sub' },
              h('span', { className: 'xm-agent-place', title: placeId }, placeName),
              h('span', { className: 'xm-agent-act' }, activity)),
            h('div', { className: 'xm-needs' },
              NEED_KEYS.map(function (item) {
                return h(Need, {
                  key: item.key,
                  label: item.label,
                  tone: item.tone,
                  value: needs === null ? null : needs[item.key],
                })
              })))
        }

        const taskRow = function (task, closed) {
          const statusKey = typeof task.status === 'string' ? task.status : 'pending'
          const progress = typeof task.progress === 'number' && isFinite(task.progress)
            ? clampPercent(task.progress * 100)
            : 0
          const owner = typeof task.owner === 'string' ? task.owner : ''
          const ownerName = owner === '' ? '未指派' : agentNames[owner] === undefined ? owner : agentNames[owner]
          return h('div', { key: String(task.id), className: 'xm-task' },
            h('div', { className: 'xm-task-top' },
              h('span', { className: 'xm-task-id' }, '#' + String(task.ordinal === undefined ? '?' : task.ordinal)),
              h('span', {
                className: 'xm-task-title',
                title: String(task.title === undefined ? '' : task.title),
              }, String(task.title === undefined ? task.id : task.title)),
              h('span', {
                className: 'xm-pill ' + toneClass(TASK_STATUS_TONE[statusKey] === undefined ? 'idle' : TASK_STATUS_TONE[statusKey]),
              }, TASK_STATUS_TEXT[statusKey] === undefined ? statusKey : TASK_STATUS_TEXT[statusKey])),
            h('div', { className: 'xm-task-meta' },
              h('span', null, '指派 ' + ownerName),
              closed ? null : h('span', null, String(Math.round(progress)) + '%')),
            closed
              ? null
              : h('span', { className: 'xm-progress ' + toneClass('ok') },
                h('span', { className: 'xm-progress-fill', style: { '--xm-fill': String(progress) } })))
        }

        const taskList = world === null
          ? h('div', { className: 'xm-wait xm-chart-empty' }, '正在读取世界快照…')
          : tasks.length === 0
            ? h('div', { className: 'xm-empty' },
              h('b', { className: 'xm-empty-title' }, '还没有工单'),
              h('span', { className: 'xm-empty-body' },
                '世界开局的工单板是空的。用 xcity_dispatch 派一条工作流，这里就会按进行中 / 已完成列出来。'))
            : h('div', { className: 'xm-tasks' },
              openTasks.length === 0 ? null : h('div', { className: 'xm-group-head' }, '进行中 ' + String(openTasks.length)),
              openTasks.map(function (task) { return taskRow(task, false) }),
              doneTasks.length === 0 ? null : h('div', { className: 'xm-group-head' }, '已完成 ' + String(doneTasks.length)),
              doneTasks.map(function (task) { return taskRow(task, true) }))

        const tasksSection = [
          h(Card, {
            key: 'agents',
            title: '角色清单',
            note: agents.length === 0 ? '暂无角色' : String(agents.length) + ' 人',
          },
            agents.length === 0
              ? h('div', { className: 'xm-empty' },
                h('b', { className: 'xm-empty-title' }, '还没有角色'),
                h('span', { className: 'xm-empty-body' }, '世界还没建出来，或这一局没有招募到人。'))
              : h('div', { className: 'xm-agents' }, agents.map(agentRow))),
          h(Card, {
            key: 'tasks',
            title: '工单清单',
            note: tasks.length === 0
              ? '空板'
              : String(openTasks.length) + ' 进行 · ' + String(doneTasks.length) + ' 完成',
          }, taskList),
        ]

        /* ── 观测 / 成本（卡71-2 / 71-3）────────────────────────────── */

        const windowLabel = tokenWindow === '24h' ? '近 24 小时' : '全部'
        const tokenInput = tkData === null ? 0 : Number(tkData.inputTokens || 0)
        const tokenOutput = tkData === null ? 0 : Number(tkData.outputTokens || 0)
        const tokenSpent = tokenInput + tokenOutput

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

        const rateRows = history.map(function (sample) {
          return { rate: sample.rate, label: sample.label }
        })
        const rateBuild = function (colors) { return rateOption(rateRows, colors) }
        const tokenBuild = function (colors) { return tokenOption(tokenInput, tokenOutput, colors) }

        const observeSection = [
          /* R557（用户要求紧凑）：原来 4 张卡（速率 / 活动 / Token 图 / Token 明细）各占一行，
             现在并成 2 张：趋势（速率图 + 一条活动带）、Token（数字格 + 柱图）。 */
          h(Card, {
            key: 'trend',
            title: '趋势',
            note: latest === null
              ? '等待采样'
              : latest.rate.toFixed(2) + ' tick/s · 近 ' + String(history.length) + ' 次',
          },
            latest === null
              ? h('div', { className: 'xm-wait xm-chart-empty' }, '等待采样…')
              : h(EChart, { key: 'rate-chart', label: 'tick 速率折线', size: 'rate', build: rateBuild }),
            /* 活动分布不再画饼：三个人时饼没有一条带好读，还省一张图的高度。 */
            h('div', { key: 'acts', className: 'xm-acts' },
              activityRows.length === 0
                ? h('span', { className: 'xm-act-empty' }, '暂无活动')
                : activityRows.map(function (row) {
                  return h('span', { key: row.kind, className: 'xm-act-item' },
                    h('i', { className: 'xm-dot ' + toneClass(ACTIVITY_TONE[row.kind] || 'idle'), 'aria-hidden': 'true' }),
                    h('span', null, row.label),
                    h('b', { className: 'xm-act-count' }, String(row.count)))
                }))),

          h(Card, {
            key: 'tokens',
            title: 'Token',
            extra: h('div', { className: 'xm-seg' }, windowPick('24h', '24h'), windowPick('all', '全部')),
          },
            tkData === null
              ? h('span', { className: 'xm-empty-line' },
                tk !== null && tk.error !== null ? '读不到 · ' + tk.error.code : '正在读取…')
              : h('div', { className: 'xm-kpis', title: 'billable = input + output，不含缓存命中；轮数 = assistant 消息数' },
                h(Kpi, { key: 'billable', label: 'billable', value: countText(tkData.billableTokens), tone: 'ok' }),
                h(Kpi, { key: 'input', label: 'input', value: countText(tkData.inputTokens) }),
                h(Kpi, { key: 'output', label: 'output', value: countText(tkData.outputTokens) }),
                h(Kpi, { key: 'cacheRead', label: 'cacheRead', value: countText(tkData.cacheReadTokens), tone: 'brand' }),
                h(Kpi, { key: 'turns', label: '轮数', value: countText(tkData.turns) })),
            tkData !== null && tokenSpent > 0
              ? h(EChart, { key: 'token-echart', label: 'input / output 堆叠柱', size: 'token', build: tokenBuild })
              : tkData === null
                ? null
                : h('div', { className: 'xm-wait xm-chart-empty' }, '窗口内还没有消耗'),
            h('div', { className: 'xm-note-row' },
              tk === null ? null
                : tk.error !== null
                  ? chip('tokens-error', 'tokens · ' + tk.error.code + ' · 显示上次值', 'danger')
                  : null,
              tk !== null && tk.at > 0 ? h('span', null, '上次成功 ' + clockText(tk.at)) : null)),
        ]

        /* ── 外壳（卡71-1）：头 + 左导航 + 当前分区 ─────────────────── */

        const nav = h('nav', { className: 'xm-rail', role: 'tablist', 'aria-label': '监控分区' },
          SECTIONS.map(function (item) {
            const active = section === item.id
            return h('button', {
              key: item.id,
              type: 'button',
              role: 'tab',
              'aria-selected': active ? 'true' : 'false',
              'aria-label': item.label,
              'data-label': item.label,
              'data-active': active ? '1' : undefined,
              title: item.label,
              className: 'xm-rail-item',
              onClick: function () { setSection(item.id) },
            }, item.icon())
          }))

        const viewNodes = section === 'tasks'
          ? tasksSection
          : section === 'observe' ? observeSection : controlSection

        return h('div', { className: 'xm' },
          h('header', { className: 'xm-head' },
            h('div', { className: 'xm-brand' },
              h('b', { className: 'xm-brand-title' }, 'XCITY')),
            h('div', { className: 'xm-status ' + toneClass(status.tone) },
              h('span', { className: 'xm-live', 'aria-hidden': 'true' }),
              h('span', { className: 'xm-status-text' }, status.text),
              h('span', null, '· 最后更新 ' + updatedText),
              error === null ? null : h('code', { className: 'xm-code' }, error.code))),

          h('div', { className: 'xm-main' },
            nav,
            h('div', { className: 'xm-view' },
              viewNodes)))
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
        // R170-1：清单与客户端都只注入 slots，不等会话侧栏服务。
        const slots = ctx.slots
        ctx.effect(function () {
          ensureStyles()
          return dropStyles
        })
        // R170-2：左侧全局导航 id 对应 main 的页面 key。
        ctx.effect(function () {
          return slots.inject('main', function () {
            return slots.register({ name: 'main', key: KEY }, Panel)
          })
        })
        ctx.effect(function () {
          return slots.inject('sidebar.panellist', function () {
            return slots.register({ name: 'sidebar.panellist', id: KEY, order: 74, label: function () { return '小镇监控' } }, Icon)
          })
        })
      }

      return { name: 'dsh-xcity-monitor', inject: ['slots'], apply: apply }
    },
  })
})()
