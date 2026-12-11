#!/bin/bash
# R633：本地到云端的 SSH 隧道（7799 runner / 7788 游戏站点）。
#
# 为什么单独一个脚本：这条隧道反复断（"Can't assign requested address" 之后连接就废了），
# 断了之后监控面板显示 target-unreachable、冒烟全 000。以前每次都靠手敲一串 -L，
# 容易漏端口，也不好确认是不是已经在跑。
#
# 用法：
#   tools/cloud-tunnel.sh status   看隧道在不在（默认）
#   tools/cloud-tunnel.sh up       后台起一条，已通就什么都不做
#   tools/cloud-tunnel.sh down     关掉本脚本起的隧道
#   tools/cloud-tunnel.sh watch    前台守着重连（断了 5 秒内自己起回来）
set -euo pipefail
HOST="${1:-}"
# R699 参数：第一个参数也可以是动作（cloud-tunnel.sh ensure 与 gundam00 ensure 都行）。
case "${1:-}" in
  status|up|down|watch|ensure) ACTION="$1"; HOST="" ;;
  *) ACTION="${2:-status}" ;;
esac
PORT_RUNNER=7799
PORT_GAME=7788
BASE="http://127.0.0.1:$PORT_RUNNER/agent-world/api/health"
PIDFILE="${TMPDIR:-/tmp}/xcity-tunnel.pid"

probe() { curl -s -m 4 -o /dev/null -w "%{http_code}" "$BASE" 2>/dev/null || true; }

case "$ACTION" in
  up)
    if [ "$(probe)" = "200" ]; then echo "[tunnel] 已经通了（$BASE → 200）"; exit 0; fi
    ssh -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
      -N -L "$PORT_RUNNER:127.0.0.1:$PORT_RUNNER" -L "$PORT_GAME:127.0.0.1:$PORT_GAME" "${HOST:-gundam00}" &
    echo $! > "$PIDFILE"
    for _ in 1 2 3 4 5 6 7 8; do
      sleep 1
      if [ "$(probe)" = "200" ]; then echo "[tunnel] 已启动（pid $(cat "$PIDFILE")）"; exit 0; fi
    done
    echo "[tunnel] 起不来：8 秒内没拿到 200" >&2
    exit 1
    ;;
  ensure)
    # R699：一条命令保证“隧道在跑、守护在跑”。DSH 每次重启都会带走守护进程，
    # 以前每次都要人肉发现并手敲；ensure 幂等，可以每轮开头无脑调一次。
    if [ "$(probe)" = "200" ] && pgrep -f "cloud-tunnel.sh .* watch" >/dev/null 2>&1; then
      echo "[tunnel] 已就绪（隧道 200 + 守护在跑）"; exit 0
    fi
    pkill -f "cloud-tunnel.sh .* watch" 2>/dev/null || true
    nohup bash "$0" "${HOST:-gundam00}" watch >> "${TMPDIR:-/tmp}/xcity-tunnel-watch.log" 2>&1 < /dev/null &
    for _ in $(seq 1 15); do
      sleep 1
      if [ "$(probe)" = "200" ]; then echo "[tunnel] 已就绪（守护已拉起）"; exit 0; fi
    done
    echo "[tunnel] ensure 失败：15 秒内没拿到 200" >&2
    exit 1
    ;;
  watch)
    # R676：自动重连。这条隧道断过十几次（每断一次，监控页和游戏页就全打不开，
    # 还得人肉发现）。watch 就是"断了就 5 秒后重起"，前台跑，Ctrl-C 结束。
    trap 'kill 0 2>/dev/null || true' INT TERM
    echo "[tunnel] watch 模式：断了自动重连（Ctrl-C 结束）"
    while true; do
      if [ "$(probe)" = "200" ]; then sleep 5; continue; fi
      echo "[tunnel] $(date +%H:%M:%S) 隧道不通，重连中…"
      ssh -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 \
        -o ServerAliveCountMax=3 -N \
        -L "$PORT_RUNNER:127.0.0.1:$PORT_RUNNER" -L "$PORT_GAME:127.0.0.1:$PORT_GAME" \
        "${HOST:-gundam00}" &
      CHILD=$!
      for _ in $(seq 1 10); do
        sleep 1
        # 变量名后面紧跟全角括号时必须用 ${}：某些 locale 下 bash 会把那个字节吃进变量名，
        # 于是 set -u 直接报 "CHILD?: unbound variable" 把守护进程干掉（实测发生过）。
        if [ "$(probe)" = "200" ]; then echo "[tunnel] $(date +%H:%M:%S) 已恢复（pid ${CHILD}）"; break; fi
      done
      wait "$CHILD" 2>/dev/null || true
      sleep 5
    done
    ;;
  down)
    if [ -f "$PIDFILE" ]; then kill "$(cat "$PIDFILE")" 2>/dev/null || true; rm -f "$PIDFILE"; echo "[tunnel] 已关闭"; else echo "[tunnel] 没有 pid 文件"; fi
    ;;
  status)
    code="$(probe)"
    echo "[tunnel] $BASE → ${code:-000}"
    [ "$code" = "200" ] || exit 1
    ;;
  *) echo "用法：$0 [host] {status|up|down|watch}" >&2; exit 2 ;;
esac
