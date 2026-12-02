/**
 * 助手正文提取：推理模型的 content 里 reasoning 与 text 并列。
 * 回归：把 reasoning 也拼进去 → 诊断拿到「思考过程 + JSON」→ JSON.parse 必失败，
 * 界面只显示「模型返回的不是 JSON」，用户看到的就是「点了诊断、会话跑了、卡片没内容」。
 */
import assert from 'node:assert/strict'
import { assistantTextOf } from '../index.js'

const reasoning = { type: 'reasoning', text: 'Let me think… 一二三四五' }
const body = { type: 'text', text: '{"summary":"先收口再开新的","headline":"P0 逾期"}' }

assert.equal(assistantTextOf([reasoning, body]), body.text, 'reasoning 不能进正文')
assert.equal(assistantTextOf([body, reasoning]), body.text)
assert.equal(assistantTextOf(body.text), body.text, '纯字符串也要能取')
assert.equal(assistantTextOf([{ text: '老结构没有 type' }]), '老结构没有 type', '没标 type 按正文处理')
assert.equal(assistantTextOf([{ type: 'tool-call', text: 'rm -rf /' }]), '', '工具调用不是正文')
assert.equal(assistantTextOf([{ type: 'text', text: 'A' }, 'B']), 'AB', '字符串片段照收')
assert.equal(assistantTextOf(null), '')
assert.equal(assistantTextOf(undefined), '')
assert.equal(assistantTextOf({ type: 'text', text: 'x' }), '', '非数组按空处理（由调用方看 value.text）')

/* 真实结构：DSH 返回 data.message.content = [reasoning, text] */
const record = {
  events: [{
    type: 'assistant/message',
    data: { turn: 1, step: 1, message: { role: 'assistant', content: [reasoning, body] } },
  }],
}
let found = ''
const walk = (value) => {
  if (!value || typeof value !== 'object') return
  if (value.role === 'assistant') {
    const text = assistantTextOf(value.content) || String(value.text ?? '')
    if (text.trim()) found = text
  }
  for (const key of Object.keys(value)) walk(value[key])
}
walk(record)
assert.equal(found, body.text, '整条记录扫下来只应拿到正文')
assert.equal(JSON.parse(found).headline, 'P0 逾期')
/* 反证：把 reasoning 拼进去，JSON.parse 必失败 —— 这就是修之前「卡片没内容」的现场 */
assert.throws(() => JSON.parse(reasoning.text + body.text))

console.log('ASSISTANT_TEXT_OK: reasoning 不进正文、老结构兼容、整条记录扫描后仍可 JSON 解析')
