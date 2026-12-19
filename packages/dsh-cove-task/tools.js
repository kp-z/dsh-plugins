/**
 * 流程 1：Cove Task 模型工具注册（cove_tasks / cove_task_detail / cove_comment_reply 等）。
 *
 * 工具定义与执行只依赖 engine 暴露的操作与显式传入的纯辅助函数，
 * 不反向依赖 index.js，避免插件入口与工具注册形成循环依赖。
 */
import { taskStatusOf } from './src/overview/model.js'

function formatClockRange(block) {
  const shift = Number(block?.dayShift) || 0
  const prefix = shift > 0 ? (shift === 1 ? '次日 ' : `+${shift}天 `) : ''
  return `${prefix}${block?.startClock ?? '--:--'}-${block?.endClock ?? '--:--'}`
}

function textTool(name, description, parameters, run) {
  return {
    name,
    description,
    parameters: { type: 'object', properties: parameters, additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      /* exec 里有 { agent, signal }：agent.id 就是当前会话。
         以前这里只传了 args，于是 cove_task_session / report 全都「拿不到当前会话」。 */
      return run(args ?? {}, exec)
    },
  }
}

export function registerTools(ctx, engine, deps = {}) {
  const { asString, clampInt, completedTask, STATUS_TEXT, formatDay, formatStamp, resolveCli, resolveTaskRef, service } = deps
  const disposers = []
  const register = (definition) => {
    const dispose = ctx.tools.register(definition)
    if (typeof dispose === 'function') disposers.push(dispose)
  }
  register(
    textTool(
      'cove_tasks',
      '列出已同步到本地的任务（本地或飞书；数据来自插件自己的快照），含任务已绑定的飞书文档链接。' +
        '用户问「我有哪些待办 / 这条任务状态」时用它。' +
        '加 refresh=true 会先跑一次飞书同步再返回；本地模式下同步会跳过，可能耗时十几秒。',
      {
        refresh: { type: 'boolean', description: '返回前先同步一次，默认 false。' },
        includeDone: { type: 'boolean', description: '是否包含已完成任务，默认 false。' },
        keyword: { type: 'string', description: '按标题/描述过滤。' },
      },
      async (args) => {
        if (args.refresh === true) await engine.sync({ source: 'tool' })
        const state = engine.getState()
        const keyword = asString(args.keyword).toLowerCase()
        const list = state.tasks.filter((task) => {
          if (args.includeDone !== true && completedTask(task)) return false
          return keyword ? `${task.title}\n${task.description}`.toLowerCase().includes(keyword) : true
        })
        const head = `飞书任务 ${list.length} 条${state.lastSyncAt ? `（同步于 ${formatDay(state.lastSyncAt)}）` : '（还没同步过）'}`
        if (list.length === 0) return `${head}\n\n没有符合条件的任务。`
        const lines = list.map((task, index) => {
          const assignees = (Array.isArray(task.members) ? task.members : [])
            .filter((member) => member.role === 'assignee')
            .map((member) => member.name || member.id)
            .filter(Boolean)
            .join('、')
          const status = completedTask(task) ? '已完成' : (STATUS_TEXT[asString(task.status)] ?? asString(task.status))
          const view = engine.scheduleViewOf(task)
          const meta = [
            status,
            taskStatusOf(task) === 'suspended' ? `挂起${task.suspension?.reason ? `：${task.suspension.reason}` : ''}` : '',
            task.due ? `截止 ${task.due}` : '无截止',
            assignees ? `负责人 ${assignees}` : '',
            view ? `⏱ ${view.summary}（下次 ${view.nextText}）` : '',
            engine.commitmentOf(task).expectedAt
              ? `📅 预期 ${engine.commitmentOf(task).expectedText}（${engine.commitmentOf(task).label}）`
              : '',
            task.started ? `已开工 ${task.sessionId}` : '',
          ]
            .filter(Boolean)
            .join(' · ')
          const fields = (Array.isArray(task.customFields) ? task.customFields : [])
            .filter((field) => field?.value)
            .slice(0, 4)
            .map((field) => `${field.name} ${field.value}`)
            .join(' · ')
          const docs = (Array.isArray(task.docs) ? task.docs : []).filter((doc) => doc?.url)
          const docPart = docs.length
            ? `\n   文档：${docs.map((doc) => (doc.title && doc.title !== doc.url ? `${doc.title} ${doc.url}` : doc.url)).join('；')}`
            : ''
          return `${index + 1}. ${task.title}${meta ? `\n   ${meta}` : ''}${fields ? `\n   ${fields}` : ''}${task.url ? `\n   ${task.url}` : ''}${docPart}${task.description ? `\n   ${task.description.slice(0, 200)}` : ''}`
        })
        return `${head}\n\n${lines.join('\n')}`
      },
    ),
  )

  register(
    textTool(
      'cove_task_detail',
      '读一条任务（本地或飞书，默认取当前会话绑定的那条）的完整数据：状态、负责人/关注人/创建人、时间、' +
        '清单自定义字段、文档、评论、子任务、附件。本地任务只返回本地字段（评论/子任务/附件为空；本地模式下不读飞书）。' +
        '用户问「这个任务的详情 / 有哪些评论 / 子任务做到哪了」时用它；文档正文另用 cove_doc_read。',
      {
        taskId: { type: 'string', description: '任务 guid；不传则用当前会话绑定的任务。' },
        refresh: { type: 'boolean', description: '跳过 120 秒缓存，强制重新拉评论/子任务/附件。' },
      },
      async (args, exec) => {
        const state = engine.getState()
        const current = asString(exec?.agent?.id)
        const bound = current ? state.tasks.find((task) => task.sessionId === current) : undefined
        const taskId = asString(args.taskId) || asString(bound?.id)
        if (!taskId) return '需要 taskId：当前会话没有绑定飞书任务（可以先用 cove_tasks 查到 guid 再传进来）。'
        const result = await engine.loadTaskDetail(taskId, { refresh: args.refresh === true })
        if (!result.ok) return `读取失败：${result.error}`
        return engine.formatTaskDetail(result.task, result.detail)
      },
    ),
  )

  register(
    textTool(
      'cove_sync',
      '立即同步一次飞书任务与监听中的文档（会写本地快照、可能拉起「自动开工」会话）。' +
        '用户说「同步一下飞书 / 刷新任务」时用它；本地模式下返回 skipped（不连接飞书），不会报错。',
      {},
      async () => {
        const result = await engine.sync({ source: 'tool' })
        const state = engine.getState()
        return result.ok
          ? `同步完成：任务 ${state.tasks.length} 条，文档 ${state.docs.length} 篇。`
          : `同步部分失败：${(result.errors ?? [state.lastError]).filter(Boolean).join('；')}`
      },
    ),
  )

  register(
    textTool(
      'cove_doc_read',
      '读取一篇飞书文档/wiki 页面的正文（Markdown）。只读、联网，一次一篇。' +
        '用户给了飞书链接并问「这篇讲了什么」时用它，不要凭记忆编。',
      {
        url: { type: 'string', description: '飞书文档链接，https://example.feishu.cn/wiki/... 或 /docx/...' },
        maxChars: { type: 'number', description: '最多返回多少字符，默认 8000，上限 20000。' },
      },
      async (args) => {
        const url = asString(args.url).trim()
        if (!/^https?:\/\//.test(url)) return '需要一个 http(s) 飞书文档链接。'
        const limit = clampInt(args.maxChars, 500, 20_000, 8_000)
        const result = await engine.readDocMarkdown(url)
        if (!result.ok) return `读取失败：${result.error}`
        const text = result.markdown.trim()
        return text.length > limit ? `${text.slice(0, limit)}\n\n…（已截断，原文 ${text.length} 字）` : text
      },
    ),
  )

  register(
    textTool(
      'cove_task_session',
      '管理「飞书任务 ↔ DSH 会话」的对应关系：查某条任务绑了哪条会话、把当前会话绑到某条任务、解绑。' +
        '（开工时插件会自动绑定；这个工具用于事后补绑或核对。）',
      {
        action: { type: 'string', description: 'get / bind / unbind / list，默认 get。' },
        taskId: { type: 'string', description: '任务 guid（bind/unbind 必填）。' },
        sessionId: { type: 'string', description: '会话 id；bind 不填则用当前会话。' },
      },
      async (args, exec) => {
        const action = asString(args.action) || 'get'
        const current = asString(exec?.agent?.id)
        const state = engine.getState()

        if (action === 'list') {
          const agents = service(ctx, 'agents')
          const ids = []
          try {
            for (const agent of agents?.list?.() ?? []) if (agent?.id) ids.push(agent.id)
          } catch {
            /* 空列表 */
          }
          const bound = state.tasks.filter((task) => task.sessionId)
          const lines = [
            `运行中的会话 ${ids.length} 条：${ids.slice(0, 20).join(', ') || '（无）'}`,
            `已绑定的任务 ${bound.length} 条：`,
            ...bound.map((task) => `- ${task.title.slice(0, 30)} → ${task.sessionId}${ids.includes(task.sessionId) ? '（运行中）' : '（未运行）'}`),
          ]
          return lines.join('\n')
        }

        if (action === 'bind') {
          const taskId = asString(args.taskId)
          const sessionId = asString(args.sessionId) || current
          if (!taskId) return 'bind 需要 taskId（先用 cove_tasks 查）。'
          if (!sessionId) return '拿不到当前会话 id，请显式传 sessionId。'
          const result = await engine.linkTask(taskId, sessionId, current && sessionId === current ? 'current' : 'manual')
          return result.ok
            ? `已绑定：${result.task.title.slice(0, 40)} ↔ ${sessionId}`
            : `绑定失败：${result.error}`
        }

        if (action === 'unbind') {
          const result = await engine.unlinkTask(asString(args.taskId))
          return result.ok ? `已解绑（原会话 ${result.previous}）` : `解绑失败：${result.error}`
        }

        const taskId = asString(args.taskId)
        if (taskId) {
          const task = state.tasks.find((item) => item.id === taskId)
          if (!task) return `本地快照里没有任务 ${taskId}。`
          return task.sessionId
            ? `${task.title.slice(0, 40)}\n会话：${task.sessionId}（${task.linkSource ?? 'unknown'}，${task.startedAt ? new Date(task.startedAt).toLocaleString() : '未知时间'}）`
            : `${task.title.slice(0, 40)}\n还没有绑定会话。`
        }
        const bound = state.tasks.filter((task) => task.sessionId)
        if (bound.length === 0) return '目前没有任务绑定会话。'
        return ['任务 ↔ 会话：', ...bound.map((task) => `- ${task.title.slice(0, 30)} → ${task.sessionId}`)].join('\n')
      },
    ),
  )

  register(
    textTool(
      'cove_comment_reply',
      '回复当前轮正在处理的飞书评论。自动标注 AI 身份并在正文前 @ 原评论作者，即使作者就是本账号也不会省略；只允许当前绑定任务的评论，成功返回远端回复 ID。回复评论必须用本工具，不要用 cove_task_comment 代替。',
      {
        commentId: { type: 'string', description: '投递的原评论 ID。' },
        taskId: { type: 'string', description: '原评论所属任务 GUID，可省略。' },
        text: { type: 'string', description: '简短回复或执行结论，不包含密钥、内部推理或无关会话内容。' },
      },
      async (args, exec) => {
        const sid = asString(exec?.agent?.id)
        const result = await engine.replyToComment(asString(args.commentId), sid, asString(args.text), asString(args.taskId))
        return result.ok ? `已回复评论 ${result.commentId}${result.warning ? '；' + result.warning : ''}` : `回复失败：${result.error || '未知错误'}`
      },
    ),
  )

  register(
    textTool(
      'cove_task_mentions',
      '只读解析当前会话绑定任务的关注人。会话中明确要求在飞书评论里 @ 某人时，先用本工具匹配姓名；返回 mentionRef 供 cove_task_comment 使用。同名或未命中时先请用户选择，不猜人员 ID；仅出现 @ 字符不代表授权发送。',
      {
        taskId: { type: 'string', description: '当前会话绑定任务 GUID；省略自动取唯一绑定任务。' },
        names: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5, description: '需要匹配的完整姓名；省略列出关注人候选。同名候选须用户明确选择。' },
      },
      async (args, exec) => JSON.stringify(await engine.resolveTaskMentions(asString(args.taskId), asString(exec?.agent?.id), args.names)),
    ),
  )

  register(
    textTool(
      'cove_task_comment',
      '给一条飞书任务写评论（**写操作**，会真的发到飞书里，同事能看到）。' +
        '本地任务/本地模式下不可用（会明确报错，不会静默丢弃）。' +
        '可用 cove_task_mentions 返回的 mentionRefs 真实 @ 当前任务关注人；仅在用户明确要求发送时调用，不把普通 @ 文本当提及。',
      {
        id: { type: 'string', description: '飞书任务 GUID；普通评论必填，带 mentionRefs 时省略取当前会话唯一绑定任务。' },
        text: { type: 'string', description: '评论正文，纯文本。' },
        mentionRefs: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5, description: 'cove_task_mentions 返回的收件人引用；同名须先由用户选择。' },
        replyToCommentId: { type: 'string', description: '带 mentionRefs 时可选，明确要回复的同任务原评论 ID；省略创建顶层评论。' },
        requestId: { type: 'string', description: '带 mentionRefs 时必填，为本次发送生成稳定标识；失败重试必须复用，新的独立发送用新值。' },
      },
      async (args, exec) => {
        const id = asString(args.id).trim()
        const text = asString(args.text).trim()
        if (args.mentionRefs !== undefined) {
          const result = await engine.writeMentionComment(id, asString(exec?.agent?.id), text, args)
          return result.ok ? `已创建真实 @ 评论 ${result.commentId}${result.reused ? '（复用已发送回执）' : ''}；未核验通知送达` : `写评论失败：${result.error || '结果不明，请核验后再处理'}`
        }
        if (args.replyToCommentId !== undefined || args.requestId !== undefined) return 'replyToCommentId/requestId 仅用于带 mentionRefs 的发送；不能静默忽略收件人。'
        if (!id || !text) return '需要 id 和 text 两个参数。'
        if (!engine.getState().tasks.some((task) => task.id === id)) {
          return `本地快照里没有这条任务（${id}）：先 cove_sync 同步一次，或确认 id 抄对了。`
        }
        const path = resolveCli(engine.getSettings().cliPath)
        const result = await engine.writeTaskComment(id, text)
        return result.ok ? `已写入评论：${text.slice(0, 80)}` : `写评论失败：${asString(result.error || result.detail).slice(-400)}`
      },
    ),
  )

  register(
    textTool(
      'cove_task_suspend',
      '挂起或恢复任务。挂起会归档绑定会话并停止其运行与定时推进，保留日志和任务关系；恢复只撤销本次挂起影响的归档与自动化，不自动开工。status只读。',
      {
        taskId: { type: 'string', description: '任务 GUID；省略用当前绑定任务。' },
        action: { type: 'string', enum: ['suspend', 'resume', 'status'], description: '默认 suspend；resume恢复；status查看。' },
        reason: { type: 'string', description: '暂时不做的原因，最多300字。' },
        writeBack: { type: 'boolean', description: '默认true同步飞书清单处理状态；false仅本地挂起/恢复。' },
      },
      async (args, exec) => {
        const taskId = asString(args.taskId) || engine.getState().tasks.find((task) => task.sessionId === exec?.agent?.id)?.id
        if (!taskId) return '需要 taskId，或先绑定任务。'
        return JSON.stringify(await engine.changeTaskSuspension(taskId, args))
      },
    ),
  )

  register(
    textTool(
      'cove_task_relations',
      '查看或设置任务的前置/后置依赖及来源任务。get/suggest 只读；set 写本地并默认同步飞书原生依赖，fields=true 另外投影到清单文本列。AI 建议不自动保存。',
      {
        taskId: { type: 'string', description: '任务 GUID；省略用当前会话绑定的任务。' },
        action: { type: 'string', enum: ['get', 'suggest', 'set'], description: '默认 get；suggest 返回 AI 关系建议；set 保存关系。' },
        predecessorIds: { type: 'array', items: { type: 'string' }, description: '当前任务必须等待的前置任务 GUID。' },
        successorIds: { type: 'array', items: { type: 'string' }, description: '必须等待当前任务完成的后置任务 GUID。' },
        sourceTaskIds: { type: 'array', items: { type: 'string' }, description: '明确派生出当前任务的来源 GUID；不表示依赖。' },
        mode: { type: 'string', enum: ['merge', 'replace'], description: '默认 merge 追加；replace 仅替换传入类别，空数组清空该类。' },
        reason: { type: 'string', description: '建立关联的依据，保留用于追踪。' },
        writeBack: { type: 'boolean', description: 'set 默认 true；false 仅保存本地。' },
        fields: { type: 'boolean', description: 'set 时显式 true 才创建/写入清单文本投影列。' },
        refresh: { type: 'boolean', description: 'get 时从飞书刷新原生依赖。' },
      },
      async (args, exec) => {
        const taskId = asString(args.taskId) || engine.getState().tasks.find((task) => task.sessionId === exec?.agent?.id)?.id
        if (!taskId) return '需要 taskId，或先绑定任务。'
        if (args.action === 'suggest') return JSON.stringify(await engine.suggestTaskRelations(taskId))
        if (args.action === 'set') return JSON.stringify(await engine.setTaskRelations(taskId, { ...args, sessionId: exec?.agent?.id, source: 'manual' }))
        const remote = args.refresh === true ? await engine.refreshTaskRelations(taskId) : null
        return JSON.stringify({ taskId, relations: engine.relationView(taskId), remote })
      },
    ),
  )

  register(
    textTool(
      'cove_task_create',
      '把当前会话的工作整理成一条任务（**写操作**）：本地模式落本地，飞书模式创建飞书任务；标题/描述由你生成，创建后自动绑定到当前会话。' +
        'followUp=true 可在已绑定会话中创建后续任务，保留原绑定并自动记录来源。',
      {
        requestId: { type: 'string', description: '可选创建请求 ID；重试或重复投递必须复用同一值，尤其是 followUp。留空按会话与创建内容去重。' },
        summary: { type: 'string', description: '任务标题，一句中文，不超过 30 字。' },
        description: { type: 'string', description: '任务描述：背景 / 本次改动 / 验证方式，纯文本。' },
        followUp: { type: 'boolean', description: '已绑定会话创建后续任务时必须 true；新任务不绑定原会话。' },
        project: { type: 'string', description: '可选长期项目名称，如 Demo；名称唯一，不同于工作区；未传时继承原任务或首次可靠推断。' },
        predecessorIds: { type: 'array', items: { type: 'string' }, description: '创建时设置必须先完成的任务 GUID。' },
        successorIds: { type: 'array', items: { type: 'string' }, description: '创建时设置后置任务 GUID。' },
        sourceTaskIds: { type: 'array', items: { type: 'string' }, description: '来源任务 GUID；followUp 默认包含原绑定任务。' },
        reason: { type: 'string', description: '建立关系的依据。' },
        autoRelate: { type: 'boolean', description: '显式 true 才调用 AI 建议并保存；默认不推测关系。' },
      },
      async (args, exec) => {
        const current = asString(exec?.agent?.id)
        if (!current) return '只能从会话里调用（拿不到当前会话 id）。'
        const result = await engine.createTaskFromSession(current, {
          ...args,
          summary: asString(args.summary),
          description: asString(args.description),
        })
        if (!result.ok) return result.partial || result.unknownDelivery ? JSON.stringify(result) : `创建失败：${result.error}`
        return JSON.stringify(result)
      },
    ),
  )

  register(
    textTool(
      'cove_task_report',
      '把会话结论回写到飞书任务（评论），可选同时置完成。任务**不需要绑定会话**：' +
        '传 taskId（guid、编号如 T3，或能唯一命中的标题片段）就能给任意任务写评论/置完成；' +
        '不传时用当前会话绑定的任务。用户说「这条做完了 / T3 完成 / 写回飞书」时用它。',
      {
        summary: { type: 'string', description: '要写进评论的结论/进展（纯文本，建议 1-3 句）；只置完成时可省略。' },
        complete: { type: 'boolean', description: '是否同时把飞书任务置为已完成，默认 false。' },
        taskId: { type: 'string', description: '任务 guid / 编号（T3 或 3）/ 唯一标题片段；默认取当前会话绑定的任务。' },
      },
      async (args, exec) => {
        const current = asString(exec?.agent?.id)
        const ref = asString(args.taskId).trim()
        let taskId = ''
        if (ref) {
          const resolved = resolveTaskRef(engine.getState().tasks, ref)
          if (resolved.error) return resolved.error
          taskId = resolved.task.id
        } else if (current) {
          const bound = engine.getState().tasks.find((task) => task.sessionId === current)
          if (bound) taskId = bound.id
        }
        if (!taskId) {
          return '当前会话没有绑定飞书任务：直接传 taskId（guid 或编号如 T3）即可，未绑定的任务也能写评论/置完成。'
        }
        const result = await engine.reportTask(taskId, {
          text: asString(args.summary),
          complete: args.complete === true,
        })
        if (!result.ok) return `回写失败：${result.error}`
        const warnings = Array.isArray(result.warnings) ? result.warnings.filter(Boolean) : []
        return `已回写：${result.task.title.slice(0, 40)}${result.commented ? '（评论已写）' : ''}${
          result.completed ? '（已置完成）' : ''
        }${warnings.length ? `；${warnings.join('；')}` : ''}`
      },
    ),
  )

  register(
    textTool(
      'cove_task_doc',
      '把飞书文档绑定到一条任务（**写操作**，会写回飞书的「文档」字段）。' +
        '本地任务/本地模式下不可用（会明确报错）。' +
        '用户贴来一篇飞书文档说「把这个文档绑定到任务」时用它；action=unbind 解绑。',
      {
        taskId: { type: 'string', description: '任务 guid（先用 cove_tasks 查）。' },
        url: { type: 'string', description: '飞书文档链接（docx / wiki / docs / sheets）。' },
        action: { type: 'string', description: 'bind（默认）或 unbind。' },
      },
      async (args) => {
        const taskId = asString(args.taskId)
        const url = asString(args.url)
        if (!taskId) return '需要 taskId：先用 cove_tasks 查一遍任务，再传 guid。'
        const result = await engine.bindTaskDoc(taskId, url, { remove: asString(args.action) === 'unbind' })
        if (!result.ok) return `绑定失败：${result.error}`
        const docs = (result.docs || []).map((doc) => `- ${doc.title || doc.url}`).join('\n')
        return result.field.ok
          ? `已绑定并写回飞书「${result.docField}」字段：\n${docs || '（已清空）'}`
          : `已绑定本地，写回飞书失败（${result.field.error}）。文档列表：\n${docs}`
      },
    ),
  )


  register(
    textTool(
      'cove_task_schedule',
      '给一条飞书任务排期（**绑定会话的任务写进 DSH 自动化任务；没有会话才写本地规则**；' +
        '默认还会把下次触发时刻写回飞书原生「开始时间」）。' +
        '到点由 DSH 把一句话发进那条会话，提示词来自设置里的「定时触发时发什么指令」。' +
        '用户说「明天下午三点做这个」「每周一早上看周报」「每隔一小时」时用它——' +
        '直接把原话放到 when 里，插件负责算准，不要自己换算日期。' +
        '已经自己算好绝对时间（ISO）时才用 spec。action=preview 只看不落地；list 看所有排期。',
      {
        taskId: { type: 'string', description: '任务 guid；不传则用当前会话绑定的任务。' },
        action: { type: 'string', description: 'preview（默认）/ set / clear / pause / resume / list。' },
        when: {
          type: 'string',
          description:
            '自然语言时间，例如「下周一早上九点半」「30 分钟后」「每周五 18:00」「截止前 2 小时」「工作日 9:00」。' +
            '优先用它，比 spec 可靠。',
        },
        spec: {
          type: 'string',
          description:
            'JSON 字符串形式的规则（已算好绝对时间时用）。例如 {"kind":"at","at":"2026-11-02T15:00:00+08:00"}、' +
            '{"kind":"weekly","weekdays":[1],"time":"09:30"}、{"kind":"daily","time":"09:00"}。',
        },
        writeBack: { type: 'boolean', description: '是否把下次触发时刻写回飞书「开始时间」，默认跟随设置（开）。' },
        delivery: {
          type: 'string',
          description:
            '到点怎么交付：session（默认，投进已绑定的会话；没会话不触发）/ spawn（没会话就新建）/ auto（有就投、没有就建）。',
        },
      },
      async (args, exec) => {
        const action = asString(args.action).trim() || 'preview'
        const state = engine.getState()
        if (action === 'list') {
          const items = engine.listSchedules()
          if (items.length === 0) return '目前没有任何任务排期。'
          const lines = items.map((item) => {
            /* 这一行回答「上次真的跑了没有」：DSH 的 lastDelivery 是唯一的投递事实。 */
            const flags = [item.deliveredText ? `上次投递 ${item.deliveredText}` : '还没投递过'].filter(Boolean).join(' · ')
            return `- ${item.title.slice(0, 30)}：${item.summary}；下次 ${item.nextText}（${flags}）`
          })
          return `共 ${items.length} 条排期：\n${lines.join('\n')}`
        }

        const current = asString(exec?.agent?.id)
        const bound = current ? state.tasks.find((task) => task.sessionId === current) : undefined
        const taskId = asString(args.taskId) || asString(bound?.id)
        if (!taskId) return '需要 taskId（先用 cove_tasks 查；当前会话没有绑定飞书任务）。'
        const task = state.tasks.find((item) => item.id === taskId)
        if (!task) return `本地快照里没有这条任务（${taskId}）：先 cove_tasks {refresh:true}。`

        if (action === 'clear') {
          const result = await engine.clearTaskSchedule(taskId)
          return result.ok ? `已清除「${task.title.slice(0, 30)}」的排期。` : `清除失败：${result.error}`
        }
        if (action === 'pause' || action === 'resume') {
          const result = await engine.setSchedulePaused(taskId, action === 'pause')
          return result.ok
            ? `已${result.paused ? '暂停' : '恢复'}「${task.title.slice(0, 30)}」的排期。`
            : `操作失败：${result.error}`
        }

        let spec = args.spec
        if (typeof spec === 'string') {
          const text = spec.trim()
          if (!text) spec = undefined
          else {
            try {
              spec = JSON.parse(text)
            } catch {
              return 'spec 不是合法 JSON：要么直接把时间说进 when，要么给一个 JSON 对象字符串。'
            }
          }
        }
        if (spec === undefined && !asString(args.when).trim()) {
          return '需要 when（比如「明天下午三点」）或 spec；也可以 action=list 先看看现有排期。'
        }

        if (action === 'preview') {
          const result = engine.previewTaskSchedule(taskId, { when: args.when, spec, delivery: args.delivery })
          if (!result.ok) return `预览失败：${result.error}`
          const { preview } = result
          const warnings = preview.warnings?.length ? `\n注意：${preview.warnings.join('；')}` : ''
          return `「${task.title.slice(0, 30)}」排期预览：${preview.summary}\n下次触发：${preview.nextText}（${preview.tz}）${warnings}\n确认后 action=set 落地。`
        }

        const result = await engine.setTaskSchedule(taskId, {
          when: args.when,
          spec,
          writeBack: args.writeBack,
          delivery: args.delivery,
        })
        if (!result.ok) return `排期失败：${result.error}`
        const { preview, writeBack } = result
        const lines = [`已排期「${task.title.slice(0, 30)}」：${preview.summary}`, `下次触发：${preview.nextText}（${preview.tz}）`]
        if (writeBack?.ok) lines.push(`已写回飞书「开始时间」：${formatStamp(writeBack.at, false)}`)
        else if (writeBack && !writeBack.ok) lines.push(`写回飞书失败：${writeBack.error}`)
        if (preview.warnings?.length) lines.push(`注意：${preview.warnings.join('；')}`)
        const mode = engine.getSettings().autoStartMode
        if (mode === 'off') lines.push('（自动开工总开关是「关闭」；排期是显式授权，到点仍会开工。）')
        return lines.join('\n')
      },
    ),
  )

  register(
    textTool(
      'cove_plan_today',
      '把今天的工作排成时间块：**模型只给顺序 + 时长 + 理由，插件算真实起止时间**（不跨午休、不超容量、不排周末）。' +
        'action=preview 先拿候选池和排好的块给人看；action=commit 才落地成排期（并可写回飞书开始时间）。' +
        '用户说「今天怎么安排 / 帮我排一下今天的活」时用它。',
      {
        action: { type: 'string', description: 'preview（默认）/ commit。' },
        plan: {
          type: 'string',
          description:
            'JSON 数组字符串，顺序即时间顺序：[{"taskId":"...","minutes":90,"why":"P0 今天截止"}]。' +
            'preview 不传时只返回候选池。',
        },
        startFrom: { type: 'string', description: '从今天几点开始排（HH:mm），默认「现在」和工作时段开始取较晚者。' },
        writeBack: { type: 'boolean', description: 'commit 时是否写回飞书开始时间，默认跟随设置。' },
      },
      async (args) => {
        const action = asString(args.action).trim() || 'preview'
        let plan = args.plan
        if (typeof plan === 'string') {
          const text = plan.trim()
          if (!text) plan = []
          else {
            try {
              plan = JSON.parse(text)
            } catch {
              return 'plan 不是合法 JSON 数组，例如 [{"taskId":"...","minutes":90,"why":"P0"}]'
            }
          }
        }
        if (!Array.isArray(plan)) plan = []

        const settingsNow = engine.getSettings()
        const sched = settingsNow.schedule ?? {}
        const candidates = engine.planCandidates()
        const poolText = candidates.length
          ? candidates
              .slice(0, 12)
              .map(
                (item) =>
                  `- ${item.taskId.slice(-8)}｜${item.title.slice(0, 34)}${item.priority ? `｜${item.priority}` : ''}` +
                  `${item.due ? `｜截止 ${item.due}` : ''}｜建议 ${item.suggestedMinutes} 分钟`,
              )
              .join('\n')
          : '（没有可排的任务：都开工/完成了，或者还没同步）'
        const capacity = Number(sched.dailyCapacityMinutes) || 360
        const head =
          `可排候选 ${candidates.length} 条；工作时段 ${sched.workHours?.start ?? '09:00'}-${sched.workHours?.end ?? '19:00'}` +
          `，免打扰 ${(Array.isArray(sched.quietHours) ? sched.quietHours : []).map((q) => `${q.start}-${q.end}`).join('、') || '无'}` +
          `，今日容量 ${capacity} 分钟。`

        if (action === 'preview' && plan.length === 0) {
          return `${head}\n\n${poolText}\n\n把顺序和时长告诉我（plan 传 JSON 数组），我再算成具体时间块。`
        }

        if (action === 'commit') {
          const result = await engine.commitPlan(plan, { startFrom: args.startFrom, writeBack: args.writeBack })
          if (!result.ok) {
            const detail = (result.errors ?? []).join('\n')
            return `没落地：${result.error || '没有可落地的块'}${detail ? `\n${detail}` : ''}`
          }
          const lines = result.committed.map(
            (block) =>
              `- ${formatClockRange(block)}「${block.title.slice(0, 30)}」${block.why ? `—— ${block.why}` : ''}` +
              `${block.nextText ? `（下次 ${block.nextText}）` : ''}`,
          )
          const failed = (result.failed ?? []).map((item) => `- 失败「${item.title.slice(0, 30)}」：${item.error}`)
          return [
            `已排 ${result.committed.length} 块，共 ${result.totalMinutes} 分钟：`,
            ...lines,
            ...failed,
            ...(result.errors?.length ? [`\n没排上的：`, ...result.errors.map((line) => `- ${line}`)] : []),
          ].join('\n')
        }

        const compiled = engine.compilePlan(plan, { startFrom: args.startFrom })
        if (!compiled.ok) return `排不出来：${compiled.error || compiled.errors.join('；')}`
        const lines = compiled.blocks.map(
          (block) => `- ${formatClockRange(block)}「${block.title.slice(0, 30)}」${block.why ? `—— ${block.why}` : ''}`,
        )
        return [
          `${head}\n`,
          `排期草案（共 ${compiled.totalMinutes} 分钟）：`,
          ...lines,
          ...(compiled.errors?.length ? [`\n没排上的：`, ...compiled.errors.map((line) => `- ${line}`)] : []),
          `\n确认后 action=commit 落地（会把开始时间写进每块任务的排期）。`,
        ].join('\n')
      },
    ),
  )

  register(
    textTool(
      'cove_insight',
      '跑一次「今日洞察」诊断：把任务清单、履约（准时率/偏差/逾期/重承诺）与延期原因放在一起看，' +
        '给出问题、改进建议和下一步。用户问「诊断一下我的任务 / 我最近完成得怎么样 / 为什么老延期」时用它。' +
        '默认复用当天缓存；force=true 重新生成（会调模型，慢几秒）。',
      {
        refresh: { type: 'boolean', description: '诊断前先同步一次飞书任务，默认 false。' },
        force: { type: 'boolean', description: '忽略当天缓存，重新生成，默认 false。' },
      },
      async (args) => {
        if (args.refresh === true) await engine.sync({ source: 'tool' })
        const result = await engine.diagnoseInsight(args.force === true)
        if (!result.ok) return `诊断没跑成：${result.reason}`
        const data = result.data ?? {}
        const lines = [`💡 今日诊断${result.cached ? '（当天缓存，force=true 可重跑）' : ''}`]
        if (data.headline) lines.push('', `结论：${data.headline}`)
        if (data.summary) lines.push(`摘要：${data.summary}`)
        if (Array.isArray(data.issues) && data.issues.length) {
          lines.push('', '问题：')
          for (const item of data.issues) {
            lines.push(`- ${item.text}${item.evidence ? `（${item.evidence}）` : ''}`)
          }
        }
        if (data.fulfillmentComment) lines.push('', `履约：${data.fulfillmentComment}`)
        if (Array.isArray(data.delayPatterns) && data.delayPatterns.length) {
          lines.push('', '延期原因：')
          for (const item of data.delayPatterns) {
            lines.push(`- ${item.label} ×${item.count}${item.advice ? `：${item.advice}` : ''}`)
          }
        }
        if (Array.isArray(data.improve) && data.improve.length) {
          lines.push('', '可以这样改：')
          for (const item of data.improve) {
            lines.push(`- ${item.title}${item.detail ? `：${item.detail}` : ''}`)
          }
        }
        if (data.advice) lines.push('', `建议：${data.advice}`)
        return lines.join('\n')
      },
    ),
  )

  register(
    textTool(
      'cove_task_eta',
      '设置/查看一条任务的「预期完成时间」（履约基准）。' +
        '用户说「这个周五前完成」「十月底交付」时，**你自己把日期算准**，用 at 传确定的时刻（不要传人话）。' +
        '预期会写回飞书的「预期完成」列；往后改会留一条延期记录，用于评估履约。',
      {
        taskId: { type: 'string', description: '任务 guid；不传则用当前会话绑定的任务。' },
        action: { type: 'string', description: 'set（默认）/ preview / clear / list。' },
        at: {
          type: 'string',
          description:
            '确定的预期时刻：ISO 或 2026-10-30T18:00（不带偏移时按设置的时区解释）。不早于现在，别猜。',
        },
        reason: { type: 'string', description: '改期原因，会记进延期记录（可选）。' },
      },
      async (args, exec) => {
        const action = asString(args.action).trim() || 'set'
        const stateNow = engine.getState()
        if (action === 'list') {
          const { summary } = engine.fulfillment(28)
          const rows = stateNow.tasks.filter((task) => Number(task.expectedAt) > 0).slice(0, 20)
          const lines = rows.map((task) => {
            const view = engine.commitmentOf(task)
            return `- ${task.title.slice(0, 28)}：${view.expectedText}（${view.label}）${view.delayCount ? `，改过 ${view.delayCount} 次` : ''}`
          })
          return [
            `近 28 天履约：完成 ${summary.completed} 条，准时率 ${summary.onTimeRate ?? '—'}%，逾期 ${summary.overdue} 条，重承诺 ${summary.lateCount} 次。`,
            ...(lines.length ? lines : ['（还没有任务设置预期完成时间）']),
          ].join('\n')
        }

        const current = asString(exec?.agent?.id)
        const bound = current ? stateNow.tasks.find((task) => task.sessionId === current) : undefined
        const taskId = asString(args.taskId) || asString(bound?.id)
        if (!taskId) return '需要 taskId（先用 cove_tasks 查；当前会话没有绑定飞书任务）。'
        const task = stateNow.tasks.find((item) => item.id === taskId)
        if (!task) return `本地快照里没有这条任务（${taskId}）：先 cove_tasks {refresh:true}。`

        if (action === 'preview') {
          const result = engine.previewTaskEta(taskId, { at: args.at })
          if (!result.ok) return `预览失败：${result.error}`
          return `「${task.title.slice(0, 30)}」预期：${result.preview.text || '（清空）'}${result.preview.cleared ? '' : '（保存后生效）'}`
        }

        const result = await engine.setTaskEta(taskId, {
          at: action === 'clear' ? '' : args.at,
          reason: asString(args.reason),
        })
        if (!result.ok) return `设置失败：${result.error}`
        const view = engine.commitmentOf(task)
        const lines = [
          action === 'clear'
            ? `已清除「${task.title.slice(0, 30)}」的预期完成时间。`
            : `已设预期「${task.title.slice(0, 30)}」：${view.expectedText}（${view.label}）。`,
        ]
        if (view.delayCount) lines.push(`这条任务累计改期 ${view.delayCount} 次（首次承诺 ${view.firstPromiseText || '—'}）。`)
        if (!result.sync?.ok && !result.sync?.skipped) lines.push(`写回飞书失败：${result.sync?.error || '未知原因'}（本地已记下，下一轮同步补发）。`)
        return lines.join('\n')
      },
    ),
  )

  return disposers
}

/* ─────────────────────────── 定时 ─────────────────────────── */
