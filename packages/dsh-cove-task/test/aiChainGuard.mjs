import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const index = await readFile(new URL('../index.js', import.meta.url), 'utf8')
const routes = await readFile(new URL('../routes.js', import.meta.url), 'utf8')
const gateway = await readFile(new URL('../askDsh.js', import.meta.url), 'utf8')

// 流程 1：所有 AI 生成只走 askDsh；插件内不得再直调宿主 llm.stream 或旧包装。
assert.equal(/llm\.stream\s*\(/.test(index + routes), false, 'index.js / routes.js 不得直调 llm.stream')
assert.equal(/llm\.stream\s*\(/.test(gateway), false, 'askDsh.js 不得直调 llm.stream')
for (const name of ['askModelLong', 'askModelForTitle', 'askModelForInsight', 'askInsightViaSession', 'organizeViaSession']) {
  assert.equal(index.includes(name), false, `旧 AI 入口不得保留：${name}`)
}
for (const capability of [
  'task.prompt.optimize', 'task.clarify.questions', 'task.relations.suggest', 'task.organize.suggest',
  'task.attribution', 'task.doc.generate', 'task.okr.suggest', 'title.session', 'title.task', 'insight.diagnose',
]) {
  assert.ok(index.includes(capability), `缺少能力接线：${capability}`)
}
assert.match(index, /permissionMode: 'readonly'/, 'AI 会话必须只读权限')
assert.match(index + routes, /\/api\/ai\/metrics/, '必须暴露 AI 治理指标接口')
assert.match(index, /cleanupStale\(\)/, '同步流水线必须清理过期 AI 会话')
console.log('AI_CHAIN_GUARD_OK: single askDsh path, no llm.stream, no legacy wrappers')
