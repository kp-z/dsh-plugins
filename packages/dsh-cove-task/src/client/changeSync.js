// ① 只同步会影响共享数据的成功写入；读、预览和切会话不发通知。
const CHANGE_KEY = 'dsh-cove-task:shared-change';
const SHARED_WRITE = new RegExp(String.raw`^/api/(?:settings|task-mode|sync|cli/install|backend/switch|workspace-groups|workspace-logos|workspaces/(?:bind|reconcile|register)|tasks/(?!suggest-title$)[\w-]+|sessions/(?:promote|sync|orphans/archive)|comments/action|docs/watch|plan/commit|delay/attribute|insight/(?:diagnose|export)|overview/(?:relations|okr/(?:auto|apply|create|update)|organize(?:/(?:accept|reject|undo))?))$`);

export function notifySharedChange(path, data, body) {
  if (!SHARED_WRITE.test(path) || !data || data.ok === false || body?.action === 'preview' || typeof window === 'undefined') return;
  // ② 同页 React 和同源侧栏/独立页都只收到路径，不传快照或表单内容。
  try { window.localStorage.setItem(CHANGE_KEY, JSON.stringify({ path, nonce: Math.random() })); } catch { /* 存储不可用时沿用重读兜底。 */ }
  window.dispatchEvent(new window.CustomEvent(CHANGE_KEY, { detail: path }));
}

export function subscribeSharedChanges(onChange, { sameWindow = true } = {}) {
  if (typeof window === 'undefined') return () => {};
  const receive = (path) => { if (typeof path === 'string' && SHARED_WRITE.test(path)) onChange(path); };
  const local = (event) => receive(event.detail);
  const remote = (event) => {
    if (event.key !== CHANGE_KEY || !event.newValue) return;
    let path;
    try { path = JSON.parse(event.newValue)?.path; } catch { return; }
    receive(path);
  };
  if (sameWindow) window.addEventListener(CHANGE_KEY, local);
  window.addEventListener('storage', remote);
  return () => {
    if (sameWindow) window.removeEventListener(CHANGE_KEY, local);
    window.removeEventListener('storage', remote);
  };
}
