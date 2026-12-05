#!/bin/bash
# 一键把监控页恢复起来（R566）：两条 SSH 隧道 + 一个静态页服务。
# 用法：./up.sh [host] [monitorPort]   默认 gundam00 / 7802
set -e
HOST="${1:-gundam00}"
PORT="${2:-7802}"
HERE="$(cd "$(dirname "$0")" && pwd)"
PLUGIN="$(cd "$HERE/../.." && pwd)"

# 1) 隧道：运行插件 7799（数据）+ Slowvale 7788（小镇）
for p in 7799 7788; do
  if nc -z 127.0.0.1 "$p" 2>/dev/null; then
    echo "[tunnel] $p 已在，跳过"
  else
    ssh -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -N -L "$p:127.0.0.1:$p" "$HOST" &
    echo "[tunnel] $p -> $HOST:$p"
  fi
done
sleep 2

# 2) 静态页服务（同一个 lib/client.iife.js，接口反代到 7799）
if nc -z 127.0.0.1 "$PORT" 2>/dev/null; then
  echo "[page] $PORT 已在，跳过"
else
  node "$PLUGIN/tools/standalone/server.mjs" http://127.0.0.1:7799 "$PORT" >/tmp/xcity-monitor-page.log 2>&1 &
  sleep 1
  echo "[page] http://127.0.0.1:$PORT/"
fi

echo "监控页：http://127.0.0.1:$PORT/    小镇：http://127.0.0.1:7788/"