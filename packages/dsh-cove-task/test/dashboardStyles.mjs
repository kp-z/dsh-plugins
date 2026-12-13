/**
 * 仪表盘样式表（`dashboardStyles.js`）的防回退红线测试。
 *
 * 为什么单独一个文件：`test/overviewPanel.mjs` 里的红线断言只 import 了 `styles.js` 的 `CSS`，
 * 而仪表盘那份 22KB / 360+ 条规则是**另一张样式表**（独立 style id、独立前缀 fd-/fr-）。
 * 复核（docs/REVIEW-tab-pages-round1.md R2）指出：这张表今天合规，但**没有人守**——
 * 以后谁往它里面写一个 #hex，或者用了一个白名单外的令牌，测试不会红。
 *
 * 跑法：node test/dashboardStyles.mjs
 */
import assert from 'node:assert/strict'

import { CSS, STYLE_ID, injectStyles } from '../src/client/dashboardStyles.js'
import { CSS as CSS_PANEL } from '../src/client/styles.js'

let passed = 0
const failures = []
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`  FAIL ${name}`)
    console.log(String((error && error.stack) || error).split('\n').slice(0, 5).map((line) => `       ${line}`).join('\n'))
  }
}

/* 宿主令牌白名单：与 client/Theme 的 BUILTIN_INSPECT_TOKENS 一致（13 个 alias + 1 个 specific）。 */
const HOST_TOKENS = [
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-overlay',
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-brand-primary',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-state-error-primary',
  '--dsw-alias-state-idle-primary',
  '--dsw-alias-state-success-primary',
  '--dsw-alias-state-warn-primary',
  '--dsw-specific-sidebar-fill',
]

/** 剥掉注释再判：注释里出现「#hex / rgb()」这种举例不该算违规（上一轮就被它误伤过）。 */
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')

const CSS_CODE = stripComments(CSS)

check('style id 与前缀约定：dsh-cove-task-dashboard-style + fd-/fr-', () => {
  assert.equal(STYLE_ID, 'dsh-cove-task-dashboard-style')
  assert.equal(typeof injectStyles, 'function')
})

/* light-dark(浅, 深) 里的字面量是**唯一**例外：纸色这类没有对应的宿主令牌，
   但必须成对给出明暗两值，暗色主题才不会拿到浅色纸。 */
const LIGHT_DARK = /light-dark\((?:[^()]|\([^()]*\))*\)/g
const stripLightDark = (css) => css.replace(LIGHT_DARK, 'light-dark(…)')

check('零字面量颜色：字面量只允许出现在 light-dark() 里', () => {
  assert.deepEqual(stripLightDark(CSS_CODE).match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g) || [], [])
  /* 每个 light-dark() 都必须给两个值（浅, 深），否则暗色主题会拿到空的纸色 */
  for (const call of CSS_CODE.match(LIGHT_DARK) || []) {
    assert.ok(call.slice('light-dark('.length, -1).split(',').length >= 2, `light-dark 只给了一个值：${call}`)
  }
})

