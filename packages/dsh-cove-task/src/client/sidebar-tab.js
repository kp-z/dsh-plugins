/**
 * 右侧栏「Cove Task」页签 + 会话跳转桥（历史实现，保持 iframe）。
 *
 * 为什么这里仍然是 iframe：右边栏那张面板是既有的 self-contained 页面（panel.html，1 万多行），
 * 本轮只重写「左侧栏总览」；总览已经改成宿主页面里的 React 组件，不再走 iframe。
 *
 * DSH 原生 sidebar-right 页签 + 会话跳转桥；可选侧栏能力失败不能拖垮宿主。
 */

import { hostIsDark } from './hostTheme.js'

export const TAB_ID = 'cove-task';
export const PANEL_URL = '/dsh-cove-task/panel';
/* 「主页」页签：装的是独立 Cove 页（/tasks），不是 browser 页签 ——
   这里使用同源 iframe。 */
export const PAGE_TAB_ID = 'cove-page';
export const PAGE_URL = '/dsh-cove-task/tasks';
  var sharedStateStore = null;

export function createSidebarHalf({ React, h }) {
  var TAB = "cove-task";
  var PANEL_URL = "/dsh-cove-task/panel";
  /* 右侧栏页签里就是一个铺满的 iframe（面板 HTML 由宿主直出）。 */
  var CSS = [
    ".dfe-wrap{display:flex;flex-direction:column;width:100%;height:100%;min-height:0}",
    ".dfe-frame{flex:1;min-height:0;width:100%;border:0;background:transparent;display:block}"
  ].join("");

   /* ① 「主页」页签：同源 iframe 装独立 Cove 页。 */
  function CovePageFrame() {
    return h("iframe", { className: "dfe-frame", src: PAGE_URL, title: "主页" });
  }

  function installStyles() {
    if (document.getElementById("dsh-cove-task-style")) return;
    var style = document.createElement("style");
    style.id = "dsh-cove-task-style";
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  /* tab 图标：一只朝前的纸飞机（14px 下比云雀更认得出）。 */
  function FeishuIcon() {
    return h("svg", {
      width: 14, height: 14, viewBox: "0 0 16 16", fill: "none",
      stroke: "currentColor", strokeWidth: 1.4,
      strokeLinecap: "round", strokeLinejoin: "round"
    },
      h("path", { d: "M14 2 7 9" }),
      h("path", { d: "M14 2l-4.2 12-2.8-5-5-2.8L14 2z" }));
  }
  /* 明暗判定统一走 hostTheme（读宿主令牌，不猜类名 / color-scheme）：
     两套判法会在「令牌是深色、color-scheme 还是 light」的自定义主题上打架。 */
  function isDark() {
    try { return hostIsDark(); } catch (e) { return false; }
  }

  /* 流程 3：原生 sidebar-right 直接把会话上下文放在 props 上。 */
  function sessionIdOf(props) {
    return props && typeof props.sessionId === "string" ? props.sessionId : "";
  }

  function workspaceContextOf(props) {
    props = props || {};
    var id = typeof props.workspaceId === 'string' ? props.workspaceId : '';
    var path = [props.cwd, props.repoRoot, props.workspacePath].find(function (value) { return typeof value === 'string' && value; }) || '';
    return { workspaceId: id, workspacePath: path };
  }

  // ① 缓存的多个侧栏分别记住已发给自己的上下文，不能共用上一次会话。
  var contextByFrame = new WeakMap();
  var sendContextBySession = new Map();
  /* 页签内容：一个铺满的 iframe。宿主切换主题时把深浅色再推一次。 */
  function FeishuPanel(props) {
    var tabInfo = typeof props.useTabInfo === 'function' ? props.useTabInfo() : null;
    var state = React.useState(0);
    var tick = state[0], setTick = state[1];
    var frameRef = React.useRef(null);
    var currentSessionId = tabInfo && tabInfo.tab && typeof tabInfo.tab.sessionId === 'string' ? tabInfo.tab.sessionId : sessionIdOf(props);
    if (tabInfo && tabInfo.tab) props = Object.assign({}, props, { visible: tabInfo.tab.visible });
    var latestProps = React.useRef(props);
    latestProps.current = props;
    /* 宿主收起页签时只给 visible=false（document 仍是 visible）；
       必须推给面板，否则收起的页签还在每 20s 拉 state、占着 SSE。 */
    var visible = tabInfo && tabInfo.tab ? tabInfo.tab.visible === true : !(props && props.visible === false);
    var visibleRef = React.useRef(visible);
    visibleRef.current = visible;

    React.useEffect(function () {
      var observer = new MutationObserver(function () { setTick(function (n) { return n + 1; }); });
      try {
        observer.observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
      } catch (e) {}
      return function () { observer.disconnect(); };
    }, []);

    /* 面板要知道「当前是哪条会话」，才能提供「绑定到当前会话」。 */
    var sendContext = function (sessionId) {
      var frame = frameRef.current;
      var target = frame && frame.contentWindow;
      if (!target) return;
      var workspace = workspaceContextOf(latestProps.current);
      var snapshot = sharedStateStore && sharedStateStore.getSnapshot();
      /* 流程 3：只推宿主自己的快照；没有匹配快照时只带会话上下文，不伪造空 selection 覆盖面板选中态。 */
      var message = { type: "dsh-cove-task:state", state: snapshot && snapshot.host.sessionId === sessionId ? snapshot : { host: { sessionId: sessionId, workspace: { id: workspace.workspaceId, path: workspace.workspacePath } } } };
      try {
        target.postMessage(message, "*");
        contextByFrame.set(target, { sessionId: sessionId, workspaceId: workspace.workspaceId, workspacePath: workspace.workspacePath });
      } catch (e) {}
    };
    var pushContext = React.useCallback(function () {
      sendContext(currentSessionId);
    }, [currentSessionId]);
    React.useEffect(function () {
      if (currentSessionId) sendContextBySession.set(currentSessionId, sendContext);
      return function () {
        if (currentSessionId && sendContextBySession.get(currentSessionId) === sendContext) sendContextBySession.delete(currentSessionId);
      };
    }, [currentSessionId]);
    React.useEffect(function () {
      if (!sharedStateStore) return undefined
      var publish = function () {
        var snapshot = sharedStateStore.getSnapshot()
        if (snapshot.host.sessionId !== currentSessionId) return
        var frame = frameRef.current
        if (frame && frame.contentWindow) frame.contentWindow.postMessage({ type: "dsh-cove-task:state", state: snapshot }, "*")
      }
      var unsubscribe = sharedStateStore.subscribe(publish)
      publish()
      return unsubscribe
    }, [currentSessionId]);

    var pushVisibility = React.useCallback(function () {
      var frame = frameRef.current;
      if (!frame || !frame.contentWindow) return;
      try {
        frame.contentWindow.postMessage({ type: "dsh-cove-task:visibility", visible: visibleRef.current !== false }, "*");
        if (visibleRef.current !== false) {
          var workspace = workspaceContextOf(latestProps.current);
          if (sharedStateStore) sharedStateStore.update({ host: { sessionId: currentSessionId, workspace: { id: workspace.workspaceId, path: workspace.workspacePath } } });
        }
      } catch (e) {}
    }, []);

    React.useEffect(function () { pushVisibility(); }, [visible, pushVisibility]);

    /* useTabInfo 是这个 session-scoped slot 的响应式 session source。 */
    React.useEffect(function () {
      sendContext(currentSessionId);
      pushVisibility();
    }, [currentSessionId, visible, pushVisibility]);

    React.useEffect(function () {
      var frame = frameRef.current;
      if (!frame) return;
      try {
        frame.contentWindow.postMessage({ type: "dsh-cove-task:theme", dark: isDark() }, "*");
        pushContext();
      } catch (e) {}
    }, [tick, pushContext]);

    return h("iframe", {
      ref: frameRef,
      className: "dfe-frame",
      src: isDark() ? PANEL_URL + "?theme=dark" : PANEL_URL,
      title: "Cove Task",
      onLoad: function () { pushContext(); pushVisibility(); }
    });
  }

  /**
   * 取可选服务。两段必须分开 try：
   * `ctx.xxx` 在没写进 inject 时会抛「cannot get property ... without inject」，
   * 以前的写法一抛就整体 catch 掉了，连 `ctx.get(name)` 都不会再试。
   */
  function serviceOf(ctx, name) {
    if (!ctx) return undefined;
    try { return ctx[name] || (typeof ctx.get === "function" ? ctx.get(name) : undefined); } catch (e) { return undefined; }
  }

  /**
   * 把右侧栏切到「Cove Task」页签。
   *
   * 流程 4：原生 sidebarRight.openTab 负责显示已注册页签。
   */
   function revealCoveTab(ctx) {
    var sidebar = serviceOf(ctx, "sidebarRight");
    if (!sidebar || typeof sidebar.openTab !== "function") return false;
    try {
       sidebar.openTab(TAB);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * 跳会话之前先让宿主把它加载回来。
   *
   * DSH 重启后所有 agent 都关掉了，会话本身还在磁盘上；`uiWorkspace.openSession` 只切视图，
   * 不会加载会话 —— 于是从卡片点进去的会话停在「没开工」，而点侧栏里的会话才会加载。
   * client 半体在浏览器里拿不到宿主的 agents 服务，所以走插件自己的路由。
   * 宿主明确拒绝时回报原因；没有回执时兼容旧宿主。
   */
  function resumeHostSession(sessionId) {
    try {
      if (typeof fetch !== "function") return Promise.resolve(null);
      var base = typeof document !== "undefined" && document.baseURI
        ? document.baseURI
        : (typeof window !== "undefined" && window.location ? String(window.location.href) : "");
      if (!base) return Promise.resolve(null);
      var url = new URL("/dsh-cove-task/api/sessions/resume", base).href;
      return fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: sessionId }),
      }).then(function (response) {
        return response ? response.json() : null;
      }).catch(function () { return null; });
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  /** 读回宿主当前选中的会话；读不到就返回空串（表示「无法核对」）。 */
  function currentSelection(ui) {
    try {
      var snap = ui && ui.selection && typeof ui.selection.getSnapshot === "function"
        ? ui.selection.getSnapshot()
        : null;
      if (snap && typeof snap.sessionId === "string") return snap.sessionId;
    } catch (e) {
      /* 读不到就算了 */
    }
    return "";
  }

  /**
   * 等一帧再核对是否真的切过去了。
   *
   * 两道检查：
   * 1. `uiWorkspace.selection` 能读就比 session id（最准）；
   * 2. 读不到 selection 时退回窗口标题：会话名默认 = 任务名，标题对不上说明切到了别处。
   *    这一步只做「对不上就报告」，不做纠正——宿主侧怎么解析是它的事。
   */
  function verifyOpened(ui, wanted, expectedTitle, reply) {
    var settle = typeof setTimeout === "function" ? setTimeout : null;
    var check = function () {
      var actual = currentSelection(ui);
      if (actual) {
        if (actual === wanted) reply(true, "");
        else reply(false, "宿主实际切到了 " + actual + "，不是 " + wanted);
        return;
      }
      var snippet = String(expectedTitle || "").replace(/\s+/g, "").slice(0, 8);
      var docTitle = "";
      try {
        docTitle = typeof document !== "undefined" && document.title ? String(document.title) : "";
      } catch (e) {
        docTitle = "";
      }
      if (!snippet || !docTitle) {
        reply(true, "");
        return;
      }
      var normalized = docTitle.replace(/\s+/g, "");
      if (normalized.indexOf(snippet) !== -1) reply(true, "");
      else reply(false, "窗口标题是「" + docTitle.slice(0, 28) + "」，和这张卡的任务名对不上");
    };
    if (settle) settle(check, 260);
    else check();
  }

  /* 面板发来的「打开会话」：交给宿主的 uiWorkspace.openSession。 */
  function installSessionBridge(ctx) {
    function postTask(action, body) {
      return fetch("/dsh-cove-task/api/tasks/" + action, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }).then(function (response) { return response.json(); });
    }

    function onMessage(event) {
      try {
        if (event.origin && window.location.origin && event.origin !== window.location.origin) return;
        var data = event.data;
        if (!data) return;
        /* 面板刚加载完可能错过了首帧推送，允许它主动要一次。 */
      if (data.type === "dsh-cove-task:request-state") {
        var sourceFrame = event.source;
        var sourceState = sourceFrame && contextByFrame.get(sourceFrame);
        if (!sourceState) return;
        var sourceSnapshot = sharedStateStore && sharedStateStore.getSnapshot();
        if (sourceFrame && sourceState) sourceFrame.postMessage({
          type: "dsh-cove-task:state",
          state: sourceSnapshot && sourceSnapshot.host.sessionId === sourceState.sessionId
            ? sourceSnapshot
            : { host: { sessionId: sourceState.sessionId, workspace: { id: sourceState.workspaceId, path: sourceState.workspacePath } } }
        }, "*");
        return;
      }
      if (data.type === "dsh-cove-task:state-patch") {
        if (sharedStateStore && data.patch && typeof data.patch === 'object') {
          var sourceState = event.source && contextByFrame.get(event.source);
          if (sourceState && sourceState.sessionId === sharedStateStore.getSnapshot().host.sessionId) sharedStateStore.update(data.patch);
        }
        return;
      }
        /* ① 旧面板里的「Cove 页」按钮：另开一个页签装同一个 React 页（不替换本面板）。 */
        if (data.type === "dsh-cove-task:open-page") {
          var sidebar = serviceOf(ctx, "sidebarRight");
          if (sidebar && typeof sidebar.openTab === "function") {
            try {
               sidebar.openTab(PAGE_TAB_ID);
            } catch (e) {
              /* 宿主不支持就静默：点一下没反应也好过把面板弄崩 */
            }
          }
          return;
        }
        var completing = data.type === "dsh-cove-task:complete-current";
        if (!completing && data.type !== "dsh-cove-task:open-session") return;
        var sessionId = typeof data.sessionId === "string" ? data.sessionId : "";
        var taskId = typeof data.taskId === "string" ? data.taskId : "";
        var filterViewId = typeof data.filterViewId === "string" ? data.filterViewId : "";
        var expectedTitle = typeof data.expectedTitle === "string" ? data.expectedTitle : "";
        if (!sessionId) return;
        /* 回执发给「发消息的那个窗口」，而不是重新 query 一个 iframe：
           面板未必带 dfe-frame 这个 class，重新查会查空，回执就静默丢了——
           面板于是永远等不到结果，用户只看到「没反应」。 */
        var source = event.source;
        function reply(ok, reason) {
          /* 流程 5：先交接选中卡片，再显示目标会话的 Cove Task 页签。 */
          if (ok === true && (taskId || filterViewId)) {
            if (sharedStateStore) {
              var previousState = sharedStateStore.getSnapshot();
              sharedStateStore.update({ host: { sessionId: sessionId, workspace: previousState.host.workspace }, selection: { sessionId: sessionId, taskId: taskId, filterViewId: filterViewId } });
            }
            var sendState = sendContextBySession.get(sessionId);
            if (sendState) sendState(sessionId);
          }
          if (ok === true && data.openCoveSidebar === true) revealCoveTab(ctx);
          // ③ 只有宿主读回了目标会话 ID，才归档原会话。
          if (ok && archiveAfterSwitch && currentSelection(uiBefore) === sessionId) {
            postTask("archive-completed-session", { taskId: data.taskId, sessionId: completedSessionId })
              .then(function (result) {
                if (!result?.ok) reply(false, result?.error || "旧会话未归档");
              }, function () { reply(false, "无法确认旧会话是否已归档"); });
            archiveAfterSwitch = false;
          }
          try {
            var target = source;
            target && target.postMessage(
              { type: "dsh-cove-task:open-session-result", sessionId: sessionId, ok: ok, reason: reason || "" },
              "*",
            );
          } catch (e) {
            /* 回执失败不影响跳转 */
          }
        }
        /* ③ 先恢复再切换；明确失败直接回执，不跳到空白或其他会话。 */
        function resumeAndOpen() {
          resumeHostSession(sessionId).then(function (result) {
            if ((result && result.ok === false) || (archiveAfterSwitch && !result?.ok)) reply(false, result?.error || "加载会话失败");
            else if (!completing || canFollowCompletion()) openNow();
          });
        }
        if (!completing) { resumeAndOpen(); return; }
        var context = source && contextByFrame.get(source);
        if (!context || context.sessionId !== sessionId || typeof data.taskId !== "string" || !data.taskId) return;
        var uiBefore = serviceOf(ctx, "uiWorkspace");
        var before = currentSelection(uiBefore);
        var wasCurrent = !before || before === sessionId;
        var completedSessionId = sessionId;
        var nextSessionId = typeof data.nextSessionId === "string" && data.nextSessionId !== sessionId ? data.nextSessionId : "";
        var archiveAfterSwitch = false;
        function canFollowCompletion() {
          var selected = currentSelection(uiBefore);
          return !selected || selected === completedSessionId;
        }
        // ② 父窗口持有完成请求：源面板随归档卸载也不影响后续导航。
        var receipt = function (result) {
          try { source.postMessage({ ...result, type: "dsh-cove-task:complete-current-result", taskId: data.taskId }, event.origin); } catch (e) {}
        };
        postTask("complete", {
          taskId: data.taskId,
          ...(before === completedSessionId && nextSessionId ? { deferArchiveFor: completedSessionId } : {}),
        }).then(function (result) {
          receipt(result);
          if (!wasCurrent || !result?.ok || result.already || result.sessionId !== completedSessionId) return;
          if (!canFollowCompletion()) return;
          sessionId = nextSessionId;
          if (!sessionId) {
            if (!result.archived) return;
            var sidebar = serviceOf(ctx, "sidebarRight");
             if (sidebar && typeof sidebar.openTab === "function") sidebar.openTab(PAGE_TAB_ID);
            return;
          }
          if (!result.archiveDeferred && !result.archived) return;
          archiveAfterSwitch = result.archiveDeferred === true;
          data = { ...data, openCoveSidebar: true };
          resumeAndOpen();
        }, function () { receipt({ ok: false, error: "无法确认任务是否完成，请刷新核对" }); });

        function openNow() {
        var ui = serviceOf(ctx, "uiWorkspace");
        if (!ui) {
          reply(false, "宿主没有 uiWorkspace 服务");
          return;
        }
        if (typeof ui.openSession !== "function") {
          reply(false, "uiWorkspace 没有 openSession 方法");
          return;
        }
        try {
          ui.openSession(sessionId);
          // ① 面板里的点击明确要求「跳到卡片页」时才展开本页签（快速创建、任务卡、运行气泡）；
          //    其它来源的跳会话不动右侧栏 —— 那是宿主自己的事。
          // ② 快速创建显式要求展开，按目标会话打开；宿主会等会话挂载后显示页签。
          /* ③ 先叫一次（多数情况下会话已经就绪），确认切过去之后 reply 里会再叫一次。 */
           if (data.openCoveSidebar === true) revealCoveTab(ctx);
          /* openSession 是「尽力而为」的：宿主解析不到这条会话时不一定抛错，
             而是把主视图切到它以为对的那条上——表现就是「点了 A 跳到 B」。
             所以这里读回宿主真正的选择，和目标不一致就把真相报回面板，
             别让用户以为按钮没反应。 */
          verifyOpened(ui, sessionId, expectedTitle, reply);
        } catch (error) {
          reply(false, error && error.message ? error.message : String(error));
        }
        }
      } catch (e) {
        /* 跳转失败不该影响面板本身 */
      }
    }
    window.addEventListener("message", onMessage);
    if (ctx.effect) ctx.effect(function () {
      return function () { window.removeEventListener("message", onMessage); };
    });
  }


  return {
    workspaceContextOf,
    setStateStore(store) { sharedStateStore = store; },
    apply(ctx) {
      installStyles();
      installSessionBridge(ctx);
       var tabs = serviceOf(ctx, "sidebarRightTabs");
       var slots = serviceOf(ctx, "slots");
       if (!tabs || !slots || typeof tabs.register !== "function" || typeof slots.inject !== "function") return;
       var disposers = [];
       disposers.push(tabs.register({ id: TAB_ID, kind: TAB_ID, keepMounted: true, title: function () { return "Cove Task"; }, guide: [{ order: 72, title: function () { return "Cove Task"; }, icon: FeishuIcon }] }));
       disposers.push(tabs.register({ id: PAGE_TAB_ID, kind: PAGE_TAB_ID, title: function () { return "主页"; }, guide: [{ order: 73, title: function () { return "主页"; }, icon: FeishuIcon }] }));
       disposers.push(slots.inject("sidebar.right.pane.tab", function () { return slots.register({ name: "sidebar.right.pane.tab", key: TAB_ID }, FeishuPanel); }));
       disposers.push(slots.inject("sidebar.right.pane.tab", function () { return slots.register({ name: "sidebar.right.pane.tab", key: PAGE_TAB_ID }, CovePageFrame); }));
       if (ctx.effect) ctx.effect(function () { return function () { disposers.forEach(function (dispose) { if (typeof dispose === "function") dispose(); }); }; });
    }
  };
}
