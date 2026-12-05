#!/bin/bash
# 把监控插件正式装进某个 DSH profile（需要写 ~/.dsh 的权限）。
# 用法：./tools/install.sh [profile]   默认 desktop
set -e
PLUGIN_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PROFILE="${1:-desktop}"
DSH_BIN="${DSH_BIN:-/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh}"
XCITY_PATCH="$PLUGIN_DIR/../dsh-xcity-runner/cordis.patch.yml"

echo "[1/4] 构建"
( cd "$PLUGIN_DIR" && npm run build >/dev/null )

echo "[2/4] dsh plugin add"
"$DSH_BIN" plugin --profile "$PROFILE" add "file:$PLUGIN_DIR"

echo "[3/4] 加进 bundles + 清掉临时挂载"
node "$PLUGIN_DIR/tools/ensure-bundle.mjs" "$PROFILE" "$XCITY_PATCH"

echo "[4/4] 完成。退出并重开 DSH（Cmd+Q → 重新打开），左侧会出现监控图标。"