/**
 * 执行者：字段值 → 标准名 → 卡片上的一组头像。
 *
 * 两条红线：
 *  ① 只认大类，且**不认识的直接丢掉** —— 没有「退成首字母」这条分支（用户口径）；
 *  ② 头像靠后一个的负 margin-left 叠压，盒子本身不缩（负外边距只缩占位）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  EXECUTOR_ICONS, executorFromEvent, executorIconOf, normalizeExecutor,
} from '../src/overview/executors.js'
import { buildTaskCardModel } from '../src/card/taskCardModel.js'
import { TASK_CARD_STYLES } from '../src/card/taskCardStyles.js'
import { graphCardSignature } from '../src/card/graphCardDom.js'

let passed = 0
const failures = []
function check(name, fn) {
  try { fn(); passed += 1; console.log('  ok  ' + name) } catch (error) {
    failures.push(name)
    console.log('  FAIL ' + name)
    console.log(String((error && error.stack) || error).split('\n').slice(0, 4).map((line) => '       ' + line).join('\n'))
  }
}

check('每个模型大类都有本地图标', () => {
  for (const [family, icon] of Object.entries(EXECUTOR_ICONS)) {
    assert.equal(executorIconOf(family), icon)
    const svg = readFileSync(new URL('../assets/models/' + icon + '.svg', import.meta.url), 'utf8')
    assert.ok(svg.startsWith('<svg') && svg.includes('<rect'))
  }
})

check('模型按大类显示，不以代理 provider 或默认设置猜测', () => {
  assert.equal(normalizeExecutor('anthropic/claude-sonnet-4.6'), 'Claude')
  assert.equal(normalizeExecutor('gpt-6.2-sol'), 'GPT')
  assert.equal(normalizeExecutor('qwen3.5-plus'), 'Qwen')
  assert.equal(normalizeExecutor('unknown-model'), '')
  assert.equal(executorFromEvent({ type: 'request/header', data: { model: 'gpt-6' } }), undefined)
  assert.equal(executorFromEvent({ type: 'assistant/message', data: { message: { source: { model: 'unknown-model' } } } }), '')
})

/* ---- 卡片模型 ---- */
const baseTask = {
  id: 't1', no: 7, title: '跑一遍回归', priority: 'P1', done: false,
  members: [{ id: 'u1', role: 'assignee', name: '张三', avatar: 'https://example.com/a.png' }],
}

check('模型：执行者分组只出模型 logo，不出人', () => {
  const model = buildTaskCardModel({ ...baseTask, executors: ['人', 'Claude', 'Kimi'] }, {})
  assert.ok(model.executors, '缺执行者分组')
  assert.equal(model.executors.label, '执行者')
  assert.deepEqual(model.executors.items.map((item) => item.name), ['Claude', 'Kimi'])
  assert.deepEqual(model.executors.items.map((item) => item.icon), ['claude', 'kimi'])
  assert.equal(model.executors.tip, '执行者：Claude、Kimi')
  assert.equal('humanOnly' in model.executors, false)
})

check('模型：没配执行者 = null，不占位', () => {
  assert.equal(buildTaskCardModel({ ...baseTask, executors: [] }, {}).executors, null)
  assert.equal(buildTaskCardModel(baseTask, {}).executors, null)
  assert.equal(buildTaskCardModel({ ...baseTask, executors: ['Foo'] }, {}).executors, null)
})

check('模型：只填了「人」= 没有执行者，不画元素', () => {
  assert.equal(buildTaskCardModel({ ...baseTask, executors: ['人'] }, {}).executors, null)
})

