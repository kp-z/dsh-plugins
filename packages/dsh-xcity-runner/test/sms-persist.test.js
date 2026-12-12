/**
 * R708：短信线程要能活过重启。
 *
 * 现场：重启一次，线程从 3 条变 2 条——玩家看到「聊天记录突然清空」。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SmsStore } from '../lib/adapters/slowvale/sms.js'

test('R708：写进线程的内容，换一个实例还能读回来', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sms-persist-'))
  const file = join(dir, 'sms-threads.json')
  try {
    const first = new SmsStore(file)
    const thread = first.ensureThread('agent-1', 'kp')
    first.append({ threadId: thread.threadId, senderRoleId: 'agent-1', senderName: '我', content: '你好', sentAt: '0001-01-01T08:00:00', isSelf: true })
    first.append({ threadId: thread.threadId, senderRoleId: 'agent-1', senderName: 'kp', content: '在', sentAt: '0001-01-01T08:01:00', isSelf: false })

    const second = new SmsStore(file)
    const restored = second.get(thread.threadId)
    assert.ok(restored !== null)
    assert.equal(restored.messages.length, 2)
    assert.equal(restored.messages[1].content, '在')
    // 行号也要接着涨，否则前端「有没有新消息」的判断会错。
    const next = second.append({ threadId: thread.threadId, senderRoleId: 'k', senderName: '我', content: 'again', sentAt: '0001-01-01T08:02:00', isSelf: true })
    assert.ok(next.messageRowId > 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('R708：不给路径就还是纯内存（老部署行为不变）', () => {
  const store = new SmsStore()
  const thread = store.ensureThread('agent-2', '陈栋')
  assert.equal(store.get(thread.threadId)?.messages.length, 0)
})