/**
 * 总览页的数据面（唯一网络出口）。
 *
 * 只碰插件自己挂载点下的接口：
 *   GET  /dsh-cove-task/api/overview            瘦快照（任务 + 关系摘要 + 目录 + 工作区 + 统计 + revision）
 *   GET  /dsh-cove-task/api/overview/revision   只有 revision，用来「变了才刷」
 *   POST /dsh-cove-task/api/workspace-groups    自定义目录（写操作）
 *   GET  /dsh-cove-task/api/overview/organize   某范围最近一批「一键整理」建议
 *   POST /dsh-cove-task/api/overview/organize   跑一次整理（**零副作用**：只出建议）
 *   POST /dsh-cove-task/api/overview/organize/accept|reject|undo  逐条接受 / 拒绝 / 撤销已接受
 *   POST /dsh-cove-task/api/overview/relations  手动连边 / 断开（{ taskId, otherId, kind, action }）
 *
 * `fetchImpl` 可注入，组件层因此可以在测试里跑而不碰网络。
 */

import { notifySharedChange } from './changeSync.js';

const BASE = '/dsh-cove-task';

export function createApi({ fetchImpl } = {}) {
  const doFetch = fetchImpl || (typeof fetch === 'function' ? (input, init) => fetch(input, init) : null);

  async function request(path, init, requestBody) {
    if (!doFetch) throw new Error('当前环境没有 fetch');
    const response = await doFetch(BASE + path, init);
    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }
    if (!response.ok || !data || data.ok === false) {
      const message = (data && data.error) || `请求失败：${response.status}`;
      throw new Error(message);
    }
    // ① Only acknowledge committed HTTP writes; the shared module distinguishes preview actions.
    if (init.method === 'POST') notifySharedChange(path, data, requestBody);
    return data;
  }

  const post = (path, body) => request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body || {}),
  }, body);

  return {
    /**
     * 切换任务来源：'feishu' ⇄ 'local'。
     * 切到飞书会顺带体检/同步（后台），切到本地只改设置 + 备份状态。
     */
    setTaskMode(mode) {
      return post('/api/task-mode', { mode: String(mode || '') });
    },
    /** 本地模式新建任务（无会话）：{ title, description?, priority?, workspaceId? }。 */
    createTask(body) {
      return post('/api/tasks/create', body || {});
    },
    /** 删除本地任务。 */
    deleteTask(taskId) {
      return post('/api/tasks/delete', { taskId: String(taskId || '') });
    },
    /** 把本地任务链接到飞书：成功后本地 id 换成飞书 guid（关系/绑定/排期一起搬）。 */
    linkTaskToFeishu(taskId) {
      return post('/api/tasks/link-feishu', { taskId: String(taskId || '') });
    },
    /** 瘦快照：任务 + 关系摘要 + 目录 + 工作区 + 统计 + revision。 */
    overview() {
      return request('/api/overview', { headers: { accept: 'application/json' } });
    },
    /** 标记会话已查看：把未读水位抬到这一轮（打开会话后调用，右上角小绿点随之消失）。 */
    markSessionSeen(sessionId, turn) {
      return post('/api/sessions/seen', { sessionId: String(sessionId || ''), turn: Number(turn) || 0 });
    },
    /** 这条会话当前绑定的任务（没有就 task:null）；新会话的任务创建条用它决定是否占位。 */
    sessionTask(sessionId) {
      const id = encodeURIComponent(String(sessionId || ''));
      return request(`/api/sessions/task?sessionId=${id}`, { headers: { accept: 'application/json' } });
    },
    /**
     * 勾选/取消「发送后自动建任务」；title 为空 = 发消息时自动命名。
     * taskId 非空 = 绑一条已有任务（发第一条消息时走 linkTask），此时 title/priority/emoji 不适用。
     */
    setTaskCreateIntent(sessionId, enabled, title, priority, emoji, taskId) {
      return post('/api/sessions/task-intent', {
        sessionId,
        enabled: enabled === true,
        title: title || '',
        priority: priority || '',
        emoji: emoji || '',
        taskId: taskId || '',
      });
    },
    /** 只有 revision（字符串，当不透明值比较即可），用于「变了才刷」。 */
    async revision() {
      const data = await request('/api/overview/revision', { headers: { accept: 'application/json' } });
      return data.revision;
    },
    /**
     * 手动连边 / 断开。body = { taskId, otherId, kind:'depends_on'|'derived_from'|'temporal', action:'add'|'remove' }。
     * 远端同步失败时宿主会回退成本地写入，并在 `warning` 里说明。
     */
    relationWrite(body) {
      return post('/api/overview/relations', body);
    },
    /** 显式确认后补 O/KR（不要从建议流程自动调用）：只补空字段，不覆盖手工值。 */
    okrAuto(taskIds) {
      return post('/api/overview/okr/auto', { taskIds: Array.isArray(taskIds) ? taskIds : [] });
    },
    /** Plan 拖拽改状态：done / suspended / todo / in-progress（后两者仅挂起恢复）。 */
    taskStatus(taskId, status) {
      return post('/api/tasks/status', { taskId: String(taskId || ''), status: String(status || '') });
    },
    taskPriority(taskId, value) {
      return post('/api/tasks/priority', { taskId: String(taskId || ''), value: String(value || '') });
    },
    taskStartTime(taskId, at) {
      return post('/api/tasks/start-time', { taskId: String(taskId || ''), at: Number(at) || 0 });
    },
    /** 预期完成只收确定时刻（wall clock 'YYYY-MM-DDTHH:mm' 或 epoch）；不传人话。 */
    taskEta(taskId, at, action) {
      return post('/api/tasks/eta', { taskId: String(taskId || ''), at: String(at == null ? '' : at), action: String(action || 'set') });
    },
    taskSchedule(taskId, when, action) {
      return post('/api/tasks/schedule', { taskId: String(taskId || ''), when: String(when || ''), action: String(action || 'set'), writeBack: true });
    },
    workspaceBind(taskId, workspaceId) {
      return post('/api/workspaces/bind', { taskId: String(taskId || ''), workspaceId: String(workspaceId || '') });
    },
    okrApply(items) {
      return post('/api/overview/okr/apply', { items: Array.isArray(items) ? items : [] });
    },
    okrCreate(body) {
      return post('/api/overview/okr/create', body || {});
    },
    okrUpdate(body) {
      return post('/api/overview/okr/update', body || {});
    },
    /** 自定义目录：写操作。body 即 { action, ... }。 */
    groupAction(body) {
      return post('/api/workspace-groups', body);
    },
    /**
     * 一键整理。scopeKind/scopeId 省略表示「全部任务」。
     * 返回 { batch, dropped, complete, candidates }：**只出建议**，不会写关系。
     */
    organize(scope, hint, mode) {
      /* hint：建议栏底部对话框里这一轮的补充要求（「KR 写得更可验收」这种）；
         mode：这一轮关注什么（all / relation / okr），服务端翻成一句要求。
         都只作用于这一组 / 这一次会话，不改变默认口径。 */
      const text = typeof hint === 'string' ? hint.trim() : '';
      const focus = typeof mode === 'string' && mode ? mode : 'all';
      return post('/api/overview/organize', {
        scope: scope || { kind: 'all', id: '' },
        mode: focus,
        ...(text ? { hint: text } : {}),
      });
    },
    /** 某范围最近一批建议（面板重开时取回；没有就是 batch:null）。 */
    async organizeView(scope) {
      const s = scope || { kind: 'all', id: '' };
      const query = `?kind=${encodeURIComponent(s.kind || 'all')}&id=${encodeURIComponent(s.id || '')}`;
      const data = await request(`/api/overview/organize${query}`, { headers: { accept: 'application/json' } });
      /* { batch, batches }：batches 是同一范围的历史组（新→旧），抽屉按组懒加载。 */
      return { batch: data.batch || null, batches: Array.isArray(data.batches) ? data.batches : [] };
    },
    /** 接受若干条建议（itemIds 省略/空 = 全部待处理）。writeBack=false 只写本地关系。 */
    organizeAccept(batchId, itemIds, options) {
      const o = options || {};
      return post('/api/overview/organize/accept', { batchId, itemIds: itemIds || [], writeBack: o.writeBack !== false });
    },
    /** 拒绝若干条建议（只改建议单状态）。 */
    organizeReject(batchId, itemIds) {
      return post('/api/overview/organize/reject', { batchId, itemIds: itemIds || [] });
    },
    /**
     * 撤销**已接受**的建议：把那条边从关系里拿掉（itemIds 省略 = 撤销本批全部已接受）。
     * 接受必须可回退——写错一条 depends_on 会让后继永远开不了工。
     */
    organizeUndo(batchId, itemIds) {
      return post('/api/overview/organize/undo', { batchId, itemIds: itemIds || [] });
    },
    /**
     * 设置某个项目的图标（纯本地展示配置）。
     * @param {string} workspaceKey 快照里 workspaces[].key
     * @param {string} icon 内置图标 id；空串 = 清除
     */
    setWorkspaceLogo(workspaceKey, icon) {
      return post('/api/workspace-logos', { workspaceKey, icon: icon || '' });
    },
    /**
     * 历史指标（洞察页要「更全面」时用）：宿主已有的 /api/insight/stats。
     * 返回 { stats: { series, distribution, board, fulfillment, quality, delayBuckets, datasets, ... } }。
     * 旧宿主没有这条路由 → 抛错，调用方自己降级（不要把整页打崩）。
     */
    /**
     * 「系统健康」卡：同步 / 授权 / CLI。
     * 旧宿主没有这条路由 → 抛错；调用方降级成「读取中」而不是打崩整页。
     */
    health() {
      return request('/api/health', { headers: { accept: 'application/json' } });
    },
    /** 上次的诊断结果（含 local 统计）。只读，不触发模型。 */
    insight() {
      return request('/api/insight', { headers: { accept: 'application/json' } });
    },
    /** 触发一次诊断：默认后台跑，立刻返回；结果用 insightAi 轮询。 */
    insightDiagnose(options) {
      const o = options || {};
      return post('/api/insight/diagnose', {
        force: o.force === true,
        ...(o.prompt ? { prompt: String(o.prompt) } : {}),
        ...(o.mode ? { mode: String(o.mode) } : {}),
        ...(o.buttonId ? { buttonId: String(o.buttonId) } : {}),
      });
    },
    saveInsightSettings(patch) {
      return post('/api/settings', patch);
    },
    /** 切到某条 Cove 会话（洞察生成就是一条会话）。 */
    openSession(sessionId, title) {
      return post('/api/open-session', { sessionId: String(sessionId || ''), title: String(title || '') });
    },
    /** 把一段结论写进某条任务的飞书评论（用户确认后才调）。 */
    insightExport(taskId, text) {
      return post('/api/insight/export', { taskId: String(taskId || ''), text: String(text || '') });
    },
    /** 后台诊断任务的状态：{ running, error, data, jobId }。 */
    insightAi() {
      return request('/api/insight/ai', { headers: { accept: 'application/json' } });
    },
    insightStats(days) {
      const span = Number(days) > 0 ? Math.min(365, Math.floor(Number(days))) : 14;
      return request(`/api/insight/stats?days=${span}`, { headers: { accept: 'application/json' } });
    },
  };
}
