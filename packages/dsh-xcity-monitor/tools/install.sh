#!/bin/bash
# 把监控插件正式装进某个 DSH profile（需要写 ~/.dsh 的权限）。
# 用法：./tools/install.sh [profile]   默认 desktop
set -e
PLUGIN_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PROFILE="${1:-desktop}"
DSH_BIN="${DSH_BIN:-/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh}"

echo "[1/3] dsh plugin add"
"$DSH_BIN" plugin --profile "$PROFILE" add "file:$PLUGIN_DIR"

echo "[2/3] 把包名加进 profile 的 bundles"
node "$PLUGIN_DIR/tools/ensure-bundle.mjs" "$PROFILE"

echo "[3/3] 完成。重启 DSH 后左侧会出现监控 tab。"
echo "      云端目标：在 profile patch 里加 target，token 放环境变量（见 README）。"