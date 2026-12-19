import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8')
assert.ok(!source.includes('askModelLong(PROMPT_OPTIMIZE_SYSTEM'), 'AI 优化不得再直调 askModelLong')
const extract = name => {
  const match = source.match(new RegExp('  (?:async )?function ' + name + '\\([^]*?\\n  }'))
  assert.ok(match, name)
  return match[0]
}
const context = vm.createContext({
  asString: value => typeof value === 'string' ? value : '',
  CREATE_PROMPT_MAX: 6000,
  PROMPT_OPTIMIZE_SYSTEM: 'optimize',
  CLARIFY_QUESTIONS_SYSTEM: 'clarify',
  parseJson: text => {
    const raw = String(text || '').trim()
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
    try { return JSON.parse(fence ? fence[1].trim() : raw) } catch { return null }
  },
  askDsh: async () => ({ ok: false, error: '未设置' }),
})
vm.runInContext(extract('optimizeTaskPrompt'), context)
vm.runInContext(extract('generateClarifyQuestions'), context)

let seen = ''
let lastRequest = null
context.askDsh = async (request) => {
  seen = request.text
  lastRequest = request
  return { ok: true, jobId: request.jobId || 'job', text: '## 目标\n生成结果', data: '## 目标\n生成结果', sessionId: 'cove-ai-test', durationMs: 12 }
}
const titleOnly = await context.optimizeTaskPrompt({ title: '修复登录跳转', prompt: '' })
assert.equal(titleOnly.ok, true)
assert.match(seen, /任务标题：修复登录跳转/)
assert.match(seen, /当前 Prompt 为空/)
assert.match(titleOnly.prompt, /生成结果/)
assert.equal(lastRequest.session.policy, 'run')
assert.equal(lastRequest.session.title, 'Cove · Prompt 优化')

const empty = await context.optimizeTaskPrompt({ title: '', prompt: '' })
assert.equal(empty.ok, false)

const withAnswers = await context.optimizeTaskPrompt({
  title: '修复登录跳转',
  prompt: '已有描述',
  clarifications: [{ question: '异常时怎么办？', option: '提示重试', text: '不要丢草稿' }],
})
assert.equal(withAnswers.ok, true)
assert.match(seen, /需求澄清回答/)
assert.match(seen, /提示重试；不要丢草稿/)

context.askDsh = async (request) => {
  lastRequest = request
  const text = JSON.stringify({ questions: [
    { question: '核心目标？', options: ['修复根因', '先止血'] },
    { question: '验收标准？', options: ['核心路径通过', '补测试', '补测试'] },
    { question: '坏题', options: ['只有一个'] },
  ] })
  return { ok: true, jobId: request.jobId || 'job', text, data: JSON.parse(text), sessionId: 'cove-ai-clarify', durationMs: 9 }
}
const questions = await context.generateClarifyQuestions({ title: '修复登录跳转' })
assert.equal(questions.ok, true)
assert.equal(questions.questions.length, 2)
assert.equal(questions.questions[0].allowText, true)
assert.equal(JSON.stringify(questions.questions[1].options), JSON.stringify(['核心路径通过', '补测试']))

context.askDsh = async () => ({ ok: false, code: 'INVALID_OUTPUT', error: '模型返回的 JSON 无法解析', sessionId: 's-bad' })
const badFormat = await context.generateClarifyQuestions({ title: '修复登录跳转' })
assert.equal(badFormat.ok, false)
assert.match(badFormat.error, /JSON/)

context.askDsh = async (request) => ({ ok: true, jobId: request.jobId || 'job', text: '{}', data: { questions: [{ question: '只有一题', options: ['A', 'B'] }] }, sessionId: 's-few', durationMs: 3 })
const tooFew = await context.generateClarifyQuestions({ title: '修复登录跳转' })
assert.equal(tooFew.ok, false)
assert.match(tooFew.error, /足够的澄清问题/)

console.log('NEW_TASK_ASSIST_OK: title-only prompt, clarifications, question validation')
