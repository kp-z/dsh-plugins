/**
 * 任务卡样式测试：作用域、令牌前缀、关键类都在。
 *
 * 这份样式是从 panel.html 抽出来的，最容易犯的两个错：
 *  1. 选择器漏了 .tc-scope → 污染面板其它区域；
 *  2. 颜色写死 / 用了没有 fallback 的 --p-* → 画布（没有 --p-*）里透明或发黑。
 * 这两条钉死，剩下的交给阶段 2 的实机截图。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { TASK_CARD_STYLES, TASK_CARD_SCOPE, TASK_MENU_STYLES, TASK_CARD_STYLE_ID, taskCardStyles, taskMenuStyles, ensureTaskCardStyles } from '../src/card/taskCardStyles.js'

let passed = 0
const failures = []
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok  ' + name)
  } catch (error) {
    failures.push(name)
    console.log('  FAIL ' + name)
    console.log(String((error && error.stack) || error).split('\n').slice(0, 5).map((line) => '       ' + line).join('\n'))
  }
}

const css = TASK_CARD_STYLES
const cssNoKeyframes = css.replace(/@keyframes[\s\S]*?\n\s*}\s*(?=\n|$)/g, '')

check('scope 名固定为 tc-scope', () => {
  assert.equal(TASK_CARD_SCOPE, 'tc-scope')
  assert.equal(taskCardStyles(), TASK_CARD_STYLES)
})
check('每条规则都挂在 .tc-scope 下（没有裸 .task / .chip）', () => {
  /* 按大括号深度扫，跳过 @keyframes 里面的 0%/50% 块。
     先剥掉 CSS 注释：注释不是选择器（映射块的说明文字会被误当成一条裸规则）。 */
  const scannable = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors = []
  let depth = 0
  let buffer = ''
  let skipping = false
  for (let i = 0; i < scannable.length; i += 1) {
    const ch = scannable[i]
    if (ch === '{') {
      const prelude = buffer.trim()
      if (/^@keyframes/.test(prelude)) skipping = true
      /* @media 这类 at-rule 的前导不是选择器，但里面的规则照样要扫。 */
      else if (/^@[\w-]/.test(prelude)) { /* 前导跳过 */ }
      else if (!skipping && prelude) for (const sel of prelude.split(',')) selectors.push(sel.trim())
      depth += 1
      buffer = ''
      continue
    }
    if (ch === '}') { depth -= 1; if (depth === 0) skipping = false; buffer = ''; continue }
    if (depth === 0) buffer += ch
  }
  const unscoped = selectors.filter((sel) => sel && !/^\.tc-(scope|menu)\b/.test(sel))
  assert.deepEqual(unscoped, [])
})
check('关键类都在', () => {
  for (const cls of ['task', 'task-head', 'task-meta', 'task-actions', 'chip', 'badge', 'badge-sync', 'prio', 'sess-inline', 'sess-lark', 'avatar', 'doc-chip-group', 'tl-fail']) {
    assert.ok(css.includes('.' + cls), cls)
  }
  assert.match(css, /\.sess-inline \.sess-lark \{[^}]*width: 7px;[^}]*height: 7px;/)
})
check('颜色只走 --tc-*，且共享样式表里不定义映射（否则会盖掉右侧栏面板的配色）', () => {
  /* 旧写法是 var(--tc-x, var(--p-x))：但 --p-* 是 panel.html 那套调色板，React 面板里从来没定义过，
     兜底永远解析不到 —— 那 150+ 处是死代码，已删。 */
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '')
  assert.equal(code.includes('--p-'), false, '不许再出现 --p-*（旧面板调色板）')
  /* 回归点：panel.html 也引这份样式表，但它有自己的 .tc-scope 映射（--p-* 调色板）。
     映射写进这里 = 后注入者赢 = 面板卡片整片变黑白（2026-11-22 踩过）。 */
  assert.equal(/\.tc-scope\s*\{/.test(code), false, '共享卡片样式表里不许定义 --tc-* 映射')

  const panel = readFileSync(new URL('../src/client/styles.js', import.meta.url), 'utf8')
  const panelCss = panel.slice(panel.indexOf('export const CSS'))
  const defined = new Set([...panelCss.matchAll(/(--tc-[a-z0-9-]+)\s*:/g)].map((m) => m[1]))
  const used = [...new Set([...code.matchAll(/var\((--tc-[a-z0-9-]+)\)/g)].map((m) => m[1]))]
  const missing = used.filter((token) => !defined.has(token))
  /* 卡片消费的每个 --tc-*，React 侧（styles.js 的 .fo-node-dom / .fo-menu-scope / .ftc-prio）都要定义，
     否则就是透明/继承色。 */
  assert.deepEqual(missing, [], '这些 --tc-* 在 React 侧映射里没有定义：' + missing.join(', '))
  assert.ok(used.length >= 12, '用到的令牌太少（' + used.length + '），映射是不是被删了？')
})
check('选中轮廓的呼吸只在运行中且未启用减少动态时触发', () => {
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\s*\.tc-scope \.task\.task-current:has\(\.sess-inline \.lamp-running\)::after,\s*\.tc-scope:is\(\.fo-node\.is-selected \*\) \.task:has\(\.sess-inline \.lamp-running\)::after \{\s*animation: task-current-breathe/)
  assert.equal((css.match(/animation: task-current-breathe/g) || []).length, 1)
  assert.ok(css.includes('@keyframes priority-breathe'))
  assert.ok(css.includes('@keyframes lamp-pulse'))
})
check('面板 .tc-scope 映射覆盖共享样式用到的每个 --tc-*（少一条 color-mix 就整条 shadow 失效）', () => {
  /* 2026-12-12 踩过：共享样式用 --tc-text-1 做阴影颜色，面板映射里没有这条 →
     color-mix 拿到空变量算非法值，整条 box-shadow 被浏览器丢弃，浅色主题下卡片和白底糊成一片。 */
  const panel = readFileSync(new URL('../panel.html', import.meta.url), 'utf8')
  const block = panel.slice(panel.indexOf('.tc-scope {'), panel.indexOf('/* ---------- 基础 ---------- */'))
  const defined = new Set([...block.matchAll(/(--tc-[a-z0-9-]+)\s*:/g)].map((m) => m[1]))
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const used = [...new Set([...code.matchAll(/var\((--tc-[a-z0-9-]+)\)/g)].map((m) => m[1]))]
  assert.deepEqual(used.filter((token) => !defined.has(token)), [], '面板 .tc-scope 缺这些令牌')
})
check('菜单样式独立作用域（.tc-menu）+ 同套令牌', () => {
  assert.equal(taskMenuStyles(), TASK_MENU_STYLES)
  assert.ok(TASK_MENU_STYLES.includes('.tc-menu'))
  assert.ok(TASK_MENU_STYLES.includes('var(--tc-line)'))
  assert.ok(TASK_MENU_STYLES.includes('.prio-item'))
})
check('没有把面板的菜单/筛选样式带进来', () => {
  for (const forbidden of ['.prio-menu', '.chip-pop', '.task-filter', '.relation-editor', '.task-local-pop']) {
    assert.equal(css.includes(forbidden), false, forbidden)
  }
})

check('ensureTaskCardStyles：只插一次、带 .tc-scope 规则，画布能直接引用', () => {
  const styles = []
  const doc = {
    getElementById: (id) => styles.find((node) => node.id === id) || null,
    createElement: () => ({ id: '', textContent: '' }),
    head: { appendChild: (node) => styles.push(node) },
  }
  assert.equal(ensureTaskCardStyles(doc), true)
  assert.equal(ensureTaskCardStyles(doc), true)
  assert.equal(styles.length, 1, '重复调用不能插第二份')
  assert.ok(styles[0].textContent.includes('.tc-scope .task'))
  assert.equal(styles[0].id, TASK_CARD_STYLE_ID)
})
const graphViewSource = await readFile(new URL('../src/client/GraphView.js', import.meta.url), 'utf8')
check('GraphView 在挂载时注入卡片样式（否则画布上是一堆无样式的节点）', () => {
  assert.match(graphViewSource, /ensureTaskCardStyles\(document\)/)
})

console.log('\ntaskCardStyles.mjs: ' + passed + ' passed, ' + failures.length + ' failed')
if (failures.length) process.exit(1)
