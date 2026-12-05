#!/bin/bash
# R583：云端一键启停 —— 只在测试时启动世界，验完立刻停，避免白花 token。
# 用法：tools/cloud-start.sh [host]   （默认 gundam00）
set -euo pipefail
HOST="${1:-gundam00}"
BASE="http://127.0.0.1:7799/agent-world/api"

echo "[cloud-start] 启动云端服务进程（不动世界）"
ssh -o BatchMode=yes "$HOST" '/mnt/data/xcity-cloud/start.sh >/dev/null 2>&1 || true'
sleep 2
echo "[cloud-start] 启动世界推进"
curl -sS -m 10 -X POST "$BASE/lifecycle" -H 'content-type: application/json' -d '{"action":"start"}'
echo
curl -sS -m 10 "$BASE/health" | head -c 300
echo