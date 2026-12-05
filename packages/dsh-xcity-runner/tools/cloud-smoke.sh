#!/bin/bash
# R583：只读冒烟——三端点 + 世界一句话摘要，不启动世界、不花 token。
set -euo pipefail
BASE="http://127.0.0.1:7799/agent-world/api"

for path in tasks health "usage?hours=24"; do
  code=$(curl -sS -m 15 -o /tmp/xcity-smoke.json -w "%{http_code}" "$BASE/$path")
  printf "%-20s %s %sB\n" "$path" "$code" "$(wc -c < /tmp/xcity-smoke.json | tr -d " ")"
done

node -e '
  const fs = require("fs")
  const h = JSON.parse(fs.readFileSync("/tmp/xcity-smoke.json", "utf8"))
  const roles = (h.roles || []).map((r) => r.name + ":" + r.total).join(" ")
  console.log("world tick:", h.window ? "usage ok" : "-")
  if (roles) console.log("usage:", roles, "| total:", h.total && h.total.total, "| unmapped:", h.unmappedCount)
' || true