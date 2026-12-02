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
  EXECUTOR_ICONS, EXECUTOR_OPTIONS, executorIconOf, normalizeExecutor, parseExecutors,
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

check('选项集：全是 AI 大类，不含量人，顺序稳定', () => {
  assert.deepEqual(EXECUTOR_OPTIONS, ['Claude', 'GPT', 'Gemini', 'DeepSeek', 'Qwen', 'GLM', 'Kimi', 'MiniMax', '豆包', 'MiMo'])
  assert.equal(EXECUTOR_OPTIONS.includes('人'), false, '执行者不收「人」')
  assert.equal(new Set(EXECUTOR_OPTIONS).size, EXECUTOR_OPTIONS.length, '选项不能重名')
})

check('每个模型选项都有图标，且图标文件真的在仓库里', () => {
  const models = EXECUTOR_OPTIONS
  for (const name of models) {
    const icon = executorIconOf(name)
    assert.ok(icon, name + ' 没有图标')
    const file = new URL('../assets/models/' + icon + '.svg', import.meta.url)
    const svg = readFileSync(file, 'utf8')
    assert.ok(svg.startsWith('<svg'), name + ' 的图标不是 svg')
    assert.ok(svg.includes('<rect'), name + ' 的图标缺浅色底板（深色主题下会看不见）')
  }
  assert.equal(Object.keys(EXECUTOR_ICONS).length, models.length)
})

check('读字段：顿号串 / 数组 / 大小写 / 别名都能认', () => {
  assert.deepEqual(parseExecutors('Claude、GPT'), ['Claude', 'GPT'])
  assert.deepEqual(parseExecutors('claude'), ['Claude'])
  assert.deepEqual(parseExecutors(['GPT', 'Kimi']), ['GPT', 'Kimi'])
  /* 老数据里可能还留着「人」：不认识就丢掉，不当成某个模型 */
  assert.deepEqual(parseExecutors('人、Claude'), ['Claude'])
  assert.deepEqual(parseExecutors('openai'), ['GPT'], 'openai 归到 GPT 大类')
  assert.deepEqual(parseExecutors('智谱'), ['GLM'])
  assert.deepEqual(parseExecutors('moonshot'), ['Kimi'])
  assert.deepEqual(parseExecutors('小米'), ['MiMo'])
  assert.deepEqual(parseExecutors('豆包'), ['豆包'])
})

check('不认识的选项直接丢掉，不去猜、不退回首字母', () => {
  assert.deepEqual(parseExecutors('Foo'), [])
  assert.deepEqual(parseExecutors('Claude、Foo'), ['Claude'])
  assert.deepEqual(parseExecutors(''), [])
  assert.deepEqual(parseExecutors(null), [])
  assert.equal(normalizeExecutor('Bar'), '')
})

check('去重且保持原顺序', () => {
  assert.deepEqual(parseExecutors('Claude、GPT、Claude'), ['Claude', 'GPT'])
  assert.deepEqual(parseExecutors(['Claude', 'claude']), ['Claude'])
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

check('模型：字段名被改成英文/别名也照样去重（认值不认名）', () => {
  const task = {
    ...baseTask,
    executors: ['Claude', 'Kimi'],
    customFields: [{ name: 'executor', value: 'Claude、Kimi', type: 'multi_select' }],
  }
  const texts = buildTaskCardModel(task, {}).chips.map((chip) => chip.label)
  assert.equal(texts.some((label) => label.includes('Claude')), false, texts.join(' | '))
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
  assert.ok(/\.tc-scope \.people-group\.is-executor \.avatar \{\s*margin-left: -5px/.test(TASK_CARD_STYLES), '缺负外边距')
  assert.ok(/\.people-role-icon \+ \.avatar \{\s*margin-left: 0/.test(TASK_CARD_STYLES), '紧跟图标的第一个不该缩')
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
