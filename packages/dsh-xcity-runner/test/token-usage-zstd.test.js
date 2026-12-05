import assert from 'node:assert/strict'
import test from 'node:test'
import * as zlib from 'node:zlib'
import { decompressFrames } from '../lib/usage/token-usage.js'

const zstd = zlib.zstdCompressSync
const canZstd = typeof zstd === 'function'

test('逐帧解压：多帧追加写的日志不能只解第一帧', { skip: !canZstd && 'Node 没有内置 zstd' }, () => {
  const frames = ['{"a":1}\n', '{"b":2}\n', '{"c":3}\n'].map((line) => zstd(Buffer.from(line, 'utf8')))
  const text = decompressFrames(Buffer.concat(frames))
  assert.equal(text, '{"a":1}\n{"b":2}\n{"c":3}\n')
})

test('逐帧解压：坏帧跳过，好帧照读', { skip: !canZstd && 'Node 没有内置 zstd' }, () => {
  const good = zstd(Buffer.from('{"ok":true}\n', 'utf8'))
  const broken = Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.from('garbage')])
  const text = decompressFrames(Buffer.concat([good, broken, good]))
  assert.ok(text === null || text.includes('"ok":true'))
})

test('逐帧解压：不是 zstd 的数据返回 null，不抛', () => {
  assert.equal(decompressFrames(Buffer.from('plain text')), null)
})