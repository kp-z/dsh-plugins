/**
 * 右侧栏「Cove Task」页签 + 会话跳转桥（历史实现，保持 iframe）。
 *
 * 为什么这里仍然是 iframe：右边栏那张面板是既有的 self-contained 页面（panel.html，1 万多行），
 * 本轮只重写「左侧栏总览」；总览已经改成宿主页面里的 React 组件，不再走 iframe。
 *
 * 三条防御（都是踩过的坑）：
 *   1. 不在 inject 里死等 betterSidebar——它可能晚于本插件激活，自己轮询（约 10 秒后放弃）；
 *   2. 取服务必须 try/catch：cordis 访问未声明的服务会直接抛；
 *   3. 任何可选能力失败都不许拖垮宿主。
 */

import { hostIsDark } from './hostTheme.js'

export const TAB_ID = 'cove-task';
export const PANEL_URL = '/dsh-cove-task/panel';
/* 「主页」页签：装的是独立 Cove 页（/tasks），不是 browser 页签 ——
   browser 页签受 betterSidebar 的「loopback 白名单」限制（默认全拦），这一页是同源 iframe。 */
export const PAGE_TAB_ID = 'cove-page';
export const PAGE_URL = '/dsh-cove-task/tasks';

export function createSidebarHalf({ React, h }) {
  var TAB = "cove-task";
  var PANEL_URL = "/dsh-cove-task/panel";
  /* 右侧栏页签里就是一个铺满的 iframe（面板 HTML 由宿主直出）。 */
  var CSS = [
    ".dfe-wrap{display:flex;flex-direction:column;width:100%;height:100%;min-height:0}",
    ".dfe-frame{flex:1;min-height:0;width:100%;border:0;background:transparent;display:block}"
  ].join("");

  /* ① 「主页」页签：同源 iframe 装独立 Cove 页，不走 browser 页签（绕开 loopback 白名单）。 */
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

  /**
   * 当前会话 id 藏在哪，取决于右侧栏实现：
   *   - 官方 sidebar-right：props.sessionId
   *   - better-sidebar：props.scope.sessionId（TabContent 把 {ctx,store,scope,tab,...} 传进来）
   * 两处都读，拿不到就是空字符串（面板会显示「未识别当前会话」）。
   */
  function sessionIdOf(props) {
    if (!props) return "";
    var candidates = [
      props.sessionId,
      props.scope && props.scope.sessionId,
      props.tab && props.tab.sessionId,
      props.tab && props.tab.scope && props.tab.scope.sessionId
    ];
    for (var i = 0; i < candidates.length; i++) {
      if (typeof candidates[i] === "string" && candidates[i]) return candidates[i];
    }
    return "";
  }

  function workspaceContextOf(props) {
    props = props || {};
    var scope = props.scope || {};
    var id = typeof scope.workspaceId === 'string' ? scope.workspaceId : typeof props.workspaceId === 'string' ? props.workspaceId : '';
    var path = [scope.cwd, scope.repoRoot, scope.workspacePath, props.path, props.workspacePath].find(function (value) { return typeof value === 'string' && value; }) || '';
    return { workspaceId: id, workspacePath: path };
  }

  // ① 缓存的多个侧栏分别记住已发给自己的上下文，不能共用上一次会话。
  var contextByFrame = new WeakMap();
  /* 页签内容：一个铺满的 iframe。宿主切换主题时把深浅色再推一次。 */
  function FeishuPanel(props) {
    var state = React.useState(0);
    var tick = state[0], setTick = state[1];
    var frameRef = React.useRef(null);
    var currentSessionId = sessionIdOf(props);
    /* 宿主收起页签时只给 visible=false（document 仍是 visible）；
       必须推给面板，否则收起的页签还在每 20s 拉 state、占着 SSE。 */
    var visible = !(props && props.visible === false);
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
      var message = { type: "dsh-cove-task:context", sessionId: sessionId, workspaceId: workspace.workspaceId, workspacePath: workspace.workspacePath };
      try {
        target.postMessage(message, "*");
        contextByFrame.set(target, message);
      } catch (e) {}
    };
    var pushContext = React.useCallback(function () {
      sendContext(currentSessionId);
    }, [currentSessionId]);

    var pushVisibility = React.useCallback(function () {
      var frame = frameRef.current;
      if (!frame || !frame.contentWindow) return;
      try {
        frame.contentWindow.postMessage({ type: "dsh-cove-task:visibility", visible: visibleRef.current !== false }, "*");
      } catch (e) {}
    }, []);

    React.useEffect(function () { pushVisibility(); }, [visible, pushVisibility]);

    /* 兜底：切换会话时右侧栏不一定换 props（不同实现有缓存/复用），
       这里每秒对一次「props 里的会话 id」，变了就补推；窗口重新获得焦点时也补一次。
       代价是一次字符串比较，换来的是一整类「切了会话卡片还停在旧任务」的 bug 不再出现。 */
    var latestProps = React.useRef(props);
    latestProps.current = props;
    React.useEffect(function () {
      var sync = function () {
        var next = sessionIdOf(latestProps.current);
        var workspace = workspaceContextOf(latestProps.current);
        var frame = frameRef.current;
        var previous = frame && frame.contentWindow && contextByFrame.get(frame.contentWindow);
        if (previous && next === previous.sessionId && workspace.workspaceId === previous.workspaceId && workspace.workspacePath === previous.workspacePath) return;
        sendContext(next);
      };
      var timer = setInterval(sync, 1000);
      window.addEventListener("focus", sync);
      document.addEventListener("visibilitychange", sync);
      return function () {
        clearInterval(timer);
        window.removeEventListener("focus", sync);
        document.removeEventListener("visibilitychange", sync);
      };
    }, []);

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
  function safeService(ctx, name) {
    if (!ctx) return undefined;
    try {
      if (ctx[name]) return ctx[name];
    } catch (e) {
      /* 没有 inject 权限，走下面的 ctx.get */
    }
    try {
      return typeof ctx.get === "function" ? ctx.get(name) : undefined;
    } catch (e) {
      return undefined;
    }
  }

  /* betterSidebar 可能比本插件晚激活：轮询等到服务出现再注册，约 10 秒后放弃。 */
  /* betterSidebar 可能晚于本插件激活：轮询等它出现（约 10 秒放弃）。
     定时器挂在 ctx.effect 上，插件卸载/禁用时立刻停，不留幽灵轮询。 */
  function waitForSidebar(ctx, done) {
    var tries = 0;
    var timer = 0;
    function attempt() {
      var service = safeService(ctx, "betterSidebar");
      if (service && service.registerTab) { done(service); return; }
      if (++tries >= 40) return;
      timer = setTimeout(attempt, 250);
    }
    attempt();
    if (ctx && ctx.effect) ctx.effect(function () { return function () { if (timer) clearTimeout(timer); }; });
  }

  /**
   * 把右侧栏切到「Cove Task」页签。
   *
   * 带 sessionId 时 betterSidebar 会把页签**挂到那条会话**上；如果它还不是当前会话，
   * 页签只是登记、不会显示出来 —— 所以调用方要在会话真的切过去之后再叫一次。
   * 没有 betterSidebar（官方右侧栏）时安静返回 false。
   */
  function revealCoveTab(ctx, sessionId) {
    var sidebar = safeService(ctx, "betterSidebar");
    if (!sidebar || typeof sidebar.openTab !== "function") return false;
    try {
      sidebar.openTab(
        { type: TAB, id: TAB, title: "Cove Task", reveal: true },
        sessionId ? { sessionId: sessionId } : undefined,
      );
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
        if (data.type === "dsh-cove-task:request-context") {
          var message = event.source && contextByFrame.get(event.source);
          if (message) event.source.postMessage(message, "*");
          return;
        }
        /* ① 旧面板里的「Cove 页」按钮：另开一个页签装同一个 React 页（不替换本面板）。 */
        if (data.type === "dsh-cove-task:open-page") {
          var sidebar = safeService(ctx, "betterSidebar");
          if (sidebar && typeof sidebar.openTab === "function") {
            try {
              sidebar.openTab({ type: PAGE_TAB_ID, id: "cove-page", title: "主页" });
            } catch (e) {
              /* 宿主不支持就静默：点一下没反应也好过把面板弄崩 */
            }
          }
          return;
        }
        var completing = data.type === "dsh-cove-task:complete-current";
        if (!completing && data.type !== "dsh-cove-task:open-session") return;
        var sessionId = typeof data.sessionId === "string" ? data.sessionId : "";
        var expectedTitle = typeof data.expectedTitle === "string" ? data.expectedTitle : "";
        if (!sessionId) return;
        /* 回执发给「发消息的那个窗口」，而不是重新 query 一个 iframe：
           面板未必带 dfe-frame 这个 class，重新查会查空，回执就静默丢了——
           面板于是永远等不到结果，用户只看到「没反应」。 */
        var source = event.source;
        function reply(ok, reason) {
          /* 切过去了再亮一次页签：新会话刚建好时 betterSidebar 只把 Cove Task 登记到那条会话上，
             不会显示；等宿主真的切过去才 reveal，右侧栏才会停在这一页
             （用户口径 2026-12-05：新建任务 → 打开新会话 → 右侧栏自动停在 Cove Task）。 */
          if (ok === true && data.openCoveSidebar === true) revealCoveTab(ctx, sessionId);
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
            if (!target) {
              var frame = typeof document !== "undefined" && document.querySelector
                ? document.querySelector("iframe.dfe-frame")
                : null;
              target = frame && frame.contentWindow;
            }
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
        var uiBefore = safeService(ctx, "uiWorkspace");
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
            var sidebar = safeService(ctx, "betterSidebar");
            if (sidebar && typeof sidebar.openTab === "function") sidebar.openTab({ type: PAGE_TAB_ID, id: "cove-page", title: "主页" });
            return;
          }
          if (!result.archiveDeferred && !result.archived) return;
          archiveAfterSwitch = result.archiveDeferred === true;
          data = { ...data, openCoveSidebar: true };
          resumeAndOpen();
        }, function () { receipt({ ok: false, error: "无法确认任务是否完成，请刷新核对" }); });

        function openNow() {
        var ui = safeService(ctx, "uiWorkspace");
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
          if (data.openCoveSidebar === true) revealCoveTab(ctx, sessionId);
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
    apply(ctx) {
      installStyles();
      installSessionBridge(ctx);
      waitForSidebar(ctx, function (betterSidebar) {
        try {
          var disposeTab = betterSidebar.registerTab({
            id: TAB_ID,
            title: function () { return "Cove Task"; },
            icon: FeishuIcon,
            order: 72,
            single: true,
            component: FeishuPanel
          });
          if (ctx.effect) ctx.effect(function () { return disposeTab; });
          /* ① 「在侧边栏打开」：**另开**一个页签（不替换原来的 Cove Task 面板），可多开。 */
          var disposePage = betterSidebar.registerTab({
            id: PAGE_TAB_ID,
            title: function () { return "主页"; },
            icon: FeishuIcon,
            order: 73,
            single: false,
            component: CovePageFrame
          });
          if (ctx.effect) ctx.effect(function () { return disposePage; });
        } catch (e) {
          /* 注册失败静默：本插件还有总览入口，不能因此炸掉宿主 */
        }
      });
    }
  };
}
