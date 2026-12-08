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
set -euo pipefail
HOST="${1:-}"
ACTION="${2:-status}"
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
  down)
    if [ -f "$PIDFILE" ]; then kill "$(cat "$PIDFILE")" 2>/dev/null || true; rm -f "$PIDFILE"; echo "[tunnel] 已关闭"; else echo "[tunnel] 没有 pid 文件"; fi
    ;;
  status)
    code="$(probe)"
    echo "[tunnel] $BASE → ${code:-000}"
    [ "$code" = "200" ] || exit 1
    ;;
  *) echo "用法：$0 [host] {status|up|down}" >&2; exit 2 ;;
esac