check('只引用宿主那 14 个令牌：没有自造变量、没有别名拼错', () => {
  /* `g(token, pct)` 助手会拼成 var(--dsw-alias-${token})，所以还要把它的调用点也算进来 */
  const direct = CSS_CODE.match(/--dsw-[a-z0-9-]+/g) || []
  const suffix = [...CSS_CODE.matchAll(/\bg\('([a-z0-9-]+)'/g)].map((match) => `--dsw-alias-${match[1]}`)
  const used = [...new Set([...direct, ...suffix])]
  const unknown = used.filter((token) => !HOST_TOKENS.includes(token))
  assert.deepEqual(unknown, [], `用了白名单外的令牌：${unknown.join(', ')}`)
  assert.ok(used.length >= 8, `令牌用得太少（${used.length}），是不是样式被删了？`)
  assert.deepEqual(CSS_CODE.match(/--p-[a-z0-9-]+|--ov-[a-z0-9-]+/g) || [], [], '不许出现自造调色板')
})

check('所有规则都长在插件前缀下（.fd- / .fr-），不污染宿主', () => {
  const selectors = [...CSS_CODE.matchAll(/(^|\})\s*([^{}@]+)\{/g)]
    .map((match) => match[2].trim())
    .filter(Boolean)
    /* @keyframes 的 from / to / 50% 不是选择器，别当成「没有前缀」。 */
    .filter((selector) => !/^(from|to|\d+%)$/.test(selector))
  const bad = selectors.filter((selector) => !/^\.(fd|fr)-/.test(selector))
  assert.deepEqual(bad, [], `这些选择器没有插件前缀：${bad.slice(0, 5).join(' | ')}`)
  assert.ok(selectors.length >= 100, `规则数偏少（${selectors.length}），估计解析方式失效了`)
})

check('减少动效：呼吸/脉冲一律 !important 关掉（不能靠源码顺序）', () => {
  const block = CSS_CODE.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)
  assert.ok(block, '没有 prefers-reduced-motion 分支')
  const body = block[1]
  assert.ok(/\.fr-bubble\.is-running[^{]*\{[^}]*animation: none !important/.test(body), '运行中气泡要 animation: none !important')
  /* 气泡墙换成参考项目的实现后不再有 `.fr-bubble-pulse` 外圈脉冲，
     所以这里改钉「脉冲类没有残留」，呼吸仍由 fr-breathe / fr-orb-breathe 承担。 */
  assert.equal(/\.fr-bubble-pulse/.test(CSS_CODE), false, '气泡墙不再有 .fr-bubble-pulse 残留')
  assert.ok(/animation: none !important/.test(body) && /transition: none !important/.test(body), '动效与过渡都要关')
})

check('运行中气泡真的接了呼吸动画（正反向都钉住）', () => {
  assert.ok(/@keyframes fr-breathe/.test(CSS_CODE), '要有 fr-breathe 关键帧')
  assert.ok(/\.fr-bubble\.is-running[^{]*\{[^}]*animation: fr-breathe/.test(CSS_CODE), '运行中气泡要用 fr-breathe')
  /* 已完成不能呼吸：done 状态不带 is-running（组件侧决定），这里钉住 CSS 不会「凡气泡皆呼吸」 */
  const anyBubbleAnimation = CSS_CODE.match(/\.fr-bubble\s*\{[^}]*animation: fr-breathe/)
  assert.equal(anyBubbleAnimation, null, '普通气泡不该无条件呼吸')
})

check('水位条：宽度只由 --fr-water-pct 决定，keyframes 里不许出现 var()', () => {
  /* 真机踩过的坑：把 var() 写进 @keyframes 的 width，Chrome 会解析成 fallback 0%，
     动画一结束水位条就永远是空的。所以入场动画只能用 transform 缩放。 */
  const rise = CSS_CODE.match(/@keyframes fr-water-rise \{([\s\S]*?)\n\}/)
  assert.ok(rise, '要有 fr-water-rise 关键帧')
  assert.equal(/var\(/.test(rise[1]), false, '`@keyframes` 里出现 var() 会解析成 fallback：' + rise[1])
  assert.ok(/scaleX\(0\)/.test(rise[1]) && /scaleX\(1\)/.test(rise[1]), '入场用 scaleX')
  const fill = CSS_CODE.match(/\.fr-water-fill \{([\s\S]*?)\n\}/)
  assert.ok(fill, '要有 .fr-water-fill 规则')
  assert.ok(/width:\s*var\(--fr-water-pct/.test(fill[1]), '宽度来自变量')
  assert.ok(/transform-origin:\s*left/.test(fill[1]), '缩放原点在左端（水位从左往右涨）')
  /* 轨道严格复现参考站：16px / 999px 圆角 / 1px 描边 / 裁剪 */
  const track = CSS_CODE.match(/\.fr-water \{([\s\S]*?)\n\}/)
  assert.ok(track, '要有 .fr-water 轨道规则')
  assert.ok(/height:\s*16px/.test(track[1]), '轨道 16px 高')
  assert.ok(/border-radius:\s*999px/.test(track[1]), '全圆角')
  assert.ok(/border:\s*1px/.test(track[1]), '1px 描边')
  assert.ok(/overflow:\s*hidden/.test(track[1]), '裁剪填充')
  /* 高光：transparent → label-primary 30% → transparent + 循环动画 */
  const shine = CSS_CODE.match(/\.fr-water-shine \{([\s\S]*?)\n\}/)
  assert.ok(shine && /linear-gradient\(90deg, transparent/.test(shine[1]), '高光是横向渐变')
  assert.ok(/animation:\s*fr-water-shine/.test(shine[1]), '高光在动')
  assert.ok(/@keyframes fr-water-shine/.test(CSS_CODE))
})

check('今日洞察卡片跨页面移动时不重播整卡入场动画', () => {
  assert.ok(CSS_CODE.includes('.fd-panel.fd-today { animation: none; }'), '今日洞察卡片关闭 fd-rise 入场动画')
})

check('网格：固定 4 列 + 按内容定行高（不再用 1fr 平分视口）', () => {
  assert.ok(/\.fd-grid \{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/.test(CSS_CODE), '宽屏固定 4 列，避免 auto-fit 排出 5~6 列把卡片挤窄')
  assert.ok(/grid-auto-rows: min-content/.test(CSS_CODE), '行高按内容，不再平分视口')
  assert.ok(/align-content: start/.test(CSS_CODE), '行整体贴顶，不被拉伸')
  for (const bp of ['1099', '819', '539']) {
    assert.ok(CSS_CODE.includes('@container fdpage (max-width: ' + bp + 'px)'), '缺 ' + bp + ' 断点')
  }
})

console.log(`\ndashboardStyles.js: ${passed} passed, ${failures.length} failed`)
if (failures.length) process.exit(1)
/* ---------------- 面板主样式表：主按钮的可读性红线 ---------------- */

check('主按钮的可读口径：实心品牌底 + bg-base 文字（品牌色是底色的反色）', () => {
  const primary = CSS_PANEL.slice(CSS_PANEL.indexOf('.fo-btn[data-variant="primary"]'), CSS_PANEL.indexOf('.fo-btn[data-variant="ghost"]'))
  /* 旧红线是「品牌 62% + 底色 38% + label 文字」，前提是「品牌色在两个主题都是偏亮的中间色」。
     实测宿主的品牌色是 bluish-1000 / bluish-50（亮 #0f1115 / 暗 #f9fafb）——它是**底色的反色**：
     那个组合在亮色下变成 #5d5d5d 底压近黑字（≈2.8:1，糊），反色填充才是两个主题都过 AA 的那个。 */
  assert.ok(/color:\s*var\(--dsw-alias-bg-base/.test(primary), '品牌底上的文字用 bg-base（与品牌色互为反色）')
  assert.equal(/color:\s*var\(--dsw-alias-label-primary/.test(primary), false, '不能再压 label-primary（亮色下同色系叠同色系）')
  assert.ok(/background:\s*var\(--dsw-alias-brand-primary\)/.test(primary), '主按钮是实心品牌底')
})

console.log(failures.length ? `\n${failures.length} 项失败` : '\nDASHBOARD_STYLES_OK')
if (failures.length) process.exit(1)
