#!/bin/bash
# R583：停世界（token 归零）。部署前后也都该先停。
set -euo pipefail
HOST="${1:-gundam00}"
BASE="http://127.0.0.1:7799/agent-world/api"

echo "[cloud-stop] 停止世界推进"
curl -sS -m 10 -X POST "$BASE/lifecycle" -H 'content-type: application/json' -d '{"action":"stop"}'
echo
curl -sS -m 10 "$BASE/health" | head -c 300
echo