check('模型：执行者字段不再以文字 chip 出现（logo 已经有了）', () => {
  const task = {
    ...baseTask,
    executors: ['Claude', 'Kimi'],
    customFields: [
      { name: '执行者', value: 'Claude、Kimi', type: 'multi_select' },
      { name: '模块', value: '插件', type: 'text' },
    ],
  }
  const texts = buildTaskCardModel(task, {}).chips.map((chip) => chip.label)
  assert.equal(texts.some((label) => label.includes('执行者')), false, texts.join(' | '))
  /* 同一条去重不能误伤别的字段 */
  assert.ok(texts.some((label) => label.includes('插件')), texts.join(' | '))
})

check('和模型同名的其他字段不被误隐藏', () => {
  const task = { ...baseTask, executors: ['Claude'], customFields: [{ name: '模块', value: 'Claude', type: 'text' }] }
  assert.ok(buildTaskCardModel(task, {}).chips.some(({ label }) => label === '模块 Claude'))
})

check('角色标记：执行者 🧠（不是机器人），负责人 👤', () => {
  const model = buildTaskCardModel({ ...baseTask, executors: ['Claude'] }, {})
  assert.equal(model.executors.emoji, '🧠')
  assert.equal(model.people[0].emoji, '👤')
})

check('O / KR 字段 chip 用 emoji 前缀：🎯 目标、🔑 关键结果', () => {
  const task = {
    ...baseTask,
    customFields: [
      { name: 'O', value: '把洞察做成日常工具', type: 'text' },
      { name: 'KR', value: '诊断出结果率 100%', type: 'text' },
      { name: '模块', value: '插件', type: 'text' },
    ],
  }
  const labels = buildTaskCardModel(task, {}).chips.map((chip) => chip.label)
  assert.ok(labels.includes('🎯 把洞察做成日常工具'), labels.join(' | '))
  assert.ok(labels.includes('🔑 诊断出结果率 100%'), labels.join(' | '))
  /* 不误伤别的字段：仍是「名字 值」 */
  assert.ok(labels.includes('模块 插件'), labels.join(' | '))
})

check('模型：执行者不影响负责人/关注人那一组', () => {
  const model = buildTaskCardModel({ ...baseTask, executors: ['Claude'] }, {})
  assert.equal(model.people.length, 1)
  assert.equal(model.people[0].label, '负责人')
  assert.equal(model.people[0].items[0].name, '张三')
})

check('画布卡片签名包含执行者（否则改完不重画）', () => {
  const node = { id: 't1', key: 'k1', no: 7, label: '跑一遍回归', state: 'new', refs: {} }
  const a = graphCardSignature(node, { ...baseTask, executors: [] })
  const b = graphCardSignature(node, { ...baseTask, executors: ['人', 'Claude'] })
  assert.notEqual(a, b, '执行者变化没有进入签名')
})

/* ---- 叠放：负外边距只缩占位，盒子照旧 ---- */
check('样式：后一个头像用负 margin-left 叠压，第一个不缩', () => {
  assert.ok(/\.tc-scope \.people-group\.is-executor \.avatar \+ \.avatar \{\s*margin-left: -10px;/.test(TASK_CARD_STYLES), '只叠放相邻模型 logo，重叠 10px')
  /* 不许用绝对定位/负 z-index 去做这个效果：那样头像会脱离文档流，行高对不齐 */
  const block = TASK_CARD_STYLES.slice(TASK_CARD_STYLES.indexOf('is-executor'))
  assert.equal(/position: absolute/.test(block.slice(0, 400)), false)
  assert.equal(/z-index: -/.test(TASK_CARD_STYLES), false)
})

check('样式：被压住的头像悬停/聚焦时抬到前面', () => {
  assert.ok(/\.is-executor \.avatar:hover \{\s*z-index: 1;?\s*\}/.test(TASK_CARD_STYLES))
  assert.ok(/\.is-executor \.avatar:focus-visible \{\s*z-index: 2;?\s*\}/.test(TASK_CARD_STYLES))
})

console.log('\nexecutors.mjs: ' + passed + ' passed, ' + failures.length + ' failed')
if (failures.length) process.exit(1)
process.exit(0)
