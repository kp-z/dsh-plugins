#!/usr/bin/env node
/**
 * R625：把会话日志（zstd 帧）读成人能看的一行行事件。
 *
 * 用途只有一个：宿主把会话写在 session.v4.jsonl.zstd 里，出问题时（"角色到底回了什么/
 * 它看到哪些工具"）只能从这里找证据，别的地方都看不到。
 *
 * 用法：node tools/read-session.mjs <path/to/session.v4.jsonl.zstd> [--tail N] [--grep 文本]
 */
import { readFileSync } from 'node:fs'
import { decompressFrames } from '../lib/usage/token-usage.js'

const args = process.argv.slice(2)
const file = args[0]
if (!file) {
  console.error('用法：node tools/read-session.mjs <session.v4.jsonl.zstd> [--tail N] [--grep 文本]')
  process.exit(2)
}
const tailIndex = args.indexOf('--tail')
const tail = tailIndex >= 0 ? Number(args[tailIndex + 1]) : 60
const grepIndex = args.indexOf('--grep')
const grep = grepIndex >= 0 ? args[grepIndex + 1] : null

const text = decompressFrames(readFileSync(file))
if (text === null) {
  console.error('解压失败：不是 zstd 帧，或这台机器没有 zstd 可用')
  process.exit(1)
}

const rows = text.split('\n').filter((line) => line.trim() !== '')
const picked = grep === null ? rows : rows.filter((line) => line.includes(grep))
for (const line of picked.slice(-tail)) {
  try {
    const event = JSON.parse(line)
    const type = event.type ?? event.kind ?? '?'
    const data = event.data ?? {}
    let summary = ''
    if (typeof data.text === 'string') summary = data.text
    else if (typeof data.content === 'string') summary = data.content
    else if (Array.isArray(data.content)) {
      summary = data.content
        .map((part) => (typeof part === 'string' ? part : part?.text ?? ''))
        .join(' ')
    } else if (type.includes('result')) {
      summary = JSON.stringify(data).slice(0, 500)
    } else if (data.name !== undefined) {
      // tool/call 的参数在不同版本里叫 input / arguments / args —— 都打出来，别只看一个。
      const args = data.input ?? data.arguments ?? data.args ?? null
      summary = String(data.name) + ' ' + JSON.stringify(args ?? {}).slice(0, 400)
    }
    console.log(type.padEnd(24), String(summary).replace(/\s+/g, ' ').slice(0, 400))
  } catch {
    console.log(line.slice(0, 300))
  }
}
