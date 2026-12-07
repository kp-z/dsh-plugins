#!/bin/bash
# R583：只读冒烟——三端点 + 世界一句话摘要，不启动世界、不花 token。
# R619：加入派单体检（/api/dispatch）与地图数据检查。
#   这两块都出过"看起来正常、其实整块没数据"的事故：
#   - 会话没载入 → 工单永远 ready 没人接；
#   - 缺 full_name / id → 地图六个点全是"某处"、全城 0 人。
#   它们不花 token，所以每次部署后都该跑一遍。
set -euo pipefail
BASE="http://127.0.0.1:7799/agent-world/api"

for path in tasks health "usage?hours=24" dispatch; do
  code=$(curl -sS -m 15 -o /tmp/xcity-smoke.json -w "%{http_code}" "$BASE/$path")
  printf "%-20s %s %sB\n" "$path" "$code" "$(wc -c < /tmp/xcity-smoke.json | tr -d " ")"
  cp /tmp/xcity-smoke.json "/tmp/xcity-smoke-$(echo "$path" | tr '/?=&' '_____').json"
done

node -e '
  const fs = require("fs");
  const read = (name) => {
    try { return JSON.parse(fs.readFileSync("/tmp/xcity-smoke-" + name + ".json", "utf8")) } catch { return null }
  };
  const usage = read("usage_hours_24");
  if (usage) {
    const roles = (usage.roles || []).map((r) => r.name + ":" + r.total).join(" ");
    console.log("usage:", roles || "-", "| total:", usage.total && usage.total.total, "| unmapped:", usage.unmappedCount);
  }
  const health = read("health");
  const running = health ? health.running === true : null;
  const dispatch = read("dispatch");
  if (dispatch && running === false) {
    // 世界停着时"没人有资格"是正常的（会话不会被载入），不该当成故障喊出来。
    console.log("dispatch: world stopped（跳过资格检查）");
  } else if (dispatch) {
    const rows = dispatch.sessions || [];
    const eligible = rows.filter((r) => r.eligible).length;
    const canWrite = rows.filter((r) => r.canWrite).length;
    console.log("dispatch: bound", rows.length, "| eligible", eligible, "| canWrite", canWrite);
    if (dispatch.scheduler) console.log("scheduler:", JSON.stringify(dispatch.scheduler));
    // 有资格但没人能写文件 = 工单一定会 undelivered，提前喊出来。
    if (eligible > 0 && canWrite === 0) console.log("WARN: 没有会话能写文件（工单会以 undelivered 收场）");
  }
' || true

# 地图数据（站点侧，不是 agent-world）：街区有名字、有 id、人数能算。
GAME="http://127.0.0.1:7788/api"
if curl -sS -m 10 -o /tmp/xcity-world.json -w "%{http_code}" "$GAME/game/state/world" | grep -q 200; then
  node -e '
    const fs = require("fs");
    const world = JSON.parse(fs.readFileSync("/tmp/xcity-world.json", "utf8"));
    const places = (world.place_topology && world.place_topology.places) || {};
    const districts = ["place:office", "place:residential", "place:commercial", "place:downtown", "place:outdoor", "place:agriculture"];
    const missingName = districts.filter((id) => !places[id] || !places[id].full_name);
    const missingId = Object.values(places).filter((p) => String(p.id) !== String(p.place_id));
    const counts = (world.place_counts && world.place_counts.place_counts) || {};
    console.log("map: districts", districts.length - missingName.length + "/" + districts.length,
      "| places", Object.keys(places).length,
      "| counted", Object.keys(counts).length);
    if (missingName.length) console.log("WARN: 街区缺 full_name:", missingName.join(","));
    if (missingId.length) console.log("WARN: 有条目缺 id:", missingId.length);
  ' || true
fi
